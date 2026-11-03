// WebGPU version of src/render/Scene.js: WebGPURenderer + TSL post-processing
// (scene pass -> bloom, added back on top like UnrealBloomPass).

import * as THREE from 'three/webgpu';
import { pass } from 'three/tsl';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import { uniform } from 'three/tsl';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

export class SceneGPU {
  // view: { position, target } of the camera (default: the WebGL2 baseline view)
  constructor(container, view = { position: [0, 1.5, 5.0], target: [0, 0, 0] }) {
    this.view = view;
    this.renderer = new THREE.WebGPURenderer({ antialias: false, powerPreference: 'high-performance', requiredLimits: { maxStorageBuffersInVertexStage: 2 } });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    // The WebGL2 version clears with 0x020206 interpreted as *linear* and then sRGB-encodes the
    // output, which gives the blue-grey (22, 22, 42) background the student approved; match it.
    this.renderer.setClearColor(new THREE.Color().setRGB(2 / 255, 2 / 255, 6 / 255, THREE.LinearSRGBColorSpace), 1);
    container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(45, window.innerWidth / window.innerHeight, 0.05, 100);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.resetView();
    this.controls.enableDamping = true;
    this.controls.autoRotate = view.autoRotate ?? true; // the garden keeps a fixed view (its drum disc faces the camera)
    this.controls.autoRotateSpeed = 0.25;

    // Visually equivalent to the WebGL2 UnrealBloomPass(strength 0.7, radius 0.5, threshold 0.05):
    // the TSL bloom node needs 3x the strength (measured: screenshots then match to ~0.01/255).
    this.post = new THREE.RenderPipeline(this.renderer);
    const scenePass = pass(this.scene, this.camera);
    const color = scenePass.getTextureNode('output');
    this.bloom = bloom(color, 2.1, 0.5, 0.05);
    this.exposure = uniform(1); // master brightness of the final image (garden tuning panel)
    this.post.outputNode = color.add(this.bloom).mul(this.exposure);

    window.addEventListener('resize', () => this.resize());
  }

  async init() {
    await this.renderer.init();
  }

  // world size of a point that the WebGL2 version drew as `pointSize * pixelRatio * 4 / depth` device px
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
