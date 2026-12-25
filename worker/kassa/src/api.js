// API кассы /api/kassa: те же маршруты, проверки и ответы, что у серверной версии (Laravel), — клиент у обеих версий один.
// Порядок проверок как у Laravel: вход (401) → лимит запросов (429) → поиск записи по id (404) → роль (403).

import { hashPin, needsRehash } from '../../shared/pin.js';
import { APPS, ROLES, authenticate, bearerToken, ensureApp, ensureOwner, issueToken, kassaPin } from './auth.js';
import { parseClientDate, toDb } from './clock.js';
import * as demo from './demo.js';
import * as K from './kassa.js';
import * as P from './presenter.js';
import * as R from './reports.js';
import { HttpError, ValidationError, fail, isNumeric, modelNotFound, phpRound, phpTrim, timingSafeEqual, toInt, toStr } from './util.js';
import { validate, values } from './validate.js';

const MAX_STORES = 20;
const DEFAULT_STORE = 'Мой магазин';
/** Где задать код установки — тексты для мастера первого запуска. */
const SETUP_CODE_HINT = 'Он задан в секрете KASSA_SETUP_CODE этого воркера в Cloudflare. Нужен один раз.';
const SETUP_CLOSED_HINT = 'задайте этому воркеру секрет KASSA_SETUP_CODE — в панели Cloudflare или командой wrangler secret put';

const check = (ctx, data, rules) => validate(data, rules, { parseDate: parseClientDate });
const json = (body, status = 200) => ({ body, status });

// ---------------------------------------------------------------- общие запросы

const firstStore = (ctx) => ctx.db.first('SELECT * FROM kassa_stores ORDER BY id LIMIT 1');

/**
 * Магазин экрана входа: по id, который помнит устройство, или первый. В пустой базе — null: магазин создаёт
 * мастер первой настройки, а не посторонний, открывший страницу.
 */
async function entryStore(ctx, id) {
  const found = isNumeric(id) ? await ctx.db.first('SELECT * FROM kassa_stores WHERE id = ?', toInt(id)) : null;
  return found ?? (await firstStore(ctx));
}

const anyEmployee = async (ctx) => !!(await ctx.db.first('SELECT 1 FROM kassa_employees LIMIT 1'));

/** Код установки обязателен, если задан KASSA_SETUP_CODE или сервер рабочий; на рабочем без кода мастер закрыт. */
function setupState(ctx) {
  const code = ctx.cfg.setupCode;
  const production = ctx.cfg.production;
  return { code, required: code !== '' || production, ready: code !== '' || !production };
}

async function session(ctx, employee, store, status = 200) {
  ctx.store = store;
  return {
    ...json({ token: await issueToken(ctx, employee, store), employee: P.employee(employee), store: P.store(store) }, status),
    headers: { 'Set-Cookie': await ctx.guard.remember(employee.id) },
  };
}

/** Сотрудник в области видимости магазина (route model binding Employee). */
async function bindEmployee(ctx, id) {
  const e = await ctx.db.first('SELECT * FROM kassa_employees WHERE id = ? AND (store_id = ? OR store_id IS NULL)', id, ctx.store.id);
  if (!e) throw modelNotFound('Employee', id);
  return e;
}

async function bindScoped(ctx, table, model, id) {
  const row = await ctx.db.first(`SELECT * FROM ${table} WHERE id = ? AND store_id = ?`, id, ctx.store.id);
  if (!row) throw modelNotFound(model, id);
  return row;
}

const limitOf = (q, def) => Math.min(50, Math.max(1, toInt(q.limit === undefined ? def : q.limit)));

const productList = (ctx) => ctx.db.all('SELECT * FROM kassa_products WHERE store_id = ? ORDER BY name ASC', ctx.store.id);

/** filter_var(FILTER_VALIDATE_BOOLEAN) для $request->boolean(). */
const isTrue = (v) => v === true || v === 1 || (typeof v === 'string' && ['1', 'true', 'on', 'yes'].includes(v.trim().toLowerCase()));

// ---------------------------------------------------------------- вход

async function options(ctx, req) {
  const store = (await entryStore(ctx, req.query.store_id)) ?? { id: null, name: DEFAULT_STORE };
  const [stores, any, emps] = await ctx.db.read(
    ['SELECT id, name FROM kassa_stores ORDER BY id ASC'],
    ['SELECT 1 AS x FROM kassa_employees LIMIT 1'],
    [`SELECT id, name, role FROM kassa_employees WHERE active = 1 AND role IN ('owner', 'admin', 'seller') AND (store_id = ? OR store_id IS NULL)
      ORDER BY CASE WHEN role = 'owner' THEN 0 ELSE 1 END, name ASC`, store.id],
  );
  const st = setupState(ctx);
  return json({
    store: P.store(store),
    stores: stores.map((s) => ({ id: s.id, name: s.name })),
    needs_setup: !any.length,
    employees: emps.map((e) => ({ id: e.id, name: e.name, role: e.role })),
    demo_hint: P.bool(store.is_demo) && ctx.cfg.demoAllowed ? demo.HINT : null,
    demo_available: ctx.cfg.demoAllowed,
    setup_code_required: st.required,
    setup_ready: st.ready,
    setup_code_hint: SETUP_CODE_HINT,
    setup_closed_hint: SETUP_CLOSED_HINT,
  });
}

