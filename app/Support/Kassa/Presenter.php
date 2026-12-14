<?php

namespace App\Support\Kassa;

use App\Models\Kassa\Employee;
use App\Models\Kassa\Store;

/**
 * Магазин и сотрудник в JSON — в том же виде, что у «Кассы и склада» (её API — в worker/src/presenter.js).
 */
class Presenter
{
    public static function store(Store $s): array
    {
        return ['id' => $s->id, 'name' => $s->name, 'address' => $s->address, 'is_demo' => $s->is_demo];
    }

    public static function employee(?Employee $e): ?array
    {
        return $e ? ['id' => $e->id, 'name' => $e->name, 'role' => $e->role, 'phone' => $e->phone, 'active' => $e->active] : null;
    }
}
