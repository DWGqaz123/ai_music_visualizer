import gardenTrio from '../../../docs/scene-format/examples/garden-trio.soundscape.json' with { type: 'json' };
import pulseHalo from '../../../docs/scene-format/examples/pulse-halo.soundscape.json' with { type: 'json' };
import { validateScene } from './validate.js';

const builtIn = new Map([
  ['garden-trio', gardenTrio],
  ['pulse-halo', pulseHalo],
]);

export function templateScene(id) {
  const definition = builtIn.get(id);
  return definition ? validateScene(definition) : null;
}
