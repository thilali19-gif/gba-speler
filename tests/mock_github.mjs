// Nagebootste GitHub-API (alleen voor tests op deze computer). Houdt versies bij zoals git.
import http from 'node:http';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
const files = new Map(); const history = [];
const [, , port = 8788, seedPath, seedName, romPath] = process.argv;
const rom = romPath ? readFileSync(romPath) : null;
if (seedPath) put(seedName, readFileSync(seedPath).toString('base64'));
function put(name, b64) { const sha = createHash('sha1').update(b64 + history.length).digest('hex'); files.set(name, { sha, b64 }); history.push({ name, sha, at: Date.now() }); return sha; }
http.createServer((req, res) => {
  const h = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': 'GET,PUT,OPTIONS', 'Content-Type': 'application/json' };
  if (req.method === 'OPTIONS') { res.writeHead(204, h); return res.end(); }
  if (req.url === '/_history') { res.writeHead(200, h); return res.end(JSON.stringify(history)); }
  if (req.headers.authorization !== 'Bearer test-token') { res.writeHead(401, h); return res.end('{}'); }
  const m = req.url.match(/^\/repos\/[^/]+\/[^/]+(?:\/contents\/(.+))?$/);
  if (!m) { res.writeHead(404, h); return res.end('{}'); }
  if (!m[1]) { res.writeHead(200, h); return res.end('{"private":true}'); }
  const name = decodeURIComponent(m[1]);
  if (rom && name === 'spel') { res.writeHead(200, h); return res.end(JSON.stringify([{ name: 'BPRE.gba', path: 'spel/BPRE.gba', size: rom.length, type: 'file' }])); }
  if (rom && name === 'spel/BPRE.gba') { res.writeHead(200, { ...h, 'Content-Type': 'application/octet-stream' }); return res.end(rom); }
  if (req.method === 'GET') {
    const f = files.get(name);
    if (!f) { res.writeHead(404, h); return res.end('{}'); }
    res.writeHead(200, h); return res.end(JSON.stringify({ sha: f.sha, content: f.b64 }));
  }
  let body = ''; req.on('data', d => body += d); req.on('end', () => {
    const j = JSON.parse(body); const f = files.get(name);
    if (f && j.sha !== f.sha) { res.writeHead(409, h); return res.end('{}'); }
    const sha = put(name, j.content);
    res.writeHead(f ? 200 : 201, h); res.end(JSON.stringify({ content: { sha } }));
  });
}).listen(port, '127.0.0.1', () => console.log('mock github op', port));
