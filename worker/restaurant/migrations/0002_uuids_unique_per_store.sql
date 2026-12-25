-- uuid и client_uuid уникальны внутри ресторана, а не на всю базу — как в Laravel-миграции
-- 2026_11_06_000001_make_kassa_and_restaurant_uuids_unique_per_store: у ресторанов, развёрнутых из одной копии базы,
-- они совпадают, и запись одного не должна мешать другому.
-- В базе, созданной раньше файлом schema.sql, прежняя уникальность на всю базу остаётся (в SQLite она снимается только
-- пересозданием таблиц): пока ресторан в базе один, разницы нет.

CREATE UNIQUE INDEX IF NOT EXISTS kassa_employees_store_id_uuid_unique ON kassa_employees (store_id, uuid);
CREATE UNIQUE INDEX IF NOT EXISTS kassa_products_store_id_uuid_unique ON kassa_products (store_id, uuid);
CREATE UNIQUE INDEX IF NOT EXISTS kassa_sales_store_id_client_uuid_unique ON kassa_sales (store_id, client_uuid);
CREATE UNIQUE INDEX IF NOT EXISTS kassa_sales_store_id_uuid_unique ON kassa_sales (store_id, uuid);
CREATE UNIQUE INDEX IF NOT EXISTS kassa_sale_items_store_id_uuid_unique ON kassa_sale_items (store_id, uuid);
CREATE UNIQUE INDEX IF NOT EXISTS kassa_returns_store_id_uuid_unique ON kassa_returns (store_id, uuid);
CREATE UNIQUE INDEX IF NOT EXISTS kassa_incomes_store_id_uuid_unique ON kassa_incomes (store_id, uuid);
CREATE UNIQUE INDEX IF NOT EXISTS kassa_audits_store_id_uuid_unique ON kassa_audits (store_id, uuid);
CREATE UNIQUE INDEX IF NOT EXISTS restaurant_tables_store_id_uuid_unique ON restaurant_tables (store_id, uuid);
CREATE UNIQUE INDEX IF NOT EXISTS restaurant_categories_store_id_uuid_unique ON restaurant_categories (store_id, uuid);
CREATE UNIQUE INDEX IF NOT EXISTS restaurant_dishes_store_id_uuid_unique ON restaurant_dishes (store_id, uuid);
CREATE UNIQUE INDEX IF NOT EXISTS restaurant_orders_store_id_uuid_unique ON restaurant_orders (store_id, uuid);
CREATE UNIQUE INDEX IF NOT EXISTS restaurant_kitchen_tickets_store_id_client_uuid_unique ON restaurant_kitchen_tickets (store_id, client_uuid);

-- Счётчики неверных PIN и знакомые устройства (worker/shared/pin.js). Раньше их вела таблица kassa_login_attempts:
-- она считала попытки по сотруднику, и посторонний мог закрыть ему вход. В старых базах она остаётся, но не используется.
CREATE TABLE IF NOT EXISTS "cache" ("key" varchar not null, "value" text not null, "expiration" integer not null, primary key ("key"));
