// Deep layer end to end in the real app, with a mock MVSEP server that answers with stems you already
// have (so no account, key or credits): key + notice, analyse, the real local pipeline (analysis/deep.py),
// the switch at a bar line while playing, the cache, stems after reopening, the work folder emptied.
//   node test/deep-e2e.mjs <outDir> <song.flac> <stems dir: sw/*.wav, drumsep/*.flac, transkun/*.mid*> [mode]
// The stems must come from that same song (for example a curated song's local BS-Roformer-SW output, its
// DrumSep download and its Transkun MIDI). Needs the web dev server (cd web && npx vite) and uv.
// mode (what the song in the stems dir has; see MODES below for what is checked):
//   (none)        vocals, drums, bass, piano: no string ring
//   piano-guitar  also a guitar: the piano rings from Transkun and the string ring from the guitar
//   guitar        a guitar and no piano: Transkun must not run, the rings from the remainder, strings lit
//   instrumental  no vocals: the string ring in lead mode, the vocal ring stays still
// Screenshots of the string ring at a pluck, at the most distorted moment and with both radius candidates.

import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright-core';
import { startMockMvsep } from './mock-mvsep.mjs';

const [out, song, stemsDir, mode = 'plain'] = process.argv.slice(2);
const MODES = {
  plain: { jobs: '63,37,113', summary: 'vocals · drums · bass · piano', chips: ['Piano'], piano: 'PianoTrack', guitar: null },
  'piano-guitar': { jobs: '63,37,113', summary: 'vocals · drums · bass · piano · guitar', chips: ['Piano', 'Guitar → string ring'], piano: 'PianoTrack', guitar: { lead: false } },
  guitar: { jobs: '63,37', summary: 'vocals · drums · bass · other (for piano) · guitar', chips: ['Guitar → string ring'], noChips: ['Piano'], piano: 'InstantPianoTrack', guitar: { lead: false } },
  instrumental: { jobs: '63,37,113', summary: 'drums · bass · piano · guitar (lead)', chips: ['Piano', 'Guitar → string ring'], noChips: ['Vocals'], piano: 'PianoTrack', guitar: { lead: true } },
};
const want = MODES[mode];
if (!want) throw new Error(`unknown mode ${mode}`);
mkdirSync(out, { recursive: true });
const desktopDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const ok = (cond, msg) => console.log(`${cond ? 'PASS' : 'FAIL'}  ${msg}`);

// --- mock MVSEP (a premium account, test/mock-mvsep.mjs) ---
const mvsep = await startMockMvsep(stemsDir);
const { jobs } = mvsep;

const userData = mkdtempSync(path.join(tmpdir(), 'soundscape-deep-e2e-'));
const env = { ...process.env, SOUNDSCAPE_USER_DATA: userData, SOUNDSCAPE_MVSEP_API: mvsep.base };
delete env.ELECTRON_RUN_AS_NODE;
const app = await electron.launch({ args: [desktopDir], env });
const page = await app.firstWindow();
await page.setViewportSize({ width: 1280, height: 760 });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => m.type() === 'error' && console.log('      page console:', m.text()));
const settle = () => page.waitForFunction(() => window.soundscape && !window.soundscape.falling, null, { timeout: 60000 });
const toast = () => page.evaluate(() => document.querySelector('.toast.show')?.textContent ?? '');
await settle();
await page.click('.hud-close');

// import the song, wait for the instant layer
await app.evaluate(({ dialog }, p) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [p] }); }, path.resolve(song));
await page.click('.sw-pill');
await page.click('.sw-tab[data-tab="local"]');
await page.click('.sw-import');
await page.waitForFunction(() => window.soundscape.song.id.startsWith('local:') && window.soundscape.analysis === 'instant', null, { timeout: 60000 });
await settle();

