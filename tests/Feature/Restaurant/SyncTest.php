<?php

namespace Tests\Feature\Restaurant;

use App\Models\Kassa\Audit;
use App\Models\Kassa\Employee;
use App\Models\Kassa\Income;
use App\Models\Kassa\Product;
use App\Models\Kassa\Refund;
use App\Models\Kassa\Sale;
use App\Models\Kassa\SaleItem;
use App\Models\Kassa\Store;
use App\Models\Kassa\Token;
use App\Models\Restaurant\Category;
use App\Models\Restaurant\Dish;
use App\Models\Restaurant\Order;
use App\Models\Restaurant\Settings;
use App\Models\Restaurant\SyncLog;
use App\Models\Restaurant\Table;
use App\Services\Kassa\KassaService;
use App\Services\Restaurant\Sync\HttpSyncTransport;
use App\Services\Restaurant\Sync\SyncClient;
use App\Services\Restaurant\Sync\SyncException;
use App\Services\Restaurant\Sync\SyncServer;
use App\Services\Restaurant\Sync\SyncTransport;
use App\Services\Restaurant\Sync\SyncTransportFactory;
use App\Support\Kassa\Ean13;
use App\Support\Kassa\StoreContext;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Http\Client\Request as HttpRequest;
use Illuminate\Support\Facades\Artisan;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Http;
use Tests\TestCase;

/**
 * Синхронизация локального сервера ресторана с онлайн-сервером.
 *
 * «Онлайн-сервер» в тесте — то же приложение на второй базе (SQLite в памяти, соединение online) в режиме
 * DEPLOY_MODE=online. Запросы локального сервера идут через настоящие маршруты /api/restaurant/sync/*
 * с sync-токеном (middleware, контроллер, SyncServer) — подменён только сетевой транспорт.
 */
class SyncTest extends TestCase
{
    use RefreshDatabase;
    use RestaurantHelpers;

    private ?StoreContext $onlineContext = null;

    private Store $onlineStore;

    private string $syncToken;

    /** Если задано — «сеть» до онлайн-сервера падает с этой ошибкой. */
    public ?string $networkDown = null;

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpRestaurant();

        config(['database.connections.online' => ['driver' => 'sqlite', 'database' => ':memory:', 'prefix' => '', 'foreign_key_constraints' => true]]);
        Artisan::call('migrate', ['--database' => 'online', '--force' => true]);

        // онлайн-сервер: тот же ресторан создан в облачной админке, выпущен sync-токен
        $this->online(function () {
            $this->onlineStore = Store::create(['name' => 'Ресторан (онлайн)']);
            app(StoreContext::class)->set($this->onlineStore);
            $owner = Employee::create(['name' => 'Владелец', 'role' => 'owner', 'pin' => '5728']);
            $this->withToken(Token::issue($owner, $this->onlineStore));
            $this->syncToken = $this->postJson('/api/restaurant/admin/sync/token')->assertCreated()->json('token');
        });

        // локальный сервер: адрес онлайн-сервера и токен
        $this->actAs($this->admin);
        $this->putJson('/api/restaurant/admin/sync', ['url' => 'https://online.test', 'token' => $this->syncToken])->assertOk();

