import {
  AmbientLight, BoxGeometry, BufferAttribute, BufferGeometry, Color, CylinderGeometry, DirectionalLight, DoubleSide,
  GridHelper, Group, InstancedMesh, Matrix4, Mesh, MeshBasicMaterial, MeshLambertMaterial,
  PerspectiveCamera, Raycaster, Scene, SphereGeometry, TorusGeometry, Vector2, Vector3, WebGLRenderer,
} from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import { GARDEN, columnHeight, mountainColumns } from '../garden/gardenState.js';
import { createAudioShapeModel } from '../scene/audioShapeModel.js';
import { layerLayout, setLayoutValue } from '../scene/layout.js';
import { ribbonSurface, ribbonVertices } from '../scene/ribbon.js';
import { canTransform, layerAnchor } from './workbenchGeometry.js';

const axes = { x: new Vector3(1, 0, 0), y: new Vector3(0, 1, 0), z: new Vector3(0, 0, 1) };
const degrees = (angle) => angle * 180 / Math.PI;

function createModel(element, material, evaluate) {
  const model = new Group();
  const mesh = (geometry, x = 0, y = 0, z = 0) => {
    const node = new Mesh(geometry, material);
    node.position.set(x, y, z);
    model.add(node);
    return node;
  };
  const torus = (radius, tube, arc = Math.PI * 2) =>
    mesh(new TorusGeometry(Math.max(0.02, Math.abs(radius)), tube, 8, 72, arc));

  if (element.type === 'harmonic-ring') {
    const ring = torus(element.radius, Math.max(0.02, Math.min(0.16, evaluate(element.tube))));
    ring.rotation.set(...(element.transform?.tilt ?? [0, 0, 0]));
    for (const { axis, angle } of element.transform?.rotate ?? []) model.rotateOnAxis(axes[axis], evaluate(angle));
  } else if (element.type === 'audio-shape') {
    const shape = createAudioShapeModel(element.shape, material);
    shape.update(0.6, 1.6, 0.35);
    model.add(shape.mesh);
  } else if (element.type === 'ribbon') {
    const { positions, faces } = ribbonSurface();
    ribbonVertices(positions, element);
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new BufferAttribute(positions, 3));
    geometry.setIndex(new BufferAttribute(faces, 1));
    mesh(geometry);
  } else if (element.type === 'event-beams') {
    for (const [x, z, height] of [[-1.8, -0.7, 1.05], [-0.7, 1.5, 0.6], [0.55, -1.5, 1.55], [1.7, 0.5, 0.9]]) {
      mesh(new CylinderGeometry(0.035, 0.07, height, 9), x, height / 2, z);
    }
  } else if (element.type === 'string-ring') {
    for (const radius of element.radii) torus(radius, 0.018).rotation.x = -Math.PI / 2;
  } else {
    switch (element.part) {
      case 'mountain': {
        const columns = mountainColumns();
        const width = GARDEN.mountain.width;
        const blocks = new InstancedMesh(new BoxGeometry(1, 1, 1).translate(0, 0.5, 0), material, columns.length);
        const matrix = new Matrix4();
        columns.forEach((column, index) => {
          const height = columnHeight(column, 0.34 * (1 - column.r));
          blocks.setMatrixAt(index, matrix.makeScale(width, height, width).setPosition(column.x, 0, column.z));
        });
        model.add(blocks);
        break;
      }
      case 'ball':
        mesh(new SphereGeometry(GARDEN.ball.radius, 18, 12));
        break;
      case 'record':
        mesh(new CylinderGeometry(GARDEN.record.radius, GARDEN.record.radius, GARDEN.record.thickness, 56));
        break;
      case 'piano':
        for (const radius of [1.25, 1.5, 1.7]) torus(radius, 0.02).rotation.x = -Math.PI / 2;
        break;
      case 'saxophone':
        torus(0.64, 0.065, Math.PI * 1.55).rotation.z = -1.2;
        break;
      case 'lyrics':
        for (const [width, y] of [[2.7, 0.2], [2, 0], [1.28, -0.2]]) mesh(new BoxGeometry(width, 0.048, 0.025), 0, y);
        break;
    }
  }
  return model;
}

