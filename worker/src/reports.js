// Отчёты, журнал и прогнозы — порт KassaReportService и KassaForecastService.
// Запросы те же, что строит Laravel (D1 — это SQLite), поэтому порядок строк при равенстве совпадает.

import { fromDb, toDb } from './clock.js';
import * as P from './presenter.js';
import { assoc, cmpTuple, phpRound, phpTrim } from './util.js';

export const PERIODS = ['today', 'week', 'month', 'all'];
const PAYMENTS = ['cash', 'card', 'qr'];

// ---------------------------------------------------------------- отчёт

export async function periodStart(ctx, period) {
  const c = ctx.clock;
  const today = c.today();
  if (period === 'today') return today;
  if (period === 'week') return c.addDays(today, -6);
  if (period === 'month') return c.addDays(today, -29);
  const [a, b] = await ctx.db.read(
    ['SELECT MIN(created_at) AS m FROM kassa_sales WHERE store_id = ?', ctx.store.id],
    ['SELECT MIN(created_at) AS m FROM kassa_returns WHERE store_id = ?', ctx.store.id],
  );
  const firsts = [a[0]?.m, b[0]?.m].filter((x) => x);
  if (!firsts.length) return today;
  const first = firsts.reduce((x, y) => (y < x ? y : x));
  return c.startOfDay(fromDb(first));
}

export async function summary(ctx, from) {
  const f = toDb(from);
  const sid = ctx.store.id;
  const [[s], [r], [su], [ru]] = await ctx.db.read(
    ['SELECT COUNT(*) AS c, COALESCE(SUM(total), 0) AS t, COALESCE(SUM(cost_total), 0) AS k FROM kassa_sales WHERE created_at >= ? AND store_id = ?', f, sid],
    ['SELECT COUNT(*) AS c, COALESCE(SUM(total), 0) AS t, COALESCE(SUM(cost_total), 0) AS k FROM kassa_returns WHERE created_at >= ? AND store_id = ?', f, sid],
    [`SELECT SUM(kassa_sale_items.qty) AS q FROM kassa_sale_items INNER JOIN kassa_sales ON kassa_sales.id = kassa_sale_items.sale_id
      WHERE kassa_sales.created_at >= ? AND kassa_sale_items.store_id = ?`, f, sid],
    [`SELECT SUM(kassa_return_items.qty) AS q FROM kassa_return_items INNER JOIN kassa_returns ON kassa_returns.id = kassa_return_items.return_id
      WHERE kassa_returns.created_at >= ? AND kassa_return_items.store_id = ?`, f, sid],
  );
  const gross = +s.t;
  const refundSum = +r.t;
  const checks = +s.c;
  const revenue = gross - refundSum;
  const profit = revenue - (+s.k - +r.k);
  return {
    revenue,
    gross,
    refunds: refundSum,
    refunds_count: +r.c,
    checks,
    units: (+su.q || 0) - (+ru.q || 0),
    avg: checks ? phpRound(gross / checks) : 0,
    profit,
    margin_pct: revenue > 0 ? phpRound((profit / revenue) * 100) : null,
  };
}

async function byPayment(ctx, from, revenue) {
  const f = toDb(from);
  const sid = ctx.store.id;
  const [sales, refunds] = await ctx.db.read(
    ['SELECT payment, SUM(total) AS s FROM kassa_sales WHERE created_at >= ? AND store_id = ? GROUP BY payment', f, sid],
    ['SELECT payment, SUM(total) AS s FROM kassa_returns WHERE created_at >= ? AND store_id = ? GROUP BY payment', f, sid],
  );
  const sm = new Map(sales.map((r) => [r.payment, +r.s]));
  const rm = new Map(refunds.map((r) => [r.payment, +r.s]));
  return PAYMENTS.map((p) => {
    const value = (sm.get(p) ?? 0) - (rm.get(p) ?? 0);
    return { payment: p, value, share_pct: revenue > 0 ? phpRound((value / revenue) * 100) : 0 };
  });
}

