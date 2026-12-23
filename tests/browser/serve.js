// Tiny static server for the browser checks: node tests/browser/serve.js
// then open http://127.0.0.1:8123/tests/browser/render-check.html
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.wasm': 'application/wasm' };

// The extension's own files get the security policy Chrome will apply, so anything it
// would block (like WebAssembly in the worker) fails here too.
const manifest = JSON.parse(await readFile(join(root, 'extension/manifest.json'), 'utf8'));
const policy = manifest.content_security_policy.extension_pages;

createServer(async (req, res) => {
  const path = normalize(join(root, decodeURIComponent(new URL(req.url, 'http://x').pathname)));
  if (!path.startsWith(root)) return res.writeHead(403).end();
  try {
    const body = await readFile(path);
    const headers = { 'content-type': types[extname(path)] || 'application/octet-stream', 'cache-control': 'no-store' };
    if (path.startsWith(join(root, 'extension'))) headers['content-security-policy'] = policy;
    res.writeHead(200, headers).end(body);
  } catch {
    res.writeHead(404).end('not found');
  }
}).listen(8123, '127.0.0.1', () => console.log('http://127.0.0.1:8123/tests/browser/render-check.html'));
