-- Схема «Кассы и склада» в Cloudflare D1 — та же, что у Laravel-миграций в SQLite
-- (2026_11_02_000001_create_kassa_tables, 2026_11_03_000001_add_kassa_multi_store_and_offline,
-- 2026_11_04_000002_add_restaurant_sync_fields_to_kassa_tables, 2026_11_05_000001_…: next_order_no).
-- DDL снят с базы после `php artisan migrate`: те же таблицы, колонки, типы, ключи и индексы.
-- Таблица cache — стандартная таблица кэша Laravel: в ней воркер держит счётчики неверных PIN.

CREATE TABLE "kassa_stores" ("id" integer primary key autoincrement not null, "name" varchar not null, "address" varchar, "is_demo" tinyint(1) not null default '0', "next_sale_no" integer not null default '1001', "next_return_no" integer not null default '1', "next_income_no" integer not null default '1', "next_audit_no" integer not null default '1', "created_at" datetime, "updated_at" datetime, "next_order_no" integer not null default '1');
CREATE TABLE "kassa_employees" ("id" integer primary key autoincrement not null, "name" varchar not null, "role" varchar not null, "phone" varchar, "pin" varchar not null, "active" tinyint(1) not null default '1', "created_at" datetime, "updated_at" datetime, "store_id" integer, "uuid" varchar, "version" integer not null default '1', "synced_at" datetime);
CREATE TABLE "kassa_tokens" ("id" integer primary key autoincrement not null, "employee_id" integer not null, "token_hash" varchar not null, "last_used_at" datetime, "expires_at" datetime not null, "created_at" datetime, "updated_at" datetime, "store_id" integer, foreign key("employee_id") references "kassa_employees"("id") on delete cascade);
CREATE TABLE "kassa_products" ("id" integer primary key autoincrement not null, "name" varchar not null, "category" varchar not null, "barcode" varchar not null, "buy_price" integer not null default '0', "sell_price" integer not null, "stock" integer not null default '0', "min_stock" integer not null default '0', "created_at" datetime, "updated_at" datetime, "store_id" integer, "uuid" varchar);
CREATE TABLE "kassa_sales" ("id" integer primary key autoincrement not null, "number" integer not null, "employee_id" integer, "customer" varchar, "payment" varchar not null, "total" integer not null, "cost_total" integer not null, "received" integer, "change_amount" integer not null default '0', "client_uuid" varchar, "created_at" datetime, "updated_at" datetime, "store_id" integer, "synced_at" datetime, "client_total" integer, "uuid" varchar, "cloud_synced_at" datetime, foreign key("employee_id") references "kassa_employees"("id") on delete set null);
CREATE TABLE "kassa_sale_items" ("id" integer primary key autoincrement not null, "sale_id" integer not null, "product_id" integer, "name" varchar not null, "qty" integer not null, "price" integer not null, "cost" integer not null, "store_id" integer, "shortage" integer not null default '0', "uuid" varchar, foreign key("sale_id") references "kassa_sales"("id") on delete cascade, foreign key("product_id") references "kassa_products"("id") on delete set null);
CREATE TABLE "kassa_returns" ("id" integer primary key autoincrement not null, "number" integer not null, "sale_id" integer not null, "employee_id" integer, "payment" varchar not null, "reason" varchar not null, "total" integer not null, "cost_total" integer not null, "created_at" datetime, "updated_at" datetime, "store_id" integer, "uuid" varchar, "cloud_synced_at" datetime, foreign key("sale_id") references "kassa_sales"("id") on delete cascade, foreign key("employee_id") references "kassa_employees"("id") on delete set null);
CREATE TABLE "kassa_return_items" ("id" integer primary key autoincrement not null, "return_id" integer not null, "sale_item_id" integer not null, "product_id" integer, "name" varchar not null, "qty" integer not null, "price" integer not null, "cost" integer not null, "store_id" integer, foreign key("return_id") references "kassa_returns"("id") on delete cascade, foreign key("sale_item_id") references "kassa_sale_items"("id") on delete cascade, foreign key("product_id") references "kassa_products"("id") on delete set null);
CREATE TABLE "kassa_incomes" ("id" integer primary key autoincrement not null, "number" integer not null, "employee_id" integer, "supplier" varchar, "total" integer not null, "created_at" datetime, "updated_at" datetime, "store_id" integer, "uuid" varchar, "cloud_synced_at" datetime, foreign key("employee_id") references "kassa_employees"("id") on delete set null);
CREATE TABLE "kassa_income_items" ("id" integer primary key autoincrement not null, "income_id" integer not null, "product_id" integer, "name" varchar not null, "qty" integer not null, "cost" integer not null, "store_id" integer, foreign key("income_id") references "kassa_incomes"("id") on delete cascade, foreign key("product_id") references "kassa_products"("id") on delete set null);
CREATE TABLE "kassa_audits" ("id" integer primary key autoincrement not null, "number" integer not null, "employee_id" integer, "created_at" datetime, "updated_at" datetime, "store_id" integer, "uuid" varchar, "cloud_synced_at" datetime, foreign key("employee_id") references "kassa_employees"("id") on delete set null);
CREATE TABLE "kassa_audit_items" ("id" integer primary key autoincrement not null, "audit_id" integer not null, "product_id" integer, "name" varchar not null, "expected" integer not null, "actual" integer not null, "cost" integer not null, "store_id" integer, foreign key("audit_id") references "kassa_audits"("id") on delete cascade, foreign key("product_id") references "kassa_products"("id") on delete set null);

