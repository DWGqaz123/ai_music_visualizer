// Default scene acceptance against the two local curated songs.
// Usage: node --expose-gc web/test/scene-vocal.mjs <screenshot-directory> [legacy-screenshot-directory]
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { PerformanceObserver, performance } from 'node:perf_hooks';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';
import { hexToRgb, rgbToHex } from '../src/colours.js';
import { FeatureSampler } from '../src/data/FeatureSampler.js';
import { DEFAULT_PARAMS } from '../src/sim/params.js';
import { EventTrack } from '../src/data/EventTrack.js';
import { BEAM_PIECES, BeamTrack, GARDEN, beamsAt, vocalFrame } from '../src/garden/gardenState.js';
import { beamConfig, sceneBeamTrack, trioScene } from '../src/garden/sceneConfig.js';
import { compileHarmonicRing } from '../src/garden/sceneVocal.js';
import { bindSignals, readSignal } from '../src/scene/signals.js';

const root = path.resolve(import.meta.dirname, '../..');
const out = path.resolve(process.argv[2] ?? path.join(root, 'web/e2e-out/scene-vocal'));
const reference = process.argv[3] && path.resolve(process.argv[3]);
const songs = [
  ['stop-this-flame', [15, 33, 47, 86, 125]],
  ['love-never-felt-so-good', [17, 38, 63, 99, 138]],
];
const v = GARDEN.vocal;
const definition = trioScene();
const element = definition.elements[0];
const params = Object.fromEntries(definition.params.map(({ id, value }) => [id, value]));
const evaluate = compileHarmonicRing(element, 'elements[0]');
assert.deepEqual(hexToRgb(rgbToHex(v.color)), hexToRgb(element.color), 'the scene preserves the round-tripped vocal colour');
await mkdir(out, { recursive: true });

function compare(actual, legacy) {
  const fields = [
    [actual.position[0], v.center[0]],
    [actual.position[1], v.center[1] + legacy.lift],
    [actual.position[2], v.center[2]],
    [actual.rotate[0], legacy.spin], [actual.rotate[1], legacy.tumble],
    [actual.tube, v.tube + legacy.level * v.tubeLevel],
    [actual.light, 0.04 + 0.2 * legacy.glowLevel + 0.14 * legacy.glowEnv],
    [actual.phase, legacy.phase], [actual.gain, 1],
    ...actual.harmonics.map((value, i) => [value, legacy.amps[i]]),
  ];
  return Math.max(...fields.map(([a, b]) => Math.abs(a - b)));
}