async function setup(ctx, req) {
  if (await anyEmployee(ctx)) throw new HttpError(409, 'Касса уже настроена — войдите по PIN');
  const st = setupState(ctx);
  if (!st.ready) throw new HttpError(403, `Мастер установки закрыт: ${SETUP_CLOSED_HINT}`);
  if (st.required && !timingSafeEqual(st.code, toStr(req.input.setup_code))) {
    fail('setup_code', 'Неверный код установки — он задан в секрете KASSA_SETUP_CODE этого воркера');
  }

  let owner;
  if (isTrue(req.input.demo)) {
    if (!ctx.cfg.demoAllowed) throw new HttpError(404, 'Демо-данные на этом сервере отключены');
    await demo.load(ctx);
    owner = await ctx.db.first("SELECT * FROM kassa_employees WHERE role = 'owner' ORDER BY id LIMIT 1");
  } else {
    const data = await check(ctx, req.input, {
      store_name: 'required|string|max:60',
      owner_name: 'required|string|max:60',
      pin: ['required', kassaPin],
    });
    const now = toDb(ctx.clock.now());
    const uuid = crypto.randomUUID();
    const pin = await hashPin(data.pin);
    await ctx.db.batch([
      ctx.db.stmt(
        `INSERT INTO kassa_stores (name, is_demo, next_sale_no, next_return_no, next_income_no, next_audit_no, next_order_no, created_at, updated_at)
         SELECT ?, 0, 1001, 1, 1, 1, 1, ?, ? WHERE NOT EXISTS (SELECT 1 FROM kassa_stores)`,
        phpTrim(data.store_name), now, now,
      ),
      ctx.db.stmt(
        'UPDATE kassa_stores SET name = ?, updated_at = ? WHERE id = (SELECT MIN(id) FROM kassa_stores) AND NOT EXISTS (SELECT 1 FROM kassa_employees)',
        phpTrim(data.store_name), now,
      ),
      ctx.db.stmt(
        `INSERT INTO kassa_employees (name, role, phone, pin, active, store_id, uuid, version, created_at, updated_at)
         SELECT ?, 'owner', NULL, ?, 1, NULL, ?, 1, ?, ? WHERE NOT EXISTS (SELECT 1 FROM kassa_employees)`,
        phpTrim(data.owner_name), pin, uuid, now, now,
      ),
    ]);
    owner = await ctx.db.first('SELECT * FROM kassa_employees WHERE uuid = ?', uuid);
    if (!owner) throw new HttpError(409, 'Касса уже настроена — войдите по PIN');
    // Как Employee::create() без 'active' в Laravel: в ответе active = null (значение по умолчанию — только в базе).
    owner = { ...owner, active: null };
  }
  return session(ctx, owner, await firstStore(ctx), 201);
}

async function login(ctx, req) {
  const data = await check(ctx, req.input, {
    employee_id: 'required|integer',
    pin: 'required|digits_between:4,6',
    store_id: 'nullable|integer',
  });
  const employee = await ctx.db.first('SELECT * FROM kassa_employees WHERE active = 1 AND id = ?', toInt(data.employee_id));
  const { ok, wait } = await ctx.guard.verify(employee, toStr(data.pin));
  if (wait) throw new HttpError(429, `Слишком много попыток. Попробуйте через ${wait} сек.`);
  if (!ok) fail('pin', 'Неверный PIN');
  if (needsRehash(employee.pin)) {
    // PIN из старой базы (bcrypt) переводится в хэш воркера при первом входе
    await ctx.db.run('UPDATE kassa_employees SET pin = ? WHERE id = ?', await hashPin(toStr(data.pin)), employee.id);
  }
  if (!APPS.allows('kassa', employee.role)) {
    const home = APPS.home(employee.role);
    fail('employee_id', `Ваш интерфейс — ${APPS.NAMES[home]}: ${APPS.url(home)}`);
  }
  const store = employee.role === 'owner'
    ? await entryStore(ctx, data.store_id ?? null)
    : await ctx.db.first('SELECT * FROM kassa_stores WHERE id = ?', employee.store_id);
  if (!store) fail('employee_id', 'Магазин сотрудника не найден — обратитесь к владельцу');
  return session(ctx, employee, store);
}

