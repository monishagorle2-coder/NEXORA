import { describe, expect, it } from 'vitest';
import { isValidProductImageUrl } from '../src/lib/image-url';

describe('product image URL validation (web admin)', () => {
  it('accepts https/http URLs and safe /images/... paths consistently with the API', () => {
    expect(isValidProductImageUrl('/images/products/k1-keyboard.png')).toBe(true);
    expect(isValidProductImageUrl('https://cdn.example.com/products/k1.png')).toBe(true);
    expect(isValidProductImageUrl('http://localhost:3000/images/products/k1.png')).toBe(true);
  });

  it('rejects protocol-relative URLs, unsafe schemes, traversal, and malformed paths', () => {
    expect(isValidProductImageUrl('//evil.example/img.png')).toBe(false);
    expect(isValidProductImageUrl('javascript:alert(1)')).toBe(false);
    expect(isValidProductImageUrl('data:image/png;base64,AAAA')).toBe(false);
    expect(isValidProductImageUrl('/images/../secret.png')).toBe(false);
    expect(isValidProductImageUrl('/images/products\\file.png')).toBe(false);
    expect(isValidProductImageUrl('/assets/other.png')).toBe(false);
    expect(isValidProductImageUrl('not-a-valid-url')).toBe(false);
  });
});
