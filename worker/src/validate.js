// Проверка входных данных — порт поведения валидатора Laravel в объёме правил кассы:
// порядок полей и разворот «items.*.qty», «required» останавливает проверку поля, nullable пропускает null,
// exists не проверяется, если у поля уже есть ошибка, тексты и названия полей — прежние, клиент их показывает.

import { ValidationError, isNumeric, looseEqStr, mbLen, phpTrim, toStr } from './util.js';

export const MESSAGES = {
  required: 'Заполните поле «:attribute»',
  integer: 'Поле «:attribute» должно быть целым числом',
  numeric: 'Поле «:attribute» должно быть числом',
  string: 'Поле «:attribute» должно быть текстом',
  array: 'Поле «:attribute» должно быть списком',
  boolean: 'Поле «:attribute» должно быть да или нет',
  in: 'Недопустимое значение поля «:attribute»',
  exists: 'Не найдено: «:attribute»',
  uuid: 'Неверный идентификатор операции',
  date: 'Поле «:attribute» должно быть датой',
  digits_between: 'PIN — от :min до :max цифр',
  min: {
    numeric: '«:attribute» не может быть меньше :min',
    string: '«:attribute»: минимум :min символов',
    array: 'Добавьте хотя бы одну позицию',
  },
  max: {
    numeric: '«:attribute» не может быть больше :max',
    string: '«:attribute»: не длиннее :max символов',
    array: 'Слишком много позиций: максимум :max',
  },
};

export const ATTRIBUTES = {
  items: 'товары',
  'items.*.product_id': 'товар',
  'items.*.sale_item_id': 'позиция чека',
  'items.*.qty': 'количество',
  'items.*.cost': 'закупочная цена',
  counts: 'пересчёт',
  'counts.*.product_id': 'товар',
  'counts.*.actual': 'факт',
  payment: 'способ оплаты',
  received: 'получено',
  customer: 'покупатель',
  name: 'название',
  category: 'категория',
  barcode: 'штрих-код',
  buy_price: 'закупочная цена',
  sell_price: 'розничная цена',
  min_stock: 'минимальный остаток',
  stock: 'начальный остаток',
  supplier: 'поставщик',
  sale_id: 'чек',
  reason: 'причина',
  role: 'роль',
  phone: 'телефон',
  pin: 'PIN',
  address: 'адрес',
  employee_id: 'сотрудник',
  store_name: 'название магазина',
  owner_name: 'имя владельца',
  period: 'период',
  type: 'тип операции',
  sales: 'чеки',
  client_uuid: 'идентификатор чека',
  store_id: 'магазин',
  sold_at: 'время продажи',
  client_total: 'сумма на устройстве',
  'items.*.name': 'название товара',
  'items.*.price': 'цена',
  threshold: 'порог',
  dead_days: 'срок без продаж',
};

const NUMERIC_RULES = ['numeric', 'integer', 'decimal'];
const IMPLICIT = ['required'];

const isArr = (v) => v !== null && typeof v === 'object'; // массив PHP: и список, и объект JSON

function has(data, path) {
  let cur = data;
  for (const seg of path.split('.')) {
    if (!isArr(cur) || !Object.prototype.hasOwnProperty.call(cur, seg)) return false;
    cur = cur[seg];
  }
  return true;
}

function get(data, path) {
  let cur = data;
  for (const seg of path.split('.')) {
    if (!isArr(cur) || !Object.prototype.hasOwnProperty.call(cur, seg)) return null;
    cur = cur[seg];
  }
  return cur === undefined ? null : cur;
}

function set(target, path, value) {
  const segs = path.split('.');
  let cur = target;
  for (let i = 0; i < segs.length - 1; i++) {
    if (!isArr(cur[segs[i]])) cur[segs[i]] = {};
    cur = cur[segs[i]];
  }
  cur[segs[segs.length - 1]] = value;
}

/** Правило строкой «min:1» → {name, params}; объекты-правила ({custom}, {exists}) — как есть. */
function parseRule(rule) {
  if (typeof rule !== 'string') return rule;
  const i = rule.indexOf(':');
  if (i < 0) return { name: rule.toLowerCase(), params: [] };
  const name = rule.slice(0, i).toLowerCase();
  const raw = rule.slice(i + 1);
  const params = name === 'in' ? raw.split(',').map((p) => p.replace(/^"(.*)"$/, '$1')) : raw.split(',');
  return { name, params };
}

const normalize = (rules) => (Array.isArray(rules) ? rules : String(rules).split('|')).flatMap((r) => (typeof r === 'string' ? r.split('|') : [r])).map(parseRule);

/** Разворот «items.*.qty» по данным (ValidationRuleParser::explodeRules). */
function explode(rules, data) {
  const out = new Map();
  const implicit = new Map(); // развёрнутое поле → исходный шаблон
  const wildcard = [];
  for (const [key, r] of Object.entries(rules)) {
    if (key.includes('*')) {
      wildcard.push([key, normalize(r)]);
      out.set(key, null); // место удаляется после разворота
    } else {
      out.set(key, normalize(r));
    }
  }
  for (const [pattern, r] of wildcard) {
    out.delete(pattern);
    const star = pattern.indexOf('.*');
    const lead = pattern.slice(0, star);
    const tail = pattern.slice(star + 2); // «.qty»
    const container = get(data, lead);
    if (!isArr(container)) continue;
    for (const k of Object.keys(container)) {
      const key = `${lead}.${k}${tail}`;
      out.set(key, [...(out.get(key) || []), ...r]);
      implicit.set(key, pattern);
    }
  }
  return { rules: out, implicit };
}

function hasRule(rules, names) {
  return rules.some((r) => typeof r.name === 'string' && names.includes(r.name));
}

