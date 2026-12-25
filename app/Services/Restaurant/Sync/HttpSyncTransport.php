<?php

namespace App\Services\Restaurant\Sync;

use App\Support\Restaurant\NetGuard;
use Illuminate\Http\Client\ConnectionException;
use Illuminate\Http\Client\Response;
use Illuminate\Support\Facades\Http;

/**
 * HTTPS-запросы к онлайн-серверу: GET /api/restaurant/sync/ping, POST …/push, GET …/pull,
 * заголовок Authorization: Bearer <sync-токен ресторана>.
 *
 * Адрес вводит администратор ресторана, поэтому токен и запрос уходят только туда, что указано: перенаправления
 * не выполняются, а рабочий сервер (production) не обращается к внутренним адресам (NetGuard).
 */
class HttpSyncTransport implements SyncTransport
{
    public function __construct(
        private readonly string $url,
        private readonly string $token,
        private readonly int $timeout,
    ) {}

    public function ping(): array
    {
        return $this->request('get', 'ping');
    }

    public function push(array $payload): array
    {
        return $this->request('post', 'push', $payload);
    }

    public function pull(): array
    {
        return $this->request('get', 'pull');
    }

    private function request(string $method, string $path, array $body = []): array
    {
        $options = $this->pinnedAddress();
        try {
            $request = Http::baseUrl(rtrim($this->url, '/').'/api/restaurant/sync')
                ->withOptions($options)
                ->withoutRedirecting()
                ->withToken($this->token)
                ->acceptJson()
                ->withUserAgent('restaurant-local-server')
                ->connectTimeout(10)
                ->timeout($this->timeout);
            /** @var Response $response */
            $response = $method === 'post' ? $request->post($path, $body) : $request->get($path);
        } catch (ConnectionException $e) {
            throw new SyncException('Нет связи с онлайн-сервером ('.$this->url.'): '.$e->getMessage());
        }

        $message = (string) ($response->json('message') ?? '');
        match (true) {
            $response->status() === 401 => throw new SyncException('Онлайн-сервер не принял sync-токен. Выпустите новый токен в онлайн-админке и введите его здесь'),
            $response->status() === 404 => throw new SyncException('По адресу '.$this->url.' нет онлайн-сервера ресторана'.($message !== '' ? ': '.$message : ' — проверьте адрес и DEPLOY_MODE=online на нём')),
            $response->redirect() => throw new SyncException('Онлайн-сервер перенаправляет на другой адрес. Укажите в настройках окончательный адрес: https:// и точное имя сервера'),
            $response->failed() => throw new SyncException('Онлайн-сервер ответил ошибкой '.$response->status().($message !== '' ? ': '.$message : '')),
            default => null,
        };

        $json = $response->json();
        if (! is_array($json)) {
            throw new SyncException('Онлайн-сервер вернул неожиданный ответ — проверьте адрес');
        }

        return $json;
    }

    /**
     * На рабочем сервере имя разрешается один раз: адрес проверяется, и соединение идёт именно на него
     * (CURLOPT_RESOLVE), даже если DNS ответит следующему запросу иначе.
     */
    private function pinnedAddress(): array
    {
        if (! app()->environment('production') || config('restaurant.sync.allow_private')) {
            return [];
        }
        $host = (string) parse_url($this->url, PHP_URL_HOST);
        $ips = NetGuard::publicIps($host);
        if ($ips === []) {
            throw new SyncException('Нет связи с онлайн-сервером ('.$this->url.'): имя не найдено или ведёт на внутренний адрес. Укажите публичный адрес онлайн-сервера');
        }
        if (filter_var(trim($host, '[]'), FILTER_VALIDATE_IP)) {
            return [];
        }
        $port = parse_url($this->url, PHP_URL_PORT) ?? (parse_url($this->url, PHP_URL_SCHEME) === 'http' ? 80 : 443);

        return ['curl' => [CURLOPT_RESOLVE => [$host.':'.$port.':'.implode(',', $ips)]]];
    }
}
