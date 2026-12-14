"""Lernlotse – eigenständiger Server.

FastAPI + SQLite. Familienkonten, Themen je Konto, KI über die Claude-API,
Auslesen von PDF/Foto/Word, Import aus Anki (.apkg) und CSV.
"""
import base64
import csv
import hashlib
import hmac
import io
import json
import os
import re
import secrets
import sqlite3
import time
import unicodedata
import zipfile
from contextlib import contextmanager
from datetime import date
from pathlib import Path

from fastapi import Depends, FastAPI, File, HTTPException, Request, Response, UploadFile
from fastapi.responses import FileResponse, JSONResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

# ---------------------------------------------------------------- Einstellungen
DATA = Path(os.getenv("DATA_DIR", "/data"))
DATA.mkdir(parents=True, exist_ok=True)
DB_PATH = DATA / "lernlotse.db"
SECRET = os.getenv("SECRET_KEY") or ""
if not SECRET:
    kf = DATA / ".secret"
    if not kf.exists():
        kf.write_text(secrets.token_hex(32))
    SECRET = kf.read_text().strip()
API_KEY = re.sub(r"[\s\"']", "", os.getenv("ANTHROPIC_API_KEY", ""))
KEY_FILE = DATA / "anthropic_key"
if KEY_FILE.exists() and KEY_FILE.read_text().strip():
    API_KEY = KEY_FILE.read_text().strip()   # in der App gespeicherter Schlüssel hat Vorrang
MODEL = os.getenv("MODEL", "claude-sonnet-5-5")
MODEL_FAST = os.getenv("MODEL_FAST", "claude-haiku-5-5")
FAKE_AI = os.getenv("FAKE_AI", "") == "1"  # nur für Tests ohne API-Schlüssel
DAILY_LIMIT = int(os.getenv("AI_DAILY_LIMIT", "300"))
MAX_UPLOAD = int(os.getenv("MAX_UPLOAD_MB", "40")) * 1024 * 1024
MAX_SCAN_PAGES = int(os.getenv("MAX_SCAN_PAGES", "20"))
SECURE_COOKIE = os.getenv("SECURE_COOKIE", "1") == "1"
SESSION_DAYS = 60
STATIC = Path(__file__).parent / "static"

app = FastAPI(title="Lernlotse", docs_url=None, redoc_url=None)


# ---------------------------------------------------------------- Datenbank
@contextmanager
def db():
    con = sqlite3.connect(DB_PATH, timeout=15)
    con.row_factory = sqlite3.Row
    con.execute("PRAGMA journal_mode=WAL")
    try:
        yield con
        con.commit()
    finally:
        con.close()


def init_db():
    with db() as c:
        c.executescript(
            """
            CREATE TABLE IF NOT EXISTS users(
              id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE NOT NULL COLLATE NOCASE,
              pw TEXT NOT NULL, admin INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL);
            CREATE TABLE IF NOT EXISTS topics(
              id TEXT PRIMARY KEY, user_id INTEGER NOT NULL, data TEXT NOT NULL, updated INTEGER NOT NULL);
            CREATE INDEX IF NOT EXISTS topics_user ON topics(user_id);
            CREATE TABLE IF NOT EXISTS usage(user_id INTEGER, day TEXT, n INTEGER, PRIMARY KEY(user_id, day));
            """
        )
        n = c.execute("SELECT COUNT(*) FROM users").fetchone()[0]
        if n == 0:
            name = os.getenv("ADMIN_USER", "admin")
            pw = os.getenv("ADMIN_PASSWORD") or secrets.token_urlsafe(9)
            c.execute("INSERT INTO users(name,pw,admin,created) VALUES(?,?,1,?)", (name, hash_pw(pw), int(time.time())))
            if not os.getenv("ADMIN_PASSWORD"):
                print(f"*** Erstes Konto angelegt: {name} / {pw} – bitte nach dem Anmelden ändern ***", flush=True)


# ---------------------------------------------------------------- Konten
def hash_pw(pw: str) -> str:
    salt = secrets.token_bytes(16)
    h = hashlib.scrypt(pw.encode(), salt=salt, n=2**14, r=8, p=1)
    return "s1$" + salt.hex() + "$" + h.hex()


def check_pw(pw: str, stored: str) -> bool:
    try:
        _, salt, h = stored.split("$")
        got = hashlib.scrypt(pw.encode(), salt=bytes.fromhex(salt), n=2**14, r=8, p=1)
        return hmac.compare_digest(got.hex(), h)
    except Exception:
        return False


def make_token(uid: int, pw_hash: str) -> str:
    exp = int(time.time()) + SESSION_DAYS * 86400
    # an den Passwort-Hash gebunden: Passwortwechsel meldet alle Geräte ab
    msg = f"{uid}.{exp}.{pw_hash[-16:]}"
    sig = hmac.new(SECRET.encode(), msg.encode(), "sha256").hexdigest()
    return f"{uid}.{exp}.{sig}"


def current_user(request: Request):
    tok = request.cookies.get("lk") or ""
    m = re.fullmatch(r"(\d+)\.(\d+)\.([0-9a-f]{64})", tok)
    if not m or int(m[2]) < time.time():
        raise HTTPException(401, "Nicht angemeldet")
    with db() as c:
        u = c.execute("SELECT * FROM users WHERE id=?", (int(m[1]),)).fetchone()
    if not u:
        raise HTTPException(401, "Nicht angemeldet")
    msg = f"{m[1]}.{m[2]}.{u['pw'][-16:]}"
    if not hmac.compare_digest(hmac.new(SECRET.encode(), msg.encode(), "sha256").hexdigest(), m[3]):
        raise HTTPException(401, "Nicht angemeldet")
    return dict(u)


def admin_user(u=Depends(current_user)):
    if not u["admin"]:
        raise HTTPException(403, "Nur für Verwalter")
    return u


def set_cookie(resp: Response, u):
    resp.set_cookie("lk", make_token(u["id"], u["pw"]), max_age=SESSION_DAYS * 86400,
                    httponly=True, samesite="lax", secure=SECURE_COOKIE, path="/")


_fails: dict = {}


