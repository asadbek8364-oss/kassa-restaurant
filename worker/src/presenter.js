// JSON для клиента — порт App\Support\Kassa\Presenter вместе с загрузкой связей (with/withSum/loadMissing).
// Связи читаются в магазине запроса: позиции и документы — store_id магазина, сотрудники — его и владельцы.

import { fromDb } from './clock.js';
import { phpRound } from './util.js';

const inList = (ids) => ids.map(() => '?').join(', ') || 'NULL';
const uniq = (xs) => [...new Set(xs.filter((x) => x !== null && x !== undefined))];

export const bool = (v) => !!v && v !== '0';

export function store(s) {
  return { id: s.id, name: s.name, address: s.address ?? null, is_demo: bool(s.is_demo) };
}

export function employee(e) {
  return e ? { id: e.id, name: e.name, role: e.role, phone: e.phone ?? null, active: e.active == null ? null : bool(e.active) } : null;
}

const who = (e) => (e ? { id: e.id, name: e.name } : null);

export function product(p) {
  return {
    id: p.id,
    name: p.name,
    category: p.category,
    barcode: p.barcode,
    buy_price: p.buy_price,
    sell_price: p.sell_price,
    stock: p.stock,
    min_stock: p.min_stock,
    is_low: p.stock <= p.min_stock,
    margin_pct: p.buy_price > 0 ? phpRound(((p.sell_price - p.buy_price) / p.buy_price) * 100) : null,
  };
}

export const products = (list) => list.map(product);

/** Сотрудники по id в области видимости магазина (его сотрудники и владельцы). */
export async function employeesById(ctx, ids) {
  const list = uniq(ids);
  if (!list.length) return new Map();
  const rows = await ctx.db.all(
    `SELECT * FROM kassa_employees WHERE id IN (${inList(list)}) AND (store_id = ? OR store_id IS NULL)`,
    ...list, ctx.store.id,
  );
  return new Map(rows.map((r) => [r.id, r]));
}

/** Сводки чеков: сотрудник, units, refunds_count и shortage_units одним набором запросов. */
export async function saleSummaries(ctx, sales, extra = {}) {
  if (!sales.length) return [];
  const ids = sales.map((s) => s.id);
  const sid = ctx.store.id;
  const [items, refunds] = await ctx.db.read(
    [`SELECT sale_id, SUM(qty) AS units, SUM(shortage) AS shortage FROM kassa_sale_items WHERE sale_id IN (${inList(ids)}) AND store_id = ? GROUP BY sale_id`, ...ids, sid],
    [`SELECT sale_id, COUNT(*) AS c FROM kassa_returns WHERE sale_id IN (${inList(ids)}) AND store_id = ? GROUP BY sale_id`, ...ids, sid],
  );
  const units = new Map(items.map((r) => [r.sale_id, r]));
  const refundCount = new Map(refunds.map((r) => [r.sale_id, r.c]));
  const emps = await employeesById(ctx, sales.map((s) => s.employee_id));
  return sales.map((s) => saleSummary(ctx, s, {
    employee: emps.get(s.employee_id) ?? null,
    units: units.get(s.id)?.units ?? 0,
    shortage: units.get(s.id)?.shortage ?? 0,
    hasRefund: (refundCount.get(s.id) ?? 0) > 0,
    ...extra,
  }));
}

export function saleConflict(s, shortage) {
  if (!s.synced_at) return false;
  return (+shortage || 0) > 0 || (s.client_total !== null && s.client_total !== undefined && s.client_total !== s.total);
}

export function saleSummary(ctx, s, { employee: e, units, shortage, hasRefund }) {
  const t = fromDb(s.created_at);
  return {
    id: s.id,
    number: s.number,
    created_at: ctx.clock.iso(t),
    day: ctx.clock.date(t),
    employee: who(e),
    customer: s.customer ?? null,
    payment: s.payment,
    total: s.total,
    units: +units || 0,
    has_refund: !!hasRefund,
    offline: !!s.synced_at,
    conflict: saleConflict(s, shortage),
  };
}

