import { DEFAULT_PARAMS } from '../sim/params.js';
import { GARDEN } from './gardenState.js';

export const gardenParams = { ...DEFAULT_PARAMS, ...GARDEN.piano };