/** Продажи по продавцам; возврат вычитается у того, кто продал. Map сохраняет порядок вставки (как массив PHP). */
export async function bySeller(ctx, from) {
  const f = toDb(from);
  const sid = ctx.store.id;
  const [sales, refunds] = await ctx.db.read(
    ['SELECT employee_id, COUNT(*) AS c, SUM(total) AS s FROM kassa_sales WHERE created_at >= ? AND store_id = ? GROUP BY employee_id', f, sid],
    [`SELECT kassa_sales.employee_id AS employee_id, SUM(kassa_returns.total) AS s FROM kassa_returns
      INNER JOIN kassa_sales ON kassa_sales.id = kassa_returns.sale_id
      WHERE kassa_returns.created_at >= ? AND kassa_returns.store_id = ? GROUP BY kassa_sales.employee_id`, f, sid],
  );
  const rows = new Map();
  for (const r of sales) rows.set(r.employee_id ?? 0, { checks: +r.c, sum: +r.s });
  for (const r of refunds) {
    const id = r.employee_id ?? 0;
    if (!rows.has(id)) rows.set(id, { checks: 0, sum: 0 });
    rows.get(id).sum -= +r.s;
  }
  return rows;
}

async function topProducts(ctx, from, limit = 10) {
  const f = toDb(from);
  const sid = ctx.store.id;
  const [sold, back] = await ctx.db.read(
    [`SELECT kassa_sale_items.product_id AS product_id, kassa_sale_items.name AS name, SUM(kassa_sale_items.qty) AS q, SUM(kassa_sale_items.qty * kassa_sale_items.price) AS s
      FROM kassa_sale_items INNER JOIN kassa_sales ON kassa_sales.id = kassa_sale_items.sale_id
      WHERE kassa_sales.created_at >= ? AND kassa_sale_items.store_id = ? GROUP BY kassa_sale_items.product_id, kassa_sale_items.name`, f, sid],
    [`SELECT kassa_return_items.product_id AS product_id, kassa_return_items.name AS name, SUM(kassa_return_items.qty) AS q, SUM(kassa_return_items.qty * kassa_return_items.price) AS s
      FROM kassa_return_items INNER JOIN kassa_returns ON kassa_returns.id = kassa_return_items.return_id
      WHERE kassa_returns.created_at >= ? AND kassa_return_items.store_id = ? GROUP BY kassa_return_items.product_id, kassa_return_items.name`, f, sid],
  );
  const rows = new Map();
  const add = (r, sign) => {
    const key = `${r.product_id ?? 'x'}|${r.name}`;
    if (!rows.has(key)) rows.set(key, { product_id: r.product_id ? +r.product_id : null, name: r.name, qty: 0, value: 0 });
    rows.get(key).qty += sign * (+r.q || 0);
    rows.get(key).value += sign * (+r.s || 0);
  };
  sold.forEach((r) => add(r, 1));
  back.forEach((r) => add(r, -1));
  return [...rows.values()].filter((r) => r.qty > 0).sort((a, b) => b.value - a.value).slice(0, limit);
}

/** Выручка по часам (сегодня), дням (до 62 дней) или месяцам. */
async function series(ctx, period, from) {
  const c = ctx.clock;
  const now = c.now();
  const f = toDb(from);
  const sid = ctx.store.id;
  const unit = period === 'today' ? 'hour' : (now - from) / 86400000 < 62 ? 'day' : 'month';
  const keyOf = (t) => (unit === 'hour' ? String(c.parts(t).h).padStart(2, '0') : unit === 'day' ? c.date(t) : c.month(t));

  const [sales, refunds] = await ctx.db.read(
    ['SELECT created_at, total FROM kassa_sales WHERE created_at >= ? AND store_id = ?', f, sid],
    ['SELECT created_at, total FROM kassa_returns WHERE created_at >= ? AND store_id = ?', f, sid],
  );
  const sums = new Map();
  for (const r of sales) {
    const k = keyOf(fromDb(r.created_at));
    sums.set(k, (sums.get(k) ?? 0) + r.total);
  }
  for (const r of refunds) {
    const k = keyOf(fromDb(r.created_at));
    sums.set(k, (sums.get(k) ?? 0) - r.total);
  }

  const points = [];
  if (unit === 'hour') {
    const hours = [...sums.keys()].map((h) => parseInt(h, 10));
    const a = Math.min(9, ...(hours.length ? hours : [9]));
    const b = Math.max(20, c.parts(now).h, ...(hours.length ? hours : [20]));
    for (let h = a; h <= b; h++) {
      points.push({ key: c.iso(c.setTime(from, h, 0)), value: sums.get(String(h).padStart(2, '0')) ?? 0 });
    }
  } else if (unit === 'day') {
    for (let d = from; d <= now; d = c.addDays(d, 1)) points.push({ key: c.date(d), value: sums.get(c.date(d)) ?? 0 });
  } else {
    for (let m = c.startOfMonth(from); m <= now; m = c.addMonth(m)) points.push({ key: c.month(m), value: sums.get(c.month(m)) ?? 0 });
  }
  return { unit, points };
}

