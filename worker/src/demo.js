// Демо-магазины: каталог, сотрудники и генератор продаж за прошлые недели. Генератор — Mt19937 с постоянными
// зёрнами (как Random\Randomizer PHP прежнего бэкенда), поэтому набор демо каждый раз один и тот же.
// Весь набор пишется одним пакетом D1 (атомарно) многострочными INSERT с явными id.

import { Clock, toDb } from './clock.js';
import { checkDigit } from './kassa.js';

export const HINT = 'Демо: PIN владельца 1111, продавцов 2222, 3333, 4444; во втором магазине — 5555';

/** Хэши демо-PIN (PIN публичные — они на экране входа демо); готовые, чтобы загрузка не тратила CPU на PBKDF2. */
const PIN_HASHES = {
  1111: 'pbkdf2$100000$0FK6qkB0iFEPuIhQf6wZkA==$WEJgDfbzLItmZsZo1rktIhkE1CPKJB4dJsb1TwrcIWQ=',
  2222: 'pbkdf2$100000$dfqSzbhZayQTwHLK7LGGfQ==$c/f/VE1brKM585GH8uMhGzeFjBvHodb4Z4RYLjEVVgs=',
  3333: 'pbkdf2$100000$6XgLwUKmL/nxyZyk/0auDg==$JsOAFk26LPObvEh68jNXP67HD7bPeFPLkRGZ0qCyDmo=',
  4444: 'pbkdf2$100000$HwwSq3mCxlQDfMAOGJ1EtA==$jHLcgN8B24ytsJSATW26Krtp8TJGmGBtOHKoYDc1SBs=',
  5555: 'pbkdf2$100000$ADFWigUF553So3V6nWCFCA==$OC6oKI0IFyaTmtqSdCUVXxf+or8o1ZVYvAhAEd50zPU=',
};

