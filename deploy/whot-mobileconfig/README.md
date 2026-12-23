# Whot Signed iOS Web Clip (.mobileconfig)

`whot/server.js` serves `GET /install/ios.mobileconfig` with `Content-Type: application/x-apple-aspen-config`.

When `/var/lib/whot/ios.mobileconfig.signed` exists, the server serves that DER-encoded CMS-signed profile. Otherwise it falls back to the unsigned XML plist.

## One-time server install (OVH)

Merging to `main` auto-deploys the app code via `/opt/kolopoly/deploy.sh`, which **does not** install systemd units. Run these commands once as `root` on the OVH server after merge:

```bash
chmod +x /opt/kolopoly/app/deploy/whot-mobileconfig/sign-mobileconfig.sh
cp /opt/kolopoly/app/deploy/whot-mobileconfig/whot-mobileconfig-sign.service /etc/systemd/system/
cp /opt/kolopoly/app/deploy/whot-mobileconfig/whot-mobileconfig-sign.path /etc/systemd/system/
cp /opt/kolopoly/app/deploy/whot-mobileconfig/whot-mobileconfig-sign.timer /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now whot-mobileconfig-sign.path whot-mobileconfig-sign.timer
systemctl start whot-mobileconfig-sign.service
```

Verify:

```bash
ls -la /var/lib/whot/ios.mobileconfig.signed
curl -sI https://whot.kolopoly.fun/install/ios.mobileconfig | grep -i content-type
```
