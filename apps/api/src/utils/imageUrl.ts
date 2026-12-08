import { z } from 'zod';

const MAX_PRODUCT_IMAGE_URL_LENGTH = 2048;
const SAFE_LOCAL_IMAGE_PATH_REGEX = /^\/images\/[a-zA-Z0-9._/-]+$/;

/**
 * Validates product image URLs consistently across API and storefront admin:
 * - Accepts valid `http://` or `https://` URLs without embedded credentials/whitespace.
 * - Accepts safe root-relative local image paths under `/images/...`.
 * - Rejects protocol-relative URLs (`//...`), unsafe schemes (`javascript:`, `data:`, `file:`),
 *   backslashes, query/hash smuggling on local paths, and path traversal (`..`).
 */
export function isValidProductImageUrl(rawValue: string): boolean {
  const trimmed = rawValue.trim();
  if (!trimmed || trimmed.length > MAX_PRODUCT_IMAGE_URL_LENGTH) {
    return false;
  }

  // Reject whitespace or control characters anywhere in the value.
  if (/[\s\u0000-\u001f\u007f]/.test(trimmed)) {
    return false;
  }

  // Reject backslashes and protocol-relative URLs immediately.
  if (trimmed.includes('\\') || trimmed.startsWith('//')) {
    return false;
  }

  if (trimmed.startsWith('/')) {
    if (!SAFE_LOCAL_IMAGE_PATH_REGEX.test(trimmed)) {
      return false;
    }
    if (trimmed.includes('..') || trimmed.endsWith('/')) {
      return false;
    }
    const relativePortion = trimmed.slice('/images/'.length);
    if (!relativePortion) {
      return false;
    }
    const segments = trimmed.slice(1).split('/');
    if (segments.some((seg) => seg === '' || seg === '.' || seg === '..')) {
      return false;
    }
    return true;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return false;
  }
  if (!parsed.hostname || parsed.username || parsed.password) {
    return false;
  }
  return true;
}

export const productImageUrlSchema = z
  .string()
  .trim()
  .max(MAX_PRODUCT_IMAGE_URL_LENGTH)
  .refine(
    isValidProductImageUrl,
    'Image URL must be a valid http(s) URL or a safe /images/... asset path'
  );