export async function lowStock(ctx) {
  const rows = await ctx.db.all('SELECT * FROM kassa_products WHERE stock <= min_stock AND store_id = ? ORDER BY stock ASC, name ASC', ctx.store.id);
  return rows.map(P.product);
}

export async function warehouse(ctx) {
  const r = await ctx.db.first(
    'SELECT COUNT(*) AS n, COALESCE(SUM(stock), 0) AS units, COALESCE(SUM(stock * buy_price), 0) AS cost, COALESCE(SUM(stock * sell_price), 0) AS retail FROM kassa_products WHERE store_id = ?',
    ctx.store.id,
  );
  return { positions: +r.n, units: +r.units, cost: +r.cost, retail: +r.retail, markup: +r.retail - +r.cost };
}

/** Сотрудники магазина (его и владельцы): id → имя. */
async function names(ctx) {
  const rows = await ctx.db.all('SELECT id, name FROM kassa_employees WHERE (store_id = ? OR store_id IS NULL)', ctx.store.id);
  return new Map(rows.map((r) => [r.id, r.name]));
}

export async function report(ctx, period) {
  const from = await periodStart(ctx, period);
  const sum = await summary(ctx, from);
  const nm = await names(ctx);
  const sellers = [...(await bySeller(ctx, from))].map(([id, r]) => ({
    employee_id: id || null, name: nm.get(id) ?? 'Сотрудник удалён', checks: r.checks, value: r.sum,
  }));
  return {
    period,
    from: ctx.clock.date(from),
    to: ctx.clock.date(ctx.clock.today()),
    summary: sum,
    series: await series(ctx, period, from),
    by_payment: await byPayment(ctx, from, sum.revenue),
    by_seller: sellers.sort((a, b) => b.value - a.value),
    top: await topProducts(ctx, from),
    low_stock: await lowStock(ctx),
    warehouse: await warehouse(ctx),
  };
}

export async function recentSales(ctx, limit, employeeId = null) {
  const where = employeeId ? ' AND employee_id = ?' : '';
  const params = employeeId ? [employeeId] : [];
  const rows = await ctx.db.all(
    `SELECT * FROM kassa_sales WHERE store_id = ?${where} ORDER BY created_at DESC, id DESC LIMIT ?`,
    ctx.store.id, ...params, limit,
  );
  return P.saleSummaries(ctx, rows);
}

export async function dashboard(ctx) {
  return {
    today: await summary(ctx, ctx.clock.today()),
    low_stock: await lowStock(ctx),
    recent_sales: await recentSales(ctx, 8),
  };
}

