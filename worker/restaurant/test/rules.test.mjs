// Правила «Ресторана», которые легко сломать незаметно: защита входа, доступ сотрудников, гонки оплаты,
// синхронизация. Перенос тестов Laravel (tests/Feature/Restaurant: AdminTest, OrderLifecycleTest,
// TerminalPaymentTest, SyncTest; tests/Feature/Kassa). Воркер работает прямо в этом процессе Node:
// локальная D1 и лимиты — через getPlatformProxy (wrangler), запросы — в его fetch().
//   cd worker && node --test restaurant/test/rules.test.mjs

import { after, before, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const WORKER = join(dirname(fileURLToPath(import.meta.url)), '..', '..'); // папка worker/
const WRANGLER = join(WORKER, 'node_modules', '.bin', 'wrangler');
const SYNC_TOKEN = `rs_${'s'.repeat(48)}`;
const SETUP_CODE = 'install-2026';

// без телеметрии и без .env из корня репозитория
process.env.WRANGLER_SEND_METRICS = 'false';
process.env.CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV = 'false';

const { getPlatformProxy } = await import('wrangler');
const { default: worker } = await import('../src/worker.js');
const { checkPin, hashPin } = await import('../../shared/pin.js');

// ---------------------------------------------------------------- два сервера: основной и онлайн

const TABLES = [
  'cache', 'kassa_tokens', 'restaurant_terminal_payments', 'restaurant_print_jobs', 'restaurant_order_items',
  'restaurant_kitchen_tickets', 'restaurant_orders', 'restaurant_dishes', 'restaurant_categories', 'restaurant_tables',
  'restaurant_settings', 'restaurant_sync_logs', 'kassa_audit_items', 'kassa_audits', 'kassa_income_items', 'kassa_incomes',
  'kassa_return_items', 'kassa_returns', 'kassa_sale_items', 'kassa_sales', 'kassa_products', 'kassa_employees', 'kassa_stores',
];

class Server {
  static async start(config, vars) {
    const s = new Server();
    s.dir = mkdtempSync(join(tmpdir(), 'restaurant-rules-'));
    const file = join(WORKER, 'restaurant', config);
    await new Promise((resolve, reject) => {
      const args = ['d1', 'migrations', 'apply', 'DB', '--local', '--config', file, '--persist-to', s.dir];
      const migrate = spawn(WRANGLER, args, { cwd: WORKER, env: { ...process.env, CI: 'true' } });
      let log = '';
      for (const out of [migrate.stdout, migrate.stderr]) out.on('data', (chunk) => { log += chunk; });
      migrate.on('close', (code) => (code ? reject(new Error(log)) : resolve()));
    });
    s.proxy = await getPlatformProxy({ configPath: file, persist: { path: join(s.dir, 'v3') } });
    s.DB = s.proxy.env.DB;
    s.env = { ...s.proxy.env, ...vars };
    return s;
  }

  async stop() {
    await this.proxy.dispose();
    rmSync(this.dir, { recursive: true, force: true });
  }

  async call(method, path, { body, token, ip = `10.9.${ipNo >> 8}.${ipNo & 255}`, headers = {}, env = {} } = {}) {
    const res = await worker.fetch(new Request(`http://localhost/api${path}`, {
      method,
      headers: {
        Accept: 'application/json', 'CF-Connecting-IP': ip, ...(token && { Authorization: `Bearer ${token}` }),
        ...(body !== undefined && { 'Content-Type': 'application/json' }), ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    }), { ...this.env, ...env });
    return { status: res.status, body: JSON.parse(await res.text()), cookie: res.headers.get('Set-Cookie'), headers: res.headers };
  }

  one = async (sql, ...args) => this.DB.prepare(sql).bind(...args).first();
  all = async (sql, ...args) => (await this.DB.prepare(sql).bind(...args).all()).results;
  run = async (sql, ...args) => (await this.DB.prepare(sql).bind(...args).run()).meta;
  count = async (table, where = '1 = 1', ...args) => (await this.one(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`, ...args)).n;
  clear = () => this.DB.batch([...TABLES.map((t) => this.DB.prepare(`DELETE FROM ${t}`)), this.DB.prepare('DELETE FROM sqlite_sequence')]);
}

let main;
let online;
let ipNo = 0;
const realFetch = globalThis.fetch;

before(async () => {
  [main, online] = await Promise.all([
    Server.start('wrangler.jsonc', { SYNC_TOKEN, KASSA_SETUP_CODE: SETUP_CODE }),
    Server.start('wrangler.online.jsonc', { SYNC_TOKEN }),
  ]);
});
after(async () => {
  globalThis.fetch = realFetch;
  await Promise.all([main?.stop(), online?.stop()]);
});

const at = (obj, path) => path.split('.').reduce((o, k) => o?.[k], obj);
/** Статус и значения по путям JSON (assertJsonPath). */
function expect(res, status, paths = {}) {
  assert.equal(res.status, status, JSON.stringify(res.body));
  for (const [path, value] of Object.entries(paths)) assert.deepEqual(at(res.body, path), value, path);
  return res.body;
}
/** 422 с ошибкой в поле (assertJsonValidationErrors). */
function invalid(res, field, message) {
  assert.equal(res.status, 422, JSON.stringify(res.body));
  assert.ok(res.body.errors?.[field]?.length, `нет ошибки в поле ${field}: ${JSON.stringify(res.body)}`);
  if (message) assert.equal(res.body.errors[field][0], message);
}

// ---------------------------------------------------------------- ресторан: сотрудники, столики, меню

const now = () => new Date().toISOString().slice(0, 19).replace('T', ' ');
const hashes = new Map();
const pinHash = async (pin) => {
  if (!hashes.has(pin)) hashes.set(pin, await hashPin(pin));
  return hashes.get(pin);
};
const PINS = { owner: '5728', admin: '6194', waiter: '2846', cashier: '9372', cook: '7391' };
const APPS = { owner: 'admin', admin: 'admin', waiter: 'waiter', cashier: 'cashier', cook: 'kitchen' };
let r; // id ресторана, столиков, блюд и сотрудников основного сервера

async function addEmployee(s, name, role, pin, storeId) {
  return (await s.run(
    'INSERT INTO kassa_employees (name, role, pin, active, store_id, uuid, version, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?, 1, ?, ?)',
    name, role, await pinHash(pin), role === 'owner' ? null : storeId, crypto.randomUUID(), now(), now(),
  )).last_row_id;
}
async function addProduct(s, storeId, n, extra = {}) {
  const p = { name: `Товар ${n}`, barcode: `barcode-${n}`, buy_price: 1000, sell_price: 3000, stock: 10, ...extra };
  const { last_row_id: id } = await s.run(
    `INSERT INTO kassa_products (name, category, barcode, buy_price, sell_price, stock, min_stock, store_id, uuid, created_at, updated_at)
     VALUES (?, 'accessories', ?, ?, ?, ?, 0, ?, ?, ?, ?)`,
    p.name, p.barcode, p.buy_price, p.sell_price, p.stock, storeId, crypto.randomUUID(), now(), now(),
  );
  return { id, ...p };
}

async function freshRestaurant() {
  ipNo++;
  globalThis.fetch = realFetch;
  await Promise.all([main.clear(), online.clear()]);
  const store = (await main.run('INSERT INTO kassa_stores (name, created_at, updated_at) VALUES (?, ?, ?)', 'Навруз', now(), now())).last_row_id;
  r = { store };
  for (const [role, pin] of Object.entries(PINS)) r[role] = await addEmployee(main, `Тест ${role}`, role, pin, store);
  const insert = async (table, values) => {
    const row = { store_id: store, uuid: crypto.randomUUID(), created_at: now(), updated_at: now(), ...values };
    const cols = Object.keys(row);
    return (await main.run(`INSERT INTO ${table} (${cols}) VALUES (${cols.map(() => '?')})`, ...Object.values(row))).last_row_id;
  };
  r.t1 = await insert('restaurant_tables', { name: '1' });
  r.t2 = await insert('restaurant_tables', { name: '2' });
  const category = await insert('restaurant_categories', { name: 'Горячее' });
  r.plov = await insert('restaurant_dishes', { category_id: category, name: 'Плов', price: 45000 });
  r.tea = await insert('restaurant_dishes', { category_id: category, name: 'Чай', price: 8000 });
}

const enter = (employeeId, pin, app, extra) => main.call('POST', '/restaurant/login', { body: { employee_id: employeeId, pin, app }, ...extra });
/** Вход сотрудника по роли: токен. */
const login = async (role, pin = PINS[role]) => expect(await enter(r[role], pin, APPS[role]), 200).token;
const line = (dish, qty = 1) => ({ dish_id: dish, qty });
const openOrder = async (token, table, items) => expect(await main.call('POST', '/restaurant/waiter/orders', { token, body: { table_id: table, items } }), 201).order;
const tableState = async (token, id) => (await main.call('GET', '/restaurant/waiter/state', { token })).body.tables.find((t) => t.id === id).status;

/**
 * D1, в которой перед nth-м подходящим запросом успевает пройти другой запрос — так встречаются два экрана кассира.
 */
function race(DB, pattern, meanwhile, nth = 1) {
  const step = async (sql) => {
    if (pattern.test(sql) && --nth === 0) await meanwhile();
  };
  const wrap = (sql, stmt) => ({
    sql,
    stmt,
    bind: (...args) => wrap(sql, stmt.bind(...args)),
    all: async () => { await step(sql); return stmt.all(); },
    first: async () => { await step(sql); return stmt.first(); },
    run: async () => { await step(sql); return stmt.run(); },
  });
  return {
    prepare: (sql) => wrap(sql, DB.prepare(sql)),
    batch: async (list) => { await step(list.map((s) => s.sql).join('\n')); return DB.batch(list.map((s) => s.stmt)); },
  };
}

// ================================================================ вход

describe('ресторан: вход по PIN и лимиты запросов', () => {
  beforeEach(freshRestaurant);
  const wrong = async (n, ip, extra) => {
    for (let i = 0; i < n; i++) expect(await enter(r.waiter, `000${i % 10}`, 'waiter', { ip: ip(i), ...extra }), 422, { 'errors.pin.0': 'Неверный PIN' });
  };
  const good = (ip, extra) => enter(r.waiter, '2846', 'waiter', { ip, ...extra });
  const device = (res) => ({ headers: { Cookie: res.cookie.split(';')[0] } });

  test('чужие ошибки не закрывают вход с другого адреса, оба приложения считают их вместе', async () => {
    await wrong(5, () => '10.0.0.1');
    assert.match(expect(await good('10.0.0.1'), 429).message, /^Слишком много попыток\. Попробуйте через \d+ сек\.$/);
    expect(await good('10.0.0.2'), 200);
    for (let i = 0; i < 5; i++) await main.call('POST', '/kassa/login', { ip: '10.0.0.3', body: { employee_id: r.owner, pin: `000${i}` } });
    expect(await enter(r.owner, '5728', 'admin', { ip: '10.0.0.3' }), 429);
  });

  test('знакомое устройство входит, даже если PIN подбирают с его адреса', async () => {
    const known = device(await good('10.0.0.1'));
    await wrong(5, () => '10.0.0.1');
    expect(await good('10.0.0.1'), 429);
    expect(await good('10.0.0.1', known), 200);
  });

  test('перебор с многих адресов останавливает общий предел на сотрудника', async () => {
    const known = device(await good('10.0.0.1'));
    await wrong(30, (i) => `10.0.1.${i}`);
    expect(await good('10.0.0.9'), 429);
    expect(await good('10.0.0.9', known), 200);
  });

  test('cookie устройства — только для API, открытого токена в базе нет', async () => {
    const res = await good('10.0.0.1');
    assert.match(res.cookie, /^kassa_device=[A-Za-z0-9]{40}; Max-Age=15552000; Path=\/api; HttpOnly; SameSite=Strict$/);
    assert.equal(await main.count('kassa_tokens', 'token_hash = ?', res.body.token), 0);
  });

  test('PIN с сервера Laravel (bcrypt) подходит и остаётся bcrypt — его ждёт локальный сервер', async () => {
    const bcrypt = '$2y$04$kdGQ23AhKiuQmOLihmrTC.0MnOISum2p7xJDAs605U7ojYnXDHYYS';
    await main.run('UPDATE kassa_employees SET pin = ? WHERE id = ?', bcrypt, r.waiter);
    await login('waiter');
    assert.equal((await main.one('SELECT pin FROM kassa_employees WHERE id = ?', r.waiter)).pin, bcrypt);
  });

  test('лимиты: у каждой группы свой счётчик, превышение — 429 с понятным сообщением', async () => {
    const seen = {};
    const limit = (name, success = true) => ({ limit: async ({ key }) => { (seen[name] ??= []).push(key); return { success }; } });
    const token = await login('admin');
    const requests = {
      LIMIT_PUBLIC: [['GET', '/restaurant/options?app=admin'], ['GET', '/kassa/options']],
      LIMIT_SETUP: [['POST', '/kassa/setup', { body: {} }]],
      LIMIT_LOGIN: [['POST', '/restaurant/login', { body: { employee_id: r.admin } }], ['POST', '/kassa/login', { body: { employee_id: r.owner } }]],
      LIMIT_API: [['GET', '/restaurant/me', { token }], ['GET', '/restaurant/admin/staff', { token }]],
    };
    for (const [name, list] of Object.entries(requests)) {
      for (const [method, path, extra] of list) {
        const res = await main.call(method, path, { ...extra, env: { [name]: limit(name, false) } });
        expect(res, 429, { message: 'Слишком много запросов. Подождите минуту и повторите' });
        assert.equal(res.headers.get('Retry-After'), '60');
      }
    }
    assert.equal(new Set(seen.LIMIT_API).size, 1); // по токену сотрудника
    assert.ok(!Object.values(seen).flat().some((key) => key.includes(token)));
    // без привязок в настройках воркера лимитов нет — приложение работает
    expect(await main.call('GET', '/restaurant/me', { token, env: { LIMIT_API: undefined } }), 200);
  });
});

describe('ресторан: первая настройка', () => {
  beforeEach(async () => {
    ipNo++;
    await main.clear();
  });
  const setup = (extra = {}) => main.call('POST', '/kassa/setup', { body: { setup_code: SETUP_CODE, store_name: ' Навруз ', owner_name: 'Рустам', pin: '5728', ...extra } });

  test('открытая страница ничего не создаёт: ресторан появляется в мастере', async () => {
    for (const path of ['/restaurant/options?app=waiter', '/kassa/options', '/restaurant/options?app=admin&store_id=7']) {
      expect(await main.call('GET', path), 200, { needs_setup: true, 'store.id': null, 'store.name': 'Мой магазин', employees: [] });
    }
    invalid(await main.call('POST', '/restaurant/login', { body: { employee_id: 1, pin: '1234', app: 'admin' } }), 'pin');
    invalid(await setup({ setup_code: 'guess' }), 'setup_code');
    assert.equal(await main.count('kassa_stores'), 0);

    const { token } = expect(await setup(), 201, { 'store.name': 'Навруз', 'employee.role': 'owner' });
    expect(await main.call('GET', '/restaurant/me', { token }), 200, { 'store.name': 'Навруз' });
    expect(await main.call('GET', '/restaurant/options?app=admin'), 200, { needs_setup: false, 'employees.0.name': 'Рустам' });
    expect(await setup(), 409);
  });

  test('два мастера одновременно создают один ресторан и одного владельца', async () => {
    const statuses = (await Promise.all([setup(), setup({ owner_name: 'Второй' })])).map((res) => res.status).sort();
    assert.deepEqual(statuses, [201, 409]);
    assert.deepEqual([await main.count('kassa_stores'), await main.count('kassa_employees')], [1, 1]);
  });

  test('первый запрос с верным sync-токеном создаёт заготовку ресторана онлайн-сервера, с неверным — нет', async () => {
    await online.clear();
    expect(await online.call('GET', '/restaurant/sync/ping', { token: 'rs_guess' }), 401);
    assert.equal(await online.count('kassa_stores'), 0);
    expect(await online.call('GET', '/restaurant/sync/ping', { token: SYNC_TOKEN }), 200, { ok: true });
    assert.equal(await online.count('kassa_stores'), 1);
  });
});

// ================================================================ сотрудники

describe('ресторан: сотрудники и их входы', () => {
  beforeEach(freshRestaurant);
  const status = async (token) => (await main.call('GET', '/restaurant/me', { token })).status;
  const save = (token, id, body) => main.call('PUT', `/restaurant/admin/staff/${id}`, { token, body });

  test('новый PIN, другая роль и отключение закрывают прежние входы сотрудника', async () => {
    const admin = await login('admin');
    const data = { name: 'Азиз Рахимов', role: 'waiter' };
    const [phone, tablet] = [await login('waiter'), await login('waiter')];
    // имя или телефон — вход остаётся
    expect(await save(admin, r.waiter, { ...data, phone: '+998 93 541-20-18' }), 200);
    assert.deepEqual([await status(phone), await status(tablet)], [200, 200]);
    // новый PIN — все устройства официанта выходят
    expect(await save(admin, r.waiter, { ...data, pin: '4615' }), 200);
    assert.deepEqual([await status(phone), await status(tablet)], [401, 401]);
    // другая роль и отключение — тоже
    const before = await login('waiter', '4615');
    expect(await save(admin, r.waiter, { ...data, role: 'cashier' }), 200);
    assert.equal(await status(before), 401);
    const cook = await login('cook');
    expect(await main.call('POST', `/restaurant/admin/staff/${r.cook}/toggle`, { token: admin }), 200, { 'employee.active': false });
    assert.equal(await status(cook), 401);
  });

  test('то же при правке сотрудника владельцем через API кассы; правка уходит на онлайн-сервер', async () => {
    const owner = expect(await main.call('POST', '/kassa/login', { body: { employee_id: r.owner, pin: '5728' } }), 200).token;
    await main.run("UPDATE kassa_employees SET synced_at = ?", now());
    const waiter = await login('waiter');
    expect(await main.call('PUT', `/kassa/employees/${r.waiter}`, { token: owner, body: { name: 'Азиз', role: 'waiter', pin: '4615' } }), 200);
    assert.equal(await status(waiter), 401);
    assert.equal((await main.one('SELECT synced_at FROM kassa_employees WHERE id = ?', r.waiter)).synced_at, null);
    const cook = await login('cook');
    expect(await main.call('POST', `/kassa/employees/${r.cook}/toggle`, { token: owner }), 200, { 'employee.active': false });
    assert.equal(await status(cook), 401);
  });

  test('администратор меняет себя, других администраторов — только владелец, владельца — только он сам', async () => {
    const other = await addEmployee(main, 'Камола Юнусова', 'admin', '4615', r.store);
    const otherToken = expect(await enter(other, '4615', 'admin'), 200).token;
    const [old, current] = [await login('admin'), await login('admin')];

    // свой PIN: текущее устройство остаётся, остальные входы закрываются
    expect(await save(current, r.admin, { name: 'Дилшод Каримов', role: 'admin', pin: '8264' }), 200);
    assert.deepEqual([await status(current), await status(old)], [200, 401]);

    const takeover = { name: 'X', role: 'waiter', pin: '3917' };
    invalid(await save(current, other, takeover), 'employee_id', 'Другого администратора может изменить только владелец');
    invalid(await main.call('POST', `/restaurant/admin/staff/${other}/toggle`, { token: current }), 'employee_id');
    invalid(await save(current, r.owner, { name: 'X', role: 'admin', pin: '3917' }), 'employee_id', 'Данные владельца меняет только он сам');
    assert.equal(await status(otherToken), 200);

    // владелец меняет администраторов и себя, но остаётся владельцем
    const owner = await login('owner');
    expect(await save(owner, other, { name: 'Камола Юнусова', role: 'cashier' }), 200, { 'employee.role': 'cashier' });
    assert.equal(await status(otherToken), 401);
    expect(await save(owner, r.owner, { name: 'Рустам', role: 'owner', pin: '3917' }), 200);
    invalid(await save(owner, r.owner, { name: 'Рустам', role: 'admin' }), 'role');
    invalid(await main.call('POST', `/restaurant/admin/staff/${r.owner}/toggle`, { token: owner }), 'employee_id');
    const row = await main.one('SELECT name, role, store_id, active, pin FROM kassa_employees WHERE id = ?', r.owner);
    assert.deepEqual([row.name, row.role, row.store_id, row.active, await checkPin('3917', row.pin)], ['Рустам', 'owner', null, 1, true]);
    // роль владельца через админку не выдаётся
    invalid(await save(owner, r.waiter, { name: 'Азиз', role: 'owner' }), 'role');
  });
});

// ================================================================ заказы

describe('ресторан: заказы и чеки', () => {
  beforeEach(freshRestaurant);

  test('отмена последней позиции отменяет заказ и освобождает столик', async () => {
    const waiter = await login('waiter');
    const order = await openOrder(waiter, r.t1, [line(r.plov, 2), line(r.tea)]);
    const cancel = (o, i, body = {}) => main.call('POST', `/restaurant/waiter/orders/${o.id}/items/${o.items[i].id}/cancel`, { token: waiter, body });

    expect(await cancel(order, 0), 200, { 'order.status': 'new', 'order.total': 8000 });
    assert.equal(await tableState(waiter, r.t1), 'busy');
    expect(await cancel(order, 1, { reason: 'Гости ушли' }), 200, { 'order.status': 'cancelled', 'order.cancel_reason': 'Гости ушли' });
    const closed = await main.one('SELECT closed_by, cancelled_at FROM restaurant_orders WHERE id = ?', order.id);
    assert.equal(closed.closed_by, r.waiter);
    assert.ok(closed.cancelled_at);
    assert.equal(await tableState(waiter, r.t1), 'free');
    expect(await cancel(order, 1), 409);
    await openOrder(waiter, r.t1, [line(r.tea)]);

    // поданное остаётся в счёте: заказ открыт, пока его не оплатят
    const served = await openOrder(waiter, r.t2, [line(r.plov), line(r.tea)]);
    expect(await main.call('POST', `/restaurant/waiter/orders/${served.id}/status`, { token: waiter, body: { status: 'ready', item_ids: [served.items[0].id] } }), 200);
    expect(await main.call('POST', `/restaurant/waiter/orders/${served.id}/serve`, { token: waiter, body: {} }), 200);
    expect(await cancel(served, 1), 200, { 'order.status': 'served', 'order.total': 45000 });
  });

  test('чек с client_uuid из другого магазина — отдельный чек, а не повтор и не ошибка', async () => {
    const other = (await main.run('INSERT INTO kassa_stores (name, created_at, updated_at) VALUES (?, ?, ?)', 'Второй', now(), now())).last_row_id;
    const [here, there] = [await addProduct(main, r.store, 1), await addProduct(main, other, 1)];
    const token = (storeId) => main.call('POST', '/kassa/login', { body: { employee_id: r.owner, pin: '5728', store_id: storeId } }).then((res) => expect(res, 200).token);
    const [first, second] = [await token(r.store), await token(other)];
    const [direct, offline] = [crypto.randomUUID(), crypto.randomUUID()];
    for (const [t, p, storeId] of [[first, here, r.store], [second, there, other]]) {
      const sale = { items: [{ product_id: p.id, qty: 1 }], payment: 'card', client_uuid: direct };
      expect(await main.call('POST', '/kassa/sales', { token: t, body: sale }), 201, { replay: false });
      expect(await main.call('POST', '/kassa/sales', { token: t, body: sale }), 200, { replay: true });
      const queued = { client_uuid: offline, store_id: storeId, items: [{ product_id: p.id, qty: 1, name: p.name, price: 3000 }], payment: 'cash', sold_at: new Date().toISOString() };
      expect(await main.call('POST', '/kassa/sales/sync', { token: t, body: { sales: [queued] } }), 200, { 'results.0.status': 'created' });
      expect(await main.call('POST', '/kassa/sales/sync', { token: t, body: { sales: [queued] } }), 200, { 'results.0.status': 'replay' });
    }
    assert.deepEqual([await main.count('kassa_sales', 'store_id = ?', r.store), await main.count('kassa_sales', 'store_id = ?', other)], [2, 2]);
  });

  test('чек и возврат на 100 позиций, приход и ревизия на 120 — D1 принимает не больше 100 параметров в запросе', async () => {
    const products = [];
    for (let i = 0; i < 120; i++) products.push(await addProduct(main, r.store, i));
    const token = expect(await main.call('POST', '/kassa/login', { body: { employee_id: r.owner, pin: '5728' } }), 200).token;
    const send = (path, body) => main.call('POST', path, { token, body });
    const { sale } = expect(await send('/kassa/sales', { items: products.slice(0, 100).map((p) => ({ product_id: p.id, qty: 1 })), payment: 'card' }), 201, { 'sale.total': 300000 });
    assert.equal(sale.items.length, 100);
    expect(await send('/kassa/returns', { sale_id: sale.id, reason: 'Брак', items: sale.items.map((i) => ({ sale_item_id: i.id, qty: 1 })) }), 201, { 'return.total': 300000 });
    expect(await send('/kassa/incomes', { items: products.map((p) => ({ product_id: p.id, qty: 5, cost: 1000 })) }), 201, { 'income.total': 600000 });
    expect(await send('/kassa/audits', { counts: products.map((p) => ({ product_id: p.id, actual: 14 })) }), 201, { 'audit.shortage_qty': 120 });
    assert.equal(await main.count('kassa_products', 'stock = 14'), 120);
  });
});

// ================================================================ терминал

describe('ресторан: оплата картой на терминале', () => {
  let cashier;
  let order;
  let payment;

  /** Готовый заказ на 98 000, оплата ждёт терминал. */
  beforeEach(async () => {
    await freshRestaurant();
    const admin = await login('admin');
    expect(await main.call('PUT', '/restaurant/admin/settings/terminal', { token: admin, body: { terminal_enabled: true, terminal_test: true } }), 200);
    const waiter = await login('waiter');
    order = await openOrder(waiter, r.t1, [line(r.plov, 2), line(r.tea)]);
    expect(await main.call('POST', `/restaurant/waiter/orders/${order.id}/status`, { token: waiter, body: { status: 'ready' } }), 200);
    cashier = await login('cashier');
    payment = expect(await main.call('POST', `/restaurant/cashier/orders/${order.id}/terminal`, { token: cashier, body: {} }), 201, { 'payment.status': 'pending' }).payment;
  });

  const poll = (extra) => main.call('GET', `/restaurant/cashier/terminal/${payment.id}`, { token: cashier, ...extra });
  const act = (action, body = {}, extra = {}) => main.call('POST', `/restaurant/cashier/terminal/${payment.id}/${action}`, { token: cashier, body, ...extra });
  const row = () => main.one('SELECT status, message, reference FROM restaurant_terminal_payments WHERE id = ?', payment.id);
  /** Гость приложил карту: следующий опрос получит «оплачено». */
  const guestPaid = () => main.run(`UPDATE restaurant_terminal_payments SET meta = '{"outcome":"approved"}' WHERE id = ?`, payment.id);
  const finish = (status) => main.run('UPDATE restaurant_terminal_payments SET status = ? WHERE id = ?', status, payment.id);
  const SELECT_PAYMENT = /SELECT \* FROM restaurant_terminal_payments WHERE id = \?/;

  test('заказ закрывается только после подтверждения, повторы ничего не меняют', async () => {
    invalid(await main.call('POST', `/restaurant/cashier/orders/${order.id}/pay`, { token: cashier, body: { payment: 'cash' } }), 'terminal');
    expect(await main.call('POST', `/restaurant/cashier/orders/${order.id}/terminal`, { token: cashier, body: {} }), 201, { 'payment.id': payment.id });
    expect(await poll(), 200, { 'payment.status': 'pending', 'order.status': 'ready' });
    assert.equal(await main.count('kassa_sales'), 0);
    expect(await act('emulate', { result: 'approved' }), 200, { 'payment.status': 'approved', 'order.status': 'paid', 'order.payment': 'card' });
    expect(await act('emulate', { result: 'declined' }), 200, { 'payment.status': 'approved' });
    expect(await act('cancel'), 200, { 'payment.status': 'approved' });
    assert.equal(await main.count('kassa_sales'), 1);
  });

  test('опоздавшая отмена не затирает подтверждённую оплату', async () => {
    // пока отмена записывается, соседний экран получает «оплачено» и закрывает заказ
    const DB = race(main.DB, /UPDATE restaurant_terminal_payments/, () => act('emulate', { result: 'approved' }));
    expect(await act('cancel', {}, { env: { DB } }), 200, { 'payment.status': 'approved', 'order.status': 'paid' });
    assert.equal(await main.count('kassa_sales'), 1);
  });

  test('подтверждение, пришедшее после отмены или ошибки, всё равно закрывает заказ', async () => {
    await guestPaid();
    const DB = race(main.DB, SELECT_PAYMENT, () => finish('cancelled'), 2);
    expect(await poll({ env: { DB } }), 200, { 'payment.status': 'approved', 'order.status': 'paid', 'order.payment': 'card' });
    assert.ok((await row()).reference);
    assert.equal(await main.count('kassa_sales'), 1);
  });

  test('заказ уже оплачен наличными: второго чека нет, операция терминала остаётся администратору', async () => {
    await guestPaid();
    const DB = race(main.DB, SELECT_PAYMENT, async () => {
      await finish('error');
      expect(await main.call('POST', `/restaurant/cashier/orders/${order.id}/pay`, { token: cashier, body: { payment: 'cash', received: 100000 } }), 200);
    }, 2);
    expect(await poll({ env: { DB } }), 200, { 'payment.status': 'error', 'order.payment': 'cash' });
    const saved = await row();
    assert.match(saved.message, /^Терминал подтвердил оплату, но заказ не закрыт: заказ №1 уже оплачен/);
    assert.ok(saved.reference);
    assert.deepEqual(await main.all('SELECT payment, total FROM kassa_sales'), [{ payment: 'cash', total: 98000 }]);
  });

  test('два подтверждения одновременно — один чек и «оплачено»', async () => {
    await guestPaid();
    const DB = race(main.DB, /INSERT INTO kassa_sales/, () => poll());
    expect(await poll({ env: { DB } }), 200, { 'payment.status': 'approved', 'order.status': 'paid' });
    assert.deepEqual([await main.count('kassa_sales'), await main.count('kassa_sale_items')], [1, 2]);
    assert.equal((await main.one('SELECT next_sale_no FROM kassa_stores')).next_sale_no, 1002);
  });

  test('сотрудников удалили, пока шла оплата, — заказ закрывается', async () => {
    const admin = await login('admin');
    await main.run('DELETE FROM kassa_employees WHERE id IN (?, ?)', r.waiter, r.cashier);
    await guestPaid();
    expect(await poll({ token: admin }), 200, { 'payment.status': 'approved', 'order.status': 'paid' });
    assert.deepEqual(await main.all('SELECT employee_id FROM kassa_sales'), [{ employee_id: null }]);
  });

  test('подробности ошибки базы кассиру не показываются', async (t) => {
    t.mock.method(console, 'error', () => {});
    await guestPaid();
    const DB = race(main.DB, /INSERT INTO kassa_sales/, () => { throw new Error('D1_ERROR: no such table: secret'); });
    expect(await poll({ env: { DB } }), 200, { 'payment.status': 'error', 'order.status': 'ready' });
    assert.equal((await row()).message, 'Терминал подтвердил оплату, но заказ не закрыт: ошибка сервера. Обратитесь к администратору');
  });

  test('состав заказа изменился, пока сумма уходила на терминал, — оплата не создаётся', async () => {
    expect(await act('cancel'), 200, { 'payment.status': 'cancelled', 'order.status': 'ready' });
    const waiter = await login('waiter');
    const add = () => main.call('POST', `/restaurant/waiter/orders/${order.id}/items`, { token: waiter, body: { items: [line(r.tea)] } });
    const DB = race(main.DB, /INSERT INTO restaurant_terminal_payments/, add);
    expect(await main.call('POST', `/restaurant/cashier/orders/${order.id}/terminal`, { token: cashier, body: {}, env: { DB } }), 409);
    assert.equal(await main.count('restaurant_terminal_payments', "status = 'pending'"), 0);
  });
});

// ================================================================ синхронизация

describe('ресторан: демо (DEMO=1)', () => {
  const visit = () => main.call('GET', '/restaurant/options?app=admin', { env: { DEMO: '1' } });
  const idle = () => main.run("UPDATE kassa_stores SET updated_at = '2026-01-01 00:00:00'");

  test('пустая база заполняется, после простоя данные создаются заново', async () => {
    await main.clear();
    expect(await visit(), 200, { needs_setup: false, 'store.is_demo': true });
    assert.equal(await main.count('restaurant_dishes'), 22);
    await main.run('DELETE FROM restaurant_order_items');
    await visit();
    assert.equal(await main.count('restaurant_order_items'), 0, 'с демо работают — данные прежние');
    await idle();
    await visit();
    assert.notEqual(await main.count('restaurant_order_items'), 0);
  });

  test('настоящий ресторан демо не стирает', async () => {
    await freshRestaurant();
    await openOrder(await login('waiter'), r.t1, [line(r.plov)]);
    await main.run('DELETE FROM kassa_tokens');
    await idle();
    expect(await visit(), 200, { 'store.name': 'Навруз', demo_hint: null });
    assert.deepEqual([await main.count('restaurant_dishes'), await main.count('restaurant_orders')], [2, 1]);
  });
});

describe('ресторан: синхронизация с онлайн-сервером', () => {
  const URL_ONLINE = 'https://online.test';
  let admin;

  beforeEach(async () => {
    await freshRestaurant();
    globalThis.fetch = (url, init = {}) => {
      assert.ok(url.startsWith(`${URL_ONLINE}/api/restaurant/sync/`), url);
      assert.equal(init.redirect, 'manual');
      return worker.fetch(new Request(url, init), online.env);
    };
    admin = await login('admin');
    expect(await connect(URL_ONLINE, SYNC_TOKEN), 200);
  });

  const connect = (url, token) => main.call('PUT', '/restaurant/admin/sync', { token: admin, body: { url, token } });
  const sync = () => main.call('POST', '/restaurant/admin/sync/run', { token: admin });
  const push = (data) => online.call('POST', '/restaurant/sync/push', { token: SYNC_TOKEN, body: { format: 2, ...data } });
  const uuidOf = async (id) => (await main.one('SELECT uuid FROM kassa_employees WHERE id = ?', id)).uuid;
  const onlineStaff = (uuid) => online.one('SELECT * FROM kassa_employees WHERE uuid = ?', uuid);

  /** Продажи кассы основного сервера «задним числом»: count чеков по одной воде. */
  async function pastSales(count) {
    const p = await addProduct(main, r.store, 1, { stock: 500 });
    const { next_sale_no: first } = await main.one('SELECT next_sale_no FROM kassa_stores');
    await main.run(
      `INSERT INTO kassa_sales (number, payment, total, cost_total, change_amount, store_id, uuid, created_at, updated_at)
       SELECT value, 'card', 3000, 1000, 0, ?1, printf('00000000-0000-4000-8000-%012d', value), ?2, ?2 FROM json_each(?3)`,
      r.store, now(), JSON.stringify(Array.from({ length: count }, (_, i) => first + i)),
    );
    await main.run(
      `INSERT INTO kassa_sale_items (sale_id, product_id, name, qty, price, cost, store_id, uuid)
       SELECT id, ?1, 'Вода', 1, 3000, 1000, store_id, replace(uuid, '-8000-', '-9000-') FROM kassa_sales WHERE number >= ?2`,
      p.id, first,
    );
    await main.run('UPDATE kassa_stores SET next_sale_no = ?', first + count);
  }
  const refundLast = () => main.run(
    `INSERT INTO kassa_returns (number, sale_id, payment, reason, total, cost_total, store_id, uuid, created_at, updated_at)
     SELECT 1, MAX(id), 'card', 'Брак', 3000, 1000, store_id, ?, ?, ? FROM kassa_sales`,
    crypto.randomUUID(), now(), now(),
  ).then(() => main.run(
    `INSERT INTO kassa_return_items (return_id, sale_item_id, product_id, name, qty, price, cost, store_id)
     SELECT 1, id, product_id, name, 1, price, cost, store_id FROM kassa_sale_items ORDER BY id DESC LIMIT 1`,
  ));

  test('адрес онлайн-сервера меняет только тот, кто знает токен', async () => {
    // другое имя или порт — другой сервер: нужен токен
    for (const url of ['https://evil.test', 'https://online.test:8443', 'https://online.test.evil.test']) invalid(await connect(url), 'token');
    invalid(await connect('https://evil.test', `rs_${'x'.repeat(48)}`), 'token', 'Sync-токен не совпадает с секретом SYNC_TOKEN этого сервера');
    for (const url of ['http://online.test', 'https://online.test@evil.test', 'https://user:pass@online.test', 'https://online.test/?x=1', 'ftp://online.test', 'online.test']) {
      invalid(await connect(url, SYNC_TOKEN), 'url');
    }
    const saved = () => main.one('SELECT sync_url, sync_token FROM restaurant_settings');
    assert.deepEqual(await saved(), { sync_url: URL_ONLINE, sync_token: null });
    expect(await connect('https://ONLINE.test:443/restoran/'), 200, { 'status.url': 'https://ONLINE.test:443/restoran' });
    expect(await connect('https://new.test', SYNC_TOKEN), 200);

    // впервые — тоже с токеном; без секрета подключить нечего
    await main.run('UPDATE restaurant_settings SET sync_url = NULL');
    invalid(await connect(URL_ONLINE), 'token');
    invalid(await main.call('PUT', '/restaurant/admin/sync', { token: admin, body: { url: URL_ONLINE, token: 'x' }, env: { SYNC_TOKEN: '' } }), 'token');
  });

  test('push не меняет владельца онлайн-сервера', async () => {
    const owner = await addEmployee(online, 'Владелец', 'owner', '5728', null);
    const { uuid } = await online.one('SELECT uuid FROM kassa_employees WHERE id = ?', owner);
    const takeover = { uuid, version: 1, name: 'Захват', role: 'admin', active: true, pin: await pinHash('9999') };
    expect(await push({ master: { staff: [takeover] } }), 200, { 'master.accepted': [], 'master.conflicts': [uuid] });
    // то же обычной синхронизацией: у здешнего сотрудника оказался uuid владельца
    await main.run('UPDATE kassa_employees SET uuid = ?, synced_at = NULL WHERE id = ?', uuid, r.waiter);
    await sync();
    const row = await onlineStaff(uuid);
    assert.deepEqual([row.name, row.role, row.store_id, row.version, row.pin], ['Владелец', 'owner', null, 1, await pinHash('5728')]);
    const pulled = expect(await online.call('GET', '/restaurant/sync/pull', { token: SYNC_TOKEN }), 200);
    assert.ok(!pulled.staff.some((e) => e.uuid === uuid));
  });

  test('pull не меняет владельца этого сервера', async () => {
    await sync();
    const uuid = await uuidOf(r.owner);
    await addEmployee(online, 'Захват', 'admin', '4615', 1);
    await online.run("UPDATE kassa_employees SET uuid = ?, version = 50 WHERE name = 'Захват'", uuid);
    expect(await sync(), 200, { ok: true });
    const row = await main.one('SELECT name, role, store_id, pin FROM kassa_employees WHERE uuid = ?', uuid);
    assert.deepEqual([row.name, row.role, row.store_id, row.pin], ['Тест owner', 'owner', null, await pinHash('5728')]);
    assert.equal(await main.count('kassa_employees', "name = 'Захват'"), 0);
  });

  test('сотрудник с испорченным хешем PIN или чужой ролью не применяется', async () => {
    await sync();
    const uuid = await uuidOf(r.waiter);
    const { version, pin } = await onlineStaff(uuid);
    const row = (value, extra = {}) => ({ uuid, version, name: 'Подмена', role: 'waiter', active: true, pin: value, ...extra });
    const tail = 'a'.repeat(53);
    // открытый PIN, чужой алгоритм, дорогие для проверки хеши, не строка, роль владельца, не запись
    const staff = [
      row('1234'), row(`$2b$12$${tail}`), row(`$2y$31$${tail}`), row(pin.replace('$100000$', '$99000000$')), row(['x']), row(null),
      row(pin, { role: 'owner' }), 'мусор', null,
    ];
    const answer = expect(await push({ master: { staff, dishes: ['мусор'], tables: 7 } }), 200, { 'master.accepted': [] });
    assert.deepEqual([...new Set(answer.master.conflicts)], [uuid]);
    assert.equal((await onlineStaff(uuid)).name, 'Тест waiter');

    // и в обратную сторону: испорченный хеш с онлайн-сервера не ломает вход на этом
    await online.run("UPDATE kassa_employees SET pin = 'plain', version = 9 WHERE uuid = ?", uuid);
    expect(await sync(), 200, { ok: true });
    await login('waiter');
  });

  test('PIN или роль, изменённые на онлайн-сервере, закрывают входы на этом', async () => {
    await sync();
    const tokens = {};
    for (const role of ['waiter', 'cook', 'cashier']) tokens[role] = await login(role);
    const change = (role, sql, ...args) => uuidOf(r[role]).then((uuid) => online.run(`UPDATE kassa_employees SET ${sql}, version = version + 1 WHERE uuid = ?`, ...args, uuid));
    await change('waiter', 'pin = ?', await pinHash('4615'));
    await change('cook', "role = 'waiter'");
    await change('cashier', "phone = '+998 90 000-00-00'");
    expect(await sync(), 200, { ok: true });
    const status = async (role) => (await main.call('GET', '/restaurant/me', { token: tokens[role] })).status;
    assert.deepEqual([await status('waiter'), await status('cook'), await status('cashier')], [401, 401, 200]);
    await login('waiter', '4615');
  });

  test('записи с uuid, которые уже есть у другого ресторана, не теряются и его не меняют', async () => {
    const waiter = await login('waiter');
    const order = await openOrder(waiter, r.t1, [line(r.plov, 2)]);
    await main.call('POST', `/restaurant/waiter/orders/${order.id}/status`, { token: waiter, body: { status: 'ready' } });
    expect(await main.call('POST', `/restaurant/waiter/orders/${order.id}/pay`, { token: waiter, body: { payment: 'cash' } }), 200);
    await pastSales(2);
    await refundLast();
    const sent = expect(await sync(), 200, { ok: true }).run.sent;

    // те же записи — у другого ресторана онлайн-сервера, а у этого сервера всё снова не отправлено
    await online.run('INSERT INTO kassa_stores (id, name, created_at, updated_at) VALUES (2, ?, ?, ?)', 'Второй', now(), now());
    const scoped = TABLES.filter((t) => !['cache', 'kassa_stores', 'kassa_tokens', 'restaurant_sync_logs', 'restaurant_print_jobs', 'restaurant_settings'].includes(t));
    for (const table of scoped) await online.run(`UPDATE ${table} SET store_id = 2`);
    const counts = (store) => Promise.all(scoped.map((t) => online.count(t, 'store_id = ?', store)));
    const before = await counts(2);
    for (const table of ['kassa_sales', 'kassa_returns']) await main.run(`UPDATE ${table} SET cloud_synced_at = NULL`);
    await main.run('UPDATE restaurant_orders SET synced_at = NULL');
    for (const table of ['kassa_employees', 'restaurant_categories', 'restaurant_dishes', 'restaurant_tables']) await main.run(`UPDATE ${table} SET synced_at = NULL, version = 1`);
    await main.run('UPDATE restaurant_dishes SET price = 50000 WHERE id = ?', r.plov);

    const again = expect(await sync(), 200, { ok: true }).run.sent;
    assert.deepEqual(again, { ...sent, menu: sent.menu - 1 }); // всё то же, кроме настроек ресторана: они не менялись
    assert.deepEqual(await counts(1), before);
    assert.deepEqual(await counts(2), before);
    // ссылки — на записи своего ресторана, правка первого второй не затронула
    const linked = await online.one(
      `SELECT o.store_id AS o, s.store_id AS s, d.store_id AS d, d.price AS price, w.store_id AS w FROM restaurant_orders o
       JOIN kassa_sales s ON s.id = o.sale_id JOIN restaurant_order_items i ON i.order_id = o.id
       JOIN restaurant_dishes d ON d.id = i.dish_id JOIN kassa_employees w ON w.id = o.waiter_id WHERE o.store_id = 1`,
    );
    assert.deepEqual(linked, { o: 1, s: 1, d: 1, price: 50000, w: 1 });
    assert.equal((await online.one("SELECT price FROM restaurant_dishes WHERE store_id = 2 AND name = 'Плов'")).price, 45000);
  });

  test('возврат уходит в одной пачке со своим чеком, даже если чек дальше предела пачки', async () => {
    await pastSales(203); // предел пачки — 200
    await refundLast();
    const { run } = expect(await sync(), 200, { ok: true });
    assert.deepEqual([run.status, run.sent.sales, run.sent.returns, run.sent.rejected], ['ok', 203, 1, 0]);
    assert.deepEqual([await online.count('kassa_sales'), await online.count('kassa_returns')], [203, 1]);
  });

  test('запись, принятая в следующей пачке того же запуска, не попадает в журнал как отклонённая', async () => {
    await pastSales(201);
    const uuids = (await main.all('SELECT uuid FROM kassa_sales ORDER BY id')).map((s) => s.uuid);
    const [late, never] = [uuids[1], uuids[2]];
    let round = 0;
    globalThis.fetch = async (url, init) => {
      if (init.method === 'GET') return Response.json({ format: 2 });
      const refused = round++ === 0 ? [late, never] : [never];
      const sales = JSON.parse(init.body).sales.map((s) => s.uuid);
      return Response.json({
        accepted: { sales: sales.filter((u) => !refused.includes(u)) },
        rejected: refused.filter((u) => sales.includes(u)).map((uuid) => ({ type: 'sales', uuid, message: 'Отказ' })),
      });
    };
    const { run } = expect(await sync(), 422);
    assert.deepEqual([run.status, run.error], ['failed', 'Онлайн-сервер не принял 1 зап.: Отказ']);
    assert.deepEqual([run.sent.sales, run.sent.rejected], [200, 1]);
    assert.deepEqual(await main.all('SELECT uuid FROM kassa_sales WHERE cloud_synced_at IS NULL'), [{ uuid: never }]);
  });

  test('случайные токены не обходят лимит запросов: он считается по адресу и до проверки токена', async () => {
    const keys = [];
    const env = { LIMIT_SYNC: { limit: async ({ key }) => ({ success: keys.push(key) <= 3 }) } };
    const ping = (token, ip) => online.call('GET', '/restaurant/sync/ping', { token, ip, env });
    expect(await ping('guess-1', '10.0.0.1'), 401);
    expect(await ping('guess-2', '10.0.0.1'), 401);
    expect(await ping(SYNC_TOKEN, '10.0.0.2'), 200);
    expect(await ping(SYNC_TOKEN, '10.0.0.1'), 429);
    assert.deepEqual([keys[0] === keys[1], keys[0] === keys[2]], [true, false]);
  });
});
