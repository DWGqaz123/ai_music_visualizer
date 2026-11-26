import { GARDEN } from '../garden/gardenState.js';
import { layerLayout, setLayoutValue } from '../scene/layout.js';
import { RIBBON_SEGMENTS, ribbonVertices } from '../scene/ribbon.js';
import { canTransform, layerAnchor } from './workbenchGeometry.js';

const outline = (w, h, path) => ({ w, h, path: new Path2D(path) });
const shapes = {
  beams: outline(2, 1.6, 'M-1.8 0v-1.05 M-.7 0v-.6 M.55 0v-1.55 M1.7 0v-.9'),
  mountain: outline(0.85, 0.9, 'M-.79 0v-.28h.18V0Z M-.56 0v-.44h.18V0Z M-.33 0v-.62h.18V0Z M-.1 0v-.86h.18V0Z M.13 0v-.68h.18V0Z M.36 0v-.47h.18V0Z M.59 0v-.29h.18V0Z'),
  ball: outline(0.24, 0.24, 'M-.21 0a.21 .21 0 1 0 .42 0a.21 .21 0 1 0 -.42 0Z'),
  piano: outline(1.62, 0.5, 'M-1.58 0a1.58 .47 0 1 0 3.16 0a1.58 .47 0 1 0 -3.16 0Z M-1.15 0a1.15 .3 0 1 0 2.3 0a1.15 .3 0 1 0 -2.3 0Z'),
  saxophone: outline(1.5, 0.95, 'M-1.45 .22Q.1 .32 1.35 -.88 M-1.45 .02Q-.06 -.3 1.42 -.38 M1.35 -.88Q1.67 -.58 1.42 -.38'),
  lyrics: outline(1.43, 0.29, 'M-1.38 -.23h2.76 M-.98 0h1.96 M-.65 .23h1.3'),
  crystals: outline(1.65, 1.55, 'M0 -1.53l.23 .86 -.23 .49 -.24 -.49Z M-.75 -1.16l.24 .59 -.12 .37 -.31 -.42Z M.77 -1.09l.21 .52 -.26 .4 -.15 -.43Z M-1.42 -.77l.24 .41 -.1 .24 -.28 -.23Z M1.38 -.77l.16 .38 -.25 .27 -.12 -.27Z'),
  waves: outline(2.95, 0.43, 'M-2.9 -.23Q-1.55 -.7 -.35 -.31T2.9 -.27 M-2.65 .01Q-1.3 -.4 -.15 -.02T2.65 -.02 M-2.3 .23Q-1.15 -.15 .05 .21T2.3 .21'),
};
const sparks = new Path2D();
for (let i = 0; i < 24; i++) {
  const angle = i * 2.4;
  const x = (1.95 + (i % 5) * 0.08) * Math.cos(angle);
  const y = 0.58 * Math.sin(angle) + (i % 7 - 3) * 0.09;
  const radius = 0.029 + (i % 4) * 0.012;
  sparks.moveTo(x + radius, y);
  sparks.arc(x, y, radius, 0, Math.PI * 2);
}
shapes.sparks = { path: sparks, w: 2.34, h: 0.9 };

function ellipse(radius, aspect, tilt = 0) {
  const path = new Path2D();
  path.ellipse(0, 0, radius, radius * aspect, tilt, 0, Math.PI * 2);
  return { path, w: radius, h: radius * (aspect + Math.abs(tilt)) };
}

function geometry(element) {
  if (element.type === 'harmonic-ring') return ellipse(Math.max(0.02, Math.abs(element.radius)), 0.68, -0.18);
  if (element.type === 'audio-shape') return shapes[element.shape];
  if (element.type === 'ribbon') {
    const path = new Path2D();
    const positions = new Float32Array((RIBBON_SEGMENTS + 1) * 6);
    ribbonVertices(positions, element);
    path.moveTo(positions[0], -positions[1]);
    for (let i = 1; i <= RIBBON_SEGMENTS; i++) path.lineTo(positions[i * 6], -positions[i * 6 + 1]);
    for (let i = RIBBON_SEGMENTS; i >= 0; i--) path.lineTo(positions[i * 6 + 3], -positions[i * 6 + 4]);
    path.closePath();
    return { path, w: element.length / 2, h: 0.39 + element.width / 2 };
  }
  if (element.type === 'event-beams') return shapes.beams;
  if (element.type === 'string-ring') return ellipse(Math.max(0.02, ...element.radii), 0.24);
  if (element.part === 'record') return ellipse(GARDEN.record.radius, 0.24);
  return shapes[element.part];
}

const rotate = (x, y, angle) => ({
  x: x * Math.cos(angle) - y * Math.sin(angle),
  y: x * Math.sin(angle) + y * Math.cos(angle),
});
const near = (point, handle) => Math.hypot(point.x - handle.x, point.y - handle.y) <= 10;
const wrapDegrees = (radians) => ((radians * 180 / Math.PI + 540) % 360) - 180;

