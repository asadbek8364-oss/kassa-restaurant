<?php

namespace App\Http\Middleware;

use Closure;
use Illuminate\Http\Request;
use Symfony\Component\HttpFoundation\Response;

class SecureHeaders
{
    /**
     * @param  string|null  $csp  'strict' — the page has no inline scripts, so its policy is enforced
     */
    public function handle(Request $request, Closure $next, ?string $csp = null): Response
    {
        $response = $next($request);

        $response->headers->set('X-Content-Type-Options', 'nosniff');
        $response->headers->set('Referrer-Policy', 'strict-origin-when-cross-origin');
        $response->headers->set('X-Frame-Options', 'DENY');
        // Own pages need the camera (barcode scanner) and USB (receipt printer over WebUSB).
        $response->headers->set(
            'Permissions-Policy',
            'camera=(self), microphone=(), geolocation=(), payment=(), usb=(self), accelerometer=(), gyroscope=()'
        );

        // HSTS only over HTTPS in production to avoid locking out plain-HTTP dev.
        if ($request->secure() && app()->environment('production')) {
            $response->headers->set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
        }

        // CSP is rolled out in report-only mode first so violations can be
        // collected before enforcement (Inertia/Vite inline assets).
        if ($csp === 'strict') {
            $response->headers->set('Content-Security-Policy', $this->contentSecurityPolicy("'self'"));
        } else {
            $response->headers->set('Content-Security-Policy-Report-Only', $this->contentSecurityPolicy("'self' 'unsafe-inline' 'unsafe-eval'"));
        }

        return $response;
    }

    private function contentSecurityPolicy(string $scripts): string
    {
        $directives = [
            "default-src 'self'",
            "base-uri 'self'",
            "object-src 'none'",
            "frame-ancestors 'none'",
            "img-src 'self' data: blob:",
            "font-src 'self' data:",
            "style-src 'self' 'unsafe-inline'",
            "script-src {$scripts}",
            "connect-src 'self'",
        ];

        return implode('; ', $directives);
    }
}
