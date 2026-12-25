<?php

namespace Tests\Feature\Api;

use App\Models\PaymentSetting;
use App\Models\Transaction;
use App\Models\TransactionTender;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Log;
use Illuminate\Testing\TestResponse;
use RuntimeException;
use Tests\TestCase;

class PaymentWebhookTest extends TestCase
{
    use RefreshDatabase;

    public function test_midtrans_webhook_updates_transaction_status_when_signature_is_valid(): void
    {
        PaymentSetting::create([
            'default_gateway' => 'midtrans',
            'midtrans_enabled' => true,
            'midtrans_server_key' => 'server-key',
            'midtrans_client_key' => 'client-key',
        ]);

        $transaction = $this->createPendingTransaction('midtrans');

        $payload = [
            'order_id' => $transaction->invoice,
            'status_code' => '200',
            'gross_amount' => (string) (int) $transaction->grand_total,
            'transaction_status' => 'settlement',
            'transaction_id' => 'midtrans-tx-001',
        ];
        $payload['signature_key'] = hash(
            'sha512',
            $payload['order_id'].$payload['status_code'].$payload['gross_amount'].'server-key'
        );

        $response = $this->postJson(route('webhooks.midtrans'), $payload);

        $response->assertOk()->assertJson(['status' => 'success']);
        $transaction->refresh();

        $this->assertSame('paid', $transaction->payment_status);
        $this->assertSame('midtrans-tx-001', $transaction->payment_reference);
    }

    public function test_midtrans_webhook_rejects_invalid_signature(): void
    {
        Log::spy();

        PaymentSetting::create([
            'default_gateway' => 'midtrans',
            'midtrans_enabled' => true,
            'midtrans_server_key' => 'server-key',
            'midtrans_client_key' => 'client-key',
        ]);

        $transaction = $this->createPendingTransaction('midtrans');

        $response = $this->postJson(route('webhooks.midtrans'), [
            'order_id' => $transaction->invoice,
            'status_code' => '200',
            'gross_amount' => (string) (int) $transaction->grand_total,
            'transaction_status' => 'settlement',
            'transaction_id' => 'midtrans-tx-001',
            'signature_key' => 'invalid-signature',
        ]);

        $response->assertForbidden();
        $this->assertSame('pending', $transaction->fresh()->payment_status);
        Log::shouldNotHaveReceived('info', function ($message) {
            return $message === 'Midtrans Webhook Received';
        });
        Log::shouldHaveReceived('warning', function ($message, $context = []) {
            return $message === 'Midtrans Webhook: Invalid signature'
                && ! array_key_exists('received', $context)
                && ! array_key_exists('expected', $context)
                && ($context['verification_result'] ?? null) === 'invalid';
        });
    }

    public function test_xendit_webhook_updates_transaction_status_when_token_is_valid(): void
    {
        PaymentSetting::create([
            'default_gateway' => 'xendit',
            'xendit_enabled' => true,
            'xendit_secret_key' => 'xendit-secret',
            'xendit_public_key' => 'xendit-public',
            'xendit_callback_token' => 'callback-token',
        ]);

        $transaction = $this->createPendingTransaction('xendit');

        $response = $this->withHeader('X-CALLBACK-TOKEN', 'callback-token')
            ->postJson(route('webhooks.xendit'), [
                'external_id' => $transaction->invoice,
                'status' => 'PAID',
                'id' => 'xendit-invoice-001',
                'amount' => 150000,
                'paid_amount' => 150000,
            ]);

        $response->assertOk()->assertJson(['status' => 'success']);
        $transaction->refresh();

        $this->assertSame('paid', $transaction->payment_status);
        $this->assertSame('xendit-invoice-001', $transaction->payment_reference);
    }

    public function test_xendit_webhook_rejects_invalid_callback_token(): void
    {
        Log::spy();

        PaymentSetting::create([
            'default_gateway' => 'xendit',
            'xendit_enabled' => true,
            'xendit_secret_key' => 'xendit-secret',
            'xendit_public_key' => 'xendit-public',
            'xendit_callback_token' => 'callback-token',
        ]);

        $transaction = $this->createPendingTransaction('xendit');

        $response = $this->withHeader('X-CALLBACK-TOKEN', 'wrong-token')
            ->postJson(route('webhooks.xendit'), [
                'external_id' => $transaction->invoice,
                'status' => 'PAID',
                'id' => 'xendit-invoice-001',
            ]);

        $response->assertForbidden();
        $this->assertSame('pending', $transaction->fresh()->payment_status);
        Log::shouldNotHaveReceived('info', function ($message) {
            return $message === 'Xendit Webhook Received';
        });
        Log::shouldHaveReceived('warning', function ($message, $context = []) {
            return $message === 'Xendit Webhook: Invalid callback token'
                && ! array_key_exists('token', $context)
                && ($context['verification_result'] ?? null) === 'invalid';
        });
    }