/** [категория, название, закупка, продажа, остаток, минимум, вес в продажах]. */
const CATALOG = [
  ['chargers', 'Сетевое ЗУ Apple 20W USB-C', 165000, 249000, 14, 4, 6],
  ['chargers', 'Сетевое ЗУ Samsung 25W Super Fast', 110000, 179000, 11, 4, 5],
  ['chargers', 'Сетевое ЗУ Xiaomi 33W + кабель Type-C', 85000, 139000, 9, 4, 5],
  ['chargers', 'ЗУ Baseus GaN 65W, 3 порта', 260000, 399000, 5, 2, 2],
  ['chargers', 'Автомобильное ЗУ Baseus 30W', 70000, 119000, 8, 3, 2],
  ['chargers', 'Беспроводное ЗУ Samsung 15W', 160000, 259000, 4, 2, 1],
  ['chargers', 'Power Bank Xiaomi 10000 мА·ч 22.5W', 170000, 269000, 10, 3, 3],
  ['chargers', 'Power Bank Baseus 20000 мА·ч 30W', 250000, 389000, 6, 2, 2],
  ['chargers', 'MagSafe зарядка Apple 15W', 290000, 449000, 0, 2, 1],
  ['cables', 'Кабель Apple USB-C – Lightning, 1 м', 120000, 189000, 2, 5, 4],
  ['cables', 'Кабель Apple USB-C – USB-C 60W, 1 м', 140000, 219000, 7, 3, 3],
  ['cables', 'Кабель Baseus USB-C – USB-C 100W, 2 м', 55000, 99000, 15, 5, 4],
  ['cables', 'Кабель Hoco X88 USB – Type-C, 1 м', 14000, 35000, 46, 15, 10],
  ['cables', 'Кабель Hoco X88 USB – Lightning, 1 м', 16000, 39000, 38, 15, 9],
  ['cables', 'Кабель Hoco X88 USB – Micro-USB, 1 м', 12000, 29000, 21, 10, 4],
  ['cables', 'Кабель 3-в-1 Lightning / Type-C / Micro', 28000, 59000, 12, 5, 3],
  ['cables', 'Кабель Ugreen USB-C – USB-C 60W, 1 м', 45000, 79000, 18, 6, 4],
  ['cases', 'Чехол Silicone Case iPhone 15', 38000, 89000, 17, 5, 7],
  ['cases', 'Чехол прозрачный MagSafe iPhone 15 Pro', 52000, 119000, 12, 5, 6],
  ['cases', 'Чехол Silicone Case iPhone 13 / 14', 32000, 75000, 20, 5, 6],
  ['cases', 'Чехол Spigen Ultra Hybrid iPhone 16 Pro', 140000, 229000, 6, 3, 3],
  ['cases', 'Чехол-книжка Samsung Galaxy A55', 42000, 95000, 9, 4, 4],
  ['cases', 'Чехол силиконовый Samsung Galaxy S24', 38000, 85000, 3, 4, 3],
  ['cases', 'Чехол противоударный Redmi Note 13', 26000, 65000, 14, 5, 5],
  ['cases', 'Чехол прозрачный Samsung Galaxy A15', 12000, 35000, 25, 8, 5],
  ['screen', 'Защитное стекло 9D iPhone 15 / 15 Pro', 9000, 39000, 4, 10, 12],
  ['screen', 'Защитное стекло 9D iPhone 13 / 14', 8000, 35000, 33, 10, 10],
  ['screen', 'Защитное стекло 9D Samsung Galaxy A55', 8000, 35000, 19, 8, 6],
  ['screen', 'Защитное стекло 9D Redmi Note 13', 7000, 30000, 26, 8, 7],
  ['screen', 'Стекло «Антишпион» iPhone 15 Pro Max', 18000, 65000, 8, 4, 3],
  ['screen', 'Гидрогелевая плёнка (нарезка на плоттере)', 12000, 49000, 60, 15, 5],
  ['screen', 'Защита камеры iPhone 15 Pro', 12000, 45000, 11, 5, 4],
  ['audio', 'Наушники Apple AirPods Pro 2 (USB-C)', 2550000, 3190000, 1, 2, 1],
  ['audio', 'Наушники Samsung Galaxy Buds FE', 780000, 1090000, 4, 2, 1],
  ['audio', 'Наушники Xiaomi Redmi Buds 6 Active', 170000, 279000, 9, 3, 3],
  ['audio', 'Наушники Hoco EW04 TWS', 90000, 159000, 13, 4, 3],
  ['audio', 'Наушники Apple EarPods USB-C', 170000, 259000, 6, 3, 2],
  ['audio', 'Колонка JBL Go 4', 390000, 569000, 1, 2, 1],
  ['audio', 'Переходник USB-C – 3,5 мм', 18000, 45000, 16, 5, 3],
  ['accessories', 'Автодержатель магнитный Baseus', 65000, 129000, 7, 3, 2],
  ['accessories', 'Попсокет с рисунком', 9000, 29000, 34, 10, 5],
  ['accessories', 'Кольцо-держатель для телефона', 6000, 20000, 28, 10, 3],
  ['accessories', 'Монопод-трипод Bluetooth', 75000, 149000, 5, 2, 1],
  ['accessories', 'Карта памяти SanDisk microSD 64 ГБ', 70000, 115000, 12, 4, 2],
  ['accessories', 'Карта памяти SanDisk microSD 128 ГБ', 115000, 179000, 7, 3, 2],
  ['accessories', 'Флешка SanDisk Dual Drive USB-C 64 ГБ', 95000, 155000, 6, 3, 1],
  ['accessories', 'Ремешок силиконовый Apple Watch 45 мм', 25000, 69000, 15, 5, 2],
  ['accessories', 'Ключ-скрепка для SIM', 1000, 5000, 120, 30, 2],
];

/** Филиал: [строка CATALOG, остаток, минимум, вес в продажах]. */
const BRANCH = [
  [0, 3, 2, 3],
  [2, 6, 3, 3],
  [6, 2, 2, 2],
  [9, 1, 3, 3],
  [11, 8, 4, 2],
  [12, 19, 8, 6],
  [13, 4, 8, 6],
  [17, 9, 3, 4],
  [18, 5, 3, 3],
  [19, 12, 4, 3],
  [23, 7, 3, 3],
  [24, 14, 5, 3],
  [25, 9, 6, 6],
  [26, 12, 6, 5],
  [28, 15, 5, 4],
  [34, 6, 2, 2],
  [35, 7, 2, 2],
  [38, 9, 3, 2],
  [40, 18, 6, 3],
  [43, 5, 2, 1],
  [21, 8, 2, 0],
  [36, 4, 1, 0],
  [45, 6, 2, 0],
];

