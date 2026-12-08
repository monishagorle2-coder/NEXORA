import { Router, type RequestHandler } from 'express';
import type { InteractiveTransactionRunner } from '@nexora/db';
import { z } from 'zod';
import { AppError } from '../middleware/errorHandler';
import { requireAuthContext, type AuthenticatedRequest } from '../middleware/auth';
import {
  addCartItem,
  clearCart,
  getCart,
  MAX_CART_ITEM_QUANTITY,
  removeCartItem,
  updateCartItemQuantity,
} from '../services/cart.service';

const addItemBodySchema = z.object({
  variantId: z.string().uuid(),
  quantity: z.number().int().min(1).max(MAX_CART_ITEM_QUANTITY),
});

const updateItemBodySchema = z.object({
  quantity: z.number().int().min(1).max(MAX_CART_ITEM_QUANTITY),
});

export interface CartRouterOptions {
  authenticate: RequestHandler;
  txClient?: InteractiveTransactionRunner;
}

export function createCartRouter(options: CartRouterOptions): Router {
  const router = Router();
  const txOpts = options.txClient ? { client: options.txClient } : undefined;

  router.use('/cart', options.authenticate);

  router.get('/cart', async (req: AuthenticatedRequest, res, next) => {
    try {
      const { userId } = requireAuthContext(req);
      const cart = await getCart(userId, txOpts);
      res.status(200).json({ data: cart });
    } catch (error) {
      next(error);
    }
  });

  router.post('/cart/items', async (req: AuthenticatedRequest, res, next) => {
    try {
      const { userId } = requireAuthContext(req);
      const parsed = addItemBodySchema.safeParse(req.body);
      if (!parsed.success) {
        throw new AppError(400, 'INVALID_CART_INPUT', 'Valid variantId and positive quantity are required');
      }
      const cart = await addCartItem(
        {
          actorUserId: userId,
          variantId: parsed.data.variantId,
          quantity: parsed.data.quantity,
        },
        txOpts
      );
      res.status(200).json({ data: cart });
    } catch (error) {
      next(error);
    }
  });

  router.patch('/cart/items/:itemId', async (req: AuthenticatedRequest, res, next) => {
    try {
      const { userId } = requireAuthContext(req);
      const parsed = updateItemBodySchema.safeParse(req.body);
      if (!parsed.success) {
        throw new AppError(400, 'INVALID_CART_INPUT', 'Valid positive quantity is required');
      }
      const itemId = String(req.params.itemId ?? '');
      const cart = await updateCartItemQuantity(
        {
          actorUserId: userId,
          cartItemId: itemId,
          quantity: parsed.data.quantity,
        },
        txOpts
      );
      res.status(200).json({ data: cart });
    } catch (error) {
      next(error);
    }
  });

  router.delete('/cart/items/:itemId', async (req: AuthenticatedRequest, res, next) => {
    try {
      const { userId } = requireAuthContext(req);
      const itemId = String(req.params.itemId ?? '');
      const cart = await removeCartItem(
        {
          actorUserId: userId,
          cartItemId: itemId,
        },
        txOpts
      );
      res.status(200).json({ data: cart });
    } catch (error) {
      next(error);
    }
  });

  router.delete('/cart', async (req: AuthenticatedRequest, res, next) => {
    try {
      const { userId } = requireAuthContext(req);
      const cart = await clearCart(userId, txOpts);
      res.status(200).json({ data: cart });
    } catch (error) {
      next(error);
    }
  });

  return router;
}
