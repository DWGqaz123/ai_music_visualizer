import { describe, expect, it } from 'vitest';
import { PianoTrack } from '../src/data/PianoTrack.js';
import { BeamTrack, GARDEN, SummitBall, barPos, beamsAt, mountainColumns, mountainFrame, recordFrame, vocalFrame } from '../src/garden/gardenState.js';
import { EventTrack } from '../src/data/EventTrack.js';
import { BeatGrid } from '../src/data/BeatGrid.js';
import { computePiano } from '../src/sim/frameState.js';
import { DEFAULT_PARAMS } from '../src/sim/params.js';
import { parseKey, songKey } from '../src/sources/index.js';
import { DEFAULT_REGISTERS, silentEvents, silentNotes } from '../src/sources/silent.js';

const silentSampler = { has: () => false, sample: () => 0, channel: () => new Float32Array(1) }; // every feature 0

describe('song keys', () => {
  it('a curated song keeps its id, other sources are prefixed', () => {
    expect(songKey('curated', 'stop-this-flame')).toBe('stop-this-flame');
    expect(songKey('local', 'ab12cd34ef567890')).toBe('local:ab12cd34ef567890');
    expect(parseKey('stop-this-flame')).toEqual({ source: 'curated', id: 'stop-this-flame' });
    expect(parseKey('local:ab12cd34ef567890')).toEqual({ source: 'local', id: 'ab12cd34ef567890' });
    expect(parseKey(songKey('netease', '123'))).toEqual({ source: 'netease', id: '123' });
  });
});

describe('a song without analysis (imported file) is drawn as silence', () => {
  const finite = (o) => JSON.stringify(o, (_k, v) => (typeof v === 'number' && !Number.isFinite(v) ? 'BAD' : v)).includes('BAD') === false;

  it('every garden mapping gives finite values, at rest', () => {
    const piano = new PianoTrack(silentNotes, DEFAULT_REGISTERS);
    const beats = new BeatGrid(silentEvents.beats.beats);
    const median = Float32Array.from(silentSampler.channel('vocals', 'pitch_midi')).sort()[0];
    const empty = () => new EventTrack([]);
    const track = new BeamTrack({ kick: empty(), snare: empty(), toms: empty(), hh: empty(), ride: empty(), crash: empty() });
    const cols = mountainColumns(GARDEN.mountain, 24);
    for (const t of [0, 1.5, 60, 239.9]) {
      const v = vocalFrame(t, silentSampler, median);
      expect(finite(v)).toBe(true);
      expect(v.level).toBe(0);
      const pf = computePiano(t, { sampler: silentSampler, piano, params: DEFAULT_PARAMS });
      expect(finite(pf)).toBe(true);
      expect(Math.max(...pf.act)).toBe(0);
      const r = recordFrame(beats.beatPos(t), GARDEN.record, barPos(silentEvents.beats.downbeats, t));
      expect(r.angle).toBe(0); // the record stands still
      expect(beamsAt(track, t).beams).toHaveLength(0);
      const m = mountainFrame(cols, new Float32Array(24), GARDEN.mountain);
      expect(Math.max(...m.glow)).toBe(0);
    }
    const ball = new SummitBall(() => 0.3, GARDEN.ball);
    ball.step(10);
    expect(ball.y).toBeCloseTo(0.3 + GARDEN.ball.radius, 6); // resting on the summit
  });
});
