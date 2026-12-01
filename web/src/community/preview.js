import './site.css';
import { SongPlayer } from '../audio/SongPlayer.js';
import { resolve } from '../colours.js';
import { createGarden } from '../garden/createGarden.js';
import { bindGardenSong } from '../garden/song.js';
import { analyseSong } from '../instant/client.js';
import { templateScene } from '../scene/templates.js';
import { downloadScene, loadDraft } from './files.js';

// A short original loop for previews. Both players receive the usual analysis timeline.
function demoAudio(ctx) {
  const buffer = ctx.createBuffer(1, ctx.sampleRate * 12, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  const notes = [110, 130.81, 146.83, 98];
  const tau = Math.PI * 2;
  for (let i = 0; i < data.length; i++) {
    const t = i / ctx.sampleRate;
    const beat = t % 0.5;
    const eighth = t % 0.25;
    const bass = notes[Math.floor(t / 2) % notes.length];
    const n = notes[Math.floor(t) % notes.length] * 3;
    const kick = Math.sin(tau * (48 * beat + 3.8 * (1 - Math.exp(-45 * beat)))) * Math.exp(-28 * beat);
    const line = Math.sin(tau * n * (t % 1) + 0.8 * Math.sin(tau * 5.2 * t));
    const bassTone = Math.sin(tau * bass * eighth) * Math.min(1, eighth * 90) * Math.exp(-6 * eighth);
    const lead = line * Math.sin(Math.PI * (t % 1)) ** 2;
    const fade = Math.min(1, t * 50, (12 - t) * 12);
    data[i] = fade * (0.46 * kick + 0.26 * bassTone + 0.17 * lead);
  }
  return buffer;
}

async function main() {
  const params = new URLSearchParams(location.search);
  const draft = params.get('draft');
  const definition = draft ? loadDraft(draft) : templateScene(params.get('scene'));
  if (!definition) throw new Error('Scene not found. Open a template or save a draft in the workbench.');
  const get = (id) => document.getElementById(id);
  get('preview-title').textContent = definition.meta.name;
  get('preview-download').addEventListener('click', () => downloadScene(definition));
  const back = get('preview-back');
  if (draft) {
    back.href = `./workbench.html?scene=${encodeURIComponent(draft)}`;
    back.replaceChildren('Workbench');
  }
  if (!navigator.gpu) throw new Error('Live previews require a browser with WebGPU.');

  const values = Object.fromEntries((definition.params ?? []).map(({ id, value }) => [id, value]));
  const stage = definition.stage ?? {};
  const curve = stage.curve ?? 1;
  const context = new AudioContext({ sampleRate: 44100 });
  const mix = demoAudio(context);
  const [garden, data] = await Promise.all([
    createGarden(get('preview-stage'), null, definition, values),
    analyseSong('community:demo-v0', mix),
  ]);
  const { scene, sim, ballView } = garden;
  const player = new SongPlayer(context, { mix, stems: {} });
  const song = bindGardenSong('community:demo-v0', garden.mountain.cols, {
    player, data, analysis: 'instant', loadLyrics: async () => null,
  });
  garden.setColours(resolve({}, {}, garden.sceneColours));
  scene.exposure.value = stage.exposure ?? 0.5;
  if (stage.bloom?.strength !== undefined) scene.bloom.strength.value = stage.bloom.strength;
  if (stage.bloom?.radius !== undefined) scene.bloom.radius.value = stage.bloom.radius;
  if (stage.bloom?.threshold !== undefined) scene.bloom.threshold.value = stage.bloom.threshold;

  const play = get('preview-play');
  const progress = get('preview-time');
  const status = get('preview-status');
  progress.max = player.duration;
  play.addEventListener('click', () => {
    if (player.playing) player.pause();
    else {
      status.hidden = true;
      player.play().catch((error) => {
        status.textContent = error.message;
        status.hidden = false;
      });
    }
  });
  player.on(() => { play.textContent = player.playing ? 'Pause demo' : 'Play demo'; });
  progress.addEventListener('input', () => player.seek(progress.valueAsNumber));
  await player.seek(2.04);
  let last = player.time();
  sim.reset();
  song.ball.reset(last);
  const tick = () => {
    const time = player.time();
    garden.update(song, time, { curve, falling: false });
    if (time < last || time - last > 0.1) {
      sim.reset();
      song.ball.reset(time);
    } else if (time > last) {
      sim.step(last, time);
      song.ball.step(time);
    }
    last = time;
    ballView.update(time, song.ball);
    garden.render(time);
    progress.value = time;
  };
  tick();
  scene.renderer.setAnimationLoop(tick);
  status.hidden = true;
  get('preview-controls').hidden = false;
}

main().catch((error) => {
  document.getElementById('preview-status').textContent = error.message;
});
