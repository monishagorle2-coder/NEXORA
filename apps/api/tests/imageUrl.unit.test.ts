import { describe, expect, it } from 'vitest';
import { verifySafeLocalRepairTarget, LOCAL_DEMO_IMAGE_REPAIR_PLAN } from '../src/scripts/repairLocalDemoImages';
import { isValidProductImageUrl, productImageUrlSchema } from '../src/utils/imageUrl';

describe('product image URL validation (API)', () => {
  it('accepts valid http/https URLs and safe root-relative /images/... paths', () => {
    const validInputs = [
      'https://cdn.nexora.store/products/k1.png',
      'http://localhost:3000/images/products/k1-keyboard.png',
      '/images/products/k1-keyboard.png',
      '/images/products/monolith_m1-v2.webp',
      '/images/studio/desk-setup.jpg',
    ];

    for (const input of validInputs) {
      expect(isValidProductImageUrl(input)).toBe(true);
      expect(productImageUrlSchema.safeParse(input).success).toBe(true);
    }
  });

  it('rejects protocol-relative URLs, unsafe schemes, path traversal, and malformed values', () => {
    const invalidInputs = [
      '',
      '   ',
      '//evil.example/payload.png',
      '///evil.example/payload.png',
      'javascript:alert(1)',
      'data:image/png;base64,AAAA',
      'file:///etc/passwd',
      'ftp://files.example.com/a.png',
      '/images/',
      '/images/products/',
      '/images/../secret.png',
      '/images/products/../../secret.png',
      '/images/%2e%2e/secret.png',
      '/images/products/..hidden.png',
      '/images/products\\escaped.png',
      '/admin/orders',
      '/api/v1/health',
      'https://user:pass@cdn.example.com/img.png',
      'https://cdn.example.com/with space.png',
      'not-a-url',
    ];

    for (const input of invalidInputs) {
      expect(isValidProductImageUrl(input)).toBe(false);
      expect(productImageUrlSchema.safeParse(input).success).toBe(false);
    }
  });
});

describe('local demo image repair target guard', () => {
  it('accepts only ep-muddy-wave-bets8l7m / neondb and rejects production or mismatched targets', () => {
    expect(LOCAL_DEMO_IMAGE_REPAIR_PLAN).toHaveLength(8);

    expect(() => verifySafeLocalRepairTarget(undefined)).toThrow(/Missing DATABASE_URL/);
    expect(() =>
      verifySafeLocalRepairTarget(
        'postgresql://user:pass@ep-bitter-boat-bepdm2u8-pooler.c-9.us-east-2.aws.neon.tech/neondb?sslmode=require'
      )
    ).toThrow(/production endpoint/i);
    expect(() =>
      verifySafeLocalRepairTarget(
        'postgresql://user:pass@ep-other-branch-pooler.c-9.us-east-2.aws.neon.tech/neondb?sslmode=require'
      )
    ).toThrow(/expected endpoint ep-muddy-wave-bets8l7m/i);
    expect(() =>
      verifySafeLocalRepairTarget(
        'postgresql://user:pass@ep-muddy-wave-bets8l7m-pooler.c-9.us-east-2.aws.neon.tech/otherdb?sslmode=require'
      )
    ).toThrow(/database neondb/i);

    const ok = verifySafeLocalRepairTarget(
      'postgresql://user:pass@ep-muddy-wave-bets8l7m-pooler.c-9.us-east-2.aws.neon.tech/neondb?sslmode=require'
    );
    expect(ok.endpointId).toBe('ep-muddy-wave-bets8l7m');
    expect(ok.database).toBe('neondb');
  });
});