    public function test_midtrans_webhook_updates_only_matching_split_tender(): void
    {
        PaymentSetting::create([
            'default_gateway' => 'midtrans',
            'midtrans_enabled' => true,
            'midtrans_server_key' => 'server-key',
            'midtrans_client_key' => 'client-key',
        ]);

        $transaction = $this->createPendingTransaction('split');
        $transaction->tenders()->createMany([
            ['method' => TransactionTender::METHOD_CASH, 'amount' => 50000, 'cash_received' => 50000, 'payment_status' => 'paid'],
            ['method' => TransactionTender::METHOD_QRIS, 'amount' => 50000, 'payment_status' => 'pending'],
        ]);
        $orderId = $transaction->invoice.'-qris';
        $payload = [
            'order_id' => $orderId,
            'status_code' => '200',
            'gross_amount' => '50000',
            'transaction_status' => 'settlement',
            'transaction_id' => 'split-midtrans-001',
        ];
        $payload['signature_key'] = hash('sha512', $orderId.'20050000server-key');

        $this->postJson(route('webhooks.midtrans'), $payload)->assertOk();

        $this->assertSame('paid', $transaction->fresh()->payment_status);
        $this->assertSame('paid', $transaction->tenders()->where('method', 'qris')->value('payment_status'));
        $this->assertSame('split-midtrans-001', $transaction->tenders()->where('method', 'qris')->value('payment_reference'));
    }

    public function test_midtrans_webhook_is_refused_while_the_server_key_is_empty(): void
    {
        PaymentSetting::create(['default_gateway' => 'midtrans', 'midtrans_enabled' => true]);
        $transaction = $this->createPendingTransaction('midtrans');

        // Without a key the signature is made of public values only, so anyone can compute it.
        $this->postJson(route('webhooks.midtrans'), $this->midtransPayload($transaction->invoice, '150000', key: ''))
            ->assertStatus(400);

        $this->assertSame('pending', $transaction->fresh()->payment_status);
    }

    public function test_paid_status_needs_the_full_amount(): void
    {
        $this->enableGateways();
        $midtrans = $this->createPendingTransaction('midtrans');
        $xendit = $this->createPendingTransaction('xendit');

        foreach (['149999.00', '1.00', '0'] as $amount) {
            $this->postJson(route('webhooks.midtrans'), $this->midtransPayload($midtrans->invoice, $amount))->assertStatus(422);
        }
        foreach ([['amount' => 1], ['amount' => 150000, 'paid_amount' => 149999], ['amount' => ['150000']], []] as $amounts) {
            $this->xendit(['external_id' => $xendit->invoice, 'status' => 'PAID', 'id' => 'xnd-1'] + $amounts)->assertStatus(422);
        }
        $this->assertSame(['pending', null], [$midtrans->fresh()->payment_status, $midtrans->fresh()->payment_reference]);
        $this->assertSame(['pending', null], [$xendit->fresh()->payment_status, $xendit->fresh()->payment_reference]);

        // Midtrans sends the amount with two decimals.
        $this->postJson(route('webhooks.midtrans'), $this->midtransPayload($midtrans->invoice, '150000.00'))->assertOk();
        $this->assertSame('paid', $midtrans->fresh()->payment_status);

        // An expired invoice carries no paid amount and needs none.
        $this->xendit(['external_id' => $xendit->invoice, 'status' => 'EXPIRED', 'id' => 'xnd-1'])->assertOk();
        $this->assertSame('failed', $xendit->fresh()->payment_status);
    }

