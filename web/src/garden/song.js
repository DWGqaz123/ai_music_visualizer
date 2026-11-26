import { BASS_SPECTRUM } from '../data/bassSpectrum.js';
import { BeatGrid } from '../data/BeatGrid.js';
import { EventTrack } from '../data/EventTrack.js';
import { loadSongData } from '../sources/songData.js';
import { BEAM_PIECES, BeamTrack, GARDEN, SummitBall, bandAt, columnHeight } from './gardenState.js';
import { gardenParams } from './params.js';

function median(arr) {
  const s = Float32Array.from(arr).sort();
  return s[s.length >> 1];
}

// Bind a song's analysis to the garden's event tracks and summit physics.
export async function loadGardenSong(key, ctx, columns) {
  return bindGardenSong(key, columns, await loadSongData(key, ctx));
}

export function bindGardenSong(key, columns, { player, data, analysis, loadLyrics, live = null, later = null }) {
  const song = { id: key, player, live, later, analysis, lyrics: null };

  // summit ball: the ground under it is the highest of the central columns
  const summitCols = columns.filter((c) => Math.hypot(c.x, c.z) <= GARDEN.ball.footprint);
  const bandLv = new Float32Array(BASS_SPECTRUM.bands);
  // (bass not heard: the columns stand at their rest height, as the mountain shows them)
  const summitHeight = (t) => {
    const heard = player.audible('bass');
    let h = 0;
    for (const c of summitCols) {
      const i = Math.min(BASS_SPECTRUM.bands - 2, Math.floor(c.band));
      bandLv[i] = heard ? song.sampler.sample('bass', `spec_${i}`, t) : 0;
      bandLv[i + 1] = heard ? song.sampler.sample('bass', `spec_${i + 1}`, t) : 0;
      h = Math.max(h, columnHeight(c, bandAt(bandLv, c.band)));
    }
    return h;
  };
  song.setAnalysis = (a) => {
    // drum pieces: one onset track each (thresholds from the drum table)
    const pieceTrack = (name) => new EventTrack(a.events.onsets[`drums/${name}`] ?? [], { minStrength: gardenParams.drums[name].minStrength });
    const kicks = pieceTrack('kick');
    Object.assign(song, {
      sampler: a.sampler,
      onsets: a.events.onsets,
      piano: a.piano,
      kicks,
      drumTrack: new EventTrack(a.events.onsets.drums ?? [], { minStrength: gardenParams.drumMinStrength }),
      beats: new BeatGrid(a.events.beats.beats),
      downbeats: a.events.beats.downbeats,
      // a duet: both vocal rings measured from the two singers' common reference pitch
      vocalPitchMedian: a.duet ? a.duet.refPitch : median(a.sampler.channel('vocals', 'pitch_midi')),
      duet: a.duet ?? null,
      beamTrack: new BeamTrack(Object.fromEntries(BEAM_PIECES.map((p) => [p, p === 'kick' ? kicks : pieceTrack(p)]))),
      // the string ring: only in the deep layer of a song with a guitar
      guitar: a.guitar ? { ...a.guitar, onsets: new EventTrack(a.events.onsets.guitar ?? []) } : null,
      // the horn: only in the deep layer of a song with a saxophone
      saxophone: a.saxophone ? {
        median: a.saxophone.median,
        pitch: (t) => a.sampler.sample('saxophone', 'wind_pitch', t),
        level: (t) => a.sampler.sample('saxophone', 'env_fast', t),
        bright: (t) => a.sampler.sample('saxophone', 'wind_bright', t),
      } : null,
    });
    if (song.ball) song.ball.kicks = kicks;
  };
  song.stopLive = () => {
    song.live?.dispose();
    song.live = null;
  };
  song.dispose = () => {
    song.stopLive();
    player.dispose();
  };
  try {
    song.setAnalysis(data);
    song.ball = new SummitBall(summitHeight, GARDEN.ball, { kicks: song.kicks });
  } catch (err) {
    song.dispose();
    throw err;
  }
  loadLyrics().then(
    (lyrics) => {
      if (!player.disposed && lyrics?.lines?.length) song.lyrics = lyrics;
    },
    (err) => console.warn(`no lyrics for ${key}: ${err.message}`),
  );
  return song;
}
