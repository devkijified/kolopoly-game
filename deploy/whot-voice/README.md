# Kolopoly Whot Voice Chat — TURN/STUN Server Setup (OVH 40.160.155.6)

Whot voice chat uses WebRTC peer-to-peer audio for up to 6 players with signaling over the existing `/ws` WebSocket. Players on strict mobile carrier NATs (MTN/Airtel/Glo CGNAT) need a TURN relay so audio always connects.

This guide installs `coturn` on the OVH server (`40.160.155.6`) using time-limited HMAC-SHA1 credentials issued by `POST /api/voice/ice`.

> **Never commit the TURN secret to git.** Store it only in `/etc/whot/env` and `/etc/turnserver.conf`.

---

## 1. DNS (Cloudflare)

Create an **A** record for `turn.kolopoly.fun`:

- **Type:** `A`
- **Name:** `turn`
- **Content:** `40.160.155.6`
- **Proxy status:** **DNS only (grey cloud)** — Cloudflare's orange-cloud proxy does not forward STUN/TURN UDP traffic.

---

## 2. Firewall Ports (UFW + OVH Network Firewall)

Open the STUN/TURN signaling ports and UDP media relay range:

```bash
# STUN / TURN
sudo ufw allow 3478/udp comment "coturn STUN/TURN UDP"
sudo ufw allow 3478/tcp comment "coturn STUN/TURN TCP"

# TURNS (TLS/DTLS)
sudo ufw allow 5349/tcp comment "coturn TURNS TLS"
sudo ufw allow 5349/udp comment "coturn TURNS DTLS"

# TURN media relay UDP port range
sudo ufw allow 49152:65535/udp comment "coturn media relay"

sudo ufw status numbered
```

If the OVH Network Firewall is enabled in the OVH control panel for `40.160.155.6`, add the same rules there:
- `UDP 3478`, `TCP 3478`
- `TCP 5349`, `UDP 5349`
- `UDP 49152-65535`

---

## 3. Caddy Changes (`/etc/caddy/Caddyfile`)

1. Add a minimal site block for `turn.kolopoly.fun` so Caddy automatically obtains and renews a Let's Encrypt TLS certificate for TURNS (port 5349):

```caddy
turn.kolopoly.fun {
    respond "Whot TURN" 200
}
```

2. On the existing `whot.kolopoly.fun` block:
   - `/ws` is already reverse-proxied to `127.0.0.1:4380`, which carries WebRTC signaling.
   - If you send a `Permissions-Policy` header on `whot.kolopoly.fun`, make sure it allows `microphone=(self)` (do not set `microphone=()`).

Reload Caddy:

```bash
sudo caddy validate --config /etc/caddy/Caddyfile
sudo systemctl reload caddy
```

---

## 4. Install and Configure `coturn`

```bash
sudo apt-get update
sudo apt-get install -y coturn

# Enable the coturn daemon in Debian/Ubuntu default file
sudo sed -i 's/^#\?TURNSERVER_ENABLED=.*/TURNSERVER_ENABLED=1/' /etc/default/coturn

# Prepare log and cert directories
sudo mkdir -p /var/log/turnserver /etc/coturn/certs
sudo chown turnserver:turnserver /var/log/turnserver /etc/coturn/certs
sudo chmod 750 /etc/coturn/certs
```

Copy the Let's Encrypt cert that Caddy issued for `turn.kolopoly.fun` into `/etc/coturn/certs` (and add a daily cron/systemd timer to refresh it on renewal):

```bash
CADDY_CERT_DIR="/var/lib/caddy/.local/share/caddy/certificates/acme-v02.api.letsencrypt.org-directory/turn.kolopoly.fun"
sudo cp "${CADDY_CERT_DIR}/turn.kolopoly.fun.crt" /etc/coturn/certs/fullchain.pem
sudo cp "${CADDY_CERT_DIR}/turn.kolopoly.fun.key" /etc/coturn/certs/privkey.pem
sudo chown root:turnserver /etc/coturn/certs/fullchain.pem /etc/coturn/certs/privkey.pem
sudo chmod 640 /etc/coturn/certs/fullchain.pem /etc/coturn/certs/privkey.pem
```

Optional daily cert-sync cron (runs as root, reloads coturn only if cert changed):

```bash
cat <<'EOF' | sudo tee /etc/cron.daily/coturn-cert-sync >/dev/null
#!/usr/bin/env bash
set -euo pipefail
SRC="/var/lib/caddy/.local/share/caddy/certificates/acme-v02.api.letsencrypt.org-directory/turn.kolopoly.fun"
DST="/etc/coturn/certs"
if [ -f "$SRC/turn.kolopoly.fun.crt" ] && ! cmp -s "$SRC/turn.kolopoly.fun.crt" "$DST/fullchain.pem"; then
  cp "$SRC/turn.kolopoly.fun.crt" "$DST/fullchain.pem"
  cp "$SRC/turn.kolopoly.fun.key" "$DST/privkey.pem"
  chown root:turnserver "$DST/fullchain.pem" "$DST/privkey.pem"
  chmod 640 "$DST/fullchain.pem" "$DST/privkey.pem"
  systemctl reload-or-restart coturn
fi
EOF
sudo chmod 755 /etc/cron.daily/coturn-cert-sync
```

Generate a fresh 32-byte shared secret and install the config:

```bash
TURN_SECRET="$(openssl rand -hex 32)"

# Install turnserver.conf from the repo
sudo cp /opt/kolopoly/app/deploy/whot-voice/turnserver.conf /etc/turnserver.conf
sudo sed -i "s|__REPLACE_WITH_WHOT_TURN_SECRET__|${TURN_SECRET}|g" /etc/turnserver.conf
sudo chown root:turnserver /etc/turnserver.conf
sudo chmod 640 /etc/turnserver.conf

# Append TURN env vars to /etc/whot/env (never commit this file)
cat <<EOF | sudo tee -a /etc/whot/env >/dev/null
WHOT_TURN_SECRET=${TURN_SECRET}
WHOT_TURN_URLS=turn:turn.kolopoly.fun:3478?transport=udp,turn:turn.kolopoly.fun:3478?transport=tcp,turns:turn.kolopoly.fun:5349?transport=tcp
WHOT_TURN_TTL=3600
EOF
unset TURN_SECRET
```

---

## 5. Systemd Override & Start

```bash
sudo mkdir -p /etc/systemd/system/coturn.service.d
sudo cp /opt/kolopoly/app/deploy/whot-voice/coturn.service.d-override.conf /etc/systemd/system/coturn.service.d/override.conf

sudo systemctl daemon-reload
sudo systemctl enable --now coturn
sudo systemctl restart whot
```

---

## 6. Verify

```bash
# Check coturn is listening on 3478 (UDP/TCP) and 5349 (TCP/UDP)
sudo ss -tulpn | grep -E '3478|5349'
sudo systemctl status coturn --no-pager
sudo tail -n 30 /var/log/turnserver/turnserver.log
```

Then confirm the Whot service issues time-limited TURN credentials for a table member (never unauthenticated):

```bash
# Unauthenticated call must return 401
curl -sS -i -X POST https://whot.kolopoly.fun/api/voice/ice -H "Content-Type: application/json" -d '{"code":"TEST"}'
```
