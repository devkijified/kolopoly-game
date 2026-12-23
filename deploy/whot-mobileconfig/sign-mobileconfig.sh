#!/usr/bin/env bash
set -euo pipefail

# Signs the Whot iOS Web Clip .mobileconfig using Caddy's Let's Encrypt certificate.
# Private key stays on the server and is never copied into the repo or logged.

APP_DIR="${APP_DIR:-/opt/kolopoly/app}"
CERT_BUNDLE="${CERT_BUNDLE:-/var/lib/caddy/.local/share/caddy/certificates/acme-v02.api.letsencrypt.org-directory/whot.kolopoly.fun/whot.kolopoly.fun.crt}"
KEY_FILE="${KEY_FILE:-/var/lib/caddy/.local/share/caddy/certificates/acme-v02.api.letsencrypt.org-directory/whot.kolopoly.fun/whot.kolopoly.fun.key}"
OUT_FILE="${OUT_FILE:-/var/lib/whot/ios.mobileconfig.signed}"
OUT_OWNER="${OUT_OWNER:-kolopoly:kolopoly}"

if [[ ! -r "$CERT_BUNDLE" ]]; then
  echo "error: certificate bundle not readable: $CERT_BUNDLE" >&2
  exit 1
fi
if [[ ! -r "$KEY_FILE" ]]; then
  echo "error: private key not readable: $KEY_FILE" >&2
  exit 1
fi

TMP_DIR="$(mktemp -d)"
chmod 700 "$TMP_DIR"
trap 'rm -rf "$TMP_DIR"' EXIT

# Split Caddy's bundled PEM into leaf cert (first cert) and intermediate chain (remaining certs).
awk '
  /-----BEGIN CERTIFICATE-----/ { n++ }
  n == 1 { print > leaf }
  n > 1  { print > chain }
' leaf="$TMP_DIR/leaf.pem" chain="$TMP_DIR/chain.pem" "$CERT_BUNDLE"

if [[ ! -s "$TMP_DIR/leaf.pem" ]]; then
  echo "error: no leaf certificate found in $CERT_BUNDLE" >&2
  exit 1
fi

node "$APP_DIR/whot/mobileconfig.js" --xml > "$TMP_DIR/unsigned.mobileconfig"

SIGN_ARGS=(
  smime -sign
  -in "$TMP_DIR/unsigned.mobileconfig"
  -out "$TMP_DIR/signed.mobileconfig"
  -signer "$TMP_DIR/leaf.pem"
  -inkey "$KEY_FILE"
  -nodetach
  -outform der
)
if [[ -s "$TMP_DIR/chain.pem" ]]; then
  SIGN_ARGS+=(-certfile "$TMP_DIR/chain.pem")
fi

openssl "${SIGN_ARGS[@]}"

install -d -m 755 "$(dirname "$OUT_FILE")"
TMP_OUT="$OUT_FILE.tmp.$$"
install -m 644 "$TMP_DIR/signed.mobileconfig" "$TMP_OUT"
if [[ "$(id -u)" -eq 0 && -n "$OUT_OWNER" ]]; then
  chown "$OUT_OWNER" "$TMP_OUT" 2>/dev/null || true
fi
mv -f "$TMP_OUT" "$OUT_FILE"
echo "Signed mobileconfig written to $OUT_FILE ($(wc -c < "$OUT_FILE") bytes)"
