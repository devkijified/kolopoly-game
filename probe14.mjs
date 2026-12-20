// Throwaway probe: what capability signals does the rig report per class?
import { createRequire } from 'node:module';
const require2 = createRequire('/home/hatch/workspace/mobile-rig/package.json');
const puppeteer = require2('puppeteer-core');
const CHROME = '/home/hatch/workspace/mobile-rig/browsers/chrome/linux-155.0.8059.84/chrome-linux64/chrome';
const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox', '--ignore-certificate-errors'] });
async function probe(tag, viewport, ua) {
  const ctx = await browser.createBrowserContext();
  const page = await ctx.newPage();
  if (viewport) await page.setViewport(viewport);
  if (ua) await page.setUserAgent(ua);
  await page.goto('about:blank');
  const sig = await page.evaluate(() => {
    const c = document.createElement('canvas');
    const gl = c.getContext('webgl2') || c.getContext('webgl');
    let renderer = '', vendor = '';
    if (gl) {
      const ext = gl.getExtension('WEBGL_debug_renderer_info');
      if (ext) { renderer = String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)); vendor = String(gl.getParameter(ext.UNMASKED_VENDOR_WEBGL)); }
    }
    const conn = navigator.connection || {};
    return {
      dpr: window.devicePixelRatio, cores: navigator.hardwareConcurrency, mem: navigator.deviceMemory || 0,
      renderer, vendor, ua: navigator.userAgent.slice(0, 60),
      saveData: !!conn.saveData, effectiveType: conn.effectiveType || '', downlink: conn.downlink || 0,
      screen: [window.screen.width, window.screen.height]
    };
  });
  console.log(tag, JSON.stringify(sig, null, 1));
  await ctx.close();
}
await probe('iphone-dsf3', { width: 390, height: 844, deviceScaleFactor: 3, isMobile: true, hasTouch: true },
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1');
await probe('weak-dsf1', { width: 360, height: 740, deviceScaleFactor: 1, isMobile: true, hasTouch: true },
  'Mozilla/5.0 (Linux; Android 10; SM-A105F) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36');
await probe('desktop-default', null, null);
await browser.close();
process.exit(0);
