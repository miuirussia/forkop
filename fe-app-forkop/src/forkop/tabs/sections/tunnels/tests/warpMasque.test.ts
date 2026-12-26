import { afterEach, describe, expect, it } from 'vitest';
import { setCoreFeatures } from '../../../../services/coreFeatures.service';
import { tunnelEndpointFromSettings, tunnelStorageSettings } from '../model';
import { validWarpPrivateKey, warpMasqueSupport } from '../warpMasque';
import { validateTunnelSettings } from '../validate';
import type { Forkop } from '../../../../types';

const key =
  'MHcCAQEEIJOGZczLpXTvOtJwf5sXEiT7o31q9oT+tuDf/29Dxhu7oAoGCCqGSM49AwEHoUQDQgAEgMdSOYlPZHsl2ARwe8lM8ANzxffIEEmwcezHLfwSkAoR+/ZHLf85Qx9HLnlZhQBkff6srLC4v8MtZ2KQtlDAvg==';
const settings = {
  name: 'WARP MASQUE',
  tunnel_type: 'warp',
  warp_protocol: 'masque',
  warp_masque_version: '3',
  warp_profile_id: 'device-id',
  warp_auth_token: 'token',
  warp_private_key: key,
  wireguard_mode: 'kernel',
  warp_keepalive: 'bad-value',
  amnezia_enabled: '1',
  amnezia_jc: '-1',
  warp_autopilot: '1',
};

afterEach(() => setCoreFeatures(null));

describe('WARP MASQUE', () => {
  it('uses a separate key format from WireGuard', () => {
    expect(validWarpPrivateKey(key, true)).toBe(true);
    expect(validWarpPrivateKey(key, false)).toBe(false);
    expect(
      validWarpPrivateKey('AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE=', true),
    ).toBe(false);
    expect(validWarpPrivateKey('not-base64', true)).toBe(false);
  });

  it('rejects corruption in every SEC1 structure field before saving', () => {
    for (const offset of [
      0, 1, 2, 3, 4, 5, 6, 39, 40, 41, 42, 43, 44, 45, 46, 47, 48, 49, 50, 51,
      52, 53, 54, 55, 56,
    ]) {
      const bytes = atob(key);
      const corrupted = btoa(
        bytes.slice(0, offset) +
          String.fromCharCode(bytes.charCodeAt(offset) ^ 1) +
          bytes.slice(offset + 1),
      );
      expect(validWarpPrivateKey(corrupted, true), `offset ${offset}`).toBe(
        false,
      );
      expect(
        validateTunnelSettings({ ...settings, warp_private_key: corrupted }),
      ).not.toBe(true);
    }
    for (const bytes of [atob(key).slice(0, 120), atob(key) + '\x00']) {
      expect(validWarpPrivateKey(btoa(bytes), true)).toBe(false);
    }
  });

  it.each([
    ['zero', '00'.repeat(32), false],
    ['all-ff', 'ff'.repeat(32), false],
    [
      'order',
      'ffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551',
      false,
    ],
    [
      'order minus one',
      'ffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632550',
      true,
    ],
    ['one', '00'.repeat(31) + '01', true],
  ])('validates the P-256 scalar boundary: %s', (_name, hex, valid) => {
    const bytes = atob(key);
    const scalar = String.fromCharCode(
      ...(hex as string).match(/../g)!.map((byte) => parseInt(byte, 16)),
    );
    const candidate = btoa(bytes.slice(0, 7) + scalar + bytes.slice(39));
    expect(validWarpPrivateKey(candidate, true)).toBe(valid);
    expect(
      validateTunnelSettings({ ...settings, warp_private_key: candidate }) ===
        true,
    ).toBe(valid);
  });

  it('builds a MASQUE endpoint without hidden WireGuard parameters', () => {
    expect(tunnelEndpointFromSettings(settings)).toEqual({
      type: 'warp',
      masque: { version: 3 },
      profile: { id: 'device-id', auth_token: 'token', private_key: key },
    });
    expect(validateTunnelSettings(settings)).toBe(true);
    const stored = tunnelStorageSettings(settings);
    expect(stored).toMatchObject({
      warp_protocol: 'masque',
      warp_masque_version: '3',
      wireguard_mode: '',
      warp_keepalive: '',
      warp_autopilot: '',
      amnezia_jc: '',
    });
  });

  it('validates transport and the selected protocol', () => {
    expect(
      validateTunnelSettings({ ...settings, warp_masque_version: '2' }),
    ).toBe(true);
    for (const change of [
      { warp_protocol: 'unknown' },
      { warp_masque_version: '1' },
      { warp_private_key: 'wg-key' },
    ]) {
      expect(validateTunnelSettings({ ...settings, ...change })).not.toBe(true);
    }
  });

  it('requires the core capability and QUIC only for HTTP/3', () => {
    const report = {
      known: true,
      warp_masque: false,
      features: { quic: { available: false, tags: ['with_quic'] } },
    } as unknown as Forkop.CoreFeatures;
    setCoreFeatures(report);
    expect(warpMasqueSupport('2')).not.toBe(true);
    setCoreFeatures({ ...report, warp_masque: true });
    expect(warpMasqueSupport('2')).toBe(true);
    expect(warpMasqueSupport('3')).not.toBe(true);
  });
});