async function inspectSong(song) {
  const base = path.join(root, 'songs', song, 'features');
  const [json, bytes] = await Promise.all([readFile(path.join(base, 'manifest.json'), 'utf8'), readFile(path.join(base, 'features.f32'))]);
  const sampler = new FeatureSampler(JSON.parse(json), new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4));
  const ref = Float32Array.from(sampler.channel('vocals', 'pitch_midi')).sort()[sampler.frames >> 1];
  const frame = { readers: bindSignals(sampler), audible: () => true, vocalPitchRef: ref, params, curve: 1 };
  const output = evaluate(frame, 0);
  let max = 0;
  for (const curve of [1, 1.8]) {
    frame.curve = curve;
    for (let i = 0; i < sampler.frames; i++) {
      const time = (i + 0.5) / sampler.frameRate; // include interpolated reads
      const actual = evaluate(frame, time);
      assert.equal(actual, output, 'ring reuses its output object');
      max = Math.max(max, compare(actual, vocalFrame(time, sampler, ref, v, 'vocals', curve)));
    }
  }
  assert.ok(max <= 1e-6, `${song}: maximum ring error ${max}`);
  console.log(`PASS ${song}: ${sampler.frames * 30} comparisons, max error ${max}`);
  const { onsets } = JSON.parse(await readFile(path.join(base, 'events.json'), 'utf8'));
  const track = new BeamTrack(Object.fromEntries(BEAM_PIECES.map((piece) => [piece, new EventTrack(onsets[`drums/${piece}`] ?? [],
    { minStrength: DEFAULT_PARAMS.drums[piece].minStrength })])));
  const sceneTrack = sceneBeamTrack(onsets, beamConfig(definition.elements[1]));
  for (const curve of [1, 1.8]) {
    track.setCurve(curve);
    sceneTrack.setCurve(curve);
    for (let i = 0; i < sampler.frames; i += 4) {
      const time = (i + 0.5) / sampler.frameRate;
      assert.deepEqual(beamsAt(sceneTrack, time), beamsAt(track, time), `${song}: beams at ${time}`);
    }
  }
  console.log(`PASS ${song}: ${Math.ceil(sampler.frames / 4) * 2} beam frames, exact field equality`);

  const mute = { ...frame, audible: () => false };
  const silence = { sample: () => 0 };
  assert.equal(compare(evaluate(mute, 35), vocalFrame(35, silence, ref, v, 'vocals', frame.curve)), 0);
  assert.ok(Number.isNaN(readSignal(element.visibility.while, { ...frame, readers: bindSignals({ has: () => false }) }, 2, NaN)));
  let sink = 0;
  const runs = 12;
  const frames = 12_000;
  const times = { legacy: [], scene: [] };
  const gc = [];
  const observer = new PerformanceObserver((list) => gc.push(...list.getEntries()));
  observer.observe({ entryTypes: ['gc'] });
  const direct = (time) => {
    const f = vocalFrame(time, sampler, ref, v, 'vocals', frame.curve);
    return (v.tube + f.level * v.tubeLevel) + (0.04 + 0.2 * f.glowLevel + 0.14 * f.glowEnv) + f.lift + f.phase + f.spin + f.tumble + f.amps[3];
  };
  const evaluated = (time) => {
    const f = evaluate(frame, time);
    return f.tube + f.light + f.position[1] + f.phase + f.rotate[0] + f.rotate[1] + f.harmonics[3] + readSignal('vocals.level', frame, time);
  };
  for (let i = 0; i < runs; i++) {
    const order = i % 2 === 0 ? ['legacy', 'scene'] : ['scene', 'legacy'];
    for (const key of order) {
      const run = key === 'legacy' ? direct : evaluated;
      global.gc?.();
      const from = performance.now();
      for (let j = 0; j < frames; j++) sink += run(j / 60);
      const to = performance.now();
      times[key].push({ from, to });
      await new Promise((resolve) => setImmediate(resolve));
    }
  }
  await new Promise((resolve) => setImmediate(resolve));
  observer.disconnect();
  const median = (key) => times[key].map(({ from, to }) => (to - from) / frames).sort((a, b) => a - b)[runs >> 1];
  const cost = median('scene') - median('legacy');
  const gcCount = times.scene.filter(({ from, to }) => gc.some((entry) => entry.startTime >= from && entry.startTime < to)).length;
  assert.ok(cost <= 0.5 && Number.isFinite(sink), `${song}: per-frame CPU overhead ${cost} ms`);
  console.log(`PASS ${song}: median CPU/frame legacy ${median('legacy').toFixed(4)} ms, scene ${median('scene').toFixed(4)} ms; GC in ${gcCount}/${runs} scene runs`);
}

async function capture(browser, url, song, moments) {
  const page = await browser.newPage({ viewport: { width: 960, height: 600 } });
  const errors = [];
  page.on('pageerror', (err) => errors.push(err.message));
  const address = new URL(url);
  address.searchParams.set('song', song);
  try {
    await page.goto(address.href);
    await page.waitForFunction(() => window.soundscape?.renderedFrame.number > 0, null, { timeout: 60000 });
    const active = await page.evaluate(() => {
      const { scene, sceneName, vocal, setCurve } = window.soundscape;
      scene.controls.autoRotate = false;
      scene.controls.enableDamping = false;
      scene.resetView();
      setCurve(1.8);
      return vocal.sceneLight && sceneName;
    });
    assert.equal(active, definition.meta.name);
    const files = [];
    for (const time of moments) {
      await page.evaluate((time) => window.soundscape.player.seek(time), time);
      await page.waitForFunction((time) => window.soundscape.renderedFrame.time === time, time);
      // Allow the shared real-time presence easing to settle while paused at the comparison time.
      await page.waitForTimeout(950);
      const file = path.join(out, `${song}-${time}-default.png`);
      await page.screenshot({ path: file, style: '#app > :not(:first-child), body > :not(#app) { visibility: hidden !important }' });
      files.push(file);
    }
    if (process.env.SOUNDSCAPE_SCENE_PERF === '1') {
      const cpu = await frameTiming(page, moments[1]);
      console.log(`${song}: browser CPU median/frame ${cpu.toFixed(3)} ms`);
    }
    await checkMixer(page, song);
    assert.deepEqual(errors, [], 'no browser errors');
    return files;
  } finally {
    await page.close();
  }
}

async function frameTiming(page, time) {
  return page.evaluate(async (time) => {
    const { scene: { renderer }, player } = window.soundscape;
    await player.seek(time);
    const draw = renderer.getAnimationLoop();
    const times = new Float64Array(180);
    let frame = 0;
    await new Promise((resolve) => renderer.setAnimationLoop((t, xr) => {
      const start = performance.now();
      draw(t, xr);
      const elapsed = performance.now() - start;
      if (frame >= 30) times[frame - 30] = elapsed;
      if (++frame === times.length + 30) {
        renderer.setAnimationLoop(draw);
        resolve();
      }
    }));
    times.sort();
    return times[times.length >> 1];
  }, time);
}