/** Популярные за 30 дней товары в наличии, дополненные остальными по алфавиту. */
export async function popular(ctx, limit = 12) {
  const sid = ctx.store.id;
  const rows = await ctx.db.all(
    `SELECT kassa_sale_items.product_id FROM kassa_sale_items
     INNER JOIN kassa_sales ON kassa_sales.id = kassa_sale_items.sale_id
     INNER JOIN kassa_products ON kassa_products.id = kassa_sale_items.product_id
     WHERE kassa_sales.created_at >= ? AND kassa_products.stock > ? AND kassa_sale_items.store_id = ?
     GROUP BY kassa_sale_items.product_id ORDER BY SUM(kassa_sale_items.qty) DESC LIMIT ?`,
    toDb(ctx.clock.addDays(ctx.clock.today(), -29)), 0, sid, limit,
  );
  let ids = rows.map((r) => +r.product_id);
  if (ids.length < limit) {
    const not = ids.length ? `id NOT IN (${ids.map(() => '?').join(', ')})` : '1 = 1';
    const more = await ctx.db.all(
      `SELECT id FROM kassa_products WHERE stock > ? AND ${not} AND store_id = ? ORDER BY name ASC LIMIT ?`,
      0, ...ids, sid, limit - ids.length,
    );
    ids = ids.concat(more.map((r) => r.id));
  }
  return ids;
}

// ---------------------------------------------------------------- товар и сотрудники

export async function productDetail(ctx, p) {
  const [[sold]] = await ctx.db.read([
    `SELECT COALESCE(SUM(kassa_sale_items.qty), 0) AS q, COALESCE(SUM(kassa_sale_items.qty * kassa_sale_items.price), 0) AS s
     FROM kassa_sale_items INNER JOIN kassa_sales ON kassa_sales.id = kassa_sale_items.sale_id
     WHERE kassa_sale_items.product_id = ? AND kassa_sales.created_at >= ? AND kassa_sale_items.store_id = ?`,
    p.id, toDb(ctx.clock.addDays(ctx.clock.today(), -29)), ctx.store.id,
  ]);
  return {
    product: P.product(p),
    sold_30d: { qty: +sold.q, sum: +sold.s },
    moves: await productMoves(ctx, p.id, 8),
  };
}

/** Движение товара: продажи (−), возвраты и приходы (+), расхождения инвентаризаций. */
async function productMoves(ctx, productId, limit) {
  const nm = await names(ctx);
  const sid = ctx.store.id;
  const pick = (doc, items, fk, qtySql, extra = '') => [
    `SELECT ${doc}.id AS id, ${doc}.number AS number, ${doc}.created_at AS created_at, ${doc}.employee_id AS employee_id, ${qtySql} AS qty
     FROM ${items} INNER JOIN ${doc} ON ${doc}.id = ${items}.${fk}
     WHERE ${items}.product_id = ?${extra} AND ${items}.store_id = ? ORDER BY ${doc}.created_at DESC LIMIT ?`,
    productId, sid, limit,
  ];
  const lists = await ctx.db.read(
    pick('kassa_sales', 'kassa_sale_items', 'sale_id', '-kassa_sale_items.qty'),
    pick('kassa_returns', 'kassa_return_items', 'return_id', 'kassa_return_items.qty'),
    pick('kassa_incomes', 'kassa_income_items', 'income_id', 'kassa_income_items.qty'),
    pick('kassa_audits', 'kassa_audit_items', 'audit_id', '(kassa_audit_items.actual - kassa_audit_items.expected)', ' AND kassa_audit_items.actual != kassa_audit_items.expected'),
  );
  const moves = [];
  ['sale', 'ret', 'inc', 'aud'].forEach((type, i) => {
    for (const r of lists[i]) {
      const t = fromDb(r.created_at);
      moves.push({
        type, id: +r.id, number: +r.number, qty: +r.qty,
        employee: r.employee_id ? nm.get(r.employee_id) ?? null : null,
        created_at: ctx.clock.iso(t), ts: Math.floor(t / 1000),
      });
    }
  });
  return moves.sort((a, b) => b.ts - a.ts).slice(0, limit).map(({ ts, ...m }) => m); // eslint-disable-line no-unused-vars
}

/** Статистика сотрудников за сегодня и 30 дней. */
export async function employees(ctx) {
  const c = ctx.clock;
  const today = await bySeller(ctx, c.today());
  const month = await bySeller(ctx, c.addDays(c.today(), -29));
  const rows = await ctx.db.all(
    `SELECT * FROM kassa_employees WHERE (store_id = ? OR store_id IS NULL)
     ORDER BY active DESC, CASE WHEN role = 'owner' THEN 0 ELSE 1 END, name ASC`,
    ctx.store.id,
  );
  const zero = () => ({ checks: 0, sum: 0 });
  return rows.map((e) => ({ ...P.employee(e), today: today.get(e.id) ?? zero(), month: month.get(e.id) ?? zero() }));
}

