<?php

namespace Tests\Feature\Restaurant;

use App\Console\Commands\RestaurantDemoSiteCommand;
use App\Console\Commands\RestaurantWorkerSiteCommand;
use App\Http\Controllers\Restaurant\PageController;
use Illuminate\Support\Facades\File;
use Tests\TestCase;

/**
 * Cloudflare-версия (cloudflare/): страницы приложений собираются из тех же layout'ов и скриптов, что и на сервере,
 * с относительными путями — воркер работает под префиксом пути. Каталог cloudflare/public не должен отставать.
 */
class WorkerSiteTest extends TestCase
{
    private const OUT = 'storage/framework/testing/restaurant-worker-site';

    protected function tearDown(): void
    {
        File::deleteDirectory(base_path(self::OUT));
        parent::tearDown();
    }

    public function test_worker_site_is_built_from_the_apps_and_matches_the_committed_copy(): void
    {
        $this->artisan('restaurant:worker-site', ['--out' => self::OUT])->assertSuccessful();
        $dir = base_path(self::OUT);
        $version = RestaurantWorkerSiteCommand::version();

        foreach (RestaurantDemoSiteCommand::ASSETS as $file) {
            $this->assertFileEquals(public_path('restaurant/'.$file), $dir.'/public/assets/'.$file);
        }
        $this->assertFileExists($dir.'/public/assets/icons/kitchen-192.png');

        foreach (array_keys(PageController::APPS) as $app) {
            $html = File::get($dir.'/public/'.$app.'/index.html');
            $this->assertStringContainsString('<body class="app-'.$app.'"', $html);
            // пути относительные: страница …/{app}/, ресурсы …/assets/, манифест рядом со страницей
            $this->assertStringContainsString('<link rel="manifest" href="manifest.webmanifest">', $html);
            $this->assertStringContainsString('<script src="../assets/common.js?v='.$version.'"></script>', $html);
            $this->assertStringNotContainsString('demo-server.js', $html);
            $this->assertStringNotContainsString('"/restaurant/', $html);
            $this->assertDoesNotMatchRegularExpression('~<script>|\son\w+="~', $html, 'без inline-скриптов: CSP воркера их не пропускает');

            $this->assertFileEquals($dir.'/public/'.$app.'/index.html', base_path('cloudflare/public/'.$app.'/index.html'), "cloudflare/public/{$app}/index.html устарел: выполните php artisan restaurant:worker-site");
        }
        foreach (RestaurantDemoSiteCommand::ASSETS as $file) {
            $this->assertFileEquals(public_path('restaurant/'.$file), base_path('cloudflare/public/assets/'.$file), "cloudflare/public/assets/{$file} устарел: выполните php artisan restaurant:worker-site");
        }
        $this->assertSame(RestaurantWorkerSiteCommand::versionModule($version), File::get(base_path('cloudflare/src/site-version.js')), 'cloudflare/src/site-version.js устарел: выполните php artisan restaurant:worker-site');
    }
}
