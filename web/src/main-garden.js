// Floating garden entry point (garden.html): spectrum mountain (bass), record
// base (beat), piano rings (particles, same as webgpu.html), vocal ring above the record; the
// drums are beams of light falling round the record onto a plane just below it, with ripples; in the
// deep layer of a song with a guitar, six strings of light round the record (garden/GuitarRing.js); a
// song with lyrics (desktop sources) has them on a far wall above the garden (garden/LyricWall.js).
// Same data, audio, HUD and controls as the other entries.
//
// Songs change in the same page (no reload): the scene, renderer, materials and particle simulation
// are built once; everything that belongs to one song (data, player, ball physics, drum tracks) is
// made by loadSong() and let go with dispose(). The change itself is one continuous fall of the
// summit ball from the old island to the new one (garden/transition.js) while the next song loads.

import * as THREE from 'three/webgpu';
import './style.css';
import { SongPlayer } from './audio/SongPlayer.js';
import { BeatGrid } from './data/BeatGrid.js';
import { EventTrack } from './data/EventTrack.js';
import { FeatureSampler } from './data/FeatureSampler.js';
import { PianoTrack } from './data/PianoTrack.js';
import { BEAM_PIECES, Beams } from './garden/Beams.js';
import { FallStreaks, RecordBase, SpectrumMountain, SummitBallView, VocalRing } from './garden/GardenGPU.js';
import { CURVE, perceive } from './garden/perceive.js';
import {
  BeamTrack, GARDEN, Presence, SummitBall, bandAt, barPos, columnHeight, recordFrame, vocal2Params, vocalFrame,
} from './garden/gardenState.js';
import { SongFall } from './garden/transition.js';
import { GuitarRing } from './garden/GuitarRing.js';
import { LyricWall } from './garden/LyricWall.js';
import { LYRIC_WALL, lineOwners } from './lyrics/wall.js';
import { mixColours, resolve } from './colours.js';
import { ColourPanel } from './ui/ColourPanel.js';
import { ownColours } from './ui/songList.js';
import { STRINGS, guitarFrame } from './garden/guitarState.js';
import { computePiano, drumSync } from './sim/frameState.js';
import { buildRingLayout } from './sim/layout.js';
import { DEFAULT_PARAMS } from './sim/params.js';
import { AutoHide } from './ui/AutoHide.js';
import { PlayerBar } from './ui/PlayerBar.js';
import { QueueDrawer } from './ui/QueueDrawer.js';
import { MediaKeys } from './player/mediaSession.js';
import { Playback, loadSaved } from './player/Playback.js';
import { Hud } from './ui/Hud.js';
import { SOURCES, analysedSongs, desktop, parseKey, sourceOf } from './sources/index.js';
import { DEFAULT_REGISTERS, silentEvents, silentNotes } from './sources/silent.js';
import { analyseSong } from './instant/client.js';
import { LiveSampler } from './instant/live.js';
import { blendSampler, loadDeep, withFallback } from './sources/deep.js';
import { DeepPanel, stageText } from './ui/DeepPanel.js';
import { SongSwitcher } from './ui/SongSwitcher.js';
import { toast } from './ui/Toast.js';
import { getLang, onLang, setLang, t, tMessage } from './i18n.js';
import { closeNotice, notice } from './ui/Notice.js';
import { DeepPrompt } from './ui/DeepPrompt.js';
import { StemMixer } from './ui/StemMixer.js';
import { TunePanel } from './ui/TunePanel.js';
import { ParticleSimGPU } from './webgpu/ParticleSimGPU.js';
import { ParticleViewGPU } from './webgpu/ParticleViewGPU.js';
import { BLOOM, SceneGPU, VOCAL_GLOW } from './webgpu/SceneGPU.js';
import { applyPianoUniforms, createUniforms } from './webgpu/tslCommon.js';

const DEFAULT_SONG = 'stop-this-flame';
const songFromUrl = () => new URLSearchParams(location.search).get('song') ?? DEFAULT_SONG;
const LAYERS = ['mountain', 'drums', 'piano', 'vocals', 'record', 'ball', 'guitar']; // keys 1..7
const SEEK_JUMP = 0.1;
const PIECE_LABEL = { kick: 'Kick', snare: 'Snare', toms: 'Toms', hh: 'Hi-hat', ride: 'Ride', crash: 'Crash' };
// stem chips of the mute strip: name and the colour of the element that shows the stem
const STEM_UI = {
  bass: { label: 'Bass', color: '#ff6b29' },
  drums: { label: 'Drums', color: '#8cd9ff' },
  piano: { label: 'Piano', color: '#e6e6ff' },
  vocals: { label: 'Vocals', color: '#b894ff' },
  vocals2: { label: 'Vocals 2', color: '#ff3340' }, // (a duet, deep layer: the second singer)
  guitar: { label: 'Guitar → string ring', color: '#ff700f' }, // (deep layer only: its element is new)
  strings: { label: 'Strings', color: '#7fe0b0' },
  brass: { label: 'Brass', color: '#ffd25e' },
  other: { label: 'Other', color: '#9999e6' },
};
const MOUNTAIN_BANDS = 24; // bass spectrum bands (every song's config must match)
const params = { ...DEFAULT_PARAMS, ...GARDEN.piano };

function median(arr) {
  const s = Float32Array.from(arr).sort();
  return s[s.length >> 1];
}

