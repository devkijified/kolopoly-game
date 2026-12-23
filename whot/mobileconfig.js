'use strict';

const fs = require('fs');
const path = require('path');

const DEFAULT_PUBLIC_URL = 'https://whot.kolopoly.fun';
const DEFAULT_ICON_PATH = path.join(__dirname, 'public', 'icons', 'apple-touch-icon-180.png');
const PROFILE_UUID = '6E8C4B2A-7F13-4E9D-9C41-2A7F5E8B3D10';
const WEBCLIP_UUID = '9B41D3E2-5C80-4A67-8E12-7D3F9A0C6B44';

function xmlEsc(str) {
  return String(str == null ? '' : str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function wrapBase64(b64, width = 76) {
  const clean = String(b64 || '').replace(/\s+/g, '');
  const lines = [];
  for (let i = 0; i < clean.length; i += width) {
    lines.push(clean.slice(i, i + width));
  }
  return lines.join('\n');
}

function buildMobileconfigXml(opts = {}) {
  const publicUrl = String(opts.publicUrl || process.env.WHOT_PUBLIC_URL || DEFAULT_PUBLIC_URL).replace(/\/+$/, '');
  const clipUrl = publicUrl + '/?src=profile';
  const iconPath = opts.iconPath || DEFAULT_ICON_PATH;
  const iconB64 = opts.iconBase64 != null
    ? opts.iconBase64
    : fs.readFileSync(iconPath).toString('base64');

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    '<dict>',
    '  <key>PayloadContent</key>',
    '  <array>',
    '    <dict>',
    '      <key>FullScreen</key>',
    '      <true/>',
    '      <key>Icon</key>',
    '      <data>',
    wrapBase64(iconB64),
    '      </data>',
    '      <key>IgnoreManifestScope</key>',
    '      <false/>',
    '      <key>IsRemovable</key>',
    '      <true/>',
    '      <key>Label</key>',
    '      <string>Whot</string>',
    '      <key>PayloadDescription</key>',
    '      <string>Adds the Whot by Kolopoly icon to your Home Screen.</string>',
    '      <key>PayloadDisplayName</key>',
    '      <string>Whot</string>',
    '      <key>PayloadIdentifier</key>',
    '      <string>fun.kolopoly.whot.webclip.app</string>',
    '      <key>PayloadOrganization</key>',
    '      <string>Kolopoly</string>',
    '      <key>PayloadType</key>',
    '      <string>com.apple.webClip.managed</string>',
    '      <key>PayloadUUID</key>',
    '      <string>' + WEBCLIP_UUID + '</string>',
    '      <key>PayloadVersion</key>',
    '      <integer>1</integer>',
    '      <key>Precomposed</key>',
    '      <true/>',
    '      <key>URL</key>',
    '      <string>' + xmlEsc(clipUrl) + '</string>',
    '    </dict>',
    '  </array>',
    '  <key>PayloadDescription</key>',
    '  <string>Adds Whot by Kolopoly to your iPhone Home Screen so it opens full screen like an app. You can remove it at any time.</string>',
    '  <key>PayloadDisplayName</key>',
    '  <string>Whot by Kolopoly</string>',
    '  <key>PayloadIdentifier</key>',
    '  <string>fun.kolopoly.whot.webclip.profile</string>',
    '  <key>PayloadOrganization</key>',
    '  <string>Kolopoly</string>',
    '  <key>PayloadRemovalDisallowed</key>',
    '  <false/>',
    '  <key>PayloadType</key>',
    '  <string>Configuration</string>',
    '  <key>PayloadUUID</key>',
    '  <string>' + PROFILE_UUID + '</string>',
    '  <key>PayloadVersion</key>',
    '  <integer>1</integer>',
    '</dict>',
    '</plist>',
    '',
  ].join('\n');
}

function readSignedProfile(signedPath) {
  if (!signedPath) return null;
  try {
    const buf = fs.readFileSync(signedPath);
    if (buf && buf.length > 0) return buf;
  } catch (e) { /* fall back to unsigned XML */ }
  return null;
}

if (require.main === module) {
  if (process.argv.includes('--xml')) {
    process.stdout.write(buildMobileconfigXml());
  } else {
    console.error('Usage: node whot/mobileconfig.js --xml');
    process.exit(1);
  }
}

module.exports = {
  PROFILE_UUID,
  WEBCLIP_UUID,
  buildMobileconfigXml,
  readSignedProfile,
};
