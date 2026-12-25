# AGENTS.md — Point of Sales

Open-source POS system (200+ stars). Laravel 13 + Inertia 3.0 + React 19.

## Important: This Repo

**Remote:** `git@github.com:aryadwiputra/point-of-sales.git`

**Branch structure:**
- `main` — production. Protected. PR only from `development`.
- `development` — integration branch. Feature branches merge here via PR.
- `release/*` — release candidates. Created from `development`, merged to `main` + tagged.
- `revamp-frontend` — legacy UI overhaul branch (inactive).
- `feature/*` — individual feature work. Branch from `development`, PR to `development`.
- `fix/*` — hotfixes. Branch from `main`, PR to `main` + `development`.

**Tags follow semver:** `v1.0.0`, `v2.1.0`, etc.

## Two Versions: Regular Server and Cloudflare Workers

«Касса и склад» and «Ресторан» exist here in two versions, and the user picks which one to install. `README.md` explains the choice, the differences and both installs. Keep both working; do not remove or merge one into the other.

- **Regular server** — the Laravel app in the repository root (everything below, unless it says otherwise).
- **Cloudflare Workers** — `worker/`: JavaScript Workers + D1, no PHP. `worker/kassa` and `worker/restaurant` are two separate apps with their own databases, `worker/shared` is the PIN check for both. Guide: `worker/README.md`.

Rules:

- **One client.** Edit only `public/kassa`, `public/restaurant` and `resources/views/restaurant`, then run `php artisan worker:site` and `php artisan restaurant:demo-site`. `WorkerSiteTest` and `DemoSiteTest` fail when `worker/*/public` or `demo/` lag behind. Differences between the versions hang on `<body data-edition="worker">` (`R.worker` in the restaurant scripts, `PIN_FIELD` in `public/kassa/app.js`).
- **Two servers.** A rule, field or message of `/api/kassa` or `/api/restaurant` changes in both versions, with a test in both. Exceptions are features that only the regular server has: stock and refunds in the restaurant, network printer, terminal drivers.
- **D1** has no interactive transactions: write with one `db.batch()` and put the guards into the statements. A statement takes at most 100 parameters, so pass id lists as one JSON parameter (`IDS`/`idList` in `worker/kassa/src/db.js`).
- **Schema**: besides the Laravel migration add a new file in `worker/*/migrations/`. Never edit an applied one.
- **Sync format v2** is shared: a Laravel server and a Worker can be paired as main and online server.
- `worker/ablazov/*.jsonc` are the owner's live Workers. Never deploy them or touch their databases without the owner's explicit word.

## Stack

- **Backend**: Laravel 13 (composer.json requires PHP ^8.3; CI tests on PHP 8.4)
- **Frontend**: Inertia.js 3.0 + React 19, Vite 6
- **CI**: `.github/workflows/deploy.yml` uses PHP 8.4 + Node 22 for build, Node 24.15 on deploy VPS
- **Styling**: Tailwind CSS 3 (custom theme in `tailwind.config.js`)
- **Auth/RBAC**: Spatie Laravel Permission + Laravel Breeze
- **REST API**: Sanctum token-based at `/api/v1`; Scramble docs at `/docs/api`, spec at `/docs/api.json` — signed-in users only, others need `SCRAMBLE_DOCS_TOKEN` (`?token=`)
- **DB**: SQLite file `database/database.sqlite` (default; WAL, busy timeout, IMMEDIATE transactions in `config/database.php`); MySQL optional; SQLite in-memory for tests
- **i18n**: react-i18next; locales in `resources/js/i18n/locales`; `SetLocale` middleware on web group
- **Payment gateways**: Midtrans, Xendit (webhooks in `routes/api.php`)
- **WhatsApp**: whatsapp-web.js via separate Node service (`whatsapp-service/`, port 3001)

## CI / Deploy

- **CI validates and tests** — `.github/workflows/deploy.yml` validates Composer, runs `npm run build`, and executes `php artisan test --compact` with PHP 8.4, Node 22, and SQLite. Its `worker` job runs `npm test` in `worker/` (no Cloudflare account, nothing is deployed). Run `php artisan test` and, after changes in `worker/`, `npm test` there before every PR.
- **Push to `main` auto-deploys to production** (`dikasir.web.id` via SSH) — only in the original repository `aryadwiputra/point-of-sales`, other copies skip the deploy job. `.github/workflows/demo-pages.yml` publishes `demo/` to GitHub Pages when it changes on `main`. Never push directly to `main` — use the release process below.
- Deploy VPS uses Node 24.15 + PHP 8.4 (`php8.4 artisan migrate --force`).
- npm is the package manager of record (`package-lock.json` committed, `bun.lock` gitignored). CI/deploy run `npm ci`. Don't switch to bun/yarn lockfiles.

