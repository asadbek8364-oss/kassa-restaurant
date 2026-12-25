<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\PaymentSetting;
use App\Models\Transaction;
use App\Models\TransactionTender;
use App\Services\TransactionTenderService;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Throwable;

class PaymentWebhookController extends Controller
{
    /**
     * Handle Midtrans notification webhook
     * URL: POST /api/webhooks/midtrans
     */
    public function midtrans(Request $request): JsonResponse
    {
        $orderId = $this->text($request, 'order_id');
        if ($orderId === null) {
            return $this->error('Invalid payload', 422);
        }

        try {
            $paymentSetting = $this->paymentSetting($orderId);

            if (! $paymentSetting?->midtrans_enabled) {
                return $this->error('Midtrans not configured', 400);
            }

            // Without a key the signature is a hash of public values: anyone could mark any invoice as paid.
            $serverKey = $paymentSetting->resolvedSecret('midtrans_server_key');

            if (blank($serverKey)) {
                Log::warning('Midtrans Webhook: Server key is not configured.', [
                    'provider' => 'midtrans',
                    'order_id' => $orderId,
                    'verification_result' => 'misconfigured',
                    'error_category' => 'missing_server_key',
                ]);

                return $this->error('Midtrans server key is not configured', 400);
            }

            // Verify signature
            $grossAmount = $this->text($request, 'gross_amount');
            $signatureKey = $request->input('signature_key');
            $expectedSignature = hash('sha512', $orderId.$this->text($request, 'status_code').$grossAmount.$serverKey);

            if (! is_string($signatureKey) || ! hash_equals($expectedSignature, $signatureKey)) {
                Log::warning('Midtrans Webhook: Invalid signature', [
                    'provider' => 'midtrans',
                    'order_id' => $orderId,
                    'verification_result' => 'invalid',
                    'error_category' => 'invalid_signature',
                ]);

                return $this->error('Invalid signature', 403);
            }

            $status = $this->text($request, 'transaction_status');
            if ($status === null) {
                return $this->error('Invalid payload', 422);
            }

            return $this->applyStatus(
                ['provider' => 'midtrans', 'order_id' => $orderId],
                [TransactionTender::METHOD_MIDTRANS, TransactionTender::METHOD_QRIS],
                $orderId,
                $this->mapMidtransStatus($status, $this->text($request, 'fraud_status')),
                $grossAmount,
                $this->text($request, 'transaction_id'),
            );
        } catch (Throwable $e) {
            return $this->failed(['provider' => 'midtrans', 'order_id' => $orderId], $e);
        }
    }

    /**
     * Handle Xendit notification webhook
     * URL: POST /api/webhooks/xendit
     */
    public function xendit(Request $request): JsonResponse
    {
        $externalId = $this->text($request, 'external_id');
        if ($externalId === null) {
            return $this->error('Invalid payload', 422);
        }

        try {
            $paymentSetting = $this->paymentSetting($externalId);

            if (! $paymentSetting?->xendit_enabled) {
                return $this->error('Xendit not configured', 400);
            }

            $callbackToken = $request->header('X-CALLBACK-TOKEN');
            $expectedToken = $paymentSetting->resolvedSecret('xendit_callback_token');

            if (blank($expectedToken)) {
                Log::warning('Xendit Webhook: Callback token is not configured.', [
                    'provider' => 'xendit',
                    'external_id' => $externalId,
                    'verification_result' => 'misconfigured',
                    'error_category' => 'missing_callback_token',
                ]);

                return $this->error('Xendit callback token is not configured', 400);
            }

            if (! is_string($callbackToken) || ! hash_equals($expectedToken, $callbackToken)) {
                Log::warning('Xendit Webhook: Invalid callback token', [
                    'provider' => 'xendit',
                    'external_id' => $externalId,
                    'verification_result' => 'invalid',
                    'error_category' => 'invalid_callback_token',
                ]);

                return $this->error('Invalid callback token', 403);
            }

            $status = $this->text($request, 'status');
            $paymentId = $this->text($request, 'id');

            if ($status === null || $paymentId === null) {
                return $this->error('Invalid payload', 422);
            }

            return $this->applyStatus(
                ['provider' => 'xendit', 'external_id' => $externalId],
                [TransactionTender::METHOD_XENDIT, TransactionTender::METHOD_QRIS],
                $externalId,
                $this->mapXenditStatus($status),
                $this->text($request, 'paid_amount') ?? $this->text($request, 'amount'),
                $paymentId,
            );
        } catch (Throwable $e) {
            return $this->failed(['provider' => 'xendit', 'external_id' => $externalId], $e);
        }
    }