function size(rules, value) {
  if (isNumeric(value) && hasRule(rules, NUMERIC_RULES)) return Number(typeof value === 'string' ? value.trim() : value);
  if (isArr(value)) return Object.keys(value).length;
  return mbLen(toStr(value));
}

function sizeType(rules) {
  if (hasRule(rules, NUMERIC_RULES)) return 'numeric';
  if (hasRule(rules, ['array', 'list'])) return 'array';
  return 'string';
}

/** filter_var(FILTER_VALIDATE_INT). */
export function isPhpInt(v) {
  if (v === true) return true;
  if (typeof v === 'number') return Number.isSafeInteger(v);
  if (typeof v !== 'string') return false;
  const s = v.replace(/^[ \t\n\r\v\0]+|[ \t\n\r\v\0]+$/g, '');
  if (!/^[+-]?(0|[1-9]\d*)$/.test(s)) return false;
  const n = BigInt(s);
  return n <= 9223372036854775807n && n >= -9223372036854775808n;
}

const UUID = /^[\da-fA-F]{8}-[\da-fA-F]{4}-[\da-fA-F]{4}-[\da-fA-F]{4}-[\da-fA-F]{12}$/;

const CHECKS = {
  required(v) {
    if (v === null || v === undefined) return false;
    if (typeof v === 'string' && phpTrim(v) === '') return false;
    if (isArr(v) && Object.keys(v).length < 1) return false;
    return true;
  },
  nullable: () => true,
  integer: (v) => isPhpInt(v),
  string: (v) => typeof v === 'string',
  array: (v) => isArr(v),
  boolean: (v) => [true, false, 0, 1, '0', '1'].includes(v),
  uuid: (v) => typeof v === 'string' && UUID.test(v),
  in: (v, params) => !isArr(v) && params.some((p) => looseEqStr(toStr(v), p)),
  digits_between(v, params) {
    if (typeof v !== 'string' && !isNumeric(v)) return false;
    const s = toStr(v);
    return !/[^0-9]/.test(s) && s.length >= +params[0] && s.length <= +params[1];
  },
  date(v, params, parseDate) {
    if (typeof v !== 'string' && !isNumeric(v)) return false;
    return parseDate(toStr(v)) !== null;
  },
};

/**
 * Проверяет данные и возвращает проверенные поля (Validator::validated) или бросает ValidationError.
 * Правила: строки «required|integer|min:1» / массивы; {custom: v => сообщение|null}; {exists: async v => bool}.
 */
export async function validate(data, rawRules, { attributes = ATTRIBUTES, parseDate = () => null } = {}) {
  const { rules, implicit } = explode(rawRules, data);
  const errors = {};
  const add = (attr, msg) => {
    (errors[attr] ||= []).push(msg);
  };
  const display = (attr) => {
    if (attributes[attr]) return attributes[attr];
    const primary = implicit.get(attr);
    if (primary && attributes[primary]) return attributes[primary];
    if (primary) return attr;
    return attr.replace(/([a-z\d])([A-Z])/g, '$1_$2').toLowerCase().replace(/_/g, ' ');
  };
  const message = (attr, rule, list) => {
    let m = MESSAGES[rule.name];
    if (m && typeof m === 'object') m = m[sizeType(list)];
    if (!m) m = `validation.${rule.name}`;
    m = m.replace(/:attribute/g, display(attr));
    if (rule.name === 'min' || rule.name === 'digits_between') m = m.replace(/:min/g, rule.params[0]);
    if (rule.name === 'max') m = m.replace(/:max/g, rule.params[0]);
    if (rule.name === 'digits_between') m = m.replace(/:max/g, rule.params[1]);
    return m;
  };

  for (const [attr, list] of rules) {
    for (const rule of list) {
      const value = get(data, attr);
      const isImplicit = IMPLICIT.includes(rule.name);
      // isValidatable: пустая строка — только неявные правила; иначе поле должно быть в данных
      let validatable = typeof value === 'string' && phpTrim(value) === '' ? isImplicit : has(data, attr) || isImplicit;
      if (validatable && !isImplicit && hasRule(list, ['nullable']) && get(data, attr) === null && has(data, attr)) validatable = false;
      if (validatable && rule.exists && errors[attr]) validatable = false;
      if (!validatable) continue;

      if (rule.custom) {
        const msg = rule.custom(value);
        if (msg) add(attr, msg);
      } else if (rule.exists) {
        if (!(await rule.exists(value))) add(attr, message(attr, { name: 'exists', params: [] }, list));
      } else if (rule.name === 'min' || rule.name === 'max') {
        const s = size(list, value);
        const limit = Number(String(rule.params[0]).trim());
        const ok = rule.name === 'min' ? s >= limit : s <= limit;
        if (!ok) add(attr, message(attr, rule, list));
      } else {
        const check = CHECKS[rule.name];
        if (!check) throw new Error(`Неизвестное правило ${rule.name}`);
        if (!check(value, rule.params, parseDate)) {
          add(attr, message(attr, rule, list));
          if (isImplicit) break; // required не прошло — дальше поле не проверяется
        }
      }
    }
  }
  if (Object.keys(errors).length) throw new ValidationError(errors);

  const out = {};
  const keys = [...rules.keys()];
  for (const [key, list] of rules) {
    if (!has(data, key)) continue;
    const value = get(data, key);
    if (hasRule(list, ['array', 'list']) && value !== null && keys.some((k) => k.startsWith(`${key}.`))) continue;
    set(out, key, value);
  }
  return out;
}

/** Значения массива PHP по порядку (список или объект JSON). */
export const values = (v) => (isArr(v) ? Object.values(v) : []);
