import { describe, expect, it } from 'vitest';
import { isValidTheme, resolveInitialTheme, THEME_INIT_SCRIPT } from '../src/lib/theme';

describe('theme helpers', () => {
  it('validates theme literals strictly', () => {
    expect(isValidTheme('light')).toBe(true);
    expect(isValidTheme('dark')).toBe(true);
    expect(isValidTheme('system')).toBe(false);
    expect(isValidTheme(null)).toBe(false);
  });

  it('prefers stored explicit theme over system preference', () => {
    expect(resolveInitialTheme('light', true)).toBe('light');
    expect(resolveInitialTheme('dark', false)).toBe('dark');
  });

  it('falls back to system preference when no valid theme is stored', () => {
    expect(resolveInitialTheme(null, true)).toBe('dark');
    expect(resolveInitialTheme(undefined, false)).toBe('light');
    expect(resolveInitialTheme('invalid', true)).toBe('dark');
  });

  it('provides a non-empty synchronous theme initialization script', () => {
    expect(THEME_INIT_SCRIPT).toContain('nexora-theme');
    expect(THEME_INIT_SCRIPT).toContain('prefers-color-scheme: dark');
  });
});