const ping = (ctx) => json({ ok: true, store_id: ctx.store.id, time: new Date(ctx.clock.now()).toISOString().replace(/\.\d{3}Z$/, '+00:00') });

async function logout(ctx) {
  await ctx.db.run('DELETE FROM kassa_tokens WHERE id = ?', ctx.token.id);
  return json({ ok: true });
}

// ---------------------------------------------------------------- главная, отчёты

async function bootstrap(ctx) {
  const me = ctx.employee;
  const sid = ctx.store.id;
  const [stores, emps, prods, suppliers] = await ctx.db.read(
    ['SELECT * FROM kassa_stores ORDER BY id ASC'],
    ['SELECT * FROM kassa_employees WHERE (store_id = ? OR store_id IS NULL) ORDER BY name ASC', sid],
    ['SELECT * FROM kassa_products WHERE store_id = ? ORDER BY name ASC', sid],
    ['SELECT DISTINCT supplier FROM kassa_incomes WHERE supplier IS NOT NULL AND supplier != ? AND store_id = ? ORDER BY supplier ASC', K.OPENING_SUPPLIER, sid],
  );
  return json({
    employee: P.employee(me),
    store: P.store(ctx.store),
    stores: me.role === 'owner' ? stores.map(P.store) : [P.store(ctx.store)],
    employees: emps.map(P.employee),
    products: P.products(prods),
    popular: await R.popular(ctx),
    features: { demo: ctx.cfg.demoAllowed },
    suppliers: suppliers.map((r) => r.supplier),
  });
}

async function dashboard(ctx) {
  return json({ ...(await R.dashboard(ctx)), forecast: await R.forecastOverview(ctx) });
}

async function forecasts(ctx, req) {
  const data = await check(ctx, req.input, {
    threshold: ['nullable', 'integer', `in:${R.THRESHOLDS.join(',')}`],
    dead_days: ['nullable', 'integer', `in:${R.DEAD_DAYS.join(',')}`],
  });
  return json(await R.forecastReport(ctx, toInt(data.threshold ?? R.DEFAULT_THRESHOLD), toInt(data.dead_days ?? R.DEFAULT_DEAD_DAYS)));
}

async function report(ctx, req) {
  const data = await check(ctx, req.input, { period: ['required', `in:${R.PERIODS.join(',')}`] });
  return json(await R.report(ctx, data.period));
}

async function journal(ctx, req) {
  const data = await check(ctx, req.input, {
    type: ['nullable', 'in:all,sale,ret,inc,aud'],
    q: 'nullable|string|max:60',
    offset: 'nullable|integer|min:0',
    limit: 'nullable|integer|min:1|max:200',
  });
  return json(await R.journal(ctx, data.type ?? 'all', toStr(data.q ?? ''), toInt(data.offset ?? 0), toInt(data.limit ?? 80)));
}

// ---------------------------------------------------------------- товары

async function productsIndex(ctx) {
  return json({ products: P.products(await productList(ctx)), popular: await R.popular(ctx) });
}

async function productShow(ctx, req) {
  const p = req.bound;
  return json({ ...(await R.productDetail(ctx, p)), forecast: await R.productForecast(ctx, p) });
}

async function productBarcode(ctx) {
  return json({ barcode: await K.newBarcode(ctx) });
}

async function productValidated(ctx, req, product) {
  const data = await check(ctx, req.input, {
    name: 'required|string|max:80',
    category: ['required', `in:${K.CATEGORIES.join(',')}`],
    barcode: 'nullable|string|max:20',
    buy_price: 'required|integer|min:0|max:100000000000',
    sell_price: 'required|integer|min:1|max:100000000000',
    min_stock: 'required|integer|min:0|max:1000000',
    stock: 'nullable|integer|min:0|max:1000000',
  });
  data.name = phpTrim(data.name);
  const normalized = K.normalizeEan(data.barcode ?? '');
  data.barcode = normalized === '' || normalized === '0' ? await K.newBarcode(ctx) : normalized;
  if (!K.isValidEan(data.barcode)) fail('barcode', 'Штрих-код должен быть EAN-13: 13 цифр с верной контрольной цифрой');
  await barcodeFree(ctx, data.barcode, product);
  for (const k of ['buy_price', 'sell_price', 'min_stock']) data[k] = toInt(data[k]);
  return data;
}

async function barcodeFree(ctx, barcode, product) {
  const taken = await ctx.db.first(
    `SELECT name FROM kassa_products WHERE barcode = ? AND store_id = ?${product ? ' AND id != ?' : ''} LIMIT 1`,
    barcode, ctx.store.id, ...(product ? [product.id] : []),
  );
  if (taken) fail('barcode', `Штрих-код уже занят товаром «${taken.name}»`);
}

