import './style.css';
import { mixColours, resolve } from './colours.js';
import { createGarden } from './garden/createGarden.js';
import { STRINGS } from './garden/guitarState.js';
import { gardenParams } from './garden/params.js';
import { CURVE } from './garden/perceive.js';
import { previewScene, trioScene } from './garden/sceneConfig.js';
import { loadGardenSong } from './garden/song.js';
import { createSongTransition } from './garden/songTransition.js';
import { createGardenTuning } from './garden/tuning.js';
import { getLang, onLang, setLang, t, tMessage } from './i18n.js';
import { MediaKeys } from './player/mediaSession.js';
import { Playback, loadSaved } from './player/Playback.js';
import { fromList } from './player/queue.js';
import { drumSync } from './sim/frameState.js';
import { SongSession } from './player/SongSession.js';
import { sceneParameters, sceneSelection } from './scene/selection.js';
import { SOURCES, analysedSongs, desktop, parseKey } from './sources/index.js';
import { AutoHide } from './ui/AutoHide.js';
import { ColourPanel } from './ui/ColourPanel.js';
import { createDeepControls } from './ui/DeepControls.js';
import { pickAudio, watchAudioImports } from './ui/fileImport.js';
import { chooseFirstSong } from './ui/FirstRun.js';
import { Hud } from './ui/Hud.js';
import { PlayerBar } from './ui/PlayerBar.js';
import { QueueDrawer } from './ui/QueueDrawer.js';
import { SongSwitcher } from './ui/SongSwitcher.js';
import { ownColours } from './ui/songList.js';
import { StemMixer } from './ui/StemMixer.js';
import { toast } from './ui/Toast.js';

const DEFAULT_SONG = 'stop-this-flame';
const LAYERS = ['mountain', 'drums', 'piano', 'vocals', 'record', 'ball', 'guitar', 'saxophone']; // keys 1..8
const SEEK_JUMP = 0.1;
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
  saxophone: { label: 'Saxophone → horn', color: '#ffdd95' },
  other: { label: 'Other', color: '#9999e6' },
};

