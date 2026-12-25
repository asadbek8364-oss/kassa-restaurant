# Воркеры сайта ablazov.org

Здесь настройки пяти живых воркеров владельца. Для своей установки они не нужны: берите `kassa/wrangler.jsonc` и `restaurant/wrangler.jsonc`, как описано в [`worker/README.md`](../README.md).

Код из этой папки репозитория на живые воркеры **ещё не выкладывался**. Команд `npm run …` для них нет нарочно, чтобы рабочие данные нельзя было задеть случайно.

| Файл | Адрес | Секреты |
|---|---|---|
| `kassa.jsonc` | https://ablazov.org/projects/kassa/ | `INSTALL_SECRET` |
| `kassa-demo.jsonc` | https://ablazov.org/projects/demo/kassa/ | нет |
| `restaurant.jsonc` | https://ablazov.org/projects/restaurant/admin/ (и `/waiter/`, `/cashier/`, `/kitchen/`) | `INSTALL_SECRET`, `SYNC_TOKEN` |
| `restaurant-online.jsonc` | https://ablazov.org/database/restaurant/ | `SYNC_TOKEN`, тот же |
| `restaurant-demo.jsonc` | https://ablazov.org/projects/demo/restaurant/ | нет |

Имя воркера и имя базы D1 совпадают с именем файла. `INSTALL_SECRET` — прежнее имя кода мастера, новый код его понимает. Заданные секреты при выкладке сохраняются.

## Как выложить

Команды выполняются из папки `worker/`, по одному воркеру. Пример для кассы:

```bash
npm ci
npx wrangler login
npx wrangler d1 time-travel info DB -c ablazov/kassa.jsonc
npx wrangler d1 migrations apply DB --remote -c ablazov/kassa.jsonc
npx wrangler deploy -c ablazov/kassa.jsonc
```

Третья команда печатает метку базы (bookmark). Запишите её: по ней можно вернуть данные, какими они были до выкладки.

Порядок: `kassa-demo`, `kassa`, `restaurant-online`, `restaurant`. Миграции всегда раньше кода: без новых таблиц он не работает. Данные миграции не удаляют. На копиях прежних баз с тестовыми данными это проверено, на живых базах — нет.

После выкладки проверьте:

- вход прежним PIN, последние чеки и остатки;
- https://ablazov.org/database/restaurant/ показывает `"sync_token":"configured"`;
- в админке ресторана «Настройки» → «Сервер и синхронизация» → «Проверить связь».

## Как вернуть прежний код

```bash
npx wrangler rollback -c ablazov/kassa.jsonc
```

Базу возвращать не нужно: прежний код работает и с новыми таблицами (его тесты из PR #3 и PR #4 проходят на базе после миграций). Если всё же нужно вернуть и данные:

```bash
npx wrangler d1 time-travel restore DB -c ablazov/kassa.jsonc --bookmark ЗАПИСАННЫЙ_BOOKMARK
```

Всё, что пробито после записанной метки, при этом пропадёт.

## Демо ресторана

Сейчас по адресу демо открывается статическая демо-версия с руководством, похожая на папку `demo/`, а база `restaurant-demo` пустая. `restaurant-demo.jsonc` — другое демо: настоящий сервер со своей базой, но без руководства. Если адрес ведёт на воркер `restaurant-demo`, выкладка заменит одно другим, поэтому сначала решите, какое нужно. Перед первой выкладкой обязательно примените миграции: таблиц в этой базе ещё нет.

## Как адреса попадают на воркеры

Сайт обслуживает Vercel (проект `ablazov-redirect`). Правила `rewrites` в его `vercel.json` передают запрос воркеру с тем же путём, например `/projects/kassa/*` и `/api/kassa/*` — на `https://kassa.поддомен.workers.dev`. Воркер сам знает свой путь (`KASSA_BASE`, `BASE_PATH`), поэтому при обновлении кода правила менять не нужно.

Посетители приходят на воркер с адресов Vercel, а не со своих. Поэтому лимиты «по IP» (60 запросов в минуту к открытым адресам API, 5 к мастеру) для всех посетителей сайта общие.
