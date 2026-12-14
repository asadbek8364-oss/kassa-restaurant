// Приёмка демо-воркера kassa-demo (wrangler dev --env demo, своя локальная D1): страница демо получает адрес
// API демо путём без домена (сайт проксирует воркер), мастер загружает демо, вход по демо-PIN, ночное
// обновление (cron) возвращает исходный набор; боевой API на демо-воркере не отвечает.
// Запуск: cd worker && npm test (сеть не нужна).

import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const WORKER = join(dirname(fileURLToPath(import.meta.url)), '..');
const CONFIG = join(WORKER, '..', 'wrangler.toml');
const WRANGLER = join(WORKER, 'node_modules', '.bin', 'wrangler');
const PORT = 19000 + Math.floor(Math.random() * 1000);
const ORIGIN = `http://127.0.0.1:${PORT}`;
const PAGE = `${ORIGIN}/projects/demo/kassa`;
const API_PATH = '/projects/demo/kassa-api';
const API = ORIGIN + API_PATH;

let dir;
let server;
// Без телеметрии и без .env из корня репозитория (wrangler dev иначе подмешивает его переменные).
const ENV = { ...process.env, WRANGLER_SEND_METRICS: 'false', CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV: 'false' };

async function call(method, path, body, token) {
  const headers = { Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(API + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null, headers: res.headers };
}

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'kassa-demo-d1-'));
  const migrate = spawnSync(WRANGLER, ['d1', 'migrations', 'apply', 'kassa-demo', '--local', '--config', CONFIG, '--env', 'demo', '--persist-to', dir], {
    cwd: WORKER, encoding: 'utf8', env: { ...ENV, CI: 'true' },
  });
  assert.equal(migrate.status, 0, migrate.stderr || migrate.stdout);
  server = spawn(WRANGLER, [
    'dev', '--config', CONFIG, '--env', 'demo', '--persist-to', dir, '--port', String(PORT), '--ip', '127.0.0.1',
    '--test-scheduled', '--show-interactive-dev-session=false',
  ], { cwd: WORKER, detached: true, stdio: 'ignore', env: ENV });
  for (let i = 0; i < 120; i++) {
    try {
      if ((await fetch(`${API}/ping`)).status === 401) return;
    } catch {
      // ещё запускается
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error('wrangler dev --env demo не запустился');
});

after(async () => {
  if (server && server.exitCode === null) {
    await new Promise((resolve) => {
      server.once('exit', resolve);
      try {
        process.kill(-server.pid, 'SIGTERM');
      } catch {
        resolve();
      }
    });
  }
  if (dir) rmSync(dir, { recursive: true, force: true });
});

const state = {};

test('страница демо: адрес API демо подставлен путём без домена, CSP пропускает только этот скрипт', async () => {
  const res = await fetch(`${PAGE}/`);
  assert.equal(res.status, 200);
  const code = `window.KASSA_API=${JSON.stringify(API_PATH)};`;
  const html = await res.text();
  assert.ok(html.includes(`<script>${code}</script>`), 'скрипт с адресом API в <head>');
  assert.ok(!html.includes('127.0.0.1'), 'в странице нет адреса хоста воркера');
  const hash = createHash('sha256').update(code).digest('base64');
  const csp = res.headers.get('content-security-policy');
  assert.ok(csp.includes(`'sha256-${hash}'`), csp);
  assert.ok(!/unsafe-inline/.test(csp.match(/script-src[^;]*/)[0]), 'встроенные скрипты кроме этого запрещены');
  assert.equal(res.headers.get('cache-control'), 'no-cache');
  assert.equal(res.headers.get('etag'), null);

  const manifest = await (await fetch(`${PAGE}/manifest.webmanifest`)).json();
  assert.equal(manifest.id, '/projects/demo/kassa/');

  const redirect = await fetch(PAGE, { redirect: 'manual' });
  assert.equal(redirect.status, 301);
  assert.equal(redirect.headers.get('location'), '/projects/demo/kassa/');
});

test('демо-воркер не отвечает по адресу боевого API', async () => {
  const res = await fetch(`${ORIGIN}/api/kassa/options`);
  assert.equal(res.status, 404);
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
});

test('мастер демо: загрузка демо-магазинов и вход по демо-PIN', async () => {
  let r = await call('GET', '/options');
  assert.equal(r.status, 200);
  assert.equal(r.body.needs_setup, true);
  assert.equal(r.body.demo_available, true);

  r = await call('POST', '/setup', { demo: true });
  assert.equal(r.status, 201);
  assert.equal(r.body.employee.role, 'owner');

  r = await call('GET', '/options');
  assert.equal(r.body.needs_setup, false);
  assert.match(r.body.demo_hint, /1111/);
  const owner = r.body.employees.find((e) => e.role === 'owner');

  r = await call('POST', '/login', { employee_id: owner.id, pin: '1111' });
  assert.equal(r.status, 200);
  state.token = r.body.token;
  r = await call('GET', '/bootstrap', undefined, state.token);
  assert.equal(r.status, 200);
  assert.ok(r.body.products.length > 20, 'каталог демо загружен');
  state.products = r.body.products.length;
});

test('ночное обновление демо (cron) возвращает исходный набор', async () => {
  let r = await call('POST', '/data/wipe', {}, state.token);
  assert.equal(r.status, 200);
  r = await call('GET', '/bootstrap', undefined, state.token);
  assert.equal(r.body.products.length, 0);

  const cron = await fetch(`${ORIGIN}/__scheduled?cron=${encodeURIComponent('17 21 * * *')}`);
  assert.equal(cron.status, 200);

  r = await call('GET', '/bootstrap', undefined, state.token);
  assert.equal(r.status, 401, 'после обновления прежние входы сброшены');
  r = await call('GET', '/options');
  const owner = r.body.employees.find((e) => e.role === 'owner');
  r = await call('POST', '/login', { employee_id: owner.id, pin: '1111' });
  assert.equal(r.status, 200);
  r = await call('GET', '/bootstrap', undefined, r.body.token);
  assert.equal(r.body.products.length, state.products);
});
