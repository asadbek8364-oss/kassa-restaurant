<?php

namespace App\Console\Commands;

use App\Http\Controllers\Restaurant\PageController;
use Illuminate\Console\Command;
use Illuminate\Support\Facades\File;

/**
 * Клиентские файлы версии для Cloudflare Workers (папка worker/): «Касса и склад» — копия public/kassa, четыре приложения
 * ресторана — из тех же Blade-шаблонов и файлов public/restaurant, что и на сервере. Исходник интерфейса один, поэтому
 * версии не расходятся. У страниц версии для Cloudflare метка <body data-edition="worker"> (по ней скрипты включают
 * её отличия), а все пути относительные: приложение может жить под префиксом пути (/projects/restaurant/admin/).
 * Манифест и service worker приложений ресторана отдаёт сам воркер; версия ресурсов — в worker/restaurant/src/site-version.js.
 * Готовые файлы лежат в репозитории (для установки на Cloudflare PHP не нужен); WorkerSiteTest следит, чтобы они не отстали.
 */
class WorkerSiteCommand extends Command
{
    protected $signature = 'worker:site {--out=worker : Папка версии для Cloudflare относительно проекта}';

    protected $description = 'Собрать страницы и ресурсы версии для Cloudflare Workers (worker/kassa/public, worker/restaurant/public)';

    public function handle(): int
    {
        $out = base_path(trim((string) $this->option('out'), '/'));
        $this->kassa($out.'/kassa/public');
        $this->restaurant($out.'/restaurant');
        $this->info("Собрано: {$out}/kassa/public и {$out}/restaurant/public.");

        return self::SUCCESS;
    }

    private function kassa(string $public): void
    {
        File::deleteDirectory($public);
        File::copyDirectory(public_path('kassa'), $public);
        File::put($public.'/index.html', self::mark(File::get($public.'/index.html')));
    }

    private function restaurant(string $dir): void
    {
        $public = $dir.'/public';
        File::deleteDirectory($public);
        File::ensureDirectoryExists($public.'/assets');
        File::ensureDirectoryExists($dir.'/src');
        foreach (RestaurantDemoSiteCommand::ASSETS as $file) {
            File::copy(public_path('restaurant/'.$file), $public.'/assets/'.$file);
        }
        File::copyDirectory(public_path('restaurant/icons'), $public.'/assets/icons');

        // версия ресурсов — по содержимому, чтобы сборка на любом компьютере давала одинаковый результат
        $version = substr(md5(implode('', array_map(fn ($f) => md5_file(public_path('restaurant/'.$f)), RestaurantDemoSiteCommand::ASSETS))), 0, 10);
        foreach (PageController::APPS as $app => $meta) {
            $html = view("restaurant.{$app}", [
                'app' => $app, 'meta' => $meta, 'v' => $version, 'assets' => '../assets', 'demo' => false,
                'floor' => in_array($app, PageController::FLOOR, true),
            ])->render();
            $html = str_replace('href="/'.$app.'/manifest.webmanifest"', 'href="manifest.webmanifest"', $html);
            File::ensureDirectoryExists($public.'/'.$app);
            File::put($public.'/'.$app.'/index.html', self::mark($html));
        }
        File::put($dir.'/src/site-version.js', "// Создаётся командой php artisan worker:site — вручную не править.\nexport const ASSET_VERSION = \"{$version}\";\n");
    }

    private static function mark(string $html): string
    {
        return preg_replace('~<body([^>]*)>~', '<body$1 data-edition="worker">', $html, 1);
    }
}
