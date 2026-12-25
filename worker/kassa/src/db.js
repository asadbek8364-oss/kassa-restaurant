// Доступ к D1. В D1 нет интерактивных транзакций, поэтому операции с остатками и деньгами
// выполняются одним db.batch() (он атомарен): данные читаются заранее, а первой командой пакета
// счётчик номеров магазина сверяется с прочитанным. Если за это время в магазине провели другой
// документ, сверка роняет весь пакет (NOT NULL), и операция повторяется на свежих данных.

/**
 * Список id одним параметром: D1 принимает не больше 100 параметров на запрос.
 * db.all(`… WHERE id IN ${IDS} AND store_id = ?`, idList(ids), storeId)
 */
export const IDS = '(SELECT value FROM json_each(?))';
export const idList = (ids) => JSON.stringify(ids);

const norm = (v) => (v === undefined ? null : typeof v === 'boolean' ? (v ? 1 : 0) : v);

export class Db {
  constructor(d1) {
    this.d1 = d1;
  }

  stmt(sql, ...params) {
    return this.d1.prepare(sql).bind(...params.map(norm));
  }

  async all(sql, ...params) {
    const r = await this.stmt(sql, ...params).all();
    return r.results || [];
  }

  async first(sql, ...params) {
    return (await this.stmt(sql, ...params).first()) ?? null;
  }

  async value(sql, ...params) {
    const row = await this.first(sql, ...params);
    return row ? Object.values(row)[0] : null;
  }

  async run(sql, ...params) {
    return this.stmt(sql, ...params).run();
  }

  async batch(statements) {
    if (!statements.length) return [];
    return this.d1.batch(statements);
  }

  /** Несколько чтений в одной транзакции: согласованный снимок. */
  async read(...queries) {
    const res = await this.batch(queries.map(([sql, ...params]) => this.stmt(sql, ...params)));
    return res.map((r) => r.results || []);
  }
}

/** Пакет не прошёл из-за параллельной операции — можно повторить. */
export const isConflict = (e) => /NOT NULL constraint failed: kassa_stores\.|FOREIGN KEY constraint failed|SQLITE_BUSY|database is locked/i.test(String(e && e.message));

export const isUnique = (e, what) => new RegExp(`UNIQUE constraint failed: ${what.replace(/\./g, '\\.')}`, 'i').test(String(e && e.message));

/**
 * Повторяет операцию при конфликте с параллельной записью. attempt() читает данные, проверяет их
 * и выполняет пакет; ошибки проверки (422) пробрасываются сразу.
 */
export async function retrying(attempt, tries = 6) {
  for (let i = 1; ; i++) {
    try {
      return await attempt();
    } catch (e) {
      if (i >= tries || !isConflict(e)) throw e;
      await new Promise((r) => setTimeout(r, 15 * i + Math.floor(Math.random() * 20)));
    }
  }
}

const COUNTERS = ['next_sale_no', 'next_return_no', 'next_income_no', 'next_audit_no', 'next_order_no'];

/**
 * Первая команда пакета: следующий номер документа (sale | return | income | audit) и сверка
 * всех счётчиков магазина с прочитанными. Расхождение → NULL в NOT NULL → пакет откатывается.
 */
export function takeNumber(db, store, kind, now) {
  const col = `next_${kind}_no`;
  const cond = COUNTERS.map((c) => `${c} = ?`).join(' AND ');
  return db.stmt(
    `UPDATE kassa_stores SET ${col} = CASE WHEN ${cond} THEN ${col} + 1 ELSE NULL END, updated_at = ? WHERE id = ?`,
    ...COUNTERS.map((c) => store[c]), now, store.id,
  );
}

/** Строка магазина со всеми счётчиками. */
export const STORE_SQL = 'SELECT * FROM kassa_stores WHERE id = ?';
