// Runs the built panel against the real backend code and a local AWS simulator. Nothing here is deployed.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import { startLocalAws } from './local-aws.mjs';

const port = Number(process.env.PORT ?? 8791);
const dist = new URL('../../web/dist/', import.meta.url);
const aws = await startLocalAws();
const types = { '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.html': 'text/html' };
createServer(async (request, response) => {
  const url = new URL(request.url, `http://127.0.0.1:${port}`);
  let body = ''; for await (const chunk of request) body += chunk;
  const reply = (status, value) => response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value));
  // Test-only controls: move the clock, put clinical rows in, confirm a person's own password.
  if (url.pathname === '/test') {
    const ask = JSON.parse(body);
    if (ask.days !== undefined) aws.state.now = ask.days ? new Date(Date.now() + ask.days * 86400000) : null;
    if (ask.password) await aws.setPassword(ask.password);
    if (ask.records) { for (let i = 0; i < 40; i += 1) await aws.put('clinical', { pk: { S: `CLINIC#${ask.records}#PATIENTS` }, sk: { S: `PATIENT#${i}` } }); await aws.logo(`clinics/${ask.records}/a.png`); }
    return reply(200, { clinical: (await aws.rows('clinical')).map((row) => row.pk.S), logos: await aws.logos() });
  }
  if (url.pathname.startsWith('/api/control/')) {
    if (request.headers.authorization !== 'Bearer local-operator') return reply(401, { message: 'Unauthorized' });
    const result = await aws.call(request.method, url.pathname + url.search, body ? JSON.parse(body) : undefined);
    return reply(result.status, result.body);
  }
  const file = url.pathname.startsWith('/control/assets/') || url.pathname === '/control/favicon.svg' ? url.pathname.slice(9) : 'index.html';
  try { response.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream' }).end(await readFile(new URL(file, dist))); }
  catch { response.writeHead(404).end(); }
}).listen(port, '127.0.0.1', () => console.log(`ready http://127.0.0.1:${port}/control/`));
process.on('SIGTERM', () => { aws.stop(); process.exit(0); });
