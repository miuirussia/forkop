import { describe, expect, it } from 'vitest';
import { exportDesync, importDesync, validateDesync } from '../model';
import {
  desyncContract as contract,
  desyncSupport as support,
} from '../../../../../../tests/lib/desync.js';

describe('recorded strategies with a runtime schema', () => {
  it.each(contract.accepted)(
    'preserves supported extension values %j',
    (options) => {
      expect(validateDesync(options, support)).toBe(true);
      expect(importDesync(JSON.stringify(options), support)).toEqual(options);
      expect(importDesync(exportDesync(options), support)).toEqual({
        strategy: exportDesync(options),
      });
    },
  );
  it.each(contract.imports)(
    'preserves effective explicit overrides %j',
    (entry) => {
      const actual = importDesync(JSON.stringify(entry.input), support);
      expect(actual).toEqual(entry.input);
      expect(validateDesync(actual, support)).toBe(true);
    },
  );
});
