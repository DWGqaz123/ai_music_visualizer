const HISTORY_LIMIT = 64;

export function createWorkbenchHistory(scene, selectedId) {
  const past = [];
  const future = [];
  let current = { text: JSON.stringify(scene), selectedId };

  function step(from, to) {
    if (!from.length) return null;
    to.push(current);
    current = from.pop();
    return { scene: JSON.parse(current.text), selectedId: current.selectedId };
  }

  return {
    get canUndo() { return past.length > 0; },
    get canRedo() { return future.length > 0; },
    select(id) { current.selectedId = id; },
    record(next, id) {
      const text = JSON.stringify(next);
      if (text === current.text) {
        current.selectedId = id;
        return;
      }
      past.push(current);
      if (past.length > HISTORY_LIMIT) past.shift();
      current = { text, selectedId: id };
      future.length = 0;
    },
    undo() { return step(past, future); },
    redo() { return step(future, past); },
  };
}
