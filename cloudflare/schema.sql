-- Схема D1 ресторана: одна и та же для всех трёх баз — restaurant (основное приложение),
-- restaurant-online (sync-база) и restaurant-demo (демо). Повторное применение безопасно:
-- таблицы и индексы создаются только если их ещё нет, данные не трогаются.
--   npx wrangler d1 execute restaurant --remote --file=schema.sql -c wrangler.restaurant.jsonc
-- Структура повторяет миграции Laravel (kassa_*, restaurant_*); деньги — целые суммы в сумах,
-- время — строки UTC «YYYY-MM-DD HH:MM:SS».

CREATE TABLE IF NOT EXISTS kassa_stores (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    address TEXT,
    is_demo INTEGER NOT NULL DEFAULT 0,
    next_sale_no INTEGER NOT NULL DEFAULT 1001,
    next_return_no INTEGER NOT NULL DEFAULT 1,
    next_income_no INTEGER NOT NULL DEFAULT 1,
    next_audit_no INTEGER NOT NULL DEFAULT 1,
    next_order_no INTEGER NOT NULL DEFAULT 1,
    created_at TEXT,
    updated_at TEXT
);

CREATE TABLE IF NOT EXISTS kassa_employees (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    role TEXT NOT NULL, -- owner | seller | admin | waiter | cashier | cook
    phone TEXT,
    pin TEXT NOT NULL, -- PBKDF2-хеш, открытый PIN не хранится
    active INTEGER NOT NULL DEFAULT 1,
    store_id INTEGER REFERENCES kassa_stores(id) ON DELETE SET NULL, -- NULL у владельцев
    uuid TEXT UNIQUE, -- для синхронизации справочников
    version INTEGER NOT NULL DEFAULT 1,
    synced_at TEXT,
    created_at TEXT,
    updated_at TEXT
);

CREATE TABLE IF NOT EXISTS kassa_tokens (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    employee_id INTEGER NOT NULL REFERENCES kassa_employees(id) ON DELETE CASCADE,
    token_hash TEXT NOT NULL UNIQUE, -- sha256 открытого токена
    last_used_at TEXT,
    expires_at TEXT NOT NULL,
    store_id INTEGER REFERENCES kassa_stores(id) ON DELETE SET NULL, -- ресторан, выбранный на устройстве
    created_at TEXT,
    updated_at TEXT
);

CREATE TABLE IF NOT EXISTS kassa_login_attempts (
    employee_id INTEGER PRIMARY KEY REFERENCES kassa_employees(id) ON DELETE CASCADE,
    attempts INTEGER NOT NULL DEFAULT 0,
    window_start TEXT NOT NULL,
    locked_until TEXT
);

CREATE TABLE IF NOT EXISTS kassa_products (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    category TEXT NOT NULL,
    barcode TEXT NOT NULL, -- EAN-13 проверяет Worker
    buy_price INTEGER NOT NULL DEFAULT 0,
    sell_price INTEGER NOT NULL,
    stock INTEGER NOT NULL DEFAULT 0,
    min_stock INTEGER NOT NULL DEFAULT 0,
    store_id INTEGER REFERENCES kassa_stores(id) ON DELETE CASCADE,
    uuid TEXT UNIQUE,
    created_at TEXT,
    updated_at TEXT,
    UNIQUE (store_id, barcode)
);

CREATE TABLE IF NOT EXISTS kassa_sales (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    number INTEGER NOT NULL,
    employee_id INTEGER REFERENCES kassa_employees(id) ON DELETE SET NULL,
    customer TEXT,
    payment TEXT NOT NULL, -- cash | card | qr
    total INTEGER NOT NULL,
    cost_total INTEGER NOT NULL,
    received INTEGER,
    change_amount INTEGER NOT NULL DEFAULT 0,
    client_uuid TEXT UNIQUE, -- идемпотентность офлайн-чеков (уникален глобально, как в Laravel)
    synced_at TEXT, -- когда офлайн-чек дошёл до сервера; NULL у обычных чеков
    client_total INTEGER, -- сумма на устройстве у офлайн-чека
    store_id INTEGER REFERENCES kassa_stores(id) ON DELETE CASCADE,
    uuid TEXT UNIQUE,
    cloud_synced_at TEXT, -- когда чек ушёл на онлайн-сервер ресторана
    created_at TEXT,
    updated_at TEXT,
    UNIQUE (store_id, number)
);

