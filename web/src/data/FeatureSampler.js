// Reads features.f32 (channel-major Float32) described by manifest.json and
// samples any channel at song time t with linear interpolation between frames.
// Frame m is centred at t = m * hop / sampleRate.

export class FeatureSampler {
  constructor(manifest, data) {
    this.manifest = manifest;
    this.data = data;
    this.frames = manifest.frames;
    this.frameRate = manifest.sampleRate / manifest.hop;
    this.index = new Map(manifest.channels.map((c) => [`${c.stem}/${c.name}`, c.index]));
    if (data.length !== this.frames * manifest.channels.length) {
      throw new Error(`features.f32 has ${data.length} floats, expected ${this.frames * manifest.channels.length}`);
    }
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

  static interp(ch, x) {
    const last = ch.length - 1;
    if (!(x > 0)) return ch[0];
    if (x >= last) return ch[last];
    const i = Math.floor(x);
    const f = x - i;
    return ch[i] + (ch[i + 1] - ch[i]) * f;
  }
}
