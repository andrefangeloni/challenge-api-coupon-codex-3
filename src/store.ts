import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import {
  calculateDiscount, CouponError, type Coupon, type NewCoupon, type RedemptionInput,
} from './coupons.js';

const schema = `
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS coupons (
    code TEXT PRIMARY KEY,
    type TEXT NOT NULL CHECK (type IN ('fixed', 'percentage')),
    value INTEGER NOT NULL CHECK (value > 0 AND (type <> 'percentage' OR value <= 100)),
    expiresAt INTEGER NOT NULL,
    maxUses INTEGER NOT NULL CHECK (maxUses > 0),
    maxUsesPerUser INTEGER NOT NULL CHECK (maxUsesPerUser > 0),
    uses INTEGER NOT NULL DEFAULT 0 CHECK (uses BETWEEN 0 AND maxUses)
  ) STRICT;

  CREATE TABLE IF NOT EXISTS user_uses (
    code TEXT NOT NULL REFERENCES coupons(code),
    userId TEXT NOT NULL,
    uses INTEGER NOT NULL CHECK (uses > 0),
    PRIMARY KEY (code, userId)
  ) STRICT;

  CREATE TABLE IF NOT EXISTS redemptions (
    id TEXT PRIMARY KEY,
    userId TEXT NOT NULL,
    codes TEXT NOT NULL CHECK (json_valid(codes)),
    totalCents INTEGER NOT NULL CHECK (totalCents >= 0),
    discountCents INTEGER NOT NULL CHECK (discountCents BETWEEN 0 AND totalCents),
    redeemedAt INTEGER NOT NULL
  ) STRICT;
`;

type ReceiptRow = {
  id: string;
  userId: string;
  codes: string;
  totalCents: number;
  discountCents: number;
  redeemedAt: number;
};

export function openStore(dbPath: string, now: () => number) {
  const db = new DatabaseSync(dbPath, { timeout: 5_000 });
  try {
    db.exec(schema);
  } catch (error) {
    db.close();
    throw error;
  }

  const insertCoupon = db.prepare(`
    INSERT INTO coupons (code, type, value, expiresAt, maxUses, maxUsesPerUser)
    VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (code) DO NOTHING
  `);
  const findCoupon = db.prepare('SELECT * FROM coupons WHERE code = ?');
  const takeUse = db.prepare(`
    UPDATE coupons SET uses = uses + 1 WHERE code = ? AND uses < maxUses
  `);
  const takeUserUse = db.prepare(`
    INSERT INTO user_uses (code, userId, uses) VALUES (?, ?, 1)
    ON CONFLICT (code, userId) DO UPDATE SET uses = uses + 1 WHERE uses < ?
  `);
  const insertReceipt = db.prepare(`
    INSERT INTO redemptions (id, userId, codes, totalCents, discountCents, redeemedAt)
    VALUES (?, ?, ?, ?, ?, ?)
  `);
  const findReceipt = db.prepare('SELECT * FROM redemptions WHERE id = ?');

  function createCoupon(c: NewCoupon): Coupon {
    if (c.expiresAt <= now()) {
      throw new CouponError(400, 'INVALID_EXPIRATION', 'A validade deve ser futura.');
    }
    const result = insertCoupon.run(c.code, c.type, c.value, c.expiresAt, c.maxUses, c.maxUsesPerUser);
    if (!result.changes) {
      throw new CouponError(409, 'COUPON_EXISTS', 'Já existe um cupom com esse código.');
    }
    return { ...c, uses: 0 };
  }

  function getCoupon(code: string): Coupon {
    const row = findCoupon.get(code) as Coupon | undefined;
    if (!row) {
      throw new CouponError(404, 'COUPON_NOT_FOUND', `Cupom ${code} não encontrado.`);
    }
    return row;
  }

  function getReceipt(id: string) {
    const row = findReceipt.get(id) as ReceiptRow | undefined;
    if (!row) {
      throw new CouponError(404, 'REDEMPTION_NOT_FOUND', 'Resgate não encontrado.');
    }
    return {
      ...row,
      codes: JSON.parse(row.codes) as string[],
      finalCents: row.totalCents - row.discountCents,
      redeemedAt: new Date(row.redeemedAt).toISOString(),
    };
  }

  function redeem({ codes, userId, totalCents }: RedemptionInput) {
    // Reserva a escrita antes das leituras, inclusive entre processos distintos.
    db.exec('BEGIN IMMEDIATE');
    try {
      const redeemedAt = now();
      const coupons = codes.map(getCoupon);
      const discountCents = calculateDiscount(totalCents, coupons);
      for (const { code, expiresAt, maxUsesPerUser } of coupons) {
        if (expiresAt <= redeemedAt) {
          throw new CouponError(409, 'COUPON_EXPIRED', `Cupom ${code} expirado.`);
        }
        if (!takeUse.run(code).changes) {
          throw new CouponError(409, 'COUPON_EXHAUSTED', `Cupom ${code} esgotado.`);
        }
        if (!takeUserUse.run(code, userId, maxUsesPerUser).changes) {
          throw new CouponError(409, 'USER_LIMIT_REACHED', `Limite do usuário atingido para ${code}.`);
        }
      }

      const id = randomUUID();
      insertReceipt.run(id, userId, JSON.stringify(codes), totalCents, discountCents, redeemedAt);
      const receipt = getReceipt(id);
      db.exec('COMMIT');
      return receipt;
    } catch (error) {
      if (db.isTransaction) db.exec('ROLLBACK');
      throw error;
    }
  }

  return { createCoupon, getCoupon, redeem, getReceipt, close: () => db.close() };
}
