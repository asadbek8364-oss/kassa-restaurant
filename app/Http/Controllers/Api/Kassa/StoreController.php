<?php

namespace App\Http\Controllers\Api\Kassa;

use App\Models\Kassa\Store;
use App\Support\Kassa\Presenter;
use App\Support\Kassa\StoreContext;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Validation\ValidationException;

/** Магазины (рестораны) владельца: новый и переключение на него. Ими пользуется админка ресторана. */
class StoreController extends KassaController
{
    /** Новый магазин: пустой каталог, своя нумерация документов; сотрудников владелец добавит в нём. */
    public function create(Request $request): JsonResponse
    {
        $data = $this->check($request, [
            'name' => 'required|string|max:60',
            'address' => 'nullable|string|max:120',
        ]);
        if (Store::count() >= Store::MAX_STORES) {
            throw ValidationException::withMessages(['name' => 'Можно создать не больше '.Store::MAX_STORES.' магазинов']);
        }
        $name = trim($data['name']);
        // сравнение в PHP: LOWER() в SQLite не переводит кириллицу в нижний регистр
        if (Store::pluck('name')->contains(fn ($n) => mb_strtolower($n) === mb_strtolower($name))) {
            throw ValidationException::withMessages(['name' => "Магазин «{$name}» уже есть"]);
        }

        $store = Store::create(['name' => $name, 'address' => trim((string) ($data['address'] ?? '')) ?: null]);

        return response()->json(['store' => Presenter::store($store)], 201);
    }

    /** Переключиться на другой магазин: на этом устройстве владелец работает уже в нём. */
    public function switch(Request $request, Store $store, StoreContext $context): JsonResponse
    {
        $request->attributes->get('kassa_token')->forceFill(['store_id' => $store->id])->save();
        $context->set($store);

        return response()->json(['store' => Presenter::store($store)]);
    }
}
