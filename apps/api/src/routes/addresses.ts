import { Router, type RequestHandler } from 'express';
import type { InteractiveTransactionRunner } from '@nexora/db';
import { AppError } from '../middleware/errorHandler';
import { requireAuthContext, type AuthenticatedRequest } from '../middleware/auth';
import {
  createUserAddress,
  deleteUserAddress,
  listUserAddresses,
  updateUserAddress,
} from '../services/address.service';

export interface AddressesRouterOptions {
  authenticate: RequestHandler;
  txClient?: InteractiveTransactionRunner;
}

export function createAddressesRouter(options: AddressesRouterOptions): Router {
  const router = Router();
  const txOpts = options.txClient ? { client: options.txClient } : undefined;

  router.use('/addresses', options.authenticate);

  router.get('/addresses', async (req: AuthenticatedRequest, res, next) => {
    try {
      const { userId } = requireAuthContext(req);
      const addresses = await listUserAddresses(userId, txOpts);
      res.status(200).json({ data: addresses });
    } catch (error) {
      next(error);
    }
  });

  router.post('/addresses', async (req: AuthenticatedRequest, res, next) => {
    try {
      const { userId } = requireAuthContext(req);
      const body = req.body;
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        throw new AppError(400, 'INVALID_ADDRESS_INPUT', 'Invalid address payload');
      }
      const address = await createUserAddress(
        {
          ...(body as Record<string, unknown>),
          actorUserId: userId,
        } as Parameters<typeof createUserAddress>[0],
        txOpts
      );
      res.status(201).json({ data: address });
    } catch (error) {
      next(error);
    }
  });

  router.patch('/addresses/:addressId', async (req: AuthenticatedRequest, res, next) => {
    try {
      const { userId } = requireAuthContext(req);
      const body = req.body;
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        throw new AppError(400, 'INVALID_ADDRESS_INPUT', 'Invalid address update payload');
      }
      const addressId = String(req.params.addressId ?? '');
      const address = await updateUserAddress(
        {
          ...(body as Record<string, unknown>),
          actorUserId: userId,
          addressId,
        } as Parameters<typeof updateUserAddress>[0],
        txOpts
      );
      res.status(200).json({ data: address });
    } catch (error) {
      next(error);
    }
  });

  router.delete('/addresses/:addressId', async (req: AuthenticatedRequest, res, next) => {
    try {
      const { userId } = requireAuthContext(req);
      const addressId = String(req.params.addressId ?? '');
      const result = await deleteUserAddress({ actorUserId: userId, addressId }, txOpts);
      res.status(200).json({ data: result });
    } catch (error) {
      next(error);
    }
  });

  return router;
}
