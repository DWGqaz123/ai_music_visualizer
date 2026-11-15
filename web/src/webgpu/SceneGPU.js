// WebGPURenderer, camera with orbit controls, and TSL post-processing (scene pass -> bloom, added
// back on top) with a master exposure.

import * as THREE from 'three/webgpu';
import { float, mrt, output, pass, uniform } from 'three/tsl';
import { LYRIC_WALL } from '../lyrics/wall.js';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

// the bloom's defaults (the garden's brightness panel tunes them). 2026-11-13: radius 0.5 and threshold 0.05 spread a
// haze over the whole background (its median luminance 21.6 vs 12.9 without bloom); the student then set these in
// the panel (strength 2.1 -> 1.3, radius 0.3 -> 0.03, threshold 0.15 -> 0.25)
export const BLOOM = { strength: 1.3, radius: 0.03, threshold: 0.25 };
// a second bloom on the vocal rings only (their material marks them in the pass's `vocalGlow` channel:
// garden/GardenGPU.js VocalRing), so they glow more without the haze coming back (the student, 2026-11-13)
export const VOCAL_GLOW = { strength: 1.5, radius: 0.4, threshold: 0 };

export class SceneGPU {
  // view: { position, target, autoRotate? } of the camera
  constructor(container, view) {
    this.view = view;
    this.renderer = new THREE.WebGPURenderer({ antialias: false, powerPreference: 'high-performance', requiredLimits: { maxStorageBuffersInVertexStage: 2 } });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    // 0x020206 as *linear*, sRGB-encoded on output: the blue-grey (22, 22, 42) background the
    // student approved
    this.setBackground([2 / 255, 2 / 255, 6 / 255]); // (colours.js BACKGROUND; the Colours panel changes it)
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
    scenePass.setMRT(mrt({ output, vocalGlow: float(0), lyricMask: float(0) })); // (1 where a vocal ring / lyric letters are drawn)
    const color = scenePass.getTextureNode('output');
    // the lyrics keep LYRIC_WALL.glow of the bloom (their material marks them in `lyricMask`: garden/LyricWall.js)
    const lyric = scenePass.getTextureNode('lyricMask').r.clamp(0, 1);
    this.bloom = bloom(color.mul(float(1).sub(lyric.mul(1 - LYRIC_WALL.glow))), BLOOM.strength, BLOOM.radius, BLOOM.threshold); // (live: tuning panel)
    this.vocalBloom = bloom(color.mul(scenePass.getTextureNode('vocalGlow').r), VOCAL_GLOW.strength, VOCAL_GLOW.radius, VOCAL_GLOW.threshold);
    this.exposure = uniform(0.5); // master brightness of the final image (garden tuning panel; its default)
    this.post.outputNode = color.add(this.bloom).add(this.vocalBloom).mul(this.exposure);

    window.addEventListener('resize', () => this.resize());
  }

  // the background, linear RGB
  setBackground(rgb) {
    this.renderer.setClearColor(new THREE.Color().setRGB(rgb[0], rgb[1], rgb[2], THREE.LinearSRGBColorSpace), 1);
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