export async function employeeDetail(ctx, e) {
  const c = ctx.clock;
  const zero = () => ({ checks: 0, sum: 0 });
  return {
    employee: P.employee(e),
    stats: {
      today: (await bySeller(ctx, c.today())).get(e.id) ?? zero(),
      week: (await bySeller(ctx, c.addDays(c.today(), -6))).get(e.id) ?? zero(),
      month: (await bySeller(ctx, c.addDays(c.today(), -29))).get(e.id) ?? zero(),
    },
    recent_sales: await recentSales(ctx, 10, e.id),
  };
}

// ---------------------------------------------------------------- журнал

const TABLES = { sale: 'kassa_sales', ret: 'kassa_returns', inc: 'kassa_incomes', aud: 'kassa_audits' };
const ITEMS = {
  sale: ['kassa_sale_items', 'sale_id'], ret: ['kassa_return_items', 'return_id'],
  inc: ['kassa_income_items', 'income_id'], aud: ['kassa_audit_items', 'audit_id'],
};
const TEXT_COLUMNS = { sale: ['customer'], ret: ['reason'], inc: ['supplier'], aud: [] };

/** Условие поиска (searchSales / searchDocs) и его параметры. */
function search(ctx, type, q) {
  if (q === '') return ['', []];
  const t = TABLES[type];
  const [items, fk] = ITEMS[type];
  const like = `%${q}%`;
  const parts = [];
  const params = [];
  if (/^\d+$/.test(q)) {
    parts.push(`${t}.number = ?`);
    params.push(Number.isSafeInteger(+q) ? +q : q);
    if (type === 'ret') {
      parts.push(`EXISTS (SELECT * FROM kassa_sales WHERE kassa_returns.sale_id = kassa_sales.id AND number = ? AND kassa_sales.store_id = ?)`);
      params.push(q, ctx.store.id);
    }
  }
  for (const col of TEXT_COLUMNS[type]) {
    parts.push(`${t}.${col} LIKE ?`);
    params.push(like);
  }
  parts.push(`EXISTS (SELECT * FROM kassa_employees WHERE ${t}.employee_id = kassa_employees.id AND name LIKE ? AND (kassa_employees.store_id = ? OR kassa_employees.store_id IS NULL))`);
  params.push(like, ctx.store.id);
  parts.push(`EXISTS (SELECT * FROM ${items} WHERE ${t}.id = ${items}.${fk} AND name LIKE ? AND ${items}.store_id = ?)`);
  params.push(like, ctx.store.id);
  return [` AND (${parts.join(' OR ')})`, params];
}

/** ltrim($q, '№') PHP: снимает ведущие байты из «№» (E2 84 96). */
function stripNumberSign(q) {
  const bytes = new TextEncoder().encode(q);
  let i = 0;
  while (i < bytes.length && (bytes[i] === 0xe2 || bytes[i] === 0x84 || bytes[i] === 0x96)) i++;
  return new TextDecoder().decode(bytes.slice(i));
}

