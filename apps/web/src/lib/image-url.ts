const MAX_PRODUCT_IMAGE_URL_LENGTH = 2048;
const SAFE_LOCAL_IMAGE_PATH_REGEX = /^\/images\/[a-zA-Z0-9._/-]+$/;

/**
 * Validates product image URLs consistently with the backend admin service:
 * allows `http(s)://...` URLs and safe root-relative `/images/...` asset paths.
 */
export function isValidProductImageUrl(rawValue: string): boolean {
  const trimmed = rawValue.trim();
  if (!trimmed || trimmed.length > MAX_PRODUCT_IMAGE_URL_LENGTH) {
    return false;
  }
  if (/[\s\u0000-\u001f\u007f]/.test(trimmed)) {
    return false;
  }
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

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return false;
    }
    if (!parsed.hostname || parsed.username || parsed.password) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}