    /**
     * Apply a verified notification. The transaction row is locked and re-read, so a webhook cannot overwrite
     * the result of a parallel one or of transactions:expire.
     *
     * @param  array<string, string>  $context  log context, starts with the provider name
     * @param  list<string>  $methods  tender methods this provider can pay
     */
    private function applyStatus(array $context, array $methods, string $orderId, string $newStatus, ?string $amount, ?string $reference): JsonResponse
    {
        return DB::transaction(function () use ($context, $methods, $orderId, $newStatus, $amount, $reference) {
            // Split gateway tenders use invoice-method as the provider order id.
            $transaction = Transaction::where('invoice', $this->baseInvoice($orderId))->lockForUpdate()->first();

            if (! $transaction) {
                Log::warning(ucfirst($context['provider']).' Webhook: Transaction not found', $context + [
                    'verification_result' => 'valid',
                    'error_category' => 'transaction_not_found',
                ]);

                return $this->error('Transaction not found', 404);
            }

            // Idempotency guard: ignore late/duplicate webhooks for terminal transactions
            if (in_array($transaction->payment_status, ['paid', 'failed'], true)) {
                Log::info(ucfirst($context['provider']).' Webhook: Transaction already terminal, ignoring', $context + [
                    'payment_status' => $transaction->payment_status,
                ]);

                return response()->json(['status' => 'success']);
            }

            // Split payments: tender-level update when the order id targets one (invoice-{method})
            $tender = TransactionTender::where('transaction_id', $transaction->id)
                ->whereIn('method', $methods)
                ->get()
                ->first(fn (TransactionTender $t) => $orderId === $t->order_reference);

            // "Paid" counts only when the money covers what this order id was issued for.
            $expected = $tender ? $tender->amount : $transaction->grand_total;
            if ($newStatus === 'paid' && (! is_numeric($amount) || (float) $amount < $expected)) {
                Log::warning(ucfirst($context['provider']).' Webhook: Amount does not cover the bill', $context + [
                    'payment_reference' => $reference,
                    'amount' => $amount,
                    'expected_amount' => $expected,
                    'verification_result' => 'valid',
                    'error_category' => 'amount_mismatch',
                ]);

                return $this->error('Amount mismatch', 422);
            }

            if ($tender) {
                $tender->update([
                    'payment_status' => $newStatus,
                    'payment_reference' => $reference ?: $tender->payment_reference,
                    'paid_at' => $newStatus === 'paid' ? now() : $tender->paid_at,
                ]);
                $transaction->update(['payment_status' => app(TransactionTenderService::class)->aggregateStatus(
                    $transaction->tenders()->get()->map(fn (TransactionTender $t) => ['method' => $t->method, 'payment_status' => $t->payment_status])->all()
                )]);
            } else {
                $transaction->update([
                    'payment_status' => $newStatus,
                    'payment_reference' => $reference ?: $transaction->payment_reference,
                ]);
            }

            Log::info(ucfirst($context['provider']).' Webhook: Transaction updated', $context + [
                'payment_reference' => $reference,
                'normalized_status' => $newStatus,
                'verification_result' => 'valid',
            ]);

            return response()->json(['status' => 'success']);
        });
    }

    /** Payment settings of the outlet that issued the invoice. */
    private function paymentSetting(string $orderId): ?PaymentSetting
    {
        $transaction = Transaction::where('invoice', $this->baseInvoice($orderId))->with('warehouse.outlet')->first();

        return PaymentSetting::forOutlet($transaction?->warehouse?->outlet);
    }

    /** Payload value as text; null when it is missing, empty or not text at all: anyone can post anything here. */
    private function text(Request $request, string $key): ?string
    {
        $value = $request->input($key);

        return (is_string($value) || is_numeric($value)) && trim($value) !== '' ? (string) $value : null;
    }

    private function error(string $message, int $status): JsonResponse
    {
        return response()->json(['status' => 'error', 'message' => $message], $status);
    }

    /** The details go to the log only: the response is visible to whoever sent the request. */
    private function failed(array $context, Throwable $e): JsonResponse
    {
        Log::error(ucfirst($context['provider']).' Webhook Error', $context + [
            'verification_result' => 'unknown',
            'error_category' => 'exception',
            'exception' => $e,
        ]);

        return $this->error('Webhook processing failed', 500);
    }

    /**
     * Map Midtrans transaction status to our payment status
     */
    private function mapMidtransStatus(string $transactionStatus, ?string $fraudStatus = null): string
    {
        // Handle fraud status first
        if ($fraudStatus === 'challenge' || $fraudStatus === 'deny') {
            return 'failed';
        }

        return match ($transactionStatus) {
            'capture', 'settlement' => 'paid',
            'pending' => 'pending',
            'deny', 'cancel', 'expire' => 'failed',
            default => 'pending',
        };
    }

    /**
     * Map Xendit invoice status to our payment status
     */
    private function mapXenditStatus(string $status): string
    {
        return match (strtoupper($status)) {
            'PAID', 'SETTLED' => 'paid',
            'PENDING' => 'pending',
            'EXPIRED', 'FAILED' => 'failed',
            default => 'pending',
        };
    }

    private function baseInvoice(string $providerId): string
    {
        foreach (TransactionTenderService::GATEWAY_METHODS as $method) {
            $suffix = '-'.$method;
            if (str_ends_with($providerId, $suffix)) {
                return substr($providerId, 0, -strlen($suffix));
            }
        }

        return $providerId;
    }
}