## Developer Commands

```bash
# Initial setup (.env.example is production-ready: for local dev set APP_ENV=local, APP_DEBUG=true, APP_URL=http://localhost:8000, SESSION_SECURE_COOKIE=false)
cp .env.example .env
touch database/database.sqlite
composer install && PUPPETEER_SKIP_DOWNLOAD=true npm install
php artisan key:generate
php artisan migrate --seed
php artisan storage:link
# After the server starts, open the root URL; first install automatically redirects to /setup.

# Dev — runs server, queue, logs (pail), and vite in one command
composer run dev     # equivalent to `php artisan dev` (Laravel 13 DevCommand)

# Testing
php artisan test                     # all
php artisan test --filter=FooTest    # one class
php artisan test --filter=test_name  # one method

# WhatsApp Service (separate terminal)
cd whatsapp-service
npm install && npm start             # port 3001

# PM2 for production
pm2 start whatsapp-service/server.js --name wa-service

# Artisan commands
php artisan inventory:reconcile           # report global vs pivot stock mismatch
  php artisan inventory:reconcile --fix     # align global stock to pivot sum
  php artisan outlet:audit                  # read-only outlet/warehouse data audit
  php artisan outlet:audit --strict         # read-only audit with rollout failure status
  php artisan outlet:legacy-audit           # classify warehouse-less records; no mutation
php artisan reorder:generate              # generate draft PO from low-stock products (daily 02:00)
php artisan crm:sync-segments             # refresh auto segment memberships (daily 01:00)
php artisan crm:generate-reminders       # queue campaign reminder messages (daily 01:15)
php artisan scramble:cache               # warm Scramble OpenAPI cache
php artisan scramble:clear               # invalidate Scramble OpenAPI cache
php artisan seed:demo                    # regenerate full demo dataset (truncates demo tables; --force skips confirm)
php artisan restaurant:demo --force      # demo restaurant (admin PIN 1111, waiter 2222, cook 3333, cashier 4444; terminal in test mode); same KASSA_DEMO_ENABLED guard
php artisan restaurant:demo-site         # rebuild static browser demo demo/ (launcher + apps + API emulator); then `node demo/tools/build-guide.cjs` for guide screenshots + PDF
php artisan worker:site                  # copy the client from public/ to the Cloudflare version (worker/*/public)
php artisan restaurant:sync [--retry]    # local server ↔ online server (scheduled daily at RESTAURANT_SYNC_TIME + hourly retry)
php artisan restaurant:print-queue       # retry kitchen network printer jobs (scheduled every minute)
php artisan kassa:demo --force           # «Касса и склад» two demo shops (PIN owner 1111, sellers 2222–4444, branch 5555); only with KASSA_DEMO_ENABLED=true and APP_ENV≠production, otherwise the command does not exist
php artisan db:seed --class=DemoSeeder --force # explicit full demo dataset (never use on production)

# Cloudflare Workers version (Node 22.13+, no Cloudflare account needed)
cd worker && npm ci
npm test                             # all Worker tests on local workerd + D1; test:kassa / test:restaurant for one app
npm run dev:kassa                    # local demo, http://localhost:8787/kassa/
npm run dev:restaurant               # local demo, http://localhost:8787/

# Formatting
vendor/bin/pint

# Production build
PUPPETEER_SKIP_DOWNLOAD=true npm run build   # CI/deploy skip Puppeteer's Chromium download
```

Production must trigger `php artisan schedule:run` every minute for the scheduled CRM and reorder commands.

## Architecture

