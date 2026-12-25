// Правила кассы — перенос тестов Laravel (tests/Feature/Kassa: KassaApiTest, KassaForecastTest,
// KassaMultiStoreTest, KassaOfflineSyncTest) на воркер. Воркер работает прямо в этом процессе Node:
// локальная D1 и лимиты — через getPlatformProxy (wrangler), запросы — в его fetch(). Как в Laravel-тестах,
// магазины, сотрудники, товары и продажи «задним числом» кладутся прямо в базу, а часы можно сдвинуть.

import { after, before, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const WORKER = join(dirname(fileURLToPath(import.meta.url)), '..', '..'); // папка worker/
const CONFIG = join(WORKER, 'kassa', 'wrangler.jsonc');
const WRANGLER = join(WORKER, 'node_modules', '.bin', 'wrangler');
const TZ = 'Asia/Tashkent';

// без телеметрии и без .env из корня репозитория
process.env.WRANGLER_SEND_METRICS = 'false';
process.env.CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV = 'false';

const { getPlatformProxy } = await import('wrangler');
const { default: worker, config } = await import('../src/index.js');
const { hashPin } = await import('../../shared/pin.js');
const { isWeakPin } = await import('../src/auth.js');
const { checkDigit } = await import('../src/kassa.js');
const { fromSeries } = await import('../src/reports.js');
const { Clock, toDb, fromDb } = await import('../src/clock.js');

const TABLES = [
  'kassa_audit_items', 'kassa_audits', 'kassa_income_items', 'kassa_incomes', 'kassa_return_items', 'kassa_returns',
  'kassa_sale_items', 'kassa_sales', 'kassa_products', 'kassa_tokens', 'kassa_employees', 'kassa_stores', 'cache',
];

let dir;
let proxy;
let DB;
let env;
let token = null;
let ipNo = 0;

// ---------------------------------------------------------------- часы (travel / travelTo Laravel)

const realNow = Date.now;
let frozen = null;
const clock = () => new Clock(TZ);
const travelTo = (ms) => { frozen = ms; };
const travel = (ms) => { frozen = Date.now() + ms; };
/** Момент по стенному времени магазина: wall('2026-11-03 00:00:20'). */
const wall = (s) => {
  const [d, t = '00:00:00'] = s.split(' ');
  const [y, m, dd] = d.split('-').map(Number);
  const [h, i, sec = 0] = t.split(':').map(Number);
  return clock().fromWall(Date.UTC(y, m - 1, dd, h, i, sec));
};
/** toIso8601String() Carbon в поясе приложения (UTC). */
const iso = (ms) => new Clock('UTC', ms).iso(Math.floor(ms / 1000) * 1000);

// ---------------------------------------------------------------- запросы

/** Окружение как у phpunit: не production, без кода установки и без демо; поправки — для отдельных тестов. */
function setEnv(extra = {}) {
  env = { ...proxy.env, APP_ENV: 'testing', KASSA_SETUP_CODE: '', INSTALL_SECRET: '', KASSA_DEMO_ENABLED: 'false', ...extra };
}

async function call(method, path, body, auth = token, extra = {}) {
  const headers = { Accept: 'application/json', 'CF-Connecting-IP': `10.9.${ipNo >> 8}.${ipNo & 255}`, ...extra };
  if (auth) headers.Authorization = `Bearer ${auth}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await worker.fetch(new Request(`http://localhost/api/kassa${path}`, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body),
  }), env);
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null, cookie: res.headers.get('Set-Cookie') };
}
const get = (path, auth) => call('GET', path, undefined, auth);
const post = (path, body = {}, auth) => call('POST', path, body, auth);
const put = (path, body = {}, auth) => call('PUT', path, body, auth);
const del = (path, auth) => call('DELETE', path, undefined, auth);

const at = (obj, path) => path.split('.').reduce((o, k) => (o === null || o === undefined ? undefined : o[k]), obj);

/** Статус и значения по путям JSON (assertJsonPath). */
function expect(res, status, paths = {}) {
  assert.equal(res.status, status, JSON.stringify(res.body));
  for (const [path, value] of Object.entries(paths)) assert.deepEqual(at(res.body, path), value, path);
  return res;
}

/** 422 с ошибкой в поле (assertJsonValidationErrors). */
function invalid(res, field) {
  assert.equal(res.status, 422, JSON.stringify(res.body));
  assert.ok(res.body.errors?.[field]?.length, `нет ошибки в поле ${field}: ${JSON.stringify(res.body)}`);
  return res;
}

async function loginAs(employeeId, pin, storeId) {
  const res = expect(await post('/login', { employee_id: employeeId, pin, store_id: storeId ?? null }, null), 200);
  token = res.body.token;
  return token;
}

// ---------------------------------------------------------------- данные прямо в базе

const one = async (sql, ...args) => DB.prepare(sql).bind(...args).first();
const all = async (sql, ...args) => (await DB.prepare(sql).bind(...args).all()).results;
const run = async (sql, ...args) => DB.prepare(sql).bind(...args).run();
const count = async (table, where = '1 = 1', ...args) => (await one(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`, ...args)).n;
const stockOf = async (id) => (await one('SELECT stock FROM kassa_products WHERE id = ?', id)).stock;

/** Как RefreshDatabase: пустые таблицы и id с единицы. */
async function fresh(extraEnv) {
  await DB.batch([...TABLES.map((t) => DB.prepare(`DELETE FROM ${t}`)), DB.prepare('DELETE FROM sqlite_sequence')]);
  token = null;
  frozen = null;
  ipNo++;
  setEnv(extraEnv);
}

async function addStore(name) {
  const now = toDb(Date.now());
  const r = await run('INSERT INTO kassa_stores (name, created_at, updated_at) VALUES (?, ?, ?)', name, now, now);
  return r.meta.last_row_id;
}

const pins = new Map();
async function addEmployee(name, role, pin, storeId = null) {
  if (!pins.has(pin)) pins.set(pin, await hashPin(pin));
  const now = toDb(Date.now());
  const r = await run(
    'INSERT INTO kassa_employees (name, role, pin, active, store_id, uuid, version, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?, 1, ?, ?)',
    name, role, pins.get(pin), role === 'owner' ? null : storeId, crypto.randomUUID(), now, now,
  );
  return r.meta.last_row_id;
}

let seq = 0;
/** Товар как Product::create в тестах Laravel: префикс штрих-кода и значения по умолчанию — свои у каждого набора. */
async function addProduct(attrs, storeId, preset = 'helpers') {
  const n = ++seq;
  const base = preset === 'api'
    ? { prefix: '4780000', buy_price: 14000, sell_price: 35000, stock: 10, min_stock: 3 }
    : { prefix: '4790000', buy_price: 10000, sell_price: 25000, stock: 10, min_stock: 2 };
  const d12 = base.prefix + String(n).padStart(5, '0');
  const p = {
    name: `Товар ${n}`, category: 'cables', barcode: d12 + checkDigit(d12),
    buy_price: base.buy_price, sell_price: base.sell_price, stock: base.stock, min_stock: base.min_stock, ...attrs,
  };
  const now = toDb(Date.now());
  const r = await run(
    `INSERT INTO kassa_products (name, category, barcode, buy_price, sell_price, stock, min_stock, store_id, uuid, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    p.name, p.category, p.barcode, p.buy_price, p.sell_price, p.stock, p.min_stock, storeId, crypto.randomUUID(), now, now,
  );
  return { id: r.meta.last_row_id, store_id: storeId, ...p };
}

/** Товар, заведённый $days дней назад в 9:00 (прогнозы считают историю со дня создания). */
async function oldProduct(days, attrs, storeId) {
  const p = await addProduct(attrs, storeId);
  const c = clock();
  await run('UPDATE kassa_products SET created_at = ? WHERE id = ?', toDb(c.setTime(c.addDays(c.today(), -days), 9)), p.id);
  return p;
}

let saleNo = 5000;
/** Продажа, записанная напрямую (история для прогноза), — без списания остатка. */
async function pastSale(p, qty, atMs) {
  const ts = toDb(atMs);
  const r = await run(
    `INSERT INTO kassa_sales (number, payment, total, cost_total, change_amount, store_id, uuid, created_at, updated_at)
     VALUES (?, 'card', ?, ?, 0, ?, ?, ?, ?)`,
    ++saleNo, qty * p.sell_price, qty * p.buy_price, p.store_id, crypto.randomUUID(), ts, ts,
  );
  await run(
    'INSERT INTO kassa_sale_items (sale_id, product_id, name, qty, price, cost, store_id, uuid) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    r.meta.last_row_id, p.id, p.name, qty, p.sell_price, p.buy_price, p.store_id, crypto.randomUUID(),
  );
}

/** Ежедневный крон воркера (в демо он перезаливает демо-данные). */
const cron = () => worker.scheduled({ cron: '17 21 * * *', scheduledTime: Date.now() }, env, { waitUntil() {}, passThroughOnException() {} });

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'kassa-rules-'));
  const migrate = spawnSync(WRANGLER, ['d1', 'migrations', 'apply', 'DB', '--local', '--config', CONFIG, '--persist-to', dir], {
    cwd: WORKER, encoding: 'utf8', env: { ...process.env, CI: 'true' },
  });
  assert.equal(migrate.status, 0, migrate.stderr || migrate.stdout);
  proxy = await getPlatformProxy({ configPath: CONFIG, persist: { path: join(dir, 'v3') } });
  DB = proxy.env.DB;
  Date.now = () => frozen ?? realNow();
});

