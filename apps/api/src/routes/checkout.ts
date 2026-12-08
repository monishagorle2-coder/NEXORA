import { Router, type RequestHandler } from 'express';
import type { InteractiveTransactionRunner } from '@nexora/db';
import { z } from 'zod';
import type { AppEnv } from '../config/env';
import { AppError } from '../middleware/errorHandler';
import { requireAuthContext, type AuthenticatedRequest } from '../middleware/auth';
import {
  cancelPendingOrder,
  checkoutFromCart,
  getUserOrder,
  listUserOrders,
  type PricingPolicy,
} from '../services/checkout.service';

const checkoutBodySchema = z.object({
  addressId: z.string().uuid(),
  idempotencyKey: z.string().trim().min(1).max(255).optional(),
  reservationTtlSeconds: z.number().int().min(60).max(1800).optional(),
});

export interface CheckoutRouterOptions {
  authenticate: RequestHandler;
  env?: Pick<AppEnv, 'TAX_RATE_BPS' | 'FLAT_SHIPPING_PAISE' | 'FREE_SHIPPING_THRESHOLD_PAISE'>;
  txClient?: InteractiveTransactionRunner;
}

export function createCheckoutRouter(options: CheckoutRouterOptions): Router {
  const router = Router();
  const txOpts = options.txClient ? { client: options.txClient } : undefined;
  const pricing: PricingPolicy | undefined = options.env
    ? {
        taxRateBps: options.env.TAX_RATE_BPS,
        flatShippingPaise: options.env.FLAT_SHIPPING_PAISE,
        freeShippingThresholdPaise: options.env.FREE_SHIPPING_THRESHOLD_PAISE,
      }
    : undefined;

  router.use('/checkout', options.authenticate);
  router.use('/orders', options.authenticate);

  router.post('/checkout', async (req: AuthenticatedRequest, res, next) => {
    try {
      const { userId } = requireAuthContext(req);
      const parsed = checkoutBodySchema.safeParse(req.body);
      if (!parsed.success) {
        throw new AppError(400, 'INVALID_CHECKOUT_INPUT', 'Valid delivery addressId is required');
      }

      const idempotencyHeader =
        typeof req.headers['idempotency-key'] === 'string'
          ? req.headers['idempotency-key'].trim()
          : undefined;
      const key = parsed.data.idempotencyKey ?? (idempotencyHeader || undefined);

      const order = await checkoutFromCart(
        {
          actorUserId: userId,
          addressId: parsed.data.addressId,
          reservationTtlSeconds: parsed.data.reservationTtlSeconds,
          pricing,
          idempotency: key ? { key } : undefined,
        },
        txOpts
      );

      res.status(order.replayed ? 200 : 201).json({ data: order });
    } catch (error) {
      next(error);
    }
  });

  router.get('/orders', async (req: AuthenticatedRequest, res, next) => {
    try {
      const { userId } = requireAuthContext(req);
      const orders = await listUserOrders(userId, txOpts);
      res.status(200).json({ data: orders });
    } catch (error) {
      next(error);
    }
  });

  router.get('/orders/:orderId', async (req: AuthenticatedRequest, res, next) => {
    try {
      const { userId } = requireAuthContext(req);
      const orderId = String(req.params.orderId ?? '');
      const order = await getUserOrder({ actorUserId: userId, orderId }, txOpts);
      res.status(200).json({ data: order });
    } catch (error) {
      next(error);
    }
  });

  router.post('/orders/:orderId/cancel', async (req: AuthenticatedRequest, res, next) => {
    try {
      const { userId } = requireAuthContext(req);
      const orderId = String(req.params.orderId ?? '');
      const order = await cancelPendingOrder({ actorUserId: userId, orderId }, txOpts);
      res.status(200).json({ data: order });
    } catch (error) {
      next(error);
    }
  });

  return router;
}