// what a song is drawn from. A curated song has its offline analysis and stems. Any other song (an
// imported file) gets the instant layer: a live analysis of what is playing straight away
// (instant/live.js), replaced by the whole-song analysis from a Web Worker a few seconds later
// (instant/client.js). `later` resolves to that analysis.
async function loadSongData(key, ctx) {
  const source = sourceOf(key);
  const { id } = parseKey(key);
  if (source.id !== 'curated' && desktop && (await desktop.deep.status(source.id, id)).ready) {
    // deep layer from the cache: its stems when kept, its missing parts from the instant layer
    const d = await loadDeep(source.id, id);
    const player = d.hasStems ? await SongPlayer.load(ctx, 'web', { bytes: d.bytes }) : await SongPlayer.fromBytes(ctx, await source.audio(id));
    player.stemLabels = d.labels;
    const a = d.missing.length ? withFallback(d, await analyseSong(key, player.tracks.get('mix').buffer)) : d;
    return { sampler: a.sampler, events: a.events, piano: a.piano, guitar: a.guitar, duet: a.duet, player, analysis: 'deep' };
  }
  if (source.id !== 'curated') {
    const player = await SongPlayer.fromBytes(ctx, await source.audio(id));
    const live = new LiveSampler(ctx, player.master);
    const later = analyseSong(key, player.tracks.get('mix').buffer);
    return { sampler: live, events: silentEvents, piano: new PianoTrack(silentNotes, DEFAULT_REGISTERS), player, live, later };
  }
  const config = await fetch(`config/${id}.json`).then((r) => r.json());
  const base = `songs/${id}`;
  const [sampler, events] = await Promise.all([
    FeatureSampler.load(`${base}/features`),
    fetch(`${base}/features/events.json`).then((r) => r.json()),
  ]);
  const bands = config.stems.find((s) => s.id === 'bass').spectrum.bands;
  if (bands !== MOUNTAIN_BANDS) throw new Error(`${id}: ${bands} bass bands, the mountain has ${MOUNTAIN_BANDS}`);
  const pianoStem = config.stems.find((s) => s.id === 'piano');
  const piano = await PianoTrack.load(`${base}/features/piano_notes.json`, pianoStem.chroma.registersMidi);
  const player = await SongPlayer.load(ctx, `${base}/web`, { excerptStart: config.audio.excerpt.start });
  return { sampler, events, piano, player };
}

// everything that belongs to one song (key: see sources/index.js); dispose() lets its audio go.
// setAnalysis() swaps the data the song is drawn from (the instant layer: live, then whole-song).
async function loadSong(key, ctx, mountain) {
  const { sampler, events, piano, guitar = null, duet = null, player, live = null, later = null, analysis = null } = await loadSongData(key, ctx);
  const bands = MOUNTAIN_BANDS;
  const song = { id: key, player, live, later, analysis: analysis ?? (live ? 'live' : 'curated'), lyrics: null };
  // lyrics (parsed in the desktop app's main process; curated songs have none), when they come
  sourceOf(key).lyrics(parseKey(key).id).then(
    (l) => (song.lyrics = l?.lines?.length ? l : null),
    (err) => console.warn(`no lyrics for ${key}: ${err.message}`),
  );

  // summit ball: the ground under it is the highest of the central columns
  const summitCols = mountain.cols.filter((c) => Math.hypot(c.x, c.z) <= GARDEN.ball.footprint);
  const bandLv = new Float32Array(bands);
  // (bass not heard: the columns stand at their rest height, as the mountain shows them)
  const summitHeight = (t) => {
    const heard = player.audible('bass');
    let h = 0;
    for (const c of summitCols) {
      const i = Math.min(bands - 2, Math.floor(c.band));
      bandLv[i] = heard ? song.sampler.sample('bass', `spec_${i}`, t) : 0;
      bandLv[i + 1] = heard ? song.sampler.sample('bass', `spec_${i + 1}`, t) : 0;
      h = Math.max(h, columnHeight(c, bandAt(bandLv, c.band)));
    }
    return h;
  };
  song.setAnalysis = (a) => {
    // drum pieces: one onset track each (thresholds from the drum table)
    const pieceTrack = (name) => new EventTrack(a.events.onsets[`drums/${name}`] ?? [], { minStrength: params.drums[name].minStrength });
    const kicks = pieceTrack('kick');
    Object.assign(song, {
      sampler: a.sampler,
      piano: a.piano,
      kicks,
      drumTrack: new EventTrack(a.events.onsets.drums ?? [], { minStrength: params.drumMinStrength }),
      beats: new BeatGrid(a.events.beats.beats),
      downbeats: a.events.beats.downbeats,
      // a duet: both vocal rings measured from the two singers' common reference pitch
      vocalPitchMedian: a.duet ? a.duet.refPitch : median(a.sampler.channel('vocals', 'pitch_midi')),
      duet: a.duet ?? null,
      beamTrack: new BeamTrack(Object.fromEntries(BEAM_PIECES.map((p) => [p, p === 'kick' ? kicks : pieceTrack(p)]))),
      // the string ring: only in the deep layer of a song with a guitar
      guitar: a.guitar ? { ...a.guitar, onsets: new EventTrack(a.events.onsets.guitar ?? []) } : null,
    });
    if (song.ball) song.ball.kicks = kicks;
  };
  song.setAnalysis({ sampler, events, piano, guitar, duet });
  song.ball = new SummitBall(summitHeight, GARDEN.ball, { kicks: song.kicks });
  song.dispose = () => {
    live?.dispose();
    player.dispose();
  };
  return song;
}

