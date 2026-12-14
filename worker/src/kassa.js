// Остатки и деньги: продажа, офлайн-чек, возврат, приход, инвентаризация, товары. Все расчёты на сервере: цены и себестоимость
// берутся из базы, итог и сдача считаются здесь, остаток не уходит ниже нуля.
// Каждая операция — один атомарный пакет D1 со сверкой счётчиков магазина (см. db.js).

import { parseClientDate, toDb } from './clock.js';
import { STORE_SQL, isUnique, retrying, takeNumber } from './db.js';
import { fail, mbHead, phpTrim, randomInt, toInt, toStr } from './util.js';

export const OFFLINE_MAX_AGE_DAYS = 30;
export const OPENING_SUPPLIER = 'Начальный остаток';
export const CATEGORIES = ['chargers', 'cables', 'cases', 'screen', 'audio', 'accessories'];
export const PAYMENTS = ['cash', 'card', 'qr'];
export const REASONS = ['Брак', 'Не подошёл', 'Передумал', 'Другое'];

const inList = (ids) => ids.map(() => '?').join(', ') || 'NULL';

/** Склеивает повторяющиеся строки в одну с суммой количества; порядок — по первому появлению. */
function sumBy(lines, key, field) {
  const out = new Map();
  for (const l of lines) {
    const id = toInt(l[key]);
    out.set(id, (out.get(id) ?? 0) + toInt(l[field]));
  }
  return out;
}

const cleanText = (v) => (v !== null && v !== undefined && phpTrim(v) !== '' ? phpTrim(v) : null);

// ---------------------------------------------------------------- EAN-13

export function checkDigit(first12) {
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += +first12[i] * (i % 2 ? 3 : 1);
  return (10 - (sum % 10)) % 10;
}

export const isValidEan = (code) => typeof code === 'string' && /^\d{13}$/.test(code) && checkDigit(code) === +code[12];

/** Убирает пробелы; 12-значный UPC-A дополняет ведущим нулём. */
export function normalizeEan(code) {
  const c = toStr(code).replace(/\s+/g, '');
  return /^\d{12}$/.test(c) ? `0${c}` : c;
}

export function internalEan() {
  const first12 = `200${String(randomInt(1000000000)).padStart(9, '0')}`;
  return first12 + checkDigit(first12);
}

export async function newBarcode(ctx) {
  for (;;) {
    const code = internalEan();
    if (!(await ctx.db.first('SELECT 1 FROM kassa_products WHERE barcode = ? AND store_id = ?', code, ctx.store.id))) return code;
  }
}

// ---------------------------------------------------------------- продажа

async function snapshot(ctx, ids) {
  const [stores, products] = await ctx.db.read(
    [STORE_SQL, ctx.store.id],
    [`SELECT * FROM kassa_products WHERE id IN (${inList(ids)}) AND store_id = ? ORDER BY id`, ...ids, ctx.store.id],
  );
  if (!stores[0]) throw new Error('store missing');
  return { store: stores[0], products: new Map(products.map((p) => [p.id, p])) };
}

const saleByUuid = (ctx, uuid) => ctx.db.first('SELECT * FROM kassa_sales WHERE uuid = ?', uuid);