export function createWorkbench3D(host, { scene, background, selected, evaluate, colorOf, select, commit, setTransforming }) {
  const stage = new Scene();
  const camera = new PerspectiveCamera(40, 1, 0.1, 80);
  const renderer = new WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  const canvas = renderer.domElement;
  canvas.setAttribute('aria-label', '3D scene editor');
  host.prepend(canvas);

  const control = new TransformControls(camera, canvas);
  const orbit = new OrbitControls(camera, canvas);
  orbit.minDistance = 1;
  orbit.maxDistance = 38;
  control.setSize(0.76);
  const helper = control.getHelper();
  const keyLight = new DirectionalLight(0xfff3e0, 2);
  keyLight.position.set(3, 6, 5);
  stage.add(helper, new GridHelper(18, 18, '#57556a', '#292938'), new AmbientLight(0xf3edff, 1.25), keyLight);
  const layerViews = new Map();
  const owners = new WeakMap();
  const ray = new Raycaster();
  const mouse = new Vector2();
  let pointerStart;
  let moved = false;
  let width;
  let height;

  function render() {
    if (host.hidden || !host.clientWidth || !host.clientHeight) return;
    if (width !== host.clientWidth || height !== host.clientHeight) {
      width = host.clientWidth;
      height = host.clientHeight;
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
      renderer.setSize(width, height, false);
    }
    renderer.render(stage, camera);
  }

  function reset() {
    orbit.target.set(0, 0.9, 0);
    camera.position.set(5.5, 4, 8);
    orbit.update();
    render();
  }

  function removeModel(view) {
    view.model.traverse((node) => {
      node.geometry?.dispose();
      if (node.isInstancedMesh) node.dispose();
    });
    view.group.remove(view.model);
  }

  function draw() {
    if (host.hidden) return;
    const active = selected();
    const next = new Set(scene.elements);
    if (control.object && !next.has(owners.get(control.object))) control.detach();
    for (const [element, view] of layerViews) {
      if (next.has(element)) continue;
      removeModel(view);
      view.material.dispose();
      stage.remove(view.group);
      layerViews.delete(element);
    }
    for (const element of scene.elements) {
      let view = layerViews.get(element);
      if (!view) {
        const group = new Group();
        const material = element.part === 'mountain' ? new MeshLambertMaterial() : new MeshBasicMaterial();
        if (element.type === 'ribbon') material.side = DoubleSide;
        view = { group, material };
        layerViews.set(element, view);
        owners.set(group, element);
        stage.add(group);
      }
      const dimensions = element.type === 'ribbon' ? `${element.length}/${element.width}` : element.radius;
      if (!view.model || view.dimensions !== dimensions) {
        if (view.model) removeModel(view);
        view.model = new Group();
        view.model.add(createModel(element, view.material, evaluate));
        view.group.add(view.model);
        view.dimensions = dimensions;
      }
      view.material.color.set(colorOf(element));
      view.group.visible = !element.layer?.hidden;
      const [ax, ay, az] = layerAnchor(element, evaluate);
      const { x, y, z, angle, rx, ry, sx, sy, scale } = layerLayout(element.layout);
      view.group.position.set(ax + x, ay + y, az + z);
      view.group.rotation.set(rx, ry, -angle);
      // Keep reflection on the model so the controls stay in a right-handed coordinate system.
      view.model.scale.set(sx, sy, scale);
    }
    const target = canTransform(active) ? layerViews.get(active)?.group : null;
    if (target && control.object !== target) control.attach(target);
    else if (!target && control.object) control.detach();
    stage.background ??= new Color();
    stage.background.set(scene.stage.background ?? background);
    render();
  }

  control.addEventListener('dragging-changed', ({ value }) => {
    if (value) moved = false;
    orbit.enabled = !value;
    setTransforming(value);
  });
  control.addEventListener('change', render);
  control.addEventListener('objectChange', () => { moved = true; });
  control.addEventListener('mouseUp', ({ mode }) => {
    const group = control.object;
    const element = owners.get(group);
    if (!moved || !canTransform(element)) return;
    if (mode === 'translate') {
      const anchor = layerAnchor(element, evaluate);
      for (const [i, axis] of ['x', 'y', 'z'].entries()) setLayoutValue(element, axis, group.position[axis] - anchor[i]);
    } else {
      setLayoutValue(element, 'rotationX', degrees(group.rotation.x));
      setLayoutValue(element, 'rotationY', degrees(group.rotation.y));
      setLayoutValue(element, 'rotation', -degrees(group.rotation.z));
    }
    queueMicrotask(commit);
  });
  orbit.addEventListener('change', render);
  new ResizeObserver(render).observe(host);

  canvas.addEventListener('pointerdown', (event) => {
    pointerStart = control.dragging || event.button !== 0 ? null : [event.offsetX, event.offsetY];
  });
  canvas.addEventListener('lostpointercapture', () => {
    if (control.dragging) control.pointerUp(null);
  });
  canvas.addEventListener('pointerup', (event) => {
    if (!pointerStart || Math.hypot(event.offsetX - pointerStart[0], event.offsetY - pointerStart[1]) > 4) return;
    pointerStart = null;
    mouse.set(event.offsetX / width * 2 - 1, 1 - event.offsetY / height * 2);
    ray.setFromCamera(mouse, camera);
    const targets = scene.elements.filter(canTransform).map((element) => layerViews.get(element).group);
    const hit = ray.intersectObjects(targets, true)[0];
    for (let node = hit?.object; node; node = node.parent) {
      if (owners.has(node)) {
        select(owners.get(node));
        break;
      }
    }
  });

  reset();
  return { draw, reset, mode: (mode) => control.setMode(mode) };
}
