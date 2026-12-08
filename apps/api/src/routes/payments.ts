import { Router, type RequestHandler } from 'express';
import type { InteractiveTransactionRunner } from '@nexora/db';
import { z } from 'zod';
import { AppError } from '../middleware/errorHandler';
import { requireAuthContext, type AuthenticatedRequest } from '../middleware/auth';
import {
  createRazorpayPaymentOrder,
  processRazorpayWebhook,
  verifyAndConfirmRazorpayPayment,
} from '../services/payment.service';
import type { RazorpayGateway } from '../services/razorpay.client';

const createPaymentOrderBodySchema = z.object({
  orderId: z.string().uuid(),
});

const verifyPaymentBodySchema = z.object({
  orderId: z.string().uuid(),
  paymentId: z.string().uuid(),
  razorpayOrderId: z.string().trim().min(1).max(120),
  razorpayPaymentId: z.string().trim().min(1).max(120),
  razorpaySignature: z.string().trim().min(1).max(256),
});

export interface PaymentsRouterOptions {
  authenticate: RequestHandler;
  getGateway: () => RazorpayGateway;
  getKeySecret: () => string;
  getWebhookSecret: () => string;
  txClient?: InteractiveTransactionRunner;
}

export function createPaymentsRouter(options: PaymentsRouterOptions): Router {
  const router = Router();
  const txOpts = options.txClient ? { client: options.txClient } : undefined;

  router.post(
    '/payments/razorpay/order',
    options.authenticate,
    async (req: AuthenticatedRequest, res, next) => {
      try {
        const { userId } = requireAuthContext(req);
        const parsed = createPaymentOrderBodySchema.safeParse(req.body);
        if (!parsed.success) {
          throw new AppError(400, 'INVALID_PAYMENT_INPUT', 'Valid orderId is required');
        }

        const gateway = options.getGateway();
        const result = await createRazorpayPaymentOrder(
          {
            actorUserId: userId,
            orderId: parsed.data.orderId,
            gateway,
          },
          txOpts
        );
        res.status(result.replayed ? 200 : 201).json({ data: result });
      } catch (error) {
        next(error);
      }
    }
  );

  router.post(
    '/payments/razorpay/verify',
    options.authenticate,
    async (req: AuthenticatedRequest, res, next) => {
      try {
        const { userId } = requireAuthContext(req);
        const parsed = verifyPaymentBodySchema.safeParse(req.body);
        if (!parsed.success) {
          throw new AppError(400, 'INVALID_PAYMENT_INPUT', 'Invalid payment verification body');
        }

        const keySecret = options.getKeySecret();
        const result = await verifyAndConfirmRazorpayPayment(
          {
            actorUserId: userId,
            orderId: parsed.data.orderId,
            paymentId: parsed.data.paymentId,
            razorpayOrderId: parsed.data.razorpayOrderId,
            razorpayPaymentId: parsed.data.razorpayPaymentId,
            razorpaySignature: parsed.data.razorpaySignature,
            keySecret,
          },
          txOpts
        );
        res.status(200).json({ data: result });
      } catch (error) {
        next(error);
      }
    }
  );

  router.post('/webhooks/razorpay', async (req: AuthenticatedRequest, res, next) => {
    try {
      const signature =
        typeof req.headers['x-razorpay-signature'] === 'string'
          ? req.headers['x-razorpay-signature']
          : '';
      const eventIdHeader =
        typeof req.headers['x-razorpay-event-id'] === 'string'
          ? req.headers['x-razorpay-event-id']
          : undefined;
      const rawBody =
        req.rawBody ?? Buffer.from(JSON.stringify(req.body ?? {}), 'utf8');

      const webhookSecret = options.getWebhookSecret();
      const result = await processRazorpayWebhook(
        {
          rawBody,
          signature,
          eventIdHeader,
          webhookSecret,
        },
        txOpts
      );
      res.status(200).json({ data: result });
    } catch (error) {
      next(error);
    }
  });

  return router;
}
