#!/usr/bin/env node
// Перенос данных кассы в D1 (схема — kassa/migrations). Команды выполняются из папки worker/.
//
//   node kassa/scripts/migrate-to-d1.mjs --from ../../kassa.sqlite --out ../../kassa-data.sql
//   node kassa/scripts/migrate-to-d1.mjs --from ../../kassa-backup.sql --out ../../kassa-data.sql   (выгрузка `wrangler d1 export`)
//
// Файлы с данными держите вне репозитория: в них имена и хеши PIN. Перенос по шагам — в worker/README.md.
//
// Источник — база Laravel (SQLite-файл) или выгрузка прежней базы D1 в SQL. Переносятся магазины, сотрудники
// (PIN — только хэши: bcrypt Laravel воркер принимает и при входе перехэширует), входы, товары и документы
// с прежними id. Недостающие в источнике колонки получают значения по умолчанию новой схемы (uuid сотрудников —
// новые). Временные данные (cache, блокировки PIN) не переносятся.
//
// Без флагов результат — INSERT-ы в пустую базу после `wrangler d1 migrations apply`.
// С --replace-schema — перенос на месте одним файлом: старые таблицы кассы удаляются, создаётся схема
// kassa/migrations (миграции отмечаются в d1_migrations), затем вставляются данные:
//   npx wrangler d1 export DB --remote -c kassa/wrangler.jsonc --output ../../kassa-backup.sql
//   node kassa/scripts/migrate-to-d1.mjs --from ../../kassa-backup.sql --out ../../kassa-migrate.sql --replace-schema
//   npx wrangler d1 execute DB --remote -c kassa/wrangler.jsonc --file ../../kassa-migrate.sql

import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const here = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS = join(here, '..', 'migrations');
const FILES = readdirSync(MIGRATIONS).filter((f) => f.endsWith('.sql')).sort();
const SCHEMA = FILES.map((f) => readFileSync(join(MIGRATIONS, f), 'utf8').trim()).join('\n\n');

/** Порядок вставки: родительские таблицы раньше дочерних (внешние ключи D1 проверяет всегда). */
export const TABLES = [
  'kassa_stores', 'kassa_employees', 'kassa_tokens', 'kassa_products', 'kassa_sales', 'kassa_sale_items',
  'kassa_returns', 'kassa_return_items', 'kassa_incomes', 'kassa_income_items', 'kassa_audits', 'kassa_audit_items',
];

const DATETIME = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/;

/** Даты — в формате Laravel «Y-m-d H:i:s» UTC (ISO с поясом из прежней базы переводится в UTC). */
export function dbDate(v) {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number') return new Date(v > 1e12 ? v : v * 1000).toISOString().slice(0, 19).replace('T', ' ');
  const m = DATETIME.exec(String(v).trim());
  if (!m) return String(v);
  if (!m[7]) return `${m[1]}-${m[2]}-${m[3]} ${m[4]}:${m[5]}:${m[6] || '00'}`;
  return new Date(String(v).trim().replace(' ', 'T')).toISOString().slice(0, 19).replace('T', ' ');
}

const lit = (v) => {
  if (v === null || v === undefined) return 'NULL';
  if (typeof v === 'bigint' || typeof v === 'number') return String(v);
  if (typeof v === 'boolean') return v ? '1' : '0';
  if (v instanceof Uint8Array) return `X'${Buffer.from(v).toString('hex')}'`;
  return `'${String(v).replace(/'/g, "''")}'`;
};

function openSource(file) {
  if (/\.sql$/i.test(file)) {
    const db = new DatabaseSync(':memory:');
    db.exec(readFileSync(file, 'utf8'));
    return db;
  }
  return new DatabaseSync(file, { readOnly: true });
}

function columns(db, table) {
  return db.prepare(`PRAGMA table_info("${table}")`).all();
}

/** Строки для новой схемы: { table: [{col: value}] } + предупреждения о пропущенных строках. */
export function convert(source) {
  const target = new DatabaseSync(':memory:');
  target.exec(SCHEMA);
  const present = new Set(source.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name));
  const out = {};
  const warnings = [];
  const ids = {};
  for (const table of TABLES) {
    out[table] = [];
    ids[table] = new Set();
    if (!present.has(table)) continue;
    const tcols = columns(target, table);
    const scols = new Set(columns(source, table).map((c) => c.name));
    for (const row of source.prepare(`SELECT * FROM "${table}" ORDER BY id`).all()) {
      const r = {};
      for (const c of tcols) {
        let v = scols.has(c.name) ? row[c.name] : undefined;
        if (v === undefined || (v === null && c.notnull && c.dflt_value !== null)) {
          v = c.dflt_value === null ? null : JSON.parse(c.dflt_value.replace(/^'(.*)'$/, '"$1"'));
          if (typeof v === 'string' && /^-?\d+$/.test(v)) v = Number(v);
        }
        if (/_at$/.test(c.name)) v = dbDate(v);
        r[c.name] = v;
      }
      if (table === 'kassa_employees') {
        if (!r.uuid) r.uuid = crypto.randomUUID();
        r.role = String(r.role);
      }
      const missing = foreignMissing(table, r, ids);
      if (missing) {
        warnings.push(`${table} id ${r.id}: нет связанной записи (${missing}) — строка пропущена`);
        continue;
      }
      ids[table].add(Number(r.id));
      out[table].push(r);
    }
  }
  return { rows: out, warnings, skipped: [...present].filter((t) => /^kassa_/.test(t) && !TABLES.includes(t)) };
}

