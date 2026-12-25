// Вход сотрудников: правило для PIN, токены входа (в базе — sha256), роли и приложения (хэш PIN и защита от
// перебора — shared/pin.js). Порт AuthenticateKassa, EnsureKassaApp, EnsureKassaOwner, Token, KassaPin, Apps.

import { fromDb, toDb } from './clock.js';
import { HttpError, randomString, sha256Hex } from './util.js';

// ---------------------------------------------------------------- приложения и роли

export const APPS = {
  ACCESS: {
    admin: ['owner', 'admin'],
    waiter: ['owner', 'admin', 'waiter'],
    cashier: ['owner', 'admin', 'cashier'],
    kitchen: ['owner', 'admin', 'cook'],
    kassa: ['owner', 'admin', 'seller'],
  },
  NAMES: {
    admin: 'админка ресторана',
    waiter: 'приложение официанта',
    cashier: 'приложение кассира',
    kitchen: 'экран кухни',
    kassa: 'касса и склад',
  },
  ROLE_NAMES: {
    owner: 'Владелец', admin: 'Администратор', waiter: 'Официант', cashier: 'Кассир', cook: 'Повар', seller: 'Продавец',
  },
  allows: (app, role) => (APPS.ACCESS[app] || []).includes(role),
  home: (role) => ({ owner: 'admin', admin: 'admin', waiter: 'waiter', cashier: 'cashier', cook: 'kitchen' })[role] || 'kassa',
  url: (app) => (app === 'kassa' ? '/kassa/' : `/${app}`),
};

export const ROLES = ['owner', 'seller', 'admin', 'waiter', 'cashier', 'cook'];

// ---------------------------------------------------------------- PIN

const COMMON = ['1212', '1122', '2580', '0852', '6969', '1004', '2000', '1010', '2001', '1313', '7777777', '121212', '112233', '123123', '654321', '696969'];

export function isWeakPin(pin) {
  if (COMMON.includes(pin) || new Set(pin).size === 1) return true;
  let up = true;
  let down = true;
  for (let i = 1; i < pin.length; i++) {
    const d = +pin[i] - +pin[i - 1];
    up = up && d === 1;
    down = down && d === -1;
  }
  return up || down;
}

/** Правило KassaPin: сообщение об ошибке или null. */
export const kassaPin = {
  custom(value) {
    const pin = value !== null && typeof value === 'object' ? 'Array' : value === true ? '1' : value === false || value === null ? '' : String(value);
    if (!/^\d{4,6}$/.test(pin)) return 'PIN — от 4 до 6 цифр';
    if (isWeakPin(pin)) return 'PIN слишком простой: не используйте одинаковые цифры, цифры подряд (1234, 4321) и частые комбинации';
    return null;
  },
};

// ---------------------------------------------------------------- токены

/** Bearer-токен как Request::bearerToken(). */
export function bearerToken(request) {
  const header = request.headers.get('Authorization') || '';
  const pos = header.toLowerCase().lastIndexOf('bearer ');
  if (pos < 0) return null;
  let t = header.slice(pos + 7);
  if (t.includes(',')) t = t.slice(0, t.indexOf(','));
  return t;
}

/** Token::issue — открытое значение уходит клиенту, в базе только sha256. */
export async function issueToken(ctx, employee, store) {
  const plain = randomString(48);
  const now = ctx.clock.now();
  await ctx.db.run(
    `INSERT INTO kassa_tokens (employee_id, store_id, token_hash, last_used_at, expires_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    employee.id, store.id, await sha256Hex(plain), toDb(now), toDb(now + ctx.cfg.tokenTtlDays * 86400000), toDb(now), toDb(now),
  );
  return plain;
}

/** AuthenticateKassa: сотрудник, его магазин и токен; иначе 401. */
export async function authenticate(ctx, request) {
  const plain = bearerToken(request);
  const now = ctx.clock.now();
  let token = null;
  let employee = null;
  if (plain) {
    token = await ctx.db.first('SELECT * FROM kassa_tokens WHERE token_hash = ? AND expires_at > ? LIMIT 1', await sha256Hex(plain), toDb(now));
    if (token) employee = await ctx.db.first('SELECT * FROM kassa_employees WHERE id = ?', token.employee_id);
  }
  if (!employee || !employee.active) throw new HttpError(401, 'Войдите в кассу заново');

  const isOwner = employee.role === 'owner';
  const storeId = isOwner ? token.store_id : employee.store_id;
  let store = storeId ? await ctx.db.first('SELECT * FROM kassa_stores WHERE id = ?', storeId) : null;
  if (!store && isOwner) store = await ctx.db.first('SELECT * FROM kassa_stores ORDER BY id LIMIT 1');
  if (!store) throw new HttpError(401, 'Магазин не найден — войдите в кассу заново');

  const sets = [];
  const params = [];
  if (token.store_id !== store.id) {
    sets.push('store_id = ?');
    params.push(store.id);
    token.store_id = store.id;
  }
  const last = fromDb(token.last_used_at);
  if (!last || last < now - 60000) {
    sets.push('last_used_at = ?', 'expires_at = ?');
    params.push(toDb(now), toDb(now + ctx.cfg.tokenTtlDays * 86400000));
  }
  if (sets.length) {
    sets.push('updated_at = ?');
    params.push(toDb(now));
    await ctx.db.run(`UPDATE kassa_tokens SET ${sets.join(', ')} WHERE id = ?`, ...params, token.id);
  }
  return { token, employee, store };
}

/** EnsureKassaApp:kassa. */
export function ensureApp(employee, app = 'kassa') {
  if (!employee || !APPS.allows(app, employee.role)) {
    const home = APPS.home(String(employee?.role ?? ''));
    throw new HttpError(403, `Нет доступа: ${APPS.NAMES[app]} не для роли «${APPS.ROLE_NAMES[employee?.role] ?? '—'}». Ваш интерфейс — ${APPS.url(home)}`, { home: APPS.url(home) });
  }
}

/** EnsureKassaOwner. */
export function ensureOwner(employee) {
  if (!employee || employee.role !== 'owner') throw new HttpError(403, 'Это доступно только владельцу магазина');
}
