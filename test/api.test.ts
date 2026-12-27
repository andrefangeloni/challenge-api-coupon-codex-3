import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { buildApp } from '../src/app.js';

const start = Date.parse('2030-01-01T12:00:00Z');

function api(t: TestContext, { persistent = false } = {}) {
  const dir = persistent ? mkdtempSync(join(tmpdir(), 'cupons-')) : undefined;
  const dbPath = dir ? join(dir, 'test.sqlite') : ':memory:';
  let now = start;
  const open = () => buildApp({ dbPath, now: () => now });
  let app = open();
  t.after(async () => {
    await app.close();
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  async function get<T = unknown>(url: string, status = 200) {
    const response = await app.inject({ method: 'GET', url });
    assert.equal(response.statusCode, status, response.body);
    return response.json<T>();
  }

  async function post(url: string, payload: object, status: number) {
    const response = await app.inject({ method: 'POST', url, payload });
    assert.equal(response.statusCode, status, `${url} ${JSON.stringify(payload)} → ${response.body}`);
    return response;
  }

  return {
    get,
    create(code: string, fields: Record<string, unknown> = {}, status = 201) {
      return post('/coupons', {
        code, type: 'fixed', value: 100, expiresAt: '2030-01-02T12:00:00Z',
        maxUses: 10, maxUsesPerUser: 5, ...fields,
      }, status);
    },
    redeem(codes: string[], fields: Record<string, unknown> = {}, status = 201) {
      return post('/redemptions', { userId: 'ana', codes, totalCents: 1000, ...fields }, status);
    },
    coupon(code: string) {
      return get<{ code: string; uses: number }>(`/coupons/${code}`);
    },
    advance(ms: number) {
      now += ms;
    },
    async reopen() {
      await app.close();
      app = open();
    },
  };
}

test('normaliza o código no cadastro, na consulta e no resgate e impede duplicatas', async (t) => {
  const { create, coupon, redeem } = api(t);
  await create('Loja_1-A');
  await create('LOJA_1-A', {}, 409);
  await redeem(['loja_1-a']);
  const saved = await coupon('Loja_1-a');
  assert.equal(saved.code, 'LOJA_1-A');
  assert.equal(saved.uses, 1);
});

test('rejeita cadastros com valor, tipo, código, limite ou validade inválidos', async (t) => {
  const { create } = api(t);
  for (const fields of [
    { code: ' ' }, { code: 'a'.repeat(65) }, { type: 'other' },
    { value: 0 }, { value: -10 }, { value: 1.5 }, { type: 'percentage', value: 101 },
    { maxUses: 0 }, { maxUsesPerUser: -1 }, { maxUsesPerUser: 1.5 },
    { expiresAt: 'inválido' }, { expiresAt: '2030-01-02T12:00:00' },
    { expiresAt: '2030-01-01T12:00:00Z' }, { expiresAt: '2029-12-31T23:59:59Z' },
    { expiresAt: '2030-02-30T12:00:00Z' }, { expiresAt: '2030-01-02T12:00:00.0001Z' },
  ]) {
    await create('TESTE', fields, 400);
  }
});

test('entrada inválida ou códigos repetidos no mesmo pedido não consomem usos', async (t) => {
  const { create, redeem, coupon } = api(t);
  await create('A');
  await redeem([], {}, 400);
  await redeem(['A', 'a'], {}, 400);
  for (const userId of ['', '   ', 'a\u0000b', '\ud800']) {
    await redeem(['A'], { userId }, 400);
  }
  for (const totalCents of [-1, 0.5, Number.MAX_SAFE_INTEGER + 1]) {
    await redeem(['A'], { totalCents }, 400);
  }
  assert.equal((await coupon('A')).uses, 0);
});

test('aceita até o milissegundo anterior à expiração e respeita o fuso horário', async (t) => {
  const { create, redeem, coupon, advance } = api(t);
  await create('BREVE', { expiresAt: '2030-01-01T09:00:01-03:00' });
  advance(999);
  await redeem(['BREVE']);
  advance(1);
  await redeem(['BREVE'], {}, 409);
  assert.equal((await coupon('BREVE')).uses, 1);
});

test('aplica o percentual antes dos fixos e arredonda meio centavo para cima em qualquer ordem', async (t) => {
  const { create, redeem, coupon } = api(t);
  await create('METADE', { type: 'percentage', value: 50 });
  await create('A', { value: 10 });
  await create('B', { value: 20 });
  for (const codes of [['METADE', 'A', 'B'], ['B', 'A', 'METADE']]) {
    const response = await redeem(codes, { totalCents: 101 });
    const result = response.json();
    assert.equal(result.totalCents, 101);
    assert.equal(result.discountCents, 81);
    assert.equal(result.finalCents, 20);
  }
  for (const code of ['A', 'B', 'METADE']) assert.equal((await coupon(code)).uses, 2);
});

test('limita o desconto ao total, inclusive com total zero, fixo excedente ou 100%', async (t) => {
  const { create, redeem } = api(t);
  await create('FIXO', { value: 200 });
  await create('TUDO', { type: 'percentage', value: 100 });
  for (const [code, totalCents] of [['FIXO', 0], ['FIXO', 50], ['TUDO', 999]] as const) {
    const result = (await redeem([code], { totalCents })).json();
    assert.equal(result.discountCents, totalCents);
    assert.equal(result.finalCents, 0);
  }
});

test('preserva a precisão de centavos no maior total inteiro seguro', async (t) => {
  const { create, redeem } = api(t);
  await create('P28', { type: 'percentage', value: 28 });
  const result = (await redeem(['P28'], { totalCents: Number.MAX_SAFE_INTEGER })).json();
  // 28% de 9.007.199.254.740.991 centavos é 2.522.015.791.327.477,48.
  assert.equal(result.discountCents, 2_522_015_791_327_477);
  assert.equal(result.finalCents, 6_485_183_463_413_514);
});

test('recusa dois percentuais ou cupom inexistente sem consumir parte do lote', async (t) => {
  const { create, redeem, coupon } = api(t);
  await create('F');
  await create('P1', { type: 'percentage', value: 10 });
  await create('P2', { type: 'percentage', value: 20 });
  await redeem(['P1', 'F', 'P2'], {}, 409);
  await redeem(['F', 'AUSENTE'], {}, 404);
  for (const code of ['P1', 'F', 'P2']) assert.equal((await coupon(code)).uses, 0);
});

test('mantém os limites individual e global após reabrir o banco e reverte o lote em falha', async (t) => {
  const { create, redeem, coupon, reopen } = api(t, { persistent: true });
  await create('DOIS', { maxUses: 2, maxUsesPerUser: 1 });
  await create('EXTRA', { maxUsesPerUser: 1 });
  await redeem(['DOIS']);
  await reopen();
  await redeem(['EXTRA', 'DOIS'], {}, 409);
  await redeem(['DOIS'], { userId: 'bia' });
  await redeem(['EXTRA', 'DOIS'], { userId: 'caio' }, 409);
  assert.equal((await coupon('DOIS')).uses, 2);
  assert.equal((await coupon('EXTRA')).uses, 0);
  await redeem(['EXTRA']);
  assert.equal((await coupon('EXTRA')).uses, 1);
});

test('o comprovante indicado por Location continua disponível depois de reabrir o banco', async (t) => {
  const { create, redeem, get, reopen } = api(t, { persistent: true });
  const created = await create('p10', { type: 'percentage', value: 10 });
  assert.equal(created.headers.location, '/coupons/P10');
  await create('MENOS5', { value: 500 });
  const result = await redeem(['menos5', 'p10'], { totalCents: 10000 });
  const receipt = result.json();
  assert.equal(result.headers.location, `/redemptions/${receipt.id}`);
  assert.deepEqual(receipt, {
    id: receipt.id, userId: 'ana', codes: ['MENOS5', 'P10'],
    totalCents: 10000, discountCents: 1500, finalCents: 8500,
    redeemedAt: new Date(start).toISOString(),
  });
  await reopen();
  assert.deepEqual(await get(result.headers.location), receipt);
  await get('/coupons/AUSENTE', 404);
  await get('/redemptions/9c8548e1-0a72-4c1e-b1a9-f073d77d43ab', 404);
});
