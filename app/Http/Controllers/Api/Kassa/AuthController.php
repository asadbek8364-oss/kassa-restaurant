<?php

namespace App\Http\Controllers\Api\Kassa;

use App\Models\Kassa\Employee;
use App\Models\Kassa\Store;
use App\Models\Kassa\Token;
use App\Rules\KassaPin;
use App\Support\Kassa\Presenter;
use App\Support\Kassa\StoreContext;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Validation\ValidationException;

/**
 * Мастер первой настройки (POST /api/kassa/setup): первый магазин и его владелец. Им пользуются приложения ресторана.
 * Сама «Касса и склад» работает на Cloudflare Workers + D1 (worker/, wrangler.toml) — её API в Laravel больше нет.
 */
class AuthController extends KassaController
{
    /**
     * Код установки обязателен, если задан KASSA_SETUP_CODE или сервер рабочий (APP_ENV=production).
     * На рабочем сервере без кода мастер закрыт — так магазин не займёт посторонний.
     */
    public static function setupState(): array
    {
        $code = (string) config('kassa.setup_code');
        $production = app()->environment('production');

        return ['code' => $code, 'required' => $code !== '' || $production, 'ready' => $code !== '' || ! $production];
    }

    /** Первая настройка: доступна, пока нет ни одного сотрудника. */
    public function setup(Request $request): JsonResponse
    {
        if (Employee::withoutGlobalScopes()->exists()) {
            return response()->json(['message' => 'Касса уже настроена — войдите по PIN'], 409);
        }

        $setup = self::setupState();
        if (! $setup['ready']) {
            return response()->json(['message' => 'Мастер установки закрыт: задайте KASSA_SETUP_CODE в файле .env на сервере'], 403);
        }
        if ($setup['required'] && ! hash_equals($setup['code'], (string) $request->input('setup_code'))) {
            throw ValidationException::withMessages(['setup_code' => 'Неверный код установки — он задан в KASSA_SETUP_CODE в файле .env на сервере']);
        }

        $data = $this->check($request, [
            'store_name' => 'required|string|max:60',
            'owner_name' => 'required|string|max:60',
            'pin' => ['required', new KassaPin],
        ]);
        $owner = DB::transaction(function () use ($data) {
            Store::current()->update(['name' => trim($data['store_name'])]);

            return Employee::create(['name' => trim($data['owner_name']), 'role' => 'owner', 'pin' => $data['pin']]);
        });
        $store = Store::query()->orderBy('id')->firstOrFail();
        app(StoreContext::class)->set($store);

        return response()->json([
            'token' => Token::issue($owner, $store),
            'employee' => Presenter::employee($owner),
            'store' => Presenter::store($store),
        ], 201);
    }
}
