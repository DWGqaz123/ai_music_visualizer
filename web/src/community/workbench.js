import './site.css';
import './workbench.css';
import { COLOURS, rgbToHex } from '../colours.js';
import { AUDIO_SHAPES } from '../scene/audioShapes.js';
import { compileValue } from '../scene/evaluate.js';
import { layoutLimits, setLayoutValue } from '../scene/layout.js';
import { templateScene } from '../scene/templates.js';
import { validateScene } from '../scene/validate.js';
import { draftId, downloadScene, loadDraft, saveDraft } from './files.js';
import { createWorkbenchCanvas } from './workbenchCanvas.js';
import { createWorkbenchHistory } from './workbenchHistory.js';
import { addElement, canAddElement, duplicateElement, elementPalette, gardenLabels, lightFor, MAX_LAYERS } from './workbenchPalette.js';

const params = new URLSearchParams(location.search);
const id = draftId(params.get('scene'));
const background = '#12131c';
const blank = {
  format: 'soundscape-scene', version: 0, meta: { name: 'Untitled scene' },
  stage: { background, camera: { position: [0, 2.45, 7.1], target: [0, 1.15, 0] } }, elements: [],
};
const scene = loadDraft(id) ?? structuredClone(templateScene(id) ?? blank);
scene.stage ??= {};
let selected = scene.elements[0];
const editHistory = createWorkbenchHistory(scene, selected?.id);
let perspective = false;
let editor3D;
let transforming = false;

const get = (id) => document.getElementById(id);
const names = new Map([['bass.envFast', 'Bass'], ['vocals.envFast', 'Vocals'], ['drums.envFast', 'Drums']]);
const list = get('layer-list');
const canvas = get('stage');
const space = get('stage-3d');
const empty = get('empty-stage');
const inspector = get('layer-inspector');
const status = get('studio-status');
const preview = get('preview-draft');
const title = get('scene-name');
const stageColor = get('scene-background');
const undo = get('undo-edit');
const redo = get('redo-edit');
title.value = scene.meta.name;
stageColor.value = scene.stage.background ?? background;
preview.href = `./preview.html?draft=${id}`;

const baseName = (element) => gardenLabels.get(element.part) ?? element.id.replaceAll('-', ' ').replace(/^./, (c) => c.toUpperCase());
const displayName = (element) => element.layer?.name ?? baseName(element);
const kickPiece = (element) => Object.values(element.pieces)[0];
const defaultColors = new Map(COLOURS.map(({ id, value }) => [id, rgbToHex(value)]));
const evaluate = (value) => typeof value === 'number' ? value : compileValue(value)({
  params: Object.fromEntries((scene.params ?? []).map((p) => [p.id, p.value])), curve: scene.stage.curve ?? 1,
}, 0);
const colorOf = (element) => (element.type === 'event-beams' ? kickPiece(element)?.color : element.color)
  ?? AUDIO_SHAPES[element.shape]?.color ?? defaultColors.get(element.part) ?? '#d5c2ff';
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const editorOptions = {
  scene, background, selected: () => selected, evaluate, colorOf,
  select: selectLayer,
  commit: commitEdit,
  setTransforming: (active) => {
    transforming = active;
    updateHistoryButtons();
  },
};
const drawCanvas = createWorkbenchCanvas(canvas, editorOptions);
const viewButtons = [...document.querySelectorAll('[data-view]')];
const toolButtons = [...document.querySelectorAll('[data-tool]')];

function draw() {
  empty.hidden = scene.elements.some((element) => !element.layer?.hidden);
  empty.textContent = scene.elements.length ? 'All layers are hidden.' : 'Add a layer to start your scene.';
  if (perspective) editor3D?.draw();
  else drawCanvas();
}

