// Приёмка воркера на локальной D1 (wrangler dev): мастер установки → товар → продажа → чек → возврат →
// остаток восстановился → отчёт за день сходится → перезапуск воркера ничего не теряет; заголовки безопасности.
// Запуск: cd worker && npm test (нужен только Node и wrangler из devDependencies, сеть не нужна).

import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const WORKER = join(dirname(fileURLToPath(import.meta.url)), '..', '..'); // папка worker/
const CONFIG = join(WORKER, 'kassa', 'wrangler.jsonc');
const WRANGLER = join(WORKER, 'node_modules', '.bin', 'wrangler');
const PORT = 18000 + Math.floor(Math.random() * 1000);
const ORIGIN = `http://127.0.0.1:${PORT}`;
const API = `${ORIGIN}/api/kassa`;
const SETUP_CODE = 'test-setup-code-7f3c';
const PIN = '482915';

let dir;
let server;
// Без телеметрии и без .env из корня репозитория (wrangler dev иначе подмешивает его переменные).
const ENV = { ...process.env, WRANGLER_SEND_METRICS: 'false', CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV: 'false' };

function startWorker() {
  const child = spawn(WRANGLER, [
    'dev', '--config', CONFIG, '--persist-to', dir, '--port', String(PORT), '--ip', '127.0.0.1', '--inspector-port', '0',
    '--var', 'APP_ENV:production', '--var', `KASSA_SETUP_CODE:${SETUP_CODE}`, '--show-interactive-dev-session=false',
  ], { cwd: WORKER, detached: true, stdio: 'ignore', env: ENV });
  return child;
}

async function waitReady() {
  for (let i = 0; i < 120; i++) {
    try {
      const r = await fetch(`${API}/ping`);
      if (r.status === 401) return;
    } catch {
      // ещё запускается
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error('wrangler dev не запустился');
}

function stopWorker(child) {
  return new Promise((resolve) => {
    if (!child || child.exitCode !== null) return resolve();
    child.once('exit', () => resolve());
    try {
      process.kill(-child.pid, 'SIGTERM');
    } catch {
      resolve();
    }
  });
}

async function call(method, path, body, token) {
  const headers = { Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(API + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null, headers: res.headers };
}

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'kassa-d1-'));
  const migrate = spawnSync(WRANGLER, ['d1', 'migrations', 'apply', 'DB', '--local', '--config', CONFIG, '--persist-to', dir], {
    cwd: WORKER, encoding: 'utf8', env: { ...ENV, CI: 'true' },
  });
  assert.equal(migrate.status, 0, migrate.stderr || migrate.stdout);
  server = startWorker();
  await waitReady();
});

after(async () => {
  await stopWorker(server);
  if (dir) rmSync(dir, { recursive: true, force: true });
});

const state = {};

test('первый запуск: мастер установки с кодом, магазин «ablazov», needs_setup хранится в D1', async () => {
  let r = await call('GET', '/options');
  assert.equal(r.status, 200);
  assert.equal(r.body.needs_setup, true);
  assert.equal(r.body.setup_code_required, true);
  assert.equal(r.body.setup_ready, true);

  r = await call('POST', '/setup', { store_name: 'ablazov', owner_name: 'Владелец', pin: PIN, setup_code: 'wrong' });
  assert.equal(r.status, 422);
  assert.ok(r.body.errors.setup_code);

  r = await call('POST', '/setup', { store_name: 'ablazov', owner_name: 'Владелец', pin: '1234', setup_code: SETUP_CODE });
  assert.equal(r.status, 422, 'простой PIN отклоняется');

  r = await call('POST', '/setup', { store_name: ' ablazov ', owner_name: 'Владелец', pin: PIN, setup_code: SETUP_CODE });
  assert.equal(r.status, 201);
  assert.equal(r.body.store.name, 'ablazov');
  assert.equal(r.body.employee.role, 'owner');
  assert.match(r.body.token, /^[A-Za-z0-9]{48}$/);
  state.token = r.body.token;
  state.owner = r.body.employee.id;

  r = await call('POST', '/setup', { store_name: 'x', owner_name: 'y', pin: PIN, setup_code: SETUP_CODE });
  assert.equal(r.status, 409);

  r = await call('GET', '/options');
  assert.equal(r.body.needs_setup, false);
  assert.equal(r.body.store.name, 'ablazov');
  assert.deepEqual(r.body.employees.map((e) => e.name), ['Владелец']);
});

test('вход по PIN: неверный PIN — 422, верный — новый вход', async () => {
  let r = await call('POST', '/login', { employee_id: state.owner, pin: '000000' });
  assert.equal(r.status, 422);
  assert.equal(r.body.errors.pin[0], 'Неверный PIN');
  r = await call('POST', '/login', { employee_id: state.owner, pin: PIN });
  assert.equal(r.status, 200);
  assert.notEqual(r.body.token, state.token);
  r = await call('GET', '/ping', undefined, r.body.token);
  assert.equal(r.status, 200);
});

