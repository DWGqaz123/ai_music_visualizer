// WebGPURenderer, camera with orbit controls, and TSL post-processing (scene pass -> bloom, added
// back on top) with a master exposure.

import * as THREE from 'three/webgpu';
import { pass, uniform } from 'three/tsl';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

// the bloom's defaults (the garden's brightness panel tunes all three). 2026-11-13: radius 0.5 and threshold 0.05
// spread a haze over the whole background (its median luminance 21.6 vs 12.9 without bloom; now 17.8), the student
// chose these
export const BLOOM = { strength: 2.1, radius: 0.3, threshold: 0.15 };

export class SceneGPU {
  // view: { position, target, autoRotate? } of the camera
  constructor(container, view) {
    this.view = view;
    this.renderer = new THREE.WebGPURenderer({ antialias: false, powerPreference: 'high-performance', requiredLimits: { maxStorageBuffersInVertexStage: 2 } });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    // 0x020206 as *linear*, sRGB-encoded on output: the blue-grey (22, 22, 42) background the
    // student approved
    this.renderer.setClearColor(new THREE.Color().setRGB(2 / 255, 2 / 255, 6 / 255, THREE.LinearSRGBColorSpace), 1);
    container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(45, window.innerWidth / window.innerHeight, 0.05, 100);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.resetView();
    this.controls.enableDamping = true;
    this.controls.autoRotate = view.autoRotate ?? true;
    this.controls.autoRotateSpeed = 0.25;

    this.post = new THREE.RenderPipeline(this.renderer);
    const scenePass = pass(this.scene, this.camera);
    const color = scenePass.getTextureNode('output');
    this.bloom = bloom(color, BLOOM.strength, BLOOM.radius, BLOOM.threshold); // (all three live: tuning panel)
    this.exposure = uniform(0.5); // master brightness of the final image (garden tuning panel; its default)
    this.post.outputNode = color.add(this.bloom).mul(this.exposure);

    window.addEventListener('resize', () => this.resize());
  }

  async init() {
    await this.renderer.init();
  }

  // world sprite size per unit point size (a point of `pointSize` is pointSize * pixelRatio * 4 / depth
  // device px)
  pointSizeK(pointSize) {
    return (pointSize * 8 * Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2))) / window.innerHeight;
  }

  resize() {
    const w = window.innerWidth;
    const h = window.innerHeight;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
    this.onResize?.();
  }

  resetView() {
    this.camera.position.fromArray(this.view.position);
    this.controls.target.fromArray(this.view.target);
  }

  render() {
    this.controls.update();
    this.post.render();
  }
}