export async function journal(ctx, type, query, offset, limit) {
  const q = phpTrim(stripNumberSign(phpTrim(query)));
  const sid = ctx.store.id;
  const kinds = ['sale', 'ret', 'inc', 'aud'];
  const counts = {};
  const countQueries = kinds.map((k) => {
    const [where, params] = search(ctx, k, q);
    return [`SELECT COUNT(*) AS c FROM ${TABLES[k]} WHERE ${TABLES[k]}.store_id = ?${where}`, sid, ...params];
  });
  const countRows = await ctx.db.read(...countQueries);
  kinds.forEach((k, i) => {
    counts[k] = +countRows[i][0].c;
  });
  counts.all = counts.sale + counts.ret + counts.inc + counts.aud;

  const selected = type === 'all' ? kinds : [type];
  const entries = [];
  for (const k of selected) {
    const [where, params] = search(ctx, k, q);
    const docs = await ctx.db.all(
      `SELECT ${TABLES[k]}.* FROM ${TABLES[k]} WHERE ${TABLES[k]}.store_id = ?${where} ORDER BY created_at DESC, id DESC LIMIT ?`,
      sid, ...params, offset + limit,
    );
    entries.push(...(await journalEntries(ctx, k, docs)));
  }
  const page = entries.sort((a, b) => cmpTuple([b.ts, b.id], [a.ts, a.id])).slice(offset, offset + limit);

  const days = {};
  for (const e of page) {
    if (days[e.day]) continue;
    const start = ctx.clock.parseDay(e.day);
    const range = [toDb(start), toDb(ctx.clock.addDays(start, 1))];
    const [[s], [r]] = await ctx.db.read(
      ['SELECT SUM(total) AS t FROM kassa_sales WHERE created_at >= ? AND created_at < ? AND store_id = ?', ...range, sid],
      ['SELECT SUM(total) AS t FROM kassa_returns WHERE created_at >= ? AND created_at < ? AND store_id = ?', ...range, sid],
    );
    days[e.day] = { net: (+s.t || 0) - (+r.t || 0) };
  }

  return {
    entries: page.map(({ ts, ...e }) => e), // eslint-disable-line no-unused-vars
    counts,
    total: type === 'all' ? counts.all : counts[type],
    days: assoc(days),
  };
}

async function journalEntries(ctx, type, docs) {
  if (!docs.length) return [];
  const emps = await P.employeesById(ctx, docs.map((d) => d.employee_id));
  const ids = docs.map((d) => d.id);
  const list = ids.map(() => '?').join(', ');
  const sid = ctx.store.id;
  let extra = new Map();
  if (type === 'sale') {
    const rows = await ctx.db.all(`SELECT sale_id AS id, SUM(shortage) AS v FROM kassa_sale_items WHERE sale_id IN (${list}) AND store_id = ? GROUP BY sale_id`, ...ids, sid);
    extra = new Map(rows.map((r) => [r.id, r.v]));
  } else if (type === 'ret') {
    const saleIds = [...new Set(docs.map((d) => d.sale_id))];
    const rows = await ctx.db.all(`SELECT id, number FROM kassa_sales WHERE id IN (${saleIds.map(() => '?').join(', ')}) AND store_id = ?`, ...saleIds, sid);
    extra = new Map(rows.map((r) => [r.id, r.number]));
  } else if (type === 'inc') {
    const rows = await ctx.db.all(`SELECT income_id AS id, SUM(qty) AS v FROM kassa_income_items WHERE income_id IN (${list}) AND store_id = ? GROUP BY income_id`, ...ids, sid);
    extra = new Map(rows.map((r) => [r.id, r.v]));
  } else {
    const rows = await ctx.db.all(`SELECT * FROM kassa_audit_items WHERE audit_id IN (${list}) AND store_id = ? ORDER BY id`, ...ids, sid);
    for (const r of rows) {
      if (!extra.has(r.audit_id)) extra.set(r.audit_id, []);
      extra.get(r.audit_id).push(r);
    }
  }
  return docs.map((d) => {
    const t = fromDb(d.created_at);
    const base = {
      type, id: d.id, number: d.number, created_at: ctx.clock.iso(t), day: ctx.clock.date(t),
      ts: Math.floor(t / 1000), employee: emps.get(d.employee_id)?.name ?? null,
    };
    if (type === 'sale') {
      return { ...base, payment: d.payment, customer: d.customer ?? null, total: d.total, offline: !!d.synced_at, conflict: P.saleConflict(d, extra.get(d.id) ?? 0) };
    }
    if (type === 'ret') return { ...base, sale_number: extra.get(d.sale_id) ?? null, reason: d.reason, total: d.total };
    if (type === 'inc') return { ...base, supplier: d.supplier ?? null, total: d.total, units: +(extra.get(d.id) ?? 0) };
    const st = P.auditStats(extra.get(d.id) ?? []);
    return { ...base, checked: st.checked, shortage_qty: st.shortage_qty, surplus_qty: st.surplus_qty };
  });
}

