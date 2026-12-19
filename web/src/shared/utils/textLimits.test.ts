import { describe, expect, it } from 'vitest';
import { validManagementSearch } from './textLimits';

describe('management search lengths', () => {
  it.each(['q'.repeat(512), '查'.repeat(170) + 'ab', '🐋'.repeat(128)])(
    'accepts exactly 512 UTF-8 bytes and no extra suffix (%#)',
    (text) => {
      expect(validManagementSearch(text, { bytes: 512 })).toBe(true);
      expect(validManagementSearch(text + 'a', { bytes: 512 })).toBe(false);
      expect(validManagementSearch(text + 'a', 513)).toBe(true);
    },
  );

  it('counts scalar values independently of bytes in character-limited pickers', () => {
    expect(validManagementSearch('🐋'.repeat(128))).toBe(true);
    expect(validManagementSearch('🐋'.repeat(129))).toBe(false);
    expect(validManagementSearch('🐋'.repeat(512), 512)).toBe(true);
    for (const text of ['\u0000', '\u0085', '\ud800', '\udfff']) {
      expect(validManagementSearch(text, { bytes: 512 })).toBe(false);
      expect(validManagementSearch(text)).toBe(false);
    }
  });
});