const PARENTS = {
  kassa_employees: [['store_id', 'kassa_stores', true]],
  kassa_tokens: [['employee_id', 'kassa_employees', false], ['store_id', 'kassa_stores', true]],
  kassa_products: [['store_id', 'kassa_stores', true]],
  kassa_sales: [['store_id', 'kassa_stores', true]],
  kassa_sale_items: [['sale_id', 'kassa_sales', false]],
  kassa_returns: [['sale_id', 'kassa_sales', false]],
  kassa_return_items: [['return_id', 'kassa_returns', false], ['sale_item_id', 'kassa_sale_items', false]],
  kassa_incomes: [['store_id', 'kassa_stores', true]],
  kassa_income_items: [['income_id', 'kassa_incomes', false]],
  kassa_audits: [['store_id', 'kassa_stores', true]],
  kassa_audit_items: [['audit_id', 'kassa_audits', false]],
};

/** Ссылки «on delete set null» (сотрудник, товар) на отсутствующие записи обнуляются, обязательные — пропускают строку. */
function foreignMissing(table, r, ids) {
  for (const [col, parent, nullable] of PARENTS[table] || []) {
    const v = r[col];
    if (v === null || v === undefined) {
      if (!nullable) return col;
      continue;
    }
    if (!ids[parent].has(Number(v))) return col;
  }
  for (const [col, parent] of [['employee_id', 'kassa_employees'], ['product_id', 'kassa_products']]) {
    if (table !== 'kassa_tokens' && col in r && r[col] !== null && !ids[parent].has(Number(r[col]))) r[col] = null;
  }
  return null;
}

/** INSERT-ы с явными id частями до ~90 КБ (предел D1 — 100 КБ на запрос). */
export function toSql(rows) {
  const parts = [];
  for (const table of TABLES) {
    const list = rows[table];
    if (!list.length) continue;
    const cols = Object.keys(list[0]);
    const head = `INSERT INTO "${table}" (${cols.map((c) => `"${c}"`).join(', ')}) VALUES\n`;
    let chunk = [];
    let size = Buffer.byteLength(head);
    for (const r of list) {
      const v = `(${cols.map((c) => lit(r[c])).join(', ')})`;
      const len = Buffer.byteLength(v) + 2;
      if (chunk.length && size + len > 90000) {
        parts.push(`${head}${chunk.join(',\n')};`);
        chunk = [];
        size = Buffer.byteLength(head);
      }
      chunk.push(v);
      size += len;
    }
    parts.push(`${head}${chunk.join(',\n')};`);
  }
  return `${parts.join('\n\n')}\n`;
}

/** Таблицы прежних версий кассы, которых нет в новой схеме (удаляются при переносе на месте). */
const LEGACY = ['kassa_login_attempts'];

/** Перенос на месте: удалить таблицы кассы (дочерние раньше родительских), создать схему, вставить данные. */
export function replaceSchemaSql(rows) {
  const drops = [...LEGACY, ...[...TABLES].reverse(), 'cache'].map((t) => `DROP TABLE IF EXISTS "${t}";`);
  return [
    '-- Перенос базы кассы на схему kassa/migrations (на месте, одним файлом)',
    'PRAGMA defer_foreign_keys = on;',
    ...drops,
    SCHEMA,
    'CREATE TABLE IF NOT EXISTS d1_migrations(id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL);',
    ...FILES.map((f) => `INSERT OR IGNORE INTO d1_migrations (name) VALUES ('${f}');`),
    toSql(rows),
  ].join('\n');
}

function main(argv) {
  const arg = (name) => {
    const i = argv.indexOf(name);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const from = arg('--from');
  const outFile = arg('--out');
  if (!from || !outFile) {
    console.error('Использование: node kassa/scripts/migrate-to-d1.mjs --from <база.sqlite | выгрузка.sql> --out <данные.sql>');
    process.exit(2);
  }
  const { rows, warnings, skipped } = convert(openSource(from));
  writeFileSync(outFile, argv.includes('--replace-schema') ? replaceSchemaSql(rows) : toSql(rows));
  for (const w of warnings) console.error(`! ${w}`);
  if (skipped.length) console.error(`Не переносятся (нет в новой схеме): ${skipped.join(', ')}`);
  for (const t of TABLES) console.error(`${t}: ${rows[t].length}`);
  console.error(`Готово: ${outFile}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main(process.argv.slice(2));
