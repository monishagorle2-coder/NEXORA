import { Router, type RequestHandler } from 'express';
import type { InteractiveTransactionRunner } from '@nexora/db';
import { AppError } from '../middleware/errorHandler';
import { requireAuthContext, requireRole, type AuthenticatedRequest } from '../middleware/auth';
import {
  createAdminCategory,
  createAdminProduct,
  getAdminOrderDetail,
  listAdminOrders,
  recordAdminStockReceipt,
  updateAdminOrderStatus,
  updateAdminProductStatus,
} from '../services/admin.service';

export interface AdminRouterOptions {
  authenticate: RequestHandler;
  txClient?: InteractiveTransactionRunner;
}

export function createAdminRouter(options: AdminRouterOptions): Router {
  const router = Router();
  const txOpts = options.txClient ? { client: options.txClient } : undefined;
  const requireAdmin = requireRole('ADMIN');

  router.use('/admin', options.authenticate, requireAdmin);

  router.post('/admin/categories', async (req: AuthenticatedRequest, res, next) => {
    try {
      const { userId } = requireAuthContext(req);
      const body = req.body;
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        throw new AppError(400, 'INVALID_ADMIN_INPUT', 'Invalid category payload');
      }
      const category = await createAdminCategory(
        {
          ...(body as Record<string, unknown>),
          actorUserId: userId,
        } as Parameters<typeof createAdminCategory>[0],
        txOpts
      );
      res.status(201).json({ data: category });
    } catch (error) {
      next(error);
    }
  });

  router.post('/admin/products', async (req: AuthenticatedRequest, res, next) => {
    try {
      const { userId } = requireAuthContext(req);
      const body = req.body;
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        throw new AppError(400, 'INVALID_ADMIN_INPUT', 'Invalid product payload');
      }
      const product = await createAdminProduct(
        {
          ...(body as Record<string, unknown>),
          actorUserId: userId,
        } as Parameters<typeof createAdminProduct>[0],
        txOpts
      );
      res.status(201).json({ data: product });
    } catch (error) {
      next(error);
    }
  });

  router.patch('/admin/products/:id/status', async (req: AuthenticatedRequest, res, next) => {
    try {
      const { userId } = requireAuthContext(req);
      const body = (req.body ?? {}) as Record<string, unknown>;
      const product = await updateAdminProductStatus(
        {
          actorUserId: userId,
          productId: String(req.params.id ?? ''),
          status: body.status as 'DRAFT' | 'ACTIVE' | 'ARCHIVED',
        },
        txOpts
      );
      res.status(200).json({ data: product });
    } catch (error) {
      next(error);
    }
  });

  router.post(
    '/admin/inventory/:variantId/receipt',
    async (req: AuthenticatedRequest, res, next) => {
      try {
        const { userId } = requireAuthContext(req);
        const body = (req.body ?? {}) as Record<string, unknown>;
        const result = await recordAdminStockReceipt(
          {
            actorUserId: userId,
            variantId: String(req.params.variantId ?? ''),
            quantity: body.quantity as number,
            note: typeof body.note === 'string' ? body.note : undefined,
          },
          txOpts
        );
        res.status(201).json({ data: result });
      } catch (error) {
        next(error);
      }
    }
  );

  router.get('/admin/orders', async (req, res, next) => {
    try {
      const result = await listAdminOrders(
        {
          status: req.query.status,
          page: req.query.page,
          limit: req.query.limit,
        },
        txOpts
      );
      res.status(200).json({ data: result });
    } catch (error) {
      next(error);
    }
  });

  router.get('/admin/orders/:orderId', async (req, res, next) => {
    try {
      const orderId = String(req.params.orderId ?? '');
      const order = await getAdminOrderDetail(orderId, txOpts);
      res.status(200).json({ data: order });
    } catch (error) {
      next(error);
    }
  });

  router.patch('/admin/orders/:orderId/status', async (req: AuthenticatedRequest, res, next) => {
    try {
      const { userId } = requireAuthContext(req);
      const body = (req.body ?? {}) as Record<string, unknown>;
      const updated = await updateAdminOrderStatus(
        {
          actorUserId: userId,
          orderId: String(req.params.orderId ?? ''),
          status: body.status as 'PROCESSING' | 'SHIPPED' | 'DELIVERED' | 'CANCELLED',
          note: typeof body.note === 'string' ? body.note : undefined,
        },
        txOpts
      );
      res.status(200).json({ data: updated });
    } catch (error) {
      next(error);
    }
  });

  return router;
}