CREATE TABLE IF NOT EXISTS kassa_sale_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    sale_id INTEGER NOT NULL REFERENCES kassa_sales(id) ON DELETE CASCADE,
    product_id INTEGER REFERENCES kassa_products(id) ON DELETE SET NULL,
    name TEXT NOT NULL,
    qty INTEGER NOT NULL,
    price INTEGER NOT NULL,
    cost INTEGER NOT NULL,
    shortage INTEGER NOT NULL DEFAULT 0,
    store_id INTEGER REFERENCES kassa_stores(id) ON DELETE CASCADE,
    uuid TEXT UNIQUE
);

CREATE TABLE IF NOT EXISTS kassa_returns (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    number INTEGER NOT NULL,
    sale_id INTEGER NOT NULL REFERENCES kassa_sales(id) ON DELETE CASCADE,
    employee_id INTEGER REFERENCES kassa_employees(id) ON DELETE SET NULL,
    payment TEXT NOT NULL,
    reason TEXT NOT NULL,
    total INTEGER NOT NULL,
    cost_total INTEGER NOT NULL,
    store_id INTEGER REFERENCES kassa_stores(id) ON DELETE CASCADE,
    uuid TEXT UNIQUE,
    cloud_synced_at TEXT,
    created_at TEXT,
    updated_at TEXT,
    UNIQUE (store_id, number)
);

CREATE TABLE IF NOT EXISTS kassa_return_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    return_id INTEGER NOT NULL REFERENCES kassa_returns(id) ON DELETE CASCADE,
    sale_item_id INTEGER NOT NULL REFERENCES kassa_sale_items(id) ON DELETE CASCADE,
    product_id INTEGER REFERENCES kassa_products(id) ON DELETE SET NULL,
    name TEXT NOT NULL,
    qty INTEGER NOT NULL,
    price INTEGER NOT NULL,
    cost INTEGER NOT NULL,
    store_id INTEGER REFERENCES kassa_stores(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS kassa_incomes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    number INTEGER NOT NULL,
    employee_id INTEGER REFERENCES kassa_employees(id) ON DELETE SET NULL,
    supplier TEXT,
    total INTEGER NOT NULL,
    store_id INTEGER REFERENCES kassa_stores(id) ON DELETE CASCADE,
    uuid TEXT UNIQUE,
    cloud_synced_at TEXT,
    created_at TEXT,
    updated_at TEXT,
    UNIQUE (store_id, number)
);

