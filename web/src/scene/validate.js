import schemaV0 from '../../../docs/scene-format/scene-v0.schema.json' with { type: 'json' };
import schemaV1 from '../../../docs/scene-format/scene-v1.schema.json' with { type: 'json' };
import { checkDrive, targetsFor } from './drive.js';
import { argumentCount } from './evaluate.js';
import { EVENTS, SIGNALS } from './signals.js';

const LIMITS = { bytes: 256 * 1024, nodes: 2000, valueNodes: 64, valueDepth: 12 };
const encoder = new TextEncoder();
const forbiddenKeys = new Set(['__proto__', 'constructor', 'prototype']);
const isObject = (x) => x !== null && typeof x === 'object' && !Array.isArray(x);
const field = (path, key) => (path ? `${path}.${key}` : key);
// Version 0 is the original format; version 1 adds `drive` (music connections, drive.js) to every element. A file
// is checked against the schema of its own version; any other version asks for a newer player.
const SCHEMAS = new Map([schemaV0, schemaV1].map((schema) => [schema.properties.version.const, {
  schema, elements: new Map(schema.$defs.element.anyOf.map((rule) => [rule.properties.type.const, rule])),
}]));

function fail(path, message) {
  throw new Error(`${path || 'scene'}: ${message}`);
}

function valueSchema(value, path, schema) {
  const variants = schema.$defs.value.anyOf;
  if (typeof value === 'number') return variants[0];
  if (!isObject(value)) fail(path, 'expected a number or expression');
  if (Object.hasOwn(value, 'signal')) return variants[1];
  if (Object.hasOwn(value, 'param')) return variants[2];
  if (value.op === 'smooth') return variants[4];
  return variants[3];
}

function checkValue(value, path, context, scope, depth, inSmooth) {
  scope ??= { nodes: 0 };
  if (++scope.nodes > LIMITS.valueNodes) fail(path, `value exceeds ${LIMITS.valueNodes} nodes`);
  if (++context.nodes > LIMITS.nodes) fail(path, `scene exceeds ${LIMITS.nodes} nodes`);
  if (depth > LIMITS.valueDepth) fail(path, `value depth exceeds ${LIMITS.valueDepth}`);
  const smooth = value?.op === 'smooth';
  if (smooth && inSmooth) fail(path, 'smooth cannot be nested');
  check(value, valueSchema(value, path, context.schema), path, context, scope, depth + 1, inSmooth || smooth);
  if (value?.param !== undefined && !context.params.has(value.param)) fail(field(path, 'param'), `unknown parameter "${value.param}"`);
  if (value?.args) {
    const count = argumentCount(value.op);
    if (count !== null && value.args.length !== count) fail(field(path, 'args'), `${value.op} requires ${count} arguments`);
  }
}

function check(value, rule, path, context, scope = null, depth = 1, inSmooth = false) {
  if (rule.$ref) {
    const name = rule.$ref.slice('#/$defs/'.length);
    if (name === 'value') return checkValue(value, path, context, scope, depth, inSmooth);
    if (name === 'drive') return checkDrive(value, path, fail);
    if (name === 'element') {
      if (!isObject(value)) fail(path, 'expected an element object');
      const type = context.elements.get(value.type);
      if (!type) fail(field(path, 'type'), `unknown element "${value.type}"`);
      return check(value, type, path, context);
    }
    check(value, context.schema.$defs[name], path, context, scope, depth, inSmooth);
    if (name === 'signal' && !SIGNALS[value]) fail(path, `unknown signal "${value}"`);
    if (name === 'events' && !EVENTS[value]) fail(path, `unknown event signal "${value}"`);
    return;
  }
  if (Object.hasOwn(rule, 'const') && value !== rule.const) {
    if (path === 'version') fail(path, 'unsupported scene version; update the player');
    fail(path, `expected ${JSON.stringify(rule.const)}`);
  }
  if (rule.enum && !rule.enum.includes(value)) fail(path, `expected one of ${rule.enum.join(', ')}`);

  switch (rule.type) {
    case 'object': {
      if (!isObject(value)) fail(path, 'expected an object');
      const keys = Object.keys(value);
      if (keys.length > rule.maxProperties) fail(path, `expected at most ${rule.maxProperties} fields`);
      for (const key of rule.required ?? []) if (!Object.hasOwn(value, key)) fail(field(path, key), 'required field');
      for (const key of keys) {
        const next = field(path, key);
        if (forbiddenKeys.has(key)) fail(next, 'unsafe field');
        const property = rule.properties && Object.hasOwn(rule.properties, key) ? rule.properties[key] : rule.additionalProperties;
        if (!property) fail(next, 'unknown field');
        check(value[key], property, next, context, scope, depth, inSmooth);
      }
      break;
    }
    case 'array':
      if (!Array.isArray(value)) fail(path, 'expected an array');
      if (value.length < rule.minItems || value.length > rule.maxItems) fail(path, 'invalid number of items');
      for (let i = 0; i < value.length; i++) check(value[i], rule.items, `${path}[${i}]`, context, scope, depth, inSmooth);
      break;
    case 'string': {
      if (typeof value !== 'string') fail(path, 'expected text');
      const length = [...value].length;
      if (length < rule.minLength || length > rule.maxLength) fail(path, 'invalid text length');
      if (rule.pattern && !new RegExp(rule.pattern, 'u').test(value)) fail(path, `invalid value "${value}"`);
      break;
    }
    case 'integer':
    case 'number':
      if (!Number.isFinite(value) || (rule.type === 'integer' && !Number.isInteger(value))) fail(path, `expected a finite ${rule.type}`);
      if (value < rule.minimum || value > rule.maximum || value <= rule.exclusiveMinimum) fail(path, 'number out of range');
      break;
    case 'boolean':
      if (typeof value !== 'boolean') fail(path, 'expected a boolean');
      break;
  }
}

function unique(seen, value, path) {
  if (seen.has(value)) fail(path, `duplicate "${value}"`);
  seen.add(value);
}

export function validateScene(scene) {
  const params = Array.isArray(scene?.params) ? scene.params : [];
  const version = SCHEMAS.get(scene?.version) ?? SCHEMAS.get(0);
  check(scene, version.schema, '', { nodes: 0, params: new Set(params.map((param) => param?.id)), ...version });
  const paramIds = new Set();
  params.forEach((p, i) => {
    unique(paramIds, p.id, `params[${i}].id`);
    if (p.min > p.value || p.value > p.max) fail(`params[${i}].value`, 'expected min ≤ value ≤ max');
  });
  const ids = new Set();
  const parts = new Set();
  scene.elements.forEach((e, i) => {
    unique(ids, e.id, `elements[${i}].id`);
    const targets = new Set();
    e.drive?.forEach((d, k) => {
      const path = `elements[${i}].drive[${k}].target`;
      if (!targetsFor(e).includes(d.target)) fail(path, `"${d.target}" is not available on ${e.type}`);
      unique(targets, d.target, path);
    });
    if (e.type === 'garden') unique(parts, e.part, `elements[${i}].part`);
  });
  if (parts.has('ball') && !parts.has('mountain')) fail('elements', 'the garden ball requires a mountain');
  return scene;
}

export function parseScene(text) {
  if (text.length > LIMITS.bytes || encoder.encode(text).length > LIMITS.bytes) fail('', 'file exceeds 256 KB');
  let scene;
  try {
    scene = JSON.parse(text);
  } catch {
    fail('', 'invalid JSON');
  }
  return validateScene(scene);
}
