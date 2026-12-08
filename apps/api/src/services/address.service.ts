import { randomUUID } from 'node:crypto';
import {
  runInTransaction,
  type RunInTransactionOptions,
  type TransactionClient,
} from '@nexora/db';
import { z } from 'zod';
import { AppError } from '../middleware/errorHandler';
import { rethrowMappedDbError } from './dbErrors';

const optionalLine2Schema = z
  .string()
  .trim()
  .max(255)
  .nullable()
  .optional()
  .transform((value) => {
    if (value === undefined) return undefined;
    if (value === null || value === '') return null;
    return value;
  });

const createAddressSchema = z.object({
  actorUserId: z.string().uuid(),
  recipientName: z.string().trim().min(1).max(120),
  phone: z.string().trim().min(5).max(30),
  addressLine1: z.string().trim().min(1).max(255),
  addressLine2: optionalLine2Schema,
  city: z.string().trim().min(1).max(100),
  state: z.string().trim().min(1).max(100),
  postalCode: z.string().trim().min(2).max(20),
  country: z
    .string()
    .trim()
    .length(2)
    .regex(/^[A-Za-z]{2}$/)
    .transform((value) => value.toUpperCase())
    .default('IN'),
  isDefault: z.boolean().default(false),
});

const updateAddressSchema = z
  .object({
    actorUserId: z.string().uuid(),
    addressId: z.string().uuid(),
    recipientName: z.string().trim().min(1).max(120).optional(),
    phone: z.string().trim().min(5).max(30).optional(),
    addressLine1: z.string().trim().min(1).max(255).optional(),
    addressLine2: optionalLine2Schema,
    city: z.string().trim().min(1).max(100).optional(),
    state: z.string().trim().min(1).max(100).optional(),
    postalCode: z.string().trim().min(2).max(20).optional(),
    country: z
      .string()
      .trim()
      .length(2)
      .regex(/^[A-Za-z]{2}$/)
      .transform((value) => value.toUpperCase())
      .optional(),
    isDefault: z.boolean().optional(),
  })
  .refine(
    (value) =>
      value.recipientName !== undefined ||
      value.phone !== undefined ||
      value.addressLine1 !== undefined ||
      value.addressLine2 !== undefined ||
      value.city !== undefined ||
      value.state !== undefined ||
      value.postalCode !== undefined ||
      value.country !== undefined ||
      value.isDefault !== undefined,
    { message: 'At least one address field must be provided' }
  );

const addressActionSchema = z.object({
  actorUserId: z.string().uuid(),
  addressId: z.string().uuid(),
});

export interface AddressView {
  id: string;
  userId: string;
  recipientName: string;
  phone: string;
  addressLine1: string;
  addressLine2: string | null;
  city: string;
  state: string;
  postalCode: string;
  country: string;
  isDefault: boolean;
  createdAt: string;
  updatedAt: string;
}

interface AddressDbRow {
  id: string;
  userId: string;
  recipientName: string;
  phone: string;
  addressLine1: string;
  addressLine2: string | null;
  city: string;
  state: string;
  postalCode: string;
  country: string;
  isDefault: boolean;
  createdAt: Date | string;
  updatedAt: Date | string;
}

function toIso(value: Date | string): string {
  return (value instanceof Date ? value : new Date(value)).toISOString();
}

function mapAddressRow(row: AddressDbRow): AddressView {
  return {
    id: row.id,
    userId: row.userId,
    recipientName: row.recipientName,
    phone: row.phone,
    addressLine1: row.addressLine1,
    addressLine2: row.addressLine2,
    city: row.city,
    state: row.state,
    postalCode: row.postalCode,
    country: row.country,
    isDefault: row.isDefault,
    createdAt: toIso(row.createdAt),
    updatedAt: toIso(row.updatedAt),
  };
}