CREATE TABLE IF NOT EXISTS kassa_income_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    income_id INTEGER NOT NULL REFERENCES kassa_incomes(id) ON DELETE CASCADE,
    product_id INTEGER REFERENCES kassa_products(id) ON DELETE SET NULL,
    name TEXT NOT NULL,
    qty INTEGER NOT NULL,
    cost INTEGER NOT NULL,
    store_id INTEGER REFERENCES kassa_stores(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS kassa_audits (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    number INTEGER NOT NULL,
    employee_id INTEGER REFERENCES kassa_employees(id) ON DELETE SET NULL,
    store_id INTEGER REFERENCES kassa_stores(id) ON DELETE CASCADE,
    uuid TEXT UNIQUE,
    cloud_synced_at TEXT,
    created_at TEXT,
    updated_at TEXT,
    UNIQUE (store_id, number)
);

CREATE TABLE IF NOT EXISTS kassa_audit_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    audit_id INTEGER NOT NULL REFERENCES kassa_audits(id) ON DELETE CASCADE,
    product_id INTEGER REFERENCES kassa_products(id) ON DELETE SET NULL,
    name TEXT NOT NULL,
    expected INTEGER NOT NULL,
    actual INTEGER NOT NULL,
    cost INTEGER NOT NULL,
    store_id INTEGER REFERENCES kassa_stores(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS restaurant_settings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    store_id INTEGER NOT NULL UNIQUE REFERENCES kassa_stores(id) ON DELETE CASCADE,
    uuid TEXT UNIQUE,
    version INTEGER NOT NULL DEFAULT 1,
    synced_at TEXT,
    cook_minutes INTEGER NOT NULL DEFAULT 15,
    receipt_header TEXT,
    receipt_footer TEXT,
    printer_mode TEXT NOT NULL DEFAULT 'off', -- off | network | browser
    printer_host TEXT,
    printer_port INTEGER NOT NULL DEFAULT 9100,
    printer_codepage TEXT NOT NULL DEFAULT 'cp866',
    printer_width INTEGER NOT NULL DEFAULT 48,
    sync_url TEXT,
    sync_token TEXT, -- токен ЧУЖОГО онлайн-сервера (клиентская сторона)
    sync_token_hash TEXT UNIQUE, -- sha256 sync-токена ЭТОГО ресторана (серверная сторона)
    sync_token_hint TEXT,
    sync_token_issued_at TEXT,
    terminal_enabled INTEGER NOT NULL DEFAULT 0,
    terminal_host TEXT,
    terminal_port INTEGER,
    terminal_test INTEGER NOT NULL DEFAULT 0,
    created_at TEXT,
    updated_at TEXT
);

CREATE TABLE IF NOT EXISTS restaurant_tables (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    store_id INTEGER NOT NULL REFERENCES kassa_stores(id) ON DELETE CASCADE,
    uuid TEXT UNIQUE,
    version INTEGER NOT NULL DEFAULT 1,
    synced_at TEXT,
    name TEXT NOT NULL,
    seats INTEGER NOT NULL DEFAULT 4,
    active INTEGER NOT NULL DEFAULT 1,
    sort INTEGER NOT NULL DEFAULT 0,
    created_at TEXT,
    updated_at TEXT,
    deleted_at TEXT
);

CREATE TABLE IF NOT EXISTS restaurant_categories (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    store_id INTEGER NOT NULL REFERENCES kassa_stores(id) ON DELETE CASCADE,
    uuid TEXT UNIQUE,
    version INTEGER NOT NULL DEFAULT 1,
    synced_at TEXT,
    name TEXT NOT NULL,
    sort INTEGER NOT NULL DEFAULT 0,
    created_at TEXT,
    updated_at TEXT,
    deleted_at TEXT
);

CREATE TABLE IF NOT EXISTS restaurant_dishes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    store_id INTEGER NOT NULL REFERENCES kassa_stores(id) ON DELETE CASCADE,
    uuid TEXT UNIQUE,
    version INTEGER NOT NULL DEFAULT 1,
    synced_at TEXT,
    category_id INTEGER REFERENCES restaurant_categories(id) ON DELETE SET NULL,
    name TEXT NOT NULL,
    description TEXT,
    price INTEGER NOT NULL DEFAULT 0,
    active INTEGER NOT NULL DEFAULT 1,
    stop INTEGER NOT NULL DEFAULT 0,
    sort INTEGER NOT NULL DEFAULT 0,
    created_at TEXT,
    updated_at TEXT,
    deleted_at TEXT
);

CREATE TABLE IF NOT EXISTS restaurant_orders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    store_id INTEGER NOT NULL REFERENCES kassa_stores(id) ON DELETE CASCADE,
    uuid TEXT UNIQUE,
    number INTEGER NOT NULL,
    type TEXT NOT NULL DEFAULT 'table', -- table | takeaway
    table_id INTEGER REFERENCES restaurant_tables(id) ON DELETE SET NULL,
    table_name TEXT,
    waiter_id INTEGER REFERENCES kassa_employees(id) ON DELETE SET NULL,
    waiter_name TEXT,
    guests INTEGER,
    comment TEXT,
    status TEXT NOT NULL DEFAULT 'new', -- new | cooking | ready | served | paid | cancelled
    total INTEGER NOT NULL DEFAULT 0,
    payment TEXT, -- cash | card
    received INTEGER,
    change_amount INTEGER NOT NULL DEFAULT 0,
    sale_id INTEGER REFERENCES kassa_sales(id) ON DELETE SET NULL,
    closed_by INTEGER REFERENCES kassa_employees(id) ON DELETE SET NULL,
    bill_at TEXT,
    paid_at TEXT,
    cancelled_at TEXT,
    cancel_reason TEXT,
    synced_at TEXT,
    created_at TEXT,
    updated_at TEXT,
    UNIQUE (store_id, number)
);