async function withBarcodeGuard(ctx, data, product, run) {
  try {
    return await run();
  } catch (e) {
    if (/UNIQUE constraint failed: kassa_products\.store_id, kassa_products\.barcode/i.test(String(e.message))) {
      await barcodeFree(ctx, data.barcode, product);
    }
    throw e;
  }
}

async function productStore(ctx, req) {
  const data = await productValidated(ctx, req, null);
  const opening = toInt(data.stock ?? 0);
  delete data.stock;
  const p = await withBarcodeGuard(ctx, data, null, () => K.createProduct(ctx, ctx.employee, data, opening));
  return json({ product: P.product(p) }, 201);
}

async function productUpdate(ctx, req) {
  const p = req.bound;
  const data = await productValidated(ctx, req, p);
  delete data.stock; // остаток меняют только операции
  await withBarcodeGuard(ctx, data, p, () => ctx.db.run(
    'UPDATE kassa_products SET name = ?, category = ?, barcode = ?, buy_price = ?, sell_price = ?, min_stock = ?, updated_at = ? WHERE id = ? AND store_id = ?',
    data.name, data.category, data.barcode, data.buy_price, data.sell_price, data.min_stock, toDb(ctx.clock.now()), p.id, ctx.store.id,
  ));
  return json({ product: P.product({ ...p, ...data }) });
}

async function productDestroy(ctx, req) {
  const p = req.bound;
  await ctx.db.run('DELETE FROM kassa_products WHERE id = ? AND store_id = ?', p.id, ctx.store.id);
  return json({ ok: true, id: p.id });
}

// ---------------------------------------------------------------- чеки

async function salesIndex(ctx, req) {
  const q = req.query;
  const limit = limitOf(q, 12);
  const filled = q.number !== undefined && q.number !== null && (typeof q.number === 'object' || phpTrim(toStr(q.number)) !== '');
  const rows = await ctx.db.all(
    `SELECT * FROM kassa_sales WHERE store_id = ?${filled ? ' AND number = ?' : ''} ORDER BY created_at DESC, id DESC LIMIT ?`,
    ctx.store.id, ...(filled ? [toInt(q.number)] : []), limit,
  );
  return json({ sales: await P.saleSummaries(ctx, rows) });
}

async function saleShow(ctx, req) {
  return json({ sale: await P.sale(ctx, req.bound) });
}

async function saleStore(ctx, req) {
  const data = await check(ctx, req.input, {
    items: 'required|array|min:1|max:100',
    'items.*.product_id': 'required|integer',
    'items.*.qty': 'required|integer|min:1|max:10000',
    payment: ['required', `in:${K.PAYMENTS.join(',')}`],
    received: 'nullable|integer|min:0|max:100000000000',
    customer: 'nullable|string|max:60',
    client_uuid: 'nullable|uuid',
  });
  const [sale, products, replay] = await K.sell(
    ctx, ctx.employee, values(data.items), data.payment, data.customer ?? null,
    data.received !== undefined && data.received !== null ? toInt(data.received) : null, data.client_uuid ?? null,
  );
  return json({ sale: await P.sale(ctx, sale), products: P.products(products), replay }, replay ? 200 : 201);
}

/** Очередь чеков, пробитых без связи: каждый чек — отдельно и в своём магазине. */
async function saleSync(ctx, req) {
  const data = await check(ctx, req.input, { sales: 'required|array|min:1|max:50' });
  const me = ctx.employee;
  const current = ctx.store;
  const results = [];
  const changed = new Map();
  for (const raw of values(data.sales)) {
    const isObj = raw !== null && typeof raw === 'object';
    const uuid = isObj && typeof raw.client_uuid === 'string' ? raw.client_uuid : null;
    let sale;
    try {
      sale = await check(ctx, isObj ? raw : {}, {
        client_uuid: 'required|uuid',
        store_id: 'required|integer',
        sold_at: 'nullable|date',
        payment: ['required', `in:${K.PAYMENTS.join(',')}`],
        customer: 'nullable|string|max:60',
        received: 'nullable|integer|min:0|max:100000000000',
        client_total: 'nullable|integer|min:0|max:100000000000',
        items: 'required|array|min:1|max:100',
        'items.*.product_id': 'required|integer',
        'items.*.qty': 'required|integer|min:1|max:10000',
        'items.*.name': 'nullable|string|max:80',
        'items.*.price': 'nullable|integer|min:0|max:100000000000',
      });
    } catch (e) {
      if (!(e instanceof ValidationError)) throw e;
      results.push({ client_uuid: uuid, status: 'rejected', message: e.first() });
      continue;
    }
    const store = await ctx.db.first('SELECT * FROM kassa_stores WHERE id = ?', toInt(sale.store_id));
    if (!store || !(me.role === 'owner' || me.store_id === store.id)) {
      results.push({ client_uuid: uuid, status: 'rejected', message: 'Чек пробит в магазине, где этот сотрудник не работает' });
      continue;
    }
    const sctx = { ...ctx, store };
    const [saved, products, replay] = await K.syncOffline(sctx, me, sale);
    if (store.id === current.id) for (const p of products) changed.set(p.id, p);
    const items = await ctx.db.all('SELECT qty, shortage FROM kassa_sale_items WHERE sale_id = ? AND store_id = ?', saved.id, store.id);
    const [summary] = await P.saleSummaries(sctx, [saved]);
    results.push({
      client_uuid: sale.client_uuid,
      status: replay ? 'replay' : 'created',
      store_id: store.id,
      sale: { ...summary, shortage_units: items.reduce((a, i) => a + i.shortage, 0), client_total: saved.client_total ?? null },
    });
  }
  return json({ results, products: P.products([...changed.values()]) });
}