export function createWorkbenchCanvas(canvas, { scene, background, selected, evaluate, colorOf, select, commit, setTransforming }) {
  const ctx = canvas.getContext('2d');
  let drag;

  function viewport() {
    const { clientWidth: width, clientHeight: height } = canvas;
    return { width, height, unit: Math.min(width / 9, height / 6), cx: width / 2, cy: height * 0.65 };
  }

  function frame(element, { unit, cx, cy }) {
    const shape = geometry(element);
    const [baseX, baseY] = layerAnchor(element, evaluate);
    const { x, y, angle, scale, sx, sy } = layerLayout(element.layout);
    const w = Math.max(13, shape.w * scale * unit + 7);
    const h = Math.max(13, shape.h * scale * unit + 7);
    return { shape, x: cx + (baseX + x) * unit, y: cy - (baseY + y) * unit, angle, sx, sy, w, h };
  }

  function draw() {
    const view = viewport();
    const { width, height, unit, cx, cy } = view;
    if (!width || !height) return;
    const dpr = Math.min(devicePixelRatio, 2);
    const pixelWidth = Math.round(width * dpr);
    const pixelHeight = Math.round(height * dpr);
    if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
      canvas.width = pixelWidth;
      canvas.height = pixelHeight;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = scene.stage.background ?? background;
    ctx.fillRect(0, 0, width, height);
    ctx.fillStyle = '#ffffff22';
    for (let x = cx % 20; x < width; x += 20) for (let y = cy % 20; y < height; y += 20) ctx.fillRect(x, y, 1, 1);
    let outline;
    for (const element of scene.elements) {
      if (element.layer?.hidden) continue;
      const box = frame(element, view);
      const active = element === selected();
      if (active && canTransform(element)) outline = box;
      const color = colorOf(element);
      ctx.save();
      ctx.translate(box.x, box.y);
      ctx.rotate(box.angle);
      ctx.scale(unit * box.sx, unit * box.sy);
      ctx.strokeStyle = color;
      ctx.shadowColor = color;
      ctx.shadowBlur = active ? 19 : 10;
      ctx.lineWidth = (active ? 2.8 : 1.6) / (unit * Math.abs(box.sx));
      ctx.stroke(box.shape.path);
      ctx.restore();
    }
    if (outline) drawHandles(outline);
  }

  function drawHandles({ x, y, angle, w, h }) {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(angle);
    ctx.lineWidth = 1;
    ctx.strokeStyle = '#dbfa80ad';
    ctx.setLineDash([5, 4]);
    ctx.strokeRect(-w, -h, 2 * w, 2 * h);
    ctx.setLineDash([]);
    ctx.beginPath();
    ctx.moveTo(0, -h);
    ctx.lineTo(0, -h - 20);
    ctx.stroke();
    ctx.fillStyle = '#dafa7f';
    ctx.beginPath();
    ctx.arc(0, -h - 22, 4.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillRect(w - 4.5, h - 4.5, 9, 9);
    ctx.restore();
  }

  function handleAt(point, box, handles = true) {
    const local = rotate(point.x - box.x, point.y - box.y, -box.angle);
    if (handles && near(local, { x: 0, y: -box.h - 22 })) return 'rotate';
    if (handles && near(local, { x: box.w, y: box.h })) return 'scale';
    if (Math.abs(local.x) <= box.w && Math.abs(local.y) <= box.h) return 'move';
    return null;
  }

  function begin(event) {
    if (event.button !== 0 || drag) return;
    const point = { x: event.offsetX, y: event.offsetY };
    const view = viewport();
    const current = selected();
    const selectedBox = canTransform(current) && frame(current, view);
    const handle = selectedBox && handleAt(point, selectedBox);
    let element = current;
    let mode = handle;
    if (handle !== 'rotate' && handle !== 'scale') {
      element = scene.elements.findLast((candidate) => canTransform(candidate) && handleAt(point, frame(candidate, view), false) === 'move');
      mode = 'move';
    }
    if (!element) return;
    const box = frame(element, view);
    const { x, y, angle, scale } = layerLayout(element.layout);
    const dx = point.x - box.x;
    const dy = point.y - box.y;
    drag = { id: event.pointerId, mode, element, point, box, x, y, angle, scale,
      bearing: Math.atan2(dy, dx), distance: Math.hypot(dx, dy), modified: false };
    canvas.setPointerCapture(event.pointerId);
    setTransforming(true);
    select(element);
  }

  function move(event) {
    if (!drag) {
      const active = selected();
      const mode = canTransform(active) && handleAt({ x: event.offsetX, y: event.offsetY }, frame(active, viewport()));
      canvas.style.cursor = { rotate: 'crosshair', scale: 'nwse-resize', move: 'grab' }[mode] ?? '';
      return;
    }
    if (drag.id !== event.pointerId) return;
    const { unit } = viewport();
    const { mode, element, box } = drag;
    const dx = event.offsetX - box.x;
    const dy = event.offsetY - box.y;
    if (mode === 'rotate') setLayoutValue(element, 'rotation', wrapDegrees(drag.angle + Math.atan2(dy, dx) - drag.bearing));
    else if (mode === 'scale') setLayoutValue(element, 'scale', drag.scale * Math.hypot(dx, dy) / drag.distance);
    else {
      setLayoutValue(element, 'x', drag.x + (event.offsetX - drag.point.x) / unit);
      setLayoutValue(element, 'y', drag.y - (event.offsetY - drag.point.y) / unit);
    }
    drag.modified = true;
    draw();
  }

  canvas.addEventListener('pointerdown', begin);
  canvas.addEventListener('pointermove', move);
  canvas.addEventListener('lostpointercapture', (event) => {
    if (event.pointerId !== drag?.id) return;
    const changed = drag.modified;
    drag = null;
    setTransforming(false);
    if (changed) commit();
  });
  new ResizeObserver(draw).observe(canvas);
  return draw;
}
