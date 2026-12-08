import {
  runInTransaction,
  type RunInTransactionOptions,
  type TransactionClient,
} from '@nexora/db';
import { z } from 'zod';
import { AppError } from '../middleware/errorHandler';
import { rethrowMappedDbError } from './dbErrors';

export const DEFAULT_CATALOG_PAGE_LIMIT = 12;
export const MAX_CATALOG_PAGE_LIMIT = 50;

const productListQuerySchema = z.object({
  q: z.string().trim().max(120).optional(),
  category: z.string().trim().max(160).optional(),
  sort: z.enum(['newest', 'price_asc', 'price_desc', 'name_asc']).default('newest'),
  page: z.coerce.number().int().min(1).max(1000).default(1),
  limit: z.coerce.number().int().min(1).max(MAX_CATALOG_PAGE_LIMIT).default(DEFAULT_CATALOG_PAGE_LIMIT),
});

const productSlugSchema = z.string().trim().min(1).max(220);

export interface PublicCategoryView {
  id: string;
  parentId: string | null;
  name: string;
  slug: string;
  description: string | null;
  productCount: number;
}

export interface PublicProductVariantSummary {
  id: string;
  sku: string;
  name: string;
  attributes: Record<string, unknown>;
  price: string;
  compareAtPrice: string | null;
  isDefault: boolean;
  availableStock: number;
}

export interface PublicProductImageView {
  id: string;
  imageUrl: string;
  altText: string | null;
  sortOrder: number;
}

export interface PublicProductSummaryView {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  brand: string | null;
  category: {
    id: string;
    name: string;
    slug: string;
  };
  primaryImage: {
    imageUrl: string;
    altText: string | null;
  } | null;
  defaultVariant: PublicProductVariantSummary;
  createdAt: string;
}

