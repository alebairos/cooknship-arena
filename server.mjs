import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { discoverHosts, isGitHubSlug, HostWatcher } from './src/host-watcher.mjs';
import { GamificationEngine } from './src/gamification.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 4747);
const POLL_MS = Math.max(2000, Number(process.env.POLL_MS || 5000));
const STATE_FILE = process.env.ARENA_STATE_FILE || path.join(__dirname, '.arena-state.json');

const gamification = new GamificationEngine(STATE_FILE);
if (!Array.isArray(gamification.data.savedHosts)) gamification.data.savedHosts = [];

const initialSpecs = await discoverHosts(__dirname, gamification.data.savedHosts);
const watcher = new HostWatcher(initialSpecs, gamification, { pollMs: POLL_MS });

const sseClients = new Set();

function broadcast(snapshot) {
  const payload = `event: state\ndata: ${JSON.stringify(snapshot)}\n\n`;
  for (const res of sseClients) {
    try { res.write(payload); } catch (_) { sseClients.delete(res); }
  }
}

watcher.on('update', broadcast);
watcher.start();

function readJsonBody(req) {
  return new Promise((resolve) => {
    let raw = '';
    req.on('data', chunk => { raw += chunk; if (raw.length > 512 * 1024) req.destroy(); });
    req.on('end', () => { try { resolve(raw ? JSON.parse(raw) : {}); } catch (_) { resolve({}); } });
    req.on('error', () => resolve({}));
  });
}

function sendJson(res, status, obj) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);

  if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
    const html = fs.readFileSync(path.join(__dirname, 'public', 'index.html'), 'utf8');
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(html);
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/state') {
    if (!watcher.snapshot.updatedAt) await watcher.refresh({ fetchRemote: true });
    sendJson(res, 200, watcher.snapshot);
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/events') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      'Connection': 'keep-alive'
    });
    sseClients.add(res);
    if (watcher.snapshot.updatedAt) {
      res.write(`event: state\ndata: ${JSON.stringify(watcher.snapshot)}\n\n`);
    }
    const heartbeat = setInterval(() => { try { res.write(': ping\n\n'); } catch (_) {} }, 20000);
    req.on('close', () => { clearInterval(heartbeat); sseClients.delete(res); });
    return;
  }

  if (req.method === 'POST' && (url.pathname === '/api/refresh' || url.pathname === '/api/webhook')) {
    const snap = await watcher.refresh({ fetchRemote: true });
    sendJson(res, 200, { ok: true, updatedAt: snap.updatedAt, hosts: snap.hosts.length });
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/hosts') {
    const body = await readJsonBody(req);
    const raw = String(body.spec || '').trim();
    if (!raw) { sendJson(res, 400, { ok: false, error: 'Missing host spec' }); return; }
    const spec = isGitHubSlug(raw) ? raw : path.resolve(__dirname, raw);
    watcher.addHost(spec);
    if (!gamification.data.savedHosts.includes(spec)) {
      gamification.data.savedHosts.push(spec);
      gamification._save();
    }
    const snap = await watcher.refresh({ fetchRemote: true });
    sendJson(res, 200, { ok: true, spec, hosts: snap.hosts.length });
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/action') {
    const body = await readJsonBody(req);
    const result = gamification.recordUiAction(
      String(body.hostId || 'host'),
      String(body.answer || ''),
      String(body.action || 'approve'),
      Boolean(body.isSalvage),
      Boolean(body.isUnblock)
    );
    const snap = await watcher.refresh({ fetchRemote: false });
    sendJson(res, 200, { ok: true, result, summary: snap.summary });
    return;
  }

  res.writeHead(404, { 'Content-Type': 'text/plain' });
  res.end('Not found');
});

server.listen(PORT, () => {
  console.log(`Cooknship: Season 0 Arena running at http://localhost:${PORT}`);
  console.log(`Watching ${watcher.hostSpecs.length} host(s) every ${POLL_MS}ms:`);
  for (const s of watcher.hostSpecs) console.log(`  - ${s}`);
  if (watcher.hostSpecs.length === 0) {
    console.log('  (No hosts auto-discovered — add a host via "+ Add Host" in the UI or set COOKNSHIP_HOSTS=owner/repo)');
  }
});
