<?php

namespace App\Support\Kassa;

use App\Models\Kassa\Employee;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\RateLimiter;
use Illuminate\Support\Str;
use Illuminate\Validation\ValidationException;

/**
 * Вход по PIN в кассу и приложения ресторана: защита от перебора, которой посторонний не закроет вход сотруднику.
 *
 * Неверные PIN считаются по каждому адресу отдельно, а на устройстве, где сотрудник уже входил, — по устройству.
 * Гость в Wi-Fi ресторана блокирует только себя, даже если сервер видит всех под одним адресом.
 * Перебор с многих адресов останавливает общий предел на сотрудника; знакомых устройств он не касается.
 */
class PinGuard
{
    /** Неверных PIN одного сотрудника с одного адреса или устройства, после которых вход закрыт на LOCK_SECONDS. */
    public const ATTEMPTS = 5;

    public const LOCK_SECONDS = 900;

    /** Неверных PIN одного сотрудника со всех незнакомых адресов вместе за час. */
    public const COMMON_ATTEMPTS = 30;

    public const COMMON_SECONDS = 3600;

    /** Случайный номер устройства; сам по себе ничего не открывает, только отделяет его попытки от чужих. */
    public const COOKIE = 'kassa_device';

    private const DEVICE_DAYS = 180;

    /** Сотрудник, если PIN верный; иначе 422, а когда попытки кончились — 429. */
    public function verify(Request $request, int $employeeId, string $pin): Employee
    {
        $common = 'kassa-pin|'.$employeeId;
        $own = $common.'|'.self::caller($request);
        $known = self::knownDevice($request) !== null;

        // попытка засчитывается до проверки PIN — иначе пачка одновременных запросов обошла бы предел
        if (RateLimiter::tooManyAttempts($own, self::ATTEMPTS) || RateLimiter::hit($own, self::LOCK_SECONDS) > self::ATTEMPTS) {
            $this->locked($own);
        }
        if (! $known && RateLimiter::tooManyAttempts($common, self::COMMON_ATTEMPTS)) {
            $this->locked($common);
        }

        $employee = Employee::withoutGlobalScopes()->where('active', true)->find($employeeId);
        if (! $employee || ! Hash::check($pin, $employee->pin)) {
            if (! $known) {
                RateLimiter::hit($common, self::COMMON_SECONDS);
            }
            throw ValidationException::withMessages(['pin' => 'Неверный PIN']);
        }
        RateLimiter::clear($own);

        return $employee;
    }

    /** Запоминает устройство за сотрудником, который на нём вошёл. */
    public function remember(Request $request, Employee $employee, JsonResponse $response): JsonResponse
    {
        $device = self::device($request) ?? Str::random(40);
        Cache::put(self::deviceKey($device, $employee->id), true, now()->addDays(self::DEVICE_DAYS));

        return $response->withCookie(cookie(self::COOKIE, $device, self::DEVICE_DAYS * 1440, '/api', null, $request->isSecure(), true, false, 'strict'));
    }

    /** Чьи попытки считаются вместе: устройство, где этот сотрудник уже входил, иначе адрес. */
    public static function caller(Request $request): string
    {
        $device = self::knownDevice($request);

        return $device !== null ? 'device|'.hash('sha256', $device) : 'ip|'.$request->ip();
    }

    private static function knownDevice(Request $request): ?string
    {
        $device = self::device($request);
        $employeeId = $request->input('employee_id');

        return $device !== null && is_numeric($employeeId) && Cache::has(self::deviceKey($device, (int) $employeeId)) ? $device : null;
    }

    private static function device(Request $request): ?string
    {
        $device = $request->cookie(self::COOKIE);

        return is_string($device) && preg_match('/^[A-Za-z0-9]{40}$/', $device) ? $device : null;
    }

    private static function deviceKey(string $device, int $employeeId): string
    {
        return 'kassa-device|'.hash('sha256', $device).'|'.$employeeId;
    }

    private function locked(string $key): never
    {
        abort(429, 'Слишком много попыток. Попробуйте через '.RateLimiter::availableIn($key).' сек.');
    }
}
