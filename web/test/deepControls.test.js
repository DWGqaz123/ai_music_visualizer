import { expect, it, vi } from 'vitest';
import { createDeepControls } from '../src/ui/DeepControls.js';

const { showPrompt } = vi.hoisted(() => ({ showPrompt: vi.fn() }));
vi.mock('../src/ui/DeepPrompt.js', () => ({
  DeepPrompt: class { show = showPrompt; },
}));
vi.mock('../src/ui/DeepPanel.js', () => ({
  DeepPanel: class {},
  stageText: (p) => p.stage,
}));

it('ignores a status snapshot and an offer that predate progress for the same song', async () => {
  showPrompt.mockClear();
  const oldStatus = Promise.withResolvers();
  const oldPlan = Promise.withResolvers();
  let progress;
  const deep = {
    onProgress: (fn) => { progress = fn; },
    status: vi.fn(() => oldStatus.promise),
    settings: async () => ({}),
    preview: () => oldPlan.promise,
  };
  const song = { id: 'local:first', analysis: 'instant' };
  const bar = { setDeep: vi.fn() };
  const ui = createDeepControls({ ownerDocument: { body: {} } }, {
    desktop: { deep }, current: () => song, bar, find: () => null, library: {},
  });
  ui.follow();
  ui.follow();
  expect(deep.status).toHaveBeenCalledOnce();
  progress({ source: 'local', id: 'first', state: 'running', stage: 'separate' });
  oldStatus.resolve({ progress: null });
  oldPlan.resolve({});
  await new Promise(setImmediate);
  expect(bar.setDeep).toHaveBeenLastCalledWith('running', expect.stringContaining('separate'));
  expect(showPrompt).toHaveBeenCalledExactlyOnceWith('local:first', 'running', { stage: 'separate' });
});