class Login(BaseModel):
    name: str
    password: str


@app.post("/api/login")
def login(body: Login, request: Request, response: Response):
    ip = request.client.host if request.client else "?"
    recent = [t for t in _fails.get(ip, []) if t > time.time() - 600]
    if len(recent) >= 10:
        raise HTTPException(429, "Zu viele Fehlversuche. Bitte 10 Minuten warten.")
    with db() as c:
        u = c.execute("SELECT * FROM users WHERE name=?", (body.name.strip(),)).fetchone()
    if not u or not check_pw(body.password, u["pw"]):
        _fails[ip] = recent + [time.time()]
        raise HTTPException(401, "Name oder Passwort falsch")
    set_cookie(response, dict(u))
    return {"id": u["id"], "name": u["name"], "admin": bool(u["admin"])}


@app.post("/api/logout")
def logout(response: Response):
    response.delete_cookie("lk", path="/")
    return {"ok": True}


@app.get("/api/me")
def me(u=Depends(current_user)):
    return {"id": u["id"], "name": u["name"], "admin": bool(u["admin"]), "ai": bool(API_KEY or FAKE_AI),
            "used_today": usage_today(u["id"]), "limit": DAILY_LIMIT}


class PwChange(BaseModel):
    old: str
    new: str


@app.post("/api/password")
def change_pw(body: PwChange, response: Response, u=Depends(current_user)):
    if not check_pw(body.old, u["pw"]):
        raise HTTPException(400, "Altes Passwort stimmt nicht")
    if len(body.new) < 8:
        raise HTTPException(400, "Das neue Passwort braucht mindestens 8 Zeichen")
    h = hash_pw(body.new)
    with db() as c:
        c.execute("UPDATE users SET pw=? WHERE id=?", (h, u["id"]))
    u["pw"] = h
    set_cookie(response, u)
    return {"ok": True}


@app.get("/api/users")
def list_users(u=Depends(current_user)):
    with db() as c:
        rows = c.execute("SELECT id,name,admin FROM users ORDER BY name").fetchall()
    return [{"id": r["id"], "name": r["name"], "admin": bool(r["admin"])} for r in rows]


class NewUser(BaseModel):
    name: str
    password: str
    admin: bool = False


@app.post("/api/users")
def create_user(body: NewUser, a=Depends(admin_user)):
    name = body.name.strip()
    if not re.fullmatch(r"[\w.\- äöüÄÖÜß]{2,40}", name):
        raise HTTPException(400, "Name: 2–40 Zeichen, Buchstaben, Ziffern, Punkt, Bindestrich")
    if len(body.password) < 8:
        raise HTTPException(400, "Passwort braucht mindestens 8 Zeichen")
    try:
        with db() as c:
            c.execute("INSERT INTO users(name,pw,admin,created) VALUES(?,?,?,?)",
                      (name, hash_pw(body.password), int(body.admin), int(time.time())))
    except sqlite3.IntegrityError:
        raise HTTPException(400, "Diesen Namen gibt es schon")
    return {"ok": True}


class ResetPw(BaseModel):
    password: str


@app.post("/api/users/{uid}/password")
def reset_pw(uid: int, body: ResetPw, a=Depends(admin_user)):
    if len(body.password) < 8:
        raise HTTPException(400, "Passwort braucht mindestens 8 Zeichen")
    with db() as c:
        c.execute("UPDATE users SET pw=? WHERE id=?", (hash_pw(body.password), uid))
    return {"ok": True}


@app.delete("/api/users/{uid}")
def delete_user(uid: int, a=Depends(admin_user)):
    if uid == a["id"]:
        raise HTTPException(400, "Das eigene Konto kann nicht gelöscht werden")
    with db() as c:
        c.execute("DELETE FROM topics WHERE user_id=?", (uid,))
        c.execute("DELETE FROM users WHERE id=?", (uid,))
    return {"ok": True}


# ---------------------------------------------------------------- Themen
def get_topic(c, tid, uid):
    r = c.execute("SELECT data FROM topics WHERE id=? AND user_id=?", (tid, uid)).fetchone()
    if not r:
        raise HTTPException(404, "Thema nicht gefunden")
    return json.loads(r["data"])


@app.get("/api/topics")
def topics(u=Depends(current_user)):
    with db() as c:
        rows = c.execute("SELECT data FROM topics WHERE user_id=? ORDER BY updated DESC", (u["id"],)).fetchall()
    return [json.loads(r["data"]) for r in rows]


@app.put("/api/topics/{tid}")
async def put_topic(tid: str, request: Request, u=Depends(current_user)):
    if not re.fullmatch(r"t-[a-z0-9]{4,30}", tid):
        raise HTTPException(400, "Ungültige ID")
    raw = await request.body()
    if len(raw) > 8 * 1024 * 1024:
        raise HTTPException(413, "Thema zu groß")
    data = json.loads(raw)
    data["id"] = tid
    now = int(time.time() * 1000)
    with db() as c:
        r = c.execute("SELECT user_id FROM topics WHERE id=?", (tid,)).fetchone()
        if r and r["user_id"] != u["id"]:
            raise HTTPException(403, "Nicht dein Thema")
        c.execute("INSERT INTO topics(id,user_id,data,updated) VALUES(?,?,?,?) "
                  "ON CONFLICT(id) DO UPDATE SET data=excluded.data, updated=excluded.updated",
                  (tid, u["id"], json.dumps(data, ensure_ascii=False), now))
    return {"ok": True, "updated": now}


@app.delete("/api/topics/{tid}")
def del_topic(tid: str, u=Depends(current_user)):
    with db() as c:
        c.execute("DELETE FROM topics WHERE id=? AND user_id=?", (tid, u["id"]))
    return {"ok": True}


class Share(BaseModel):
    to: int


