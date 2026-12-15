<?php

namespace App\Console\Commands;

use App\Http\Controllers\Restaurant\PageController;
use Illuminate\Console\Command;
use Illuminate\Support\Facades\File;

/**
 * Статические файлы Cloudflare-версии ресторана (cloudflare/public): страницы четырёх приложений из тех же
 * Blade-layout'ов, что и на Laravel-сервере, и их скрипты, стили и иконки из public/restaurant — интерфейсы
 * не расходятся с программой. Пути относительные: воркер работает под префиксом (ablazov.org/projects/restaurant/admin/).
 * Манифест и service worker приложений генерирует сам воркер; версия ресурсов — в cloudflare/src/site-version.js.
 * Каталог cloudflare/public правится только этой командой — WorkerSiteTest следит, чтобы он не отставал.
 */
class RestaurantWorkerSiteCommand extends Command
{
    protected $signature = 'restaurant:worker-site {--out=cloudflare : Каталог Cloudflare-версии относительно проекта}';

    protected $description = 'Ресторан: собрать страницы и ресурсы приложений для Cloudflare Workers (cloudflare/public)';

    public function handle(): int
    {
        $out = base_path(trim((string) $this->option('out'), '/'));
        $public = $out.'/public';
        File::deleteDirectory($public);
        File::ensureDirectoryExists($public.'/assets/icons');

        foreach (RestaurantDemoSiteCommand::ASSETS as $file) {
            File::copy(public_path('restaurant/'.$file), $public.'/assets/'.$file);
        }
        foreach (File::files(public_path('restaurant/icons')) as $icon) {
            File::copy($icon->getPathname(), $public.'/assets/icons/'.$icon->getFilename());
        }

        $version = self::version();
        foreach (PageController::APPS as $app => $meta) {
            $html = view("restaurant.{$app}", [
                'app' => $app, 'meta' => $meta, 'v' => $version, 'assets' => '../assets', 'demo' => false,
                'floor' => in_array($app, PageController::FLOOR, true),
            ])->render();
            // манифест — рядом со страницей (…/admin/manifest.webmanifest), под любым префиксом пути
            $html = str_replace('href="/'.$app.'/manifest.webmanifest"', 'href="manifest.webmanifest"', $html);
            File::ensureDirectoryExists($public.'/'.$app);
            File::put($public.'/'.$app.'/index.html', $html);
        }
        File::ensureDirectoryExists($out.'/src');
        File::put($out.'/src/site-version.js', self::versionModule($version));

        $this->info('Cloudflare-версия собрана в '.$public.': '.implode(', ', array_map(fn ($a) => $a.'/index.html', array_keys(PageController::APPS))).' и assets/; версия ресурсов '.$version.'.');

        return self::SUCCESS;
    }

    /** Версия ресурсов — по содержимому файлов: сборка на любом компьютере даёт одинаковый результат. */
    public static function version(): string
    {
        $hashes = array_map(fn ($f) => md5_file(public_path('restaurant/'.$f)), RestaurantDemoSiteCommand::ASSETS);

        return substr(md5(implode('', $hashes)), 0, 10);
    }

    public static function versionModule(string $version): string
    {
        return "// Создаётся командой php artisan restaurant:worker-site — не править вручную.\nexport const ASSET_VERSION = \"{$version}\";\n";
    }
}