// ---------------------------------------------------------------- прогнозы

export const HISTORY_DAYS = 28;
export const HORIZON_DAYS = 14;
const MIN_TREND_DAYS = 14;
const TREND_CAP = 0.5;
export const THRESHOLDS = [3, 7, 14];
export const DEFAULT_THRESHOLD = 7;
export const DEAD_DAYS = [30, 60, 90];
export const DEFAULT_DEAD_DAYS = 30;

/** Прогноз по дневному ряду продаж (от старых дней к новым). */
export function fromSeries(daily, horizon = HORIZON_DAYS) {
  const n = daily.length;
  if (n === 0) return { days: 0, avg_7: 0, avg: 0, slope: 0, trend_pct: null, rate: 0 };
  const mean = daily.reduce((a, b) => a + b, 0) / n;
  const week = daily.slice(-7);
  const avg7 = week.reduce((a, b) => a + b, 0) / week.length;
  let slope = 0;
  if (n >= MIN_TREND_DAYS) {
    const tMean = (n - 1) / 2;
    let num = 0;
    let den = 0;
    daily.forEach((y, t) => {
      num += (t - tMean) * (y - mean);
      den += (t - tMean) ** 2;
    });
    slope = num / den;
  }
  const cap = TREND_CAP * mean;
  const shift = Math.max(-cap, Math.min(cap, (slope * (n + horizon)) / 2));
  return {
    days: n,
    avg_7: avg7,
    avg: mean,
    slope,
    trend_pct: n >= MIN_TREND_DAYS && mean > 0 ? phpRound(((slope * 7) / mean) * 100) : null,
    rate: Math.max(0, mean + shift),
  };
}

function forecast(ctx, p, daily) {
  const f = fromSeries(daily);
  const rate = f.rate;
  const daysLeft = rate > 0 ? Math.floor(p.stock / rate) : null;
  const need = rate > 0 ? rate * HORIZON_DAYS + p.min_stock - p.stock : 0;
  const order = need > 0 ? Math.ceil(need - 1e-9) : 0;
  return {
    product_id: p.id,
    name: p.name,
    category: p.category,
    stock: p.stock,
    min_stock: p.min_stock,
    buy_price: p.buy_price,
    history_days: f.days,
    avg_7: phpRound(f.avg_7, 2),
    avg_28: phpRound(f.avg, 2),
    trend_pct: f.trend_pct,
    per_day: phpRound(rate, 2),
    forecast_qty: phpRound(rate * HORIZON_DAYS),
    horizon_days: HORIZON_DAYS,
    days_left: daysLeft,
    runs_out_on: daysLeft !== null ? ctx.clock.date(ctx.clock.addDays(ctx.clock.today(), daysLeft)) : null,
    order_qty: order,
    order_sum: order * p.buy_price,
  };
}

/** Ряд товара: дни окна начиная с дня создания товара. */
function seriesFor(ctx, p, bucket) {
  const c = ctx.clock;
  const from = c.addDays(c.today(), -HISTORY_DAYS);
  const created = c.startOfDay(fromDb(p.created_at) ?? c.now());
  const start = Math.max(0, c.dayNumber(created) - c.dayNumber(from));
  return (bucket ?? new Array(HISTORY_DAYS).fill(0)).slice(start);
}

/** Продажи по дням окна: product_id → [день 0 … день 27] (дни — в поясе магазина). */
async function buckets(ctx, productId = null) {
  const c = ctx.clock;
  const today = c.today();
  const from = c.addDays(today, -HISTORY_DAYS);
  const rows = await ctx.db.all(
    `SELECT kassa_sale_items.product_id AS pid, kassa_sales.created_at AS at, kassa_sale_items.qty AS qty
     FROM kassa_sale_items INNER JOIN kassa_sales ON kassa_sales.id = kassa_sale_items.sale_id
     WHERE kassa_sales.created_at >= ? AND kassa_sales.created_at < ? AND kassa_sale_items.product_id IS NOT NULL
     ${productId ? 'AND kassa_sale_items.product_id = ?' : ''} AND kassa_sale_items.store_id = ?`,
    toDb(from), toDb(today), ...(productId ? [productId] : []), ctx.store.id,
  );
  const fromDay = c.dayNumber(from);
  const out = new Map();
  for (const r of rows) {
    const day = c.dayNumber(c.startOfDay(fromDb(r.at))) - fromDay;
    if (day < 0 || day >= HISTORY_DAYS) continue;
    if (!out.has(r.pid)) out.set(r.pid, new Array(HISTORY_DAYS).fill(0));
    out.get(r.pid)[day] += r.qty;
  }
  return out;
}

