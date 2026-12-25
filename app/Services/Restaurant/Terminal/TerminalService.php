<?php

namespace App\Services\Restaurant\Terminal;

use App\Models\Kassa\Employee;
use App\Models\Kassa\Store;
use App\Models\Restaurant\Order;
use App\Models\Restaurant\Settings;
use App\Models\Restaurant\TerminalPayment;
use App\Services\Restaurant\OrderService;
use App\Services\Restaurant\RestaurantConflict;
use App\Support\Restaurant\Mode;
use Illuminate\Support\Facades\DB;
use Illuminate\Validation\ValidationException;
use Throwable;

/**
 * Оплата картой через терминал кассы: «Отправить на терминал» → ожидание → оплачено / отклонено / отмена.
 *
 * Сумма уходит на терминал, экран кассира опрашивает результат (refresh). Заказ закрывается (оплачивается картой
 * через OrderService::pay) только когда терминал подтвердил оплату — approved. Отказ, отмена и ошибка оставляют
 * заказ открытым. Пока оплата ждёт терминал, заказ нельзя изменить, отменить или оплатить иначе.
 *
 * Запросы к терминалу идут вне транзакций базы: официанты и кухня не ждут, пока гость вводит PIN. Поэтому ответы на
 * параллельные запросы (опрос, отмена, второй экран) приходят в любом порядке: результат записывается под блокировкой
 * и только пока оплата ждёт (whilePending) — «оплачено» нельзя затереть отменой или ошибкой. Наоборот можно: если
 * терминал подтвердил оплату после «отменено» или «ошибка», деньги гостя списаны, и заказ закрывается (confirm).
 * Тестовый режим — EmulatorTerminal, иначе драйвер из config/restaurant.php (terminal.driver).
 */
class TerminalService
{
    public function __construct(private readonly OrderService $orders) {}

    /** Драйвер по настройкам: тестовый режим — эмулятор, иначе настроенный драйвер терминала. */
    public function driver(Settings $settings): PaymentTerminal
    {
        if ($settings->terminal_test) {
            return app(EmulatorTerminal::class);
        }

        return $this->byName((string) config('restaurant.terminal.driver', JsonTcpTerminal::NAME));
    }

    /** Проверка связи с терминалом (админка). */
    public function check(Settings $settings): string
    {
        return $this->driver($settings)->check($settings);
    }

    /**
     * Отправить сумму заказа на терминал. Если по заказу уже ждёт оплата — возвращается она (двойное нажатие).
     */
    public function start(Employee $by, Order $order): TerminalPayment
    {
        $this->ensureLocal();
        $settings = Settings::current();
        if (! $settings->terminalOn()) {
            throw ValidationException::withMessages(['terminal' => 'Терминал выключен — включите его в админке: Настройки → Платёжный терминал']);
        }
        $driver = $this->driver($settings);

        [$payment, $fresh] = DB::transaction(function () use ($by, $order, $driver) {
            Store::locked();
            $order = Order::whereKey($order->id)->lockForUpdate()->firstOrFail();
            $pending = TerminalPayment::where('order_id', $order->id)->where('status', 'pending')->first();
            if ($pending) {
                return [$pending, false];
            }
            $amount = $this->orders->payableTotal($order);

            return [TerminalPayment::create([
                'order_id' => $order->id,
                'employee_id' => $by->id,
                'amount' => $amount,
                'driver' => $driver->name(),
            ]), true];
        });

        if ($fresh) {
            $this->call($payment, fn () => $driver->purchase($payment, $settings), first: true);
        }

        return $payment->fresh();
    }

    /** Спросить терминал, чем закончилась оплата. После срока ожидания оплата отменяется. */
    public function refresh(TerminalPayment $payment): TerminalPayment
    {
        if (! $payment->isPending()) {
            return $payment;
        }
        $settings = Settings::current();
        $driver = $this->byName($payment->driver);
        $this->call($payment, fn () => $driver->status($payment, $settings));
        $payment->refresh();

        $wait = max(30, (int) config('restaurant.terminal.wait_seconds', 180));
        if ($payment->isPending() && $payment->created_at->lt(now()->subSeconds($wait))) {
            $this->call($payment, fn () => $driver->cancel($payment, $settings));
            $this->finishPending($payment, 'error', 'Терминал не ответил за '.intdiv($wait, 60).' мин. Проверьте экран и чек терминала: если оплата прошла, обратитесь к администратору');
        }

        return $payment->fresh();
    }

    /** Кассир отменяет оплату, пока гость не оплатил. Если гость успел оплатить — заказ закрывается. */
    public function cancel(TerminalPayment $payment): TerminalPayment
    {
        if (! $payment->isPending()) {
            return $payment;
        }
        $settings = Settings::current();
        $driver = $this->byName($payment->driver);
        try {
            $this->apply($payment, $driver->cancel($payment, $settings));
        } catch (TerminalException $e) {
            $this->finishPending($payment, 'error', 'Отмена не подтверждена: '.$e->getMessage().'. Проверьте экран терминала');
        }

        return $payment->fresh();
    }

    /** Тестовый режим: кассир имитирует исход на эмуляторе — «гость оплатил» (approved) или «банк отказал» (declined). */
    public function emulate(TerminalPayment $payment, string $outcome): TerminalPayment
    {
        if ($payment->driver !== EmulatorTerminal::NAME) {
            throw ValidationException::withMessages(['terminal' => 'Имитация доступна только в тестовом режиме терминала']);
        }
        if (! in_array($outcome, EmulatorTerminal::OUTCOMES, true)) {
            throw ValidationException::withMessages(['result' => 'Исход: approved или declined']);
        }
        $this->whilePending($payment, fn (TerminalPayment $p) => $p->update(['meta' => ['outcome' => $outcome] + ($p->meta ?? [])]));

        return $this->refresh($payment->fresh());
    }