@app.post("/api/topics/{tid}/share")
def share_topic(tid: str, body: Share, u=Depends(current_user)):
    with db() as c:
        t = get_topic(c, tid, u["id"])
        if not c.execute("SELECT 1 FROM users WHERE id=?", (body.to,)).fetchone():
            raise HTTPException(404, "Konto nicht gefunden")
        new = dict(t)
        new["id"] = "t-" + secrets.token_hex(6)
        new["name"] = t.get("name", "Thema")
        new["from"] = u["name"]
        # Lernstand nicht mitgeben: Empfänger startet frisch
        new["cards"] = [{k: v for k, v in card.items() if k in ("id", "q", "a", "src", "quote", "ok")} for card in t.get("cards", [])]
        new["updated"] = int(time.time() * 1000)
        c.execute("INSERT INTO topics(id,user_id,data,updated) VALUES(?,?,?,?)",
                  (new["id"], body.to, json.dumps(new, ensure_ascii=False), new["updated"]))
    return {"ok": True}


# ---------------------------------------------------------------- KI
def usage_today(uid):
    with db() as c:
        r = c.execute("SELECT n FROM usage WHERE user_id=? AND day=?", (uid, date.today().isoformat())).fetchone()
    return r["n"] if r else 0


def count_use(uid):
    if usage_today(uid) >= DAILY_LIMIT:
        raise HTTPException(429, f"Tageslimit von {DAILY_LIMIT} KI-Aufrufen erreicht. Morgen geht es weiter.")
    with db() as c:
        c.execute("INSERT INTO usage(user_id,day,n) VALUES(?,?,1) ON CONFLICT(user_id,day) DO UPDATE SET n=n+1",
                  (uid, date.today().isoformat()))


_client = None


def client():
    global _client
    if not API_KEY:
        raise HTTPException(503, "Kein Claude-API-Schlüssel eingetragen (ANTHROPIC_API_KEY).")
    if _client is None:
        import anthropic
        _client = anthropic.Anthropic(api_key=API_KEY)
    return _client


def ai_error(e):
    name = type(e).__name__
    msg = str(getattr(e, "message", "") or e)
    print(f"[KI-Fehler] {name}: {msg[:500]}", flush=True)
    low = msg.lower()
    if "credit balance" in low or "billing" in low:
        return HTTPException(402, "Das Claude-Guthaben ist aufgebraucht. Bitte unter console.anthropic.com → Billing Guthaben aufladen.")
    if "RateLimit" in name:
        return HTTPException(429, "Die KI ist gerade ausgelastet. Bitte eine Minute warten.")
    if "Authentication" in name or "invalid x-api-key" in low:
        return HTTPException(503, "Der Claude-API-Schlüssel wird nicht akzeptiert. Bitte prüfen, ob er vollständig eingefügt wurde.")
    if "Permission" in name:
        return HTTPException(503, "Der API-Schlüssel hat keine Berechtigung für dieses Modell.")
    if "NotFound" in name or "model" in low and "not" in low:
        return HTTPException(502, f"Das KI-Modell „{MODEL}“ ist unbekannt. Bitte MODEL in der .env prüfen.")
    if "Connection" in name or "Timeout" in name:
        return HTTPException(502, "Der Server erreicht die Claude-API nicht (Netzwerk). Bitte später erneut versuchen.")
    return HTTPException(502, f"Die KI hat nicht geantwortet ({name}: {msg[:160]}).")


def ask(prompt, model=None, max_tokens=8000, images=None):
    if FAKE_AI:
        return fake_answer(prompt, images)
    content = []
    for img in images or []:
        content.append({"type": "image", "source": {"type": "base64", "media_type": "image/jpeg",
                                                     "data": base64.b64encode(img).decode()}})
    content.append({"type": "text", "text": prompt})
    try:
        r = client().messages.create(model=model or MODEL, max_tokens=max_tokens,
                                     messages=[{"role": "user", "content": content}])
    except HTTPException:
        raise
    except Exception as e:
        raise ai_error(e)
    return "".join(b.text for b in r.content if getattr(b, "type", "") == "text")


def ask_json(prompt, **kw):
    txt = ask(prompt + "\n\nAntworte ausschließlich mit gültigem JSON, ohne Erklärung und ohne Codeblock.", **kw)
    m = re.search(r"\[.*\]", txt, re.S)
    if not m:
        raise HTTPException(502, "Die KI-Antwort war unvollständig. Bitte noch einmal versuchen.")
    try:
        return json.loads(m.group(0))
    except json.JSONDecodeError:
        # häufig: abgeschnittene Antwort – bis zum letzten vollständigen Objekt retten
        s = m.group(0)
        cut = s.rfind("},")
        try:
            return json.loads(s[:cut + 1] + "]") if cut > 0 else []
        except json.JSONDecodeError:
            raise HTTPException(502, "Die KI-Antwort war unvollständig. Bitte noch einmal versuchen.")


def norm(s):
    s = unicodedata.normalize("NFKC", str(s or "")).lower().replace("­", "")
    s = re.sub(r"-\s*\n\s*", "", s)
    s = re.sub(r"[„“”\"«»‚‘’'`]", "", s)
    return re.sub(r"\s+", " ", s).strip()


def verify(chunks, src, quote):
    ch = next((c for c in chunks if c["id"] == src), None)
    q = norm(quote)
    return bool(ch and len(q) > 8 and q in norm(ch["t"]))


def material(chunks, cap=10**9):
    out, n = [], 0
    for c in chunks:
        b = f"[{c['id']}]\n{c['t']}\n\n"
        if n + len(b) > cap:
            break
        out.append(b)
        n += len(b)
    return "".join(out)


LANG_NAMES = {"de": "Deutsch", "es": "Spanisch (español)"}


def lang_note(lang):
    """Zusatz für die KI, wenn die Familie in einer anderen Sprache lernt."""
    if lang != "es":
        return ""
    return ("\n\nWICHTIG – SPRACHE: Schreibe alle Inhalte (Fragen, Antworten, Antwortoptionen, Erklärungen, Titel, "
            "Begriffe, Gesprächstexte) auf Spanisch (español), auch wenn das Material deutsch ist. Fachbegriffe korrekt übersetzen. "
            "Einzige Ausnahme: \"quote\" bleibt ein Zeichen für Zeichen kopiertes Zitat in der Originalsprache des Materials.")


class CardsReq(BaseModel):
    topic_id: str
    start: int = 0
    count: int = 4
    lang: str = "de"