- **Controllers**: `app/Http/Controllers/Apps/` — per-module web controllers (~35)
- **API Controllers**: `app/Http/Controllers/Api/` — REST API (Sanctum token auth)
- **Services**: `app/Services/` — ~22 services: AuditLog, BatchService, CashierShiftService, DineOrderService, GoodsReceivingService, LoyaltyService, PaymentGatewayManager, PricingService, PriceListService, PurchaseOrderService, ReorderService, StockMutationService, StockTransferService, UnitConversionService, WhatsAppService, etc.
- **Layouts**: `POSLayout.jsx` (POS), `DashboardLayout.jsx` (admin), `AuthenticatedLayout.jsx` (profile), `GuestLayout.jsx` (auth), `PublicLayout.jsx` (public dine-in)
- **Routes**: `routes/web.php` (~50+ dashboard routes), `routes/api.php` (webhooks + REST API), `routes/auth.php` (Breeze)
- **«Касса и склад»** (separate mobile shop app): static client in `public/kassa/`, API `/api/kassa` (PIN login → bearer token via `kassa.auth`, owner-only via `kassa.owner`), models `app/Models/Kassa`, logic `app/Services/Kassa` (all stock/money/report/forecast math server-side), tables `kassa_*`, tests `tests/Feature/Kassa`. Multi-store: every data row has `store_id`, isolated by the `StoreScope` global scope (`BelongsToStore` trait) using `App\Support\Kassa\StoreContext`, set from the token's store in `kassa.auth`; owners are global (`store_id` NULL), sellers belong to one store. Offline sales queue on the device and sync via `POST /api/kassa/sales/sync` (idempotent by `client_uuid`; stock never below zero, shortage recorded — rule in `KassaService::syncOffline`). First run: web setup wizard (store, owner, strong PIN via `App\Rules\KassaPin`; `KASSA_SETUP_CODE` required in production). No demo data unless `KASSA_DEMO_ENABLED=true` outside production. Docs and deploy steps: `docs/kassa-sklad.md`. Tablet layout (≥768px), PWA install and thin native wrappers `mobile/android` (Kotlin WebView, `./gradlew assembleDebug`) and `mobile/ios` (Swift WKWebView, Xcode on a Mac) — `docs/kassa-mobile.md`; wrappers talk to the page via `NATIVE` in `public/kassa/app.js`.
- **Ресторан** (apps `/admin`, `/waiter`, `/cashier`, `/kitchen` on top of the kassa): pages/PWA `routes/restaurant.php` + `resources/views/restaurant` + static `public/restaurant/*.js` (`floor.js` is the shared hall module of waiter and cashier); API `/api/restaurant` (same PIN token `kassa.auth`, role gate `kassa.app:{admin|waiter|cashier|kitchen|kassa}` — waiter/cashier/cook are also locked out of `/api/kassa`; waiter and cashier share the floor routes `/{waiter|cashier}/…`); models `app/Models/Restaurant`, logic `app/Services/Restaurant` (`OrderService` — order lifecycle incl. takeaway (`type=takeaway`, prepaid → closes on «Выдан») and status marks `setStatus` (the kitchen screen is a passive display without buttons; marks come from waiter/cashier/admin), paid order → `kassa_sales`; `Terminal/*` — payment terminal layer: `PaymentTerminal` driver interface, `EmulatorTerminal` (test mode), reference `JsonTcpTerminal` + `TerminalTransport` (`FakeTerminalTransport` in tests), order closes only on `approved`; `Printing/PrintQueue` — ESC/POS over TCP 9100 with retries, browser printing via the kitchen screen; `Sync/*` — local→online push append-only by uuid, online→local pull where online wins via `version`, format v2). `DEPLOY_MODE=local|online` (`config/restaurant.php`); sync endpoints `/api/restaurant/sync/*` work only online with a per-restaurant sync token. Two deployments from one branch: clean (no demo data, setup wizard with `KASSA_SETUP_CODE`) and demo (`KASSA_DEMO_ENABLED=true` outside production + `restaurant:demo`), guarded by `CleanInstallTest`. Kassa docs keep `synced_at` for offline phone sales, cloud sync uses `cloud_synced_at`. Tests `tests/Feature/Restaurant` (printer = `FakePrinterTransport`, terminal = `FakeTerminalTransport`, online server = second in-memory SQLite connection). Docs: `docs/restaurant.md`. Static demo `demo/` (no server): launcher `index.html`, user guide `guide.html` + `restaurant-guide.pdf`, in-browser API emulator `demo/assets/demo-server.js` (`window.RESTAURANT_DEMO`, picked up by `common.js`); app pages/assets there are generated by `restaurant:demo-site` — never edit them by hand, `DemoSiteTest` fails when `demo/` lags behind `public/restaurant`; see `demo/README.md`.
- **Inertia shared props**: `HandleInertiaRequests.php` — auth, permissions, notifications (low stock, receivables, payables aging), active shift, store profile, appVersion

## Middleware

