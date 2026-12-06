# Lernlotse – eigene KI-Lern-App

Lernkarten mit Quellenbeleg, Wiederholung nach FSRS bis zum Prüfungstag, Quiz, KI-Tutor, Podcast,
Spickzettel, Periodensystem, Anki/CSV-Import, Familienkonten. Läuft komplett auf deinem eigenen Server;
die KI kommt über deinen Claude-API-Schlüssel.

Auf iPhone und Android wird sie als Web-App (PWA) installiert: eigenes Symbol, Vollbild, kein App Store nötig.

## Was du brauchst

- Einen Server mit Docker, z. B. deinen VPS (Ubuntu/Debian, 1 GB RAM reicht)
- Eine (Sub-)Domain, deren DNS-A-Eintrag auf die IP des Servers zeigt, z. B. `lernlotse.org`.
  Bei Strato: Domainverwaltung → Subdomain anlegen → DNS → A-Record auf die Server-IP.
- Einen Claude-API-Schlüssel von https://console.anthropic.com (dort Guthaben aufladen)
- Offene Ports 80 und 443
- Ausgehender Internetzugang des Servers zu services.dnb.de, openlibrary.org, googleapis.com und archive.org (für die ISBN-Suche)

## Schnellste Installation (ein Befehl)

Auf deinem Windows-PC in PowerShell (IP durch die deines Servers ersetzen):

```powershell
scp $HOME\Downloads\Lernlotse-App.zip root@DEINE-SERVER-IP:/opt/
ssh -t root@DEINE-SERVER-IP "apt-get install -y unzip >/dev/null; cd /opt && unzip -o Lernlotse-App.zip && bash /opt/lernlotse/install.sh"
```

Das Skript installiert Docker, fragt Domain, Kontoname, Passwort und API-Schlüssel ab,
prüft DNS und freie Ports und startet die App.

## Installation von Hand (ca. 10 Minuten)

```bash
# 1. Docker installieren (falls noch nicht vorhanden)
curl -fsSL https://get.docker.com | sh

# 2. Ordner auf den Server kopieren (z. B. mit WinSCP nach /opt/lernlotse) und hineinwechseln
cd /opt/lernlotse

# 3. Einstellungen anlegen und ausfüllen (DOMAIN, ANTHROPIC_API_KEY, ADMIN_PASSWORD)
cp .env.example .env
nano .env

# 4. Datenordner anlegen (gehört dem App-Benutzer im Container)
mkdir -p data && chown 1000:1000 data

# 5. Starten
docker compose up -d --build

# Prüfen
docker compose ps
docker compose logs -f lernlotse
```

Danach `https://DEINE-DOMAIN` öffnen und mit `ADMIN_USER` / `ADMIN_PASSWORD` anmelden.
Unter **Konto → Familie** legst du die Konten für die Familie an.

## Auf dem Handy installieren

- **iPhone:** Seite in **Safari** öffnen → unten **Teilen** → **Zum Home-Bildschirm**.
- **Android:** Seite in **Chrome** öffnen → Hinweis „Installieren“ in der App antippen,
  oder Menü ⋮ → **App installieren**.

Die App öffnet sich dann im Vollbild mit eigenem Symbol. Bereits geladene Themen lassen sich auch ohne
Netz wiederholen; der Lernstand wird hochgeladen, sobald wieder Verbindung besteht.

## Kosten

Die App selbst kostet nichts. Für die KI zahlst du nur die Claude-API nach Verbrauch:
ein 30-seitiges Skript in Karten umzuwandeln kostet grob 0,10–0,30 €; ein Tutor-Gespräch wenige Cent.
Pro Person gilt ein Tageslimit (`AI_DAILY_LIMIT`). Zusätzlich kannst du in der Anthropic-Konsole ein
Monatslimit setzen.

## Datensicherung

Alle Daten liegen in einer Datei: `data/lernlotse.db`.

```bash
# tägliche Sicherung um 3 Uhr (crontab -e)
0 3 * * * sqlite3 /opt/lernlotse/data/lernlotse.db ".backup '/opt/lernlotse/backup-$(date +\%a).db'"
```

## Aktualisieren

Neue Dateien in den Ordner kopieren, dann:

```bash
docker compose up -d --build
```

## Funktionen

| Bereich | Was es tut |
|---|---|
| Lernen | Karteikarten, Bewertung Nochmal/Schwer/Gut/Leicht, FSRS-Wiederholung, Vorlesen |
| Quellenbeleg | Jede Karte hat ein Zitat; der Server prüft, ob es wörtlich im Material steht |
| Quiz | Multiple Choice mit plausiblen Ablenkern, Erklärung und Beleg |
| Tutor | Fragt ab, bewertet, hakt nach; schwierige Karten zuerst |
| Podcast | Dialog Lena/Max, vorgelesen mit der Stimme des Handys, Tempo einstellbar |
| Spickzettel | Formeln, Definitionen, Kernfakten auf einer Seite, kopierbar |
| Lernplan | Neue Karten gleichmäßig bis zum Vortag der Prüfung, 7-Tage-Vorschau |
| Material | PDF (auch Scans), Fotos, Word, Text; Import aus Anki (.apkg) und CSV |
| Schulbuch per ISBN | ISBN eintippen oder Strichcode fotografieren: Titel, Verlag, Cover (DNB, Open Library, Google Books) und Links zur legalen digitalen Ausgabe; freier Volltext nur bei gemeinfreien Büchern |
| Buchseiten scannen | Mehrere Seiten nacheinander fotografieren, KI liest Text samt Seitenzahlen; Seiten jederzeit zu einem Thema hinzufügen |
| Familie | Eigene Konten, private Themen, Themen als Kopie weitergeben |
| Werkzeuge | Periodensystem mit Suche |

## Technik

Python/FastAPI, SQLite, Caddy (automatisches HTTPS). Ohne Build-Schritt, ohne externe Abhängigkeiten im Browser.
Test ohne API-Schlüssel: `FAKE_AI=1` setzen – dann liefert die KI Platzhalter.

## Später: echte Store-Apps

Die Web-App lässt sich mit Capacitor in eine App für App Store und Google Play verpacken.
Dafür braucht es ein Apple-Entwicklerkonto (99 $/Jahr) und einen Mac für den iPhone-Build,
bzw. ein Google-Play-Konto (einmalig 25 $).