/** Залежавшийся товар: [категория, название, закупка, продажа, остаток]. */
const STALE = [
  ['cases', 'Чехол-книжка iPhone 11 (прошлое поколение)', 30000, 69000, 14],
  ['cables', 'Кабель Lightning – 3,5 мм', 24000, 49000, 9],
];

const CUSTOMERS = ['Тимур', 'Нигора', 'Сардор', 'Мадина', 'Жасур', 'Камола', 'Ойбек', 'Лола', 'Бехзод', 'Дильшод', 'Севара', 'Улугбек', 'Гульнора', 'Фаррух'];

const SUPPLIERS = ['ООО «Mobile Distribution»', 'Baseus Uzbekistan', 'ИП Рахмонов (оптовый склад)', 'Hoco Tashkent'];

/** PIN-коды демо-сотрудников. */
const PINS = { owner: '1111', e2: '2222', e3: '3333', e4: '4444', e5: '5555' };

/** Таблицы с данными магазина: позиции раньше документов (внешние ключи). */
const DATA_TABLES = [
  'kassa_audit_items', 'kassa_audits', 'kassa_income_items', 'kassa_incomes', 'kassa_return_items',
  'kassa_returns', 'kassa_sale_items', 'kassa_sales', 'kassa_products',
];

// ---------------------------------------------------------------- Mt19937 + Random\Randomizer (PHP 8.2+)

export class Mt19937 {
  constructor(seed) {
    this.s = new Uint32Array(624);
    this.s[0] = seed >>> 0;
    for (let i = 1; i < 624; i++) {
      const p = this.s[i - 1] ^ (this.s[i - 1] >>> 30);
      this.s[i] = (Math.imul(1812433253, p) + i) >>> 0;
    }
    this.reload();
  }

  reload() {
    const s = this.s;
    const twist = (m, u, v) => (m ^ (((u & 0x80000000) | (v & 0x7fffffff)) >>> 1) ^ (v & 1 ? 0x9908b0df : 0)) >>> 0;
    let i = 0;
    for (; i < 624 - 397; i++) s[i] = twist(s[i + 397], s[i], s[i + 1]);
    for (; i < 623; i++) s[i] = twist(s[i + 397 - 624], s[i], s[i + 1]);
    s[623] = twist(s[396], s[623], s[0]);
    this.i = 0;
  }

  next() {
    if (this.i >= 624) this.reload();
    let y = this.s[this.i++];
    y ^= y >>> 11;
    y = (y ^ ((y << 7) & 0x9d2c5680)) >>> 0;
    y = (y ^ ((y << 15) & 0xefc60000)) >>> 0;
    return (y ^ (y >>> 18)) >>> 0;
  }
}

export class Randomizer {
  constructor(engine) {
    this.e = engine;
  }

  /** nextFloat(): 53 старших бита из двух 32-битных выходов. */
  nextFloat() {
    const lo = BigInt(this.e.next());
    const hi = BigInt(this.e.next());
    const r = ((hi << 32n) | lo) >> 11n;
    return Number(r) / 2 ** 53;
  }

  /** getInt(min, max) для диапазона до 2^32 (php_random_range32). */
  getInt(min, max) {
    let umax = max - min;
    let result = this.e.next();
    if (umax === 0xffffffff) return result + min;
    umax += 1;
    if ((umax & (umax - 1)) === 0) return (result & (umax - 1)) + min;
    const limit = 0xffffffff - (0xffffffff % umax) - 1;
    while (result > limit) result = this.e.next();
    return (result % umax) + min;
  }
}

// ---------------------------------------------------------------- SQL с литералами (данные демо — наши константы)

const lit = (v) => {
  if (v === null || v === undefined) return 'NULL';
  if (typeof v === 'number') return String(v);
  if (typeof v === 'boolean') return v ? '1' : '0';
  return `'${String(v).replace(/'/g, "''")}'`;
};

const utf8 = new TextEncoder();