| Alias | Class | Applied to |
|-------|-------|------------|
| `permission` | Spatie PermissionMiddleware | Every dashboard route |
| `step_up` | EnsureRecentPasswordConfirmation | Sensitive create/update/delete: roles, users, payment settings, bank accounts, payment confirm |
| `active_shift` | EnsureActiveCashierShift | All POS transaction actions (cart CRUD, hold/resume, checkout) |
| `bot.guard` | EnsureBotGuard | Login/register/forgot-password (honeypot + timer) |
| `registration.enabled` | EnsurePublicRegistrationEnabled | Register route (default: off) |
| `abilities` | CheckAbilities (Sanctum) | API master-data resources (`{module}-*`) and `/pos/*` (`pos-access`); `/auth/*` is auth-only |

## Seeder Chain & First-Install Setup

`DatabaseSeeder` runs only system-essential seeders with permission cache reset before & after:

```
PermissionSeeder → RoleSeeder → PaymentSettingSeeder → DineInSettingsSeeder
```

After seeding, a default `PUSAT` warehouse is created and existing product stock is migrated to the `product_warehouse` pivot.

**No default users.** Admin account, store profile, business type, categories, and main warehouse are created via the first-install setup wizard at `/setup`. Open the root URL after migration; it automatically redirects to `/setup` while `Setting::app_setup_completed` is false. The `setup.notinstalled` middleware redirects to login once setup is done.

**Demo data is opt-in, not part of `DatabaseSeeder`:** run `php artisan db:seed --class=DemoSeeder --force` (or `php artisan seed:demo --force`) for the complete demo dataset. It creates demo outlets `MAL`, `TKB`, and `PUT`; `PUSAT` remains a central non-sales warehouse. Demo accounts (password `password`): `arya@gmail.com` (super-admin, all outlets), `manager@gmail.com` (manager role, MAL+TKB), `cashier@gmail.com` (cashier, MAL). Never run the demo seeder on production. Full dataset details: `docs/demo-data.md`.

**Email verification is disabled** — `User` no longer implements `MustVerifyEmail`, dashboard routes carry no `verified` middleware, and the verification routes/controllers/pages are removed. `markEmailAsVerified()` is still available via the retained trait (used by seeders and tests).

## Inventory Model

`product_warehouse.stock` is the operational source of truth. `products.stock` is maintained as a global aggregate — both must be updated in the same DB transaction for every mutation. Always prefer locking `product_warehouse` rows with `lockForUpdate()` before decrementing. Use `inventory:reconcile --fix` to align global stock after data repairs.

## Critical Gotchas

1. **Permission cache stale after seed** — logout + login again. Seeder resets cache but session still holds old permissions.
2. **Webhooks need public APP_URL** — Midtrans/Xendit won't work with localhost.
3. **Product images need storage:link** — `php artisan storage:link` or images won't render.
4. **Missing migrations cause 500 on new modules** — run `php artisan migrate` for newer modules (purchase orders, goods receiving, supplier returns, stock opname, dine-in, etc.).
5. **Tests force SQLite in-memory** — `phpunit.xml` sets `DB_CONNECTION=sqlite`, `DB_DATABASE=:memory:`. Don't assume MySQL features. **Set `tax_rate=0` on test Product::create** to avoid PPN changing grand_total.
6. **Dev servers unified** — `composer run dev` starts server + queue + pail + vite together (`php artisan dev`). WA service stays separate.
7. **WhatsApp service separate** — `whatsapp-service/` needs `npm start` in another terminal + `WA_SERVICE_URL` in .env.
8. **CRM campaign auto-send** — requires `wa_enabled=true` + connected device in Settings > WhatsApp.
9. **Version bump on release** — update `APP_VERSION` in `.env` + `.env.example` when tagging.
10. **Concurrency patterns** — all stock mutations (checkout, transfer, receiving, payment) are wrapped in `DB::transaction` with `lockForUpdate()` on affected rows. Never skip the transaction or lock.
11. **Dine-in online payment is disabled** — `payment_option=pay_online` returns 422. Only `pay_at_counter` is accepted.

## Release Process

1. `development` accumulates features → branch `release/X.Y.Z`
2. QA/fix on `release/X.Y.Z` → merge to `main`
3. Tag: `git tag -a vX.Y.Z -m "vX.Y.Z"` on `main`
4. Merge `release/X.Y.Z` back to `development`
5. GitHub Release created from tag

## Frontend

