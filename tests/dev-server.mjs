// 로컬 개발 서버: public/ 정적 파일 + functions/api/[[path]].js 를 실제로 실행하고
// Cloudflare D1 을 node:sqlite 로 에뮬레이션합니다.
// 사용법: node tests/dev-server.mjs [--port 8787] [--db tests/.dev.sqlite] [--reset]
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createD1 } from './d1-shim.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const publicDir = path.join(root, 'public');

const args = process.argv.slice(2);
function argValue(name, fallback) {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
}
const port = Number(argValue('--port', '8787'));
const dbPath = path.resolve(root, argValue('--db', 'tests/.dev.sqlite'));
const reset = args.includes('--reset');

const fnUrl = pathToFileURL(path.join(root, 'functions', 'api', '[[path]].js')).href;
const fn = await import(fnUrl);

if (reset || !fs.existsSync(dbPath)) {
  for (const f of [dbPath, dbPath + '-wal', dbPath + '-shm']) {
    if (fs.existsSync(f)) fs.unlinkSync(f);
  }
}
const db = createD1(dbPath);
const schema = fs.readFileSync(path.join(root, 'schema.sql'), 'utf8');
// schema.sql 은 IF NOT EXISTS / INSERT OR IGNORE 라 매번 실행해도 안전
db._sqlite.exec(schema);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json; charset=utf-8',
  '.ico': 'image/x-icon',
};

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string') headers.set(k, v);
      let body;
      if (!['GET', 'HEAD'].includes(req.method)) {
        const chunks = [];
        for await (const c of req) chunks.push(c);
        const buf = Buffer.concat(chunks);
        if (buf.length) body = buf;
      }
      const request = new Request(url.toString(), { method: req.method, headers, body });
      const response = await fn.onRequest({
        request,
        env: { DB: db },
        params: { path: url.pathname.replace(/^\/api\/?/, '').split('/').filter(Boolean) },
      });
      res.writeHead(response.status, Object.fromEntries(response.headers.entries()));
      res.end(Buffer.from(await response.arrayBuffer()));
      return;
    }

    let rel = decodeURIComponent(url.pathname);
    if (rel.endsWith('/')) rel += 'index.html';
    const file = path.normalize(path.join(publicDir, rel));
    if (!file.startsWith(publicDir) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file)] || 'application/octet-stream',
      'Cache-Control': 'no-store',
    });
    fs.createReadStream(file).pipe(res);
  } catch (e) {
    res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: false, error: String((e && e.message) || e) }));
  }
});

server.listen(port, '127.0.0.1', () => {
  console.log(`[festival-kiosk] dev server  http://127.0.0.1:${port}`);
  console.log(`  · 주문(서브) : http://127.0.0.1:${port}/?mode=sub`);
  console.log(`  · 관리(메인) : http://127.0.0.1:${port}/?mode=admin  (초기 PIN 1234)`);
  console.log(`  · D1 파일    : ${dbPath}`);
});
