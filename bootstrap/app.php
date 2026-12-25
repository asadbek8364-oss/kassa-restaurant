<?php

use App\Http\Middleware\AuthenticateKassa;
use App\Http\Middleware\AuthenticateRestaurantSync;
use App\Http\Middleware\EnforceAbsoluteSessionLifetime;
use App\Http\Middleware\EnsureActiveCashierShift;
use App\Http\Middleware\EnsureBotGuard;
use App\Http\Middleware\EnsureKassaApp;
use App\Http\Middleware\EnsureKassaOwner;
use App\Http\Middleware\EnsureNotInstalled;
use App\Http\Middleware\EnsurePublicRegistrationEnabled;
use App\Http\Middleware\EnsureRecentPasswordConfirmation;
use App\Http\Middleware\HandleInertiaRequests;
use App\Http\Middleware\SecureHeaders;
use App\Http\Middleware\SetLocale;
use Illuminate\Auth\AuthenticationException;
use Illuminate\Foundation\Application;
use Illuminate\Foundation\Configuration\Exceptions;
use Illuminate\Foundation\Configuration\Middleware;
use Illuminate\Http\Exceptions\HttpResponseException;
use Illuminate\Http\Middleware\AddLinkHeadersForPreloadedAssets;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Route;
use Illuminate\Validation\ValidationException;
use Inertia\Inertia;
use Laravel\Sanctum\Exceptions\MissingAbilityException;
use Laravel\Sanctum\Http\Middleware\CheckAbilities;
use Spatie\Permission\Exceptions\UnauthorizedException;
use Spatie\Permission\Middleware\PermissionMiddleware;
use Spatie\Permission\Middleware\RoleMiddleware;
use Spatie\Permission\Middleware\RoleOrPermissionMiddleware;
use Symfony\Component\HttpFoundation\Response;
use Symfony\Component\HttpKernel\Exception\HttpExceptionInterface;

return Application::configure(basePath: dirname(__DIR__))
    ->withRouting(
        web: __DIR__.'/../routes/web.php',
        api: __DIR__.'/../routes/api.php',
        commands: __DIR__.'/../routes/console.php',
        health: '/up',
        // Ресторан: страницы приложений /admin, /waiter, /kitchen с манифестами PWA и service worker.
        // Без группы web — страницам не нужны сессия и cookie, вход по токену. Токен хранится в браузере, а скрипты
        // только из своих файлов, поэтому политика содержимого (CSP) здесь включена, а не в режиме отчёта.
        then: function () {
            Route::middleware(SecureHeaders::class.':strict')->group(__DIR__.'/../routes/restaurant.php');
        },
    )
    ->withMiddleware(function (Middleware $middleware) {
        $middleware->web(append: [
            SetLocale::class,
            SecureHeaders::class,
            EnforceAbsoluteSessionLifetime::class,
            HandleInertiaRequests::class,
            AddLinkHeadersForPreloadedAssets::class,
        ]);

        $middleware->alias([
            'role' => RoleMiddleware::class,
            'permission' => PermissionMiddleware::class,
            'role_or_permission' => RoleOrPermissionMiddleware::class,
            'active_shift' => EnsureActiveCashierShift::class,
            'registration.enabled' => EnsurePublicRegistrationEnabled::class,
            'bot.guard' => EnsureBotGuard::class,
            'setup.notinstalled' => EnsureNotInstalled::class,
            'step_up' => EnsureRecentPasswordConfirmation::class,
            'abilities' => CheckAbilities::class,
            'kassa.auth' => AuthenticateKassa::class,
            'kassa.owner' => EnsureKassaOwner::class,
            'kassa.app' => EnsureKassaApp::class,
            'restaurant.sync' => AuthenticateRestaurantSync::class,
        ]);
    })
    ->withExceptions(function (Exceptions $exceptions) {
        $exceptions->render(function (Throwable $exception, Request $request) {
            // HttpResponseException already carries a ready response; Laravel returns it as is.
            if ($exception instanceof ValidationException || $exception instanceof HttpResponseException) {
                return null;
            }

            // Authenticated token lacks a required ability → 403, not 401/500.
            if ($exception instanceof MissingAbilityException) {
                return response()->json([
                    'message' => $exception->getMessage() ?: 'Missing required ability.',
                ], Response::HTTP_FORBIDDEN);
            }

            // Session expired / not logged in → redirect to login (bukan 500)
            // But for JSON/API requests, return 401 JSON instead.
            if ($exception instanceof AuthenticationException) {
                if ($request->expectsJson() || $request->is('api/*')) {
                    return response()->json([
                        'message' => 'Unauthenticated.',
                    ], Response::HTTP_UNAUTHORIZED);
                }

                return redirect()->guest(route('login'));
            }

            $status = match (true) {
                $exception instanceof UnauthorizedException => Response::HTTP_FORBIDDEN,
                $exception instanceof HttpExceptionInterface => $exception->getStatusCode(),
                default => Response::HTTP_INTERNAL_SERVER_ERROR,
            };

            if ($request->expectsJson() || $request->is('api/*')) {
                $message = match (true) {
                    $exception instanceof UnauthorizedException => __('Anda tidak memiliki izin untuk mengakses halaman tersebut.'),
                    // An unexpected failure: its text may hold SQL, file paths or data. It is in the log.
                    ! $exception instanceof HttpExceptionInterface && ! config('app.debug') => $request->is('api/kassa/*', 'api/restaurant/*')
                        ? 'Ошибка сервера. Попробуйте ещё раз.'
                        : 'Server Error',
                    default => $exception->getMessage() ?: Response::$statusTexts[$status] ?? 'Server Error',
                };

                return response()->json([
                    'message' => $message,
                ], $status);
            }

            if (! in_array($status, [
                Response::HTTP_UNAUTHORIZED,
                Response::HTTP_FORBIDDEN,
                Response::HTTP_NOT_FOUND,
                419,
                Response::HTTP_TOO_MANY_REQUESTS,
                Response::HTTP_INTERNAL_SERVER_ERROR,
                Response::HTTP_SERVICE_UNAVAILABLE,
            ], true)) {
                return null;
            }

            // Custom error page only when APP_DEBUG=false; debug mode keeps Laravel's
            // default error screen so the real message/trace stays visible.
            if (config('app.debug')) {
                return null;
            }

            return Inertia::render('Error', [
                'status' => $status,
                'homeUrl' => $request->user() ? route('dashboard') : url('/'),
                'homeLabel' => $request->user() ? __('Kembali ke Dashboard') : __('Kembali ke Beranda'),
            ])->toResponse($request)->setStatusCode($status);
        });
    })->create();
