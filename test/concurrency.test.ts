import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Worker } from 'node:worker_threads';
import { buildApp } from '../src/app.js';

for (const scenario of [
  {
    title: 'apenas um de dois usuários consegue resgatar o último uso disponível',
    users: ['ana', 'bia'],
    maxUses: 1,
    conflict: 'COUPON_EXHAUSTED',
  },
  {
    title: 'resgates simultâneos do mesmo usuário respeitam o limite individual',
    users: ['ana', 'ana'],
    maxUses: 2,
    conflict: 'USER_LIMIT_REACHED',
  },
]) {
  test(scenario.title, async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'cupons-'));
    const dbPath = join(dir, 'test.sqlite');
    const app = buildApp({ dbPath });
    const workers: Worker[] = [];
    t.after(async () => {
      await Promise.all(workers.map((worker) => worker.terminate()));
      await app.close();
      rmSync(dir, { recursive: true, force: true });
    });

    const created = await app.inject({
      method: 'POST',
      url: '/coupons',
      payload: {
        code: 'ULTIMO',
        type: 'fixed',
        value: 100,
        expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
        maxUses: scenario.maxUses,
        maxUsesPerUser: 1,
      },
    });
    assert.equal(created.statusCode, 201, created.body);

    const gate = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT));
    const responses = await Promise.all(scenario.users.map(async (userId) => {
      const worker = new Worker(new URL('./helpers/redeem.js', import.meta.url), {
        workerData: { dbPath, userId, gate },
      });
      workers.push(worker);
      const [result] = await once(worker, 'message');
      return result as { statusCode: number; error?: string };
    }));

    assert.deepEqual(responses.map((r) => r.statusCode).sort(), [201, 409]);
    assert.equal(responses.find((r) => r.statusCode === 409)?.error, scenario.conflict);

    const coupon = await app.inject({ method: 'GET', url: '/coupons/ULTIMO' });
    assert.equal(coupon.statusCode, 200, coupon.body);
    assert.equal(coupon.json().uses, 1);
  });
}