/** Многострочные INSERT частями не длиннее ~90 КБ в UTF-8 (предел D1 — 100 КБ на запрос). */
function inserts(table, cols, rows) {
  const out = [];
  const head = `INSERT INTO ${table} (${cols.join(', ')}) VALUES `;
  let chunk = [];
  let size = utf8.encode(head).length;
  for (const r of rows) {
    const v = `(${cols.map((c) => lit(r[c])).join(', ')})`;
    const len = utf8.encode(v).length + 2;
    if (chunk.length && size + len > 90000) {
      out.push(head + chunk.join(', '));
      chunk = [];
      size = utf8.encode(head).length;
    }
    chunk.push(v);
    size += len;
  }
  if (chunk.length) out.push(head + chunk.join(', '));
  return out;
}

// ---------------------------------------------------------------- генерация

const isWeekend = (clock, t) => {
  const d = new Date(clock.wall(t)).getUTCDay();
  return d === 0 || d === 6;
};

/**
 * Каталог, продажи за 30 дней и сегодня, возвраты, приходы и инвентаризация одного магазина.
 * ids — счётчики явных id по таблицам; out — строки для вставки.
 */
function fill(clock, now, store, catalog, staff, o, ids, out, rng) {
  const int = (maxExclusive) => rng.getInt(0, maxExclusive - 1);
  const today = clock.startOfDay(now);
  const emp = (k) => staff[k].id;
  const sid = store.id;
  const created = toDb(clock.addDays(today, -31));

  const products = [];
  catalog.forEach(([cat, name, buy, sell, stock, min, w], i) => {
    const code = o.barcode + String(((o.barcode_index ? o.barcode_index[i] : undefined) ?? i) + 1).padStart(5, '0');
    const id = ++ids.kassa_products;
    out.kassa_products.push({
      id, store_id: sid, name, category: cat, barcode: code + checkDigit(code),
      buy_price: buy, sell_price: sell, stock, min_stock: min, created_at: created, updated_at: created,
    });
    products.push({ id, name, buy, sell, w, cat });
  });
  const selling = products.filter((p) => p.w > 0);
  const totalW = selling.reduce((a, p) => a + p.w, 0);
  const weighted = () => {
    let x = rng.nextFloat() * totalW;
    for (const p of selling) {
      x -= p.w;
      if (x <= 0) return p;
    }
    return selling[selling.length - 1];
  };

  // Продажи: 30 прошлых дней + сегодня
  const [base, spread, weekend] = o.per_day;
  const plans = [];
  const pool = o.pool;
  for (let d = 30; d >= 1; d--) {
    const day = clock.addDays(today, -d);
    const count = base + int(spread) + (isWeekend(clock, day) ? weekend : 0);
    for (let k = 0; k < count; k++) {
      const at = day + (10 * 3600 + int(11 * 3600)) * 1000;
      plans.push([at, pool[int(pool.length)]]);
    }
  }
  // Сегодняшние продажи — строго между началом дня (или открытием в 10:00) и текущим моментом
  const open = clock.setTime(today, 10, 0);
  const from = now > open + 90 * 60000 ? open : Math.max(today, now - 3 * 3600000);
  const end = Math.max(from, now - 60000);
  const span = Math.trunc(Math.abs(end - from) / 1000);
  const n = o.today_count;
  for (let k = 0; k < n; k++) {
    plans.push([from + Math.trunc((span * (k + 0.2 + rng.nextFloat() * 0.6)) / n) * 1000, o.today(k)]);
  }
  plans.sort((a, b) => a[0] - b[0]);

  let number = 1001;
  const saleRows = [];
  for (const [at, seller] of plans) {
    const cnt = rng.nextFloat() < 0.62 ? 1 : rng.nextFloat() < 0.75 ? 2 : 3;
    const chosen = new Map();
    for (let g = 0; chosen.size < cnt && g < 20; g++) {
      const p = weighted();
      chosen.set(p.id, p);
    }
    const items = [];
    let total = 0;
    let cost = 0;
    for (const p of chosen.values()) {
      const qty = p.sell < 60000 && rng.nextFloat() < 0.22 ? 2 : 1;
      items.push({ store_id: sid, product_id: p.id, name: p.name, qty, price: p.sell, cost: p.buy });
      total += qty * p.sell;
      cost += qty * p.buy;
    }
    const x = rng.nextFloat();
    const payment = x < 0.45 ? 'cash' : x < 0.8 ? 'card' : 'qr';
    let received = null;
    if (payment === 'cash') {
      const step = total > 500000 ? 100000 : 10000;
      received = rng.nextFloat() < 0.45 ? total : Math.trunc(Math.ceil((total + 1) / step) * step);
    }
    const saleId = ++ids.kassa_sales;
    const employeeId = emp(seller);
    const customer = rng.nextFloat() < 0.38 ? CUSTOMERS[int(CUSTOMERS.length)] : null;
    out.kassa_sales.push({
      id: saleId, store_id: sid, number: number++, employee_id: employeeId, customer, payment, total, cost_total: cost,
      received, change_amount: received ? received - total : 0, created_at: toDb(at), updated_at: toDb(at),
    });
    const itemIds = [];
    for (const it of items) {
      const itemId = ++ids.kassa_sale_items;
      out.kassa_sale_items.push({ id: itemId, sale_id: saleId, ...it });
      itemIds.push(itemId);
    }
    saleRows.push({ id: saleId, at, payment, item_id: itemIds[0], item: items[0] });
  }

  // Возвраты по чекам прошлых дней
  const past = saleRows.filter((s) => s.at < clock.addDays(today, -2) && s.at > clock.addDays(today, -26));
  const used = new Set();
  let returnNo = 1;
  const reasons = ['Брак', 'Не подошёл', 'Передумал'];
  const returners = o.returners;
  for (let k = 0; k < o.returns && past.length; k++) {
    const s = past[int(past.length)];
    if (used.has(s.id)) continue;
    used.add(s.id);
    const at = Math.min(clock.startOfDay(clock.addDays(s.at, 1)) + (12 * 3600 + int(6 * 3600)) * 1000, now - 3600000);
    const it = s.item;
    const rid = ++ids.kassa_returns;
    const employeeId = emp(returners[int(returners.length)]);
    const reason = reasons[int(3)];
    out.kassa_returns.push({
      id: rid, store_id: sid, number: returnNo++, sale_id: s.id, employee_id: employeeId, payment: s.payment, reason,
      total: it.price, cost_total: it.cost, created_at: toDb(at), updated_at: toDb(at),
    });
    out.kassa_return_items.push({
      id: ++ids.kassa_return_items, store_id: sid, return_id: rid, sale_item_id: s.item_id, product_id: it.product_id,
      name: it.name, qty: 1, price: it.price, cost: it.cost,
    });
  }

  // Приходы от поставщиков
  let incomeNo = 1;
  o.income_days.forEach((d, k) => {
    const at = clock.addDays(today, -d) + (9 * 3600 + int(40 * 60)) * 1000;
    const lines = new Map();
    const cnt = 4 + int(5);
    for (let g = 0; lines.size < cnt && g < 40; g++) {
      const p = weighted();
      if (lines.has(p.id)) continue;
      const qty = p.buy > 500000 ? 2 : p.buy > 100000 ? 3 + int(4) : 10 + int(21);
      lines.set(p.id, { store_id: sid, product_id: p.id, name: p.name, qty, cost: p.buy });
    }
    const iid = ++ids.kassa_incomes;
    out.kassa_incomes.push({
      id: iid, store_id: sid, number: incomeNo++, employee_id: emp('e1'), supplier: SUPPLIERS[k % SUPPLIERS.length],
      total: [...lines.values()].reduce((a, l) => a + l.qty * l.cost, 0), created_at: toDb(at), updated_at: toDb(at),
    });
    for (const l of lines.values()) out.kassa_income_items.push({ id: ++ids.kassa_income_items, income_id: iid, ...l });
  });

  // Инвентаризация защитных стёкол и чехлов 12 дней назад
  let auditNo = 1;
  if (o.audit) {
    const at = clock.setTime(clock.addDays(today, -12), 20, 50);
    const aid = ++ids.kassa_audits;
    out.kassa_audits.push({ id: aid, store_id: sid, number: auditNo++, employee_id: emp('e1'), created_at: toDb(at), updated_at: toDb(at) });
    const diff = { 'Защитное стекло 9D iPhone 13 / 14': -2, 'Защитное стекло 9D Redmi Note 13': -1, 'Чехол противоударный Redmi Note 13': 1 };
    const stock = Object.fromEntries(catalog.map((c) => [c[1], c[4]]));
    for (const p of products) {
      if (p.cat === 'screen' || p.cat === 'cases') {
        const expected = stock[p.name] + 6;
        out.kassa_audit_items.push({
          id: ++ids.kassa_audit_items, store_id: sid, audit_id: aid, product_id: p.id, name: p.name,
          expected, actual: expected + (diff[p.name] ?? 0), cost: p.buy,
        });
      }
    }
  }

  store.next_sale_no = number;
  store.next_return_no = returnNo;
  store.next_income_no = incomeNo;
  store.next_audit_no = auditNo;
}

