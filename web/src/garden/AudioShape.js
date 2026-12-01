import { Color, MeshBasicNodeMaterial } from 'three/webgpu';
import { abs, normalLocal, uniform, vec4 } from 'three/tsl';
import { createAudioShapeModel } from '../scene/audioShapeModel.js';
import { AUDIO_SHAPES } from '../scene/audioShapes.js';

export class AudioShape {
  constructor(element) {
    const preset = AUDIO_SHAPES[element.shape];
    this.gain = uniform(0);
    const color = uniform(new Color(element.color ?? preset.color));
    const material = new MeshBasicNodeMaterial();
    const shade = abs(normalLocal.x).mul(0.40).add(abs(normalLocal.y).mul(0.27)).add(0.47);
    material.colorNode = vec4(color.mul(this.gain).mul(shade), 1);
    const { mesh, update } = createAudioShapeModel(element.shape, material);
    this.mesh = mesh;
    this.sample = update;
    mesh.name = element.id;
    mesh.position.y = preset.y;
  }

  update(time, level, gain, beat) {
    this.sample(time, beat, level);
    this.gain.value = gain;
  }
}
