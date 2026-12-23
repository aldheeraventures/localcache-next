import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const fixturePath = path.join(root, 'tests/fixtures/click-cases.html');
const behaviourFixturePath = path.join(root, 'tests/fixtures/behaviour-intelligence.html');
const port = Number(process.env.PORT ?? 4173);

const server = http.createServer((request, response) => {
  const url = new URL(request.url ?? '/', `http://127.0.0.1:${port}`);
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('X-Content-Type-Options', 'nosniff');

  if (url.pathname === '/health') {
    response.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
    response.end('ok');
    return;
  }

  if (url.pathname === '/') {
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    response.end(fs.readFileSync(fixturePath));
    return;
  }

  if (url.pathname === '/behaviour') {
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    response.end(fs.readFileSync(behaviourFixturePath));
    return;
  }

  if (url.pathname === '/ad-frame' || url.pathname === '/popup') {
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    response.end(`<!doctype html><meta charset="utf-8"><title>LocalCache synthetic test target</title><h1>Local test target</h1><p>${escapeHtml(url.pathname)}</p>`);
    return;
  }

  if (url.pathname === '/redirect') {
    const token = url.searchParams.get('token') ?? 'missing';
    const location = `/final?token=${encodeURIComponent(token)}&via=redirect`;
    response.writeHead(302, { Location: location });
    response.end();
    return;
  }

  if (url.pathname === '/final') {
    const token = url.searchParams.get('token') ?? 'missing';
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    response.end(`<!doctype html><meta charset="utf-8"><title>Destination ${escapeHtml(token)}</title><h1>Destination opened</h1><p>Token: <strong id="token">${escapeHtml(token)}</strong></p><p>Query: ${escapeHtml(url.searchParams.toString())}</p>`);
    return;
  }

  response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  response.end('Not found');
});

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[character]);
}

server.listen(port, '127.0.0.1', () => {
  console.log(`LocalCache click fixture: http://127.0.0.1:${port}/`);
  console.log(`LocalCache behaviour fixture: http://127.0.0.1:${port}/behaviour`);
  console.log('Local-only test server. Press Ctrl+C to stop.');
});
