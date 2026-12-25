<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * uuid и client_uuid уникальны внутри магазина (ресторана), а не на весь сервер.
 *
 * Локальный сервер, развёрнутый из копии базы другого ресторана, присылает на онлайн-сервер записи с теми же uuid.
 * Раньше они считались уже принятыми и терялись, а чек с client_uuid из другого магазина давал ошибку сервера.
 * Настройки ресторана не затронуты: у ресторана одна строка, её uuid задаёт онлайн-сервер.
 */
return new class extends Migration
{
    private const COLUMNS = [
        'kassa_employees' => ['uuid'],
        'kassa_products' => ['uuid'],
        'kassa_sales' => ['uuid', 'client_uuid'],
        'kassa_sale_items' => ['uuid'],
        'kassa_returns' => ['uuid'],
        'kassa_incomes' => ['uuid'],
        'kassa_audits' => ['uuid'],
        'restaurant_categories' => ['uuid'],
        'restaurant_dishes' => ['uuid'],
        'restaurant_tables' => ['uuid'],
        'restaurant_orders' => ['uuid'],
        'restaurant_kitchen_tickets' => ['client_uuid'],
    ];

    public function up(): void
    {
        $this->each(function (Blueprint $t, string $column) {
            $t->dropUnique([$column]);
            $t->unique(['store_id', $column]);
        });
    }

    /** Откат невозможен, если в двух магазинах уже есть записи с одинаковым uuid: индекс не создастся. */
    public function down(): void
    {
        $this->each(function (Blueprint $t, string $column) {
            $t->unique([$column]);
            $t->dropUnique(['store_id', $column]);
        });
    }

    private function each(Closure $change): void
    {
        foreach (self::COLUMNS as $table => $columns) {
            foreach ($columns as $column) {
                Schema::table($table, fn (Blueprint $t) => $change($t, $column));
            }
        }
    }
};
