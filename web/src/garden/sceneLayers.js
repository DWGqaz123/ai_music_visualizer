import { hexToRgb } from '../colours.js';
import { EventTrack } from '../data/EventTrack.js';
import { bindSignals, EVENTS, readSignal, SIGNALS } from '../scene/signals.js';
import { AudioShape } from './AudioShape.js';
import { Beams } from './Beams.js';
import { VocalRing } from './GardenGPU.js';
import { GuitarRing } from './GuitarRing.js';
import { Ribbon } from './Ribbon.js';
import { BEAM_PIECES, GARDEN, barPos, vocal2Params } from './gardenState.js';
import { guitarFrame } from './guitarState.js';
import { beamConfig, bindSceneGuitar, elementGain, sceneBeamTrack, sceneVisibility, stringConfig } from './sceneConfig.js';
import { compileHarmonicRing } from './sceneVocal.js';
import { perceive } from './perceive.js';

const emptyOnsets = new EventTrack([]);
const silent = () => 0;
const zero = { sample: silent };

// Group instances by component type for the controls and camera.
export function createSceneLayers(definition, { heard, params, guitarRadii }) {
  const pieces = { vocals: [], vocals2: [], beams: [], guitar: [], reactive: [] };
  const parts = new Map();
  const colours = definition.stage?.background ? { background: hexToRgb(definition.stage.background) } : {};
  let song;
  let sampler;
  let cachedOnsets;
  const eventTracks = new Map(); // event signal -> EventTrack of this song (music connections, drive.js)
  const frame = {
    audible: heard, params,
    eventTrack: (name) => {
      if (!eventTracks.has(name)) {
        const list = song?.onsets?.[EVENTS[name]?.key];
        eventTracks.set(name, list ? new EventTrack(list) : null);
      }
      return eventTracks.get(name);
    },
    beatPosition: (time) => song.beats.beatPos(time),
    barPosition: (time) => barPos(song.downbeats, time),
  };
  for (const [index, item] of definition.elements.entries()) {
    if (item.layer?.hidden) continue;
    const color = item.color && hexToRgb(item.color);
    if (item.type === 'garden') {
      parts.set(item.part, { layout: item.layout, gain: item.gain === undefined ? null : elementGain(item, index) });
      if (color) colours[item.part] = color;
    } else if (item.type === 'harmonic-ring') {
      const key = SIGNALS[item.visibility?.while]?.stem === 'vocals2' ? 'vocals2' : 'vocals';
      const base = key === 'vocals2' ? vocal2Params() : GARDEN.vocal;
      const view = new VocalRing(base, item);
      const sample = compileHarmonicRing(item, `elements[${index}]`);
      const visible = sceneVisibility(item);
      if (color) {
        view.colour.value.fromArray(color);
        colours[key] ??= color;
      }
      pieces[key].push({ view, color, layout: item.layout, update(t, dt, on) {
        frame.onMute = item.visibility?.onMute;
        view.mesh.visible = on;
        view.updateScene(sample(frame, t));
        view.setShow(visible(frame, t, dt));
      } });
    } else if (item.type === 'ribbon' || item.type === 'audio-shape') {
      const view = item.type === 'ribbon' ? new Ribbon(item) : new AudioShape(item);
      const gain = elementGain(item, index);
      pieces.reactive.push({ view, layout: item.layout, update(t) {
        frame.onMute = 'zero';
        const level = perceive(readSignal(item.source, frame, t));
        const beat = song.beats.beats.length >= 2 ? frame.beatPosition(t) : t * 2;
        view.update(t, level, (0.42 + 1.1 * perceive(level, frame.curve)) * gain(frame, t), beat);
      } });
    } else if (item.type === 'event-beams') {
      const config = beamConfig(item);
      const view = new Beams(config);
      const visible = sceneVisibility(item);
      const strength = elementGain(item, index, config.gain);
      let track;
      for (const piece of BEAM_PIECES) if (config.colours[piece]) colours[piece] ??= config.colours[piece];
      pieces.beams.push({ view, layout: item.layout, get track() { return track; }, bind(onsets) { track = sceneBeamTrack(onsets, config); },
        update(t, dt, on, azimuth) {
          frame.onMute = item.visibility?.onMute;
          if (track && track.gamma !== frame.curve) track.setCurve(frame.curve);
          view.sceneGain.value = strength(frame, t) / config.gain;
          view.show.value = visible(frame, t, dt);
          view.update(track, t, on && view.show.value > 0, azimuth, frame.onMute === 'fade' ? null : heard);
        },
      });
    } else if (item.type === 'string-ring') {
      const config = stringConfig(item);
      const gain = elementGain(item, index);
      const radii = pieces.guitar.length === 0 && guitarRadii ? guitarRadii : item.radii;
      const view = new GuitarRing(config, radii);
      const visible = sceneVisibility(item, true);
      const input = { sampler: zero, onsets: emptyOnsets, lead: false, bounds: undefined };
      const out = guitarFrame(0, input, config);
      let available = false;
      if (color) colours.guitar ??= color;
      pieces.guitar.push({ view, color, layout: item.layout, bind(next) {
        const source = bindSceneGuitar(next, (stem) => item.visibility?.onMute === 'fade' || heard(stem));
        available = !!source;
        input.sampler = source ?? zero;
      }, update(t, dt, on, offset) {
        frame.onMute = item.visibility?.onMute;
        const guitar = song.guitar;
        let current = null;
        if (available) {
          input.onsets = frame.onMute === 'fade' || heard('guitar') ? guitar?.onsets ?? emptyOnsets : emptyOnsets;
          input.lead = item.lead !== 'off' && !!guitar?.lead;
          input.bounds = guitar?.bounds;
          current = guitarFrame(t, input, config, out, frame.curve);
        }
        view.sceneGain.value = gain(frame, t);
        view.update(current, offset, t, available && on && visible(frame, t, dt), dt, frame.curve);
      } });
    }
  }
  return {
    parts, pieces, colours, frame,
    sample(next, curve) {
      song = next;
      frame.curve = curve;
      frame.vocalPitchRef = song.vocalPitchMedian;
      if (sampler !== song.sampler) {
        sampler = song.sampler;
        frame.readers = bindSignals(sampler);
        for (const layer of pieces.guitar) layer.bind(sampler);
      }
      if (cachedOnsets !== song.onsets) {
        cachedOnsets = song.onsets;
        eventTracks.clear();
        for (const layer of pieces.beams) layer.bind(cachedOnsets ?? {});
      }
    },
  };
}