CREATE TABLE IF NOT EXISTS restaurant_kitchen_tickets (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    store_id INTEGER NOT NULL REFERENCES kassa_stores(id) ON DELETE CASCADE,
    order_id INTEGER NOT NULL REFERENCES restaurant_orders(id) ON DELETE CASCADE,
    batch INTEGER NOT NULL DEFAULT 1,
    employee_id INTEGER REFERENCES kassa_employees(id) ON DELETE SET NULL,
    comment TEXT,
    client_uuid TEXT UNIQUE, -- идемпотентность отправки заказа на кухню
    sent_at TEXT NOT NULL,
    created_at TEXT,
    updated_at TEXT,
    UNIQUE (order_id, batch)
);

CREATE TABLE IF NOT EXISTS restaurant_order_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    store_id INTEGER NOT NULL REFERENCES kassa_stores(id) ON DELETE CASCADE,
    order_id INTEGER NOT NULL REFERENCES restaurant_orders(id) ON DELETE CASCADE,
    ticket_id INTEGER REFERENCES restaurant_kitchen_tickets(id) ON DELETE SET NULL,
    batch INTEGER NOT NULL DEFAULT 1,
    dish_id INTEGER REFERENCES restaurant_dishes(id) ON DELETE SET NULL,
    name TEXT NOT NULL,
    price INTEGER NOT NULL DEFAULT 0,
    qty INTEGER NOT NULL DEFAULT 1,
    comment TEXT,
    status TEXT NOT NULL DEFAULT 'new', -- new | cooking | ready | served | cancelled
    sent_at TEXT,
    cooking_at TEXT,
    ready_at TEXT,
    served_at TEXT,
    cancelled_at TEXT,
    created_at TEXT,
    updated_at TEXT
);

CREATE TABLE IF NOT EXISTS restaurant_print_jobs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    store_id INTEGER NOT NULL REFERENCES kassa_stores(id) ON DELETE CASCADE,
    order_id INTEGER REFERENCES restaurant_orders(id) ON DELETE CASCADE,
    ticket_id INTEGER REFERENCES restaurant_kitchen_tickets(id) ON DELETE SET NULL,
    kind TEXT NOT NULL, -- kitchen | cancel | guest | test
    title TEXT NOT NULL,
    document TEXT NOT NULL, -- JSON документа чека {width, lines:[…]}
    status TEXT NOT NULL DEFAULT 'pending', -- pending | printing | done | failed
    attempts INTEGER NOT NULL DEFAULT 0,
    last_error TEXT,
    next_attempt_at TEXT,
    locked_until TEXT,
    printed_at TEXT,
    printed_via TEXT, -- browser
    created_at TEXT,
    updated_at TEXT
);

CREATE TABLE IF NOT EXISTS restaurant_terminal_payments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    store_id INTEGER NOT NULL REFERENCES kassa_stores(id) ON DELETE CASCADE,
    order_id INTEGER NOT NULL REFERENCES restaurant_orders(id) ON DELETE CASCADE,
    employee_id INTEGER REFERENCES kassa_employees(id) ON DELETE SET NULL,
    amount INTEGER NOT NULL,
    driver TEXT NOT NULL, -- emulator | json
    status TEXT NOT NULL DEFAULT 'pending', -- pending | approved | declined | cancelled | error
    message TEXT,
    reference TEXT,
    auth_code TEXT,
    card TEXT,
    meta TEXT, -- JSON
    errors INTEGER NOT NULL DEFAULT 0,
    finished_at TEXT,
    created_at TEXT,
    updated_at TEXT
);

