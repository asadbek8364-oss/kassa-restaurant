<?php

namespace App\Models\Kassa;

use App\Models\Restaurant\Concerns\SyncsFromOnline;
use App\Support\Kassa\StoreContext;
use App\Support\Restaurant\SyncGate;
use Illuminate\Database\Eloquent\Builder;
use Illuminate\Database\Eloquent\Model;

/**
 * Сотрудник. Продавец, администратор, официант, кассир и повар работают в одном магазине (ресторане, store_id),
 * владелец — во всех (store_id = NULL). В магазине видны его сотрудники и все владельцы.
 * Сотрудники ресторана приходят с онлайн-сервера (SyncsFromOnline); владельцы между серверами не передаются.
 */
class Employee extends Model
{
    use SyncsFromOnline;

    /**
     * owner — владелец, seller — продавец кассы, admin — администратор ресторана, waiter — официант,
     * cashier — кассир ресторана (навынос и приём оплаты), cook — повар.
     */
    public const ROLES = ['owner', 'seller', 'admin', 'waiter', 'cashier', 'cook'];

    protected $table = 'kassa_employees';

    protected $fillable = ['name', 'role', 'phone', 'pin', 'active', 'store_id'];

    protected $hidden = ['pin'];

    protected $casts = [
        'active' => 'boolean',
        'pin' => 'hashed',
        'store_id' => 'integer',
        'version' => 'integer',
        'synced_at' => 'datetime',
    ];

    public function syncFields(): array
    {
        return ['name', 'role', 'phone', 'pin', 'active'];
    }

    protected static function booted(): void
    {
        static::addGlobalScope('kassa_store', function (Builder $q) {
            $q->where(fn ($w) => $w->where('kassa_employees.store_id', app(StoreContext::class)->id())
                ->orWhereNull('kassa_employees.store_id'));
        });
        // Владелец — общий для всех магазинов; продавец без магазина попадает в текущий.
        static::saving(function (self $e) {
            if ($e->isOwner()) {
                $e->store_id = null;
            } elseif ($e->store_id === null) {
                $e->store_id = app(StoreContext::class)->id();
            }
        });
        // Новый PIN, другая роль или отключение закрывают прежние входы сотрудника на всех устройствах —
        // откуда бы ни пришла правка (касса, админка ресторана, синхронизация). Остаётся только вход,
        // с которого сотрудник сам меняет свои данные; правка при синхронизации закрывает все.
        static::updated(function (self $e) {
            if ($e->wasChanged(['pin', 'role']) || ($e->wasChanged('active') && ! $e->active)) {
                $current = SyncGate::applying() ? null : request()->attributes->get('kassa_token');
                $e->tokens()->when($current, fn ($q) => $q->whereKeyNot($current->id))->delete();
            }
        });
    }

    /**
     * Сотрудники, которые передаются между серверами. Владельцы видны в каждом магазине (kassa_store),
     * но у каждого сервера они свои: синхронизация не отдаёт, не находит и не меняет их.
     */
    public function scopeSyncable(Builder $q): void
    {
        $q->whereNotNull('kassa_employees.store_id')->where('kassa_employees.role', '!=', 'owner');
    }

    public function isOwner(): bool
    {
        return $this->role === 'owner';
    }

    /** Может ли сотрудник работать в этом магазине. */
    public function worksIn(Store $store): bool
    {
        return $this->isOwner() || $this->store_id === $store->id;
    }

    public function tokens()
    {
        return $this->hasMany(Token::class, 'employee_id');
    }
}
