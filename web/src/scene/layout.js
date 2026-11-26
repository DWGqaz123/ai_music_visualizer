import schema from '../../../docs/scene-format/scene-v0.schema.json' with { type: 'json' };

export const layoutLimits = schema.$defs.layout.properties;

const radians = (degrees) => degrees * Math.PI / 180;

export function layerLayout({
  x = 0, y = 0, z = 0, rotation = 0, rotationX = 0, rotationY = 0, scale = 1, flipX = false, flipY = false,
} = {}) {
  return { x, y, z, angle: radians(rotation), rx: radians(rotationX), ry: radians(rotationY),
    scale, sx: flipX ? -scale : scale, sy: flipY ? -scale : scale };
}

export function setLayoutValue(element, key, value) {
  const { minimum, maximum } = layoutLimits[key];
  const bounded = Math.min(maximum, Math.max(minimum, value));
  const next = Math.round(bounded * 100) / 100;
  const fallback = key === 'scale' ? 1 : 0;
  if (next === (element.layout?.[key] ?? fallback)) return;
  if (next !== fallback) element.layout = { ...element.layout, [key]: next };
  else {
    delete element.layout[key];
    if (!Object.keys(element.layout).length) delete element.layout;
  }
}
