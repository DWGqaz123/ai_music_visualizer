import { Group, Vector3 } from 'three/webgpu';
import { layerLayout } from '../scene/layout.js';

// The wrapper turns and scales around the layer's animated origin. The layer
// keeps writing its own position and rotation as it did before.
export function attachLayer(parent, object, layout) {
  if (!layout) {
    parent.add(object);
    return null;
  }
  const { x, y, z, angle, rx, ry, scale, sx, sy } = layerLayout(layout);
  const group = new Group();
  group.rotation.set(rx, ry, -angle);
  group.scale.set(sx, sy, scale);
  group.add(object);
  parent.add(group);
  const offset = new Vector3(x, y, z);
  const mapped = new Vector3();
  return () => {
    mapped.copy(object.position).multiply(group.scale).applyQuaternion(group.quaternion);
    group.position.copy(object.position).sub(mapped).add(offset);
  };
}
