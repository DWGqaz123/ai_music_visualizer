import { net, protocol } from 'electron';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const SCHEME = 'soundscape';
const HOST = 'app';
export const RENDERER_PAGE = 'garden.html';
export const RENDERER_URL = `${SCHEME}://${HOST}/${RENDERER_PAGE}`;

const POLICY = [
  "default-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: https:",
  "media-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
].join('; ');

// Standard and secure give the bundled page its own origin, including storage and WebGPU.
protocol.registerSchemesAsPrivileged([{ scheme: SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true } }]);

export function serveRenderer(root) {
  protocol.handle(SCHEME, async ({ url, method }) => {
    const { host, pathname } = new URL(url);
    const page = pathname === `/${RENDERER_PAGE}`;
    const asset = /^\/assets\/[\w-]+\.(?:js|css)$/.test(pathname);
    if (method !== 'GET' || host !== HOST || !(page || asset)) return new Response(null, { status: 404 });
    try {
      const response = await net.fetch(pathToFileURL(path.join(root, pathname.slice(1))).href);
      if (!page) return response;
      const headers = new Headers(response.headers);
      headers.set('Content-Security-Policy', POLICY);
      return new Response(response.body, { status: response.status, headers });
    } catch {
      return new Response(null, { status: 404 });
    }
  });
}