CREATE UNIQUE INDEX "kassa_tokens_token_hash_unique" on "kassa_tokens" ("token_hash");
CREATE INDEX "kassa_products_category_index" on "kassa_products" ("category");
CREATE INDEX "kassa_sales_created_at_index" on "kassa_sales" ("created_at");
CREATE UNIQUE INDEX "kassa_sales_client_uuid_unique" on "kassa_sales" ("client_uuid");
CREATE INDEX "kassa_returns_created_at_index" on "kassa_returns" ("created_at");
CREATE INDEX "kassa_incomes_created_at_index" on "kassa_incomes" ("created_at");
CREATE INDEX "kassa_audits_created_at_index" on "kassa_audits" ("created_at");
CREATE INDEX "kassa_products_store_id_index" on "kassa_products" ("store_id");
CREATE INDEX "kassa_sales_store_id_index" on "kassa_sales" ("store_id");
CREATE INDEX "kassa_sale_items_store_id_index" on "kassa_sale_items" ("store_id");
CREATE INDEX "kassa_returns_store_id_index" on "kassa_returns" ("store_id");
CREATE INDEX "kassa_return_items_store_id_index" on "kassa_return_items" ("store_id");
CREATE INDEX "kassa_incomes_store_id_index" on "kassa_incomes" ("store_id");
CREATE INDEX "kassa_income_items_store_id_index" on "kassa_income_items" ("store_id");
CREATE INDEX "kassa_audits_store_id_index" on "kassa_audits" ("store_id");
CREATE INDEX "kassa_audit_items_store_id_index" on "kassa_audit_items" ("store_id");
CREATE INDEX "kassa_employees_store_id_index" on "kassa_employees" ("store_id");
CREATE INDEX "kassa_tokens_store_id_index" on "kassa_tokens" ("store_id");
CREATE UNIQUE INDEX "kassa_products_store_id_barcode_unique" on "kassa_products" ("store_id", "barcode");
CREATE UNIQUE INDEX "kassa_sales_store_id_number_unique" on "kassa_sales" ("store_id", "number");
CREATE UNIQUE INDEX "kassa_returns_store_id_number_unique" on "kassa_returns" ("store_id", "number");
CREATE UNIQUE INDEX "kassa_incomes_store_id_number_unique" on "kassa_incomes" ("store_id", "number");
CREATE UNIQUE INDEX "kassa_audits_store_id_number_unique" on "kassa_audits" ("store_id", "number");
CREATE INDEX "kassa_sales_store_id_created_at_index" on "kassa_sales" ("store_id", "created_at");
CREATE UNIQUE INDEX "kassa_employees_uuid_unique" on "kassa_employees" ("uuid");
CREATE UNIQUE INDEX "kassa_products_uuid_unique" on "kassa_products" ("uuid");
CREATE UNIQUE INDEX "kassa_sales_uuid_unique" on "kassa_sales" ("uuid");
CREATE UNIQUE INDEX "kassa_sale_items_uuid_unique" on "kassa_sale_items" ("uuid");
CREATE UNIQUE INDEX "kassa_returns_uuid_unique" on "kassa_returns" ("uuid");
CREATE UNIQUE INDEX "kassa_incomes_uuid_unique" on "kassa_incomes" ("uuid");
CREATE UNIQUE INDEX "kassa_audits_uuid_unique" on "kassa_audits" ("uuid");

CREATE TABLE "cache" ("key" varchar not null, "value" text not null, "expiration" integer not null, primary key ("key"));