export interface PublicProductListResult {
  items: PublicProductSummaryView[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
}

export interface PublicProductDetailView extends PublicProductSummaryView {
  images: PublicProductImageView[];
  variants: PublicProductVariantSummary[];
}

interface CategoryDbRow {
  id: string;
  parentId: string | null;
  name: string;
  slug: string;
  description: string | null;
  productCount: number;
}

interface ProductListDbRow {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  brand: string | null;
  createdAt: Date | string;
  categoryId: string;
  categoryName: string;
  categorySlug: string;
  imageUrl: string | null;
  imageAltText: string | null;
  defaultVariantId: string;
  defaultVariantSku: string;
  defaultVariantName: string;
  defaultVariantAttributes: Record<string, unknown> | null;
  defaultVariantPrice: string;
  defaultVariantCompareAtPrice: string | null;
  defaultVariantOnHand: number | null;
  defaultVariantReserved: number | null;
  totalCount: number;
}

interface ProductDetailDbRow {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  brand: string | null;
  createdAt: Date | string;
  categoryId: string;
  categoryName: string;
  categorySlug: string;
}

interface VariantDbRow {
  id: string;
  sku: string;
  name: string;
  attributes: Record<string, unknown> | null;
  price: string;
  compareAtPrice: string | null;
  isDefault: boolean;
  onHand: number | null;
  reserved: number | null;
}

function toIso(value: Date | string): string {
  return (value instanceof Date ? value : new Date(value)).toISOString();
}

function escapeLikePattern(term: string): string {
  return term.replace(/[\\%_]/g, (match) => `\\${match}`);
}

function computeAvailableStock(onHand: number | null, reserved: number | null): number {
  if (onHand === null) {
    return 0;
  }
  return Math.max(0, onHand - (reserved ?? 0));
}

export async function listActiveCategories(
  txOptions?: RunInTransactionOptions
): Promise<PublicCategoryView[]> {
  try {
    return await runInTransaction(async (tx: TransactionClient) => {
      const rows = await tx.$queryRawUnsafe<CategoryDbRow[]>(
        `SELECT
           c."id"::text AS "id",
           c."parentId"::text AS "parentId",
           c."name",
           c."slug",
           c."description",
           COUNT(p."id")::int AS "productCount"
         FROM "Category" c
         LEFT JOIN "Product" p
           ON p."categoryId" = c."id"
          AND p."status" = 'ACTIVE'::"ProductStatus"
         WHERE c."isActive" = true
         GROUP BY c."id"
         ORDER BY c."name" ASC, c."id" ASC`
      );

      return rows.map((row) => ({
        id: row.id,
        parentId: row.parentId,
        name: row.name,
        slug: row.slug,
        description: row.description,
        productCount: row.productCount,
      }));
    }, txOptions);
  } catch (error) {
    return rethrowMappedDbError(error);
  }
}

export async function listPublicProducts(
  input: {
    q?: unknown;
    category?: unknown;
    sort?: unknown;
    page?: unknown;
    limit?: unknown;
  },
  txOptions?: RunInTransactionOptions
): Promise<PublicProductListResult> {
  const parsed = productListQuerySchema.safeParse(input);
  if (!parsed.success) {
    throw new AppError(400, 'INVALID_CATALOG_QUERY', 'Invalid catalog query parameters');
  }

  const { q, category, sort, page, limit } = parsed.data;
  const offset = (page - 1) * limit;

  const conditions: string[] = [
    `p."status" = 'ACTIVE'::"ProductStatus"`,
    `c."isActive" = true`,
  ];
  const params: unknown[] = [];

  if (q && q.length > 0) {
    params.push(`%${escapeLikePattern(q)}%`);
    const idx = params.length;
    conditions.push(
      `(p."name" ILIKE $${idx} ESCAPE '\\' OR COALESCE(p."description", '') ILIKE $${idx} ESCAPE '\\' OR COALESCE(p."brand", '') ILIKE $${idx} ESCAPE '\\')`
    );
  }

  if (category && category.length > 0) {
    params.push(category);
    const idx = params.length;
    conditions.push(`(c."slug" = $${idx} OR c."id"::text = $${idx})`);
  }

  const whereClause = conditions.join(' AND ');

  let orderByClause = `p."createdAt" DESC, p."id" DESC`;
  if (sort === 'price_asc') {
    orderByClause = `dv."price" ASC, p."createdAt" DESC, p."id" DESC`;
  } else if (sort === 'price_desc') {
    orderByClause = `dv."price" DESC, p."createdAt" DESC, p."id" DESC`;
  } else if (sort === 'name_asc') {
    orderByClause = `p."name" ASC, p."id" ASC`;
  }

  const limitParamIndex = params.length + 1;
  const offsetParamIndex = params.length + 2;

  try {
    return await runInTransaction(async (tx: TransactionClient) => {
      const rows = await tx.$queryRawUnsafe<ProductListDbRow[]>(
        `SELECT
           p."id"::text AS "id",
           p."name",
           p."slug",
           p."description",
           p."brand",
           p."createdAt",
           c."id"::text AS "categoryId",
           c."name" AS "categoryName",
           c."slug" AS "categorySlug",
           img."imageUrl",
           img."altText" AS "imageAltText",
           dv."id"::text AS "defaultVariantId",
           dv."sku" AS "defaultVariantSku",
           dv."name" AS "defaultVariantName",
           dv."attributes" AS "defaultVariantAttributes",
           dv."price"::text AS "defaultVariantPrice",
           dv."compareAtPrice"::text AS "defaultVariantCompareAtPrice",
           di."onHand" AS "defaultVariantOnHand",
           di."reserved" AS "defaultVariantReserved",
           COUNT(*) OVER()::int AS "totalCount"
         FROM "Product" p
         JOIN "Category" c ON c."id" = p."categoryId"
         JOIN "ProductVariant" dv
           ON dv."productId" = p."id"
          AND dv."isDefault" = true
          AND dv."isActive" = true
         LEFT JOIN "Inventory" di ON di."variantId" = dv."id"
         LEFT JOIN LATERAL (
           SELECT pi."imageUrl", pi."altText"
           FROM "ProductImage" pi
           WHERE pi."productId" = p."id"
           ORDER BY pi."sortOrder" ASC, pi."id" ASC
           LIMIT 1
         ) img ON true
         WHERE ${whereClause}
         ORDER BY ${orderByClause}
         LIMIT $${limitParamIndex}
         OFFSET $${offsetParamIndex}`,
        ...params,
        limit,
        offset
      );

      let total = rows[0]?.totalCount ?? 0;
      if (rows.length === 0 && page > 1) {
        const countRows = await tx.$queryRawUnsafe<Array<{ total: number }>>(
          `SELECT COUNT(*)::int AS "total"
           FROM "Product" p
           JOIN "Category" c ON c."id" = p."categoryId"
           JOIN "ProductVariant" dv
             ON dv."productId" = p."id"
            AND dv."isDefault" = true
            AND dv."isActive" = true
           WHERE ${whereClause}`,
          ...params
        );
        total = countRows[0]?.total ?? 0;
      }

      const items: PublicProductSummaryView[] = rows.map((row) => ({
        id: row.id,
        name: row.name,
        slug: row.slug,
        description: row.description,
        brand: row.brand,
        category: {
          id: row.categoryId,
          name: row.categoryName,
          slug: row.categorySlug,
        },
        primaryImage: row.imageUrl
          ? { imageUrl: row.imageUrl, altText: row.imageAltText }
          : null,
        defaultVariant: {
          id: row.defaultVariantId,
          sku: row.defaultVariantSku,
          name: row.defaultVariantName,
          attributes: row.defaultVariantAttributes ?? {},
          price: row.defaultVariantPrice,
          compareAtPrice: row.defaultVariantCompareAtPrice,
          isDefault: true,
          availableStock: computeAvailableStock(
            row.defaultVariantOnHand,
            row.defaultVariantReserved
          ),
        },
        createdAt: toIso(row.createdAt),
      }));

      return {
        items,
        pagination: {
          page,
          limit,
          total,
          totalPages: total === 0 ? 0 : Math.ceil(total / limit),
        },
      };
    }, txOptions);
  } catch (error) {
    return rethrowMappedDbError(error);
  }
}

export async function getPublicProductBySlug(
  slug: string,
  txOptions?: RunInTransactionOptions
): Promise<PublicProductDetailView> {
  const parsed = productSlugSchema.safeParse(slug);
  if (!parsed.success) {
    throw new AppError(400, 'INVALID_PRODUCT_SLUG', 'Valid product slug is required');
  }

  try {
    return await runInTransaction(async (tx: TransactionClient) => {
      const productRows = await tx.$queryRawUnsafe<ProductDetailDbRow[]>(
        `SELECT
           p."id"::text AS "id",
           p."name",
           p."slug",
           p."description",
           p."brand",
           p."createdAt",
           c."id"::text AS "categoryId",
           c."name" AS "categoryName",
           c."slug" AS "categorySlug"
         FROM "Product" p
         JOIN "Category" c ON c."id" = p."categoryId"
         WHERE p."slug" = $1
           AND p."status" = 'ACTIVE'::"ProductStatus"
           AND c."isActive" = true
         LIMIT 1`,
        parsed.data
      );

      const product = productRows[0];
      if (!product) {
        throw new AppError(404, 'PRODUCT_NOT_FOUND', 'Product was not found');
      }

      const imageRows = await tx.$queryRawUnsafe<PublicProductImageView[]>(
        `SELECT
           "id"::text AS "id",
           "imageUrl",
           "altText",
           "sortOrder"
         FROM "ProductImage"
         WHERE "productId" = $1::uuid
         ORDER BY "sortOrder" ASC, "id" ASC`,
        product.id
      );

      const variantRows = await tx.$queryRawUnsafe<VariantDbRow[]>(
        `SELECT
           pv."id"::text AS "id",
           pv."sku",
           pv."name",
           pv."attributes",
           pv."price"::text AS "price",
           pv."compareAtPrice"::text AS "compareAtPrice",
           pv."isDefault",
           i."onHand",
           i."reserved"
         FROM "ProductVariant" pv
         LEFT JOIN "Inventory" i ON i."variantId" = pv."id"
         WHERE pv."productId" = $1::uuid
           AND pv."isActive" = true
         ORDER BY pv."isDefault" DESC, pv."price" ASC, pv."id" ASC`,
        product.id
      );

      const variants: PublicProductVariantSummary[] = variantRows.map((v) => ({
        id: v.id,
        sku: v.sku,
        name: v.name,
        attributes: v.attributes ?? {},
        price: v.price,
        compareAtPrice: v.compareAtPrice,
        isDefault: v.isDefault,
        availableStock: computeAvailableStock(v.onHand, v.reserved),
      }));

      const defaultVariant = variants.find((v) => v.isDefault) ?? variants[0];
      if (!defaultVariant) {
        throw new AppError(404, 'PRODUCT_NOT_FOUND', 'Product has no active variants');
      }

      const firstImage = imageRows[0];

      return {
        id: product.id,
        name: product.name,
        slug: product.slug,
        description: product.description,
        brand: product.brand,
        category: {
          id: product.categoryId,
          name: product.categoryName,
          slug: product.categorySlug,
        },
        primaryImage: firstImage
          ? { imageUrl: firstImage.imageUrl, altText: firstImage.altText }
          : null,
        defaultVariant,
        images: imageRows,
        variants,
        createdAt: toIso(product.createdAt),
      };
    }, txOptions);
  } catch (error) {
    return rethrowMappedDbError(error);
  }
}