@app.post("/api/ai/cards")
def ai_cards(body: CardsReq, u=Depends(current_user)):
    with db() as c:
        t = get_topic(c, body.topic_id, u["id"])
    chunks = t.get("chunks", [])
    part = chunks[body.start: body.start + max(1, min(body.count, 6))]
    if not part:
        return {"cards": [], "next": body.start}
    count_use(u["id"])
    arr = ask_json(f"""Erstelle Lernkarteikarten aus dem Lernmaterial unten. Regeln:
- Nur Inhalte, die wirklich im Material stehen. Nichts dazuerfinden.
- 2 bis 5 Karten pro Abschnitt, je nach Gehalt. Keine Karten zu Inhaltsverzeichnis, Impressum, Seitenzahlen oder Literaturangaben.
- Schreibe in der Sprache des Materials.
- "q": eine klare, eigenständig verständliche Frage. "a": knappe Antwort, höchstens 2 Sätze.
- "src": ID des Abschnitts, aus dem die Karte stammt (z. B. "S3").
- "quote": ein Zeichen für Zeichen kopiertes Zitat aus genau diesem Abschnitt (6 bis 30 Wörter), das die Antwort belegt.
Ausgabe: JSON-Array von Objekten {{"q","a","src","quote"}}.{lang_note(body.lang)}

MATERIAL:
{material(part)}""")
    cards = []
    for x in arr if isinstance(arr, list) else []:
        if not isinstance(x, dict) or not x.get("q") or not x.get("a"):
            continue
        src, quote = str(x.get("src", "")), str(x.get("quote", ""))
        cards.append({"id": secrets.token_hex(4), "q": str(x["q"]), "a": str(x["a"]), "src": src,
                      "quote": quote, "ok": verify(chunks, src, quote)})
    return {"cards": cards, "next": body.start + len(part)}


class TopicReq(BaseModel):
    topic_id: str
    lang: str = "de"


@app.post("/api/ai/quiz")
def ai_quiz(body: TopicReq, u=Depends(current_user)):
    import random
    with db() as c:
        t = get_topic(c, body.topic_id, u["id"])
    chunks = t.get("chunks", [])
    if not chunks:
        raise HTTPException(400, "Kein Material")
    part = sorted(random.sample(chunks, min(6, len(chunks))), key=lambda c: int(c["id"][1:]))
    count_use(u["id"])
    arr = ask_json(f"""Erstelle 8 Multiple-Choice-Prüfungsfragen zum Lernmaterial unten, in der Sprache des Materials. Regeln:
- Nur Inhalte aus dem Material. Prüfe Verständnis, nicht nur Wortlaut.
- "options": genau 4 Antworten. "correct": Index (0–3) der richtigen.
- Die drei falschen Antworten sind plausibel (typische Verwechslungen, gleiche Länge und Form wie die richtige), aber laut Material eindeutig falsch.
- "explain": 1–2 Sätze, warum die richtige Antwort stimmt.
- "src": ID des Abschnitts. "quote": Zeichen für Zeichen kopiertes Zitat (6–30 Wörter) aus diesem Abschnitt als Beleg.
Ausgabe: JSON-Array von Objekten {{"q","options","correct","explain","src","quote"}}.{lang_note(body.lang)}

MATERIAL:
{material(part)}""")
    out = []
    for q in arr if isinstance(arr, list) else []:
        try:
            opts, ci = [str(o) for o in q["options"]], int(q["correct"])
        except Exception:
            continue
        if len(opts) != 4 or not 0 <= ci < 4 or not q.get("q"):
            continue
        order = list(range(4))
        random.shuffle(order)
        src, quote = str(q.get("src", "")), str(q.get("quote", ""))
        out.append({"id": secrets.token_hex(4), "q": str(q["q"]), "options": [opts[i] for i in order],
                    "correct": order.index(ci), "explain": str(q.get("explain", "")), "src": src,
                    "quote": quote, "ok": verify(chunks, src, quote)})
    return {"quiz": out}


@app.post("/api/ai/podcast")
def ai_podcast(body: TopicReq, u=Depends(current_user)):
    with db() as c:
        t = get_topic(c, body.topic_id, u["id"])
    count_use(u["id"])
    arr = ask_json(f"""Schreibe ein Lern-Podcast-Skript zum Thema „{t.get('name', '')}“, gestützt nur auf das Material unten, in der Sprache des Materials. Lockerer Ton, aber fachlich genau. Zwei Sprecher: Lena (erklärt) und Max (fragt nach, fasst zusammen, bringt Eselsbrücken). 16 bis 24 Wortwechsel, jeder höchstens 350 Zeichen. Formeln und Abkürzungen so schreiben, dass man sie vorlesen kann. Zum Schluss eine kurze Zusammenfassung der 3 bis 5 wichtigsten Punkte.
Ausgabe: JSON-Array von Objekten {{"who":"Lena" oder "Max","text":"..."}}.{lang_note(body.lang)}

MATERIAL:
{material(t.get('chunks', []), 30000)}""")
    lines = [{"who": "Max" if x.get("who") == "Max" else "Lena", "text": str(x["text"])[:1500]}
             for x in arr if isinstance(x, dict) and x.get("text")]
    if not lines:
        raise HTTPException(502, "Das Skript kam leer zurück. Bitte noch einmal versuchen.")
    return {"pod": lines}