export async function listUserAddresses(
  actorUserId: string,
  txOptions?: RunInTransactionOptions
): Promise<AddressView[]> {
  const parsed = z.string().uuid().safeParse(actorUserId);
  if (!parsed.success) {
    throw new AppError(400, 'INVALID_ADDRESS_INPUT', 'Invalid user identifier');
  }

  try {
    return await runInTransaction(async (tx: TransactionClient) => {
      const rows = await tx.$queryRawUnsafe<AddressDbRow[]>(
        `SELECT
           "id"::text AS "id",
           "userId"::text AS "userId",
           "recipientName",
           "phone",
           "addressLine1",
           "addressLine2",
           "city",
           "state",
           "postalCode",
           "country",
           "isDefault",
           "createdAt",
           "updatedAt"
         FROM "Address"
         WHERE "userId" = $1::uuid
         ORDER BY "isDefault" DESC, "createdAt" DESC, "id" DESC`,
        parsed.data
      );
      return rows.map(mapAddressRow);
    }, txOptions);
  } catch (error) {
    return rethrowMappedDbError(error);
  }
}

export async function createUserAddress(
  input: {
    actorUserId: string;
    recipientName: string;
    phone: string;
    addressLine1: string;
    addressLine2?: string | null;
    city: string;
    state: string;
    postalCode: string;
    country?: string;
    isDefault?: boolean;
  },
  txOptions?: RunInTransactionOptions
): Promise<AddressView> {
  const parsed = createAddressSchema.safeParse(input);
  if (!parsed.success) {
    throw new AppError(400, 'INVALID_ADDRESS_INPUT', 'Invalid address details');
  }

  const data = parsed.data;
  const addressId = randomUUID();

  try {
    return await runInTransaction(async (tx: TransactionClient) => {
      // Serialize default-address mutations for this user so partial unique index uq_address_default_per_user never races.
      const userRows = await tx.$queryRawUnsafe<Array<{ id: string }>>(
        `SELECT "id"::text AS "id" FROM "User" WHERE "id" = $1::uuid FOR UPDATE`,
        data.actorUserId
      );
      if (userRows.length === 0) {
        throw new AppError(404, 'USER_NOT_FOUND', 'User was not found');
      }

      if (data.isDefault) {
        await tx.$executeRawUnsafe(
          `UPDATE "Address"
           SET "isDefault" = false, "updatedAt" = NOW()
           WHERE "userId" = $1::uuid AND "isDefault" = true`,
          data.actorUserId
        );
      }

      const inserted = await tx.$queryRawUnsafe<AddressDbRow[]>(
        `INSERT INTO "Address" (
           "id",
           "userId",
           "recipientName",
           "phone",
           "addressLine1",
           "addressLine2",
           "city",
           "state",
           "postalCode",
           "country",
           "isDefault",
           "createdAt",
           "updatedAt"
         )
         VALUES (
           $1::uuid,
           $2::uuid,
           $3,
           $4,
           $5,
           $6,
           $7,
           $8,
           $9,
           $10,
           $11,
           NOW(),
           NOW()
         )
         RETURNING
           "id"::text AS "id",
           "userId"::text AS "userId",
           "recipientName",
           "phone",
           "addressLine1",
           "addressLine2",
           "city",
           "state",
           "postalCode",
           "country",
           "isDefault",
           "createdAt",
           "updatedAt"`,
        addressId,
        data.actorUserId,
        data.recipientName,
        data.phone,
        data.addressLine1,
        data.addressLine2 ?? null,
        data.city,
        data.state,
        data.postalCode,
        data.country,
        data.isDefault
      );

      const created = inserted[0];
      if (!created) {
        throw new AppError(500, 'ADDRESS_CREATE_FAILED', 'Failed to create delivery address');
      }
      return mapAddressRow(created);
    }, txOptions);
  } catch (error) {
    return rethrowMappedDbError(error);
  }
}

