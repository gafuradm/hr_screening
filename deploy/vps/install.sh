#!/usr/bin/env bash
set -Eeuo pipefail

if [ "$(id -u)" -ne 0 ]; then
  echo 'Run this installer as root.' >&2
  exit 1
fi

ROOT=/opt/qadam
API_HOST="${1:-_}"
ENV_FILE=/etc/qadam/qadam.env

case "$API_HOST" in
  ''|*[!A-Za-z0-9._-]*) echo 'Usage: install.sh api-hostname-or-ip' >&2; exit 2 ;;
 esac

apt-get update
DEBIAN_FRONTEND=noninteractive apt-get install -y python3 python3-venv python3-pip nginx curl

id qadam >/dev/null 2>&1 || useradd --system --home "$ROOT" --shell /usr/sbin/nologin qadam
mkdir -p "$ROOT" /var/lib/qadam /etc/qadam
chown -R qadam:qadam "$ROOT" /var/lib/qadam

if [ ! -f "$ROOT/backend/requirements.txt" ]; then
  echo "Missing $ROOT/backend/requirements.txt" >&2
  exit 1
fi

if [ ! -x "$ROOT/.venv/bin/python" ]; then
  runuser -u qadam -- python3 -m venv "$ROOT/.venv"
fi
runuser -u qadam -- "$ROOT/.venv/bin/pip" install --upgrade pip
runuser -u qadam -- "$ROOT/.venv/bin/pip" install -r "$ROOT/backend/requirements.txt"

if [ ! -f "$ENV_FILE" ]; then
  install -o root -g root -m 600 "$ROOT/deploy/vps/qadam.env.example" "$ENV_FILE"
  echo "Created $ENV_FILE. Add A6API_API_KEY and the final CORS origin, then rerun this script."
  exit 0
fi

if grep -q '^A6API_API_KEY=REPLACE_ON_SERVER_ONLY$' "$ENV_FILE"; then
  echo "Set A6API_API_KEY in $ENV_FILE before starting Qadam." >&2
  exit 1
fi

sed "s/server_name api.example.com;/server_name $API_HOST;/" \
  "$ROOT/deploy/vps/nginx-qadam.conf" > /etc/nginx/sites-available/qadam
ln -sfn /etc/nginx/sites-available/qadam /etc/nginx/sites-enabled/qadam
rm -f /etc/nginx/sites-enabled/default

install -m 644 "$ROOT/deploy/vps/qadam-api.service" /etc/systemd/system/qadam-api.service
install -m 644 "$ROOT/deploy/vps/qadam-worker.service" /etc/systemd/system/qadam-worker.service
nginx -t
systemctl daemon-reload
systemctl enable --now qadam-api qadam-worker nginx
curl --fail --silent --show-error http://127.0.0.1:8000/health
printf '\nQadam API and worker are running.\n'
