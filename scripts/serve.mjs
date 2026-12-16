import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFile, realpath, stat } from 'node:fs/promises';

const project = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const root = await realpath(path.resolve(project, process.argv[2] || 'public'));
const port = Number(process.env.PORT || process.argv[3] || 4173);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT must be an integer between 1 and 65535');
const mime = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.webp': 'image/webp', '.ico': 'image/x-icon', '.ttf': 'font/ttf', '.woff': 'font/woff',
  '.woff2': 'font/woff2', '.wav': 'audio/wav', '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg',
  '.wasm': 'application/wasm', '.txt': 'text/plain; charset=utf-8',
};
const inside = filename => filename === root || filename.startsWith(root + path.sep);

const server = http.createServer(async (request, response) => {
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    response.writeHead(405, { Allow: 'GET, HEAD' }); response.end('Method not allowed'); return;
  }
  try {
    const decoded = decodeURIComponent(new URL(request.url, `http://127.0.0.1:${port}`).pathname);
    if (decoded.includes('\0') || decoded.includes('\\') || decoded.split('/').includes('..')) {
      response.writeHead(400); response.end('Invalid path'); return;
    }
    let filename = path.resolve(root, '.' + decoded);
    if (!inside(filename)) { response.writeHead(403); response.end('Forbidden'); return; }
    try {
      const info = await stat(filename);
      if (info.isDirectory()) filename = path.join(filename, 'index.html');
      else if (!info.isFile()) throw new Error('Not a file');
    } catch {
      if (!path.extname(decoded)) filename = path.join(root, 'index.html');
      else { response.writeHead(404); response.end('Not found'); return; }
    }
    filename = await realpath(filename);
    if (!inside(filename)) { response.writeHead(403); response.end('Forbidden'); return; }
    const data = await readFile(filename);
    response.setHeader('Content-Type', mime[path.extname(filename).toLowerCase()] || 'application/octet-stream');
    response.setHeader('Content-Length', data.length);
    if (path.basename(filename) === 'sw.js') response.setHeader('Service-Worker-Allowed', '/');
    response.writeHead(200);
    response.end(request.method === 'HEAD' ? undefined : data);
  } catch (error) {
    response.writeHead(error instanceof URIError ? 400 : 404);
    response.end(error instanceof URIError ? 'Invalid path' : 'Not found');
  }
});
server.listen(port, '127.0.0.1', () => console.log(`Local: http://127.0.0.1:${port} (${path.relative(project, root) || '.'})`));
server.on('error', error => { console.error(error.message); process.exitCode = 1; });
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => server.close());
