// A child process speaking JSON lines (analysis/deep.py, analysis/local/local_sep.py): {"stage": ...} lines go
// to onLine, {"error": ...} is the failure's message, and it resolves with the last {"done": ...}. Aborting the
// signal kills it (rejecting with a 'cancelled' error). plain: a tool that prints no JSON (uv sync): exit code 0 is
// success.

import { spawn } from 'node:child_process';
import { MvsepError } from './mvsep.js';

export function runJsonLines(cmd, args, { cwd, env: overrides, onLine, signal, plain = false, missing = `The analysis needs \`${cmd}\` on this computer` } = {}) {
  if (signal?.aborted) return Promise.reject(new MvsepError('cancelled', 'Cancelled'));
  return new Promise((resolve, reject) => {
    const env = { ...process.env, ...overrides };
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.VIRTUAL_ENV; // (uv picks each project's own environment)
    const child = spawn(cmd, args, { cwd, env });
    const kill = () => child.kill('SIGTERM');
    signal?.addEventListener('abort', kill, { once: true });
    let done = null;
    let error = null;
    let buf = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      buf += chunk;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (!line.startsWith('{')) continue; // the tools' own logs
        try {
          const msg = JSON.parse(line);
          if (msg.done) done = msg;
          else if (msg.error) error = msg.error;
          else if (msg.stage) onLine?.(msg);
        } catch {
          // not ours
        }
      }
    });
    child.stderr.on('data', (c) => (stderr = (stderr + c).slice(-2000)));
    child.on('error', (err) => reject(new Error(err.code === 'ENOENT' ? missing : err.message)));
    child.on('close', (code) => {
      signal?.removeEventListener('abort', kill);
      if (signal?.aborted) reject(new MvsepError('cancelled', 'Cancelled'));
      else if (code === 0 && (done || plain)) resolve(done);
      else reject(new Error(error ?? `failed (${code}): ${stderr.split('\n').filter(Boolean).pop() ?? ''}`));
    });
  });
}
