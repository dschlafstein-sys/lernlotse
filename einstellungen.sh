#!/usr/bin/env bash
# Lernlotse – Einstellungen prüfen und ändern (Domain, API-Schlüssel), danach Neustart.
set -uo pipefail
cd "$(dirname "$0")"
[ -f .env ] || { echo "Keine .env gefunden – bitte zuerst install.sh ausführen."; exit 1; }

wert(){ grep -E "^$1=" .env | head -1 | cut -d= -f2-; }
setze(){ grep -vE "^$1=" .env > .env.tmp; printf '%s=%s\n' "$1" "$2" >> .env.tmp; mv .env.tmp .env; chmod 600 .env; }

echo "=== Aktuelle Einstellungen ==="
echo "Domain:        $(wert DOMAIN)"
echo "Kontoname:     $(wert ADMIN_USER)"
K=$(wert ANTHROPIC_API_KEY)
if [[ "$K" == sk-ant-* ]]; then echo "API-Schlüssel: gesetzt (${#K} Zeichen)"; else echo "API-Schlüssel: FEHLT oder ungültig – wird gleich abgefragt"; fi
echo

read -rp "Domain [lernlotse.org] – einfach die Enter-Taste drücken: " d; d=${d:-lernlotse.org}
setze DOMAIN "$d"

neu=""
if [[ "$K" == sk-ant-* ]]; then
  read -rp "Neuen API-Schlüssel eintragen? (j/N): " a; [[ "$a" =~ ^[jJyY] ]] && neu=1
else neu=1; fi
if [ -n "$neu" ]; then
  printf '\e[?2004l'   # Einfüge-Markierungen des Terminals abschalten
  echo "Den Schlüssel erstellst du auf console.anthropic.com → API Keys. Er beginnt mit sk-ant-usr- (oder sk-ant-api03-) und ist rund 100 Zeichen lang."
  read -rsp "API-Schlüssel einfügen (Rechtsklick) und Enter, oder nur Enter für später: " nk; echo
  nk=$(printf '%s' "$nk" | sed -e 's/\x1b\[[0-9;]*[~A-Za-z]//g' -e 's/\[20[01]~//g' | tr -cd 'A-Za-z0-9_-')
  if [[ "$nk" == sk-ant-* ]] && [ ${#nk} -ge 60 ] && [ ${#nk} -le 300 ]; then
    setze ANTHROPIC_API_KEY "$nk"; echo "API-Schlüssel gespeichert (${#nk} Zeichen)."
  elif [ -n "$nk" ]; then echo "Das ist kein API-Schlüssel (muss mit sk-ant- beginnen, ${#nk} Zeichen erkannt) – nicht gespeichert."; fi
fi

echo "Wird aktualisiert und neu gestartet ..."; docker compose up -d --build >/dev/null 2>&1 && echo "Neu gestartet."
echo
read -rp "Passwort eines Kontos neu setzen (z. B. vergessen)? (j/N): " a
if [[ "$a" =~ ^[jJyY] ]]; then
  read -rp "Kontoname [$(wert ADMIN_USER)]: " un; un=${un:-$(wert ADMIN_USER)}
  while true; do
    read -rsp "Neues Passwort (mind. 8 Zeichen, wird nicht angezeigt): " p1; echo
    read -rsp "Neues Passwort wiederholen: " p2; echo
    p1=$(printf '%s' "$p1" | sed -e 's/\x1b\[[0-9;]*[~A-Za-z]//g'); p2=$(printf '%s' "$p2" | sed -e 's/\x1b\[[0-9;]*[~A-Za-z]//g')
    if [ "$p1" != "$p2" ]; then echo "Die beiden Eingaben sind verschieden – bitte noch einmal."; continue; fi
    if [ ${#p1} -lt 8 ]; then echo "Mindestens 8 Zeichen – bitte noch einmal."; continue; fi
    break
  done
  sleep 3
  printf '%s' "$p1" | docker compose cp reset-pw.py lernlotse:/srv/reset-pw.py >/dev/null 2>&1
  printf '%s' "$p1" | docker compose exec -T lernlotse python /srv/reset-pw.py "$un"
  unset p1 p2
fi
echo
echo "Domain jetzt: $(wert DOMAIN)"
IP=$(curl -fsS4 https://api.ipify.org 2>/dev/null || true)
DNS=$(getent ahostsv4 "$(wert DOMAIN)" | awk '{print $1; exit}' || true)
if [ "$IP" = "$DNS" ]; then echo "DNS zeigt korrekt auf diesen Server ($IP)."
else echo "DNS zeigt noch nicht auf diesen Server (Server: $IP, Domain: ${DNS:-nichts}). A-Eintrag bei Strato setzen."; fi
