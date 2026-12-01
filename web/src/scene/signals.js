import { BASS_SPECTRUM } from '../data/bassSpectrum.js';
import { bindChannel } from '../data/FeatureSampler.js';

const INSTANT_AND_DEEP = Object.freeze(['instant', 'deep']);
const DEEP = Object.freeze(['deep']);
const STEMS = ['bass', 'drums', 'piano', 'vocals', 'vocals2', 'guitar', 'saxophone', 'brass', 'strings', 'other'];
const strings = Array.from({ length: 6 }, (_, i) => `str_${i}`);
const signals = Object.create(null);
const events = Object.create(null);

function channel(name, stem, key, instant = false) {
  signals[`${stem}.${name}`] = { stem, channel: key, sources: instant ? INSTANT_AND_DEEP : DEEP };
}

for (const stem of STEMS) {
  const instant = stem === 'bass' || stem === 'drums' || stem === 'vocals';
  channel('level', stem, 'level', instant);
  channel('envFast', stem, 'env_fast', instant);
  channel('envSlow', stem, 'env_slow', stem === 'bass');
}
for (const stem of ['vocals', 'vocals2']) {
  channel('pitch', stem, 'pitch_midi', stem === 'vocals');
  channel('confidence', stem, 'pitch_conf', stem === 'vocals');
  for (let i = 1; i <= 6; i++) channel(`contour.b${i}`, stem, `as_a${i}`, stem === 'vocals');
}
for (let i = 0; i < BASS_SPECTRUM.bands; i++) channel(`spectrum.b${i}`, 'bass', `spec_${i}`, true);
strings.forEach((key, i) => channel(`string.s${i}`, 'guitar', key));
signals['guitar.stringMax'] = { stem: 'guitar', channels: strings, sources: DEEP };
channel('distortion', 'guitar', 'distortion');
channel('pitch', 'saxophone', 'wind_pitch');
channel('bright', 'saxophone', 'wind_bright');

const common = (name, read) => { signals[name] = { read, sources: INSTANT_AND_DEEP }; };
common('song.vocalPitchRef', (frame) => frame.vocalPitchRef);
common('time.seconds', (_, time) => time);
common('beat.position', (frame, time) => frame.beatPosition?.(time));
common('bar.position', (frame, time) => frame.barPosition?.(time));

events['drums.onsets'] = { stem: 'drums', key: 'drums', sources: DEEP };
events['guitar.onsets'] = { stem: 'guitar', key: 'guitar', sources: DEEP };
for (const piece of ['kick', 'snare', 'toms', 'hh', 'ride', 'crash']) {
  const instant = piece === 'kick' || piece === 'snare' || piece === 'hh';
  events[`drums.${piece}.onsets`] = { stem: 'drums', key: `drums/${piece}`, sources: instant ? INSTANT_AND_DEEP : DEEP };
}

export const SIGNALS = Object.freeze(signals);
export const EVENTS = Object.freeze(events);

// Bind against the sampler only when the song or analysis layer changes.
export function bindSignals(sampler) {
  const readers = Object.create(null);
  for (const [name, signal] of Object.entries(SIGNALS)) {
    if (signal.channel) readers[name] = bindChannel(sampler, signal.stem, signal.channel);
    else if (signal.channels) {
      const reads = signal.channels.map((key) => bindChannel(sampler, signal.stem, key));
      if (reads.every(Boolean)) readers[name] = (time) => {
        let max = -Infinity;
        for (let i = 0; i < reads.length; i++) max = Math.max(max, reads[i](time));
        return max;
      };
    }
  }
  return readers;
}

export function readSignal(name, frame, time, fallback = 0, onMute = frame.onMute) {
  const signal = SIGNALS[name];
  if (!signal) return fallback;
  if (signal.read) return signal.read(frame, time) ?? fallback;
  const read = frame.readers?.[name];
  if (!read) return fallback;
  return onMute !== 'fade' && frame.audible?.(signal.stem) === false ? 0 : read(time);
}