// a wrong key is refused; the notice comes before the first key is stored
await page.click('[data-act="deep"]'); // (the player's deep analysis button)
await page.fill('.deep-key', 'wrong');
await page.click('[data-act="saveKey"]');
ok(await page.isVisible('.deep-modal'), 'the MVSEP notice is shown before a key is stored');
await page.click('[data-act="noticeYes"]');
await page.waitForFunction(() => document.querySelector('.toast.show'), null, { timeout: 10000 });
ok(/Invalid api token/.test(await toast()), `a wrong key is refused: "${await toast()}"`);
await page.fill('.deep-key', 'test-key');
await page.click('[data-act="saveKey"]');
await page.waitForFunction(() => /key saved/.test(document.querySelector('.toast.show')?.textContent ?? ''), null, { timeout: 10000 });
ok(true, `key accepted: "${await toast()}"`);
ok(!(await page.evaluate(() => document.body.innerHTML.includes('test-key'))), 'the key is not in the page');

// analyse while playing
await page.evaluate(async () => { await window.soundscape.player.seek(30); await window.soundscape.player.play(); });
const t0 = Date.now();
await page.click('[data-act="analyse"]');
const stages = new Set();
let switchNote = false;
for (let i = 0; i < 1200 && (await page.evaluate(() => window.soundscape.analysis)) !== 'deep'; i++) {
  stages.add(await page.evaluate(() => document.querySelector('.tune.deep .deep-note')?.textContent ?? ''));
  // done: the note's "Switch now" (the garden changes only when asked)
  const sw = await page.$('.notice-act');
  if (sw) {
    switchNote = true;
    await sw.click();
  }
  await page.waitForTimeout(250);
}
ok(switchNote, 'a note with "Switch now" when the analysis is done');
const s = await page.evaluate(() => ({ analysis: window.soundscape.analysis, t: window.soundscape.player.time(), playing: window.soundscape.player.playing }));
ok(s.analysis === 'deep' && s.playing, `deep layer in use after ${Math.round((Date.now() - t0) / 1000)} s, still playing at ${s.t.toFixed(1)} s`);
console.log('      stages shown:', [...stages].filter(Boolean).join(' | '));
const on = (sep) => jobs.find((j) => j.sep === sep)?.file ?? '';
// SW and DrumSep go in parts (about 30 s each, at most 7) side by side, Transkun whole on the joined piano
const count = (sep) => jobs.filter((j) => j.sep === sep).length;
const types = [...new Set(jobs.map((j) => j.sep))].sort().join();
ok(types === want.jobs.split(',').sort().join() && jobs.filter((j) => j.sep !== 113).every((j) => /^part-\d+\.flac$/.test(j.file)) && (!on(113) || /_piano\.wav$/.test(on(113))), `MVSEP jobs: SW in ${count(63)} parts, DrumSep in ${count(37)} parts${count(113) ? ', Transkun on the joined piano' : ''}`);
ok(mvsep.stats.maxActive > 1 && mvsep.stats.maxActive <= 8, `parts side by side, at most ${mvsep.stats.maxActive} at once (the account allows 8)`);
const credits = 4 * jobs.length;
const deepJson = JSON.parse(readFileSync(path.join(userData, 'features', readdirSync(path.join(userData, 'features'))[0], 'features', 'deep.json'), 'utf8'));
const summary = deepJson.mvsep;
ok(summary?.creditsUsed === credits && summary.jobs.length === new Set(jobs.map((j) => j.sep)).size && summary.jobs.filter((j) => j.parts).every((j) => j.parts > 1), `time and credits recorded: ${summary?.totalSec} s, ${summary?.creditsUsed} credits`);
ok(new RegExp(`took .* · ${credits} credits`).test(await page.evaluate(() => document.querySelector('.tune.deep .deep-note')?.textContent ?? '')), 'the panel shows the time and credits');
const r = deepJson.routing;
console.log('      detection:', Object.entries(r?.stems ?? {}).map(([k, m]) => `${k} ${m.levelDb} dB ${Math.round(m.activeFrac * 100)}% ${m.verdict}`).join(' | '), `(${r?.detectSeconds} s)`);
const expectSummary = want.summary;
ok(r?.summary === expectSummary, `routing: "${r?.summary}"`);
ok((await page.evaluate(() => document.querySelector('.deep-routing summary')?.textContent ?? '')) === expectSummary, 'the panel shows what the song has');
const work = path.join(tmpdir(), 'soundscape-deep');
ok(!existsSync(path.join(work, readdirSync(path.join(userData, 'features'))[0])), 'work folder of this song gone afterwards');
const cache = readdirSync(path.join(userData, 'features'));
ok(cache.length === 1 && existsSync(path.join(userData, 'features', cache[0], 'web', 'mix.m4a')), `cache: ${cache.join()} with features and stems`);
await page.waitForTimeout(3000);
await page.screenshot({ path: path.join(out, 'deep-playing.png') });

