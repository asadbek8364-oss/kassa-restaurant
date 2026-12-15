/*
 * Сквозная проверка трёх воркеров на локальном workerd (wrangler dev) с локальными базами D1:
 *   restaurant        — основное приложение под /projects/restaurant
 *   restaurant-online — sync-база под /database/restaurant (только API синхронизации и статус)
 *   restaurant-demo   — демо под /projects/demo/restaurant
 * Полный цикл: установка → официант открыл заказ → отметка «готово» (кухня видит) → кассир оплатил →
 * чек в kassa_sales со следующим номером → синхронизация (без дублей при повторе) → перезапуск ничего не теряет.
 *   cd cloudflare && npm test
 * Секреты здесь — тестовые значения (--var), в облаке они задаются только через wrangler secret.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes, randomUUID } from "node:crypto";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const STATE = mkdtempSync(join(tmpdir(), "restaurant-workers-"));
const SYNC_TOKEN = "rs_test_" + randomBytes(24).toString("hex");
const INSTALL_SECRET = "install-" + randomBytes(8).toString("hex");
const WORKERS = {
  main: { config: "wrangler.restaurant.jsonc", db: "restaurant", port: 8790, base: "/projects/restaurant", vars: { SYNC_TOKEN, INSTALL_SECRET } },
  online: { config: "wrangler.online.jsonc", db: "restaurant-online", port: 8791, base: "/database/restaurant", vars: { SYNC_TOKEN } },
  demo: { config: "wrangler.demo.jsonc", db: "restaurant-demo", port: 8792, base: "/projects/demo/restaurant", vars: {} }
};
const ENV = { ...process.env, WRANGLER_SEND_METRICS: "false", CI: "1", NO_PROXY: "localhost,127.0.0.1", no_proxy: "localhost,127.0.0.1" };
const running = {};

function wrangler(args) {
  return execFileSync("npx", ["wrangler", ...args], { cwd: ROOT, env: ENV, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}
function sql(name, query) {
  const w = WORKERS[name];
  const out = wrangler(["d1", "execute", w.db, "--local", "--persist-to", join(STATE, name), "-c", w.config, "--json", "--command", query]);
  return JSON.parse(out)[0].results;
}
async function start(name) {
  const w = WORKERS[name];
  const vars = Object.entries(w.vars).flatMap(([k, v]) => ["--var", `${k}:${v}`]);
  const child = spawn("npx", [
    "wrangler", "dev", "-c", w.config, "--port", String(w.port), "--inspector-port", String(w.port + 1000),
    "--persist-to", join(STATE, name), "--test-scheduled", "--show-interactive-dev-session=false", ...vars
  ], { cwd: ROOT, env: ENV, detached: true, stdio: ["ignore", "pipe", "pipe"] });
  running[name] = child;
  let log = "";
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${name}: wrangler dev не запустился\n${log}`)), 90e3);
    const onData = (chunk) => {
      log += chunk;
      if (/Ready on http/.test(log)) {
        clearTimeout(timer);
        resolve();
      }
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    child.on("exit", (code) => reject(new Error(`${name}: wrangler dev завершился (${code})\n${log}`)));
  });
}
function stop(name) {
  const child = running[name];
  if (!child) return Promise.resolve();
  delete running[name];
  return new Promise((resolve) => {
    child.removeAllListeners("exit");
    child.on("exit", () => resolve());
    try {
      process.kill(-child.pid, "SIGTERM");
    } catch {
      resolve();
    }
    setTimeout(resolve, 5e3);
  });
}
const url = (name, path) => `http://localhost:${WORKERS[name].port}${WORKERS[name].base}${path}`;
async function call(name, method, path, { token, body, headers = {} } = {}) {
  const res = await fetch(url(name, path), {
    method,
    redirect: "manual",
    headers: { Accept: "application/json", ...(body !== undefined ? { "Content-Type": "application/json" } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers },
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  const text = await res.text();
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {
    data = text;
  }
  return { status: res.status, data, headers: res.headers };
}
async function ok(name, method, path, opts = {}, expect = [200, 201]) {
  const r = await call(name, method, path, opts);
  assert.ok(expect.includes(r.status), `${method} ${path} → ${r.status}: ${JSON.stringify(r.data)}`);
  return r.data;
}
function assertSecurityHeaders(h, what) {
  for (const k of ["strict-transport-security", "x-content-type-options", "x-frame-options", "referrer-policy", "permissions-policy", "content-security-policy", "cross-origin-opener-policy", "cross-origin-resource-policy"]) {
    assert.ok(h.get(k), `${what}: нет заголовка ${k}`);
  }
  assert.equal(h.get("x-content-type-options"), "nosniff");
}

before(async () => {
  for (const name of Object.keys(WORKERS)) {
    wrangler(["d1", "execute", WORKERS[name].db, "--local", "--persist-to", join(STATE, name), "-c", WORKERS[name].config, "--yes", "--file", "schema.sql"]);
  }
  await Promise.all(Object.keys(WORKERS).map(start));
});
after(async () => {
  await Promise.all(Object.keys(running).map(stop));
  rmSync(STATE, { recursive: true, force: true });
});

const ctx = {};

test("страницы, PWA и заголовки безопасности основного воркера", async () => {
  const root = await call("main", "GET", "/");
  assert.equal(root.status, 302);
  assert.equal(root.headers.get("location"), "/projects/restaurant/waiter/");
  assertSecurityHeaders(root.headers, "редирект");
  for (const app of ["admin", "waiter", "kitchen", "cashier"]) {
    const page = await call("main", "GET", `/${app}/`);
    assert.equal(page.status, 200, app);
    assert.match(page.headers.get("content-type"), /text\/html/);
    assert.match(page.data, new RegExp(`<body class="app-${app}"`));
    assert.match(page.data, /<link rel="manifest" href="manifest\.webmanifest">/);
    assert.match(page.headers.get("content-security-policy"), /script-src 'self';/);
    assertSecurityHeaders(page.headers, app);
    const manifest = await call("main", "GET", `/${app}/manifest.webmanifest`);
    assert.equal(manifest.data.start_url, `/projects/restaurant/${app}/`);
    assert.equal(manifest.data.icons[0].src, `/projects/restaurant/assets/icons/${app}.svg`);
    const sw = await call("main", "GET", `/${app}/sw.js`);
    assert.equal(sw.headers.get("service-worker-allowed"), `/projects/restaurant/${app}`);
    assert.match(sw.data, /const API = "\/projects\/restaurant\/api\/";/);
    assertSecurityHeaders(sw.headers, `${app}/sw.js`);
  }
  const noSlash = await call("main", "GET", "/kitchen");
  assert.equal(noSlash.headers.get("location"), "/projects/restaurant/kitchen/");
  const asset = await call("main", "GET", "/assets/common.js");
  assert.equal(asset.status, 200);
  assertSecurityHeaders(asset.headers, "common.js");
  const missing = await call("main", "GET", "/nope");
  assert.equal(missing.status, 404);
  assertSecurityHeaders(missing.headers, "404");
  const api = await call("main", "GET", "/api/restaurant/options?app=admin");
  assert.equal(api.headers.get("cache-control"), "no-store");
  assertSecurityHeaders(api.headers, "API");
  assert.equal(api.data.needs_setup, true);
});

test("установка: код установки из секрета, ресторан «Ablazov», PIN только хешем", async () => {
  const wrong = await call("main", "POST", "/api/kassa/setup", { body: { setup_code: "nope", store_name: "Ablazov", owner_name: "Владелец", pin: "7392" } });
  assert.equal(wrong.status, 422);
  const s = await ok("main", "POST", "/api/kassa/setup", { body: { setup_code: INSTALL_SECRET, store_name: "Ablazov", owner_name: "Владелец", pin: "7392" } });
  assert.equal(s.store.name, "Ablazov");
  const again = await call("main", "POST", "/api/kassa/setup", { body: { setup_code: INSTALL_SECRET, store_name: "X", owner_name: "Y", pin: "7393" } });
  assert.equal(again.status, 409);
  const pins = sql("main", "SELECT pin FROM kassa_employees");
  assert.ok(pins.every((r) => r.pin.startsWith("pbkdf2$") && !r.pin.includes("7392")));
  const owner = await ok("main", "POST", "/api/restaurant/login", { body: { employee_id: s.employee.id, pin: "7392", app: "admin" } });
  assert.equal(owner.home, "/projects/restaurant/admin/");
  ctx.admin = owner.token;
  const staff = {};
  for (const [role, pin] of [["waiter", "5821"], ["cook", "6932"], ["cashier", "4703"]]) {
    staff[role] = (await ok("main", "POST", "/api/restaurant/admin/staff", { token: ctx.admin, body: { name: "Тест " + role, role, pin } })).employee;
  }
  const category = (await ok("main", "POST", "/api/restaurant/admin/categories", { token: ctx.admin, body: { name: "Горячее" } })).category;
  ctx.dish = (await ok("main", "POST", "/api/restaurant/admin/dishes", { token: ctx.admin, body: { category_id: category.id, name: "Плов", price: 45000 } })).dish;
  ctx.table = (await ok("main", "POST", "/api/restaurant/admin/tables", { token: ctx.admin, body: { name: "1", seats: 4 } })).table;
  const login = async (role, pin, app) => (await ok("main", "POST", "/api/restaurant/login", { body: { employee_id: staff[role].id, pin, app } })).token;
  ctx.waiter = await login("waiter", "5821", "waiter");
  ctx.cook = await login("cook", "6932", "kitchen");
  ctx.cashier = await login("cashier", "4703", "cashier");
  const me = await ok("main", "GET", "/api/restaurant/me", { token: ctx.waiter });
  assert.ok(me.apps.every((a) => a.url.startsWith("/projects/restaurant/")));
});

async function fullCycle(expectNumber) {
  const opened = await ok("main", "POST", "/api/restaurant/waiter/orders", {
    token: ctx.waiter,
    body: { table_id: ctx.table.id, guests: 2, items: [{ dish_id: ctx.dish.id, qty: 2, comment: "без лука" }], client_uuid: randomUUID() }
  });
  const order = opened.order;
  let board = await ok("main", "GET", "/api/restaurant/kitchen/board", { token: ctx.cook });
  assert.ok(JSON.stringify(board).includes(`"number":${order.number}`), "заказ на экране кухни");
  await ok("main", "POST", `/api/restaurant/waiter/orders/${order.id}/status`, { token: ctx.waiter, body: { status: "ready" } });
  board = await ok("main", "GET", "/api/restaurant/kitchen/board", { token: ctx.cook });
  const shown = await ok("main", "GET", `/api/restaurant/cashier/orders/${order.id}`, { token: ctx.cashier });
  assert.equal(shown.order.status, "ready");
  const paid = await ok("main", "POST", `/api/restaurant/cashier/orders/${order.id}/pay`, { token: ctx.cashier, body: { payment: "cash", received: 100000 } });
  assert.equal(paid.order.status, "paid");
  assert.equal(paid.order.sale_number, expectNumber);
  const replay = await ok("main", "POST", `/api/restaurant/cashier/orders/${order.id}/pay`, { token: ctx.cashier, body: { payment: "cash", received: 100000 } });
  assert.equal(replay.order.sale_number, expectNumber, "повторная оплата не создаёт второй чек");
  const sale = sql("main", `SELECT number, total, payment, received, change_amount FROM kassa_sales WHERE number = ${expectNumber}`);
  assert.deepEqual(sale, [{ number: expectNumber, total: 90000, payment: "cash", received: 100000, change_amount: 10000 }]);
  return paid.order;
}

test("полный цикл: заказ → готово → оплата → чек № 1001, следующий — № 1002", async () => {
  ctx.order1 = await fullCycle(1001);
  ctx.order2 = await fullCycle(1002);
  assert.equal(sql("main", "SELECT COUNT(*) AS c FROM kassa_sales")[0].c, 2);
});

test("sync-воркер: только API синхронизации по токену и JSON-статус в корне", async () => {
  const status = await call("online", "GET", "/");
  assert.equal(status.status, 200);
  assert.deepEqual([status.data.service, status.data.mode, status.data.status, status.data.sync_token], ["restaurant-sync", "online", "ok", "configured"]);
  assertSecurityHeaders(status.headers, "статус");
  assert.equal((await call("online", "GET", "/admin/")).status, 404);
  assert.equal((await call("online", "GET", "/api/restaurant/options?app=admin")).status, 404);
  assert.equal((await call("online", "GET", "/api/kassa/options")).status, 404);
  const anon = await call("online", "GET", "/api/restaurant/sync/ping");
  assert.equal(anon.status, 401);
  assertSecurityHeaders(anon.headers, "401");
  assert.equal((await call("online", "GET", "/api/restaurant/sync/ping", { token: "rs_wrong" })).status, 401);
  assert.equal((await call("online", "GET", "/api/restaurant/sync/ping", { token: SYNC_TOKEN })).data.ok, true);
  assert.equal((await call("main", "GET", "/api/restaurant/sync/ping", { token: SYNC_TOKEN })).status, 404, "основной воркер не принимает синхронизацию");
});

test("синхронизация: меню, заказы и чеки в sync-базе, повтор без дублей", async () => {
  const typed = await call("main", "PUT", "/api/restaurant/admin/sync", { token: ctx.admin, body: { url: url("online", ""), token: "rs_" + "x".repeat(40) } });
  assert.equal(typed.status, 422, "токен в админке не принимается — только секрет");
  await ok("main", "PUT", "/api/restaurant/admin/sync", { token: ctx.admin, body: { url: url("online", "") } });
  assert.deepEqual(sql("main", "SELECT sync_token FROM restaurant_settings"), [{ sync_token: null }]);
  // до первой синхронизации у sync-базы заготовка магазина; первая отправка передаёт ей ресторан «Ablazov»
  const ping = await ok("main", "POST", "/api/restaurant/admin/sync/ping", { token: ctx.admin });
  assert.match(ping.message, /^Связь есть: онлайн-сервер ресторана/);
  const run = await ok("main", "POST", "/api/restaurant/admin/sync/run", { token: ctx.admin });
  assert.equal(run.ok, true, JSON.stringify(run));
  assert.match((await ok("main", "POST", "/api/restaurant/admin/sync/ping", { token: ctx.admin })).message, /«Ablazov»/);
  const count = () => ({
    orders: sql("online", "SELECT COUNT(*) AS c FROM restaurant_orders")[0].c,
    sales: sql("online", "SELECT COUNT(*) AS c FROM kassa_sales")[0].c,
    items: sql("online", "SELECT COUNT(*) AS c FROM restaurant_order_items")[0].c,
    dishes: sql("online", "SELECT COUNT(*) AS c FROM restaurant_dishes")[0].c
  });
  assert.deepEqual(count(), { orders: 2, sales: 2, items: 2, dishes: 1 });
  assert.deepEqual(sql("online", "SELECT number FROM kassa_sales ORDER BY number").map((r) => r.number), [1001, 1002]);
  assert.deepEqual(sql("online", "SELECT name FROM kassa_stores").map((r) => r.name), ["Ablazov"]);
  // повторный запуск и повторная отправка тех же документов не создают дублей
  await ok("main", "POST", "/api/restaurant/admin/sync/run", { token: ctx.admin });
  sql("main", "UPDATE restaurant_orders SET synced_at = NULL; UPDATE kassa_sales SET cloud_synced_at = NULL");
  const rerun = await ok("main", "POST", "/api/restaurant/admin/sync/run", { token: ctx.admin });
  assert.equal(rerun.ok, true, JSON.stringify(rerun));
  assert.deepEqual(count(), { orders: 2, sales: 2, items: 2, dishes: 1 });
  // третий заказ после синхронизации доходит отдельно
  ctx.order3 = await fullCycle(1003);
  await ok("main", "POST", "/api/restaurant/admin/sync/run", { token: ctx.admin });
  assert.deepEqual(count(), { orders: 3, sales: 3, items: 3, dishes: 1 });
});

test("cron: синхронизация по расписанию не дублирует данные", async () => {
  const res = await fetch(`http://localhost:${WORKERS.main.port}/__scheduled?cron=${encodeURIComponent("40 * * * *")}`);
  assert.equal(res.status, 200);
  assert.equal(sql("online", "SELECT COUNT(*) AS c FROM kassa_sales")[0].c, 3);
});

test("перезапуск воркеров ничего не теряет: данные в D1", async () => {
  await stop("main");
  await stop("online");
  await start("main");
  await start("online");
  const kept = await ok("main", "GET", `/api/restaurant/admin/orders/${ctx.order3.id}`, { token: ctx.admin });
  assert.equal(kept.order.sale_number, 1003);
  assert.equal((await ok("main", "GET", "/api/restaurant/me", { token: ctx.cashier })).store.name, "Ablazov", "вход сохранился");
  const next = await fullCycle(1004);
  assert.equal(next.sale_number, 1004);
  assert.equal(sql("online", "SELECT COUNT(*) AS c FROM restaurant_orders")[0].c, 3);
});

test("демо: своя база, PIN 1111/2222/3333/4444, данные создаются сами", async () => {
  const landing = await call("demo", "GET", "/");
  assert.equal(landing.status, 200);
  assert.match(landing.data, /Демо-ресторан «Навруз»/);
  assert.match(landing.data, /href="\/projects\/demo\/restaurant\/kitchen\/"/);
  assertSecurityHeaders(landing.headers, "демо");
  const options = await ok("demo", "GET", "/api/restaurant/options?app=waiter");
  assert.match(options.demo_hint, /1111/);
  const all = await ok("demo", "GET", "/api/restaurant/options?app=admin");
  const byRole = Object.fromEntries(all.employees.map((e) => [e.role, e.id]));
  const pins = { admin: ["1111", "admin"], waiter: ["2222", "waiter"], cook: ["3333", "kitchen"], cashier: ["4444", "cashier"] };
  const tokens = {};
  for (const [role, [pin, app]] of Object.entries(pins)) {
    const employeeId = role === "admin" ? byRole.admin : (await ok("demo", "GET", `/api/restaurant/options?app=${app}`)).employees.find((e) => e.role === role).id;
    tokens[role] = (await ok("demo", "POST", "/api/restaurant/login", { body: { employee_id: employeeId, pin, app } })).token;
  }
  const board = await ok("demo", "GET", "/api/restaurant/kitchen/board", { token: tokens.cook });
  assert.match(JSON.stringify(board), /Лагман/);
  const sales = sql("demo", "SELECT MIN(number) AS lo, MAX(number) AS hi, COUNT(*) AS c FROM kassa_sales")[0];
  assert.equal(sales.lo, 1001);
  assert.equal(sales.hi, 1000 + sales.c);
  assert.equal(sql("demo", "SELECT COUNT(*) AS c FROM restaurant_dishes")[0].c, 22);
  // боевые базы демо не трогает
  assert.equal(sql("main", "SELECT COUNT(*) AS c FROM restaurant_dishes")[0].c, 1);
});