async function main() {
  const app = document.getElementById('app');
  const status = document.getElementById('status');
  const say = (msg) => (status.textContent = msg);
  let S; // the current song (loadSong)
  let playback = null; // the queue and the player's behaviour (player/Playback.js), once the first song is in
  // the player as it was left: the queue, the song and where in it, the volume, the mode (an address with
  // ?song= opens that song instead)
  const saved = await loadSaved(desktop);
  const firstKey = new URLSearchParams(location.search).get('song') ?? saved.current ?? DEFAULT_SONG;
  const switcher = new SongSwitcher(document.body, firstKey, {
    sources: SOURCES,
    // a song chosen in a library list: the queue becomes that list
    onSelect: (key, list) => (playback ? playback.chooseFromList(key, list) : switchTo(key)),
    onQueue: (action, song) => (action === 'next' ? playback?.playNext(song) : playback?.add(song)),
    onImport: desktop ? () => desktop.library.pick() : null,
    toast,
    analysis: () => S?.analysis ?? null,
    analysed: desktop ? analysedSongs : null,
  });
  status.style.zIndex = 25; // keep the loading message above the fade
  if (!navigator.gpu) throw new Error('WebGPU is not available in this browser (use Chrome, Edge or Safari 26+)');

  // --- scene (built once) ---
  say('starting WebGPU…');
  const scene = new SceneGPU(app, GARDEN.camera);
  await scene.init();
  const U = createUniforms(params);
  const mountain = new SpectrumMountain(MOUNTAIN_BANDS);
  const record = new RecordBase();
  const ballView = new SummitBallView();
  const vocal = new VocalRing();
  // the second singer of a duet
  const vocal2Param = vocal2Params();
  const vocal2 = new VocalRing(vocal2Param);
  vocal2.setShow(0);
  // ?strings=tight: the other radius candidate of the string ring
  const guitarRing = new GuitarRing(STRINGS, STRINGS.radii[new URLSearchParams(location.search).get('strings')] ?? STRINGS.radii.wide);
  const beams = new Beams();
  const lyricWall = new LyricWall(GARDEN.camera);
  lyricWall.colors = { vocals: GARDEN.vocal.color, vocals2: vocal2Param.color };
  let lyricOwnersOf = null; // the duet the lines' singers were found for
  const streaks = new FallStreaks();
  const levels = new Float32Array(MOUNTAIN_BANDS);
  // shown while their stem sounds (gardenState.js Presence); the summit ball and the record always
  const presence = { bass: new Presence(), piano: new Presence(), vocals: new Presence(), vocals2: new Presence(), guitar: new Presence() };

  say('loading song…');
  const ctx = new AudioContext({ sampleRate: 44100, latencyHint: 'interactive' });
  try {
    S = await loadSong(firstKey, ctx, mountain);
    // back where it was left, paused
    if (saved.current === S.id && saved.position > 0) await S.player.seek(Math.min(saved.position, Math.max(0, S.player.duration - 1)));
  } catch (err) {
    // e.g. an imported song in a plain browser, or a file that was moved: start on the default song
    console.error(err);
    toast(t('Could not open that song: {why}', { why: tMessage(err.message) }));
    S = await loadSong(DEFAULT_SONG, ctx, mountain);
    switcher.setCurrent(S.id);
    history.replaceState(null, '', location.pathname);
  }

  // the piano rings are the only particles; the simulation is the same for every song (no rebuild, no
  // shader compile on a song change)
  const sim = new ParticleSimGPU(scene.renderer, buildRingLayout(params.texSize), params, U);
  const view = new ParticleViewGPU(sim, params);
  const updateSize = () => (sim.view.sizeK.value = scene.pointSizeK(params.pointSize));
  updateSize();
  scene.onResize = updateSize;

  // --- colours (the Colours panel, desktop app): all songs' and each song's, resolved per song ---
  // (colours.js; every element's colour is a uniform, so a change needs no rebuild)
  let colourStore = desktop ? await desktop.colours.load().catch(() => null) : null;
  colourStore ??= { global: {}, songs: {} };
  const coloursFor = (key) => resolve(colourStore.global, colourStore.songs[key]);
  let shownColours = null; // what the elements show now
  let colourFade = null; // { from, to, start }: a song change, over COLOUR_FADE s
  const COLOUR_FADE = 1.5;
  function applyColours(c) {
    shownColours = c;
    mountain.setColour(c.mountain);
    ballView.colour.value.fromArray(c.ball);
    sim.view.pianoColor.value.fromArray(c.piano);
    vocal.colour.value.fromArray(c.vocals);
    vocal2.colour.value.fromArray(c.vocals2);
    guitarRing.colour.value.fromArray(c.guitar);
    for (const p of BEAM_PIECES) beams.setColour(p, c[p]);
    scene.setBackground(c.background);
    record.colour.value.fromArray(c.record);
    lyricWall.colour.value.fromArray(c.lyrics);
    lyricWall.colors = { vocals: c.vocals, vocals2: c.vocals2 }; // (a duet's line glows in its singer's colour)
  }
  // towards a song's colours over COLOUR_FADE s (the change of song)
  const fadeColours = (key) => (colourFade = { from: shownColours, to: coloursFor(key), start: performance.now() / 1000 });
  const stepColours = () => {
    if (!colourFade) return;
    const k = Math.min(1, (performance.now() / 1000 - colourFade.start) / COLOUR_FADE);
    applyColours(mixColours(colourFade.from, colourFade.to, k * k * (3 - 2 * k)));
    if (k >= 1) colourFade = null;
  };
  const markOwnColours = () => {
    ownColours.clear();
    for (const k of Object.keys(colourStore.songs)) ownColours.add(k);
  };
  markOwnColours();
  applyColours(coloursFor(S.id)); // (no change unless the user set colours)

  // the pitch world above the record and the drum beams round and below it; streaks outside it
  const world = new THREE.Group();
  world.add(mountain.mesh, record.mesh, vocal.mesh, vocal2.mesh, ballView.mesh, view.sprites, beams.root, guitarRing.mesh);
  scene.scene.add(world, streaks.mesh, lyricWall.mesh);

  // --- drums on / off (layer key 2) ---
  let drumsShown = true;
  const syncDrums = () => {
    beams.root.visible = drumsShown;
    S.ball.kicks = drumsShown && S.player.audible('drums') ? S.kicks : null; // hidden or muted drums do not throw the ball
  };

  let guitarShown = true; // layer key 7 (the ring itself fades in and out with the song's guitar)

  // --- UI ---
  const objects = { mountain: mountain.mesh, piano: view.sprites, vocals: vocal.mesh, record: record.mesh, ball: ballView.mesh };
  const hud = new Hud(app, { sampler: S.sampler, drumTrack: S.drumTrack });
  // a layer key (1..9)
  const toggleLayer = (i) => {
    if (LAYERS[i] === 'drums') {
      drumsShown = !drumsShown;
      syncDrums();
      return;
    }
    if (LAYERS[i] === 'guitar') {
      guitarShown = !guitarShown;
      return;
    }
    const o = objects[LAYERS[i]];
    if (o) o.visible = !o.visible;
    if (LAYERS[i] === 'vocals') vocal2.mesh.visible = o.visible; // (one key for both singers)
  };
  const toggleLyrics = () => {
    lyricWall.shown = !lyricWall.shown;
    bar.setToggle('lyrics', lyricWall.shown);
  };
  const queueDrawer = new QueueDrawer(document.body, {
    play: (i) => playback.playAt(i),
    remove: (i) => playback.remove(i),
    move: (from, to) => playback.move(from, to),
    playNext: (i) => playback.playNext(playback.queue.items[i]),
    close: () => showQueue(false),
  });
  const showQueue = (on) => {
    queueDrawer.open(on);
    bar.setToggle('queue', on);
  };
  const bar = new PlayerBar(app, {
    on: {
      library: () => switcher.library.toggle(),
      previous: () => playback.previous(),
      next: () => playback.next(),
      mode: () => playback.cycleMode(),
      volume: (v) => playback.setVolume(v),
      volumeBy: (dv) => playback.setVolume(playback.volume + dv),
      mute: () => playback.toggleMute(),
      lyrics: () => toggleLyrics(),
      stems: () => {
        mixer.root.classList.toggle('collapsed');
        syncBar();
      },
      deep: () => deepPanel?.show(),
      colours: () => colourPanel?.show(),
      queue: () => showQueue(!queueDrawer.isOpen),
      fullscreen: () => (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen()).catch(() => {}),
      lang: () => setLang(getLang() === 'zh' ? 'en' : 'zh'),
    },
    keys: { toggleHud: () => hud.toggle(), resetView: () => scene.resetView(), toggleLayer, toggleLyrics },
  });
  if (!desktop) bar.root.querySelector('[data-act="colours"]').hidden = true; // (the colours are kept by the desktop app)
  const mixer = new StemMixer(app, STEM_UI, { onError: (msg) => toast(msg) });
  mixer.setPlayer(S.player);
  // media keys and the system's Now Playing
  const media = new MediaKeys({
    play: () => S.player.play(),
    pause: () => S.player.pause(),
    previous: () => playback.previous(),
    next: () => playback.next(),
    seek: (t) => S.player.seek(t),
    seekBy: (dt) => S.player.seek(S.player.position() + dt),
  });
  const songMeta = (key) => switcher.find(key) ?? { key, title: key, colors: ['#888', '#444'] };
  const deepPrompt = desktop
    ? new DeepPrompt(document.body, {
      analyse: () => {
        const { source, id } = parseKey(S.id);
        desktop.deep.analyse(source, id).catch((err) => toast(tMessage(err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''))));
      },
      setUp: () => deepPanel?.show(true),
      cancel: () => {
        const { source, id } = parseKey(S.id);
        desktop.deep.cancel(source, id);
      },
    })
    : null;
  // the bar's right part follows the song: stems (only a song with stems), deep analysis state
  let deepProgress = null; // the current song's latest progress from the desktop app
  const syncBar = () => {
    const hasStems = S.player.stemIds.length > 0;
    bar.setToggle('stems', hasStems && !mixer.root.classList.contains('collapsed'), hasStems);
    bar.setToggle('lyrics', lyricWall.shown);
    const running = deepProgress && !['done', 'error', 'cancelled'].includes(deepProgress.state);
    const layer = t({ curated: 'Curated analysis', deep: 'Deep analysis in use', instant: 'Instant layer', live: 'Listening (instant layer starting)' }[S.analysis] ?? '');
    if (running) bar.setDeep('running', t('Deep analysis running: {stage}', { stage: stageText(deepProgress) }));
    else if (deepProgress?.state === 'done' && S.analysis !== 'deep') bar.setDeep('pending', t('Deep analysis ready: “Switch now” in the note, or open the song again'));
    else if (S.analysis === 'deep' || S.analysis === 'curated') bar.setDeep('ready', layer);
    else if (deepProgress?.state === 'error') bar.setDeep('error', t('Deep analysis failed: {stage}', { stage: stageText(deepProgress) }));
    else bar.setDeep('none', `${layer}${desktop && parseKey(S.id).source !== 'curated' ? ` · ${t('Deep analysis: open the panel to run it')}` : ''}`);
    syncPrompt(running);
  };
  // the large "Analyse now" card (a song with no deep analysis yet) and the "full power" badge (in use)
  const canAnalyse = () => !!desktop && parseKey(S.id).source !== 'curated';
  const syncPrompt = async (running) => {
    if (!deepPrompt) return;
    const key = S.id;
    const deep = S.analysis === 'deep';
    if (!canAnalyse() || deep || deepProgress?.state === 'done') deepPrompt.show(key, null, { deep });
    else if (running) deepPrompt.show(key, 'running', { stage: stageText(deepProgress) });
    else {
      const [settings, plan] = await Promise.all([desktop.deep.settings(), desktop.deep.preview({ minutes: 4 })]);
      if (key === S.id) deepPrompt.show(key, 'offer', { settings, plan });
    }
  };
  const showSong = () => {
    // the song's deep analysis state (one may be running already: started before, or for this song elsewhere)
    if (canAnalyse()) {
      const song = S;
      const { source, id } = parseKey(S.id);
      desktop.deep.status(source, id).then(({ progress }) => {
        if (song !== S) return;
        deepProgress = progress;
        syncBar();
      });
    }
    const meta = songMeta(S.id);
    bar.setPlayer(S.player);
    bar.setSong(meta);
    media.setSong(meta);
    media.setPlaying(S.player.playing);
    media.setPosition(S.player.position(), S.player.duration);
    syncBar();
  };
  playback = new Playback(ctx, desktop, {
    song: () => S,
    change: (key, opts) => switchTo(key, opts),
    find: songMeta,
    toast,
  }, saved, () => {
    bar.setMode(playback.mode);
    bar.setVolume(playback.volume, playback.muted);
    queueDrawer.set(playback.queue);
  });
  bar.setMode(playback.mode);
  bar.setVolume(playback.volume, playback.muted);
  queueDrawer.set(playback.queue);
  showSong();
  // the song pill's details may come a little later (a NetEase song looked up): the bar again then
  switcher.ready.then(() => {
    showSong();
    playback.arrived(S.id);
  });
  desktop?.player.onCommand((action) => {
    if (action === 'playPause') bar.toggle();
    else if (action === 'previous') playback.previous();
    else if (action === 'next') playback.next();
    else if (action === 'volumeUp') playback.setVolume(playback.volume + 0.1);
    else if (action === 'volumeDown') playback.setVolume(playback.volume - 0.1);
    else if (action === 'mode') playback.cycleMode();
  });
  // the interface's language (i18n.js): every part that shows text draws itself again; the desktop app's
  // menu too
  desktop?.app.setLang(getLang());
  onLang((lang) => {
    bar.labels();
    hud.labels();
    mixer.labels();
    mixer.build(S.player, false);
    switcher.render();
    switcher.library.render();
    queueDrawer.set(playback.queue);
    if (deepPanel && !deepPanel.box.hidden) deepPanel.render();
    makeTune();
    syncBar();
    desktop?.app.setLang(lang);
  });
  const autoHide = new AutoHide(() => S.player.playing && !queueDrawer.isOpen && !switcher.library.isOpen && !colourPanel?.isOpen && !bar.root.querySelector(':focus-visible'));
  // a stem that is not heard (muted, or another one soloed) is shown as silent: its features read 0,
  // the piano plays no notes, the drums drop no beams; and, as in a quiet passage of the song, its
  // element is not seen at all (presence, below: the student, 2026-11-13; the ball and the record stay).
  const heard = (stem) => S.player.audible(stem);
  const shown = {
    sample: (stem, name, t) => (heard(stem) ? S.sampler.sample(stem, name, t) : 0),
    channel: (stem, name) => S.sampler.channel(stem, name),
  };
  const noNotes = new Float32Array(36);
  const noOnsets = new EventTrack([]);
  const guitarOut = guitarFrame(0, { sampler: { sample: () => 0 }, onsets: noOnsets });
  let lastFrameAt = null;
  const silentPiano = { recent: () => [], activation: () => noNotes };
  // brightness tuning (T): the whole image, each element, each drum piece (default: its density factor);
  // remembered per song, so it is made again for each song
  let tune = null;
  let curve = CURVE.value; // the brightness curve (garden/perceive.js): one value for every element
  const makeTune = () => {
    const open = tune?.open ?? false;
    tune?.dispose();
    const layer = (key, label, u, base = 1, value = 1) => ({ key, label, min: 0, max: 2, step: 0.01, value, onInput: (v) => (u.value = base * v) });
    tune = new TunePanel(app, {
      title: 'Brightness',
      storageKey: `garden-tune:${S.id}`,
      open,
      sliders: [
        { section: 'Overall' },
        layer('exposure', 'Exposure', scene.exposure, 1, 0.5), // (default 0.5 since 2026-11-12: 1 was too bright)
        // audio -> brightness through x^curve (1: as it was; larger: loud passages stand out, the picture darker)
        { key: 'curve', label: 'Brightness curve', min: CURVE.min, max: CURVE.max, step: CURVE.step, value: CURVE.value, onInput: (v) => (curve = v) },
        { key: 'bloom', label: 'Bloom', min: 0, max: 4, step: 0.05, value: BLOOM.strength, onInput: (v) => (scene.bloom.strength.value = v) },
        // how far the glow spreads, and how bright a pixel must be to glow (low: a haze over everything)
        { key: 'bloomRadius', label: 'Bloom radius', min: 0, max: 1, step: 0.01, value: BLOOM.radius, onInput: (v) => (scene.bloom.radius.value = v) },
        { key: 'bloomThreshold', label: 'Bloom threshold', min: 0, max: 0.6, step: 0.01, value: BLOOM.threshold, onInput: (v) => (scene.bloom.threshold.value = v) },
        // the vocal rings' own glow, on top of the bloom above
        { key: 'vocalGlow', label: 'Vocal glow', min: 0, max: 4, step: 0.05, value: VOCAL_GLOW.strength, onInput: (v) => (scene.vocalBloom.strength.value = v) },
        { key: 'vocalGlowRadius', label: 'Vocal glow radius', min: 0, max: 1, step: 0.01, value: VOCAL_GLOW.radius, onInput: (v) => (scene.vocalBloom.radius.value = v) },
        { section: 'Elements' },
        layer('mountain', 'Bass peaks', mountain.gain),
        layer('piano', 'Piano rings', view.exposure, params.exposure),
        layer('vocals', 'Vocal ring', vocal.gain),
        layer('vocals2', 'Vocal ring 2', vocal2.gain),
        layer('guitar', 'Guitar strings', guitarRing.gain),
        layer('record', 'Record', record.gain),
        layer('ball', 'Ball', ballView.gain),
        layer('gain', 'Drum beams', beams.gain, GARDEN.drums.beams.gain),
        { section: 'Lyrics' },
        { key: 'lyrics', label: 'Lyrics', min: 0, max: 2, step: 0.01, value: 1, onInput: (v) => (lyricWall.gain = v) },
        // (on or off for every song: kept apart from this song's values)
        { key: 'translation', label: 'Translation', toggle: true, value: true, store: 'soundscape-lyrics-translation', onInput: (v) => (lyricWall.translation = v) },
        { key: 'lyricVocal', label: 'Lyric vocal glow', min: 0, max: 2, step: 0.01, value: 1, onInput: (v) => (lyricWall.vocalGlow = v) },
        { key: 'duetTint', label: 'Duet tint', min: 0, max: 1, step: 0.01, value: LYRIC_WALL.duet.tint, onInput: (v) => (lyricWall.duetTint = v) },
        // the drums on the lyrics: the current line's shake and the kick flash
        { key: 'lyricShake', label: 'Lyric shake', min: 0, max: 2, step: 0.01, value: 1, onInput: (v) => (lyricWall.shake = v) },
        { section: 'Drum pieces (auto: by hit density)' },
        ...BEAM_PIECES.map((p) => ({ key: p, label: PIECE_LABEL[p], min: 0, max: 1.5, step: 0.01, value: 1, auto: S.beamTrack.autoDim[p], onInput: (v) => S.beamTrack.setDim(p, v) })),
      ],
    });
  };
  makeTune();

  // instant layer: when the whole-song analysis of a song arrives, it replaces the live one (no reset:
  // the ball and the particles carry on; from now on the picture is a pure function of t again)
  const watchAnalysis = (song) => song.later?.then(
    (a) => {
      if (song.analysis === 'instant' || song.analysis === 'deep') return;
      song.setAnalysis(a);
      song.analysis = 'instant';
      song.live?.dispose();
      song.live = null;
      console.info(`instant analysis of ${song.id}: ${a.ms} ms, ${a.events.beats.bpm} BPM`);
      if (song !== S) return;
      hud.sampler = S.sampler;
      hud.drumTrack = S.drumTrack;
      syncDrums();
      makeTune();
      syncBar();
    },
    (err) => {
      console.error(err);
      if (song === S) toast(t('Could not analyse this song: {why}', { why: err.message }));
    },
  );
  watchAnalysis(S);

  // deep layer (desktop app): when the current song's deep analysis is ready, its data replaces the
  // instant layer at the next bar line, crossfaded over one bar (the music never stops)
  let deepSwitch = null; // { song, analysis, t0, t1 } waiting for the bar line
  // the Colours panel: a change applies at once and is saved (a moment later, while a colour is being picked)
  let saveColoursTimer = null;
  const colourPanel = desktop
    ? new ColourPanel(app, colourStore, {
      song: () => ({ key: S.id, title: switcher.find(S.id)?.title ?? '' }),
      on: {
        toast,
        change: (store) => {
          colourStore = store;
          colourFade = null;
          applyColours(coloursFor(S.id));
          const had = ownColours.has(S.id);
          markOwnColours();
          if (had !== ownColours.has(S.id)) {
            switcher.render();
            switcher.library.render();
          }
          clearTimeout(saveColoursTimer);
          saveColoursTimer = setTimeout(() => desktop.colours.save(colourStore).catch((err) => toast(err.message)), 300);
        },
      },
    })
    : null;
  const deepPanel = desktop
    ? new DeepPanel(app, desktop, { song: () => ({ ...parseKey(S.id), key: S.id, title: switcher.find(S.id)?.title ?? '', analysis: S.analysis }), toast, onLocal: () => syncBar() })
    : null;
  async function useDeep(song) {
    const { source, id } = parseKey(song.id);
    const d = await loadDeep(source, id);
    const a = d.missing.length && song.later ? withFallback(d, await song.later) : d;
    const t = song.player.time();
    if (!song.player.playing || song.analysis === 'live') {
      applyDeep(song, a, a.sampler);
      return;
    }
    // the next downbeat a little ahead, one bar to crossfade
    const next = song.downbeats.find((x) => x > t + 0.3) ?? t + 0.5;
    const after = song.downbeats.find((x) => x > next + 0.3) ?? next + 2;
    deepSwitch = { song, a, t0: next, t1: after };
  }
  function applyDeep(song, a, sampler) {
    song.setAnalysis({ sampler, events: a.events, piano: a.piano, guitar: a.guitar, duet: a.duet });
    song.analysis = 'deep';
    song.live?.dispose();
    song.live = null;
    if (song !== S) return;
    hud.sampler = S.sampler;
    hud.drumTrack = S.drumTrack;
    syncDrums();
    makeTune();
    deepPanel?.refresh();
    syncBar();
    toast(t('Deep analysis in use') + (a.missing?.length ? ` (${t('instant layer for: {stems}', { stems: a.missing.join(', ') })})` : ''));
  }
  if (desktop) {
    desktop.deep.onProgress((p) => {
      // any song done: the Analysed list, if it is open
      if (p.state === 'done' && switcher.library.mode === 'deep' && switcher.library.isOpen) switcher.library.loadAnalysed();
      const key = `${p.source}:${p.id}`;
      const title = switcher.find(key)?.title ?? p.id;
      if (S.id !== key) {
        // another song (changed away while it ran): a note only; it opens with its deep analysis next time
        if (p.state === 'done') notice({ title: t('Deep analysis ready'), text: `${title} · ${t('find it under Analysed in the library')}` });
        return;
      }
      deepProgress = p;
      syncBar();
      // the playing song: the garden changes to the deep analysis when asked (the student, 2026-11-13), at the
      // next bar line as before
      if (p.state === 'done') {
        const song = S;
        notice({
          title: t('Deep analysis ready'),
          text: `${title} · ${t('switch the garden to it')}`,
          action: { label: t('Switch now'), run: () => song === S && useDeep(S).catch((err) => toast(t('Could not load the deep analysis: {why}', { why: err.message }))) },
        });
      } else if (p.state === 'error') toast(stageText(p), 8000);
    });
  }

  let lastT = S.player.time();
  let needsReset = true;
  const watchSeek = (player) => player.on((type) => {
    if (type === 'seek') needsReset = true;
    if (type === 'stems') syncDrums();
    if (player !== S.player) return;
    if (type === 'play' || type === 'pause' || type === 'seek' || type === 'ended') {
      media.setPlaying(player.playing);
      media.setPosition(player.position(), player.duration);
      if (type !== 'play') autoHide.wake(); // (paused: the player comes back)
      playback.save();
    }
    if (type === 'ended') playback.ended();
  });
  watchSeek(S.player);

  // --- song change: one continuous fall (transition.js) ---
  let fall = null; // { anim: SongFall, pending, camOffset, tx, tz, last, landedAt }
  const holdCamera = (hold) => {
    scene.controls.enabled = !hold;
    scene.controls.autoRotate = hold ? false : (GARDEN.camera.autoRotate ?? true);
  };
  // play: start playing on landing (default: if the song was playing); done(ok): told once it has landed
  // (ok false: the song could not be opened, the island fell back to the same song). False: a change is
  // already running (nothing done).
  function switchTo(id, { play = null, done = null } = {}) {
    if (fall || id === S.id) return false;
    const pending = { id, song: null, wasPlaying: play ?? S.player.playing, done, ok: true };
    loadSong(id, ctx, mountain).then(
      (song) => {
        pending.song = song;
        watchAnalysis(song);
      },
      (err) => {
        console.error(err);
        toast(t('Could not play that song: {why}', { why: tMessage(err.message) }));
        pending.ok = false;
        pending.song = S; // land back on the same song
      },
    );
    S.player.fadeTo(0, 0.7);
    const target = scene.controls.target;
    const camOffset = scene.camera.position.clone().sub(target);
    fall = {
      anim: new SongFall([0, ballView.mesh.position.y, 0], target.y),
      pending,
      camOffset,
      fwd: new THREE.Vector3(camOffset.x, 0, camOffset.z).normalize(), // towards the camera, level
      tx: target.x,
      tz: target.z,
      last: performance.now() / 1000,
      landedAt: null,
      spin0: ballView.ball.rotation.y, // the ball does not spin while falling
    };
    holdCamera(true);
    switcher.setBusy(true);
    fadeColours(id); // (with the fall)
    return true;
  }
  window.addEventListener('popstate', () => switchTo(songFromUrl()));

  // the next song becomes current (the old island is out of view)
  function swapSong(next) {
    const old = S;
    old.player.pause();
    S = next;
    if (old !== next) old.dispose();
    else S.player.fadeTo(1, 0.3);
    hud.sampler = S.sampler;
    hud.drumTrack = S.drumTrack;
    deepProgress = null;
    closeNotice(); // (a "Switch now" for the song before)
    showSong();
    if (old !== next) playback.arrived(S.id);
    // halfway down: the song title and the stem chips turn to the new song (mutes / solo carry over,
    // the stems load during the rest of the fall); the address changes with the title
    mixer.setPlayer(S.player, { animate: true });
    deepPanel?.refresh();
    colourPanel?.set(colourStore);
    if (old === next) fadeColours(S.id); // (the new song could not be opened: back to this one's colours)
    switcher.setCurrent(S.id, {
      animate: true,
      done: () => {
        if (songFromUrl() === S.id) return;
        const url = new URL(location.href);
        url.searchParams.set('song', S.id);
        history.pushState(null, '', url);
      },
    });
    watchSeek(S.player);
    syncDrums();
    makeTune();
    needsReset = true;
    lastT = S.player.time();
  }

  function stepFall() {
    const now = performance.now() / 1000;
    const dt = Math.min(now - fall.last, 1 / 30); // a stall slows the fall down instead of skipping it
    fall.last = now;
    const next = fall.pending.song;
    const p = fall.anim.step(dt, { ready: !!next, yLand: next ? next.ball.y : 0 });
    if (p.swap) swapSong(next);
    // forward (towards the camera) -> scene x / z
    const { fwd } = fall;
    world.position.set(fwd.x * p.worldF, p.worldY, fwd.z * p.worldF);
    const bf = p.ball[2] - p.worldF;
    ballView.mesh.position.set(fwd.x * bf, p.ball[1] - p.worldY, fwd.z * bf);
    if (fall.landedAt === null && !p.landed) ballView.ball.rotation.y = fall.spin0; // no spin until it lands
    ballView.air.value = p.air;
    const target = scene.controls.target.set(fall.tx + fwd.x * p.targetF, p.targetY, fall.tz + fwd.z * p.targetF);
    scene.camera.position.copy(target).addScaledVector(fall.camOffset, p.zoom);
    streaks.update(p.targetY, p.speed, p.streaks, target.x, target.z);
    if (p.landed) {
      fall.landedAt = fall.anim.tau;
      switcher.setBusy(false); // (another change waits until this one is done: switchTo checks `fall`)
      // spin again from the angle it fell with (the new song's time starts the spin)
      ballView.spinOffset = fall.spin0 - S.player.time() * GARDEN.ball.spin;
      ballView.ball.rotation.y = fall.spin0;
      if (fall.pending.wasPlaying && fall.pending.ok) S.player.play();
      fall.pending.done?.(fall.pending.ok);
    }
    if (fall.landedAt !== null) record.pulse.value = Math.max(record.pulse.value, Math.exp(-(fall.anim.tau - fall.landedAt) / 0.35));
    if (p.done) {
      // move the island (and the camera with it) back to the origin: nothing changes on screen
      const shift = world.position.clone();
      world.position.set(0, 0, 0);
      scene.camera.position.sub(shift);
      scene.controls.target.sub(shift);
      streaks.update(0, 0, 0);
      fall = null;
      holdCamera(false);
    }
  }

  // --- per frame ---
  function applyFrame(t) {
    stepColours();
    S.live?.update(); // instant layer before its whole-song analysis is ready
    if (deepSwitch?.song === S && t >= deepSwitch.t0) {
      const { a, t0, t1 } = deepSwitch;
      deepSwitch = null;
      applyDeep(S, a, blendSampler(S.sampler, a.sampler, t0, t1));
      S.deepSampler = a.sampler; // the blend ends at t1; from then on the deep data alone
      S.deepT1 = t1;
    }
    if (S.deepSampler && t >= S.deepT1) {
      S.sampler = S.deepSampler;
      hud.sampler = S.sampler;
      S.deepSampler = null;
    }
    // the brightness curve: every audio value that drives a brightness goes through it (the state functions)
    if (S.beamTrack.gamma !== curve) S.beamTrack.setCurve(curve);
    lyricWall.curve = curve;
    sim.view.curve.value = curve;
    const pf = computePiano(t, { sampler: shown, piano: heard('piano') ? S.piano : silentPiano, params, gamma: curve });
    applyPianoUniforms(U, pf);
    sim.view.pianoAct.array.splice(0, 36, ...pf.act);
    sim.view.pianoLevel.value = pf.glowLevel;
    for (let k = 0; k < MOUNTAIN_BANDS; k++) levels[k] = shown.sample('bass', `spec_${k}`, t);
    mountain.update(levels, curve);
    const now = performance.now() / 1000;
    const dt = Math.min(0.1, now - (lastFrameAt ?? now));
    // each element only while its stem sounds (Presence): silent or muted, it is not seen
    mountain.setShow(presence.bass.update(shown.sample('bass', 'level', t), t, dt));
    view.show.value = presence.piano.update(pf.level, t, dt);
    view.material.visible = view.show.value > 0.001;
    // drums: beams falling onto the plane below the record, ripples where they land
    beams.update(S.beamTrack, t, heard('drums'), scene.controls.getAzimuthalAngle());
    record.update(recordFrame(S.beats.beatPos(t), GARDEN.record, barPos(S.downbeats, t)), perceive(shown.sample('bass', 'env_slow', t), curve));
    const vf = vocalFrame(t, shown, S.vocalPitchMedian, GARDEN.vocal, 'vocals', curve);
    vocal.update(vf);
    vocal.setShow(presence.vocals.update(vf.level, t, dt));
    // the second singer (a duet): its own stem, the same reference pitch; only in a duet
    const vf2 = S.duet ? vocalFrame(t, shown, S.vocalPitchMedian, vocal2Param, 'vocals2', curve) : null;
    if (vf2) vocal2.update(vf2);
    vocal2.setShow(presence.vocals2.update(vf2 ? vf2.level : 0, t, dt));
    // guitar strings: features read 0 and no plucks while the guitar is not heard
    const g = S.guitar;
    const gf = g ? guitarFrame(t, { sampler: shown, onsets: heard('guitar') ? g.onsets : noOnsets, lead: g.lead, bounds: g.bounds }, STRINGS, guitarOut, curve) : null;
    presence.guitar.update(gf ? Math.max(...gf.level) : 0, t, dt);
    guitarRing.update(gf, pf.sectorOffset, t, !!g && guitarShown && presence.guitar.want, dt, curve);
    // lyrics on the far wall, the word being sung driven by the voice (lineVoice: 0 while muted; a duet: each
    // line by its singer, found once per song); faded out while the island falls to the next song
    if (lyricWall.lyrics !== S.lyrics || lyricOwnersOf !== S.duet) {
      lyricWall.lyrics = S.lyrics;
      lyricOwnersOf = S.duet;
      lyricWall.owners = S.lyrics && S.duet ? lineOwners(S.lyrics.lines, (stem, x) => S.sampler.sample(stem, 'level', x)) : null;
    }
    lyricWall.update(t, { camera: scene.camera, target: scene.controls.target, want: !fall, now, voice: { sample: (stem, name, x) => S.sampler.sample(stem, name, x), heard, duet: !!S.duet }, drums: { track: S.beamTrack, heard: heard('drums') } });
    lastFrameAt = now;
    return pf;
  }

  function frame() {
    const t = S.player.time();
    const dt = t - lastT;
    const pf = applyFrame(t);
    if (needsReset || dt < 0 || dt > SEEK_JUMP) {
      sim.reset();
      S.ball.reset(t);
      needsReset = false;
    } else if (dt > 0) {
      sim.step(lastT, t);
      S.ball.step(t);
    }
    ballView.update(t, S.ball);
    if (fall) stepFall();
    lastT = t;
    U.time.value = t;
    sim.updateRenderData();
    scene.render();
    bar.update();
    hud.draw({ t, state: S.player.playing ? 'playing' : 'paused', latency: S.player.latency, sync: drumSync(t, S.drumTrack, params), piano: pf });
  }

  // exposed for automated checks (the song parts follow the current song)
  window.soundscape = {
    backend: 'webgpu-garden', scene, sim, view, mountain, record, vocal, vocal2, beams, guitarRing, lyricWall, strings: STRINGS, world, streaks, switchTo,
    get song() { return S; },
    get player() { return S.player; },
    get sampler() { return S.sampler; },
    get drumTrack() { return S.drumTrack; },
    get piano() { return S.piano; },
    get ball() { return S.ball; },
    get beamTrack() { return S.beamTrack; },
    colourPanel,
    // a slider of the Brightness panel, by its key (the in-app checks); the brightness curve
    setTune: (key, v) => tune.set(tune.sliders.find((s) => s.key === key), v),
    setCurve: (v) => tune.set(tune.sliders.find((s) => s.key === 'curve'), v),
    get curve() { return curve; },
    // the colour each element uses now (its uniform or parameter), for the in-app checks
    colourValues: () => ({
      mountain: mountain.color.toArray(), ball: ballView.colour.value.toArray(), piano: sim.view.pianoColor.value.toArray(),
      vocals: vocal.colour.value.toArray(), vocals2: vocal2.colour.value.toArray(), guitar: guitarRing.colour.value.toArray(),
      ...Object.fromEntries(BEAM_PIECES.map((p) => [p, beams.pieces.find((x) => x.piece === p).colour.value.toArray()])),
      background: scene.renderer.getClearColor(new THREE.Color()).toArray(), record: record.colour.value.toArray(), lyrics: lyricWall.colour.value.toArray(),
    }),
    get falling() { return !!fall; },
    get analysis() { return S.analysis; },
    get guitar() { return S.guitar; },
    get playback() { return playback; },
    bar,
    queueDrawer,
    library: switcher.library,
  };

  // --- imported files (desktop app): File menu / import button / drag and drop ---
  if (desktop) {
    desktop.library.onChanged(async ({ added, skipped }) => {
      await switcher.refresh();
      if (skipped.length) toast(skipped.map((x) => `${x.path.split(/[\\/]/).pop()}: ${tMessage(x.reason)}`).join('\n'), 8000);
      if (added.length) {
        switcher.showSource('local');
        switchTo(`local:${added[0].id}`); // play the (first) imported song
      }
    });
    let depth = 0; // dragenter / dragleave also fire for child elements
    const dropping = (on) => document.body.classList.toggle('dropping', on);
    window.addEventListener('dragenter', (e) => {
      if (![...e.dataTransfer.types].includes('Files')) return;
      depth++;
      dropping(true);
    });
    window.addEventListener('dragleave', () => {
      depth = Math.max(0, depth - 1);
      if (!depth) dropping(false);
    });
    window.addEventListener('dragover', (e) => e.preventDefault());
    window.addEventListener('drop', (e) => {
      e.preventDefault();
      depth = 0;
      dropping(false);
      if (e.dataTransfer.files.length) desktop.library.importFiles(e.dataTransfer.files);
    });
  }

  say('');
  status.remove();
  scene.renderer.setAnimationLoop(frame);
  switcher.reveal();
}

main().catch((err) => {
  console.error(err);
  document.getElementById('status').textContent = `error: ${err.message}`;
});