/** Чек: [sale, изменённые товары, повтор запроса]. */
export async function sell(ctx, by, lines, payment, customer, received, clientUuid) {
  const sid = ctx.store.id;
  if (clientUuid) {
    const existing = await ctx.db.first('SELECT * FROM kassa_sales WHERE client_uuid = ? AND store_id = ?', clientUuid, sid);
    if (existing) return [existing, [], true];
  }
  const wanted = sumBy(lines, 'product_id', 'qty');

  try {
    return await retrying(async () => {
      const { store, products } = await snapshot(ctx, [...wanted.keys()]);
      let total = 0;
      let cost = 0;
      for (const [id, qty] of wanted) {
        const p = products.get(id) ?? fail('items', 'Товар удалён из каталога — уберите его из чека');
        if (qty > p.stock) fail('items', `Недостаточно «${p.name}»: на складе ${p.stock} шт`);
        total += qty * p.sell_price;
        cost += qty * p.buy_price;
      }
      let change = 0;
      let got = received;
      if (payment === 'cash') {
        got = got || total;
        if (got < total) fail('received', 'Получено меньше суммы чека');
        change = got - total;
      } else {
        got = null;
      }

      const now = toDb(ctx.clock.now());
      const uuid = crypto.randomUUID();
      const db = ctx.db;
      const stmts = [
        takeNumber(db, store, 'sale', now),
        db.stmt(
          `INSERT INTO kassa_sales (store_id, number, employee_id, customer, payment, total, cost_total, received, change_amount, client_uuid, uuid, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          sid, store.next_sale_no, by.id, cleanText(customer), payment, total, cost, got, change, clientUuid, uuid, now, now,
        ),
      ];
      for (const [id, qty] of wanted) {
        const p = products.get(id);
        stmts.push(db.stmt(
          `INSERT INTO kassa_sale_items (store_id, sale_id, product_id, name, qty, price, cost, uuid)
           VALUES (?, (SELECT id FROM kassa_sales WHERE uuid = ?), ?, ?, ?, ?, ?, ?)`,
          sid, uuid, p.id, p.name, qty, p.sell_price, p.buy_price, crypto.randomUUID(),
        ));
        stmts.push(db.stmt('UPDATE kassa_products SET stock = stock - ?, updated_at = ? WHERE id = ? AND store_id = ?', qty, now, p.id, sid));
        p.stock -= qty;
        p.updated_at = now;
      }
      await db.batch(stmts);
      return [await saleByUuid(ctx, uuid), [...products.values()], false];
    });
  } catch (e) {
    if (clientUuid && isUnique(e, 'kassa_sales.client_uuid')) {
      // тот же чек пришёл дважды одновременно — отдаём уже сохранённый
      const existing = await ctx.db.first('SELECT * FROM kassa_sales WHERE client_uuid = ? AND store_id = ?', clientUuid, sid);
      if (existing) return [existing, [], true];
    }
    throw e;
  }
}

/** Время офлайн-продажи по часам устройства; будущее или старше 30 дней → время сервера. */
function offlineTime(ctx, value) {
  const now = ctx.clock.now();
  const t = value ? parseClientDate(String(value)) : now;
  if (t === null) return now;
  return t > now || t < now - OFFLINE_MAX_AGE_DAYS * 86400000 ? now : t;
}

/**
 * Чек, пробитый без связи (правило конфликтов — docs/kassa-sklad.md, «Работа без связи»): принимается всегда,
 * товар списывается сколько есть, недостача — в shortage, цены и итог — по серверу.
 */
export async function syncOffline(ctx, by, data) {
  const uuidClient = data.client_uuid;
  const sid = ctx.store.id;
  const found = await ctx.db.first('SELECT * FROM kassa_sales WHERE client_uuid = ?', uuidClient);
  if (found) return [found, [], true];

  const lines = new Map();
  for (const l of Object.values(data.items)) {
    const id = toInt(l.product_id);
    if (!lines.has(id)) lines.set(id, { qty: 0, name: phpTrim(toStr(l.name ?? '')), price: toInt(l.price ?? 0) });
    lines.get(id).qty += toInt(l.qty);
  }
  const soldAt = offlineTime(ctx, data.sold_at ?? null);

  try {
    return await retrying(async () => {
      const { store, products } = await snapshot(ctx, [...lines.keys()]);
      const rows = [];
      let total = 0;
      let cost = 0;
      for (const [id, l] of lines) {
        const p = products.get(id);
        const row = p
          ? { product_id: p.id, name: p.name, price: p.sell_price, cost: p.buy_price, shortage: Math.max(0, l.qty - p.stock) }
          : { product_id: null, name: mbHead(l.name !== '' ? l.name : 'Удалённый товар', 80), price: l.price, cost: 0, shortage: l.qty };
        row.qty = l.qty;
        rows.push(row);
        total += l.qty * row.price;
        cost += l.qty * row.cost;
      }
      let received = null;
      let change = 0;
      if (data.payment === 'cash') {
        received = toInt(data.received ?? 0) || total;
        change = Math.max(0, received - total);
      }

      const now = toDb(ctx.clock.now());
      const uuid = crypto.randomUUID();
      const db = ctx.db;
      const stmts = [
        takeNumber(db, store, 'sale', now),
        db.stmt(
          `INSERT INTO kassa_sales (store_id, number, employee_id, customer, payment, total, cost_total, received, change_amount, client_uuid, client_total, synced_at, uuid, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          sid, store.next_sale_no, by.id, cleanText(data.customer ?? null), data.payment, total, cost, received, change,
          uuidClient, data.client_total !== null && data.client_total !== undefined ? toInt(data.client_total) : null, now, uuid, toDb(soldAt), now,
        ),
      ];
      for (const row of rows) {
        stmts.push(db.stmt(
          `INSERT INTO kassa_sale_items (store_id, sale_id, product_id, name, price, cost, shortage, qty, uuid)
           VALUES (?, (SELECT id FROM kassa_sales WHERE uuid = ?), ?, ?, ?, ?, ?, ?, ?)`,
          sid, uuid, row.product_id, row.name, row.price, row.cost, row.shortage, row.qty, crypto.randomUUID(),
        ));
        const p = row.product_id ? products.get(row.product_id) : null;
        const take = row.qty - row.shortage;
        if (p && take !== 0) {
          stmts.push(db.stmt('UPDATE kassa_products SET stock = stock - ?, updated_at = ? WHERE id = ? AND store_id = ?', take, now, p.id, sid));
          p.stock -= take;
          p.updated_at = now;
        }
      }
      await db.batch(stmts);
      return [await saleByUuid(ctx, uuid), [...products.values()], false];
    });
  } catch (e) {
    if (isUnique(e, 'kassa_sales.client_uuid')) {
      const existing = await ctx.db.first('SELECT * FROM kassa_sales WHERE client_uuid = ?', uuidClient);
      if (existing) return [existing, [], true];
    }
    throw e;
  }
}

// ---------------------------------------------------------------- возврат

/** Возврат по чеку: не больше купленного за вычетом возвращённого; цена — из чека; товар — на склад. */
export async function refund(ctx, by, sale, lines, reason) {
  const wanted = sumBy(lines, 'sale_item_id', 'qty');
  const ids = [...wanted.keys()];
  const sid = ctx.store.id;
  return retrying(async () => {
    const [stores, itemRows, returned, productRows] = await ctx.db.read(
      [STORE_SQL, sid],
      [`SELECT * FROM kassa_sale_items WHERE sale_id = ? AND id IN (${inList(ids)}) AND store_id = ?`, sale.id, ...ids, sid],
      [`SELECT sale_item_id, SUM(qty) AS qty FROM kassa_return_items WHERE sale_item_id IN (SELECT id FROM kassa_sale_items WHERE sale_id = ? AND id IN (${inList(ids)}) AND store_id = ?) AND store_id = ? GROUP BY sale_item_id`, sale.id, ...ids, sid, sid],
      [`SELECT * FROM kassa_products WHERE id IN (SELECT product_id FROM kassa_sale_items WHERE sale_id = ? AND id IN (${inList(ids)}) AND store_id = ? AND product_id IS NOT NULL) AND store_id = ? ORDER BY id`, sale.id, ...ids, sid, sid],
    );
    const store = stores[0];
    const items = new Map(itemRows.map((i) => [i.id, i]));
    const back = new Map(returned.map((r) => [r.sale_item_id, +r.qty || 0]));
    const products = new Map(productRows.map((p) => [p.id, p]));

    let total = 0;
    let cost = 0;
    for (const [itemId, qty] of wanted) {
      const item = items.get(itemId) ?? fail('items', `Этого товара нет в чеке №${sale.number}`);
      const left = item.qty - (back.get(itemId) ?? 0);
      if (qty > left) fail('items', `Нельзя вернуть больше, чем куплено: «${item.name}», доступно ${left} шт`);
      total += qty * item.price;
      cost += qty * item.cost;
    }

    const now = toDb(ctx.clock.now());
    const uuid = crypto.randomUUID();
    const db = ctx.db;
    const stmts = [
      takeNumber(db, store, 'return', now),
      db.stmt(
        `INSERT INTO kassa_returns (store_id, number, sale_id, employee_id, payment, reason, total, cost_total, uuid, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        sid, store.next_return_no, sale.id, by.id, sale.payment, reason, total, cost, uuid, now, now,
      ),
    ];
    for (const [itemId, qty] of wanted) {
      const item = items.get(itemId);
      stmts.push(db.stmt(
        `INSERT INTO kassa_return_items (store_id, return_id, sale_item_id, product_id, name, qty, price, cost)
         VALUES (?, (SELECT id FROM kassa_returns WHERE uuid = ?), ?, ?, ?, ?, ?, ?)`,
        sid, uuid, item.id, item.product_id, item.name, qty, item.price, item.cost,
      ));
      const p = products.get(item.product_id);
      if (p) {
        stmts.push(db.stmt('UPDATE kassa_products SET stock = stock + ?, updated_at = ? WHERE id = ? AND store_id = ?', qty, now, p.id, sid));
        p.stock += qty;
        p.updated_at = now;
      }
    }
    await db.batch(stmts);
    const ret = await ctx.db.first('SELECT * FROM kassa_returns WHERE uuid = ?', uuid);
    return [ret, [...products.values()]];
  });
}

// ---------------------------------------------------------------- приход и инвентаризация

function incomeStatements(ctx, store, by, supplier, qty, cost, products, now, productRef = null) {
  const db = ctx.db;
  const sid = ctx.store.id;
  const uuid = crypto.randomUUID();
  let total = 0;
  for (const [id, q] of qty) total += q * cost.get(id);
  const stmts = [
    takeNumber(db, store, 'income', now),
    db.stmt(
      `INSERT INTO kassa_incomes (store_id, number, employee_id, supplier, total, uuid, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      sid, store.next_income_no, by.id, cleanText(supplier), total, uuid, now, now,
    ),
  ];
  for (const [id, q] of qty) {
    const p = products.get(id);
    const c = cost.get(id);
    const pid = productRef ? '(SELECT id FROM kassa_products WHERE uuid = ?)' : '?';
    stmts.push(db.stmt(
      `INSERT INTO kassa_income_items (store_id, income_id, product_id, name, qty, cost)
       VALUES (?, (SELECT id FROM kassa_incomes WHERE uuid = ?), ${pid}, ?, ?, ?)`,
      sid, uuid, productRef ?? id, p.name, q, c,
    ));
    stmts.push(db.stmt(
      `UPDATE kassa_products SET stock = stock + ?, buy_price = CASE WHEN ? > 0 THEN ? ELSE buy_price END, updated_at = ?
       WHERE ${productRef ? 'uuid = ?' : 'id = ?'} AND store_id = ?`,
      q, c, c, now, productRef ?? id, sid,
    ));
    p.stock += q;
    if (c > 0) p.buy_price = c;
    p.updated_at = now;
  }
  return { stmts, uuid };
}

/** Приход: остатки растут; ненулевая закупочная цена становится текущей ценой товара. */
export async function receive(ctx, by, supplier, lines) {
  const qty = sumBy(lines, 'product_id', 'qty');
  const cost = new Map();
  for (const l of lines) cost.set(toInt(l.product_id), toInt(l.cost));
  return retrying(async () => {
    const { store, products } = await snapshot(ctx, [...qty.keys()]);
    for (const id of qty.keys()) {
      if (!products.has(id)) fail('items', 'Товар удалён из каталога — уберите его из прихода');
    }
    const now = toDb(ctx.clock.now());
    const { stmts, uuid } = incomeStatements(ctx, store, by, supplier, qty, cost, products, now);
    await ctx.db.batch(stmts);
    const income = await ctx.db.first('SELECT * FROM kassa_incomes WHERE uuid = ?', uuid);
    return [income, [...products.values()]];
  });
}

/** Инвентаризация: учётный остаток фиксируется на момент проведения, затем становится равен факту. */
export async function audit(ctx, by, counts) {
  const actual = new Map();
  for (const c of counts) actual.set(toInt(c.product_id), toInt(c.actual));
  const sid = ctx.store.id;
  return retrying(async () => {
    const { store, products } = await snapshot(ctx, [...actual.keys()]);
    const now = toDb(ctx.clock.now());
    const uuid = crypto.randomUUID();
    const db = ctx.db;
    const stmts = [
      takeNumber(db, store, 'audit', now),
      db.stmt('INSERT INTO kassa_audits (store_id, number, employee_id, uuid, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
        sid, store.next_audit_no, by.id, uuid, now, now),
    ];
    for (const [id, count] of actual) {
      const p = products.get(id);
      if (!p) continue; // товар удалили, пока шёл пересчёт
      stmts.push(db.stmt(
        `INSERT INTO kassa_audit_items (store_id, audit_id, product_id, name, expected, actual, cost)
         VALUES (?, (SELECT id FROM kassa_audits WHERE uuid = ?), ?, ?, ?, ?, ?)`,
        sid, uuid, p.id, p.name, p.stock, count, p.buy_price,
      ));
      if (p.stock !== count) {
        stmts.push(db.stmt('UPDATE kassa_products SET stock = ?, updated_at = ? WHERE id = ? AND store_id = ?', count, now, p.id, sid));
        p.stock = count;
        p.updated_at = now;
      }
    }
    await db.batch(stmts);
    const doc = await ctx.db.first('SELECT * FROM kassa_audits WHERE uuid = ?', uuid);
    return [doc, [...products.values()]];
  });
}

// ---------------------------------------------------------------- товар

/** Новый товар; начальный остаток оформляется приходом «Начальный остаток» в том же пакете. */
export async function createProduct(ctx, by, data, opening) {
  const sid = ctx.store.id;
  return retrying(async () => {
    const now = toDb(ctx.clock.now());
    const uuid = crypto.randomUUID();
    const db = ctx.db;
    const insert = db.stmt(
      `INSERT INTO kassa_products (store_id, name, category, barcode, buy_price, sell_price, stock, min_stock, uuid, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)`,
      sid, data.name, data.category, data.barcode, data.buy_price, data.sell_price, data.min_stock, uuid, now, now,
    );
    if (opening > 0) {
      const [stores] = await db.read([STORE_SQL, sid]);
      const p = { name: data.name, stock: 0, buy_price: data.buy_price };
      const { stmts } = incomeStatements(
        ctx, stores[0], by, OPENING_SUPPLIER, new Map([[0, opening]]), new Map([[0, data.buy_price]]), new Map([[0, p]]), now, uuid,
      );
      await db.batch([stmts[0], insert, ...stmts.slice(1)]);
    } else {
      await db.batch([insert]);
    }
    return db.first('SELECT * FROM kassa_products WHERE uuid = ?', uuid);
  });
}
