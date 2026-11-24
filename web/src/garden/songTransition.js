import { Vector3 } from 'three/webgpu';
import { GARDEN } from './gardenState.js';
import { SongFall } from './transition.js';

export function createSongTransition({ scene, world, ballView, record, streaks }, { session, onSwap, onLand }) {
  let fall = null;
  const holdCamera = (hold) => {
    scene.controls.enabled = !hold;
    scene.controls.autoRotate = hold ? false : (GARDEN.camera.autoRotate ?? true);
  };

  function start() {
    const target = scene.controls.target;
    const camOffset = scene.camera.position.clone().sub(target);
    fall = {
      anim: new SongFall([0, ballView.mesh.position.y, 0], target.y),
      camOffset,
      fwd: new Vector3(camOffset.x, 0, camOffset.z).normalize(), // towards the camera, level
      tx: target.x,
      tz: target.z,
      last: performance.now() / 1000,
      landedAt: null,
      spin0: ballView.ball.rotation.y, // the ball does not spin while falling
    };
    holdCamera(true);
  }

  function update() {
    if (!fall) return;
    const now = performance.now() / 1000;
    const dt = Math.min(now - fall.last, 1 / 30); // a stall slows the fall down instead of skipping it
    fall.last = now;
    const next = session.pending.next;
    const p = fall.anim.step(dt, { ready: !!next, yLand: next ? next.ball.y : 0 });
    if (p.swap) onSwap(session.commit());
    // forward (towards the camera) -> scene x / z
    const { fwd } = fall;
    world.position.set(fwd.x * p.worldF, p.worldY, fwd.z * p.worldF);
    const bf = p.ball[2] - p.worldF;
    ballView.mesh.position.set(fwd.x * bf, p.ball[1] - p.worldY, fwd.z * bf);
    if (fall.landedAt === null && !p.landed) ballView.ball.rotation.y = fall.spin0; // no spin until it lands
    ballView.air.value = p.air;
    const target = scene.controls.target.set(fall.tx + fwd.x * p.targetF, p.targetY, fall.tz + fwd.z * p.targetF);
    scene.camera.position.copy(target).addScaledVector(fall.camOffset, p.zoom);
    streaks.update(p.targetY, p.speed, p.streaks, target.x, target.z);
    if (p.landed) {
      fall.landedAt = fall.anim.tau;
      onLand();
      // spin again from the angle it fell with (the new song's time starts the spin)
      ballView.spinOffset = fall.spin0 - session.current.player.time() * GARDEN.ball.spin;
      ballView.ball.rotation.y = fall.spin0;
      session.land();
    }
    if (fall.landedAt !== null) record.pulse.value = Math.max(record.pulse.value, Math.exp(-(fall.anim.tau - fall.landedAt) / 0.35));
    if (p.done) {
      // move the island (and the camera with it) back to the origin: nothing changes on screen
      const shift = world.position.clone();
      world.position.set(0, 0, 0);
      scene.camera.position.sub(shift);
      scene.controls.target.sub(shift);
      streaks.update(0, 0, 0);
      fall = null;
      holdCamera(false);
      session.finish();
    }
  }

  return { start, update, get active() { return fall !== null; } };
}