- **Icons**: `@tabler/icons-react`
- **Alerts/confirm**: `react-hot-toast` + `sweetalert2`
- **Charts**: `chart.js`
- **Routing**: Ziggy `route()` helper available
- **Offline mode**: `resources/js/Utils/offlineDb.js` (IndexedDB via `idb`) queues transactions when offline, flushes on reconnect; idempotent via `client_uuid` — server price wins
- **ESC/POS printing**: `resources/js/Utils/escpos.js` (WebUSB, Chromium-only; fallback `window.print()`)
- **Tailwind tokens**: `primary` (indigo), `accent` (cyan), `success` (emerald), `warning` (amber), `danger` (rose)
- **i18n**: Indonesian (`id.json`) and English (`en.json`) in `resources/js/i18n/locales`

## Docs

- Modules: `docs/features/`
- Architecture: `docs/architecture-overview.md`
- Config: `docs/configuration.md`
- Cloudflare Workers version: `worker/README.md`
- Feature index: `docs/feature-index.md`
- Manual QA checklist (QRIS, ESC/POS, offline sync): `docs/testing-manual.md`

## Test Conventions

- Use `RefreshDatabase` trait on every test class
- Seed: `PermissionSeeder → RoleSeeder → UserSeeder` before every test
- Admin: `arya@gmail.com` (super-admin, all permissions); manager: `manager@gmail.com`; cashier: `cashier@gmail.com`
- **Always call `markEmailAsVerified()`** before `actingAs()` for HTTP controller tests (email verification is disabled, but the trait method remains available)
- `PUSAT` warehouse: `type='main'`, `is_active=true`, `sort_order=0`
- Product needs: `image`, `barcode`, `sku`, `title`, `description`, `category_id`, `buy_price`, `sell_price`, `stock`, `tax_rate=0`
- Attach warehouse stock: `$warehouse->products()->attach($product->id, ['stock' => N])` or `$product->warehouses()->attach($warehouse->id, ['stock' => N])`
- Open shift: `app(CashierShiftService::class)->openShift($cashier, $cashier, $openingCash, null, $warehouse->id)`
- **PHPUnit 12: no `$faker` property** — use `static int $seq = 0` counters or `uniqid()` for unique values
- For API tests: `Sanctum::actingAs($user, ['*'])` — explicit abilities required; TransientToken does not bypass `abilities` middleware

## API Ability System

Master-data API routes (`/api/v1/products`, `/customers`, `/categories`, `/warehouses`, `/suppliers`) enforce Sanctum abilities matching Spatie permission names:

| Route | Ability |
|-------|---------|
| index, show | `{module}-access` |
| store | `{module}-create` |
| update | `{module}-edit` (products/customers/categories) or `{module}-update` (warehouses) |
| destroy | `{module}-delete` |
| suppliers (all verbs) | `suppliers-access` |
| `/api/v1/pos/*` (all verbs) | `pos-access` |

`/api/v1/auth/*` is auth-only (no abilities). Token abilities are stamped at login from Spatie permissions + `'user:read'`. Public registration creates a token with only `'user:read'` (so it cannot reach `/pos/*`). The `pos-access` permission is granted to `cashier`, `manager`, and `super-admin` roles by the seeders. Existing mobile tokens must re-login after this change to receive `pos-access`.

API tests must use `Sanctum::actingAs($user, ['*'])` or real tokens via `$user->createToken('test', $abilities)->plainTextToken`.

## Skills Integration

**LOAD SKILL BEFORE EXECUTING** — do not skip skill loading:

| Trigger | Skill | Action |
|---------|-------|--------|
| Before creating features, components, adding functionality | `skill:brainstorming` | Classify request → present design → get approval |
| Multi-step task after approved design | `skill:writing-plans` | Create implementation plan → execute via `skill:executing-plans` |
| Code review for over-engineering | `skill:ponytail-review` | Check diff for unnecessary complexity, unused abstractions |
| E2E browser testing | `skill:webapp-testing` | Use Playwright with `scripts/with_server.py` |

**Default Mode: Ponytail** (`skill:ponytail` active) — stdlib first, YAGNI ruthless, native features before libraries.

**Session Tracking:** After session ends, invoke `skill:obsidian-cli` to export session note to Obsidian vault.

## Route Naming Gotchas

- Price list sidebar link: `price-lists.index` (NOT `settings.price-lists.index`)
- Profile URL: `/dashboard/profile` (NOT `/apps/profile`)
- Public invoice: `/share/transactions/{invoice}?token={access_token}`