// ---------------------------------------------------------------- возвраты, приходы, инвентаризации

async function returnsIndex(ctx, req) {
  const rows = await ctx.db.all('SELECT * FROM kassa_returns WHERE store_id = ? ORDER BY created_at DESC, id DESC LIMIT ?', ctx.store.id, limitOf(req.query, 8));
  return json({ returns: await P.refunds(ctx, rows, false) });
}

async function returnShow(ctx, req) {
  return json({ return: (await P.refunds(ctx, [req.bound]))[0] });
}

async function returnStore(ctx, req) {
  const data = await check(ctx, req.input, {
    sale_id: ['required', 'integer', { exists: async (v) => !!(await ctx.db.first('SELECT 1 FROM kassa_sales WHERE id = ? AND store_id = ?', v, ctx.store.id)) }],
    items: 'required|array|min:1|max:100',
    'items.*.sale_item_id': 'required|integer',
    'items.*.qty': 'required|integer|min:1|max:10000',
    reason: ['required', `in:${K.REASONS.join(',')}`],
  });
  const sale = await ctx.db.first('SELECT * FROM kassa_sales WHERE id = ? AND store_id = ?', toInt(data.sale_id), ctx.store.id);
  if (!sale) throw modelNotFound('Sale', data.sale_id);
  const [ret, products] = await K.refund(ctx, ctx.employee, sale, values(data.items), data.reason);
  return json({ return: (await P.refunds(ctx, [ret]))[0], products: P.products(products) }, 201);
}

async function incomesIndex(ctx, req) {
  const rows = await ctx.db.all('SELECT * FROM kassa_incomes WHERE store_id = ? ORDER BY created_at DESC, id DESC LIMIT ?', ctx.store.id, limitOf(req.query, 10));
  return json({ incomes: await P.incomes(ctx, rows, false) });
}

async function incomeShow(ctx, req) {
  return json({ income: (await P.incomes(ctx, [req.bound]))[0] });
}

async function incomeStore(ctx, req) {
  const data = await check(ctx, req.input, {
    supplier: 'nullable|string|max:60',
    items: 'required|array|min:1|max:200',
    'items.*.product_id': 'required|integer',
    'items.*.qty': 'required|integer|min:1|max:1000000',
    'items.*.cost': 'required|integer|min:0|max:100000000000',
  });
  const [income, products] = await K.receive(ctx, ctx.employee, data.supplier ?? null, values(data.items));
  return json({ income: (await P.incomes(ctx, [income]))[0], products: P.products(products) }, 201);
}

async function auditsIndex(ctx, req) {
  const rows = await ctx.db.all('SELECT * FROM kassa_audits WHERE store_id = ? ORDER BY created_at DESC, id DESC LIMIT ?', ctx.store.id, limitOf(req.query, 6));
  return json({ audits: await P.audits(ctx, rows, false) });
}

async function auditShow(ctx, req) {
  return json({ audit: (await P.audits(ctx, [req.bound]))[0] });
}

async function auditStore(ctx, req) {
  const data = await check(ctx, req.input, {
    counts: 'required|array|min:1|max:5000',
    'counts.*.product_id': 'required|integer',
    'counts.*.actual': 'required|integer|min:0|max:1000000',
  });
  const [doc, products] = await K.audit(ctx, ctx.employee, values(data.counts));
  return json({ audit: (await P.audits(ctx, [doc]))[0], products: P.products(products) }, 201);
}

// ---------------------------------------------------------------- сотрудники

const employeeRules = (pinRequired) => ({
  name: 'required|string|max:60',
  role: ['required', `in:${ROLES.join(',')}`],
  phone: 'nullable|string|max:20',
  pin: [pinRequired ? 'required' : 'nullable', kassaPin],
});

function cleanEmployee(data) {
  const out = { ...data, name: phpTrim(data.name) };
  const phone = phpTrim(toStr(data.phone ?? ''));
  out.phone = phone === '' || phone === '+998' ? null : phone;
  if (out.pin === undefined || out.pin === null || out.pin === '' || out.pin === '0') delete out.pin;
  return out;
}

