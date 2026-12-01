import { createRequire } from 'node:module';
import { parentPort } from 'node:worker_threads';

const require = createRequire(import.meta.url);
const entry = require.resolve('NeteaseCloudMusicApi');
const { default: axios } = createRequire(entry)('axios');
const api = require(entry);
const REQUEST_TIMEOUT_MS = 20_000;

// This worker only handles NetEase API traffic. Bound the request to include connection setup.
axios.interceptors.request.use((config) => {
  config.signal ??= AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  return config;
});

parentPort.on('message', async ({ request, name, params }) => {
  try {
    const { body } = await api[name](params);
    parentPort.postMessage({ request, body });
  } catch (err) {
    const body = err?.body;
    parentPort.postMessage({ request, body, failed: !body, timedOut: body?.code === 502 && body.msg === 'canceled' });
  }
});