    /**
     * Вызов драйвера: ответ терминала применяется к оплате. Если сумма не дошла до терминала ($first),
     * гость оплатить не мог — оплата сразу заканчивается ошибкой. Если связь пропала во время ожидания,
     * оплата ждёт дальше (срок ожидания ограничен, см. refresh).
     */
    private function call(TerminalPayment $payment, callable $request, bool $first = false): void
    {
        try {
            $this->apply($payment, $request());
        } catch (TerminalException $e) {
            if ($first) {
                $this->finishPending($payment, 'error', $e->getMessage());

                return;
            }
            $this->whilePending($payment, fn (TerminalPayment $p) => $p->forceFill([
                'errors' => $p->errors + 1, 'message' => mb_substr($e->getMessage(), 0, 200),
            ])->save());
        }
    }

    private function apply(TerminalPayment $payment, TerminalResult $result): void
    {
        if ($result->status === 'approved') {
            $this->confirm($payment, $result);
        } elseif ($result->status !== 'pending') {
            $this->finishPending($payment, $result->status, $result->message ?? TerminalPayment::STATUS_NAMES[$result->status], $result);
        } else {
            // meta меняем, только если её изменил драйвер: пока терминал отвечал, её мог обновить другой запрос
            $meta = $result->meta && $result->meta !== $payment->meta ? ['meta' => $result->meta] : [];
            $this->whilePending($payment, fn (TerminalPayment $p) => $p->forceFill($meta + ['message' => $result->message, 'errors' => 0])->save());
        }
    }

    /**
     * Терминал подтвердил оплату: заказ оплачивается картой этой операцией. Повторное подтверждение ничего не меняет.
     *
     * Деньги гостя уже списаны, поэтому подтверждение не теряется, даже если параллельный запрос успел записать
     * «отменено» или «ошибка»: заказ закрывается. Если закрыть его нельзя (уже оплачен иначе, отменён, изменилась
     * сумма), в оплате остаются номер операции и сообщение для администратора — по ним гостю возвращают деньги.
     */
    private function confirm(TerminalPayment $payment, TerminalResult $result): void
    {
        try {
            $this->locked($payment, function (TerminalPayment $p) use ($result) {
                if ($p->status === 'approved') {
                    return;
                }
                // сотрудника могли удалить, пока шла оплата, — заказ всё равно закрывается
                [$order, $already] = $this->orders->pay($p->employee ?? $p->order->waiter, $p->order, 'card', null, $p);
                if ($already) {
                    throw new RestaurantConflict('заказ №'.$order->number.' уже оплачен', $order->id);
                }
                $this->finish($p, 'approved', $result->message ?? 'Оплачено', $result);
            });
        } catch (Throwable $e) {
            report($e);
            $reason = match (true) {
                $e instanceof ValidationException => collect($e->errors())->flatten()->first(),
                $e instanceof RestaurantConflict => $e->getMessage(),
                default => 'ошибка сервера', // подробности — в журнале, а не на экране кассира
            };
            $this->locked($payment, function (TerminalPayment $p) use ($reason, $result) {
                if ($p->status !== 'approved') {
                    $this->finish($p, 'error', 'Терминал подтвердил оплату, но заказ не закрыт: '.$reason.'. Обратитесь к администратору', $result);
                }
            });
        }
    }

    /** Изменить оплату под блокировкой: параллельные ответы терминала записываются строго по очереди. */
    private function locked(TerminalPayment $payment, callable $change): void
    {
        DB::transaction(function () use ($payment, $change) {
            Store::locked();
            $change(TerminalPayment::whereKey($payment->id)->lockForUpdate()->firstOrFail());
        });
    }

    /** То же, но только пока оплата ждёт терминал: законченную не трогаем. */
    private function whilePending(TerminalPayment $payment, callable $change): void
    {
        $this->locked($payment, fn (TerminalPayment $p) => $p->isPending() ? $change($p) : null);
    }

    private function finishPending(TerminalPayment $payment, string $status, ?string $message, ?TerminalResult $result = null): void
    {
        $this->whilePending($payment, fn (TerminalPayment $p) => $this->finish($p, $status, $message, $result));
    }

    /** Записать исход. Вызывается под блокировкой (whilePending, confirm). */
    private function finish(TerminalPayment $payment, string $status, ?string $message, ?TerminalResult $result = null): void
    {
        $payment->forceFill([
            'status' => $status,
            'message' => $message !== null ? mb_substr($message, 0, 200) : null,
            'reference' => $result?->reference ?? $payment->reference,
            'auth_code' => $result?->authCode ?? $payment->auth_code,
            'card' => $result?->card ?? $payment->card,
            'meta' => $result && $result->meta ? $result->meta : $payment->meta,
            'finished_at' => now(),
        ])->save();
    }

    private function byName(string $name): PaymentTerminal
    {
        if ($name === EmulatorTerminal::NAME) {
            return app(EmulatorTerminal::class);
        }
        $class = config('restaurant.terminal.drivers.'.$name);
        if (! is_string($class) || ! class_exists($class)) {
            throw new RestaurantConflict('Драйвер терминала «'.$name.'» не найден — проверьте RESTAURANT_TERMINAL_DRIVER в .env');
        }

        return app($class);
    }

    private function ensureLocal(): void
    {
        if (Mode::online()) {
            throw new RestaurantConflict('Это онлайн-сервер: оплату принимает локальный сервер ресторана');
        }
    }
}
