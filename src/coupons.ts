import { z } from 'zod';

export const codeSchema = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/, {
  message: 'Use de 1 a 64 letras ASCII, dígitos, hífens ou sublinhados.',
}).toUpperCase();

export const couponSchema = z.strictObject({
  code: codeSchema,
  type: z.enum(['percentage', 'fixed']),
  value: z.int().positive(),
  expiresAt: z.iso.datetime({ offset: true })
    .refine((iso) => !/\.\d{4}/.test(iso), 'Use no máximo três casas decimais nos segundos.')
    .transform(Date.parse)
    .pipe(z.int()),
  maxUses: z.int().positive(),
  maxUsesPerUser: z.int().positive(),
}).refine((c) => c.type !== 'percentage' || c.value <= 100, {
  path: ['value'],
  message: 'O percentual deve estar entre 1 e 100.',
});

export const redemptionSchema = z.strictObject({
  userId: z.string().trim().min(1).max(128)
    .refine((id) => !/[\p{Cc}\p{Cs}]/u.test(id), 'Identificador de usuário inválido.'),
  codes: z.array(codeSchema).min(1).max(100).refine(
    (codes) => new Set(codes).size === codes.length,
    'Há códigos repetidos no resgate.',
  ),
  totalCents: z.int().nonnegative(),
});

export type NewCoupon = z.infer<typeof couponSchema>;
export type Coupon = NewCoupon & { uses: number };
export type RedemptionInput = z.infer<typeof redemptionSchema>;

export class CouponError extends Error {
  constructor(
    readonly status: 400 | 404 | 409,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export function calculateDiscount(totalCents: number, coupons: Coupon[]) {
  let percentage = 0;
  let fixed = 0n;
  for (const coupon of coupons) {
    if (coupon.type === 'fixed') {
      fixed += BigInt(coupon.value);
    } else if (percentage > 0) {
      throw new CouponError(409, 'PERCENTAGE_CONFLICT', 'Use no máximo um cupom percentual.');
    } else {
      percentage = coupon.value;
    }
  }

  // O produto e a soma podem ultrapassar o intervalo seguro de Number.
  const total = BigInt(totalCents);
  const proportional = (total * BigInt(percentage) + 50n) / 100n;
  const discount = proportional + fixed;
  return Number(discount > total ? total : discount);
}