const isLastOwner = async (ctx, e) => !(await ctx.db.first(
  "SELECT 1 FROM kassa_employees WHERE role = 'owner' AND active = 1 AND id != ? AND (store_id = ? OR store_id IS NULL) LIMIT 1",
  e.id, ctx.store.id,
));

const employeesIndex = async (ctx) => json({ employees: await R.employees(ctx) });
const employeeShow = async (ctx, req) => json(await R.employeeDetail(ctx, req.bound));

async function employeeStore(ctx, req) {
  const data = cleanEmployee(await check(ctx, req.input, employeeRules(true)));
  const now = toDb(ctx.clock.now());
  const uuid = crypto.randomUUID();
  await ctx.db.run(
    `INSERT INTO kassa_employees (name, role, phone, pin, active, store_id, uuid, version, created_at, updated_at)
     VALUES (?, ?, ?, ?, 1, ?, ?, 1, ?, ?)`,
    data.name, data.role, data.phone, await hashPin(toStr(data.pin)), data.role === 'owner' ? null : ctx.store.id, uuid, now, now,
  );
  return json({ employee: P.employee(await ctx.db.first('SELECT * FROM kassa_employees WHERE uuid = ?', uuid)) }, 201);
}

async function employeeUpdate(ctx, req) {
  const e = req.bound;
  const data = cleanEmployee(await check(ctx, req.input, employeeRules(false)));
  if (e.role === 'owner' && data.role !== 'owner' && (await isLastOwner(ctx, e))) {
    fail('role', 'В магазине должен остаться хотя бы один владелец');
  }
  const storeId = data.role === 'owner' ? null : e.store_id ?? ctx.store.id;
  // Как Eloquent update(): без изменений запрос не выполняется и updated_at не трогается.
  const changed = data.name !== e.name || data.role !== e.role || data.phone !== (e.phone ?? null) || data.pin !== undefined;
  if (changed || storeId !== (e.store_id ?? null)) {
    const sets = ['name = ?', 'role = ?', 'phone = ?', 'store_id = ?', 'updated_at = ?'];
    const params = [data.name, data.role, data.phone, storeId, toDb(ctx.clock.now())];
    if (data.pin !== undefined) {
      sets.push('pin = ?');
      params.push(await hashPin(toStr(data.pin)));
    }
    if (changed) sets.push('synced_at = NULL');
    const stmts = [ctx.db.stmt(`UPDATE kassa_employees SET ${sets.join(', ')} WHERE id = ?`, ...params, e.id)];
    // новый PIN или другая роль — прежние входы сотрудника закрываются, кроме этого
    if (data.pin !== undefined || data.role !== e.role) {
      stmts.push(ctx.db.stmt('DELETE FROM kassa_tokens WHERE employee_id = ? AND id != ?', e.id, ctx.token.id));
    }
    await ctx.db.batch(stmts);
  }
  return json({ employee: P.employee(await ctx.db.first('SELECT * FROM kassa_employees WHERE id = ?', e.id)) });
}

async function employeeToggle(ctx, req) {
  const e = req.bound;
  if (P.bool(e.active) && e.role === 'owner' && (await isLastOwner(ctx, e))) fail('employee_id', 'Нельзя отключить единственного владельца');
  if (e.id === ctx.employee.id) fail('employee_id', 'Нельзя отключить самого себя');
  const active = P.bool(e.active) ? 0 : 1;
  const stmts = [ctx.db.stmt('UPDATE kassa_employees SET active = ?, synced_at = NULL, updated_at = ? WHERE id = ?', active, toDb(ctx.clock.now()), e.id)];
  if (!active) stmts.push(ctx.db.stmt('DELETE FROM kassa_tokens WHERE employee_id = ?', e.id));
  await ctx.db.batch(stmts);
  return json({ employee: P.employee({ ...e, active }) });
}

// ---------------------------------------------------------------- магазины и данные