async function main() {
  const app = document.getElementById('app');
  const status = document.getElementById('status');
  const say = (msg) => (status.textContent = msg);
  let session;
  let playback = null; // the queue and the player's behaviour (player/Playback.js), once the first song is in
  // the player as it was left: the queue, the song and where in it, the volume, the mode (an address with
  // ?song= opens that song instead)
  const saved = await loadSaved(desktop);
  const params = new URLSearchParams(location.search);
  const builtIn = desktop ? trioScene() : previewScene(params.get('scene'));
  const selection = sceneSelection({ storage: localStorage, builtIn });
  const sceneParams = await sceneParameters(selection.definition);
  let recoveringScene = false;
  function restoreSceneAfterError(error) {
    if (recoveringScene) return true;
    if (!selection.rollback()) return false;
    recoveringScene = true;
    sessionStorage.setItem('soundscape-scene-error', error.message);
    location.reload();
    return true;
  }
  const firstKey = params.get('song') ?? saved.current;
  const demo = SOURCES.some((source) => source.id === 'curated') ? DEFAULT_SONG : null;
  const isCurated = (songKey) => parseKey(songKey).source === 'curated';
  if (!demo && saved.queue.items.some(({ key }) => isCurated(key))) {
    saved.queue = fromList(saved.queue, saved.queue.items.filter(({ key }) => !isCurated(key)), firstKey);
  }
  status.style.zIndex = 25; // keep the loading message above the fade
  let garden;
  let ctx;
  async function loadSong(key) {
    if (!garden) {
      if (!navigator.gpu) throw new Error('WebGPU is not available in this browser (use Chrome, Edge or Safari 26+)');
      say('starting WebGPU…');
      try {
        garden = await createGarden(app, params.get('strings'), selection.definition, sceneParams.values);
      } catch (error) {
        restoreSceneAfterError(error);
        throw error;
      }
      ctx = new AudioContext({ sampleRate: 44100, latencyHint: 'interactive' });
      say('loading song…');
    }
    return loadGardenSong(key, ctx, garden.mountain.cols);
  }

  let firstSong;
  let firstList;
  let firstContext;
  if (firstKey && (demo || !isCurated(firstKey))) {
    try {
      firstSong = await loadSong(firstKey);
      if (saved.current === firstSong.id && saved.position > 0) {
        await firstSong.player.seek(Math.min(saved.position, Math.max(0, firstSong.player.duration - 1)));
      }
    } catch (err) {
      firstSong?.dispose();
      firstSong = null;
      if (!garden || !ctx || firstKey === demo) throw err;
      console.error(err);
      toast(t('Could not open that song: {why}', { why: tMessage(err.message) }));
    }
  }

  if (!firstSong && params.has('song')) {
    const url = new URL(location.href);
    url.searchParams.delete('song');
    history.replaceState(null, '', url);
  }

  const guided = !!desktop && !firstSong && (!firstKey || !demo);
  if (guided) {
    const { song, list, context } = await chooseFirstSong({ desktop, loadSong,
      localSource: SOURCES.find((s) => s.id === 'local'),
      neteaseSource: SOURCES.find((s) => s.id === 'netease'),
    });
    firstSong = song;
    firstList = list;
    firstContext = context;
    saved.queue = fromList(saved.queue, list, song.id);
  } else if (!firstSong) {
    firstSong = await loadSong(demo);
  }

  const initialUrlSong = guided || !demo ? firstSong.id : demo;
  const songFromUrl = () => new URLSearchParams(location.search).get('song') ?? initialUrlSong;
  const { scene, sim, view, mountain, record, ballView, vocal, vocal2, beams, guitarRing, lyricWall, world, streaks } = garden;
  const switcher = new SongSwitcher(document.body, firstSong.id, {
    sources: SOURCES,
    // a song chosen in a library list: the queue becomes that list
    onSelect: (key, list) => (playback ? playback.chooseFromList(key, list) : switchTo(key)),
    onQueue: (action, song) => (action === 'next' ? playback?.playNext(song) : playback?.add(song)),
    onImport: desktop ? () => pickAudio(desktop.library) : null,
    toast,
    analysis: () => session?.current.analysis ?? null,
    analysed: desktop ? analysedSongs : null,
  });
  if (guided) {
    switcher.library.remember(firstList);
    switcher.library.showMode(parseKey(firstSong.id).source);
    if (firstContext) switcher.library.contexts.set(firstSong.id, firstContext);
  }
  session = new SongSession(firstSong, {
    load: loadSong,
    onPlayer: handlePlayer,
    onAnalysis: handleAnalysis,
    onLoadError: (err) => {
      console.error(err);
      toast(t('Could not play that song: {why}', { why: tMessage(err.message) }));
    },
    onAnalysisError: (layer, err) => {
      console.error(err);
      toast(layer === 'instant'
        ? t('Could not analyse this song: {why}', { why: err.message })
        : t('Could not load the deep analysis: {why}', { why: err.message }));
    },
  });

  // --- colours (the Colours panel, desktop app): all songs' and each song's, resolved per song ---
  // (colours.js; every element's colour is a uniform, so a change needs no rebuild)
  let colourStore = desktop ? await desktop.colours.load().catch(() => null) : null;
  colourStore ??= { global: {}, songs: {} };
  const coloursFor = (key) => resolve(colourStore.global, colourStore.songs[key], garden.sceneColours);
  let shownColours = null; // what the elements show now
  let colourFade = null; // { from, to, start }: a song change, over COLOUR_FADE s
  const COLOUR_FADE = 1.5;
  function applyColours(colours) {
    shownColours = colours;
    garden.setColours(colours);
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
  applyColours(coloursFor(session.current.id)); // (no change unless the user set colours)

  const hud = new Hud(app, { sampler: session.current.sampler, drumTrack: session.current.drumTrack });
  const toggleLayer = (i) => garden.toggleLayer(LAYERS[i], session.current);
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
      deep: () => deepControls.show(),
      colours: () => colourPanel?.show(),
      queue: () => showQueue(!queueDrawer.isOpen),
      fullscreen: () => (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen()).catch(() => {}),
      lang: () => setLang(getLang() === 'zh' ? 'en' : 'zh'),
    },
    keys: { toggleHud: () => hud.toggle(), resetView: () => scene.resetView(), toggleLayer, toggleLyrics },
  });
  if (!desktop) bar.root.querySelector('[data-act="colours"]').hidden = true; // (the colours are kept by the desktop app)
  const mixer = new StemMixer(app, STEM_UI, { onError: (msg) => toast(msg) });
  mixer.setPlayer(session.current.player);
  // media keys and the system's Now Playing
  const media = new MediaKeys({
    play: () => session.current.player.play(),
    pause: () => session.current.player.pause(),
    previous: () => playback.previous(),
    next: () => playback.next(),
    seek: (t) => session.current.player.seek(t),
    seekBy: (dt) => session.current.player.seek(session.current.player.position() + dt),
  });
  const songMeta = (key) => switcher.find(key) ?? { key, title: key, colors: ['#888', '#444'] };
  const deepControls = createDeepControls(app, {
    desktop, current: () => session.current, bar, find: (key) => switcher.find(key),
    library: switcher.library, useDeep: (song) => session.useDeep(song), toast,
  });
  const syncBar = () => {
    const hasStems = session.current.player.stemIds.length > 0;
    bar.setToggle('stems', hasStems && !mixer.root.classList.contains('collapsed'), hasStems);
    bar.setToggle('lyrics', lyricWall.shown);
  };
  const showSong = () => {
    deepControls.follow();
    const meta = songMeta(session.current.id);
    bar.setPlayer(session.current.player);
    bar.setSong(meta);
    media.setSong(meta);
    media.setPlaying(session.current.player.playing);
    media.setPosition(session.current.player.position(), session.current.player.duration);
    syncBar();
  };
  playback = new Playback(ctx, desktop, {
    song: () => session.current,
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
  if (guided) {
    playback.arrived(firstSong.id);
    await playback.saveNow();
  }
  // the song pill's details may come a little later (a NetEase song looked up): the bar again then
  switcher.ready.then(() => {
    showSong();
    if (!guided) playback.arrived(session.current.id);
  });
  const handleScene = desktop?.scene ? (await import('./ui/SceneControls.js')).sceneCommands(desktop.scene, {
    selection, currentSong: () => session.current, savePlayback: () => playback.saveNow(), reload: () => location.reload(), toast,
  }) : null;
  desktop?.player.onCommand((action) => {
    if (action === 'playPause') bar.toggle();
    else if (action === 'previous') playback.previous();
    else if (action === 'next') playback.next();
    else if (action === 'volumeUp') playback.setVolume(playback.volume + 0.1);
    else if (action === 'volumeDown') playback.setVolume(playback.volume - 0.1);
    else if (action === 'mode') playback.cycleMode();
    else handleScene?.(action);
  });
  // the interface's language (i18n.js): every part that shows text draws itself again; the desktop app's
  // menu too
  desktop?.app.setLang(getLang());
  onLang((lang) => {
    bar.labels();
    hud.labels();
    mixer.labels();
    mixer.build(session.current.player, false);
    switcher.render();
    switcher.library.render();
    queueDrawer.set(playback.queue);
    deepControls.relabel();
    makeTune();
    syncBar();
    desktop?.app.setLang(lang);
  });
  const autoHide = new AutoHide(() => session.current.player.playing && !queueDrawer.isOpen && !switcher.library.isOpen && !colourPanel?.isOpen && !bar.root.querySelector(':focus-visible'));
  // Brightness settings are remembered per song.
  let tune = null;
  let curve = CURVE.value;
  const makeTune = () => {
    const open = tune?.open ?? false;
    tune?.dispose();
    tune = createGardenTuning(app, garden, session.current, { open, setCurve: (v) => (curve = v), sceneParams });
  };
  const refreshAnalysis = () => {
    hud.sampler = session.current.sampler;
    hud.drumTrack = session.current.drumTrack;
    garden.syncDrums(session.current);
    makeTune();
  };
  makeTune();

  // the Colours panel: a change applies at once and is saved (a moment later, while a colour is being picked)
  let saveColoursTimer = null;
  const colourPanel = desktop
    ? new ColourPanel(app, colourStore, {
      defaults: garden.sceneColours,
      song: () => ({ key: session.current.id, title: switcher.find(session.current.id)?.title ?? '' }),
      on: {
        toast,
        change: (store) => {
          colourStore = store;
          colourFade = null;
          applyColours(coloursFor(session.current.id));
          const had = ownColours.has(session.current.id);
          markOwnColours();
          if (had !== ownColours.has(session.current.id)) {
            switcher.render();
            switcher.library.render();
          }
          clearTimeout(saveColoursTimer);
          saveColoursTimer = setTimeout(() => desktop.colours.save(colourStore).catch((err) => toast(err.message)), 300);
        },
      },
    })
    : null;
  function handleAnalysis(kind, data) {
    if (kind === 'blend-ended') {
      hud.sampler = session.current.sampler;
      return;
    }
    refreshAnalysis();
    if (kind === 'instant') {
      deepControls.sync();
      console.info(`instant analysis of ${session.current.id}: ${data.ms} ms, ${data.events.beats.bpm} BPM`);
    } else deepControls.applied(data);
  }

  let lastT = session.current.player.time();
  let needsReset = true;
  function handlePlayer(type, player) {
    if (type === 'seek') needsReset = true;
    if (type === 'stem-list') {
      mixer.carry(player);
      mixer.setPlayer(player);
      syncBar();
    }
    if (type === 'stems') garden.syncDrums(session.current);
    if (type === 'play' || type === 'pause' || type === 'seek' || type === 'ended') {
      media.setPlaying(player.playing);
      media.setPosition(player.position(), player.duration);
      if (type !== 'play') autoHide.wake(); // (paused: the player comes back)
      playback.save();
    }
    if (type === 'ended') playback.ended();
  }
  session.start();

  const transition = createSongTransition(garden, {
    session, onSwap: swapSong, onLand: () => switcher.setBusy(false),
  });
  function switchTo(id, options) {
    if (!session.begin(id, options)) return false;
    transition.start();
    switcher.setBusy(true);
    fadeColours(id); // (with the fall)
    return true;
  }
  window.addEventListener('popstate', () => switchTo(songFromUrl()));

  // the next song becomes current (the old island is out of view)
  function swapSong(changed) {
    showSong();
    if (changed) playback.arrived(session.current.id);
    // halfway down: the song title and the stem chips turn to the new song (mutes / solo carry over,
    // the stems load during the rest of the fall); the address changes with the title
    mixer.setPlayer(session.current.player, { animate: true });
    deepControls.refresh();
    colourPanel?.set(colourStore);
    if (!changed) fadeColours(session.current.id);
    switcher.setCurrent(session.current.id, {
      animate: true,
      done: () => {
        if (songFromUrl() === session.current.id) return;
        const url = new URL(location.href);
        url.searchParams.set('song', session.current.id);
        history.pushState(null, '', url);
      },
    });
    refreshAnalysis();
    needsReset = true;
    lastT = session.current.player.time();
  }

  let renderedSong;
  let renderedAt;
  let renderedNumber = 0;

  function drawFrame() {
    const song = session.current;
    const t = song.player.time();
    const dt = t - lastT;
    stepColours();
    session.update(t);
    const pf = garden.update(song, t, { curve, falling: transition.active });
    if (needsReset || dt < 0 || dt > SEEK_JUMP) {
      sim.reset();
      song.ball.reset(t);
      needsReset = false;
    } else if (dt > 0) {
      sim.step(lastT, t);
      song.ball.step(t);
    }
    ballView.update(t, song.ball);
    transition.update();
    lastT = t;
    garden.render(t);
    if (song === session.current) {
      renderedSong = song.id;
      renderedAt = t;
      renderedNumber++;
    }
    bar.update();
    hud.draw({ t, state: session.current.player.playing ? 'playing' : 'paused', latency: session.current.player.latency, sync: drumSync(t, session.current.drumTrack, gardenParams), piano: pf });
  }
  let renderingStopped = false;
  function stopRendering(error) {
    if (renderingStopped) return;
    renderingStopped = true;
    console.error(error);
    scene.renderer.setAnimationLoop(null);
    if (!restoreSceneAfterError(error)) toast(t('Scene rendering stopped: {why}', { why: error.message }));
  }
  function frame() {
    try {
      drawFrame();
    } catch (error) {
      stopRendering(error);
    }
  }

  // exposed for automated checks (the song parts follow the current song)
  window.soundscape = {
    backend: 'webgpu-garden', scene, sim, view, mountain, record, vocal, vocal2, beams, guitarRing, saxHorn: garden.saxHorn, lyricWall, strings: STRINGS, world, streaks, switchTo,
    get song() { return session.current; },
    get player() { return session.current.player; },
    get sampler() { return session.current.sampler; },
    get drumTrack() { return session.current.drumTrack; },
    get piano() { return session.current.piano; },
    get ball() { return session.current.ball; },
    get beamTrack() { return session.current.beamTrack; },
    colourPanel,
    // a slider of the Brightness panel, by its key (the in-app checks); the brightness curve
    setTune: (key, v) => tune.set(tune.sliders.find((s) => s.key === key), v),
    setCurve: (v) => tune.set(tune.sliders.find((s) => s.key === 'curve'), v),
    get curve() { return curve; },
    colourValues: garden.colourValues,
    get falling() { return transition.active; },
    get renderedFrame() { return { song: renderedSong, time: renderedAt, number: renderedNumber }; },
    get analysis() { return session.current.analysis; },
    get sceneName() { return selection.definition.meta.name; },
    get guitar() { return session.current.guitar; },
    get saxophone() { return session.current.saxophone; },
    get playback() { return playback; },
    bar,
    queueDrawer,
    library: switcher.library,
  };

  // --- imported files (desktop app): File menu / import button / drag and drop ---
  if (desktop) {
    watchAudioImports(desktop.library, async (added) => {
      await switcher.refresh();
      switcher.showSource('local');
      switchTo(`local:${added[0].id}`);
    });
  }

  say('');
  status.remove();
  const sceneError = sessionStorage.getItem('soundscape-scene-error');
  if (sceneError) {
    sessionStorage.removeItem('soundscape-scene-error');
    toast(t('Previous scene restored: {why}', { why: sceneError }));
  }
  scene.renderer.setAnimationLoop(frame);
  scene.renderer.backend.device?.addEventListener('uncapturederror', ({ error }) => stopRendering(error));
  switcher.reveal();
}

main().catch((err) => {
  console.error(err);
  document.getElementById('status').textContent = `error: ${err.message}`;
});
