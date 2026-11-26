// Reads features.f32 (channel-major Float32) described by manifest.json and
// samples any channel at song time t with linear interpolation between frames.
// Frame m is centred at t = m * hop / sampleRate.

import { validateFeatureManifest } from './analysisFormat.js';

export class FeatureSampler {
  constructor(manifest, data) {
    validateFeatureManifest(manifest, data.byteLength);
    this.manifest = manifest;
    this.data = data;
    this.frames = manifest.frames;
    this.frameRate = manifest.sampleRate / manifest.hop;
    this.index = new Map(manifest.channels.map((c) => [`${c.stem}/${c.name}`, c.index]));
  }

  static async load(baseUrl) {
    const [manifest, buf] = await Promise.all([
      fetch(`${baseUrl}/manifest.json`).then((r) => r.json()),
      fetch(`${baseUrl}/features.f32`).then((r) => r.arrayBuffer()),
    ]);
    return new FeatureSampler(manifest, new Float32Array(buf));
  }

  has(stem, name) {
    return this.index.has(`${stem}/${name}`);
  }

  channel(stem, name) {
    const c = this.index.get(`${stem}/${name}`);
    if (c === undefined) throw new Error(`no feature channel ${stem}/${name}`);
    return this.data.subarray(c * this.frames, (c + 1) * this.frames);
  }

  sample(stem, name, t) {
    return FeatureSampler.interp(this.channel(stem, name), t * this.frameRate);
  }

  bindChannel(stem, name) {
    if (!this.has(stem, name)) return null;
    const data = this.channel(stem, name);
    const rate = this.frameRate;
    return (t) => FeatureSampler.interp(data, t * rate);
  }

  static interp(ch, x) {
    const last = ch.length - 1;
    if (!(x > 0)) return ch[0];
    if (x >= last) return ch[last];
    const i = Math.floor(x);
    const f = x - i;
    return ch[i] + (ch[i + 1] - ch[i]) * f;
  }
}

export function bindChannel(sampler, stem, name) {
  if (!sampler.has(stem, name)) return null;
  return sampler.bindChannel ? sampler.bindChannel(stem, name) : sampler.sample.bind(sampler, stem, name);
}