// reopen: straight from the cache, with stems (mute works)
const key = await page.evaluate(() => window.soundscape.song.id);
await page.evaluate(() => window.soundscape.switchTo('stop-this-flame'));
await settle();
await page.evaluate((k) => window.soundscape.switchTo(k), key);
await settle();
const re = await page.evaluate(() => ({ analysis: window.soundscape.analysis, stems: window.soundscape.player.stemIds }));
ok(re.analysis === 'deep' && re.stems.includes('bass'), `reopened from the cache: ${re.analysis}, stems ${re.stems.join(' ')}`);
const chips = await page.evaluate(() => [...document.querySelectorAll('.mixer-chip span')].map((e) => e.textContent));
ok(want.chips.every((c) => chips.includes(c)) && !(want.noChips ?? []).some((c) => chips.includes(c)) && (!!want.guitar || !chips.some((c) => /Guitar/.test(c))), `stem strip: ${chips.join(', ')}`);
const rings = await page.evaluate(() => {
  const p = window.soundscape.song.piano;
  let lit = 0;
  for (let t = 10; t < 120; t += 0.5) lit += Math.max(...p.activation(t)) > 0.1 ? 1 : 0;
  return { lit, kind: p.constructor.name };
});
ok(rings.lit > 50 && rings.kind === want.piano, `piano rings from ${want.piano === 'PianoTrack' ? 'the Transkun notes' : 'the remainder'} (${rings.kind}, lit in ${rings.lit} of 220 moments)`);