after(async () => {
  Date.now = realNow;
  await proxy?.dispose();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

// ================================================================ KassaApiTest

describe('касса: вход, продажи, возвраты, приход, ревизия, отчёты, сотрудники, установка, демо', () => {
  let store;
  let owner;
  let seller;

  beforeEach(async () => {
    await fresh();
    store = await addStore('Тестовый магазин');
    owner = await addEmployee('Бахтиёр Каримов', 'owner', '1111');
    seller = await addEmployee('Азиз Рахимов', 'seller', '2222', store);
  });

  const product = (attrs = {}) => addProduct(attrs, store, 'api');
  const sell = (items, payment = 'card', extra = {}) => post('/sales', { items, payment, ...extra });

  test('API требует входа и проверяет PIN', async () => {
    expect(await get('/bootstrap'), 401);
    expect(await post('/login', { employee_id: seller, pin: '9999' }), 422, { 'errors.pin.0': 'Неверный PIN' });
    await loginAs(seller, '2222');
    expect(await get('/bootstrap'), 200, { 'employee.name': 'Азиз Рахимов', 'store.name': 'Тестовый магазин' });
  });

  test('подбор PIN ограничен', async () => {
    for (let i = 0; i < 5; i++) expect(await post('/login', { employee_id: owner, pin: `000${i}` }), 422);
    expect(await post('/login', { employee_id: owner, pin: '1111' }), 429);
  });

  test('обычная работа магазина не блокирует вход', async () => {
    await loginAs(seller, '2222');
    for (let i = 0; i < 40; i++) expect(await get('/products'), 200);
    expect(await post('/login', { employee_id: owner, pin: '1111' }), 200);
    expect(await get('/options'), 200);
  });

  test('продажа: цены сервера, сдача, остаток уменьшается', async () => {
    const cable = await product({ sell_price: 35000, stock: 10 });
    const glass = await product({ sell_price: 39000, buy_price: 9000, stock: 4 });
    await loginAs(seller, '2222');
    const res = expect(await sell([{ product_id: cable.id, qty: 2, price: 1 }, { product_id: glass.id, qty: 1 }], 'cash', { received: 150000, customer: ' Тимур ' }), 201, {
      'sale.number': 1001, 'sale.total': 109000, 'sale.change': 41000, 'sale.customer': 'Тимур', 'sale.employee.id': seller,
    });
    assert.equal(await stockOf(cable.id), 8);
    assert.equal(await stockOf(glass.id), 3);
    assert.equal(res.body.products.find((p) => p.id === cable.id).stock, 8);
  });

  test('нельзя продать больше остатка', async () => {
    const p = await product({ stock: 1 });
    await loginAs(seller, '2222');
    invalid(await sell([{ product_id: p.id, qty: 2 }]), 'items');
    assert.equal(await stockOf(p.id), 1);
    assert.equal(await count('kassa_sales'), 0);
  });

  test('наличных меньше суммы — отказ', async () => {
    const p = await product({ sell_price: 35000 });
    await loginAs(seller, '2222');
    invalid(await sell([{ product_id: p.id, qty: 1 }], 'cash', { received: 30000 }), 'received');
    assert.equal(await stockOf(p.id), 10);
  });

  test('повтор чека с тем же client_uuid сохраняется один раз', async () => {
    const p = await product({ stock: 5 });
    await loginAs(seller, '2222');
    const uuid = crypto.randomUUID();
    const first = expect(await sell([{ product_id: p.id, qty: 1 }], 'qr', { client_uuid: uuid }), 201);
    expect(await sell([{ product_id: p.id, qty: 1 }], 'qr', { client_uuid: uuid }), 200, { replay: true, 'sale.number': first.body.sale.number });
    assert.equal(await stockOf(p.id), 4);
    assert.equal(await count('kassa_sales'), 1);
  });

  test('возврат возвращает товар и не больше купленного', async () => {
    const p = await product({ sell_price: 35000, stock: 10 });
    await loginAs(seller, '2222');
    const sale = (await sell([{ product_id: p.id, qty: 2 }])).body.sale;
    const itemId = sale.items[0].id;
    expect(await post('/returns', { sale_id: sale.id, items: [{ sale_item_id: itemId, qty: 1 }], reason: 'Брак' }), 201, {
      'return.total': 35000, 'return.sale_number': sale.number,
    });
    assert.equal(await stockOf(p.id), 9);
    invalid(await post('/returns', { sale_id: sale.id, items: [{ sale_item_id: itemId, qty: 2 }], reason: 'Брак' }), 'items');
    expect(await get(`/sales/${sale.id}`), 200, { 'sale.items.0.returned': 1, 'sale.items.0.returnable': 1, 'sale.has_refund': true });
  });

  test('приход добавляет остаток и меняет закупочную цену', async () => {
    const p = await product({ buy_price: 9000, stock: 4 });
    await loginAs(seller, '2222');
    expect(await post('/incomes', { supplier: 'Hoco Tashkent', items: [{ product_id: p.id, qty: 30, cost: 8500 }] }), 201, {
      'income.total': 255000, 'income.number': 1,
    });
    const row = await one('SELECT stock, buy_price FROM kassa_products WHERE id = ?', p.id);
    assert.deepEqual([row.stock, row.buy_price], [34, 8500]);
  });

  test('ревизия ставит остаток по пересчёту', async () => {
    const short = await product({ stock: 33, buy_price: 8000 });
    const extra = await product({ stock: 5, buy_price: 26000 });
    await loginAs(owner, '1111');
    expect(await post('/audits', { counts: [{ product_id: short.id, actual: 31 }, { product_id: extra.id, actual: 6 }] }), 201, {
      'audit.shortage_qty': 2, 'audit.shortage_sum': 16000, 'audit.surplus_qty': 1, 'audit.surplus_sum': 26000,
    });
    assert.equal(await stockOf(short.id), 31);
    assert.equal(await stockOf(extra.id), 6);
  });

  test('отчёты считаются на сервере', async () => {
    const cable = await product({ name: 'Кабель', buy_price: 14000, sell_price: 35000, stock: 20 });
    const pods = await product({ name: 'Наушники', buy_price: 90000, sell_price: 159000, stock: 5 });
    await loginAs(seller, '2222');
    const a = (await sell([{ product_id: cable.id, qty: 2 }], 'cash')).body.sale; // 70 000
    await sell([{ product_id: pods.id, qty: 1 }, { product_id: cable.id, qty: 1 }], 'card'); // 194 000
    expect(await post('/returns', { sale_id: a.id, items: [{ sale_item_id: a.items[0].id, qty: 1 }], reason: 'Передумал' }), 201);

    const report = expect(await get('/reports?period=today'), 200, {
      'summary.gross': 264000, 'summary.refunds': 35000, 'summary.revenue': 229000, 'summary.checks': 2,
      'summary.units': 3, 'summary.avg': 132000,
      // себестоимость: 3 кабеля × 14 000 + наушники 90 000 − возврат 14 000 = 118 000
      'summary.profit': 111000,
    });
    assert.equal(report.body.by_payment.find((p) => p.payment === 'cash').value, 35000);
    assert.equal(report.body.top[0].name, 'Наушники');
    assert.equal(report.body.by_seller[0].value, 229000);
    expect(await get('/dashboard'), 200, { 'today.revenue': 229000, 'recent_sales.0.total': 194000 });
  });

  test('журнал: операции от новых к старым и поиск', async () => {
    const p = await product({ name: 'Попсокет' });
    await loginAs(seller, '2222');
    const sale = (await sell([{ product_id: p.id, qty: 1 }], 'card', { customer: 'Нигора' })).body.sale;
    travel(5000);
    expect(await post('/incomes', { items: [{ product_id: p.id, qty: 3, cost: 9000 }] }), 201);
    expect(await get('/journal'), 200, { 'counts.all': 2, 'entries.0.type': 'inc', 'entries.1.type': 'sale' });
    expect(await get(`/journal?q=${encodeURIComponent('Нигора')}`), 200, { total: 1, 'entries.0.number': sale.number });
  });

  test('журнал длиннее 100 операций каждого вида', async () => {
    const p = await product();
    const at = toDb(Date.now());
    const insert = (table, cols, values) => run(
      `INSERT INTO ${table} (${cols}, number, store_id, uuid, created_at, updated_at)
       SELECT ${values}, value, ?1, lower(hex(randomblob(16))), ?2, ?2 FROM json_each(?3)`,
      store, at, JSON.stringify(Array.from({ length: 110 }, (_, i) => i + 1)),
    );
    await insert('kassa_sales', 'payment, total, cost_total', "'card', 1000, 500");
    await insert('kassa_returns', 'sale_id, payment, reason, total, cost_total', "value, 'card', 'Брак', 1000, 500");
    await insert('kassa_incomes', 'total', '700');
    await insert('kassa_audits', 'employee_id', 'NULL');
    await run("INSERT INTO kassa_income_items (income_id, product_id, name, qty, cost, store_id) SELECT id, ?, 'Товар', 7, 100, store_id FROM kassa_incomes", p.id);
    await run("INSERT INTO kassa_audit_items (audit_id, product_id, name, expected, actual, cost, store_id) SELECT id, ?, 'Товар', 10, 8, 500, store_id FROM kassa_audits", p.id);
    await loginAs(owner, '1111');
    for (const type of ['sale', 'ret', 'inc', 'aud']) {
      const { entries } = expect(await get(`/journal?type=${type}&limit=160`), 200, { total: 110, 'counts.all': 440 }).body;
      assert.equal(entries.length, 110);
      const last = entries.at(-1);
      assert.deepEqual([last.number, last.sale_number ?? last.units ?? last.shortage_qty ?? last.total], [1, { sale: 1000, ret: 1, inc: 7, aud: 2 }[type]]);
    }
    assert.equal(expect(await get('/journal?limit=160'), 200).body.entries.length, 160);
  });

  test('продавец не управляет сотрудниками, магазином и не удаляет товары', async () => {
    const p = await product();
    await loginAs(seller, '2222');
    expect(await del(`/products/${p.id}`), 403);
    expect(await post('/employees', { name: 'Новый', role: 'seller', pin: '7391' }), 403);
    expect(await put('/store', { name: 'Чужой' }), 403);
    expect(await post('/data/wipe'), 403);

    await loginAs(owner, '1111');
    invalid(await post('/employees', { name: 'Мадина Алиева', role: 'seller', pin: '5555' }), 'pin');
    expect(await post('/employees', { name: 'Мадина Алиева', role: 'seller', pin: '7391' }), 201);
    expect(await del(`/products/${p.id}`), 200);
  });

  test('отключённый сотрудник сразу теряет доступ', async () => {
    const sellerToken = (await post('/login', { employee_id: seller, pin: '2222' })).body.token;
    await loginAs(owner, '1111');
    expect(await post(`/employees/${seller}/toggle`), 200, { 'employee.active': false });
    expect(await get('/bootstrap', sellerToken), 401);
  });

  test('новый PIN или роль закрывает прежние входы сотрудника, кроме текущего', async () => {
    const enter = async (id, pin) => (await post('/login', { employee_id: id, pin }, null)).body.token;
    const phones = [await enter(seller, '2222'), await enter(seller, '2222')];
    const laptop = await enter(owner, '1111');
    await loginAs(owner, '1111');

    expect(await put(`/employees/${seller}`, { name: 'Азиз Р.', role: 'seller' }), 200);
    expect(await get('/ping', phones[0]), 200); // имя входов не касается
    expect(await put(`/employees/${seller}`, { name: 'Азиз Р.', role: 'seller', pin: '7391' }), 200);
    for (const t of phones) expect(await get('/ping', t), 401);

    const again = await enter(seller, '7391');
    expect(await put(`/employees/${seller}`, { name: 'Азиз Р.', role: 'admin' }), 200);
    expect(await get('/ping', again), 401);

    expect(await put(`/employees/${owner}`, { name: 'Бахтиёр Каримов', role: 'owner', pin: '8264' }), 200);
    expect(await get('/ping'), 200); // владелец сменил свой PIN и остался в кассе
    expect(await get('/ping', laptop), 401);
  });

  test('чек, возврат, приход и ревизия больше чем на 100 товаров', async () => {
    const ids = [];
    for (let i = 0; i < 150; i++) ids.push((await product({ stock: 10, sell_price: 1000, buy_price: 500 })).id);
    await loginAs(owner, '1111');
    const sale = expect(await sell(ids.slice(0, 100).map((id) => ({ product_id: id, qty: 1 }))), 201, { 'sale.total': 100000 }).body.sale;
    expect(await post('/returns', { sale_id: sale.id, items: sale.items.map((i) => ({ sale_item_id: i.id, qty: 1 })), reason: 'Брак' }), 201, { 'return.total': 100000 });
    expect(await post('/incomes', { items: ids.map((id) => ({ product_id: id, qty: 2, cost: 500 })) }), 201, { 'income.total': 150000 });
    expect(await post('/audits', { counts: ids.map((id) => ({ product_id: id, actual: 11 })) }), 201, { 'audit.shortage_qty': 150 });
    assert.equal(await count('kassa_products', 'stock = 11'), 150);
  });

  test('товару нужен верный уникальный EAN-13, начальный остаток — это приход', async () => {
    const existing = await product();
    await loginAs(seller, '2222');
    const base = { name: 'Чехол iPhone 16', category: 'cases', buy_price: 40000, sell_price: 95000, min_stock: 3 };
    invalid(await post('/products', { ...base, barcode: '4780000000001' }), 'barcode');
    invalid(await post('/products', { ...base, barcode: existing.barcode }), 'barcode');
    const res = expect(await post('/products', { ...base, stock: 12 }), 201, { 'product.stock': 12 });
    assert.match(res.body.product.barcode, /^200\d{10}$/);
    expect(await get('/incomes'), 200, { 'incomes.0.supplier': 'Начальный остаток', 'incomes.0.units': 12 });
  });

  test('первая настройка создаёт владельца один раз', async () => {
    await run('DELETE FROM kassa_employees');
    expect(await get('/options'), 200, { needs_setup: true });
    const res = expect(await post('/setup', { store_name: 'Smart Case', owner_name: 'Ойбек', pin: '5728' }), 201, { 'employee.role': 'owner' });
    expect(await get('/bootstrap', res.body.token), 200, { 'store.name': 'Smart Case' });
    expect(await post('/setup', { store_name: 'X', owner_name: 'Y', pin: '9184' }), 409);
  });

  test('открытая страница не создаёт магазин — его создаёт первая настройка', async () => {
    await run('DELETE FROM kassa_employees');
    await run('DELETE FROM kassa_stores');
    expect(await get('/options'), 200, { needs_setup: true, 'store.id': null, 'store.name': 'Мой магазин', stores: [], employees: [] });
    assert.equal(await count('kassa_stores'), 0);
    expect(await post('/setup', { store_name: ' Smart Case ', owner_name: 'Ойбек', pin: '5728' }), 201, { 'store.name': 'Smart Case' });
    assert.equal(await count('kassa_stores'), 1);
    expect(await get('/options'), 200, { needs_setup: false, 'store.name': 'Smart Case' });
  });

  test('пути страниц и API: пустые значения — по умолчанию', () => {
    for (const env of [{}, { KASSA_BASE: '', KASSA_API_BASE: '/' }]) {
      assert.deepEqual([config(env).base, config(env).apiBase], ['/kassa', '/api/kassa']);
    }
    assert.equal(config({ KASSA_BASE: 'projects/kassa/' }).base, '/projects/kassa');
  });

  test('первая настройка не принимает простые PIN', async () => {
    await run('DELETE FROM kassa_employees');
    for (const pin of ['1111', '1234', '987654', '2580', '12']) {
      invalid(await post('/setup', { store_name: 'Smart Case', owner_name: 'Ойбек', pin }), 'pin');
    }
    assert.equal(await count('kassa_employees'), 0);
    for (const weak of ['0000', '4321', '0123', '1212', '777777']) assert.equal(isWeakPin(weak), true, weak);
    for (const ok of ['5728', '1357', '904162', '2468']) assert.equal(isWeakPin(ok), false, ok);
  });

  test('на рабочем сервере без кода установки мастер закрыт', async () => {
    await run('DELETE FROM kassa_employees');
    setEnv({ APP_ENV: 'production' });
    expect(await get('/options'), 200, { setup_code_required: true, setup_ready: false, demo_available: false });
    expect(await post('/setup', { store_name: 'Smart Case', owner_name: 'Ойбек', pin: '5728' }), 403);
    assert.equal(await count('kassa_employees'), 0);
  });

  test('на рабочем сервере нужен верный код установки', async () => {
    await run('DELETE FROM kassa_employees');
    setEnv({ APP_ENV: 'production', KASSA_SETUP_CODE: 'k7Q2-9xPa' });
    const data = { store_name: 'Smart Case', owner_name: 'Ойбек', pin: '5728' };
    expect(await get('/options'), 200, { setup_ready: true });
    invalid(await post('/setup', { ...data, setup_code: 'guess' }), 'setup_code');
    expect(await post('/setup', { ...data, setup_code: 'k7Q2-9xPa' }), 201, { 'employee.name': 'Ойбек' });
  });

  test('демо выключено по умолчанию и никогда не работает на рабочем сервере', async () => {
    await loginAs(owner, '1111');
    expect(await post('/data/demo'), 404);
    expect(await post('/data/wipe'), 404);
    expect(await get('/bootstrap'), 200, { 'features.demo': false });

    await run('DELETE FROM kassa_employees');
    expect(await post('/setup', { demo: true }), 404);
    assert.equal(await count('kassa_products'), 0);

    // демо включено, но сервер рабочий: крон демо не заливает
    setEnv({ APP_ENV: 'production', KASSA_DEMO_ENABLED: 'true' });
    await cron();
    assert.equal(await count('kassa_products'), 0);
    assert.equal(await count('kassa_employees'), 0);
  });

  test('демо-продажи не бывают в будущем даже сразу после полуночи', async () => {
    setEnv({ KASSA_DEMO_ENABLED: 'true' });
    travelTo(wall('2026-11-03 00:00:20'));
    await cron();
    const first = (await one('SELECT id FROM kassa_stores ORDER BY id LIMIT 1')).id;
    assert.equal(await count('kassa_sales', 'created_at > ?', toDb(Date.now())), 0);
    assert.equal(await count('kassa_sales', 'store_id = ? AND created_at >= ?', first, toDb(clock().today())), 8);
  });

  test('демо-набор загружается с сегодняшними продажами', async () => {
    setEnv({ KASSA_DEMO_ENABLED: 'true' });
    await cron();
    const first = (await one('SELECT id FROM kassa_stores ORDER BY id LIMIT 1')).id;
    assert.equal(await count('kassa_products', 'store_id = ?', first), 50);
    assert.equal(await count('kassa_stores'), 2);
    const demoOwner = (await one("SELECT id FROM kassa_employees WHERE role = 'owner' ORDER BY id LIMIT 1")).id;
    await loginAs(demoOwner, '1111');

    const dashboard = expect(await get('/dashboard'), 200, { 'today.checks': 8, 'forecast.dead_count': 2 });
    assert.equal(dashboard.body.low_stock.length, 6);
    assert.ok(dashboard.body.forecast.running_out_count > 0);
    expect(await get('/reports?period=month'), 200, { 'series.unit': 'day' });

    const stores = expect(await get('/stores'), 200, { 'stores.1.summary.checks': 4, 'total.checks': 12 });
    assert.deepEqual(stores.body.stores.map((s) => s.name), ['Mobi Aksessuar', 'Mobi Aksessuar Chilonzor']);
  });
});

// ================================================================ PinGuardTest

describe('касса: перебор PIN останавливается, но не закрывает вход сотруднику', () => {
  let owner;

  beforeEach(async () => {
    await fresh();
    await addStore('Магазин');
    owner = await addEmployee('Владелец', 'owner', '5728');
  });

  const enter = (pin, ip, cookie) => call('POST', '/login', { employee_id: owner, pin }, null, { 'CF-Connecting-IP': ip, ...(cookie ? { Cookie: cookie } : {}) });
  const device = (res) => /^kassa_device=[A-Za-z0-9]{40}/.exec(res.cookie)[0];

  test('чужие ошибки не закрывают вход с другого адреса', async () => {
    for (let i = 0; i < 5; i++) expect(await enter(`000${i}`, '10.0.0.1'), 422);
    const locked = expect(await enter('5728', '10.0.0.1'), 429);
    assert.match(locked.body.message, /^Слишком много попыток\. Попробуйте через (900|89\d) сек\.$/);
    expect(await enter('5728', '10.0.0.2'), 200);
    travel(901000);
    expect(await enter('5728', '10.0.0.1'), 200);
  });

  test('знакомое устройство входит, даже если PIN подбирают с его адреса', async () => {
    const cookie = device(expect(await enter('5728', '10.0.0.1'), 200));
    for (let i = 0; i < 5; i++) expect(await enter(`000${i}`, '10.0.0.1'), 422);
    expect(await enter('5728', '10.0.0.1'), 429);
    expect(await enter('5728', '10.0.0.1', cookie), 200);
    // на самом устройстве свой предел
    for (let i = 0; i < 5; i++) expect(await enter(`000${i}`, '10.0.0.1', cookie), 422);
    expect(await enter('5728', '10.0.0.1', cookie), 429);
    // выдуманное устройство — не знакомое
    expect(await enter('5728', '10.0.0.1', `kassa_device=${'x'.repeat(40)}`), 429);
  });

  test('перебор с многих адресов останавливает общий предел, знакомых устройств он не касается', async () => {
    const cookie = device(expect(await enter('5728', '10.0.0.1'), 200));
    for (let i = 0; i < 30; i++) expect(await enter(String(1000 + i), `10.0.1.${i}`), 422);
    expect(await enter('5728', '10.0.0.9'), 429);
    expect(await enter('5728', '10.0.0.1', cookie), 200);
    travel(3601000);
    expect(await enter('5728', '10.0.0.9'), 200);
  });

  test('верный PIN предела не расходует, одновременные попытки его не обходят', async () => {
    for (let i = 0; i < 32; i++) expect(await enter('5728', `10.0.2.${i}`), 200);
    const tries = await Promise.all(Array.from({ length: 20 }, (_, i) => enter(String(1000 + i), '10.0.0.3')));
    assert.deepEqual([422, 429].map((s) => tries.filter((r) => r.status === s).length), [5, 15]);
  });

  test('cookie устройства действует только для API; лимит входов у знакомого устройства свой', async () => {
    const keys = [];
    setEnv({ LIMIT_LOGIN: { limit: async ({ key }) => ({ success: keys.push(key) > 0 }) } });
    const first = expect(await enter('5728', '10.0.0.1'), 200);
    assert.match(first.cookie, /^kassa_device=[A-Za-z0-9]{40}; Max-Age=15552000; Path=\/api\/kassa; HttpOnly; SameSite=Strict$/);
    expect(await enter('5728', '10.0.0.1'), 200);
    expect(await enter('5728', '10.0.0.1', device(first)), 200);
    assert.equal(keys[0], keys[1]);
    assert.notEqual(keys[0], keys[2]);
  });
});

// ================================================================ KassaForecastTest

describe('касса: прогнозы — скользящее среднее и тренд, «хватит на N дней», к заказу, залежавшиеся товары', () => {
  let store;
  let owner;

  beforeEach(async () => {
    await fresh();
    store = await addStore('Тестовый магазин');
    owner = await addEmployee('Владелец', 'owner', '5728');
  });

  const near = (actual, expected, label) => assert.ok(Math.abs(actual - expected) < 1e-9, `${label}: ${actual} ≠ ${expected}`);
  const range = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => from + i);

  /** Продажи по perDay штук в каждый из последних days полных дней. */
  async function dailySales(p, perDay, days = 28) {
    const c = clock();
    for (let d = 1; d <= days; d++) await pastSale(p, perDay, c.setTime(c.addDays(c.today(), -d), 12));
  }

  test('скользящее среднее без тренда', () => {
    const f = fromSeries(Array(28).fill(2));
    assert.equal(f.days, 28);
    near(f.avg, 2, 'avg');
    near(f.avg_7, 2, 'avg_7');
    near(f.slope, 0, 'slope');
    assert.equal(f.trend_pct, 0);
    near(f.rate, 2, 'rate');

    const empty = fromSeries([]);
    assert.equal(empty.days, 0);
    assert.equal(empty.rate, 0);
    assert.equal(empty.trend_pct, null);
  });

  test('тренд продлевает линию наименьших квадратов до середины горизонта', () => {
    // y = 10 + 0,1·t: среднее 11,35, наклон 0,1 → +0,1 × (28 + 14) / 2 = +2,1
    const f = fromSeries(range(0, 27).map((t) => 10 + 0.1 * t));
    near(f.avg, 11.35, 'avg');
    near(f.slope, 0.1, 'slope');
    near(f.rate, 13.45, 'rate');
    assert.equal(f.trend_pct, 6); // 0,1 × 7 / 11,35 = 6 % в неделю

    // спад: 4 − 0,1·t → поправка −2,1 ограничена половиной среднего (2,65 / 2)
    near(fromSeries(range(0, 27).map((t) => 4 - 0.1 * t)).rate, 2.65 / 2, 'down');

    // резкий рост: y = t → поправка 21 ограничена +50 % от среднего 13,5
    const up = fromSeries(range(0, 27));
    near(up.rate, 13.5 * 1.5, 'up');
    assert.equal(up.trend_pct, 52);
  });

  test('короткая история — простое среднее без тренда', () => {
    const f = fromSeries([1, 3, 2, 4, 5]);
    assert.equal(f.days, 5);
    near(f.rate, 3, 'rate');
    near(f.avg_7, 3, 'avg_7');
    assert.equal(f.trend_pct, null);
  });

  test('заканчивающиеся товары: на сколько дней хватит и сколько заказать', async () => {
    const p = await oldProduct(40, { name: 'Стекло', stock: 6, min_stock: 2, buy_price: 8000 }, store);
    const q = await oldProduct(40, { name: 'Кабель', stock: 0, min_stock: 2 }, store);
    const r = await oldProduct(40, { name: 'Чехол', stock: 100 }, store);
    const n = await oldProduct(3, { name: 'Новинка', stock: 3, min_stock: 0 }, store);
    await dailySales(p, 2);
    await dailySales(q, 1);
    await dailySales(r, 1);
    await dailySales(n, 2, 3);
    // сегодняшний неполный день в прогноз не входит
    await pastSale(p, 9, clock().today());

    await loginAs(owner, '5728');
    const res = expect(await get('/forecasts?threshold=7'), 200, { history_days: 28, horizon_days: 14 });
    const rows = Object.fromEntries(res.body.running_out.map((x) => [x.name, x]));
    assert.deepEqual(res.body.running_out.map((x) => x.name), ['Кабель', 'Новинка', 'Стекло']); // по сроку: 0, 1, 3 дня
    assert.equal(rows['Стекло'].per_day, 2);
    assert.equal(rows['Стекло'].days_left, 3);
    const c = clock();
    assert.equal(rows['Стекло'].runs_out_on, c.date(c.addDays(c.today(), 3)));
    assert.equal(rows['Стекло'].order_qty, 24); // 2 × 14 + 2 − 6
    assert.equal(rows['Стекло'].order_sum, 24 * 8000);
    assert.equal(rows['Кабель'].days_left, 0);
    assert.equal(rows['Кабель'].order_qty, 16); // 1 × 14 + 2 − 0
    assert.equal(rows['Новинка'].history_days, 3); // история — со дня создания
    assert.equal(rows['Новинка'].trend_pct, null);
    assert.equal(rows['Новинка'].days_left, 1);
    expect(res, 200, { 'totals.running_out': 3, 'totals.order_units': 24 + 16 + 25 }); // новинка: 2 × 14 + 0 − 3

    const short = expect(await get('/forecasts?threshold=3'), 200);
    assert.deepEqual(short.body.running_out.map((x) => x.name), ['Кабель', 'Новинка']);
    invalid(await get('/forecasts?threshold=5'), 'threshold');
  });

  test('залежавшиеся товары и замороженная закупочная сумма', async () => {
    const never = await oldProduct(40, { name: 'Не продавался', stock: 5, buy_price: 12000 }, store);
    const long = await oldProduct(80, { name: 'Давно продавался', stock: 2, buy_price: 30000 }, store);
    const c = clock();
    await pastSale(long, 1, c.setTime(c.addDays(c.today(), -35), 15));
    const freshOne = await oldProduct(5, { name: 'Новый', stock: 9 }, store);
    const empty = await oldProduct(40, { name: 'Закончился', stock: 0 }, store);
    const selling = await oldProduct(40, { name: 'Продаётся', stock: 4 }, store);
    await pastSale(selling, 1, c.setTime(c.addDays(c.today(), -10), 15));
    const other = await addStore('Другой магазин');
    await oldProduct(90, { name: 'Чужой залежавшийся', stock: 50 }, other);

    await loginAs(owner, '5728', store);
    const res = expect(await get('/forecasts'), 200, { dead_days: 30 });
    const dead = Object.fromEntries(res.body.dead.map((x) => [x.name, x]));
    assert.deepEqual(res.body.dead.map((x) => x.name), ['Давно продавался', 'Не продавался']); // по замороженной сумме
    assert.equal(dead['Не продавался'].idle_days, 40);
    assert.equal(dead['Не продавался'].last_sale_at, null);
    assert.equal(dead['Не продавался'].frozen, 60000);
    assert.equal(dead['Давно продавался'].idle_days, 35);
    assert.notEqual(dead['Давно продавался'].last_sale_at, null);
    expect(res, 200, { 'totals.dead': 2, 'totals.dead_units': 7, 'totals.dead_frozen': 60000 + 60000 });
    assert.equal(never.store_id, store);

    expect(await get('/forecasts?dead_days=60'), 200, { 'totals.dead': 0 });
    const ids = res.body.dead.map((x) => x.product_id);
    assert.ok(!ids.includes(freshOne.id) && !ids.includes(empty.id));
  });

  test('виджет на главной и карточка товара показывают прогноз', async () => {
    const p = await oldProduct(40, { name: 'Стекло', stock: 6, min_stock: 2 }, store);
    await dailySales(p, 2);
    await oldProduct(40, { name: 'Залежался', stock: 3, buy_price: 20000 }, store);

    await loginAs(owner, '5728');
    expect(await get('/dashboard'), 200, {
      'forecast.threshold': 7, 'forecast.running_out_count': 1, 'forecast.running_out.0.name': 'Стекло',
      'forecast.running_out.0.days_left': 3, 'forecast.dead_count': 1, 'forecast.dead_frozen': 60000,
    });
    expect(await get(`/products/${p.id}`), 200, {
      'forecast.history_days': 28, 'forecast.trend_pct': 0, 'forecast.days_left': 3, 'forecast.forecast_qty': 28, 'forecast.order_qty': 24,
    });
  });
});

// ================================================================ KassaMultiStoreTest

describe('касса: несколько магазинов — создание, переключение, изоляция данных, сводка владельца', () => {
  let a;
  let b;
  let owner;
  let sellerA;
  let sellerB;

  beforeEach(async () => {
    await fresh();
    a = await addStore('Юнусабад');
    b = await addStore('Чиланзар');
    owner = await addEmployee('Владелец', 'owner', '5728');
    sellerA = await addEmployee('Азиз', 'seller', '2846', a);
    sellerB = await addEmployee('Мадина', 'seller', '3957', b);
  });

  test('владелец создаёт магазин и переключается на него', async () => {
    await loginAs(owner, '5728', a);
    const boot = expect(await get('/bootstrap'), 200, { 'store.id': a });
    assert.equal(boot.body.stores.length, 2);

    invalid(await post('/stores', { name: 'юнусабад' }), 'name');
    const id = expect(await post('/stores', { name: 'Сергели', address: 'ул. Янги Сергели, 5' }), 201, { 'store.name': 'Сергели' }).body.store.id;

    expect(await post(`/stores/${id}/switch`), 200, { 'store.id': id });
    const after = expect(await get('/bootstrap'), 200, { 'store.name': 'Сергели' });
    assert.equal(after.body.products.length, 0);
    assert.equal(after.body.stores.length, 3);
    // в новом магазине — только владелец, продавцов других магазинов не видно
    assert.deepEqual((await get('/employees')).body.employees.map((e) => e.id), [owner]);
  });

  test('товары и документы магазинов изолированы', async () => {
    const pa = await addProduct({ name: 'Кабель А', stock: 5 }, a);
    const pb = await addProduct({ name: 'Кабель Б', barcode: pa.barcode, stock: 7 }, b);

    await loginAs(sellerA, '2846');
    assert.deepEqual((await get('/products')).body.products.map((p) => p.name), ['Кабель А']);
    expect(await get(`/products/${pb.id}`), 404);
    expect(await put(`/products/${pb.id}`, { name: 'Чужой', category: 'cables', buy_price: 1, sell_price: 2, min_stock: 0 }), 404);
    // чужой товар нельзя продать: для этого магазина его нет
    invalid(await post('/sales', { items: [{ product_id: pb.id, qty: 1 }], payment: 'card' }), 'items');
    const saleA = expect(await post('/sales', { items: [{ product_id: pa.id, qty: 2 }], payment: 'card' }), 201, { 'sale.number': 1001 }).body.sale;

    await loginAs(sellerB, '3957');
    expect(await get(`/sales/${saleA.id}`), 404);
    assert.equal(expect(await get('/sales'), 200).body.sales.length, 0);
    expect(await get('/journal'), 200, { 'counts.all': 0 });
    expect(await get('/dashboard'), 200, { 'today.checks': 0 });
    invalid(await post('/returns', { sale_id: saleA.id, items: [{ sale_item_id: saleA.items[0].id, qty: 1 }], reason: 'Брак' }), 'sale_id');
    // своя нумерация чеков в каждом магазине
    expect(await post('/sales', { items: [{ product_id: pb.id, qty: 1 }], payment: 'qr' }), 201, { 'sale.number': 1001 });
    expect(await post('/incomes', { items: [{ product_id: pb.id, qty: 3, cost: 9000 }] }), 201, { 'income.number': 1 });

    assert.equal(await stockOf(pa.id), 3);
    assert.equal(await stockOf(pb.id), 9);
    assert.equal(await count('kassa_sales'), 2);
  });

  test('чек с client_uuid из другого магазина — отдельный чек', async () => {
    const pa = await addProduct({ stock: 5 }, a);
    const pb = await addProduct({ stock: 5 }, b);
    const [online, offline] = [crypto.randomUUID(), crypto.randomUUID()];
    const sell = (p, uuid) => post('/sales', { items: [{ product_id: p.id, qty: 1 }], payment: 'card', client_uuid: uuid });
    const sync = (p, uuid) => post('/sales/sync', { sales: [{ client_uuid: uuid, store_id: p.store_id, payment: 'card', items: [{ product_id: p.id, qty: 1 }] }] });

    await loginAs(sellerA, '2846');
    expect(await sell(pa, online), 201);
    expect(await sync(pa, offline), 200, { 'results.0.status': 'created' });
    await loginAs(sellerB, '3957');
    expect(await sell(pb, online), 201, { replay: false, 'sale.number': 1001 });
    const res = expect(await sync(pb, offline), 200, { 'results.0.status': 'created' });
    assert.equal(await count('kassa_sales', 'store_id = ? AND id = ?', b, res.body.results[0].sale.id), 1);
    expect(await sync(pb, offline), 200, { 'results.0.status': 'replay' });
    assert.deepEqual([await stockOf(pa.id), await stockOf(pb.id)], [3, 3]);
  });

  test('модели из маршрута ищутся в магазине токена', async () => {
    const pa = await addProduct({ name: 'Товар А' }, a);
    const pb = await addProduct({ name: 'Товар Б' }, b);
    const tokenA = await loginAs(sellerA, '2846');
    const tokenB = await loginAs(sellerB, '3957');

    expect(await get(`/products/${pb.id}`, tokenB), 200, { 'product.name': 'Товар Б' });
    expect(await get(`/products/${pa.id}`, tokenB), 404);
    expect(await get(`/products/${pa.id}`, tokenA), 200, { 'product.name': 'Товар А' });
    expect(await get(`/products/${pb.id}`, tokenA), 404);
  });

  test('продавец всегда работает в своём магазине и не управляет магазинами', async () => {
    await addProduct({ name: 'Только в Б' }, b);
    expect(await post('/login', { employee_id: sellerB, pin: '3957', store_id: a }), 200, { 'store.id': b });
    await loginAs(sellerB, '3957', a);
    const boot = expect(await get('/bootstrap'), 200, { 'store.id': b, 'products.0.name': 'Только в Б' });
    assert.equal(boot.body.stores.length, 1);

    expect(await get('/stores'), 403);
    expect(await post('/stores', { name: 'Мой' }), 403);
    expect(await post(`/stores/${a}/switch`), 403);
    assert.equal((await one('SELECT store_id FROM kassa_tokens ORDER BY id DESC LIMIT 1')).store_id, b);
  });

  test('экран входа показывает сотрудников выбранного магазина', async () => {
    const names = (res) => res.body.employees.map((e) => e.name);
    const ra = expect(await get(`/options?store_id=${a}`), 200, { 'store.name': 'Юнусабад' });
    assert.equal(ra.body.stores.length, 2);
    assert.deepEqual(names(ra), ['Владелец', 'Азиз']);
    assert.deepEqual(names(expect(await get(`/options?store_id=${b}`), 200, { 'store.name': 'Чиланзар' })), ['Владелец', 'Мадина']);
    expect(await get('/options?store_id=999'), 200, { 'store.id': a });
  });

  test('продавцы принадлежат своему магазину, владельцы — всем', async () => {
    await loginAs(owner, '5728', b);
    const id = expect(await post('/employees', { name: 'Сардор', role: 'seller', pin: '7391' }), 201).body.employee.id;
    assert.equal((await one('SELECT store_id FROM kassa_employees WHERE id = ?', id)).store_id, b);
    assert.deepEqual((await get('/employees')).body.employees.map((e) => e.name).sort(), ['Владелец', 'Мадина', 'Сардор'].sort());
    expect(await get(`/employees/${sellerA}`), 404);

    // продавец, ставший владельцем, работает во всех магазинах
    expect(await put(`/employees/${id}`, { name: 'Сардор', role: 'owner' }), 200);
    assert.equal((await one('SELECT store_id FROM kassa_employees WHERE id = ?', id)).store_id, null);
    expect(await post(`/stores/${a}/switch`), 200);
    assert.ok((await get('/employees')).body.employees.some((e) => e.name === 'Сардор'));
  });

  test('владелец видит сводку по всем магазинам', async () => {
    const pa = await addProduct({ sell_price: 30000, buy_price: 10000, stock: 10 }, a);
    const pb = await addProduct({ sell_price: 50000, buy_price: 20000, stock: 4, min_stock: 5 }, b);
    await loginAs(sellerA, '2846');
    expect(await post('/sales', { items: [{ product_id: pa.id, qty: 2 }], payment: 'cash' }), 201);
    await loginAs(sellerB, '3957');
    expect(await post('/sales', { items: [{ product_id: pb.id, qty: 1 }], payment: 'card' }), 201);

    await loginAs(owner, '5728', a);
    expect(await get('/stores?period=today'), 200, {
      'stores.0.name': 'Юнусабад', 'stores.0.current': true, 'stores.0.summary.revenue': 60000,
      'stores.1.summary.revenue': 50000, 'stores.1.low_stock': 1,
      'total.revenue': 110000, 'total.checks': 2, 'total.profit': (60000 - 20000) + (50000 - 20000),
      'total.warehouse_cost': 8 * 10000 + 3 * 20000, 'total.stores': 2,
    });
    expect(await get('/stores?period=year'), 422);
    // сводка не сбивает текущий магазин владельца
    expect(await get('/dashboard'), 200, { 'today.revenue': 60000 });
  });

  test('очистка и настройки касаются только текущего магазина', async () => {
    const pa = await addProduct({}, a);
    await addProduct({}, b);
    setEnv({ KASSA_DEMO_ENABLED: 'true' });

    await loginAs(owner, '5728', b);
    expect(await put('/store', { name: 'Чиланзар-2' }), 200, { 'store.id': b });
    expect(await post('/data/wipe'), 200);
    assert.equal((await one('SELECT name FROM kassa_stores WHERE id = ?', b)).name, 'Чиланзар-2');
    assert.equal((await one('SELECT name FROM kassa_stores WHERE id = ?', a)).name, 'Юнусабад');
    assert.deepEqual((await all('SELECT id FROM kassa_products ORDER BY id')).map((r) => r.id), [pa.id]);
  });
});

// ================================================================ KassaOfflineSyncTest

describe('касса: чеки без связи — очередь без дублей, конфликты остатков', () => {
  let store;
  let owner;
  let seller;

  beforeEach(async () => {
    await fresh();
    store = await addStore('Тестовый магазин');
    owner = await addEmployee('Владелец', 'owner', '5728');
    seller = await addEmployee('Азиз', 'seller', '2846', store);
  });

  /** Чек в том виде, в каком его кладёт в очередь телефон. */
  const offline = (items, extra = {}) => ({
    client_uuid: crypto.randomUUID(),
    store_id: store,
    sold_at: iso(Date.now() - 30 * 60000),
    payment: 'card',
    client_total: items.reduce((s, i) => s + i.qty * (i.price ?? 0), 0),
    items,
    ...extra,
  });
  const line = (p, qty) => ({ product_id: p.id, qty, name: p.name, price: p.sell_price });
  const sync = (...sales) => post('/sales/sync', { sales });

  test('чек без связи сохраняется со временем устройства и списывает остаток', async () => {
    const p = await addProduct({ sell_price: 35000, buy_price: 14000, stock: 10 }, store);
    await loginAs(seller, '2846');
    const soldAt = Math.floor((Date.now() - 2 * 3600000) / 60000) * 60000;
    const sale = offline([line(p, 3)], { payment: 'cash', received: 110000, customer: ' Тимур ', sold_at: iso(soldAt) });

    const res = expect(await sync(sale), 200, {
      'results.0.status': 'created', 'results.0.sale.number': 1001, 'results.0.sale.total': 105000,
      'results.0.sale.offline': true, 'results.0.sale.conflict': false, 'results.0.sale.employee.id': seller,
    });
    assert.equal(res.body.products.find((x) => x.id === p.id).stock, 7);

    const saved = await one('SELECT * FROM kassa_sales LIMIT 1');
    assert.equal(await stockOf(p.id), 7);
    assert.equal(fromDb(saved.created_at), soldAt);
    assert.notEqual(saved.synced_at, null);
    assert.equal(saved.customer, 'Тимур');
    assert.equal(saved.change_amount, 5000);
    assert.equal(saved.cost_total, 42000);
    expect(await get(`/sales/${saved.id}`), 200, { 'sale.offline': true, 'sale.client_total': 105000, 'sale.items.0.shortage': 0 });
    expect(await get('/journal'), 200, { 'entries.0.offline': true });
  });

  test('повторная отправка очереди не создаёт дублей', async () => {
    const p = await addProduct({ stock: 10 }, store);
    await loginAs(seller, '2846');
    const sale = offline([line(p, 2)]);
    // тот же чек дважды в одной пачке и ещё раз позже (ответ сервера потерялся)
    expect(await sync(sale, sale), 200, { 'results.0.status': 'created', 'results.1.status': 'replay' });
    expect(await sync(sale), 200, { 'results.0.status': 'replay', 'results.0.sale.number': 1001 });
    assert.equal(await count('kassa_sales'), 1);
    assert.equal(await stockOf(p.id), 8);
  });

  test('чек, дошедший до сервера онлайн, очередь не повторяет', async () => {
    const p = await addProduct({ stock: 5 }, store);
    await loginAs(seller, '2846');
    const sale = offline([line(p, 1)]);
    // телефон отправил чек, сервер сохранил его, но ответ не дошёл — чек остался в очереди
    expect(await post('/sales', { client_uuid: sale.client_uuid, items: [{ product_id: p.id, qty: 1 }], payment: 'card' }), 201);
    expect(await sync(sale), 200, { 'results.0.status': 'replay' });
    assert.equal(await count('kassa_sales'), 1);
    assert.equal(await stockOf(p.id), 4);
  });

  test('конфликт остатка: чек принимается, остаток не ниже нуля, нехватка записывается', async () => {
    const p = await addProduct({ name: 'Стекло', sell_price: 39000, stock: 1 }, store);
    const other = await addProduct({ stock: 4 }, store);
    await loginAs(seller, '2846');

    const res = expect(await sync(offline([line(p, 3), line(other, 1)])), 200, {
      'results.0.status': 'created', 'results.0.sale.conflict': true, 'results.0.sale.shortage_units': 2,
      'results.0.sale.total': 3 * 39000 + 25000,
    });
    assert.equal(await stockOf(p.id), 0);
    assert.equal(await stockOf(other.id), 3);
    const item = await one('SELECT qty, shortage FROM kassa_sale_items WHERE product_id = ?', p.id);
    assert.deepEqual([item.qty, item.shortage], [3, 2]);
    expect(await get(`/sales/${res.body.results[0].sale.id}`), 200, { 'sale.conflict': true, 'sale.items.0.shortage': 2 });
    // продажа учтена полностью: деньги и штуки
    expect(await get('/reports?period=today'), 200, { 'summary.units': 4, 'summary.revenue': 3 * 39000 + 25000 });
    expect(await get('/journal'), 200, { 'entries.0.conflict': true });
  });

  test('два устройства продали последний товар без связи — записаны оба чека', async () => {
    const p = await addProduct({ stock: 1 }, store);
    const tokenA = await loginAs(seller, '2846');
    const tokenB = (await post('/login', { employee_id: owner, pin: '5728' })).body.token;

    expect(await post('/sales/sync', { sales: [offline([line(p, 1)])] }, tokenA), 200, { 'results.0.sale.conflict': false });
    expect(await post('/sales/sync', { sales: [offline([line(p, 1)])] }, tokenB), 200, { 'results.0.status': 'created', 'results.0.sale.conflict': true });
    assert.equal(await stockOf(p.id), 0);
    assert.deepEqual((await all('SELECT number FROM kassa_sales ORDER BY id DESC')).map((r) => r.number), [1002, 1001]);
  });

  test('цена сервера важнее, сумма устройства сохраняется для сравнения', async () => {
    const p = await addProduct({ sell_price: 30000, stock: 5 }, store);
    const sale = offline([line(p, 2)]); // на устройстве цена 30 000
    await run('UPDATE kassa_products SET sell_price = 32000 WHERE id = ?', p.id); // пока чек ждал, цену подняли

    await loginAs(seller, '2846');
    expect(await sync(sale), 200, { 'results.0.sale.total': 64000, 'results.0.sale.client_total': 60000, 'results.0.sale.conflict': true });
  });

  test('товар, удалённый пока чек ждал, записывается по названию и цене с устройства', async () => {
    const p = await addProduct({ name: 'Попсокет', sell_price: 29000, stock: 3 }, store);
    const sale = offline([line(p, 2)]);
    await run('DELETE FROM kassa_products WHERE id = ?', p.id);

    await loginAs(seller, '2846');
    expect(await sync(sale), 200, { 'results.0.status': 'created', 'results.0.sale.total': 58000 });
    const item = await one('SELECT product_id, name, shortage FROM kassa_sale_items LIMIT 1');
    assert.deepEqual([item.product_id, item.name, item.shortage], [null, 'Попсокет', 2]);
  });

  test('часы устройства в будущем или слишком давно — берётся время сервера', async () => {
    const p = await addProduct({ stock: 10 }, store);
    await loginAs(seller, '2846');
    travelTo(wall('2026-11-03 15:00:00'));

    expect(await sync(
      offline([line(p, 1)], { sold_at: '2027-01-01T10:00:00+05:00' }),
      offline([line(p, 1)], { sold_at: '2026-08-01T10:00:00+05:00' }),
      offline([line(p, 1)], { sold_at: '2026-11-02T18:30:00+05:00' }),
    ), 200);
    const c = clock();
    const times = (await all('SELECT created_at FROM kassa_sales ORDER BY number')).map((r) => {
      const t = fromDb(r.created_at);
      const x = c.parts(t);
      return `${c.date(t)} ${String(x.h).padStart(2, '0')}:${String(x.i).padStart(2, '0')}`;
    });
    assert.deepEqual(times, ['2026-11-03 15:00', '2026-11-03 15:00', '2026-11-02 18:30']);
  });

  test('неверные чеки и чеки чужого магазина отклоняются по одному', async () => {
    const p = await addProduct({ stock: 10 }, store);
    const otherStore = await addStore('Другой');
    const q = await addProduct({ stock: 4 }, otherStore);
    await loginAs(seller, '2846');

    expect(await sync(
      offline([line(p, 1)], { payment: 'crypto' }),
      offline([line(q, 1)], { store_id: otherStore }),
      offline([line(p, 1)]),
    ), 200, {
      'results.0.status': 'rejected', 'results.1.status': 'rejected',
      'results.1.message': 'Чек пробит в магазине, где этот сотрудник не работает', 'results.2.status': 'created',
    });
    assert.equal(await stockOf(p.id), 9);
    assert.equal(await stockOf(q.id), 4);
    expect(await post('/sales/sync', { sales: [] }), 422);
  });

  test('очередь владельца из другого магазина сохраняется в том магазине', async () => {
    const otherStore = await addStore('Чиланзар');
    const q = await addProduct({ stock: 4 }, otherStore);
    await loginAs(owner, '5728', store); // владелец уже переключился обратно

    expect(await sync(offline([line(q, 1)], { store_id: otherStore })), 200, {
      'results.0.status': 'created', 'results.0.store_id': otherStore,
      products: [], // товары другого магазина в каталог текущего не попадают
    });
    assert.equal(await stockOf(q.id), 3);
    assert.equal((await one('SELECT store_id FROM kassa_sales LIMIT 1')).store_id, otherStore);
    assert.equal(await count('kassa_sales', 'store_id = ?', store), 0); // в текущем магазине чека нет
  });

  test('отправка очереди требует входа', async () => {
    expect(await post('/sales/sync', { sales: [{ client_uuid: crypto.randomUUID() }] }), 401);
    expect(await get('/ping'), 401);
    await loginAs(seller, '2846');
    expect(await get('/ping'), 200, { store_id: store });
  });
});
