import { describe, expect, it, vi } from 'vitest';
import {
  applyWarpJunkAttempt,
  usableWarpJunkAttempt,
  warpJunkNumbers,
  WARP_JUNK_KEYS,
} from '../warpFindJunk';
import type { WarpJunkAttempt } from '../warpFindJunk';

const complete = (extra: Partial<WarpJunkAttempt> = {}): WarpJunkAttempt => ({
  attempt: 1,
  profile: 'dns',
  parameters: { jc: 5, jmin: 24, jmax: 105, i1: '<r 2><b 0x0100>' },
  working: 14,
  scanned: 15,
  total: 15,
  pct: 93,
  ...extra,
});

describe('WARP parameter search', () => {
  it('only accepts complete attempts with at least one successful connection', () => {
    expect(usableWarpJunkAttempt(complete())).toBe(true);
    for (const attempt of [
      undefined,
      complete({ incomplete: true }),
      complete({ scanned: 14 }),
      complete({ working: 0 }),
      complete({ total: 0, scanned: 0 }),
    ]) {
      expect(usableWarpJunkAttempt(attempt)).toBe(false);
    }
  });

  it('replaces junk and all five signatures in the draft and preserves local timings', () => {
    const data: Record<string, unknown> = {
      amnezia_i2: 'old packet',
      amnezia_i5: 'old packet',
      amnezia_rekey_timeout: '5-7',
      amnezia_content_padding_addition: '16-40',
      warp_private_key: 'private',
      warp_address: '188.114.97.1',
    };
    const writes: string[] = [];
    const map = {
      config: 'dialog',
      data: {
        set: (
          _config: string,
          section: string,
          key: string,
          value: unknown,
        ) => {
          expect(section).toBe('settings');
          writes.push(key);
          data[key] = value;
        },
      },
      checkDepends: vi.fn(),
    } as unknown as CBIMap;
    const options = Object.fromEntries(
      WARP_JUNK_KEYS.map((key) => [key, { option: `amnezia_${key}` }]),
    ) as Record<string, CBIOption>;
    const enabled = { option: 'amnezia_enabled' } as CBIOption;
    expect(applyWarpJunkAttempt(map, options, enabled, complete())).toBe(true);
    expect(writes).toEqual([
      'amnezia_enabled',
      ...WARP_JUNK_KEYS.map((key) => `amnezia_${key}`),
    ]);
    expect(data).toMatchObject({
      amnezia_enabled: '1',
      amnezia_jc: '5',
      amnezia_jmin: '24',
      amnezia_jmax: '105',
      amnezia_i1: '<r 2><b 0x0100>',
      amnezia_i2: '',
      amnezia_i3: '',
      amnezia_i4: '',
      amnezia_i5: '',
      amnezia_rekey_timeout: '5-7',
      amnezia_content_padding_addition: '16-40',
      warp_private_key: 'private',
      warp_address: '188.114.97.1',
    });
    expect(map.checkDepends).toHaveBeenCalledOnce();
    writes.length = 0;
    expect(
      applyWarpJunkAttempt(
        map,
        options,
        enabled,
        complete({ incomplete: true }),
      ),
    ).toBe(false);
    expect(writes).toEqual([]);
  });

  it('bounds the time and sample controls before starting a job', () => {
    expect(warpJunkNumbers('10', '95', '2')).toBe(true);
    expect(warpJunkNumbers('1', '50', '1')).toBe(true);
    expect(warpJunkNumbers('30', '100', '5')).toBe(true);
    for (const values of [
      ['0', '95', '2'],
      ['31', '95', '2'],
      ['2', '49', '2'],
      ['2', '101', '2'],
      ['2', '95', '6'],
      ['2.5', '95', '2'],
      ['', '95', '2'],
    ]) {
      expect(warpJunkNumbers(values[0], values[1], values[2])).toBe(false);
    }
  });
});
