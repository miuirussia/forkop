import { describe, expect, it } from 'vitest';
import { validLocationCodes, validWarpAutopilot } from '../warpAutopilot';
import { tunnelStorageSettings } from '../model';

describe('WARP Autopilot settings', () => {
  it('accepts defaults and validates only an enabled Autopilot', () => {
    expect(validWarpAutopilot({ warp_autopilot: '1' })).toBe(true);
    expect(
      validWarpAutopilot({
        warp_autopilot: '0',
        warp_autopilot_interval: '-1',
      }),
    ).toBe(true);
    for (const [key, value] of Object.entries({
      interval: '9',
      failures: '1.5',
      cooldown: '0',
      max_rtt: '10001',
      candidates: '129',
    })) {
      expect(
        validWarpAutopilot({
          warp_autopilot: '1',
          [`warp_autopilot_${key}`]: value,
        }),
      ).toBe(false);
    }
  });

  it('checks country and Cloudflare location codes', () => {
    expect(validLocationCodes('dme, LED  fra', 3)).toBe(true);
    expect(validLocationCodes('fi DE', 2)).toBe(true);
    expect(validLocationCodes('', 2)).toBe(true);
    expect(validLocationCodes('FIN', 2)).toBe(false);
    expect(validLocationCodes('FI', 3)).toBe(false);
    expect(validLocationCodes(Array(65).fill('FI').join(' '), 2)).toBe(false);
  });

  it('preserves filters and removes Autopilot options when changing tunnel type', () => {
    const settings = {
      tunnel_type: 'warp',
      warp_autopilot: '1',
      warp_autopilot_countries: 'fi de',
      warp_autopilot_interval: '15',
    };
    expect(tunnelStorageSettings(settings)).toMatchObject({
      warp_autopilot: '1',
      warp_autopilot_countries: 'FI DE',
      warp_autopilot_interval: '15',
    });
    expect(
      tunnelStorageSettings({ ...settings, tunnel_type: 'wireguard' }),
    ).toMatchObject({
      warp_autopilot: '',
      warp_autopilot_countries: '',
      warp_autopilot_interval: '',
    });
    expect(
      tunnelStorageSettings({
        tunnel_type: 'warp',
        warp_autopilot_exclude_colos: '',
      }).warp_autopilot_exclude_colos,
    ).toBe('');
  });
});
