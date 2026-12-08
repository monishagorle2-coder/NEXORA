import { randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';

const SCRYPT_KEYLEN = 64;
const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SALT_BYTES = 16;

// Valid dummy hash used when a user email is not found so login stays constant-time.
const DUMMY_PASSWORD_HASH =
  'scrypt$16384$8$1$000102030405060708090a0b0c0d0e0f$' + '00'.repeat(SCRYPT_KEYLEN);

function deriveKey(
  password: string,
  saltHex: string,
  cost = SCRYPT_N,
  blockSize = SCRYPT_R,
  parallelization = SCRYPT_P
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scryptCb(
      password,
      Buffer.from(saltHex, 'hex'),
      SCRYPT_KEYLEN,
      { N: cost, r: blockSize, p: parallelization, maxmem: 64 * 1024 * 1024 },
      (err, derivedKey) => {
        if (err) {
          reject(err);
          return;
        }
        resolve(derivedKey);
      }
    );
  });
}

export async function hashPassword(password: string): Promise<string> {
  const saltHex = randomBytes(SALT_BYTES).toString('hex');
  const derived = await deriveKey(password, saltHex);
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${saltHex}$${derived.toString('hex')}`;
}

export async function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  const parts = storedHash.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') {
    await verifyPassword(password, DUMMY_PASSWORD_HASH);
    return false;
  }

  const cost = Number(parts[1]);
  const blockSize = Number(parts[2]);
  const parallelization = Number(parts[3]);
  const saltHex = parts[4] ?? '';
  const expectedHex = parts[5] ?? '';

  if (
    !Number.isInteger(cost) ||
    cost < 1024 ||
    cost > 1 << 20 ||
    !Number.isInteger(blockSize) ||
    blockSize < 1 ||
    blockSize > 64 ||
    !Number.isInteger(parallelization) ||
    parallelization < 1 ||
    parallelization > 16 ||
    !/^[0-9a-f]+$/i.test(saltHex) ||
    saltHex.length % 2 !== 0 ||
    !/^[0-9a-f]+$/i.test(expectedHex) ||
    expectedHex.length !== SCRYPT_KEYLEN * 2
  ) {
    return false;
  }

  const expectedBuf = Buffer.from(expectedHex, 'hex');
  const actualBuf = await deriveKey(password, saltHex, cost, blockSize, parallelization);
  if (expectedBuf.length !== actualBuf.length) {
    return false;
  }

  return timingSafeEqual(expectedBuf, actualBuf);
}

export async function verifyDummyPassword(password: string): Promise<void> {
  await verifyPassword(password, DUMMY_PASSWORD_HASH);
}

export function generateSessionToken(): string {
  return randomBytes(32).toString('base64url');
}
