<?php

namespace Tests\Feature\Restaurant;

use App\Services\Restaurant\Printing\PrinterException;
use App\Services\Restaurant\Printing\TcpPrinterTransport;
use App\Services\Restaurant\Sync\HttpSyncTransport;
use App\Services\Restaurant\Sync\SyncException;
use App\Services\Restaurant\Terminal\TcpTerminalTransport;
use App\Services\Restaurant\Terminal\TerminalException;
use App\Support\Restaurant\NetGuard;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Http;
use Tests\TestCase;

/**
 * Адреса принтера, терминала и онлайн-сервера вводят в админке ресторана — через них нельзя достать до служб
 * на самом сервере и в сети хостинга. Транспорты здесь настоящие, без подмены.
 */
class NetGuardTest extends TestCase
{
    use RefreshDatabase;
    use RestaurantHelpers;

    private const REFUSED = ['127.0.0.1', '0.0.0.0', '169.254.169.254', '100.100.100.200', '8.8.8.8', '::1', 'fd00:ec2::254', '::ffff:127.0.0.1', '::ffff:8.8.8.8', 'localhost', '2130706433', 'net.invalid'];

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpRestaurant();
    }

    public function test_devices_are_reached_only_in_the_restaurant_network(): void
    {
        // последний адрес — тот же 192.168.1.50 в записи IPv6
        foreach (['192.168.1.50', '10.20.30.40', '172.16.0.9', '172.31.255.1', '::ffff:192.168.1.50'] as $ip) {
            $this->assertSame($ip, NetGuard::deviceIp($ip));
        }
        foreach ([...self::REFUSED, '172.32.0.1', '11.0.0.1'] as $host) {
            $this->assertNull(NetGuard::deviceIp($host), $host);
        }

        config(['restaurant.device_networks' => []]);
        $this->assertNull(NetGuard::deviceIp('192.168.1.50'));
    }

    public function test_printer_and_terminal_do_not_open_connections_to_the_server_itself(): void
    {
        $server = stream_socket_server('tcp://127.0.0.1:0');
        $port = (int) substr(strrchr(stream_socket_get_name($server, false), ':'), 1);
        $waiting = function () use ($server) {
            $read = [$server];
            $none = null;

            return stream_select($read, $none, $none, 0, 50000);
        };

        foreach (['127.0.0.1', 'localhost'] as $host) {
            try {
                (new TcpPrinterTransport)->send($host, $port, "FLUSHALL\n", 1);
                $this->fail('Принтер подключился к '.$host);
            } catch (PrinterException $e) {
                $this->assertStringContainsString('не из локальной сети ресторана', $e->getMessage());
            }
            try {
                (new TcpTerminalTransport)->exchange($host, $port, ['op' => 'ping'], 1);
                $this->fail('Терминал подключился к '.$host);
            } catch (TerminalException $e) {
                $this->assertStringContainsString('не из локальной сети ресторана', $e->getMessage());
            }
        }
        $this->assertSame(0, $waiting());

        // хозяин сервера разрешил этот адрес (шлюз терминала на том же компьютере)
        config(['restaurant.device_networks' => ['127.0.0.1/32']]);
        (new TcpPrinterTransport)->send('localhost', $port, "Чек\n", 1);
        $this->assertSame(1, $waiting());
        $this->assertSame("Чек\n", stream_get_contents(stream_socket_accept($server, 0)));
    }

    public function test_printer_and_terminal_address_must_be_local(): void
    {
        $this->actAs($this->admin);
        $printer = fn (array $data) => $this->putJson('/api/restaurant/admin/settings/printer', $data + ['printer_mode' => 'network', 'printer_codepage' => 'cp866', 'printer_width' => 48]);
        $terminal = fn (array $data) => $this->putJson('/api/restaurant/admin/settings/terminal', $data + ['terminal_enabled' => true, 'terminal_test' => false, 'terminal_port' => 6379]);

        foreach (['127.0.0.1', '169.254.169.254', '8.8.8.8', '::1'] as $ip) {
            $printer(['printer_host' => $ip])->assertUnprocessable()->assertJsonValidationErrors('printer_host');
            $terminal(['terminal_host' => $ip])->assertUnprocessable()->assertJsonValidationErrors('terminal_host');
        }
        $printer(['printer_host' => 'printer.lan'])->assertOk();
        $terminal(['terminal_host' => '10.0.0.60'])->assertOk();
        // выключить печать или включить тестовый режим можно и со старым неподходящим адресом
        $printer(['printer_mode' => 'off', 'printer_host' => '127.0.0.1'])->assertOk();
        $terminal(['terminal_test' => true, 'terminal_host' => '127.0.0.1'])->assertOk();
    }

    public function test_online_server_does_not_manage_restaurant_devices(): void
    {
        $this->printerMode('network');
        config(['restaurant.deploy_mode' => 'online']);
        $this->actAs($this->admin);

        $this->putJson('/api/restaurant/admin/settings/printer', ['printer_mode' => 'network', 'printer_host' => '192.168.1.50', 'printer_codepage' => 'cp866', 'printer_width' => 48])
            ->assertStatus(409)->assertJsonPath('message', 'Это онлайн-сервер: принтер и терминал настраиваются в админке локального сервера ресторана');
        $this->postJson('/api/restaurant/admin/settings/printer/test')->assertStatus(409);
        $this->putJson('/api/restaurant/admin/settings/terminal', ['terminal_enabled' => true, 'terminal_test' => true])->assertStatus(409);
        $this->postJson('/api/restaurant/admin/settings/terminal/test')->assertStatus(409);
        $this->getJson('/api/restaurant/admin/settings')->assertOk();

        $this->assertNull(NetGuard::deviceIp('192.168.1.50'));
        $this->expectException(PrinterException::class);
        $this->expectExceptionMessage('это онлайн-сервер');
        (new TcpPrinterTransport)->send('192.168.1.50', 9100, 'x', 1);
    }

    public function test_sync_requests_never_go_to_internal_addresses(): void
    {
        Http::fake(['93.184.215.14/*' => Http::response(['ok' => true, 'store' => ['name' => 'Навруз']]), '*' => Http::response(['ok' => true])]);
        $this->app['env'] = 'production';

        foreach (['127.0.0.1', 'localhost', '169.254.169.254', '100.100.100.200', '10.0.0.5', '192.168.1.10', '[::1]', '[fd00:ec2::254]', 'net.invalid'] as $host) {
            try {
                (new HttpSyncTransport('https://'.$host, 'rs_secret', 5))->ping();
                $this->fail('Запрос ушёл на '.$host);
            } catch (SyncException $e) {
                $this->assertStringContainsString('внутренний адрес', $e->getMessage());
            }
        }
        Http::assertNothingSent();

        $this->assertSame('Навруз', (new HttpSyncTransport('https://93.184.215.14', 'rs_secret', 5))->ping()['store']['name']);
        // онлайн-сервер в частной сети — только если это разрешил хозяин сервера
        config(['restaurant.sync.allow_private' => true]);
        $this->assertTrue((new HttpSyncTransport('https://10.0.0.5', 'rs_secret', 5))->ping()['ok']);
    }

    public function test_sync_does_not_follow_redirects(): void
    {
        Http::fake(['online.test/*' => Http::response('', 302, ['Location' => 'http://127.0.0.1:3001/api/restaurant/sync/ping']), '*' => Http::response(['ok' => true])]);
        try {
            (new HttpSyncTransport('https://online.test', 'rs_secret', 5))->ping();
            $this->fail('Перенаправление выполнено');
        } catch (SyncException $e) {
            $this->assertStringContainsString('перенаправляет', $e->getMessage());
        }
        Http::assertSentCount(1);
    }
}
