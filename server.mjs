import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const portText = process.env.PORT ?? '8080';
if (!/^\d+$/.test(portText) || Number(portText) < 1 || Number(portText) > 65535) {
  throw new Error('PORT must be an integer between 1 and 65535');
}
const files = new Map([
  ['/', ['web/index.html', 'text/html; charset=utf-8']],
  ['/app.js', ['web/app.js', 'text/javascript; charset=utf-8']],
  ['/style.css', ['web/style.css', 'text/css; charset=utf-8']],
  ['/dexter.js', ['build/dexter.js', 'text/javascript; charset=utf-8']],
  ['/dexter.wasm', ['build/dexter.wasm', 'application/wasm']],
  ['/guest/Image', ['build/guest/Image', 'application/octet-stream']],
  ['/guest/guest.dtb', ['build/guest/guest.dtb', 'application/octet-stream']],
]);
const root = new URL('.', import.meta.url);

createServer(async (req, res) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { Allow: 'GET, HEAD' }).end();
    return;
  }
  const file = files.get(req.url);
  if (!file) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Not found\n');
    return;
  }
  try {
    const data = await readFile(fileURLToPath(new URL(file[0], root)));
    res.writeHead(200, {
      'Content-Type': file[1],
      'Content-Length': data.length,
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; object-src 'none'; base-uri 'none'",
    });
    res.end(req.method === 'HEAD' ? undefined : data);
  } catch (error) {
    console.error(`Cannot serve ${file[0]}:`, error);
    res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Unable to read asset; run make linux first.\n');
  }
}).listen(Number(portText), '127.0.0.1', () => {
  console.log(`Dexter available at http://127.0.0.1:${portText}/`);
});
