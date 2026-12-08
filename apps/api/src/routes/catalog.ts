import { Router } from 'express';
import type { InteractiveTransactionRunner } from '@nexora/db';
import {
  getPublicProductBySlug,
  listActiveCategories,
  listPublicProducts,
} from '../services/catalog.service';

export interface CatalogRouterOptions {
  txClient?: InteractiveTransactionRunner;
}

export function createCatalogRouter(options: CatalogRouterOptions = {}): Router {
  const router = Router();
  const txOpts = options.txClient ? { client: options.txClient } : undefined;

  router.get('/categories', async (_req, res, next) => {
    try {
      const categories = await listActiveCategories(txOpts);
      res.status(200).json({ data: categories });
    } catch (error) {
      next(error);
    }
  });

  router.get('/products', async (req, res, next) => {
    try {
      const result = await listPublicProducts(
        {
          q: req.query.q,
          category: req.query.category,
          sort: req.query.sort,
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

  router.get('/products/:slug', async (req, res, next) => {
    try {
      const slug = String(req.params.slug ?? '');
      const product = await getPublicProductBySlug(slug, txOpts);
      res.status(200).json({ data: product });
    } catch (error) {
      next(error);
    }
  });

  return router;
}