/** Товар, завезённый два месяца назад и с тех пор не проданный, — пример для «Прогнозов». */
function addStale(clock, now, store, ids, out) {
  const at = toDb(clock.setTime(clock.addDays(clock.startOfDay(now), -64), 11, 0));
  STALE.forEach(([cat, name, buy, sell, stock], i) => {
    const code = `47815209${String(i + 1).padStart(4, '0')}`;
    out.kassa_products.push({
      id: ++ids.kassa_products, store_id: store.id, name, category: cat, barcode: code + checkDigit(code),
      buy_price: buy, sell_price: sell, stock, min_stock: 2, created_at: at, updated_at: at,
    });
  });
}

const TABLE_COLUMNS = {
  kassa_stores: ['id', 'name', 'address', 'is_demo', 'next_sale_no', 'next_return_no', 'next_income_no', 'next_audit_no', 'next_order_no', 'created_at', 'updated_at'],
  kassa_employees: ['id', 'name', 'role', 'phone', 'pin', 'active', 'store_id', 'uuid', 'version', 'created_at', 'updated_at'],
  kassa_products: ['id', 'store_id', 'name', 'category', 'barcode', 'buy_price', 'sell_price', 'stock', 'min_stock', 'created_at', 'updated_at'],
  kassa_sales: ['id', 'store_id', 'number', 'employee_id', 'customer', 'payment', 'total', 'cost_total', 'received', 'change_amount', 'created_at', 'updated_at'],
  kassa_sale_items: ['id', 'sale_id', 'store_id', 'product_id', 'name', 'qty', 'price', 'cost'],
  kassa_returns: ['id', 'store_id', 'number', 'sale_id', 'employee_id', 'payment', 'reason', 'total', 'cost_total', 'created_at', 'updated_at'],
  kassa_return_items: ['id', 'store_id', 'return_id', 'sale_item_id', 'product_id', 'name', 'qty', 'price', 'cost'],
  kassa_incomes: ['id', 'store_id', 'number', 'employee_id', 'supplier', 'total', 'created_at', 'updated_at'],
  kassa_income_items: ['id', 'income_id', 'store_id', 'product_id', 'name', 'qty', 'cost'],
  kassa_audits: ['id', 'store_id', 'number', 'employee_id', 'created_at', 'updated_at'],
  kassa_audit_items: ['id', 'store_id', 'audit_id', 'product_id', 'name', 'expected', 'actual', 'cost'],
};

