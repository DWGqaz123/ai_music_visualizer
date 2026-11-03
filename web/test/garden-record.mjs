// Screen recording of the garden while playing, via Chrome's screencast (video only; headless
// Chrome has no audio capture). Frames are timestamped and encoded with the system ffmpeg.
// Usage: node test/garden-record.mjs <outDir> [start=40] [end=60]
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright-core';

const [out = 'garden-rec', start = '40', end = '60'] = process.argv.slice(2);
const frames = `${out}/frames-${start}-${end}`;
mkdirSync(frames, { recursive: true });
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--autoplay-policy=no-user-gesture-required', '--enable-gpu', '--ignore-gpu-blocklist'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
await page.goto('http://localhost:5322/garden.html');
await page.waitForFunction(() => window.soundscape, null, { timeout: 60000 });
await page.keyboard.press('KeyH');
await page.evaluate((t) => window.soundscape.player.seek(t), Number(start));
await page.waitForTimeout(500);

const cdp = await page.context().newCDPSession(page);
const list = [];
cdp.on('Page.screencastFrame', async ({ data, metadata, sessionId }) => {
  const name = `f${String(list.length).padStart(5, '0')}.jpg`;
  writeFileSync(`${frames}/${name}`, Buffer.from(data, 'base64'));
  list.push({ name, ts: metadata.timestamp });
  await cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
});
await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 90, everyNthFrame: 1 });
await page.evaluate(() => window.soundscape.player.play());
await page.waitForTimeout((Number(end) - Number(start)) * 1000 + 300);
await cdp.send('Page.stopScreencast');
const reached = await page.evaluate(() => window.soundscape.player.time());
await browser.close();

// ffconcat with real frame durations
const lines = ['ffconcat version 1.0'];
list.forEach((f, i) => {
  lines.push(`file '${f.name}'`);
  lines.push(`duration ${((list[i + 1]?.ts ?? f.ts + 1 / 30) - f.ts).toFixed(4)}`);
});
writeFileSync(`${frames}/list.txt`, lines.join('\n'));
const mp4 = `${out}/garden-${start}-${end}.mp4`;
spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', `${frames}/list.txt`, '-vf', 'fps=30,format=yuv420p', '-c:v', 'libx264', '-crf', '20', mp4], { stdio: 'inherit' });
const span = list.length ? list.at(-1).ts - list[0].ts : 0;
console.log(`${list.length} frames over ${span.toFixed(1)} s (${(list.length / span).toFixed(1)} fps captured), song reached ${reached.toFixed(2)} s -> ${mp4}`);
