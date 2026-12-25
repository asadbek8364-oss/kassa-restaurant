<?php

namespace App\Support\Restaurant;

use Symfony\Component\HttpFoundation\IpUtils;

/**
 * Куда сервер подключается по адресам из админки. Их вводит администратор ресторана, поэтому сами по себе они
 * не должны открывать доступ к службам на сервере и в сети хостинга.
 * Имя разрешается здесь же, а соединение идёт на проверенный IP — подменить адрес между проверкой и запросом нельзя.
 */
class NetGuard
{
    /**
     * IP принтера или терминала. Устройства стоят в локальной сети ресторана (RESTAURANT_DEVICE_NETWORKS),
     * поэтому онлайн-сервер к ним не подключается вовсе. null — подключаться нельзя.
     */
    public static function deviceIp(string $host): ?string
    {
        if (Mode::online()) {
            return null;
        }
        foreach (self::resolve($host) as $ip) {
            if (self::inDeviceNetwork($ip)) {
                return $ip;
            }
        }

        return null;
    }

    public static function inDeviceNetwork(string $ip): bool
    {
        $networks = (array) config('restaurant.device_networks', []);

        return $networks !== [] && IpUtils::checkIp($ip, $networks);
    }

    /** Пояснение к отказу — для админки и журнала печати. */
    public static function deviceRefusal(): string
    {
        return Mode::online()
            ? 'это онлайн-сервер, принтер и терминал подключаются к локальному серверу ресторана'
            : 'адрес не из локальной сети ресторана (RESTAURANT_DEVICE_NETWORKS)';
    }

    /**
     * IP-адреса онлайн-сервера, если все они публичные; иначе пусто: внутренние адреса, адрес самого сервера
     * и службы метаданных облака.
     *
     * @return list<string>
     */
    public static function publicIps(string $host): array
    {
        $ips = self::resolve($host);
        foreach ($ips as $ip) {
            if (! filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_GLOBAL_RANGE)) {
                return [];
            }
        }

        return $ips;
    }

    /** @return list<string> */
    private static function resolve(string $host): array
    {
        $host = trim($host, '[]');
        if (filter_var($host, FILTER_VALIDATE_IP)) {
            return [$host];
        }

        return gethostbynamel($host) ?: array_column(@dns_get_record($host, DNS_AAAA) ?: [], 'ipv6');
    }
}