async function storesIndex(ctx, req) {
  const data = await check(ctx, req.input, { period: ['nullable', 'in:today,week,month'] });
  const period = data.period ?? 'today';
  const from = await R.periodStart(ctx, period);
  const current = ctx.store.id;
  const rows = [];
  for (const s of await ctx.db.all('SELECT * FROM kassa_stores ORDER BY id ASC')) {
    const sctx = { ...ctx, store: s };
    const f = await R.forecastOverview(sctx);
    rows.push({
      ...P.store(s),
      current: s.id === current,
      summary: await R.summary(sctx, from),
      warehouse: await R.warehouse(sctx),
      low_stock: (await R.lowStock(sctx)).length,
      running_out: f.running_out_count,
      dead_frozen: f.dead_frozen,
    });
  }
  const sum = (g, k) => rows.reduce((a, r) => a + r[g][k], 0);
  const col = (k) => rows.reduce((a, r) => a + r[k], 0);
  const revenue = sum('summary', 'revenue');
  const profit = sum('summary', 'profit');
  const checks = sum('summary', 'checks');
  return json({
    period,
    from: ctx.clock.date(from),
    to: ctx.clock.date(ctx.clock.today()),
    stores: rows,
    total: {
      stores: rows.length,
      revenue,
      gross: sum('summary', 'gross'),
      refunds: sum('summary', 'refunds'),
      checks,
      units: sum('summary', 'units'),
      avg: checks ? phpRound(sum('summary', 'gross') / checks) : 0,
      profit,
      margin_pct: revenue > 0 ? phpRound((profit / revenue) * 100) : null,
      warehouse_cost: sum('warehouse', 'cost'),
      warehouse_units: sum('warehouse', 'units'),
      low_stock: col('low_stock'),
      running_out: col('running_out'),
      dead_frozen: col('dead_frozen'),
    },
  });
}

async function storeCreate(ctx, req) {
  const data = await check(ctx, req.input, { name: 'required|string|max:60', address: 'nullable|string|max:120' });
  const all = await ctx.db.all('SELECT name FROM kassa_stores');
  if (all.length >= MAX_STORES) fail('name', `Можно создать не больше ${MAX_STORES} магазинов`);
  const name = phpTrim(data.name);
  if (all.some((s) => String(s.name).toLowerCase() === name.toLowerCase())) fail('name', `Магазин «${name}» уже есть`);
  const address = phpTrim(toStr(data.address ?? ''));
  const now = toDb(ctx.clock.now());
  const res = await ctx.db.run(
    `INSERT INTO kassa_stores (name, address, is_demo, next_sale_no, next_return_no, next_income_no, next_audit_no, next_order_no, created_at, updated_at)
     VALUES (?, ?, 0, 1001, 1, 1, 1, 1, ?, ?)`,
    name, address === '' || address === '0' ? null : address, now, now,
  );
  const store = await ctx.db.first('SELECT * FROM kassa_stores WHERE id = ?', res.meta.last_row_id);
  return json({ store: P.store(store) }, 201);
}

async function storeSwitch(ctx, req) {
  const store = req.bound;
  await ctx.db.run('UPDATE kassa_tokens SET store_id = ?, updated_at = ? WHERE id = ?', store.id, toDb(ctx.clock.now()), ctx.token.id);
  ctx.store = store;
  return json({ store: P.store(store) });
}

async function storeUpdate(ctx, req) {
  const data = await check(ctx, req.input, { name: 'required|string|max:60', address: 'nullable|string|max:120' });
  const address = phpTrim(toStr(data.address ?? ''));
  const s = { ...ctx.store, name: phpTrim(data.name), address: address === '' || address === '0' ? null : address };
  await ctx.db.run('UPDATE kassa_stores SET name = ?, address = ?, updated_at = ? WHERE id = ?', s.name, s.address, toDb(ctx.clock.now()), s.id);
  return json({ store: P.store(s) });
}

async function dataDemo(ctx) {
  if (!ctx.cfg.demoAllowed) throw new HttpError(404, 'Демо-данные на этом сервере отключены');
  await demo.load(ctx);
  return json({ ok: true, relogin: true });
}

async function dataWipe(ctx) {
  if (!ctx.cfg.demoAllowed) throw new HttpError(404, 'Очистка данных на этом сервере отключена');
  await demo.wipe(ctx);
  return json({ ok: true });
}

// ---------------------------------------------------------------- маршруты

const N = '(\\d+)';
const bind = {
  product: (ctx, id) => bindScoped(ctx, 'kassa_products', 'Product', id),
  sale: (ctx, id) => bindScoped(ctx, 'kassa_sales', 'Sale', id),
  refund: (ctx, id) => bindScoped(ctx, 'kassa_returns', 'Refund', id),
  income: (ctx, id) => bindScoped(ctx, 'kassa_incomes', 'Income', id),
  audit: (ctx, id) => bindScoped(ctx, 'kassa_audits', 'Audit', id),
  employee: bindEmployee,
  store: async (ctx, id) => {
    const s = await ctx.db.first('SELECT * FROM kassa_stores WHERE id = ?', id);
    if (!s) throw modelNotFound('Store', id);
    return s;
  },
};

