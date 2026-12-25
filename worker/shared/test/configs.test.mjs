// Настройки воркеров: каждая собирается (wrangler deploy --dry-run — без сети и без аккаунта), а настройки для
// новой установки не пересекаются с рабочими воркерами владельца из папки ablazov/.
//   cd worker && node --test shared/test/configs.test.mjs

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const WORKER = join(dirname(fileURLToPath(import.meta.url)), '..', '..'); // папка worker/
process.env.WRANGLER_SEND_METRICS = 'false';
const { unstable_readConfig: readConfig } = await import('wrangler');

const INSTALL = ['kassa/wrangler.jsonc', 'restaurant/wrangler.jsonc', 'restaurant/wrangler.online.jsonc'];
const OWNER = readdirSync(join(WORKER, 'ablazov')).filter((f) => f.endsWith('.jsonc')).map((f) => `ablazov/${f}`);
const configs = new Map([...INSTALL, ...OWNER].map((file) => [file, readConfig({ config: join(WORKER, file) })]));

describe('сборка каждого воркера', { concurrency: 2 }, () => {
  for (const file of configs.keys()) {
    test(file, async () => {
      const out = mkdtempSync(join(tmpdir(), 'worker-build-'));
      try {
        await promisify(execFile)(join(WORKER, 'node_modules', '.bin', 'wrangler'), ['deploy', '--dry-run', '--outdir', out, '-c', file], {
          cwd: WORKER, env: { ...process.env, CI: 'true' },
        });
        assert.ok(readdirSync(out).some((f) => f.endsWith('.js')));
      } finally {
        rmSync(out, { recursive: true, force: true });
      }
    });
  }
});

test('новая установка не заденет рабочие воркеры и базы владельца', () => {
  assert.equal(OWNER.length, 5);
  for (const file of INSTALL) {
    const c = configs.get(file);
    const [db] = c.d1_databases;
    // база ищется по имени в аккаунте того, кто ставит; id, аккаунта и адресов в настройках нет
    assert.deepEqual([db.database_id, c.account_id, c.routes, c.route], [undefined, undefined, undefined, undefined], file);
    assert.equal(db.database_name, c.name, file);
  }
  const all = [...configs.values()];
  const unique = (list) => assert.deepEqual(list.filter((x, i) => list.indexOf(x) !== i), []);
  unique(all.map((c) => c.name));
  unique(all.map((c) => c.d1_databases[0].database_name));
  unique(all.flatMap((c) => c.ratelimits.map((l) => l.namespace_id))); // один номер — общий счётчик на весь аккаунт
});

test('секретов в настройках нет', () => {
  for (const [file, c] of configs) {
    for (const secret of ['KASSA_SETUP_CODE', 'INSTALL_SECRET', 'SYNC_TOKEN']) assert.equal(c.vars[secret], undefined, `${file}: ${secret}`);
  }
});