async function setView(use3D) {
  perspective = use3D;
  canvas.hidden = use3D;
  space.hidden = !use3D;
  for (const button of viewButtons) button.setAttribute('aria-pressed', String((button.dataset.view === '3d') === use3D));
  get('canvas-hint').textContent = use3D
    ? 'Drag the background to orbit. Scroll to zoom.'
    : 'Drag to move. Use the handles to turn or resize.';
  const url = new URL(location.href);
  if (use3D) url.searchParams.set('view', '3d');
  else url.searchParams.delete('view');
  history.replaceState(null, '', url);
  renderInspector();
  if (use3D && !editor3D) {
    try {
      const { createWorkbench3D } = await import('./workbench3D.js');
      if (perspective) editor3D ??= createWorkbench3D(space, editorOptions);
    } catch {
      await setView(false);
      status.textContent = 'This browser could not start the 3D editor.';
      return;
    }
  }
  draw();
}

for (const button of viewButtons) button.addEventListener('click', () => setView(button.dataset.view === '3d'));
for (const button of toolButtons) {
  button.addEventListener('click', () => {
    if (!editor3D) return;
    editor3D.mode(button.dataset.tool);
    for (const tool of toolButtons) tool.setAttribute('aria-pressed', String(tool === button));
  });
}
get('reset-camera').addEventListener('click', () => editor3D?.reset());

function save() {
  try {
    saveDraft(id, validateScene(scene));
    status.textContent = 'Draft saved in this browser.';
  } catch {
    status.textContent = 'Draft could not be saved here. You can still export the file.';
  }
}

function updateHistoryButtons() {
  undo.disabled = transforming || !editHistory.canUndo;
  redo.disabled = transforming || !editHistory.canRedo;
}

function selectLayer(element) {
  selected = element;
  editHistory.select(element.id);
  refresh();
}

function commitEdit(rebuild = true) {
  editHistory.record(scene, selected?.id);
  save();
  if (rebuild) refresh();
  else {
    updateHistoryButtons();
    draw();
  }
}

function restoreHistory(direction) {
  if (transforming) return;
  const snapshot = editHistory[direction]();
  if (!snapshot) return;
  Object.assign(scene, snapshot.scene);
  selected = scene.elements.find((element) => element.id === snapshot.selectedId) ?? scene.elements[0];
  title.value = scene.meta.name;
  stageColor.value = scene.stage.background ?? background;
  save();
  refresh();
}

undo.addEventListener('click', () => restoreHistory('undo'));
redo.addEventListener('click', () => restoreHistory('redo'));
document.addEventListener('keydown', (event) => {
  if (!(event.metaKey || event.ctrlKey) || event.altKey || event.defaultPrevented || get('element-palette').open) return;
  if (event.target.closest?.('input, textarea, select, [contenteditable]')) return;
  const key = event.key.toLowerCase();
  if (key !== 'z' && (key !== 'y' || !event.ctrlKey)) return;
  event.preventDefault();
  restoreHistory(key === 'y' || event.shiftKey ? 'redo' : 'undo');
});

function field(label, type, value, update, bounds = {}) {
  const wrap = document.createElement('label');
  wrap.className = `field ${type === 'color' ? 'color-field' : ''}`;
  wrap.textContent = label;
  const input = document.createElement('input');
  Object.assign(input, { type, value, ...bounds });
  input.addEventListener('change', () => {
    const numeric = type === 'number';
    if (numeric && !Number.isFinite(input.valueAsNumber)) {
      input.value = input.defaultValue;
      return;
    }
    const next = numeric ? clamp(input.valueAsNumber, +input.min, +input.max) : input.value;
    input.value = update(next) ?? next;
    input.defaultValue = input.value;
    commitEdit(false);
  });
  input.defaultValue = input.value;
  wrap.append(input);
  return wrap;
}