// [метод, путь, обработчик, группа (public-лимит | 'api' | 'owner'), привязка параметра]
const ROUTES = [
  ['GET', '/options', options, 'kassa-public'],
  ['POST', '/setup', setup, 'kassa-setup'],
  ['POST', '/login', login, 'kassa-login'],
  ['POST', '/logout', logout, 'api'],
  ['GET', '/ping', ping, 'api'],
  ['GET', '/bootstrap', bootstrap, 'api'],
  ['GET', '/dashboard', dashboard, 'api'],
  ['GET', '/reports', report, 'api'],
  ['GET', '/journal', journal, 'api'],
  ['GET', '/forecasts', forecasts, 'api'],
  ['GET', '/products', productsIndex, 'api'],
  ['GET', '/products/barcode', productBarcode, 'api'],
  ['GET', `/products/${N}`, productShow, 'api', 'product'],
  ['POST', '/products', productStore, 'api'],
  ['PUT', `/products/${N}`, productUpdate, 'api', 'product'],
  ['GET', '/sales', salesIndex, 'api'],
  ['GET', `/sales/${N}`, saleShow, 'api', 'sale'],
  ['POST', '/sales', saleStore, 'api'],
  ['POST', '/sales/sync', saleSync, 'api'],
  ['GET', '/returns', returnsIndex, 'api'],
  ['GET', `/returns/${N}`, returnShow, 'api', 'refund'],
  ['POST', '/returns', returnStore, 'api'],
  ['GET', '/incomes', incomesIndex, 'api'],
  ['GET', `/incomes/${N}`, incomeShow, 'api', 'income'],
  ['POST', '/incomes', incomeStore, 'api'],
  ['GET', '/audits', auditsIndex, 'api'],
  ['GET', `/audits/${N}`, auditShow, 'api', 'audit'],
  ['POST', '/audits', auditStore, 'api'],
  ['GET', '/employees', employeesIndex, 'api'],
  ['GET', `/employees/${N}`, employeeShow, 'api', 'employee'],
  ['DELETE', `/products/${N}`, productDestroy, 'owner', 'product'],
  ['POST', '/employees', employeeStore, 'owner'],
  ['PUT', `/employees/${N}`, employeeUpdate, 'owner', 'employee'],
  ['POST', `/employees/${N}/toggle`, employeeToggle, 'owner', 'employee'],
  ['PUT', '/store', storeUpdate, 'owner'],
  ['GET', '/stores', storesIndex, 'owner'],
  ['POST', '/stores', storeCreate, 'owner'],
  ['POST', `/stores/${N}/switch`, storeSwitch, 'owner', 'store'],
  ['POST', '/data/demo', dataDemo, 'owner'],
  ['POST', '/data/wipe', dataWipe, 'owner'],
].map(([method, path, handler, group, binding]) => ({ method, re: new RegExp(`^${path}$`), handler, group, binding }));

const VERBS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'];

const routeMethods = (path) => {
  const m = new Set(ROUTES.filter((r) => r.re.test(path)).map((r) => r.method));
  if (m.has('GET')) m.add('HEAD');
  return VERBS.filter((v) => m.has(v));
};

/**
 * Обработка запроса к API. sub — путь после базы API («/products/5»), fullPath — путь запроса без «/» в начале
 * (для текстов 404/405, как $request->path()). limit(name, key) — лимит запросов; false → 429.
 */
export async function handleApi(ctx, req, sub, fullPath, limit) {
  const method = req.method === 'HEAD' ? 'GET' : req.method;
  const path = sub.replace(/\/+$/, '') || '/';
  const route = ROUTES.find((r) => r.method === method && r.re.test(path));
  if (!route) {
    const allowed = routeMethods(path);
    if (req.method === 'OPTIONS' && allowed.length) return { body: '', status: 200, headers: { Allow: allowed.join(',') } };
    if (allowed.length) {
      throw new HttpError(405, `The ${req.method} method is not supported for route ${fullPath}. Supported methods: ${allowed.join(', ')}.`, undefined, { Allow: allowed.join(', ') });
    }
    throw new HttpError(404, `The route ${fullPath} could not be found.`);
  }
  const param = route.re.exec(path)[1];

  if (route.group.startsWith('kassa-')) {
    // вход: на знакомом устройстве сотрудника — свой счётчик, чужие запросы с того же адреса ему не мешают
    const who = route.group === 'kassa-login' ? await ctx.guard.caller(toInt(req.input.employee_id)) : ctx.ip;
    if (!(await limit(route.group, `${route.group}|${who}`))) throw tooMany();
  } else {
    const auth = await authenticate(ctx, req.raw);
    Object.assign(ctx, auth);
    const bearer = bearerToken(req.raw);
    if (!(await limit('kassa-api', `kassa-api|${bearer || ctx.ip}`))) throw tooMany();
    if (route.binding) req.bound = await bind[route.binding](ctx, param);
    ensureApp(ctx.employee, 'kassa');
    if (route.group === 'owner') ensureOwner(ctx.employee);
  }
  return route.handler(ctx, req);
}

const tooMany = () => new HttpError(429, 'Too Many Attempts.', undefined, { 'Retry-After': '60' });