export async function updateUserAddress(
  input: {
    actorUserId: string;
    addressId: string;
    recipientName?: string;
    phone?: string;
    addressLine1?: string;
    addressLine2?: string | null;
    city?: string;
    state?: string;
    postalCode?: string;
    country?: string;
    isDefault?: boolean;
  },
  txOptions?: RunInTransactionOptions
): Promise<AddressView> {
  const parsed = updateAddressSchema.safeParse(input);
  if (!parsed.success) {
    throw new AppError(400, 'INVALID_ADDRESS_INPUT', 'Invalid address update parameters');
  }

  const data = parsed.data;

  try {
    return await runInTransaction(async (tx: TransactionClient) => {
      if (data.isDefault === true) {
        await tx.$queryRawUnsafe<Array<{ id: string }>>(
          `SELECT "id"::text AS "id" FROM "User" WHERE "id" = $1::uuid FOR UPDATE`,
          data.actorUserId
        );
      }

      const existingRows = await tx.$queryRawUnsafe<AddressDbRow[]>(
        `SELECT
           "id"::text AS "id",
           "userId"::text AS "userId",
           "recipientName",
           "phone",
           "addressLine1",
           "addressLine2",
           "city",
           "state",
           "postalCode",
           "country",
           "isDefault",
           "createdAt",
           "updatedAt"
         FROM "Address"
         WHERE "id" = $1::uuid
         FOR UPDATE`,
        data.addressId
      );

      const existing = existingRows[0];
      if (!existing) {
        throw new AppError(404, 'ADDRESS_NOT_FOUND', 'Address was not found');
      }
      if (existing.userId !== data.actorUserId) {
        throw new AppError(403, 'FORBIDDEN', 'Address does not belong to user');
      }

      if (data.isDefault === true && !existing.isDefault) {
        await tx.$executeRawUnsafe(
          `UPDATE "Address"
           SET "isDefault" = false, "updatedAt" = NOW()
           WHERE "userId" = $1::uuid AND "id" <> $2::uuid AND "isDefault" = true`,
          data.actorUserId,
          data.addressId
        );
      }

      const nextRecipientName = data.recipientName ?? existing.recipientName;
      const nextPhone = data.phone ?? existing.phone;
      const nextLine1 = data.addressLine1 ?? existing.addressLine1;
      const nextLine2 =
        data.addressLine2 !== undefined ? data.addressLine2 : existing.addressLine2;
      const nextCity = data.city ?? existing.city;
      const nextState = data.state ?? existing.state;
      const nextPostalCode = data.postalCode ?? existing.postalCode;
      const nextCountry = data.country ?? existing.country;
      const nextIsDefault = data.isDefault ?? existing.isDefault;

      const updatedRows = await tx.$queryRawUnsafe<AddressDbRow[]>(
        `UPDATE "Address"
         SET
           "recipientName" = $2,
           "phone" = $3,
           "addressLine1" = $4,
           "addressLine2" = $5,
           "city" = $6,
           "state" = $7,
           "postalCode" = $8,
           "country" = $9,
           "isDefault" = $10,
           "updatedAt" = NOW()
         WHERE "id" = $1::uuid
         RETURNING
           "id"::text AS "id",
           "userId"::text AS "userId",
           "recipientName",
           "phone",
           "addressLine1",
           "addressLine2",
           "city",
           "state",
           "postalCode",
           "country",
           "isDefault",
           "createdAt",
           "updatedAt"`,
        data.addressId,
        nextRecipientName,
        nextPhone,
        nextLine1,
        nextLine2,
        nextCity,
        nextState,
        nextPostalCode,
        nextCountry,
        nextIsDefault
      );

      const updated = updatedRows[0];
      if (!updated) {
        throw new AppError(404, 'ADDRESS_NOT_FOUND', 'Address was not found');
      }
      return mapAddressRow(updated);
    }, txOptions);
  } catch (error) {
    return rethrowMappedDbError(error);
  }
}

export async function deleteUserAddress(
  input: { actorUserId: string; addressId: string },
  txOptions?: RunInTransactionOptions
): Promise<{ deletedId: string }> {
  const parsed = addressActionSchema.safeParse(input);
  if (!parsed.success) {
    throw new AppError(400, 'INVALID_ADDRESS_INPUT', 'Invalid address identifier');
  }

  try {
    return await runInTransaction(async (tx: TransactionClient) => {
      const existingRows = await tx.$queryRawUnsafe<Array<{ id: string; userId: string }>>(
        `SELECT "id"::text AS "id", "userId"::text AS "userId"
         FROM "Address"
         WHERE "id" = $1::uuid
         FOR UPDATE`,
        parsed.data.addressId
      );

      const existing = existingRows[0];
      if (!existing) {
        throw new AppError(404, 'ADDRESS_NOT_FOUND', 'Address was not found');
      }
      if (existing.userId !== parsed.data.actorUserId) {
        throw new AppError(403, 'FORBIDDEN', 'Address does not belong to user');
      }

      // Order.addressId references Address(id) ON DELETE SET NULL, preserving order address snapshots.
      await tx.$executeRawUnsafe(`DELETE FROM "Address" WHERE "id" = $1::uuid`, existing.id);

      return { deletedId: existing.id };
    }, txOptions);
  } catch (error) {
    return rethrowMappedDbError(error);
  }
}
