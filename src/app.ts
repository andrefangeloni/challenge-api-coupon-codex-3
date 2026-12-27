import Fastify from 'fastify';
import { z } from 'zod';
import { codeSchema, CouponError, couponSchema, redemptionSchema, type Coupon } from './coupons.js';
import { openStore } from './store.js';

type Options = {
  dbPath: string;
  now?: () => number;
  logger?: boolean;
};

const validation = { error: z.locales.ptBR().localeError };

function presentCoupon(coupon: Coupon) {
  return { ...coupon, expiresAt: new Date(coupon.expiresAt).toISOString() };
}

export function buildApp({ dbPath, now = Date.now, logger = false }: Options) {
  const app = Fastify({ logger });
  const store = openStore(dbPath, now);
  app.addHook('onClose', async () => store.close());

  app.setErrorHandler((error, request, reply) => {
    if (error instanceof CouponError) {
      return reply.code(error.status).send({ error: error.code, message: error.message });
    }
    if (error instanceof z.ZodError) {
      return reply.code(400).send({
        error: 'INVALID_INPUT',
        message: 'Dados inválidos.',
        issues: error.issues.map(({ path, message }) => ({ path, message })),
      });
    }
    if (error instanceof Error && 'errcode' in error && typeof error.errcode === 'number'
      && (error.errcode & 0xff) === 5) {
      // SQLITE_BUSY, inclusive os códigos estendidos.
      return reply.header('Retry-After', '1').code(503).send({
        error: 'DATABASE_BUSY', message: 'Banco ocupado. Tente novamente em instantes.',
      });
    }
    if (error instanceof Error && 'statusCode' in error && typeof error.statusCode === 'number'
      && error.statusCode >= 400 && error.statusCode < 500) {
      return reply.code(error.statusCode).send({ error: 'INVALID_REQUEST', message: error.message });
    }
    request.log.error({ err: error }, 'Erro interno');
    return reply.code(500).send({ error: 'INTERNAL_ERROR', message: 'Erro interno.' });
  });

  app.post('/coupons', async (request, reply) => {
    const coupon = store.createCoupon(couponSchema.parse(request.body, validation));
    return reply.code(201).header('Location', `/coupons/${coupon.code}`).send(presentCoupon(coupon));
  });

  app.get<{ Params: { code: string } }>('/coupons/:code', async (request) => {
    return presentCoupon(store.getCoupon(codeSchema.parse(request.params.code, validation)));
  });

  app.post('/redemptions', async (request, reply) => {
    const receipt = store.redeem(redemptionSchema.parse(request.body, validation));
    return reply.code(201).header('Location', `/redemptions/${receipt.id}`).send(receipt);
  });

  app.get<{ Params: { id: string } }>('/redemptions/:id', async (request) => {
    return store.getReceipt(z.uuid().parse(request.params.id, validation));
  });

  return app;
}
