import { describe, expect, it } from 'vitest';
import {
  customDesync,
  exportDesync,
  importDesync,
  validateDesync,
} from '../model';
import { desyncSupport as support } from '../../../../../../tests/lib/desync.js';

describe('runtime preset recipes', () => {
  it('copies every advertised recipe without depending on profile names or counts', () => {
    for (const preset of support.preset_descriptions) {
      const fixed = customDesync(preset.options);
      const { adaptive: _adaptive, ...defaults } = preset.options;
      expect(fixed).toMatchObject({
        ...defaults,
        preset: 'custom',
        auto_tune: false,
      });
      expect(fixed).not.toHaveProperty('adaptive');
      expect(validateDesync(fixed, support)).toBe(true);
      expect(importDesync(JSON.stringify(fixed), support)).toEqual(fixed);
      expect(importDesync(exportDesync(fixed), support)).toEqual({
        strategy: exportDesync(fixed),
      });
    }
  });
  it('owns copies of nested recipe data', () => {
    const preset = support.preset_descriptions.find(
      (entry) => entry.options.chain?.length,
    );
    const fixed = customDesync(preset.options);
    fixed.chain[0].kind = 'modified';
    expect(customDesync(preset.options).chain).toEqual(preset.options.chain);
  });
  it('uses core-provided stage types and array limits', () => {
    expect(validateDesync({ mode: 'chain', chain: [] }, support)).not.toBe(
      true,
    );
    expect(
      validateDesync(
        { mode: 'chain', chain: [{ kind: 'fake', tcp_seq: '0' }] },
        support,
      ),
    ).not.toBe(true);
    expect(
      validateDesync({ mode: 'chain', chain: [{ kind: 'future' }] }, support),
    ).not.toBe(true);
  });
});
