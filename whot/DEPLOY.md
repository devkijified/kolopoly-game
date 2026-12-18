# Whot on the OVH host

Whot is a third Node process beside Kolopoly and Onile. It does not
replace either game and it does not edit their Caddy sites. Give it
its own port, its own data directory, and a new site block for
`whot.kolopoly.fun`.

The process reads the Paystack and desk variables Kolopoly already
uses. Do not copy those secrets into git, into this file, or into the
journal.

| Variable | Where it comes from |
|---|---|
| `PAYSTACK_SECRET_KEY` | The existing Kolopoly env file. Server only. |
| `KP_ADMIN_TOKEN` | The existing ops desk key. Opens `/admin`. |
| `KP_AUTH_SECRET` | Same value as Kolopoly. Sign-in tokens and account ids match, so one email is one person on Kolopoly, Onile and Whot. |
| `RESEND_API_KEY`, `KP_MAIL_FROM` | Same mail setup as Kolopoly. The sign-in code is a 6 digit code. |
| `KP_PAYOUT_MODE` | `manual` (default) or `auto`, same as the game. |
| `PAYSTACK_API_BASE` | Optional. Leave unset in production. |
| `PORT` | `4380` for this service only. |
| `WHOT_PUBLIC_URL` | `https://whot.kolopoly.fun` |
| `WHOT_DATA_DIR` | `/var/lib/whot` (not Kolopoly's or Onile's data dir). |
| `WHOT_HOUSE_PERCENT` | Optional. Default `10`. |
| `WHOT_ADMIN_EMAIL` | Optional. Where a finished staked match is emailed. Default `kijified@gmail.com`. The mail goes out through the same Resend setup as sign-in (`RESEND_API_KEY`, `KP_MAIL_FROM`). |
| `WHOT_PAY_MODE` | Optional. `redirect` when a Paystack secret exists, else `off`. `test` is for tests only and must never be set in production. |
| `WHOT_TURN_SECONDS` | Optional. Default `30`. |
| `WHOT_RECONNECT_SECONDS` | Optional. Default `120`. How long a staked match pauses for a disconnected player. |

`WHOT_DATA_DIR` must not be Kolopoly's or Onile's data directory. The
apps would otherwise share `payments.json` and `payouts.json` and
overwrite each other's money records.

Winnings balances and their ledger live in `balances.json` in the same
data directory. It is player money: back it up with `payouts.json` and
`payments.json`, and never run a second Whot process against the same
data directory. Test payment mode writes `balances-test.json` instead,
so test prizes can never land in a real balance.

## 1. Service

Run it as a new systemd unit. Point one `EnvironmentFile` at the
existing Kolopoly env file, and a second file at Whot-only settings
(`PORT`, `WHOT_PUBLIC_URL`, `WHOT_DATA_DIR`, `WHOT_HOUSE_PERCENT`).
Do not paste secret values into the unit.

```
# /etc/systemd/system/whot.service
[Unit]
Description=Whot multiplayer card game
After=network.target

[Service]
WorkingDirectory=/opt/kolopoly/app
EnvironmentFile=/etc/kolopoly/env
EnvironmentFile=/etc/whot/env
ExecStart=/usr/bin/node whot/server.js
Restart=on-failure
User=kolopoly

[Install]
WantedBy=multi-user.target
```

`/etc/whot/env` only needs the Whot-specific lines, for example:

```
PORT=4380
WHOT_PUBLIC_URL=https://whot.kolopoly.fun
WHOT_DATA_DIR=/var/lib/whot
WHOT_HOUSE_PERCENT=10
```

Then:

```
sudo mkdir -p /var/lib/whot
sudo chown kolopoly:kolopoly /var/lib/whot
sudo systemctl daemon-reload
sudo systemctl enable --now whot
```

Leave port 4380 off the public firewall. Caddy is the only public
listener.

Check `GET /api/health`. `payMode: "redirect"` means the Paystack
secret is present. The response never includes the secret.

## 2. DNS