/** Строки демо-набора для момента now (без записи в базу) — для загрузки и для сверки с Laravel. */
export function build(tz, now, firstIds) {
  const clock = new Clock(tz, now);
  now = clock.now();
  const ids = { ...firstIds };
  const out = Object.fromEntries(Object.keys(TABLE_COLUMNS).map((t) => [t, []]));
  const ts = toDb(now);
  const store = (name, address) => ({
    id: ++ids.kassa_stores, name, address, is_demo: 1, next_sale_no: 1001, next_return_no: 1, next_income_no: 1,
    next_audit_no: 1, next_order_no: 1, created_at: ts, updated_at: ts,
  });
  const main = store('Mobi Aksessuar', 'г. Ташкент, Юнусабадский р-н, ул. Амира Темура, 107');
  const branch = store('Mobi Aksessuar Chilonzor', 'г. Ташкент, Чиланзарский р-н, ул. Бунёдкор, 12');
  const person = (name, role, phone, pin, storeId) => {
    const e = {
      id: ++ids.kassa_employees, name, role, phone, pin: PIN_HASHES[pin], active: 1, store_id: storeId,
      uuid: crypto.randomUUID(), version: 1, created_at: ts, updated_at: ts,
    };
    out.kassa_employees.push(e);
    return e;
  };

  const owner = person('Бахтиёр Каримов', 'owner', '+998 90 912-45-67', PINS.owner, null);
  const staff = {
    e1: owner,
    e2: person('Азиз Рахимов', 'seller', '+998 93 541-20-18', PINS.e2, main.id),
    e3: person('Дилноза Юсупова', 'seller', '+998 97 730-55-02', PINS.e3, main.id),
    e4: person('Шахзод Тошматов', 'seller', '+998 99 104-87-33', PINS.e4, main.id),
  };
  fill(clock, now, main, CATALOG, staff, {
    per_day: [13, 9, 5], pool: ['e2', 'e2', 'e2', 'e3', 'e3', 'e3', 'e4', 'e4', 'e1'],
    today: (k) => (k % 3 === 2 ? 'e3' : 'e2'), today_count: 8, returns: 5,
    returners: ['e2', 'e3', 'e4'], income_days: [28, 21, 15, 9, 4, 1], audit: true, barcode: '4781520',
  }, ids, out, new Randomizer(new Mt19937(20261102)));
  addStale(clock, now, main, ids, out);

  const branchStaff = { e1: owner, e5: person('Мадина Алиева', 'seller', '+998 94 220-61-48', PINS.e5, branch.id) };
  const catalog = BRANCH.map((b) => {
    const row = CATALOG[b[0]];
    return [row[0], row[1], row[2], row[3], b[1], b[2], b[3]];
  });
  fill(clock, now, branch, catalog, branchStaff, {
    per_day: [5, 6, 3], pool: ['e5', 'e5', 'e5', 'e1'], today: () => 'e5', today_count: 4, returns: 2,
    returners: ['e5'], income_days: [25, 12, 3], audit: false, barcode: '4781520', barcode_index: BRANCH.map((b) => b[0]),
  }, ids, out, new Randomizer(new Mt19937(20261103)));

  out.kassa_stores.push(main, branch);
  return out;
}