function layoutFields(element, parent) {
  const fields = document.createElement('div');
  fields.className = 'coordinates';
  const offsets = [['x', 'X offset', 0], ['y', 'Y offset', 0]];
  const transforms = perspective
    ? [['z', 'Z offset', 0], ['scale', 'Scale', 1],
      ['rotationX', 'X rotation (°)', 0], ['rotationY', 'Y rotation (°)', 0], ['rotation', 'Z rotation (°)', 0]]
    : [['rotation', 'Rotation (°)', 0], ['scale', 'Scale', 1]];
  for (const [key, label, fallback] of [...offsets, ...transforms]) {
    const { minimum: min, maximum: max } = layoutLimits[key];
    fields.append(field(label, 'number', element.layout?.[key] ?? fallback, (value) => {
      setLayoutValue(element, key, value);
      return element.layout?.[key] ?? fallback;
    }, { min, max, step: 0.01 }));
  }
  const flips = document.createElement('div');
  flips.className = 'flip-actions';
  for (const [key, label, text] of [['flipX', 'Flip horizontally', 'Flip H'], ['flipY', 'Flip vertically', 'Flip V']]) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'button';
    button.textContent = text;
    button.title = label;
    button.setAttribute('aria-label', label);
    button.setAttribute('aria-pressed', String(!!element.layout?.[key]));
    button.addEventListener('click', () => {
      const flipped = !element.layout?.[key];
      element.layout = { ...element.layout, [key]: flipped };
      button.setAttribute('aria-pressed', String(flipped));
      commitEdit(false);
    });
    flips.append(button);
  }
  parent.append(fields, flips);
}

function inputPicker(value, update) {
  const source = document.createElement('label');
  source.className = 'field';
  source.textContent = 'Audio input';
  const picker = document.createElement('select');
  if (!names.has(value)) picker.add(new Option('Template mapping', '', true, true));
  for (const [key, label] of names) picker.add(new Option(label, key, false, key === value));
  picker.addEventListener('change', () => {
    if (!picker.value) return;
    update(picker.value);
    picker.querySelector('option[value=""]')?.remove();
    commitEdit(false);
  });
  source.append(picker);
  return source;
}

function setLayerProperty(element, key, value) {
  const metadata = { ...element.layer };
  if (value) metadata[key] = value;
  else delete metadata[key];
  if (Object.keys(metadata).length) element.layer = metadata;
  else delete element.layer;
}

function renderInspector() {
  inspector.replaceChildren();
  const element = selected;
  if (!element) return;
  const heading = document.createElement('h3');
  heading.textContent = displayName(element);
  const colorTarget = element.type === 'event-beams' ? kickPiece(element) : element;
  inspector.append(heading);
  const properties = document.createElement('fieldset');
  properties.className = 'layer-properties';
  properties.disabled = !!element.layer?.locked;
  properties.append(field('Layer name', 'text', displayName(element), (value) => {
    const name = value.trim();
    setLayerProperty(element, 'name', name === baseName(element) ? '' : name);
    heading.textContent = displayName(element);
    updateLayerRow(list.children[scene.elements.indexOf(element)], element);
    return displayName(element);
  }, { maxLength: 80 }));
  layoutFields(element, properties);
  if (colorTarget) properties.append(field('Color', 'color', colorOf(element), (value) => {
    colorTarget.color = value;
    updateLayerRow(list.children[scene.elements.indexOf(element)], element);
  }));
  if (element.type === 'harmonic-ring') {
    const mapping = element.light?.args?.[1]?.args?.[0]?.signal;
    properties.append(field('Radius', 'number', element.radius, (v) => { element.radius = v; },
      { min: 0.15, max: 3.5, step: 0.01 }),
    inputPicker(mapping, (value) => { element.light = lightFor(value); }));
  } else if (element.type === 'ribbon') {
    properties.append(field('Length', 'number', element.length, (value) => { element.length = value; }, { min: 0.8, max: 6, step: 0.01 }),
      field('Width', 'number', element.width, (value) => { element.width = value; }, { min: 0.04, max: 0.8, step: 0.01 }),
      inputPicker(element.source, (value) => { element.source = value; }));
  } else if (element.type === 'audio-shape') {
    properties.append(inputPicker(element.source, (value) => { element.source = value; }));
  }
  inspector.append(properties);
  const actions = document.createElement('div');
  actions.className = 'inspector-actions';
  const duplicate = document.createElement('button');
  duplicate.className = 'button';
  duplicate.textContent = 'Duplicate';
  duplicate.disabled = !!element.part || scene.elements.length >= MAX_LAYERS;
  if (duplicate.disabled) duplicate.title = element.part ? 'This element appears once per scene' : 'Layer limit reached';
  duplicate.addEventListener('click', () => {
    const copy = duplicateElement(scene.elements, element, displayName(element));
    if (!copy) return;
    selected = copy;
    commitEdit();
    list.children[scene.elements.indexOf(copy)].firstElementChild.focus();
  });
  const remove = document.createElement('button');
  remove.className = 'button quiet';
  remove.textContent = 'Remove layer';
  const keptForBall = element.part === 'mountain' && scene.elements.some((layer) => layer.part === 'ball');
  remove.disabled = !!element.layer?.locked || keptForBall;
  if (remove.disabled) remove.title = element.layer?.locked ? 'Unlock this layer to remove it' : 'Remove the summit ball first';
  remove.addEventListener('click', () => {
    const index = scene.elements.indexOf(element);
    scene.elements.splice(index, 1);
    selected = scene.elements[Math.min(index, scene.elements.length - 1)];
    commitEdit();
  });
  actions.append(duplicate, remove);
  inspector.append(actions);
}

