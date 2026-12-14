# Setzt das Passwort eines Kontos neu. Aufruf im Container: python reset_pw.py <Kontoname>  (Passwort über stdin)
import sys
sys.path.insert(0, "/srv/app")
import main
name = sys.argv[1].strip()
pw = sys.stdin.read().strip()
if len(pw) < 8:
    sys.exit("Das Passwort braucht mindestens 8 Zeichen – nichts geändert.")
with main.db() as c:
    r = c.execute("SELECT id, name FROM users WHERE lower(name)=lower(?)", (name,)).fetchone()
    if not r:
        names = ", ".join(x["name"] for x in c.execute("SELECT name FROM users"))
        sys.exit(f"Konto „{name}“ gibt es nicht. Vorhandene Konten: {names}")
    c.execute("UPDATE users SET pw=? WHERE id=?", (main.hash_pw(pw), r["id"]))
print(f"Passwort für „{r['name']}“ neu gesetzt.")
