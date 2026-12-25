<?php

namespace Tests\Feature\Security;

use Illuminate\Http\Exceptions\HttpResponseException;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Route;
use Tests\TestCase;

/** Text of an unexpected failure (SQL, file paths, data) must not leave the server when APP_DEBUG=false. */
class ErrorDisclosureTest extends TestCase
{
    protected function setUp(): void
    {
        parent::setUp();
        config(['app.debug' => false]);

        foreach (['api/_test', 'api/kassa/_test', 'api/restaurant/_test', '_test'] as $prefix) {
            Route::prefix($prefix)->group(function () {
                Route::get('/sql', fn () => DB::table('missing_table')->where('secret_column', 'secret-value')->first());
                Route::get('/type', fn () => strlen([]));
                Route::get('/busy', fn () => abort(503, 'Closed for maintenance'));
                Route::get('/ready', fn () => throw new HttpResponseException(response()->json(['message' => 'ready'], 418)));
            });
        }
    }

    public function test_unexpected_failure_is_a_plain_server_error(): void
    {
        foreach (['/api/_test', '/_test'] as $prefix) {
            $this->getJson($prefix.'/sql')->assertStatus(500)->assertExactJson(['message' => 'Server Error']);
            $this->getJson($prefix.'/type')->assertStatus(500)->assertExactJson(['message' => 'Server Error']);
        }
        // The staff screens of the shop and the restaurant show this text as is.
        foreach (['/api/kassa/_test', '/api/restaurant/_test'] as $prefix) {
            $this->getJson($prefix.'/sql')->assertStatus(500)->assertExactJson(['message' => 'Ошибка сервера. Попробуйте ещё раз.']);
        }
        // An API client that sent no Accept header gets JSON as well, not a page.
        $this->get('/api/_test/sql')->assertStatus(500)->assertExactJson(['message' => 'Server Error']);
    }

    public function test_deliberate_errors_keep_their_text(): void
    {
        $this->getJson('/api/_test/busy')->assertStatus(503)->assertExactJson(['message' => 'Closed for maintenance']);
        $this->getJson('/api/_test/ready')->assertStatus(418)->assertExactJson(['message' => 'ready']);
    }

    public function test_debug_mode_shows_the_cause(): void
    {
        config(['app.debug' => true]);

        $this->assertStringContainsString('missing_table', $this->getJson('/api/_test/sql')->assertStatus(500)->json('message'));
    }
}