/** Полный чек: позиции с возвращённым количеством, возвраты по чеку. */
export async function sale(ctx, s) {
  const sid = ctx.store.id;
  const [items, returned, refunds] = await ctx.db.read(
    ['SELECT * FROM kassa_sale_items WHERE sale_id = ? AND store_id = ? ORDER BY id', s.id, sid],
    [`SELECT ri.sale_item_id AS id, SUM(ri.qty) AS q FROM kassa_return_items ri
      WHERE ri.store_id = ? AND ri.sale_item_id IN (SELECT id FROM kassa_sale_items WHERE sale_id = ? AND store_id = ?)
      GROUP BY ri.sale_item_id`, sid, s.id, sid],
    ['SELECT id, number, created_at, total FROM kassa_returns WHERE sale_id = ? AND store_id = ? ORDER BY id', s.id, sid],
  );
  const back = new Map(returned.map((r) => [r.id, +r.q || 0]));
  const emps = await employeesById(ctx, [s.employee_id]);
  const sum = (k) => items.reduce((a, i) => a + i[k], 0);
  return {
    ...saleSummary(ctx, s, { employee: emps.get(s.employee_id), units: sum('qty'), shortage: sum('shortage'), hasRefund: refunds.length > 0 }),
    received: s.received ?? null,
    change: s.change_amount,
    synced_at: s.synced_at ? ctx.clock.iso(fromDb(s.synced_at)) : null,
    client_total: s.client_total ?? null,
    items: items.map((i) => {
      const r = back.get(i.id) ?? 0;
      return {
        id: i.id, product_id: i.product_id, name: i.name, qty: i.qty, price: i.price, sum: i.qty * i.price,
        returned: r, returnable: i.qty - r, shortage: i.shortage,
      };
    }),
    refunds: refunds.map((r) => ({ id: r.id, number: r.number, created_at: ctx.clock.iso(fromDb(r.created_at)), total: r.total })),
  };
}

const docHead = (ctx, d, emps) => {
  const t = fromDb(d.created_at);
  return { id: d.id, number: d.number, created_at: ctx.clock.iso(t), day: ctx.clock.date(t), employee: who(emps.get(d.employee_id)) };
};

async function itemsOf(ctx, table, fk, ids) {
  if (!ids.length) return new Map();
  const rows = await ctx.db.all(`SELECT * FROM ${table} WHERE ${fk} IN (${inList(ids)}) AND store_id = ? ORDER BY id`, ...ids, ctx.store.id);
  const map = new Map(ids.map((id) => [id, []]));
  for (const r of rows) map.get(r[fk]).push(r);
  return map;
}

export async function refunds(ctx, list, withItems = true) {
  if (!list.length) return [];
  const saleIds = uniq(list.map((r) => r.sale_id));
  const sales = saleIds.length
    ? await ctx.db.all(`SELECT id, number FROM kassa_sales WHERE id IN (${inList(saleIds)}) AND store_id = ?`, ...saleIds, ctx.store.id)
    : [];
  const numbers = new Map(sales.map((s) => [s.id, s.number]));
  const emps = await employeesById(ctx, list.map((r) => r.employee_id));
  const items = withItems ? await itemsOf(ctx, 'kassa_return_items', 'return_id', list.map((r) => r.id)) : null;
  return list.map((r) => {
    const { id, number, created_at, day, employee: e } = docHead(ctx, r, emps);
    const data = {
      id, number, created_at, day, sale_id: r.sale_id, sale_number: numbers.get(r.sale_id) ?? null,
      employee: e, payment: r.payment, reason: r.reason, total: r.total,
    };
    if (withItems) {
      data.items = items.get(r.id).map((i) => ({ product_id: i.product_id, name: i.name, qty: i.qty, price: i.price, sum: i.qty * i.price }));
    }
    return data;
  });
}

export async function incomes(ctx, list, withItems = true) {
  if (!list.length) return [];
  const emps = await employeesById(ctx, list.map((d) => d.employee_id));
  const items = await itemsOf(ctx, 'kassa_income_items', 'income_id', list.map((d) => d.id));
  return list.map((d) => {
    const its = items.get(d.id);
    const data = { ...docHead(ctx, d, emps), supplier: d.supplier ?? null, total: d.total, units: its.reduce((a, i) => a + i.qty, 0) };
    if (withItems) {
      data.items = its.map((i) => ({ product_id: i.product_id, name: i.name, qty: i.qty, cost: i.cost, sum: i.qty * i.cost }));
    }
    return data;
  });
}

export function auditStats(items) {
  let shortQty = 0;
  let surplusQty = 0;
  let shortSum = 0;
  let surplusSum = 0;
  for (const i of items) {
    const d = i.actual - i.expected;
    if (d < 0) {
      shortQty -= d;
      shortSum -= d * i.cost;
    } else if (d > 0) {
      surplusQty += d;
      surplusSum += d * i.cost;
    }
  }
  return {
    checked: items.length,
    matched: items.filter((i) => i.actual === i.expected).length,
    shortage_qty: shortQty,
    shortage_sum: shortSum,
    surplus_qty: surplusQty,
    surplus_sum: surplusSum,
  };
}

export async function audits(ctx, list, withItems = true) {
  if (!list.length) return [];
  const emps = await employeesById(ctx, list.map((a) => a.employee_id));
  const items = await itemsOf(ctx, 'kassa_audit_items', 'audit_id', list.map((a) => a.id));
  return list.map((a) => {
    const its = items.get(a.id);
    const data = { ...docHead(ctx, a, emps), ...auditStats(its) };
    if (withItems) {
      data.items = its.map((i) => ({ product_id: i.product_id, name: i.name, expected: i.expected, actual: i.actual, diff: i.actual - i.expected }));
    }
    return data;
  });
}