function updateLayerRow(row, element) {
  const [button, eye, lock] = row.children;
  const name = displayName(element);
  button.title = name;
  button.querySelector('span').textContent = name;
  button.querySelector('i').style.backgroundColor = colorOf(element);
  eye.title = element.layer?.hidden ? 'Show layer' : 'Hide layer';
  eye.setAttribute('aria-label', `Hide ${name}`);
  eye.setAttribute('aria-pressed', String(!!element.layer?.hidden));
  lock.title = element.layer?.locked ? 'Unlock layer' : 'Lock layer';
  lock.setAttribute('aria-label', `Lock ${name}`);
  lock.setAttribute('aria-pressed', String(!!element.layer?.locked));
  row.classList.toggle('is-hidden', !!element.layer?.hidden);
}

function layerRow(element, index) {
  const row = document.createElement('div');
  row.className = 'layer-row';
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'layer';
  button.setAttribute('aria-pressed', String(element === selected));
  button.append(document.createElement('i'), document.createElement('span'));
  button.addEventListener('click', () => {
    selectLayer(element);
    list.children[index].firstElementChild.focus();
  });
  row.append(button);
  for (const [key, icon] of [['hidden', 'eye'], ['locked', 'lock']]) {
    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = `layer-toggle ${icon}`;
    toggle.append(document.createElement('i'));
    toggle.addEventListener('click', () => {
      setLayerProperty(element, key, !element.layer?.[key]);
      commitEdit();
      list.children[index].querySelector(`.${icon}`).focus();
    });
    row.append(toggle);
  }
  updateLayerRow(row, element);
  return row;
}

function refresh() {
  list.replaceChildren(...scene.elements.map(layerRow));
  get('open-palette').disabled = scene.elements.length >= MAX_LAYERS;
  renderInspector();
  draw();
  updateHistoryButtons();
}

const palette = get('element-palette');
get('open-palette').addEventListener('click', () => {
  get('palette-grid').replaceChildren(...elementPalette.map(({ element, label, detail }) => {
    const option = document.createElement('button');
    option.type = 'button';
    option.className = 'palette-option';
    option.disabled = !canAddElement(scene.elements, element);
    const name = document.createElement('strong');
    name.textContent = label;
    const description = document.createElement('span');
    description.textContent = option.disabled
      ? (scene.elements.some((layer) => element.part && layer.part === element.part) ? 'Already added' : 'Layer limit reached')
      : detail;
    option.append(name, description);
    option.addEventListener('click', () => {
      const next = addElement(scene.elements, element);
      if (!next) return;
      selected = next;
      palette.close();
      commitEdit();
    });
    return option;
  }));
  palette.showModal();
});

title.addEventListener('change', () => {
  scene.meta.name = title.value.trim() || 'Untitled scene';
  title.value = scene.meta.name;
  commitEdit(false);
});
stageColor.addEventListener('input', () => {
  scene.stage.background = stageColor.value;
  draw();
});
stageColor.addEventListener('change', () => {
  scene.stage.background = stageColor.value;
  commitEdit(false);
});
get('export-scene').addEventListener('click', () => {
  try {
    downloadScene(scene);
    status.textContent = 'Scene downloaded. Import it from the File menu in Soundscape.';
  } catch (error) {
    status.textContent = error.message;
  }
});
preview.addEventListener('click', save);
refresh();
if (params.get('view') === '3d') setView(true);
