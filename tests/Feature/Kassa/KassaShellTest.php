<?php

namespace Tests\Feature\Kassa;

use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

/** Статические файлы «Кассы и склада»: всё для работы без связи лежит на своём сервере. */
class KassaShellTest extends TestCase
{
    use RefreshDatabase;

    public function test_every_file_saved_for_offline_work_exists(): void
    {
        preg_match('/const SHELL = \[(.*?)\];/s', $this->file('sw.js'), $shell);
        preg_match_all("/'\.\/([^']+)'/", $shell[1] ?? '', $files);

        // один отсутствующий файл — и service worker не установится вовсе (cache.addAll)
        $this->assertNotEmpty($files[1]);
        foreach ($files[1] as $file) {
            $this->assertFileExists(public_path('kassa/'.$file));
        }
    }

    public function test_barcode_scanner_is_loaded_from_own_server_and_works_offline(): void
    {
        $this->assertSame(1, preg_match("/const ZXING_URL = '([^']+)'/", $this->file('app.js'), $url));
        $this->assertStringStartsWith('vendor/', $url[1]);
        $this->assertStringContainsString("'./".$url[1]."'", $this->file('sw.js'));
        $this->assertStringContainsString('ZXing', $this->file($url[1]));

        // скрипты с чужих сайтов не подключаем: такой сайт мог бы подменить код кассы
        $this->assertDoesNotMatchRegularExpression('/<script[^>]+src=["\']?(https?:)?\/\//i', $this->file('index.html'));
        $this->assertStringNotContainsString('jsdelivr', $this->file('app.js').$this->file('sw.js'));
    }

    private function file(string $path): string
    {
        return file_get_contents(public_path('kassa/'.$path));
    }
}