test('полный цикл: товар → продажа → чек → возврат → остаток восстановился → отчёт за день сходится', async () => {
  const t = state.token;
  let r = await call('POST', '/products', { name: 'Чехол iPhone 15', category: 'cases', buy_price: 40000, sell_price: 90000, min_stock: 2, stock: 10 }, t);
  assert.equal(r.status, 201);
  const product = r.body.product;
  assert.equal(product.stock, 10);
  assert.match(product.barcode, /^\d{13}$/);
  state.product = product.id;

  r = await call('POST', '/sales', { items: [{ product_id: product.id, qty: 3 }], payment: 'cash', received: 300000, client_uuid: crypto.randomUUID() }, t);
  assert.equal(r.status, 201);
  const sale = r.body.sale;
  assert.equal(sale.total, 270000);
  assert.equal(sale.change, 30000);
  assert.equal(sale.number, 1001);

  r = await call('GET', `/sales/${sale.id}`, undefined, t);
  assert.equal(r.status, 200);
  assert.equal(r.body.sale.items[0].qty, 3);
  assert.equal(r.body.sale.items[0].name, 'Чехол iPhone 15');
  const itemId = r.body.sale.items[0].id;

  r = await call('GET', `/products/${product.id}`, undefined, t);
  assert.equal(r.body.product.stock, 7);

  r = await call('POST', '/returns', { sale_id: sale.id, items: [{ sale_item_id: itemId, qty: 2 }], reason: 'Брак' }, t);
  assert.equal(r.status, 201);
  assert.equal(r.body.return.total, 180000);

  r = await call('POST', '/returns', { sale_id: sale.id, items: [{ sale_item_id: itemId, qty: 2 }], reason: 'Брак' }, t);
  assert.equal(r.status, 422, 'вернуть больше проданного нельзя');

  r = await call('GET', `/products/${product.id}`, undefined, t);
  assert.equal(r.body.product.stock, 9, 'остаток восстановился на 2 возвращённые штуки');

  r = await call('GET', '/reports?period=today', undefined, t);
  assert.equal(r.status, 200);
  const s = r.body.summary;
  assert.equal(s.gross, 270000);
  assert.equal(s.refunds, 180000);
  assert.equal(s.revenue, s.gross - s.refunds);
  assert.equal(s.checks, 1);
  assert.equal(s.units, 1);
  assert.equal(s.profit, 90000 - 40000);
  assert.equal(r.body.by_payment.reduce((a, p) => a + p.value, 0), s.revenue);
  state.revenue = s.revenue;
});

test('офлайн-продажи: повтор того же чека не дублирует продажу', async () => {
  const t = state.token;
  const u = crypto.randomUUID();
  const batch = { sales: [{ client_uuid: u, store_id: 1, sold_at: new Date().toISOString(), payment: 'card', items: [{ product_id: state.product, qty: 1, price: 90000 }] }] };
  let r = await call('POST', '/sales/sync', batch, t);
  assert.equal(r.status, 200);
  assert.equal(r.body.results[0].status, 'created');
  r = await call('POST', '/sales/sync', batch, t);
  assert.equal(r.body.results[0].status, 'replay');
  r = await call('GET', `/products/${state.product}`, undefined, t);
  assert.equal(r.body.product.stock, 8);
});

test('перезапуск воркера ничего не теряет: данные и входы — в D1', async () => {
  await stopWorker(server);
  server = startWorker();
  await waitReady();
  let r = await call('GET', `/products/${state.product}`, undefined, state.token);
  assert.equal(r.status, 200, 'вход действует после перезапуска');
  assert.equal(r.body.product.stock, 8);
  r = await call('GET', '/reports?period=today', undefined, state.token);
  assert.equal(r.body.summary.revenue, state.revenue + 90000);
  r = await call('GET', '/options');
  assert.equal(r.body.needs_setup, false);
  assert.equal(r.body.store.name, 'ablazov');
});

test('заголовки безопасности на ответах API и клиента; секретов в ответах нет', async () => {
  const api = await fetch(`${API}/options`);
  const page = await fetch(`${ORIGIN}/kassa/`);
  assert.equal(page.status, 200);
  for (const res of [api, page]) {
    assert.match(res.headers.get('content-security-policy'), /frame-ancestors/);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
  }
  assert.match(api.headers.get('content-security-policy'), /default-src 'none'/);
  assert.equal(api.headers.get('cache-control'), 'no-store, private');
  const text = await api.text();
  assert.ok(!text.includes(SETUP_CODE), 'установочный код не уходит в ответ');
  const html = await page.text();
  assert.match(html, /<script src="app\.js"><\/script>/);
  // весь код — с этого же адреса, чужих хранилищ нет (сканер — vendor/)
  assert.match(page.headers.get('content-security-policy'), /script-src 'self';/);
  assert.equal((await fetch(`${ORIGIN}/kassa/vendor/zxing-0.21.3/index.min.js`)).status, 200);

  for (const [path, status] of [['/kassa', 301], ['/', 302]]) {
    const redirect = await fetch(ORIGIN + path, { redirect: 'manual' });
    assert.equal(redirect.status, status);
    assert.equal(redirect.headers.get('location'), '/kassa/');
  }

  const missing = await call('GET', '/nope');
  assert.equal(missing.status, 404);
  assert.equal(missing.body.message, 'The route api/kassa/nope could not be found.');
});