CREATE TABLE IF NOT EXISTS restaurant_sync_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    store_id INTEGER NOT NULL REFERENCES kassa_stores(id) ON DELETE CASCADE,
    direction TEXT NOT NULL, -- sync | push | pull
    trigger TEXT, -- schedule | retry | manual | remote
    status TEXT NOT NULL, -- running | ok | failed
    sent TEXT, -- JSON счётчиков
    received TEXT, -- JSON счётчиков
    error TEXT,
    started_at TEXT NOT NULL,
    finished_at TEXT,
    created_at TEXT,
    updated_at TEXT
);

CREATE INDEX IF NOT EXISTS kassa_employees_store_id_index ON kassa_employees (store_id);
CREATE INDEX IF NOT EXISTS kassa_tokens_store_id_index ON kassa_tokens (store_id);
CREATE INDEX IF NOT EXISTS kassa_products_category_index ON kassa_products (category);
CREATE INDEX IF NOT EXISTS kassa_products_store_id_index ON kassa_products (store_id);
CREATE INDEX IF NOT EXISTS kassa_sales_created_at_index ON kassa_sales (created_at);
CREATE INDEX IF NOT EXISTS kassa_sales_store_created_index ON kassa_sales (store_id, created_at);
CREATE INDEX IF NOT EXISTS kassa_sale_items_store_id_index ON kassa_sale_items (store_id);
CREATE INDEX IF NOT EXISTS kassa_returns_created_at_index ON kassa_returns (created_at);
CREATE INDEX IF NOT EXISTS kassa_returns_store_id_index ON kassa_returns (store_id);
CREATE INDEX IF NOT EXISTS kassa_return_items_store_id_index ON kassa_return_items (store_id);
CREATE INDEX IF NOT EXISTS kassa_incomes_created_at_index ON kassa_incomes (created_at);
CREATE INDEX IF NOT EXISTS kassa_incomes_store_id_index ON kassa_incomes (store_id);
CREATE INDEX IF NOT EXISTS kassa_income_items_store_id_index ON kassa_income_items (store_id);
CREATE INDEX IF NOT EXISTS kassa_audits_created_at_index ON kassa_audits (created_at);
CREATE INDEX IF NOT EXISTS kassa_audits_store_id_index ON kassa_audits (store_id);
CREATE INDEX IF NOT EXISTS kassa_audit_items_store_id_index ON kassa_audit_items (store_id);
CREATE INDEX IF NOT EXISTS restaurant_tables_store_id_index ON restaurant_tables (store_id);
CREATE INDEX IF NOT EXISTS restaurant_categories_store_id_index ON restaurant_categories (store_id);
CREATE INDEX IF NOT EXISTS restaurant_dishes_store_id_index ON restaurant_dishes (store_id);
CREATE INDEX IF NOT EXISTS restaurant_dishes_category_id_index ON restaurant_dishes (category_id);
CREATE INDEX IF NOT EXISTS restaurant_orders_store_status_index ON restaurant_orders (store_id, status);
CREATE INDEX IF NOT EXISTS restaurant_orders_store_paid_index ON restaurant_orders (store_id, paid_at);
CREATE INDEX IF NOT EXISTS restaurant_orders_store_type_status_index ON restaurant_orders (store_id, type, status);
CREATE INDEX IF NOT EXISTS restaurant_kitchen_tickets_order_id_index ON restaurant_kitchen_tickets (order_id);
CREATE INDEX IF NOT EXISTS restaurant_order_items_store_status_index ON restaurant_order_items (store_id, status);
CREATE INDEX IF NOT EXISTS restaurant_order_items_order_id_index ON restaurant_order_items (order_id);
CREATE INDEX IF NOT EXISTS restaurant_print_jobs_store_status_index ON restaurant_print_jobs (store_id, status);
CREATE INDEX IF NOT EXISTS restaurant_terminal_payments_order_index ON restaurant_terminal_payments (store_id, order_id, status);
CREATE INDEX IF NOT EXISTS restaurant_sync_logs_store_id_index ON restaurant_sync_logs (store_id);