async function checkMixer(page, song) {
  const start = await page.evaluate(() => {
    const { sampler } = window.soundscape;
    for (let t = 2; t < 40; t += 0.1) if (sampler.sample('vocals', 'level', t) > 0.1) return t;
    return null;
  });
  assert.ok(start, `${song}: need a time with an audible vocal`);
  async function stem(stem, change, time, audible) {
    await page.evaluate(async ({ stem, change, time }) => {
      const { player } = window.soundscape;
      await player.setStem(stem, change);
      await player.seek(time);
    }, { stem, change, time });
    await page.waitForFunction(({ time, audible }) => {
      const { renderedFrame, player, vocal } = window.soundscape;
      return renderedFrame.time === time && player.audible('vocals') === audible && vocal.show.value === Number(audible);
    }, { time, audible });
  }
  await stem('vocals', { solo: true }, start, true);
  await stem('vocals', { mute: true, solo: false }, start + 2, false);
  await stem('vocals', { mute: false, solo: true }, start, true);
  await stem('bass', { solo: true }, start, true);
  await stem('vocals', { solo: false }, start + 2, false);
  console.log(`PASS ${song}: vocal mute, restore and solo`);
  await page.evaluate(async () => {
    const { player, beamTrack } = window.soundscape;
    await player.setStems({ bass: { solo: false }, drums: { solo: true } });
    await player.seek(beamTrack.events.find((e) => e.t > 1).t + 0.05);
  });
  await page.waitForFunction(() => window.soundscape.beams.pieces.some((piece) => piece.mesh.count > 0));
  await page.evaluate(() => window.soundscape.player.setStem('drums', { mute: true, solo: false }));
  await page.waitForFunction(() => !window.soundscape.beams.pieces.some((piece) => piece.mesh.count > 0));
  await page.evaluate(() => window.soundscape.player.setStem('drums', { mute: false, solo: false }));
  console.log(`PASS ${song}: drum mute and solo`);
  await stem('vocals', { solo: true }, start, true);
  await page.evaluate(() => {
    const { song } = window.soundscape;
    const source = song.sampler;
    song.sampler = {
      has: (stem, key) => stem !== 'vocals' && source.has(stem, key),
      sample: (stem, key, time) => source.sample(stem, key, time),
      channel: (stem, key) => source.channel(stem, key),
    };
  });
  await page.waitForFunction(() => window.soundscape.vocal.show.value === 0);
  console.log(`PASS ${song}: missing vocal channels hide the ring`);
}

function psnr(a, b) {
  const result = spawnSync('ffmpeg', ['-i', a, '-i', b, '-lavfi', 'psnr', '-f', 'null', '-'], { encoding: 'utf8' });
  const found = /average:(inf|[0-9.]+)/.exec(result.stderr ?? '')?.[1];
  assert.ok(found, `FFmpeg did not compare ${a} and ${b}`);
  return found === 'inf' ? Infinity : Number(found);
}

for (const [song] of songs) await inspectSong(song);

if (process.env.SOUNDSCAPE_SCENE_VALUES_ONLY !== '1') {
  const server = await createServer({ root: path.join(root, 'web'), server: { host: '127.0.0.1', port: 0, strictPort: true, hmr: false } });
  let browser;
  try {
    await server.listen();
    const url = new URL('garden.html', server.resolvedUrls.local[0]).href;
    browser = await chromium.launch({
      channel: 'chrome', headless: true, args: ['--enable-gpu', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required'],
    });
    for (const [song, moments] of songs) {
      const shots = await capture(browser, url, song, moments);
      if (!reference) continue;
      for (let i = 0; i < moments.length; i++) {
        const key = `${song}-${moments[i]}`;
        const legacy = path.join(reference, `${key}-legacy.png`);
        const baseline = psnr(legacy, path.join(reference, `${key}-baseline.png`));
        const current = psnr(legacy, shots[i]);
        console.log(`${song} ${moments[i]} s: baseline ${baseline} dB, default ${current} dB`);
        assert.ok(current >= baseline, `${key}: default vs legacy exceeds the saved screenshot baseline`);
      }
    }
    console.log(`Default scene screenshots: ${out}`);
    await new Promise((resolve, reject) => {
      const seek = spawn(process.execPath, [path.join(import.meta.dirname, 'garden-seek.mjs'), path.join(out, 'seek')],
        { env: { ...process.env, SOUNDSCAPE_URL: url }, stdio: 'inherit' });
      seek.on('error', reject);
      seek.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`garden seek failed (${code})`))));
    });
  } finally {
    await browser?.close();
    await server.close();
  }
}