// the string ring: there exactly when the song has a guitar role
const g = await page.evaluate(() => ({ guitar: window.soundscape.guitar && { lead: window.soundscape.guitar.lead, onsets: window.soundscape.guitar.onsets.events.length }, shown: window.soundscape.guitarRing.mesh.visible }));
ok(want.guitar ? g.guitar?.lead === want.guitar.lead && g.shown : !g.guitar && !g.shown, `string ring ${g.guitar ? `shown (lead ${g.guitar.lead}, ${g.guitar.onsets} plucks)` : 'not shown'}`);
if (want.guitar) {
  // moments for the screenshots: the strongest pluck, the most distorted passage
  const moments = await page.evaluate(() => {
    const s = window.soundscape;
    const ev = s.guitar.onsets.events;
    const strong = ev.reduce((a, e) => (e.strength > a.strength ? e : a), ev[0]);
    const d = s.sampler.channel('guitar', 'distortion');
    const lv = s.sampler.channel('guitar', 'str_2');
    let best = 0;
    for (let m = 0; m < d.length; m++) if (lv[m] > 0.3 && d[m] * lv[m] > d[best] * lv[best]) best = m;
    const tDist = best / s.sampler.frameRate;
    const near = ev.find((e) => e.t > tDist) ?? strong;
    const ds = ev.filter((e) => e.dir === 1).length;
    return { pluck: strong.t + 0.06, dist: near.t + 0.06, distortion: d[best], down: ds, up: ev.length - ds };
  });
  console.log(`      strums: ${moments.down} down, ${moments.up} up; most distorted: ${moments.distortion.toFixed(2)} at ${moments.dist.toFixed(1)} s`);
  ok(moments.down > 0 && moments.up > 0, 'plucks are labelled down and up strokes');
  // a pluck moves the strings (paused at the moment: the picture is a function of song time)
  await page.evaluate(async (t) => { const p = window.soundscape.player; if (p.playing) p.pause(); await p.seek(t); }, moments.pluck);
  await page.waitForTimeout(800);
  const moved = await page.evaluate(() => Math.max(...window.soundscape.guitarRing.modes.array.map(Math.abs)));
  ok(moved > 0.05, `the strings ring after the strongest pluck (mode amplitude ${moved.toFixed(2)})`);
  await page.evaluate(() => document.querySelectorAll('.tune').forEach((b) => (b.hidden = true))); // panels out of the picture
  const cam = await page.evaluate(() => window.soundscape.scene.camera.position.toArray());
  for (const radii of ['tight', 'wide']) {
    await page.evaluate((r) => window.soundscape.guitarRing.setRadii(window.soundscape.strings.radii[r]), radii);
    for (const [name, t] of [['pluck', moments.pluck], ['distorted', moments.dist]]) {
      await page.evaluate(async (x) => { await window.soundscape.player.seek(x); }, t);
      await page.waitForTimeout(700);
      await page.screenshot({ path: path.join(out, `strings-${mode}-${radii}-${name}.png`) });
    }
    // close-up of the front of the strings at the pluck
    await page.evaluate(async (x) => {
      const s = window.soundscape;
      s.scene.controls.autoRotate = false;
      s.scene.camera.position.set(0, 1.0, 3.6);
      s.scene.controls.target.set(0, 0, 1.2);
      await s.player.seek(x);
    }, moments.pluck);
    await page.waitForTimeout(700);
    await page.screenshot({ path: path.join(out, `strings-${mode}-${radii}-closeup.png`) });
    await page.evaluate((c) => { const s = window.soundscape; s.scene.camera.position.fromArray(c); s.scene.controls.target.set(0, 0.4, 0); s.scene.controls.autoRotate = true; }, cam);
  }
  await page.evaluate(() => window.soundscape.guitarRing.setRadii(window.soundscape.strings.radii.wide));
  // muted guitar: the strings stop, the ring stays
  await page.click('.mixer-chip[data-id="guitar"]');
  await page.waitForTimeout(1500);
  await page.evaluate(async (t) => { await window.soundscape.player.seek(t); }, moments.pluck);
  await page.waitForTimeout(600);
  const mutedMove = await page.evaluate(() => ({ m: Math.max(...window.soundscape.guitarRing.modes.array.map(Math.abs)), shown: window.soundscape.guitarRing.mesh.visible, heard: window.soundscape.player.audible('guitar') }));
  ok(!mutedMove.heard && mutedMove.m === 0 && mutedMove.shown, `muted guitar: strings still (${mutedMove.m}), ring still there`);
  await page.click('.mixer-chip[data-id="guitar"]');
  await page.waitForTimeout(1500);
  await page.evaluate(async () => { await window.soundscape.player.play(); });
}
await page.click('.mixer-chip[data-id="bass"]');
await page.waitForTimeout(1500);
ok(await page.evaluate(() => !window.soundscape.player.audible('bass')), 'bass muted through the stem strip');
await page.evaluate(async () => { await window.soundscape.player.seek(60); });
await page.waitForTimeout(600);
await page.screenshot({ path: path.join(out, 'deep-reopened.png') });

ok(!errors.length, `no page errors${errors.length ? ': ' + errors.join(' | ') : ''}`);
await app.close();
mvsep.close();
if (process.env.KEEP_USER_DATA) console.log(`      kept the app data (cache) in ${userData}`);
else rmSync(userData, { recursive: true, force: true });
