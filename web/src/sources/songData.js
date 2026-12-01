import { SongPlayer } from '../audio/SongPlayer.js';
import { BASS_SPECTRUM } from '../data/bassSpectrum.js';
import { FeatureSampler } from '../data/FeatureSampler.js';
import { PianoTrack } from '../data/PianoTrack.js';
import { analyseSong } from '../instant/client.js';
import { LiveSampler } from '../instant/live.js';
import { loadDeep, withFallback } from './deep.js';
import { desktop, parseKey, sourceOf } from './index.js';
import { DEFAULT_REGISTERS, silentEvents, silentNotes } from './silent.js';

// Every source supplies the same inputs for playback and visualization. Imported audio
// starts with a live sampler while the worker builds its seekable timeline.
export async function loadSongData(key, ctx) {
  const source = sourceOf(key);
  const { id } = parseKey(key);
  const loadLyrics = () => source.lyrics(id);
  if (source.id === 'curated') return { ...await loadCurated(id, ctx), loadLyrics };
  if (desktop && (await desktop.deep.status(source.id, id)).ready) {
    const deep = await loadDeep(source.id, id);
    const player = deep.audio ? await SongPlayer.fromFiles(ctx, deep.audio) : await SongPlayer.fromBytes(ctx, await source.audio(id));
    try {
      const data = deep.missing.length ? withFallback(deep, await analyseSong(key, player.tracks.get('mix').buffer, { signal: player.abort.signal })) : deep;
      return { player, data, analysis: 'deep', loadLyrics };
    } catch (err) {
      player.dispose();
      throw err;
    }
  }

  const player = await SongPlayer.fromBytes(ctx, await source.audio(id));
  const live = new LiveSampler(ctx, player.master);
  const later = analyseSong(key, player.tracks.get('mix').buffer, { signal: player.abort.signal });
  const data = { sampler: live, events: silentEvents, piano: new PianoTrack(silentNotes, DEFAULT_REGISTERS) };
  return { player, data, analysis: 'live', loadLyrics, live, later };
}

async function loadCurated(id, ctx) {
  const config = await fetch(`config/${id}.json`).then((r) => r.json());
  const base = `songs/${id}`;
  const [sampler, events] = await Promise.all([
    FeatureSampler.load(`${base}/features`),
    fetch(`${base}/features/events.json`).then((r) => r.json()),
  ]);
  const bands = config.stems.find((s) => s.id === 'bass').spectrum.bands;
  if (bands !== BASS_SPECTRUM.bands) throw new Error(`${id}: ${bands} bass bands, the mountain has ${BASS_SPECTRUM.bands}`);
  const pianoStem = config.stems.find((s) => s.id === 'piano');
  const piano = await PianoTrack.load(`${base}/features/piano_notes.json`, pianoStem.chroma.registersMidi);
  const player = await SongPlayer.load(ctx, `${base}/web`, { excerptStart: config.audio.excerpt.start });
  return { player, data: { sampler, events, piano }, analysis: 'curated' };
}
