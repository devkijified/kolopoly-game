#!/usr/bin/env node
/**
 * Renders the 4-scene looping 9:16 iOS install guide video (whot/public/install-guide.mp4)
 * using Playwright screenshots of clean HTML/CSS mock frames + ffmpeg H.264 encoding.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

process.env.PLAYWRIGHT_BROWSERS_PATH = process.env.PLAYWRIGHT_BROWSERS_PATH || '/workspace/wk-reg';
const pwPath = '/workspace/wkpw/t1.65.0/node_modules/playwright/index.mjs';
const { webkit } = await import(pwPath);

const repoRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const outMp4 = path.join(repoRoot, 'whot/public/install-guide.mp4');
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'whot-guide-vid-'));

const WHOT_ICON_SVG = `<svg viewBox="0 0 64 64" width="56" height="56" xmlns="http://www.w3.org/2000/svg">
  <rect width="64" height="64" rx="14" fill="#0B2A2A"/>
  <rect x="13" y="9" width="38" height="46" rx="6" fill="#FFB800" stroke="#10201c" stroke-width="3.5"/>
  <circle cx="32" cy="32" r="11" fill="none" stroke="#d92b2b" stroke-width="5.5"/>
</svg>`;

const GEAR_SVG = `<svg viewBox="0 0 80 80" width="96" height="96" xmlns="http://www.w3.org/2000/svg">
  <rect width="80" height="80" rx="20" fill="#8E8E93"/>
  <circle cx="40" cy="40" r="24" fill="none" stroke="#E5E5EA" stroke-width="6" stroke-dasharray="9 6.7"/>
  <circle cx="40" cy="40" r="15" fill="none" stroke="#FFFFFF" stroke-width="5"/>
  <circle cx="40" cy="40" r="6" fill="#636366"/>
</svg>`;

function frameHtml(stepIndex, title, subtitle, bodyHtml) {
  const segs = [0, 1, 2, 3].map((i) =>
    `<div class="seg ${i <= stepIndex ? 'on' : ''}"></div>`
  ).join('');
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    width: 432px; height: 768px; overflow: hidden;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
    background: linear-gradient(170deg, #0B2A2A 0%, #123F36 55%, #09201E 100%);
    color: #fffdf6;
    display: flex; flex-direction: column; padding: 26px 24px 28px;
  }
  .top-bar { display: flex; align-items: center; justify-content: space-between; margin-bottom: 14px; }
  .brand { font-size: 15px; font-weight: 800; letter-spacing: 0.08em; color: #FFB800; text-transform: uppercase; }
  .step-pill { background: rgba(255,184,0,0.18); border: 2px solid #FFB800; color: #FFE49E; font-size: 14px; font-weight: 800; padding: 4px 12px; border-radius: 999px; }
  .segs { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; margin-bottom: 22px; }
  .seg { height: 6px; border-radius: 999px; background: rgba(255,255,255,0.18); }
  .seg.on { background: #FFB800; }
  .caption {
    font-size: 36px; line-height: 1.12; font-weight: 900; color: #FFFFFF;
    letter-spacing: -0.02em; margin-bottom: 10px;
  }
  .caption .num { color: #FFB800; }
  .sub { font-size: 19px; line-height: 1.35; color: #D7EAE2; font-weight: 600; margin-bottom: 24px; }
  .stage {
    flex: 1; display: flex; flex-direction: column; justify-content: center; align-items: center;
  }
  .phone-card {
    width: 100%; background: #F2F2F7; color: #1C1C1E;
    border-radius: 26px; border: 4px solid #10201c;
    box-shadow: 0 18px 36px rgba(0,0,0,0.42);
    overflow: hidden; padding: 18px 16px 20px;
  }
  .ios-title { font-size: 26px; font-weight: 800; margin-bottom: 14px; color: #000; }
  .ios-group { background: #FFFFFF; border-radius: 14px; overflow: hidden; margin-bottom: 12px; }
  .ios-row { display: flex; align-items: center; gap: 12px; padding: 13px 14px; border-bottom: 1px solid #E5E5EA; }
  .ios-row:last-child { border-bottom: 0; }
  .avatar { width: 42px; height: 42px; border-radius: 50%; background: #AEAEB2; color: #fff; font-weight: 700; display: flex; align-items: center; justify-content: center; font-size: 18px; }
  .row-title { font-size: 17px; font-weight: 700; color: #1C1C1E; }
  .row-sub { font-size: 13px; color: #6E6E73; margin-top: 2px; }
  .chev { margin-left: auto; color: #C7C7CC; font-size: 22px; font-weight: 700; }
  .hl-row {
    background: #FFF7DB; border: 3.5px solid #FFB800; border-radius: 14px;
    display: flex; align-items: center; gap: 12px; padding: 15px 14px;
    box-shadow: 0 6px 18px rgba(255,184,0,0.35);
  }
  .tap-tag {
    margin-left: auto; background: #10201c; color: #FFB800;
    font-size: 13px; font-weight: 800; padding: 5px 10px; border-radius: 999px;
    white-space: nowrap;
  }
  .nav-bar {
    display: flex; align-items: center; justify-content: space-between;
    padding-bottom: 14px; margin-bottom: 14px; border-bottom: 1px solid #D1D1D6;
  }
  .nav-cancel { font-size: 16px; color: #007AFF; font-weight: 500; }
  .nav-title { font-size: 16px; font-weight: 800; color: #000; }
  .nav-install {
    font-size: 17px; font-weight: 900; color: #FFFFFF; background: #007AFF;
    padding: 7px 14px; border-radius: 10px;
    box-shadow: 0 0 0 4px #FFB800;
  }
  .profile-box {
    background: #fff; border-radius: 14px; padding: 16px;
    display: flex; align-items: center; gap: 14px;
  }
  .pill-steps {
    width: 100%; display: flex; flex-direction: column; gap: 12px;
  }
  .pill-step {
    background: #FFFFFF; color: #1C1C1E; border-radius: 16px; padding: 14px 16px;
    display: flex; align-items: center; gap: 14px; font-size: 19px; font-weight: 800;
    border: 2.5px solid #E5E5EA;
  }
  .pill-step.gold { background: #FFF7DB; border-color: #FFB800; }
  .pill-num {
    width: 34px; height: 34px; border-radius: 50%; background: #0B2A2A; color: #FFB800;
    display: flex; align-items: center; justify-content: center; font-size: 17px; font-weight: 900;
    flex: 0 0 auto;
  }
  .home-badge {
    margin-top: 16px; display: flex; align-items: center; gap: 14px;
    background: rgba(18,138,75,0.22); border: 2px solid #22c55e;
    border-radius: 18px; padding: 12px 16px; width: 100%;
  }
  .home-badge b { font-size: 18px; color: #fff; display: block; }
  .home-badge span { font-size: 14px; color: #d7eae2; }
  .big-icon-card {
    background: rgba(255,255,255,0.08); border: 2.5px solid rgba(255,184,0,0.45);
    border-radius: 28px; padding: 34px 28px; width: 100%;
    display: flex; flex-direction: column; align-items: center; text-align: center; gap: 18px;
  }
  .big-icon-label { font-size: 26px; font-weight: 800; color: #fff; }
  .big-icon-hint { font-size: 17px; color: #FFE49E; font-weight: 600; line-height: 1.4; }
  .foot-hint { text-align: center; font-size: 14px; color: rgba(255,253,246,0.65); margin-top: 16px; font-weight: 600; }
</style>
</head>
<body>
  <div class="top-bar">
    <div class="brand">WHOT INSTALL GUIDE</div>
    <div class="step-pill">Step ${stepIndex + 1} of 4</div>
  </div>
  <div class="segs">${segs}</div>
  <div class="caption">${title}</div>
  <div class="sub">${subtitle}</div>
  <div class="stage">${bodyHtml}</div>
  <div class="foot-hint">Follow along — this guide loops automatically</div>
</body>
</html>`;
}

const frames = [
  {
    name: 'frame1.png',
    duration: 3.0,
    html: frameHtml(
      0,
      '<span class="num">1.</span> Open Settings',
      'Leave Safari and tap the Settings app on your iPhone.',
      `<div class="big-icon-card">
        ${GEAR_SVG}
        <div class="big-icon-label">Settings</div>
        <div class="big-icon-hint">Swipe up from Safari, then open Settings.</div>
      </div>`
    ),
  },
  {
    name: 'frame2.png',
    duration: 3.0,
    html: frameHtml(
      1,
      '<span class="num">2.</span> Tap Profile Downloaded',
      'Look near the top of Settings, right under your name.',
      `<div class="phone-card">
        <div class="ios-title">Settings</div>
        <div class="ios-group">
          <div class="ios-row">
            <div class="avatar">Y</div>
            <div>
              <div class="row-title">Your Name</div>
              <div class="row-sub">Account, iCloud, and more</div>
            </div>
            <div class="chev">›</div>
          </div>
        </div>
        <div class="hl-row">
          <div>
            <div class="row-title">Profile Downloaded</div>
            <div class="row-sub">Whot — Ready to install</div>
          </div>
          <div class="tap-tag">TAP HERE</div>
        </div>
      </div>`
    ),
  },
  {
    name: 'frame3.png',
    duration: 3.0,
    html: frameHtml(
      2,
      '<span class="num">3.</span> Tap Install',
      'Tap Install in the top-right corner of the screen.',
      `<div class="phone-card">
        <div class="nav-bar">
          <span class="nav-cancel">Cancel</span>
          <span class="nav-title">Install Profile</span>
          <span class="nav-install">Install</span>
        </div>
        <div class="profile-box">
          ${WHOT_ICON_SVG}
          <div>
            <div class="row-title" style="font-size:20px">Whot</div>
            <div class="row-sub" style="font-size:15px">Kolopoly · Home Screen App</div>
          </div>
        </div>
      </div>`
    ),
  },
  {
    name: 'frame4.png',
    duration: 3.0,
    html: frameHtml(
      3,
      '<span class="num">4.</span> Enter passcode, tap Install, Done',
      'Confirm with your iPhone passcode to finish.',
      `<div class="pill-steps">
        <div class="pill-step"><span class="pill-num">1</span> Enter your iPhone passcode</div>
        <div class="pill-step gold"><span class="pill-num">2</span> Tap Install again</div>
        <div class="pill-step"><span class="pill-num">3</span> Tap Done</div>
      </div>
      <div class="home-badge">
        ${WHOT_ICON_SVG}
        <div>
          <b>Whot is on your Home Screen</b>
          <span>Open it from there for full screen</span>
        </div>
      </div>`
    ),
  },
];

const browser = await webkit.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 432, height: 768 }, deviceScaleFactor: 1 });

for (const f of frames) {
  await page.setContent(f.html, { waitUntil: 'load' });
  await page.screenshot({ path: path.join(tmpDir, f.name) });
}
await browser.close();

// Copy one frame to /workspace/whot-install-shots/video-frame.png if directory exists
fs.mkdirSync('/workspace/whot-install-shots', { recursive: true });
fs.copyFileSync(path.join(tmpDir, 'frame2.png'), '/workspace/whot-install-shots/video-frame.png');

const concatLines = [];
for (const f of frames) {
  concatLines.push(`file '${path.join(tmpDir, f.name)}'`);
  concatLines.push(`duration ${f.duration}`);
}
// Repeat last file per ffmpeg concat demuxer spec
concatLines.push(`file '${path.join(tmpDir, frames[frames.length - 1].name)}'`);
const concatFile = path.join(tmpDir, 'list.txt');
fs.writeFileSync(concatFile, concatLines.join('\n') + '\n');

execFileSync('ffmpeg', [
  '-y',
  '-f', 'concat',
  '-safe', '0',
  '-i', concatFile,
  '-vf', 'fps=24,format=yuv420p',
  '-c:v', 'libx264',
  '-profile:v', 'main',
  '-level', '3.1',
  '-crf', '26',
  '-preset', 'slow',
  '-movflags', '+faststart',
  '-t', '12.0',
  '-an',
  outMp4,
], { stdio: 'inherit' });

const stat = fs.statSync(outMp4);
console.log('Generated:', outMp4, stat.size, 'bytes');
fs.rmSync(tmpDir, { recursive: true, force: true });
