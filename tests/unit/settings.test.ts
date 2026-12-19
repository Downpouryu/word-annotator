import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, sanitizeSettings } from '../../src/shared/contracts';

describe('settings sanitizer', () => {
  it('returns safe defaults for missing or corrupt input', () => {
    expect(sanitizeSettings(null)).toEqual(DEFAULT_SETTINGS);
    expect(sanitizeSettings('nonsense')).toEqual(DEFAULT_SETTINGS);
    expect(sanitizeSettings({ theme: 'neon', palmThreshold: 'x', onlyPen: 'yes', recentColors: 'red' })).toEqual(DEFAULT_SETTINGS);
  });

  it('clamps and rounds the palm threshold into the supported range', () => {
    expect(sanitizeSettings({ palmThreshold: 1 }).palmThreshold).toBe(10);
    expect(sanitizeSettings({ palmThreshold: 999 }).palmThreshold).toBe(80);
    expect(sanitizeSettings({ palmThreshold: 42.6 }).palmThreshold).toBe(43);
    expect(sanitizeSettings({ palmThreshold: '55' }).palmThreshold).toBe(55);
  });

  it('only-pen always forces finger drawing off, even if corrupt flags say both are on', () => {
    const sanitized = sanitizeSettings({ onlyPen: true, fingerDraw: true });
    expect(sanitized.onlyPen).toBe(true);
    expect(sanitized.fingerDraw).toBe(false);
  });

  it('keeps performance diagnostics opt-in and rejects non-boolean values', () => {
    expect(DEFAULT_SETTINGS.performanceDiagnostics).toBe(false);
    expect(sanitizeSettings({}).performanceDiagnostics).toBe(false);
    expect(sanitizeSettings({ performanceDiagnostics: 'yes' }).performanceDiagnostics).toBe(false);
    expect(sanitizeSettings({ performanceDiagnostics: true }).performanceDiagnostics).toBe(true);
  });

  it('defaults toolbar position to top and persists only valid bottom/top choices', () => {
    expect(DEFAULT_SETTINGS.toolbarPosition).toBe('top');
    expect(sanitizeSettings({}).toolbarPosition).toBe('top');
    expect(sanitizeSettings({ toolbarPosition: 'bottom' }).toolbarPosition).toBe('bottom');
    expect(sanitizeSettings({ toolbarPosition: 'top' }).toolbarPosition).toBe('top');
    expect(sanitizeSettings({ toolbarPosition: 'left' }).toolbarPosition).toBe('top');
    expect(sanitizeSettings({ toolbarPosition: true }).toolbarPosition).toBe('top');
  });

  it('keeps at most four distinct valid lowercase colours, newest first', () => {
    expect(sanitizeSettings({ recentColors: ['#AABBCC', '#aabbcc', 'red', '#112233', '#445566', '#778899', '#99aabb'] }).recentColors)
      .toEqual(['#aabbcc', '#112233', '#445566', '#778899']);
    expect(sanitizeSettings({ theme: 'dark' }).theme).toBe('dark');
  });
});