Add one A record for the host `whot` on `kolopoly.fun`, pointing at
`40.160.155.6`, the same machine that serves Kolopoly and Onile. Do
not change the apex, `www`, or `onile` records.

## 3. Caddy

Add a new site file. Do not edit the existing Kolopoly or Onile site
blocks. The WebSocket upgrade rides the same reverse proxy.

```
# /etc/caddy/sites/whot.caddy
whot.kolopoly.fun {
	encode gzip
	reverse_proxy 127.0.0.1:4380
}
```

If the main Caddyfile already imports a sites directory, the new file
is enough. If it does not, add a single import line and do not touch
any other site:

```
import /etc/caddy/sites/whot.caddy
```

`sudo caddy validate --config /etc/caddy/Caddyfile` then reload Caddy.

## 4. Deploy script

The box deploy timer runs `/opt/kolopoly/deploy.sh` every 5 minutes:
it fetches `main`, fast-forwards the checkout in `/opt/kolopoly/app`,
runs `npm install`, and restarts the services whose code changed.
Add Whot to that selective restart so a change under `whot/` (or a
shared module Whot imports: `auth.js`, `mailer.js`, `paystack.js`,
`pay-provider.js`, `payouts.js`) restarts only the Whot service.

Capture the revision before the fast-forward, then compare after it.
In `/opt/kolopoly/deploy.sh`, before the pull:

```bash
cd /opt/kolopoly/app
OLD_REV="$(git rev-parse HEAD)"
# ... existing fetch, fast-forward and npm install steps ...
NEW_REV="$(git rev-parse HEAD)"
CHANGED="$(git diff --name-only "$OLD_REV" "$NEW_REV")"
```

Then with the other selective restarts:

```bash
if printf '%s\n' "$CHANGED" | grep -Eq '^(whot/|auth\.js$|mailer\.js$|paystack\.js$|pay-provider\.js$|payouts\.js$)'; then
  systemctl restart whot
fi
```

Kolopoly's own restart check must skip both service folders, so a
Whot-only or Onile-only merge never restarts live Kolopoly tables:

```bash
if [ -n "$CHANGED" ] && printf '%s\n' "$CHANGED" | grep -qvE '^(onile/|whot/)'; then
  systemctl restart kolopoly
fi
```

If the script already computes a changed-file list for Kolopoly and
Onile, reuse that list in the `grep` instead of adding a second one.
A Whot-only merge must not restart Kolopoly or Onile, and a
Kolopoly-only merge must not restart Whot mid-match.

## 5. Paystack

Leave the Kolopoly webhook URL where it is
(`https://kolopoly.fun/api/paystack/webhook`). Whot confirms each
payment with `GET /transaction/verify/:reference` when the player
returns, and again on a reconcile sweep. A signed webhook to
`https://whot.kolopoly.fun/api/paystack/webhook` is also accepted. Do
not point the existing webhook away from Kolopoly unless you have a
second Paystack business for Whot.

Callback URLs are sent per transaction:
`https://whot.kolopoly.fun/r/CODE`.

Payouts reuse the game's payout queue. With `KP_PAYOUT_MODE=manual`
the winner submits a verified Nigerian bank account, presses
Collect, and the prize waits on `/admin` with copy buttons for the
bank, account number and verified name, plus Mark Paid. The house is
emailed at `WHOT_ADMIN_EMAIL` when a staked match finishes. Refunds
for a paid seat that never starts go back through the original
Paystack transaction.

Transfers still need a Paystack business that is allowed to transfer,
a funded balance, and transfer OTP turned off, same as Kolopoly
prizes.

## 6. Match rules on the box

- Free tables may use bots. A bot can fill an empty seat or hold an
  AFK seat, and the player reclaims the seat on return.
- Staked tables never put a bot in a paid seat. A disconnect pauses
  the match with a reconnect countdown (`WHOT_RECONNECT_SECONDS`).
  No reconnect means forfeit. Three turn timeouts also forfeit.
- A paid player who leaves before the match starts is refunded
  through the original transaction. A staked lobby that never starts
  closes after 2 hours and refunds every paid seat.
- Table rules lock the moment the first stake is paid.