export async function productForecast(ctx, p) {
  const b = await buckets(ctx, p.id);
  return forecast(ctx, p, seriesFor(ctx, p, b.get(p.id) ?? null));
}

export async function forecastReport(ctx, threshold = DEFAULT_THRESHOLD, deadDays = DEFAULT_DEAD_DAYS) {
  const c = ctx.clock;
  const today = c.today();
  const b = await buckets(ctx);
  const lastRows = await ctx.db.all(
    `SELECT kassa_sale_items.product_id AS pid, MAX(kassa_sales.created_at) AS last_at
     FROM kassa_sale_items INNER JOIN kassa_sales ON kassa_sales.id = kassa_sale_items.sale_id
     WHERE kassa_sale_items.product_id IS NOT NULL AND kassa_sale_items.store_id = ? GROUP BY kassa_sale_items.product_id`,
    ctx.store.id,
  );
  const lastSales = new Map(lastRows.map((r) => [r.pid, r.last_at]));
  const running = [];
  const dead = [];
  const products = await ctx.db.all('SELECT * FROM kassa_products WHERE store_id = ? ORDER BY name ASC', ctx.store.id);
  for (const p of products) {
    const f = forecast(ctx, p, seriesFor(ctx, p, b.get(p.id) ?? null));
    if (f.days_left !== null && f.days_left < threshold) running.push(f);
    if (p.stock > 0) {
      const last = lastSales.has(p.id) ? fromDb(lastSales.get(p.id)) : null;
      const idleFrom = c.startOfDay(last ?? fromDb(p.created_at) ?? c.now());
      const idle = c.dayNumber(today) - c.dayNumber(idleFrom);
      if (idle >= deadDays) {
        dead.push({
          product_id: p.id, name: p.name, category: p.category, stock: p.stock, buy_price: p.buy_price,
          last_sale_at: last !== null ? c.iso(last) : null, idle_days: idle, frozen: p.stock * p.buy_price,
        });
      }
    }
  }
  running.sort((a, b2) => cmpTuple([a.days_left, -a.per_day], [b2.days_left, -b2.per_day]));
  dead.sort((a, b2) => cmpTuple([-a.frozen, a.name], [-b2.frozen, b2.name]));
  const sum = (list, k) => list.reduce((a, x) => a + x[k], 0);
  return {
    threshold,
    dead_days: deadDays,
    history_days: HISTORY_DAYS,
    horizon_days: HORIZON_DAYS,
    date: c.date(today),
    running_out: running,
    dead,
    totals: {
      running_out: running.length,
      order_units: sum(running, 'order_qty'),
      order_sum: sum(running, 'order_sum'),
      dead: dead.length,
      dead_units: sum(dead, 'stock'),
      dead_frozen: sum(dead, 'frozen'),
    },
  };
}

export async function forecastOverview(ctx, threshold = DEFAULT_THRESHOLD, deadDays = DEFAULT_DEAD_DAYS) {
  const r = await forecastReport(ctx, threshold, deadDays);
  return {
    threshold,
    dead_days: deadDays,
    running_out_count: r.totals.running_out,
    running_out: r.running_out.slice(0, 3).map((f) => ({
      product_id: f.product_id, name: f.name, stock: f.stock, per_day: f.per_day, days_left: f.days_left, order_qty: f.order_qty,
    })),
    order_sum: r.totals.order_sum,
    dead_count: r.totals.dead,
    dead_frozen: r.totals.dead_frozen,
  };
}

export { phpTrim };
