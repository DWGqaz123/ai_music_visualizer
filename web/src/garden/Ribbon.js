import {
  AdditiveBlending, BufferAttribute, BufferGeometry, Color, DoubleSide, DynamicDrawUsage, Mesh, MeshBasicNodeMaterial,
} from 'three/webgpu';
import { abs, float, smoothstep, uniform, uv, vec4 } from 'three/tsl';
import { RIBBON_COLOR, RIBBON_HEIGHT, ribbonSurface, ribbonVertices } from '../scene/ribbon.js';

export class Ribbon {
  constructor(element) {
    this.element = element;
    const { positions, uvs, faces } = ribbonSurface();
    this.vertices = new BufferAttribute(positions, 3).setUsage(DynamicDrawUsage);
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', this.vertices);
    geometry.setAttribute('uv', new BufferAttribute(uvs, 2));
    geometry.setIndex(new BufferAttribute(faces, 1));
    const gain = this.gain = uniform(0);
    const color = new Color(element.color ?? RIBBON_COLOR);
    const material = new MeshBasicNodeMaterial({ side: DoubleSide, transparent: true, depthWrite: false, blending: AdditiveBlending });
    const edge = smoothstep(0.30, 0.50, abs(uv().y.sub(0.5)));
    material.colorNode = vec4(float(0.32).add(edge.mul(0.90)).mul(gain).mul(uniform(color)), 1);
    this.mesh = new Mesh(geometry, material);
    this.mesh.name = element.id;
    this.mesh.position.y = RIBBON_HEIGHT;
    this.mesh.frustumCulled = false;
  }

  update(time, level, gain) {
    ribbonVertices(this.vertices.array, this.element, time, level);
    this.vertices.needsUpdate = true;
    this.gain.value = gain;
  }
}