/** Первые свободные id таблиц (с учётом sqlite_sequence: AUTOINCREMENT не выдаёт id повторно). */
async function nextIds(db) {
  const tables = Object.keys(TABLE_COLUMNS);
  const queries = tables.map((t) => [
    `SELECT MAX(COALESCE((SELECT seq FROM sqlite_sequence WHERE name = '${t}'), 0), COALESCE((SELECT MAX(id) FROM ${t}), 0)) AS n`,
  ]);
  const res = await db.read(...queries);
  return Object.fromEntries(tables.map((t, i) => [t, +res[i][0].n || 0]));
}

/** Полностью заменяет данные кассы двумя демо-магазинами с общим владельцем. */
export async function load(ctx) {
  if (!ctx.cfg.demoAllowed) throw new Error('Демо-данные отключены: KASSA_DEMO_ENABLED=false или APP_ENV=production.');
  const db = ctx.db;
  const out = build(ctx.clock.tz, ctx.clock.now(), await nextIds(db));
  const stmts = [...DATA_TABLES, 'kassa_tokens', 'kassa_employees', 'kassa_stores'].map((t) => db.stmt(`DELETE FROM ${t}`));
  for (const [table, cols] of Object.entries(TABLE_COLUMNS)) {
    for (const sql of inserts(table, cols, out[table])) stmts.push(db.stmt(sql));
  }
  await db.batch(stmts);
  ctx.store = out.kassa_stores[0];
  return out;
}

/** Удаляет товары и документы текущего магазина и сбрасывает его нумерацию; сотрудники остаются. */
export async function wipe(ctx) {
  const db = ctx.db;
  const sid = ctx.store.id;
  await db.batch([
    ...DATA_TABLES.map((t) => db.stmt(`DELETE FROM ${t} WHERE store_id = ?`, sid)),
    db.stmt('UPDATE kassa_stores SET is_demo = 0, next_sale_no = 1001, next_return_no = 1, next_income_no = 1, next_audit_no = 1, updated_at = ? WHERE id = ?',
      toDb(ctx.clock.now()), sid),
  ]);
}