    public function test_split_payment_compares_the_amount_of_its_own_part(): void
    {
        $this->enableGateways();
        $transaction = $this->createPendingTransaction('split');
        $transaction->tenders()->createMany([
            ['method' => TransactionTender::METHOD_CASH, 'amount' => 100000, 'cash_received' => 100000, 'payment_status' => 'paid'],
            ['method' => TransactionTender::METHOD_XENDIT, 'amount' => 50000, 'payment_status' => 'pending'],
        ]);

        $this->xendit(['external_id' => $transaction->invoice.'-xendit', 'status' => 'PAID', 'id' => 'xnd-1', 'paid_amount' => 49999])->assertStatus(422);
        // The order id of the whole invoice does not pay it with the amount of one part.
        $this->xendit(['external_id' => $transaction->invoice, 'status' => 'PAID', 'id' => 'xnd-1', 'paid_amount' => 50000])->assertStatus(422);
        $this->assertSame('pending', $transaction->fresh()->payment_status);

        $this->xendit(['external_id' => $transaction->invoice.'-xendit', 'status' => 'PAID', 'id' => 'xnd-1', 'paid_amount' => 50000])->assertOk();
        $this->assertSame('paid', $transaction->fresh()->payment_status);
    }

    public function test_malformed_webhook_is_a_client_error(): void
    {
        $this->enableGateways();
        $invoice = $this->createPendingTransaction('midtrans')->invoice;

        foreach ([null, '', [$invoice], ['a' => ['b' => 1]], true] as $id) {
            $this->postJson(route('webhooks.midtrans'), ['order_id' => $id])->assertStatus(422);
            $this->xendit(['external_id' => $id, 'status' => 'PAID', 'id' => 'xnd-1'])->assertStatus(422);
        }
        $this->post(route('webhooks.midtrans'))->assertStatus(422);
        $this->post(route('webhooks.xendit'))->assertStatus(422);

        // Broken fields next to a good order id: a wrong signature or payload, never a server error.
        $this->postJson(route('webhooks.midtrans'), ['order_id' => $invoice, 'status_code' => ['200'], 'gross_amount' => [], 'signature_key' => ['x']])->assertForbidden();
        $this->postJson(route('webhooks.midtrans'), ['transaction_status' => ['settlement']] + $this->midtransPayload($invoice, '150000'))->assertStatus(422);
        $this->xendit(['external_id' => $invoice, 'status' => ['PAID'], 'id' => 'xnd-1'])->assertStatus(422);
        $this->xendit(['external_id' => $invoice, 'status' => 'PAID', 'id' => ['xnd-1']])->assertStatus(422);
    }

    public function test_internal_error_text_stays_out_of_the_response(): void
    {
        $this->enableGateways();
        $midtrans = $this->createPendingTransaction('midtrans')->invoice;
        $xendit = $this->createPendingTransaction('xendit')->invoice;
        Transaction::updating(fn () => throw new RuntimeException('SQLSTATE[HY000]: /var/www/app secret'));

        foreach ([
            $this->postJson(route('webhooks.midtrans'), $this->midtransPayload($midtrans, '150000')),
            $this->xendit(['external_id' => $xendit, 'status' => 'PAID', 'id' => 'xnd-1', 'amount' => 150000]),
        ] as $response) {
            $response->assertStatus(500)->assertExactJson(['status' => 'error', 'message' => 'Webhook processing failed']);
        }
    }

    private function enableGateways(): void
    {
        PaymentSetting::create([
            'default_gateway' => 'midtrans',
            'midtrans_enabled' => true,
            'midtrans_server_key' => 'server-key',
            'midtrans_client_key' => 'client-key',
            'xendit_enabled' => true,
            'xendit_secret_key' => 'xendit-secret',
            'xendit_public_key' => 'xendit-public',
            'xendit_callback_token' => 'callback-token',
        ]);
    }

    private function midtransPayload(string $orderId, string $amount, string $key = 'server-key'): array
    {
        return [
            'order_id' => $orderId,
            'status_code' => '200',
            'gross_amount' => $amount,
            'transaction_status' => 'settlement',
            'transaction_id' => 'midtrans-tx-001',
            'signature_key' => hash('sha512', $orderId.'200'.$amount.$key),
        ];
    }

    private function xendit(array $payload): TestResponse
    {
        return $this->withHeader('X-CALLBACK-TOKEN', 'callback-token')->postJson(route('webhooks.xendit'), $payload);
    }

    private function createPendingTransaction(string $paymentMethod): Transaction
    {
        return Transaction::create([
            'cashier_id' => User::factory()->create()->id,
            'invoice' => 'TRX-WEBHOOK-'.strtoupper($paymentMethod),
            'cash' => 0,
            'change' => 0,
            'discount' => 0,
            'shipping_cost' => 0,
            'grand_total' => 150000,
            'payment_method' => $paymentMethod,
            'payment_status' => 'pending',
        ]);
    }
}
