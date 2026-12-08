#!/usr/bin/env bash
# Lernlotse – Einrichtung auf dem Server in einem Schritt.
# Aufruf auf dem VPS (als root):  bash install.sh
set -euo pipefail
cd "$(dirname "$0")"

gruen(){ printf '\033[32m%s\033[0m\n' "$*"; }
gelb(){ printf '\033[33m%s\033[0m\n' "$*"; }
rot(){ printf '\033[31m%s\033[0m\n' "$*"; }

[ "$(id -u)" = 0 ] || { rot "Bitte als root ausführen (sudo bash install.sh)."; exit 1; }

# 1. Docker
if ! command -v docker >/dev/null 2>&1; then
  gelb "Docker wird installiert …"
  curl -fsSL https://get.docker.com | sh
fi
docker compose version >/dev/null 2>&1 || { rot "docker compose fehlt. Bitte Docker aktualisieren."; exit 1; }
gruen "Docker ist bereit."

# 2. Ports 80/443 frei?
if ss -ltn '( sport = :80 or sport = :443 )' | grep -q LISTEN; then
  if ! docker compose ps 2>/dev/null | grep -q caddy; then
    rot "Port 80 oder 443 ist schon belegt (z. B. durch den Leitstand oder einen anderen Webserver):"
    ss -ltnp '( sport = :80 or sport = :443 )' || true
    rot "Abbruch, damit nichts Bestehendes gestört wird. Dann braucht es eine gemeinsame Weiche – bitte melden."
    exit 1
  fi
fi

# 3. Einstellungen
if [ ! -f .env ]; then
  cp .env.example .env
  read -rp "Domain [lernlotse.org] – einfach die Enter-Taste drücken: " dom; dom=${dom:-lernlotse.org}
  read -rp "Name für dein Konto [admin]: " adm; adm=${adm:-admin}
  while :; do read -rsp "Passwort für dein Konto (mind. 8 Zeichen): " pw; echo; [ ${#pw} -ge 8 ] && break; rot "Zu kurz."; done
  read -rsp "Claude-API-Schlüssel (sk-ant-…, kann auch später in .env): " key; echo
  # Werte ohne sed setzen, damit Sonderzeichen im Passwort nichts kaputt machen
  grep -vE '^(DOMAIN|ADMIN_USER|ADMIN_PASSWORD|ANTHROPIC_API_KEY)=' .env > .env.tmp
  { printf 'DOMAIN=%s\nADMIN_USER=%s\nADMIN_PASSWORD=%s\nANTHROPIC_API_KEY=%s\n' "$dom" "$adm" "$pw" "$key"; cat .env.tmp; } > .env
  rm -f .env.tmp
  chmod 600 .env
  gruen "Einstellungen gespeichert in $(pwd)/.env"
else
  gelb ".env existiert schon – wird unverändert verwendet."
fi
DOMAIN=$(grep '^DOMAIN=' .env | cut -d= -f2)

# 4. DNS prüfen
IP=$(curl -fsS4 https://api.ipify.org || true)
DNS=$(getent ahostsv4 "$DOMAIN" | awk '{print $1; exit}' || true)
if [ -n "$IP" ] && [ "$IP" != "$DNS" ]; then
  gelb "Achtung: $DOMAIN zeigt auf '${DNS:-nichts}', dieser Server hat $IP."
  gelb "Bitte bei Strato einen A-Eintrag für $DOMAIN auf $IP setzen. Das Zertifikat kommt erst danach."
fi

# 5. Starten
mkdir -p data && chown 1000:1000 data
docker compose up -d --build
gruen "Fertig. Die App startet unter https://$DOMAIN"
gelb "Erstes Zertifikat: bis zu 1–2 Minuten nach korrektem DNS. Logs: docker compose logs -f"
