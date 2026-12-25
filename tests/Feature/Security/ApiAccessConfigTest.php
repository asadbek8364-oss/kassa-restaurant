<?php

namespace Tests\Feature\Security;

use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Laravel\Sanctum\Sanctum;
use Tests\TestCase;

/** Who can open the API documentation, and where the API rate limit comes from. */
class ApiAccessConfigTest extends TestCase
{
    use RefreshDatabase;

    public function test_api_docs_are_closed_to_guests_without_the_token(): void
    {
        foreach (['/docs/api', '/docs/api.json'] as $url) {
            config(['scramble.docs_token' => null]);
            foreach (['', '?token=', '?token[]=x'] as $query) {
                $this->get($url.$query)->assertForbidden();
            }
            config(['scramble.docs_token' => 'docs-secret']);
            foreach (['', '?token=', '?token=wrong', '?token[]=docs-secret'] as $query) {
                $this->get($url.$query)->assertForbidden();
            }
            $this->get($url, ['Authorization' => 'Bearer wrong'])->assertForbidden();
        }
    }

    public function test_api_docs_open_by_token_or_for_a_signed_in_user(): void
    {
        config(['scramble.docs_token' => 'docs-secret']);
        $this->get('/docs/api?token=docs-secret')->assertOk();
        $this->get('/docs/api.json', ['Authorization' => 'Bearer docs-secret'])->assertOk();

        config(['scramble.docs_token' => null]);
        $this->actingAs(User::factory()->create())->get('/docs/api.json')->assertOk();
    }

    public function test_api_rate_limit_comes_from_config(): void
    {
        config(['security.api.rate_limit_per_minute' => 2]);
        Sanctum::actingAs(User::factory()->create(), ['*']);

        $this->getJson('/api/v1/auth/me')->assertOk();
        $this->getJson('/api/v1/auth/me')->assertOk();
        $this->getJson('/api/v1/auth/me')->assertTooManyRequests();
    }
}