@app.post("/api/ai/sheet")
def ai_sheet(body: TopicReq, u=Depends(current_user)):
    with db() as c:
        t = get_topic(c, body.topic_id, u["id"])
    chunks = t.get("chunks", [])
    count_use(u["id"])
    arr = ask_json(f"""Erstelle einen Spickzettel zum Thema „{t.get('name', '')}“ aus dem Material unten, in der Sprache des Materials: alle Formeln, Definitionen, Regeln, Zahlen und Kernfakten, die man für die Prüfung auswendig können muss. Nur Inhalte aus dem Material.
Gliedere in 3 bis 8 Gruppen. Jeder Eintrag: "term" (Begriff oder Formelname), "fact" (die Formel oder der Fakt, Formeln in gut lesbarer Textschreibweise wie E = m · c²), "note" (Einheiten, Bedeutung der Zeichen oder Merkhilfe, darf leer sein), "src" (Abschnitts-ID).
Ausgabe: JSON-Array von Gruppen {{"title","items":[{{"term","fact","note","src"}}]}}.{lang_note(body.lang)}

MATERIAL:
{material(chunks, 60000)}""")
    groups = []
    for g in arr if isinstance(arr, list) else []:
        if not isinstance(g, dict):
            continue
        items = [{"term": str(i.get("term", "")), "fact": str(i.get("fact", "")), "note": str(i.get("note", "")),
                  "src": str(i.get("src", ""))} for i in g.get("items", []) if isinstance(i, dict) and i.get("fact")]
        if items:
            groups.append({"title": str(g.get("title", "")), "items": items})
    return {"sheet": groups}


@app.get("/api/ki-check")
def ki_check(u=Depends(current_user)):
    """Prüft die Verbindung zur Claude-API, ohne den Schlüssel preiszugeben."""
    import httpx
    raw = os.getenv("ANTHROPIC_API_KEY", "")
    info = {"laenge": len(API_KEY), "beginnt_mit": API_KEY[:10], "endet_mit": API_KEY[-3:] if API_KEY else "",
            "roh_laenge": len(raw), "sonderzeichen": sorted({hex(ord(ch)) for ch in API_KEY if not (ch.isascii() and (ch.isalnum() or ch in "-_"))}),
            "modell": MODEL}
    try:
        r = httpx.post("https://api.anthropic.com/v1/messages", timeout=30,
                       headers={"x-api-key": API_KEY, "anthropic-version": "2023-06-01", "content-type": "application/json"},
                       json={"model": MODEL, "max_tokens": 5, "messages": [{"role": "user", "content": "Hi"}]})
        info["status"] = r.status_code
        info["antwort"] = r.text[:400]
        info["server"] = r.headers.get("server", "")
    except Exception as e:
        info["fehler"] = f"{type(e).__name__}: {e}"[:300]
    return info


class KeyReq(BaseModel):
    key: str


def test_key(key):
    import httpx
    r = httpx.post("https://api.anthropic.com/v1/messages", timeout=30,
                   headers={"x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json"},
                   json={"model": MODEL, "max_tokens": 5, "messages": [{"role": "user", "content": "Hi"}]})
    if r.status_code == 200:
        return None
    try:
        m = r.json().get("error", {}).get("message", "")
    except Exception:
        m = r.text[:200]
    if "credit balance" in m.lower():
        return "Schlüssel stimmt, aber das Guthaben ist leer – bitte unter console.anthropic.com → Billing aufladen."
    return f"Claude lehnt den Schlüssel ab ({r.status_code}): {m or 'keine Begründung'}"


@app.post("/api/admin/key")
def set_key(body: KeyReq, u=Depends(current_user)):
    global API_KEY, _client
    if not u["admin"]:
        raise HTTPException(403, "Nur der Verwalter darf den Schlüssel ändern.")
    key = re.sub(r"[^A-Za-z0-9_-]", "", body.key.replace("[200~", "").replace("[201~", ""))
    if not key.startswith("sk-ant-") or key.startswith("sk-ant-admin") or not 60 <= len(key) <= 300:
        raise HTTPException(400, f"Das ist kein Claude-API-Schlüssel. Er beginnt mit sk-ant-usr- oder sk-ant-api03- und hat rund 100 Zeichen (erkannt: {key[:12]}…, {len(key)} Zeichen).")
    err = test_key(key)
    KEY_FILE.write_text(key)
    KEY_FILE.chmod(0o600)
    API_KEY, _client = key, None
    if err:
        raise HTTPException(400, "Gespeichert, aber: " + err)
    return {"ok": True}


class TranslateReq(BaseModel):
    texts: list
    lang: str = "es"


@app.post("/api/ai/translate")
def ai_translate(body: TranslateReq, u=Depends(current_user)):
    texts = [str(x)[:8000] for x in body.texts]
    if not texts:
        return {"texts": []}
    if len(texts) > 80 or sum(map(len, texts)) > 30000 or body.lang not in LANG_NAMES:
        raise HTTPException(400, "Zu viele Texte auf einmal")
    count_use(u["id"])
    arr = ask_json(f"""Übersetze jeden Text der JSON-Liste unten ins {LANG_NAMES[body.lang]}. Es ist schulischer Lernstoff: Bedeutung genau erhalten, Fachbegriffe korrekt und schülergerecht übersetzen. Formeln, Zahlen, Einheiten und Abschnittskennungen wie S3 oder [S3] unverändert lassen. Leere Texte bleiben leer.
Ausgabe: JSON-Array mit genau {len(texts)} Strings in derselben Reihenfolge.

{json.dumps(texts, ensure_ascii=False)}""", max_tokens=16000)
    if not isinstance(arr, list) or len(arr) != len(texts):
        raise HTTPException(502, "Die Übersetzung kam unvollständig zurück. Bitte noch einmal versuchen.")
    return {"texts": [str(x) for x in arr]}


class TutorReq(BaseModel):
    topic_id: str
    messages: list
    lang: str = "de"


