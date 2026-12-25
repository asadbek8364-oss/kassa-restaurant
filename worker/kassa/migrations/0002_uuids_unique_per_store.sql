-- uuid и client_uuid уникальны внутри магазина, а не на всю базу — как в Laravel-миграции
-- 2026_11_06_000001_make_kassa_and_restaurant_uuids_unique_per_store. Раньше чек с client_uuid,
-- который уже есть в другом магазине, терялся или давал ошибку сервера.

DROP INDEX "kassa_sales_client_uuid_unique";
DROP INDEX "kassa_employees_uuid_unique";
DROP INDEX "kassa_products_uuid_unique";
DROP INDEX "kassa_sales_uuid_unique";
DROP INDEX "kassa_sale_items_uuid_unique";
DROP INDEX "kassa_returns_uuid_unique";
DROP INDEX "kassa_incomes_uuid_unique";
DROP INDEX "kassa_audits_uuid_unique";

CREATE UNIQUE INDEX "kassa_sales_store_id_client_uuid_unique" on "kassa_sales" ("store_id", "client_uuid");
CREATE UNIQUE INDEX "kassa_employees_store_id_uuid_unique" on "kassa_employees" ("store_id", "uuid");
CREATE UNIQUE INDEX "kassa_products_store_id_uuid_unique" on "kassa_products" ("store_id", "uuid");
CREATE UNIQUE INDEX "kassa_sales_store_id_uuid_unique" on "kassa_sales" ("store_id", "uuid");
CREATE UNIQUE INDEX "kassa_sale_items_store_id_uuid_unique" on "kassa_sale_items" ("store_id", "uuid");
CREATE UNIQUE INDEX "kassa_returns_store_id_uuid_unique" on "kassa_returns" ("store_id", "uuid");
CREATE UNIQUE INDEX "kassa_incomes_store_id_uuid_unique" on "kassa_incomes" ("store_id", "uuid");
CREATE UNIQUE INDEX "kassa_audits_store_id_uuid_unique" on "kassa_audits" ("store_id", "uuid");
