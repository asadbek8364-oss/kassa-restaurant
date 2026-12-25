<?php

namespace Tests\Feature;

use App\Http\Controllers\Restaurant\PageController;
use Illuminate\Support\Facades\File;
use Tests\TestCase;

/**
 * Версия для Cloudflare (папка worker/): её страницы, скрипты и стили собираются из тех же файлов, что и у серверной
 * версии, и лежат в репозитории готовыми. Здесь проверяется, что готовая копия не отстала от исходников.
 */
class WorkerSiteTest extends TestCase
{
    private const OUT = 'storage/framework/testing/worker-site';

    protected function tearDown(): void
    {
        File::deleteDirectory(base_path(self::OUT));
        parent::tearDown();
    }

    public function test_committed_worker_files_match_the_client_sources(): void
    {
        $this->artisan('worker:site', ['--out' => self::OUT])->assertSuccessful();

        foreach (['kassa/public', 'restaurant/public'] as $dir) {
            $built = $this->files(self::OUT.'/'.$dir);
            $this->assertNotEmpty($built);
            $this->assertSame($built, $this->files('worker/'.$dir), "worker/{$dir} отстал от исходников: выполните php artisan worker:site");
        }
        $this->assertFileEquals(base_path(self::OUT.'/restaurant/src/site-version.js'), base_path('worker/restaurant/src/site-version.js'));
    }

    public function test_pages_work_under_any_path_and_without_inline_scripts(): void
    {
        $this->artisan('worker:site', ['--out' => self::OUT])->assertSuccessful();

        $pages = ['kassa/public/index.html' => 'src="app.js"'];
        foreach (array_keys(PageController::APPS) as $app) {
            $pages["restaurant/public/{$app}/index.html"] = 'src="../assets/common.js?v=';
        }
        foreach ($pages as $page => $script) {
            $html = File::get(base_path(self::OUT.'/'.$page));
            $this->assertStringContainsString($script, $html);
            $this->assertStringContainsString('<link rel="manifest" href="manifest.webmanifest">', $html);
            $this->assertMatchesRegularExpression('~<body[^>]* data-edition="worker">~', $html);
            $this->assertDoesNotMatchRegularExpression('~(src|href)="/~', $html, 'пути относительные: приложение может жить под префиксом');
            $this->assertDoesNotMatchRegularExpression('~<script>|\son\w+="~', $html, 'встроенные скрипты не пропустит политика CSP воркера');
        }
        // общие исходники остаются страницами серверной версии
        $this->assertStringNotContainsString('data-edition', File::get(public_path('kassa/index.html')));
    }

    /** Файлы папки: относительный путь → отпечаток содержимого. */
    private function files(string $dir): array
    {
        $out = [];
        foreach (File::allFiles(base_path($dir)) as $file) {
            $out[$file->getRelativePathname()] = md5_file($file->getPathname());
        }
        ksort($out);

        return $out;
    }
}