@app.post("/api/ai/tutor")
def ai_tutor(body: TutorReq, u=Depends(current_user)):
    with db() as c:
        t = get_topic(c, body.topic_id, u["id"])
    count_use(u["id"])
    weak = "\n".join(["- " + x["q"] for x in t.get("cards", []) if x.get("lapses", 0) > 0 or x.get("d", 0) > 7][:8])
    system = f"""Du bist ein geduldiger, genauer Tutor. Prüfe die Person zum Thema „{t.get('name', '')}“ anhand des Lernmaterials unten ab.
So gehst du vor: Stelle immer genau eine Frage und warte auf die Antwort. Bewerte sie dann kurz (richtig, teilweise richtig oder falsch), ergänze, was fehlt, und nenne den Abschnitt als [S#]. Hake danach mit einer Folgefrage nach, die tiefer geht oder eine Lücke aufgreift. Stütze dich nur auf das Material; steht etwas nicht darin, sag das. Antworte knapp, ohne Markdown-Überschriften, {'auf Spanisch (español) – auch wenn das Material deutsch ist' if body.lang == 'es' else 'in der Sprache des Materials'}.
{('Diese Karten fallen der Person schwer, fang dort an:' + chr(10) + weak) if weak else ''}

MATERIAL:
{material(t.get('chunks', []), 60000)}"""
    msgs = [{"role": m["role"], "content": str(m["content"])[:4000]} for m in body.messages[-30:]
            if isinstance(m, dict) and m.get("role") in ("user", "assistant") and m.get("content")]
    if not msgs or msgs[0]["role"] != "user":
        msgs.insert(0, {"role": "user", "content": "Empieza con la primera pregunta, por favor." if body.lang == "es" else "Bitte beginne mit der ersten Frage."})

    def gen():
        if FAKE_AI:
            for w in "Testfrage: Was steht in Abschnitt S1? [S1]".split(" "):
                yield w + " "
            return
        try:
            with client().messages.stream(model=MODEL, max_tokens=1200, system=system, messages=msgs) as s:
                for text in s.text_stream:
                    yield text
        except HTTPException as e:
            yield f"\n[Fehler: {e.detail}]"
        except Exception as e:
            yield f"\n[Fehler: {ai_error(e).detail}]"

    return StreamingResponse(gen(), media_type="text/plain; charset=utf-8",
                             headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


# ---------------------------------------------------------------- Material einlesen
def jpeg(data: bytes, maxside=2000) -> bytes:
    from PIL import Image, ImageOps
    im = ImageOps.exif_transpose(Image.open(io.BytesIO(data))).convert("RGB")
    im.thumbnail((maxside, maxside))
    b = io.BytesIO()
    im.save(b, "JPEG", quality=85)
    return b.getvalue()


OCR_PROMPT = ("Schreibe den gesamten Text auf diesem Bild wörtlich ab. Formeln in einfacher Textschreibweise, "
              "Tabellen zeilenweise, Aufgaben mit ihrer Nummer. Ist eine Seitenzahl zu sehen, beginne mit „Seite X:“. "
              "Gib nur den Text aus, ohne Kommentar.")


@app.post("/api/extract")
async def extract(files: list[UploadFile] = File(...), u=Depends(current_user)):
    import pymupdf
    texts, notes = [], []
    for f in files:
        data = await f.read()
        if len(data) > MAX_UPLOAD:
            raise HTTPException(413, f"„{f.filename}“ ist zu groß (max. {MAX_UPLOAD // 1048576} MB).")
        name = (f.filename or "").lower()
        ctype = f.content_type or ""
        if name.endswith(".pdf") or ctype == "application/pdf":
            doc = pymupdf.open(stream=data, filetype="pdf")
            pages = [p.get_text() for p in doc]
            txt = "\n\n".join(pages)
            if len(re.sub(r"\s", "", txt)) < 40 * max(1, len(doc)):
                n = min(len(doc), MAX_SCAN_PAGES)
                if len(doc) > n:
                    notes.append(f"„{f.filename}“: Scan – die ersten {n} von {len(doc)} Seiten gelesen.")
                txt = ""
                for i in range(n):
                    count_use(u["id"])
                    png = doc[i].get_pixmap(dpi=150).tobytes("png")
                    txt += ask(OCR_PROMPT, model=MODEL_FAST, max_tokens=4000, images=[jpeg(png)]) + "\n\n"
            texts.append(txt)
        elif name.endswith(".docx"):
            import docx
            d = docx.Document(io.BytesIO(data))
            texts.append("\n\n".join(p.text for p in d.paragraphs if p.text.strip()))
        elif ctype.startswith("image/") or re.search(r"\.(jpe?g|png|webp|heic|gif)$", name):
            count_use(u["id"])
            try:
                img = jpeg(data)
            except Exception:
                raise HTTPException(400, f"Das Bild „{f.filename}“ kann nicht gelesen werden. Bitte als JPG oder PNG speichern.")
            texts.append(ask(OCR_PROMPT, model=MODEL_FAST, max_tokens=4000, images=[img]))
        else:
            for enc in ("utf-8", "cp1252", "latin-1"):
                try:
                    texts.append(data.decode(enc))
                    break
                except UnicodeDecodeError:
                    continue
    return {"text": "\n\n".join(t.strip() for t in texts if t.strip()), "notes": notes}


def strip_html(s):
    s = re.sub(r"<br\s*/?>|</div>|</p>", "\n", s, flags=re.I)
    s = re.sub(r"<[^>]+>", "", s)
    s = re.sub(r"\[sound:[^\]]*\]", "", s)
    import html
    return html.unescape(s).strip()


@app.post("/api/import")
async def import_cards(file: UploadFile = File(...), u=Depends(current_user)):
    data = await file.read()
    if len(data) > MAX_UPLOAD:
        raise HTTPException(413, "Datei zu groß")
    name = (file.filename or "").lower()
    pairs = []
    if name.endswith((".apkg", ".colpkg")):
        try:
            z = zipfile.ZipFile(io.BytesIO(data))
            names = z.namelist()
            col = next((n for n in ("collection.anki21", "collection.anki2") if n in names), None)
            if not col:
                raise HTTPException(400, "Dieses Anki-Format wird nicht unterstützt. Bitte in Anki als „Anki-Stapel (.apkg)“ mit "
                                         "„Unterstützung älterer Anki-Versionen“ exportieren.")
            tmp = DATA / f"imp-{secrets.token_hex(6)}.db"
            tmp.write_bytes(z.read(col))
            try:
                con = sqlite3.connect(tmp)
                for (flds,) in con.execute("SELECT flds FROM notes"):
                    parts = flds.split("\x1f")
                    if len(parts) >= 2:
                        pairs.append((strip_html(parts[0]), strip_html(parts[1])))
                con.close()
            finally:
                tmp.unlink(missing_ok=True)
        except zipfile.BadZipFile:
            raise HTTPException(400, "Die Anki-Datei ist beschädigt.")
    else:
        txt = data.decode("utf-8-sig", errors="replace")
        sample = txt[:4000]
        delim = "\t" if "\t" in sample else (";" if sample.count(";") >= sample.count(",") else ",")
        for row in csv.reader(io.StringIO(txt), delimiter=delim):
            if len(row) >= 2 and row[0].strip() and row[1].strip():
                pairs.append((row[0].strip(), row[1].strip()))
    cards = [{"id": secrets.token_hex(4), "q": q[:2000], "a": a[:4000], "src": "", "quote": "", "ok": False}
             for q, a in pairs if q and a]
    if not cards:
        raise HTTPException(400, "Keine Karten gefunden. Erwartet: zwei Spalten Frage und Antwort.")
    return {"cards": cards[:3000]}


# ---------------------------------------------------------------- Schulbücher per ISBN
# Nur Buchdaten und legale Bezugswege. Volltext wird ausschließlich übernommen, wenn das
# Internet Archive / Open Library die Ausgabe als frei lesbar („full“) führt.
def isbn_norm(raw: str):
    s = re.sub(r"[^0-9Xx]", "", raw or "").upper()
    if len(s) == 10:
        if sum((10 - i) * (10 if ch == "X" else int(ch)) for i, ch in enumerate(s)) % 11:
            return None
        s = "978" + s[:9]
        return s + str((10 - sum((1 if i % 2 == 0 else 3) * int(ch) for i, ch in enumerate(s)) % 10) % 10)
    if len(s) == 13 and s.isdigit() and s[:3] in ("978", "979"):
        if sum((1 if i % 2 == 0 else 3) * int(ch) for i, ch in enumerate(s)) % 10 == 0:
            return s
    return None


PUBLISHERS = [
    (r"westermann|schroedel|diesterweg|sch[öo]ningh|winklers|bildungsverlag eins", "Westermann (BiBox)", "https://www.westermann.de"),
    (r"cornelsen|volk und wissen", "Cornelsen (Cornelsen Lernen)", "https://www.cornelsen.de"),
    (r"klett|pons", "Klett (Klett Lernen)", "https://www.klett.de"),
    (r"buchner", "C.C. Buchner (click & study)", "https://www.ccbuchner.de"),
    (r"mildenberger", "Mildenberger", "https://www.mildenberger-verlag.de"),
    (r"duden|bibliographisches", "Duden Learnattack", "https://www.duden.de"),
]
_isbn_cache: dict = {}


def _http():
    import httpx
    return httpx.Client(timeout=8, follow_redirects=True, headers={"User-Agent": "Lernlotse/1.0 (privat)"})


def _dnb(cli, isbn):
    """Deutsche Nationalbibliothek – kennt fast alle deutschen Schulbücher."""
    import xml.etree.ElementTree as ET
    r = cli.get("https://services.dnb.de/sru/dnb", params={"version": "1.1", "operation": "searchRetrieve",
                                                          "query": f"num={isbn}", "recordSchema": "oai_dc", "maximumRecords": "1"})
    if r.status_code != 200:
        return {}
    root = ET.fromstring(r.content)
    dc = "{http://purl.org/dc/elements/1.1/}"
    get = lambda tag: [e.text.strip() for e in root.iter(dc + tag) if e.text and e.text.strip()]
    titles = get("title")
    if not titles:
        return {}
    title = titles[0].split(" / ")[0].replace(" : ", ": ")
    pubs = [re.sub(r"^[^:]*:\s*", "", p) for p in get("publisher")]
    return {"title": title, "authors": [a for a in get("creator")][:4], "publisher": pubs[0] if pubs else "",
            "year": (get("date") or [""])[0][:4]}


def _openlibrary(cli, isbn):
    r = cli.get("https://openlibrary.org/api/books", params={"bibkeys": f"ISBN:{isbn}", "format": "json", "jscmd": "data"})
    d = (r.json() if r.status_code == 200 else {}).get(f"ISBN:{isbn}") or {}
    if not d:
        return {}
    out = {"title": ": ".join(x for x in (d.get("title"), d.get("subtitle")) if x),
           "authors": [a.get("name", "") for a in d.get("authors", [])][:4],
           "publisher": (d.get("publishers") or [{}])[0].get("name", ""),
           "year": re.sub(r".*?(\d{4}).*", r"\1", d.get("publish_date", "")),
           "pages": d.get("number_of_pages"),
           "cover": (d.get("cover") or {}).get("medium", ""), "ol_url": d.get("url", "")}
    for eb in d.get("ebooks", []):
        if eb.get("availability") == "full":
            m = re.search(r"archive\.org/details/([\w.\-]+)", eb.get("preview_url", "") or eb.get("read_url", ""))
            if m:
                out["free"] = {"source": "Internet Archive", "id": m.group(1), "url": f"https://archive.org/details/{m.group(1)}"}
    return out


def _google(cli, isbn):
    r = cli.get("https://www.googleapis.com/books/v1/volumes", params={"q": f"isbn:{isbn}"})
    items = (r.json() if r.status_code == 200 else {}).get("items") or []
    if not items:
        return {}
    v, a = items[0].get("volumeInfo", {}), items[0].get("accessInfo", {})
    out = {"title": ": ".join(x for x in (v.get("title"), v.get("subtitle")) if x), "authors": v.get("authors", [])[:4],
           "publisher": v.get("publisher", ""), "year": (v.get("publishedDate") or "")[:4], "pages": v.get("pageCount"),
           "cover": ((v.get("imageLinks") or {}).get("thumbnail") or "").replace("http://", "https://"),
           "google_url": v.get("infoLink", "")}
    if a.get("publicDomain") and a.get("viewability") == "ALL_PAGES":
        out["google_free"] = a.get("webReaderLink", "")
    return out


@app.get("/api/isbn/{raw}")
def isbn_lookup(raw: str, u=Depends(current_user)):
    isbn = isbn_norm(raw)
    if not isbn:
        raise HTTPException(400, "Das ist keine gültige ISBN. Bitte die 10- oder 13-stellige Nummer prüfen.")
    if isbn in _isbn_cache:
        return _isbn_cache[isbn]
    info = {}
    with _http() as cli:
        for src in (_dnb, _openlibrary, _google):
            try:
                found = src(cli, isbn)
            except Exception:
                found = {}
            for k, val in found.items():
                if val and not info.get(k):
                    info[k] = val
    if not info.get("title"):
        raise HTTPException(404, "Zu dieser ISBN wurde kein Buch gefunden.")
    pub = info.get("publisher", "")
    links = [{"label": name + " – digitale Ausgabe", "url": url} for rx, name, url in PUBLISHERS if re.search(rx, pub, re.I)]
    links += [{"label": "Digitale Schulbücher (Verlage gemeinsam)", "url": "https://www.digitale-schulbuecher.de"},
              {"label": "Bildungslogin (Lizenzen über die Schule)", "url": "https://www.bildungslogin.de"},
              {"label": "Freie Lernmaterialien (OER) – Mundo", "url": "https://mundo.schule"}]
    if info.get("google_free"):
        links.insert(0, {"label": "Google Books – frei lesbar", "url": info["google_free"]})
    res = {"isbn": isbn, **{k: info.get(k) for k in ("title", "authors", "publisher", "year", "pages", "cover")},
           "links": links, "free": info.get("free")}
    _isbn_cache[isbn] = res
    return res


@app.post("/api/isbn/{raw}/fulltext")
def isbn_fulltext(raw: str, u=Depends(current_user)):
    isbn = isbn_norm(raw)
    res = _isbn_cache.get(isbn) if isbn else None
    if not res:
        res = isbn_lookup(raw, u)
    free = res.get("free")
    if not free:
        raise HTTPException(403, "Für dieses Buch gibt es keinen frei verfügbaren Volltext. "
                                 "Nutze die digitale Ausgabe des Verlags oder fotografiere die Seiten.")
    with _http() as cli:
        r = cli.get(f"https://archive.org/download/{free['id']}/{free['id']}_djvu.txt")
    if r.status_code != 200 or len(r.text) < 200:
        raise HTTPException(502, "Der freie Volltext konnte nicht geladen werden.")
    return {"text": r.text[:400000]}


@app.post("/api/isbn-scan")
async def isbn_scan(file: UploadFile = File(...), u=Depends(current_user)):
    """Liest den ISBN-Barcode (EAN-13) von einem Foto der Buchrückseite."""
    import zxingcpp
    from PIL import Image, ImageOps
    data = await file.read()
    try:
        im = ImageOps.exif_transpose(Image.open(io.BytesIO(data))).convert("L")
    except Exception:
        raise HTTPException(400, "Das Foto kann nicht gelesen werden.")
    im.thumbnail((2400, 2400))
    for img in (im, im.rotate(90, expand=True), ImageOps.autocontrast(im)):
        for b in zxingcpp.read_barcodes(img):
            isbn = isbn_norm(b.text)
            if isbn:
                return {"isbn": isbn}
    raise HTTPException(404, "Kein ISBN-Barcode erkannt. Fotografiere den Strichcode auf der Rückseite gerade und scharf, "
                             "oder tippe die Nummer ein.")


# ---------------------------------------------------------------- Testmodus
def fake_answer(prompt, images):
    if images:
        return "Testtext vom Bild. Die Mitochondrien sind die Kraftwerke der Zelle und erzeugen ATP."
    ids = re.findall(r"\[(S\d+)\]\n", prompt) or ["S1"]
    first = re.search(r"\[S\d+\]\n(.+)", prompt)
    words = (first.group(1) if first else "Testinhalt aus dem Material").split()
    quote = " ".join(words[:8])
    if prompt.startswith("Übersetze jeden Text"):
        arr = json.loads(prompt[prompt.index("\n\n[") + 2:].split("\n\nAntworte ausschließlich")[0])
        return json.dumps(["ES: " + x for x in arr], ensure_ascii=False)
    if "Spickzettel" in prompt:
        return json.dumps([{"title": "Grundlagen", "items": [{"term": "Testformel", "fact": "E = m · c²", "note": "c: Lichtgeschwindigkeit", "src": ids[0]}]}])
    if "Podcast" in prompt:
        return json.dumps([{"who": "Lena", "text": "Hallo, heute geht es um das Testthema."}, {"who": "Max", "text": "Worum geht es genau?"}])
    if "Multiple-Choice" in prompt:
        return json.dumps([{"q": f"Testfrage {i}?", "options": ["Richtig", "Falsch A", "Falsch B", "Falsch C"], "correct": 0,
                            "explain": "Weil es so im Material steht.", "src": ids[0], "quote": quote} for i in range(1, 4)])
    return json.dumps([{"q": f"Was steht in {i}?", "a": "Das, was dort steht.", "src": i, "quote": quote} for i in ids])


# ---------------------------------------------------------------- Auslieferung
IMPORTS = DATA / "imports"  # private Themen-Dateien nur auf dem Server, nicht im Repo


@app.get("/api/imports")
def list_imports(u=Depends(current_user)):
    out = []
    for f in sorted(IMPORTS.glob("*.json")):
        try:
            out.append(json.loads(f.read_text(encoding="utf-8")))
        except Exception:
            pass
    return out


@app.get("/healthz")
def health():
    return {"ok": True}


@app.get("/sw.js")
def sw():
    return FileResponse(STATIC / "sw.js", media_type="application/javascript", headers={"Cache-Control": "no-cache"})


@app.get("/manifest.webmanifest")
def manifest():
    return FileResponse(STATIC / "manifest.webmanifest", media_type="application/manifest+json")


@app.get("/")
def index():
    return FileResponse(STATIC / "index.html", headers={"Cache-Control": "no-cache"})


app.mount("/static", StaticFiles(directory=STATIC), name="static")


@app.middleware("http")
async def security_headers(request: Request, call_next):
    resp = await call_next(request)
    resp.headers.setdefault("X-Content-Type-Options", "nosniff")
    resp.headers.setdefault("Referrer-Policy", "same-origin")
    resp.headers.setdefault("X-Frame-Options", "DENY")
    return resp


@app.exception_handler(json.JSONDecodeError)
async def bad_json(request, exc):
    return JSONResponse({"detail": "Ungültige Daten"}, status_code=400)


init_db()
