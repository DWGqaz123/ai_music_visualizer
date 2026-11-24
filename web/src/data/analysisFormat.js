export const ANALYSIS_SCHEMA_VERSION = 1;

const record = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const positiveInt = (value) => Number.isSafeInteger(value) && value > 0;

function versionOf(value, kind) {
  if (!record(value)) throw new Error(`Invalid ${kind}`);
  if (!Object.hasOwn(value, 'schemaVersion')) return 0; // legacy, before the version field
  if (value.schemaVersion !== ANALYSIS_SCHEMA_VERSION) {
    throw new Error(`Unsupported ${kind} version: ${value.schemaVersion}`);
  }
  return value.schemaVersion;
}

export function validateFeatureManifest(manifest, byteLength) {
  const version = versionOf(manifest, 'feature manifest');
  const { frames, sampleRate, hop, channels, layout } = manifest;
  if (!positiveInt(frames) || !positiveInt(sampleRate) || !positiveInt(hop) ||
      !Array.isArray(channels) || !channels.length ||
      (layout !== undefined && layout !== 'channel-major float32 little-endian')) {
    throw new Error('Invalid feature manifest dimensions or layout');
  }
  const expected = frames * channels.length * Float32Array.BYTES_PER_ELEMENT;
  if (!Number.isSafeInteger(expected) || byteLength !== expected) {
    throw new Error(`features.f32 has ${byteLength} bytes, expected ${expected}`);
  }
  const keys = new Set();
  const indices = new Set();
  for (const channel of channels) {
    if (!record(channel)) throw new Error('Invalid feature channel');
    const { stem, name, index } = channel;
    if (typeof stem !== 'string' || !stem || typeof name !== 'string' || !name ||
        !Number.isInteger(index) || index < 0 || index >= channels.length) throw new Error('Invalid feature channel');
    const key = `${stem}/${name}`;
    if (indices.has(index) || keys.has(key)) throw new Error('Duplicate feature channel');
    indices.add(index);
    keys.add(key);
  }
  return version;
}

export function validateAnalysisSummary(summary) {
  const version = versionOf(summary, 'analysis summary');
  if (!record(summary.routing?.roles) || !Array.isArray(summary.missing) ||
      summary.missing.some((value) => typeof value !== 'string')) {
    throw new Error('Invalid analysis summary routing');
  }
  return version;
}

export function validateDeepAnalysis(summary, manifest, byteLength) {
  if (validateAnalysisSummary(summary) !== validateFeatureManifest(manifest, byteLength)) {
    throw new Error('Analysis summary and feature manifest use different versions');
  }
}
