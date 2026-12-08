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
if [[ "$K" == sk-ant-* ]]; then echo "API-Schlüssel: gesetzt (${#K} Zeichen)"; else echo "API-Schlüssel: FEHLT oder ungültig"; fi
echo

read -rp "Domain [lernlotse.org] – einfach die Enter-Taste drücken: " d; d=${d:-lernlotse.org}
setze DOMAIN "$d"

if [[ "$K" != sk-ant-* ]]; then
  echo "Den Claude-API-Schlüssel findest du auf console.anthropic.com (beginnt mit sk-ant-)."
  read -rsp "API-Schlüssel einfügen (Rechtsklick) oder nur Enter-Taste für später: " nk; echo
  if [[ "$nk" == sk-ant-* ]]; then setze ANTHROPIC_API_KEY "$nk"; echo "API-Schlüssel gespeichert.";
  elif [ -n "$nk" ]; then echo "Das sieht nicht wie ein Claude-Schlüssel aus – nicht gespeichert."; fi
fi

echo "Wird aktualisiert und neu gestartet ..."; docker compose up -d --build >/dev/null 2>&1 && echo "Neu gestartet."
echo
echo "Domain jetzt: $(wert DOMAIN)"
IP=$(curl -fsS4 https://api.ipify.org 2>/dev/null || true)
DNS=$(getent ahostsv4 "$(wert DOMAIN)" | awk '{print $1; exit}' || true)
if [ "$IP" = "$DNS" ]; then echo "DNS zeigt korrekt auf diesen Server ($IP)."
else echo "DNS zeigt noch nicht auf diesen Server (Server: $IP, Domain: ${DNS:-nichts}). A-Eintrag bei Strato setzen."; fi