        $test = $this;
        $this->app->instance(SyncTransportFactory::class, new class($test) extends SyncTransportFactory
        {
            public function __construct(private SyncTest $test) {}

            public function make(Settings $settings): SyncTransport
            {
                return new class($this->test, (string) $settings->sync_token) implements SyncTransport
                {
                    public function __construct(private SyncTest $test, private string $token) {}

                    public function ping(): array
                    {
                        return $this->test->callOnline('GET', 'ping', [], $this->token);
                    }

                    public function push(array $payload): array
                    {
                        return $this->test->callOnline('POST', 'push', $payload, $this->token);
                    }

                    public function pull(): array
                    {
                        return $this->test->callOnline('GET', 'pull', [], $this->token);
                    }
                };
            }
        });
    }

    /** Выполнить код «на онлайн-сервере»: другая база, режим online, свой контекст ресторана. */
    public function online(callable $fn): mixed
    {
        $default = DB::getDefaultConnection();
        $mode = config('restaurant.deploy_mode');
        $local = app(StoreContext::class);
        DB::setDefaultConnection('online');
        config(['restaurant.deploy_mode' => 'online']);
        $this->onlineContext ??= new StoreContext;
        if (isset($this->onlineStore)) {
            $this->onlineContext->set($this->onlineStore);
        }
        $this->app->instance(StoreContext::class, $this->onlineContext);
        try {
            return $fn();
        } finally {
            DB::setDefaultConnection($default);
            config(['restaurant.deploy_mode' => $mode]);
            $this->app->instance(StoreContext::class, $local);
        }
    }

    /** Запрос локального сервера к онлайн-серверу через настоящие маршруты (JSON туда и обратно). */
    public function callOnline(string $method, string $path, array $body, string $token): array
    {
        if ($this->networkDown !== null) {
            throw new SyncException($this->networkDown);
        }
        $payload = json_decode(json_encode($body), true);

        return $this->online(function () use ($method, $path, $payload, $token) {
            $this->onlineContext->forget();
            $res = $this->json($method, '/api/restaurant/sync/'.$path, $payload, ['Authorization' => 'Bearer '.$token]);
            if ($res->status() >= 400) {
                throw new SyncException('Онлайн-сервер ответил ошибкой '.$res->status().': '.$res->json('message'));
            }

            return $res->json();
        });
    }

    private function sync(): SyncLog
    {
        return app(SyncClient::class)->run($this->store, 'manual');
    }

    /** Оплаченный заказ на столике (через приложение официанта: заказ, «готово», оплата). */
    private function paidOrder(Table $table, array $lines): array
    {
        $this->actAs($this->waiter);
        $order = $this->openOrder($table, $lines)->assertCreated()->json('order');
        $this->mark($order, 'ready')->assertOk();

        return $this->postJson("/api/restaurant/waiter/orders/{$order['id']}/pay", ['payment' => 'cash', 'received' => 100000])->assertOk()->json('order');
    }

    public function test_push_sends_closed_orders_and_sales_once(): void
    {
        $paid = $this->paidOrder($this->t1, [$this->line($this->plov, 2)]);
        $this->actAs($this->waiter);
        $this->openOrder($this->t2, [$this->line($this->tea)])->assertCreated(); // открытый заказ не уходит

        $log = $this->sync();
        $this->assertSame('ok', $log->status, (string) $log->error);
        $this->assertSame(1, $log->sent['orders']);
        $this->assertSame(1, $log->sent['sales']);

        $this->online(function () use ($paid) {
            $order = Order::with('items', 'sale')->sole();
            $this->assertSame($paid['number'], $order->number);
            $this->assertSame('paid', $order->status);
            $this->assertSame(90000, $order->total);
            $this->assertSame('Азиз Рахимов', $order->waiter_name);
            $this->assertSame(['Плов чайханский'], $order->items->pluck('name')->all());
            $this->assertSame(90000, $order->sale->total); // заказ связан с продажей
            $this->assertSame($this->onlineStore->id, $order->store_id);
        });
        $local = Order::where('status', 'paid')->sole();
        $this->assertNotNull($local->synced_at);
        $this->assertNotNull(Sale::sole()->cloud_synced_at);
        $this->assertNull(Order::where('status', 'new')->sole()->synced_at);

        // повторный запуск ничего не отправляет и не создаёт дублей
        $again = $this->sync();
        $this->assertSame('ok', $again->status);
        $this->assertSame(0, $again->sent['orders']);
        $this->online(fn () => $this->assertSame([1, 1], [Order::count(), Sale::count()]));
    }

    public function test_repeated_delivery_is_idempotent_and_online_never_overwrites_orders(): void
    {
        $paid = $this->paidOrder($this->t1, [$this->line($this->plov, 2)]);
        $this->sync();

        // ответ «потерялся»: локальный сервер отправляет тот же заказ ещё раз, к тому же изменённым
        Order::whereKey($paid['id'])->toBase()->update(['synced_at' => null, 'total' => 1]);
        Sale::query()->toBase()->update(['cloud_synced_at' => null]);
        $log = $this->sync();
        $this->assertSame('ok', $log->status);
        $this->assertSame(1, $log->sent['orders']); // принят как уже существующий

        $this->online(function () {
            $this->assertSame(1, Order::count());
            $this->assertSame(90000, Order::sole()->total); // онлайн-копия не перезаписана
            $this->assertSame(1, Sale::count());
            $this->assertSame(['ok', 'ok'], SyncLog::where('direction', 'push')->pluck('status')->all());
        });
        $this->assertNotNull(Order::find($paid['id'])->synced_at);
    }

    public function test_pull_brings_menu_prices_tables_staff_and_settings(): void
    {
        $this->online(function () {
            $soups = Category::create(['name' => 'Супы', 'sort' => 5]);
            Dish::create(['category_id' => $soups->id, 'name' => 'Шурпа', 'price' => 38000, 'description' => 'Баранина']);
            Table::create(['name' => 'Терраса', 'seats' => 6]);
            Employee::create(['name' => 'Новый официант', 'role' => 'waiter', 'pin' => '7391']);
            Settings::current()->update(['cook_minutes' => 22, 'receipt_footer' => 'Рахмат!']);
            Store::current()->update(['name' => 'Навруз', 'address' => 'ул. Навои, 30']);
        });

        $log = $this->sync();
        $this->assertSame('ok', $log->status, (string) $log->error);
        $this->assertSame(['settings' => 1, 'categories' => 1, 'dishes' => 1, 'tables' => 1, 'staff' => 1], $log->received);

        $shurpa = Dish::where('name', 'Шурпа')->sole();
        $this->assertSame(38000, $shurpa->price);
        $this->assertSame('Супы', $shurpa->category->name);
        $this->assertNotNull($shurpa->synced_at);
        $this->assertSame(6, Table::where('name', 'Терраса')->sole()->seats);
        $this->assertSame(22, Settings::current()->cook_minutes);
        $this->assertSame(['Навруз', 'ул. Навои, 30'], [$this->store->fresh()->name, $this->store->fresh()->address]);

        // сотрудник, заведённый в онлайн-админке, входит на локальном сервере своим PIN
        $waiter = Employee::where('name', 'Новый официант')->sole();
        $this->assertSame($this->store->id, $waiter->store_id);
        $this->postJson('/api/restaurant/login', ['employee_id' => $waiter->id, 'pin' => '7391', 'app' => 'waiter'])->assertOk();
    }

    public function test_online_wins_when_the_same_dish_changed_on_both_servers(): void
    {
        $this->sync(); // справочники локального сервера ушли на онлайн-сервер
        $uuid = $this->plov->uuid;
        $this->online(fn () => $this->assertSame(45000, Dish::where('uuid', $uuid)->sole()->price));

        // цену поменяли и в ресторане, и в облаке
        $this->actAs($this->admin);
        $this->putJson("/api/restaurant/admin/dishes/{$this->plov->id}", ['category_id' => $this->hot->id, 'name' => 'Плов чайханский', 'price' => 47000])->assertOk();
        $this->online(fn () => Dish::where('uuid', $uuid)->sole()->update(['price' => 50000, 'name' => 'Плов праздничный']));

        $log = $this->sync();
        $this->assertSame('ok', $log->status);
        $this->assertSame(1, $log->sent['conflicts']);
        $plov = $this->plov->fresh();
        $this->assertSame([50000, 'Плов праздничный'], [$plov->price, $plov->name]);
        $this->assertNotNull($plov->synced_at);
        $this->online(fn () => $this->assertSame(50000, Dish::where('uuid', $uuid)->sole()->price));
    }

    public function test_local_change_goes_up_when_online_did_not_touch_the_record(): void
    {
        $this->sync();
        $this->actAs($this->admin);
        $this->putJson("/api/restaurant/admin/tables/{$this->t2->id}", ['name' => '2', 'seats' => 10])->assertOk();
        $this->postJson("/api/restaurant/admin/dishes/{$this->tea->id}/stop", ['stop' => true])->assertOk();
        $soup = $this->postJson('/api/restaurant/admin/dishes', ['category_id' => $this->hot->id, 'name' => 'Мастава', 'price' => 32000])->json('dish');
        $this->assertTrue(collect($this->getJson('/api/restaurant/admin/menu')->json('dishes'))->firstWhere('name', 'Чай зелёный')['unsynced']);

        $log = $this->sync();
        $this->assertSame('ok', $log->status);
        $this->assertSame(0, $log->sent['conflicts']);
        $this->online(function () {
            $this->assertSame(10, Table::where('uuid', $this->t2->uuid)->sole()->seats);
            $this->assertTrue(Dish::where('uuid', $this->tea->uuid)->sole()->stop);
            $this->assertSame(32000, Dish::where('name', 'Мастава')->sole()->price);
        });
        $this->assertNotNull(Dish::find($soup['id'])->synced_at);
        $this->assertSame(10, $this->t2->fresh()->seats);
    }

    public function test_deletions_on_the_online_server_reach_the_restaurant(): void
    {
        $this->sync();
        $this->online(fn () => Dish::where('uuid', $this->lagman->uuid)->sole()->delete());
        $this->sync();
        $this->assertSoftDeleted('restaurant_dishes', ['id' => $this->lagman->id]);
        $this->actAs($this->waiter);
        $this->assertNotContains('Лагман', array_column($this->getJson('/api/restaurant/waiter/menu')->json('dishes'), 'name'));
    }

    public function test_warehouse_movements_and_stock_are_pushed(): void
    {
        $d12 = '478000000001';
        $product = Product::create(['name' => 'Рис девзира, кг', 'category' => 'accessories', 'barcode' => $d12.Ean13::checkDigit($d12), 'buy_price' => 30000, 'sell_price' => 0, 'stock' => 0, 'min_stock' => 5]);
        $kassa = app(KassaService::class);
        $kassa->receive($this->admin, 'Оптовый рынок', [['product_id' => $product->id, 'qty' => 40, 'cost' => 31000]]);
        $kassa->audit($this->admin, [['product_id' => $product->id, 'actual' => 37]]);

        $log = $this->sync();
        $this->assertSame('ok', $log->status, (string) $log->error);
        $this->assertSame([1, 1], [$log->sent['incomes'], $log->sent['audits']]);
        $this->online(function () use ($product) {
            $online = Product::where('uuid', $product->uuid)->sole();
            $this->assertSame([37, 31000], [$online->stock, $online->buy_price]);
            $income = Income::with('items')->sole();
            $this->assertSame(['Оптовый рынок', 1240000, $online->id], [$income->supplier, $income->total, $income->items[0]->product_id]);
            $this->assertSame([40, 37], [Audit::with('items')->sole()->items[0]->expected, Audit::with('items')->sole()->items[0]->actual]);
        });
    }

    /** Локальный сервер второго ресторана развёрнут из копии базы первого: все uuid совпадают. */
    public function test_restaurants_with_the_same_uuids_keep_their_own_records(): void
    {
        $product = $this->product(stock: 20);
        app(KassaService::class)->receive($this->admin, null, [['product_id' => $product->id, 'qty' => 5, 'cost' => 1000]]);
        $this->paidOrder($this->t1, [$this->line($this->plov, 2)]);
        $sale = $this->sell($product);
        app(KassaService::class)->refund($this->cashier, $sale, [['sale_item_id' => $sale->items[0]->id, 'qty' => 1]], 'Брак');
        $this->assertSame('ok', $this->sync()->status);

        [$second, $token] = $this->online(function () {
            $second = Store::create(['name' => 'Второй ресторан']);
            $this->withToken(Token::issue(Employee::where('role', 'owner')->sole(), $second));

            return [$second, $this->postJson('/api/restaurant/admin/sync/token')->assertCreated()->json('token')];
        });
        Settings::current()->update(['sync_token' => $token]);
        foreach ([Sale::class, Refund::class, Income::class] as $model) {
            $model::query()->toBase()->update(['cloud_synced_at' => null]);
        }
        Order::query()->toBase()->update(['synced_at' => null]);
        foreach ([Category::class, Dish::class, Table::class, Employee::class] as $model) {
            $model::query()->toBase()->update(['synced_at' => null, 'version' => 1]);
        }
        $this->plov->forceFill(['price' => 50000])->save();
        $log = $this->sync();
        $this->assertSame('ok', $log->status, (string) $log->error);

        $counts = fn () => array_map(fn ($m) => $m::count(), [Sale::class, SaleItem::class, Refund::class, Income::class, Order::class, Product::class, Category::class, Dish::class, Table::class]);
        $prices = [];
        foreach ([$this->onlineStore, $second] as $store) {
            $prices[] = $this->online(fn () => app(StoreContext::class)->run($store, function () use ($counts, $store) {
                $this->assertSame([2, 2, 1, 1, 1, 1, 2, 3, 2], $counts(), $store->name);
                $order = Order::with('items', 'sale')->sole();
                $this->assertSame([$store->id, $store->id], [$order->store_id, $order->sale->store_id]);
                $dish = Dish::where('uuid', $this->plov->uuid)->sole();
                $this->assertSame($dish->id, $order->items[0]->dish_id); // ссылки — на записи своего ресторана
                $this->assertSame(Employee::where('uuid', $this->waiter->uuid)->sole()->id, $order->waiter_id);

                return $dish->price;
            }));
        }
        $this->assertSame([45000, 50000], $prices); // правка второго ресторана первый не затронула
    }

    /** Возврат уходит в одной пачке со своим чеком, даже если чек дальше предела пачки. */
    public function test_return_beyond_the_batch_limit_is_sent_with_its_sale(): void
    {
        config(['restaurant.sync.batch' => 10]);
        $product = $this->product(stock: 20);
        for ($i = 0; $i < 13; $i++) {
            $sale = $this->sell($product);
        }
        app(KassaService::class)->refund($this->cashier, $sale, [['sale_item_id' => $sale->items[0]->id, 'qty' => 1]], 'Брак');

        $log = $this->sync();
        $this->assertSame(['ok', null], [$log->status, $log->error]);
        $this->assertSame([13, 1, 0], [$log->sent['sales'], $log->sent['returns'], $log->sent['rejected']]);
        $this->online(fn () => $this->assertSame([13, $sale->uuid], [Sale::count(), Refund::with('sale')->sole()->sale->uuid]));
    }

    /** Запись, которую онлайн-сервер отклонил, а в следующей пачке того же запуска принял, — не ошибка. */
    public function test_record_accepted_in_a_later_batch_is_not_reported_as_rejected(): void
    {
        config(['restaurant.sync.batch' => 10]);
        $product = $this->product(stock: 20);
        $sales = array_map(fn () => $this->sell($product), range(1, 11));
        $late = $sales[1]->uuid;
        $never = $sales[2]->uuid;
        $transport = new class($late, $never) implements SyncTransport
        {
            private int $round = 0;

            public function __construct(private string $late, private string $never) {}

            public function ping(): array
            {
                return [];
            }

            public function push(array $payload): array
            {
                $refused = $this->round++ === 0 ? [$this->late, $this->never] : [$this->never];
                $uuids = array_column($payload['sales'], 'uuid');

                return [
                    'accepted' => ['sales' => array_values(array_diff($uuids, $refused))],
                    'rejected' => array_map(fn ($u) => ['type' => 'sales', 'uuid' => $u, 'message' => 'Отказ'], array_values(array_intersect($refused, $uuids))),
                ];
            }

            public function pull(): array
            {
                return ['format' => 2];
            }
        };
        $this->app->instance(SyncTransportFactory::class, new class($transport) extends SyncTransportFactory
        {
            public function __construct(private SyncTransport $transport) {}

            public function make(Settings $settings): SyncTransport
            {
                return $this->transport;
            }
        });

        $log = $this->sync();
        $this->assertSame([10, 1], [$log->sent['sales'], $log->sent['rejected']]);
        $this->assertSame(['failed', 'Онлайн-сервер не принял 1 зап.: Отказ'], [$log->status, $log->error]);
        $this->assertSame([$never], Sale::whereNull('cloud_synced_at')->pluck('uuid')->all());
    }

    private function product(int $stock): Product
    {
        $d12 = '478000000001';

        return Product::create(['name' => 'Вода 0,5 л', 'category' => 'accessories', 'barcode' => $d12.Ean13::checkDigit($d12), 'buy_price' => 1000, 'sell_price' => 3000, 'stock' => $stock, 'min_stock' => 0]);
    }

    private function sell(Product $product): Sale
    {
        return app(KassaService::class)->sell($this->cashier, [['product_id' => $product->id, 'qty' => 1]], 'card', null, null)[0]->load('items');
    }

    public function test_failed_sync_is_logged_flagged_and_retried(): void
    {
        $this->paidOrder($this->t1, [$this->line($this->tea)]);
        $this->networkDown = 'Нет связи с онлайн-сервером (https://online.test): Could not resolve host';

        $log = $this->sync();
        $this->assertSame('failed', $log->status);
        $this->assertStringContainsString('Нет связи', $log->error);
        $this->assertNull(Order::sole()->synced_at);

        // пометка «есть неотправленные данные» на главном экране админки
        $this->actAs($this->admin);
        $status = $this->getJson('/api/restaurant/admin/dashboard')->assertOk()->json('sync');
        $this->assertTrue($status['attention']);
        $this->assertSame(1, $status['pending']['orders']);
        $this->getJson('/api/restaurant/me')->assertJsonPath('sync_attention', true);
        $this->postJson('/api/restaurant/admin/sync/run')->assertUnprocessable()->assertJsonPath('ok', false);

        // связь вернулась — повторный запуск (ежечасный --retry) отправляет всё
        $this->networkDown = null;
        $this->artisan('restaurant:sync', ['--retry' => true])->assertSuccessful();
        $this->assertNotNull(Order::sole()->synced_at);
        $this->assertSame('ok', SyncLog::where('direction', 'sync')->latest('id')->first()->status);
        $this->assertSame('retry', SyncLog::where('direction', 'sync')->latest('id')->first()->trigger);
        $this->getJson('/api/restaurant/admin/dashboard')->assertJsonPath('sync.attention', false);
        // повтор только для неудачных: сейчас запускать нечего
        $this->artisan('restaurant:sync', ['--retry' => true])->assertSuccessful();
        $this->assertSame(1, SyncLog::where('direction', 'sync')->where('trigger', 'retry')->count());
    }

    public function test_sync_api_requires_online_mode_and_a_valid_token(): void
    {
        // локальный сервер приём синхронизации не обслуживает
        $this->getJson('/api/restaurant/sync/ping', ['Authorization' => 'Bearer '.$this->syncToken])->assertNotFound();

        $this->online(function () {
            $this->getJson('/api/restaurant/sync/ping', ['Authorization' => 'Bearer wrong'])->assertUnauthorized();
            $this->getJson('/api/restaurant/sync/ping', ['Authorization' => 'Bearer '.$this->syncToken])->assertOk()
                ->assertJsonPath('store.name', 'Ресторан (онлайн)');
            $this->postJson('/api/restaurant/sync/push', ['format' => 99], ['Authorization' => 'Bearer '.$this->syncToken])->assertUnprocessable();
        });
        $this->assertStringContainsString('Ресторан (онлайн)', $this->postJson('/api/restaurant/admin/sync/ping')->assertOk()->json('message'));

        // онлайн-сервер не запускает синхронизацию сам и не принимает заказы
        $this->online(function () {
            $this->artisan('restaurant:sync')->expectsOutputToContain('Это онлайн-сервер')->assertExitCode(0)->run();
            $this->withToken(Token::issue(Employee::where('role', 'owner')->sole(), $this->onlineStore));
            $table = Table::create(['name' => '5', 'seats' => 4]);
            $dish = Dish::create(['category_id' => Category::create(['name' => 'Чай'])->id, 'name' => 'Чай', 'price' => 1000]);
            $this->openOrder($table, [['dish_id' => $dish->id, 'qty' => 1]])
                ->assertStatus(409)->assertJsonPath('message', 'Это онлайн-сервер: заказы принимает и ведёт локальный сервер ресторана');
        });
    }

    public function test_saved_token_is_never_sent_to_a_new_address(): void
    {
        $this->actAs($this->admin);
        $save = fn (string $url, ?string $token = null) => $this->putJson('/api/restaurant/admin/sync', ['url' => $url, 'token' => $token]);

        // другое имя, порт или протокол — другой сервер: нужен токен
        foreach (['https://evil.test', 'https://online.test:8443', 'http://online.test', 'https://online.test.evil.test'] as $url) {
            $save($url)->assertUnprocessable()->assertJsonValidationErrors('token');
        }
        foreach (['https://online.test@evil.test', 'https://user:pass@online.test', 'https://online.test/?x=1', 'ftp://online.test', 'online.test'] as $url) {
            $save($url)->assertUnprocessable()->assertJsonValidationErrors('url');
        }
        $this->assertSame('https://online.test', Settings::current()->sync_url);

        $save('https://ONLINE.test:443/restoran/')->assertOk()->assertJsonPath('status.url', 'https://ONLINE.test:443/restoran');
        $this->assertSame($this->syncToken, Settings::current()->sync_token);
        $save('https://new.test', 'rs_'.str_repeat('n', 48))->assertOk();
        $this->assertSame('rs_'.str_repeat('n', 48), Settings::current()->sync_token);
    }

    public function test_random_tokens_do_not_get_around_the_request_limit(): void
    {
        config(['restaurant.deploy_mode' => 'online']);
        for ($i = 0; $i < 120; $i++) {
            $this->getJson('/api/restaurant/sync/ping', ['Authorization' => 'Bearer guess-'.$i])->assertUnauthorized();
        }
        $this->getJson('/api/restaurant/sync/ping', ['Authorization' => 'Bearer guess-120'])->assertStatus(429);
        $this->withServerVariables(['REMOTE_ADDR' => '10.0.0.9'])->getJson('/api/restaurant/sync/ping', ['Authorization' => 'Bearer guess-121'])->assertUnauthorized();
    }

    public function test_push_cannot_take_over_the_owner_of_the_online_server(): void
    {
        $owner = $this->online(fn () => Employee::where('role', 'owner')->sole());
        $hash = Hash::make('9999');
        $row = ['uuid' => $owner->uuid, 'version' => 1, 'name' => 'Захват', 'role' => 'admin', 'active' => true, 'pin' => $hash];

        // прямой запрос с sync-токеном одного ресторана: uuid владельца и подходящая версия
        $res = $this->callOnline('POST', 'push', ['format' => 2, 'master' => ['staff' => [$row]]], $this->syncToken);
        $this->assertSame([[], [$owner->uuid]], [$res['master']['accepted'], $res['master']['conflicts']]);

        // то же обычной синхронизацией: у сотрудника локального сервера оказался uuid владельца
        $this->waiter->forceFill(['uuid' => $owner->uuid, 'synced_at' => null])->save();
        $this->sync();

        $this->online(function () use ($owner) {
            $now = Employee::withoutGlobalScopes()->findOrFail($owner->id);
            $this->assertSame(['Владелец', 'owner', null, 1], [$now->name, $now->role, $now->store_id, $now->version]);
            $this->assertTrue(Hash::check('5728', $now->pin));
            $this->assertSame(1, $now->tokens()->count()); // вход владельца действует
            // и в выдаче справочников владельца нет
            $this->assertNotContains($owner->uuid, array_column(app(SyncServer::class)->pull()['staff'], 'uuid'));
        });
    }

    public function test_pull_cannot_take_over_the_owner_of_the_local_server(): void
    {
        $owner = Employee::create(['name' => 'Рустам', 'role' => 'owner', 'pin' => '6194']);
        // взломанный онлайн-сервер присылает «сотрудника» с uuid здешнего владельца
        $this->online(function () use ($owner) {
            $e = Employee::create(['name' => 'Захват', 'role' => 'admin', 'pin' => '9372']);
            $e->forceFill(['uuid' => $owner->uuid, 'version' => 50])->save();
        });

        $this->assertSame('ok', $this->sync()->status);
        $now = Employee::withoutGlobalScopes()->findOrFail($owner->id);
        $this->assertSame(['Рустам', 'owner', null], [$now->name, $now->role, $now->store_id]);
        $this->assertTrue(Hash::check('6194', $now->pin));
        $this->assertSame(0, Employee::where('name', 'Захват')->count());
    }

    public function test_staff_rows_with_a_broken_pin_hash_or_shape_are_not_applied(): void
    {
        $this->sync();
        $waiter = fn () => Employee::where('uuid', $this->waiter->uuid)->sole();
        $version = $this->online(fn () => $waiter()->version);
        $row = fn (mixed $pin, array $extra = []) => $extra + ['uuid' => $this->waiter->uuid, 'version' => $version, 'name' => 'Подмена', 'role' => 'waiter', 'active' => true, 'pin' => $pin];
        $tail = str_repeat('a', 53);

        // открытый PIN, чужой алгоритм, стоимость 31 (вешает сервер на проверке), не строка, роль владельца, не запись
        $rows = [$row('1234'), $row('$2b$12$'.$tail), $row('$2y$31$'.$tail), $row(['x']), $row(Hash::make('7391'), ['role' => 'owner']), 'мусор', null];
        $res = $this->callOnline('POST', 'push', ['format' => 2, 'master' => ['staff' => $rows, 'dishes' => ['мусор'], 'tables' => 7]], $this->syncToken);
        $this->assertSame([], $res['master']['accepted']);
        $this->assertSame([$this->waiter->uuid], array_values(array_unique($res['master']['conflicts'])));
        $this->online(fn () => $this->assertSame('Азиз Рахимов', $waiter()->name));

        // и в обратную сторону: испорченный хеш с онлайн-сервера не ломает вход на локальном
        $this->online(fn () => DB::table('kassa_employees')->where('uuid', $this->waiter->uuid)->update(['pin' => 'plain', 'version' => 9]));
        $this->assertSame('ok', $this->sync()->status);
        $this->postJson('/api/restaurant/login', ['employee_id' => $this->waiter->id, 'pin' => '2846', 'app' => 'waiter'])->assertOk();
    }

    public function test_pin_or_role_changed_on_one_server_closes_sessions_on_the_other(): void
    {
        $this->sync();
        $waiterToken = Token::issue($this->waiter, $this->store);
        $cookToken = Token::issue($this->cook, $this->store);
        $cashierToken = Token::issue($this->cashier, $this->store);
        $adminToken = Token::issue($this->admin, $this->store);

        // в облаке: официанту — новый PIN, повару — новая роль, кассиру поправили телефон, администратору — новый PIN
        $this->online(function () {
            Employee::where('uuid', $this->waiter->uuid)->sole()->update(['pin' => '7391']);
            Employee::where('uuid', $this->cook->uuid)->sole()->update(['role' => 'waiter']);
            Employee::where('uuid', $this->cashier->uuid)->sole()->update(['phone' => '+998 90 000-00-00']);
            Employee::where('uuid', $this->admin->uuid)->sole()->update(['pin' => '8264']);
        });
        // синхронизацию запустил сам администратор: его вход со старым PIN тоже закрывается
        $this->withToken($adminToken)->postJson('/api/restaurant/admin/sync/run')->assertOk();

        $this->withToken($waiterToken)->getJson('/api/restaurant/me')->assertUnauthorized();
        $this->withToken($cookToken)->getJson('/api/restaurant/me')->assertUnauthorized();
        $this->withToken($adminToken)->getJson('/api/restaurant/me')->assertUnauthorized();
        $this->withToken($cashierToken)->getJson('/api/restaurant/me')->assertOk();
        $this->withoutToken()->postJson('/api/restaurant/login', ['employee_id' => $this->waiter->id, 'pin' => '7391', 'app' => 'waiter'])->assertOk();

        // и наоборот: PIN сменили в ресторане — входы сотрудника на онлайн-сервере закрываются
        $online = $this->online(fn () => Token::issue(Employee::where('uuid', $this->cashier->uuid)->sole(), $this->onlineStore));
        $this->cashier->refresh()->update(['pin' => '9517']);
        $this->assertSame('ok', $this->sync()->status);
        $this->online(fn () => $this->assertNull(Token::findValid($online)));
    }

    public function test_http_transport_sends_the_sync_token_over_https(): void
    {
        Http::fake([
            'online.test/api/restaurant/sync/ping' => Http::response(['ok' => true, 'store' => ['name' => 'Навруз']]),
            'online.test/api/restaurant/sync/push' => Http::response(['message' => 'Неверный sync-токен'], 401),
        ]);
        $transport = new HttpSyncTransport('https://online.test/', 'rs_secret', 10);

        $this->assertSame('Навруз', $transport->ping()['store']['name']);
        Http::assertSent(fn (HttpRequest $r) => $r->url() === 'https://online.test/api/restaurant/sync/ping' && $r->hasHeader('Authorization', 'Bearer rs_secret'));

        try {
            $transport->push(['format' => 1]);
            $this->fail('Ожидалась ошибка токена');
        } catch (SyncException $e) {
            $this->assertStringContainsString('sync-токен', $e->getMessage());
        }
    }
}
