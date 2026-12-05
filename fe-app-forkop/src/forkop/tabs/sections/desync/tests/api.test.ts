import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('../../../../../helpers/callUbus', () => ({ callUbus: vi.fn() }));
import { callUbus } from '../../../../../helpers/callUbus';
import { desyncApi } from '../api';
import { validateDesync } from '../model';

import {
  desyncV2Capabilities as V2,
  desyncV2Editor as EDITOR_V2,
  desyncCapabilities as CORE,
  desyncEditor as EDITOR,
  desyncContract as CONTRACT,
} from '../../../../../../tests/lib/desync.js';

beforeEach(() => vi.mocked(callUbus).mockReset());
describe('authenticated desync API', () => {
  it.each([
    'http2_padding=0 auto_tune=false',
    '{"strategy":"http2_padding=0","preset":"","auto_tune":false,"seqovl":0}',
  ])('sends raw source unchanged to the core RPC: %s', async (source) => {
    const strategy = {
      preset: '',
      http2_padding: 0,
      auto_tune: false,
      seqovl: 0,
    };
    vi.mocked(callUbus).mockResolvedValue({
      success: true,
      data: {
        success: true,
        strategy,
        options: { ...strategy, mode: 'split', split_pos: 'midsld' },
      },
    });
    expect(await desyncApi.import(source)).toEqual(strategy);
    expect(callUbus).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        method: 'desync_validate',
        params: { payload: JSON.stringify({ source }) },
        retryUnavailable: false,
      }),
    );
  });
  it('bounds raw input before issuing RPC', async () => {
    await expect(desyncApi.import('x'.repeat(32769))).rejects.toThrow('32 KiB');
    expect(callUbus).not.toHaveBeenCalled();
  });
  it('preserves core integer-token errors for raw imports', async () => {
    vi.mocked(callUbus).mockResolvedValue({
      success: true,
      data: {
        success: false,
        message: 'repeats must be an integer',
      },
    });
    await expect(desyncApi.import('repeats=1.0')).rejects.toThrow(
      'repeats must be an integer',
    );
    expect(callUbus).toHaveBeenCalledTimes(1);
  });
  it.each([
    {
      input: {
        preset: 'fake_split',
        mode: 'split',
        seqovl: 0,
        auto_tune: false,
      },
      effective: {
        preset: 'fake_split',
        mode: 'split',
        split_pos: 'midsld',
        udp_mode: 'none',
        seqovl: 0,
        auto_tune: false,
      },
    },
    {
      input: {
        preset: 'custom',
        mode: 'none',
        udp_mode: 'quic',
        quic_desync: false,
        quic_repeats: 0,
      },
      effective: {
        preset: 'custom',
        mode: 'none',
        udp_mode: 'quic',
        quic_desync: false,
        quic_repeats: 0,
        udp_repeats: 1,
        udp_ttl: 3,
        udp_out_range: '1:1',
        udp_keep_socket: true,
      },
    },
    {
      input: {
        preset: 'provider-profile',
        mode: 'future_mode',
        future_enabled: false,
        future_count: 0,
      },
      effective: {
        preset: 'provider-profile',
        mode: 'future_mode',
        future_enabled: false,
        future_count: 0,
        future_default: 42,
        auto_tune: true,
        adaptive: { max_attempts: 2 },
      },
    },
  ])(
    'freezes the effective current strategy from core: $input',
    async ({ input, effective }) => {
      const original = structuredClone(effective);
      vi.mocked(callUbus).mockResolvedValue({
        success: true,
        data: { success: true, options: effective },
      });
      const fixed = await desyncApi.custom(input);
      expect(callUbus).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          method: 'desync_validate',
          params: { payload: JSON.stringify({ options: input }) },
        }),
      );
      const { adaptive: _adaptive, ...rest } = effective;
      expect(fixed).toEqual({ ...rest, preset: 'custom', auto_tune: false });
      expect(effective).toEqual(original);
    },
  );
  it('propagates normalization failures without producing canned Custom settings', async () => {
    vi.mocked(callUbus).mockResolvedValue({
      success: true,
      data: { success: false, message: 'core normalization failed' },
    });
    await expect(
      desyncApi.custom({ preset: 'future-profile' }),
    ).rejects.toThrow('core normalization failed');
    expect(callUbus).toHaveBeenCalledTimes(1);
  });
  it('normalizes the actual parameter support matrix without treating Linux pre-SYN requirements as refusals', async () => {
    vi.mocked(callUbus).mockResolvedValue({
      success: true,
      data: {
        success: true,
        available: true,
        editor: EDITOR,
        capabilities: {
          ...CORE,
          supported: true,
          platform: 'linux',
          parameters: {
            ...CORE.parameters,
            wscale: {
              supported: true,
              requirements: 'pre-SYN TCP_WINDOW_CLAMP; CAP_NET_ADMIN',
            },
            syndata: { supported: true, requirements: 'Linux CAP_NET_RAW' },
            udp_keep_socket: {
              supported: true,
              requirements:
                'false uses ephemeral raw UDP injector, Linux CAP_NET_RAW',
            },
          },
          mode_support: {
            ...CORE.mode_support,
            split: { supported: true, requirements: '' },
            fake: { supported: true, requirements: 'Linux CAP_NET_RAW' },
          },
        },
      },
    });
    const support = await desyncApi.capabilities();
    expect(support.requirements?.wscale).toContain('pre-SYN');
    expect(support.unsupported).toEqual({});
    expect(
      validateDesync(
        { wscale: 0, syndata: 'YWJjZA==', udp_keep_socket: false },
        support,
      ),
    ).toBe(true);
  });
  it('uses the runtime matrix to explain unsupported modes and parameters', async () => {
    vi.mocked(callUbus).mockResolvedValue({
      success: true,
      data: {
        success: true,
        available: true,
        editor: EDITOR,
        capabilities: {
          ...CORE,
          supported: true,
          platform: 'darwin',
          parameters: {
            ...CORE.parameters,
            preset: { supported: true, requirements: '' },
            wscale: {
              supported: false,
              requirements: 'Linux pre-SYN required',
            },
          },
          mode_support: {
            ...CORE.mode_support,
            fake: {
              supported: false,
              requirements: 'Linux CAP_NET_RAW required',
            },
          },
        },
      },
    });
    const support = await desyncApi.capabilities();
    expect(validateDesync({ wscale: 0 }, support)).toContain('Linux pre-SYN');
    expect(validateDesync({ preset: 'fake' }, support)).toContain(
      'Linux CAP_NET_RAW',
    );
  });
  it('normalizes the backend capability envelope', async () => {
    vi.mocked(callUbus).mockResolvedValue({
      success: true,
      data: {
        success: true,
        available: true,
        editor: EDITOR,
        capabilities: CORE,
      },
    });
    expect(await desyncApi.capabilities()).toMatchObject({
      supported: true,
      modes: CORE.modes,
      protocols: CORE.protocols,
    });
    expect(callUbus).toHaveBeenCalledWith(
      expect.objectContaining({
        object: 'forkop',
        method: 'desync_capabilities',
        params: { payload: '{}' },
      }),
    );
  });
  it.each([
    undefined,
    null,
    {},
    { supported: true },
    { ...CORE, parameters: ['mode'] },
    { ...CORE, mode_support: undefined },
    { ...CORE, capability: 'unrelated' },
    { ...CORE, version: 0 },
  ])(
    'refuses missing or obsolete capability contracts: %j',
    async (capabilities) => {
      vi.mocked(callUbus).mockResolvedValue({
        success: true,
        data: {
          success: true,
          available: true,
          editor: EDITOR,
          capabilities,
          modes: ['split'],
          presets: ['split'],
        },
      });
      expect((await desyncApi.capabilities()).supported).toBe(false);
    },
  );
  async function supportFor(capabilities: unknown) {
    vi.mocked(callUbus).mockResolvedValue({
      success: true,
      data: { success: true, available: true, editor: EDITOR, capabilities },
    });
    return desyncApi.capabilities();
  }
  it.each<Record<string, unknown>>(CONTRACT.capability_overrides_rejected)(
    'refuses incomplete r23 contracts %j',
    async (overrides) => {
      expect((await supportFor({ ...CORE, ...overrides })).supported).toBe(
        false,
      );
    },
  );
  it.each(['parameters', 'mode_support'])(
    'requires every r23 %s entry with its actual schema',
    async (table) => {
      for (const key of Object.keys(CORE[table])) {
        const entries = { ...CORE[table] };
        delete entries[key];
        expect(
          (await supportFor({ ...CORE, [table]: entries })).supported,
          key,
        ).toBe(false);
      }
      for (const value of CONTRACT.capability_entries_rejected) {
        expect(
          (
            await supportFor({
              ...CORE,
              [table]: { ...CORE[table], [Object.keys(CORE[table])[0]]: value },
            })
          ).supported,
        ).toBe(false);
      }
    },
  );
  it('supports a complete core without compiled QUIC probes', async () => {
    expect(
      (await supportFor({ ...CORE, protocols: ['tls', 'http'] })).supported,
    ).toBe(true);
  });
  it('unwraps actual active diagnostics instead of treating the RPC envelope as stats', async () => {
    const snapshot = {
      capability: 'forkop-desync-v1',
      outbounds: {
        demo: { current: 'split', reason: 'connected', entries: {}, active: 0 },
      },
    };
    vi.mocked(callUbus).mockResolvedValue({
      success: true,
      data: { success: true, diagnostics: snapshot },
    });
    expect(await desyncApi.diagnostics('s1')).toEqual(snapshot);
  });
  it('sends bounded isolated probes without an apply or config mutation', async () => {
    const request = {
      section: 's1',
      target: 'example.org:443',
      protocol: 'tls',
      candidates: [{ preset: 'split', auto_tune: false }],
      timeout: 5,
      repetitions: 2,
      max_duration: 60,
      max_bytes: 65536,
    };
    vi.mocked(callUbus).mockResolvedValue({
      success: true,
      data: { success: true, id: '1-2-3', state: 'running', results: [] },
    });
    expect(await desyncApi.start(request)).toMatchObject({ id: '1-2-3' });
    expect(callUbus).toHaveBeenCalledExactlyOnceWith({
      object: 'forkop',
      method: 'desync_tune_start',
      params: { payload: JSON.stringify(request) },
      timeoutMs: 15000,
      retryUnavailable: false,
    });
  });
  it('does not reissue a mutation after a lost reply', async () => {
    vi.mocked(callUbus).mockResolvedValue({
      success: false,
      unavailable: false,
      message: 'timed out',
    });
    await expect(desyncApi.cancel('1-2-3')).rejects.toThrow('timed out');
    expect(callUbus).toHaveBeenCalledTimes(1);
  });
  it('surfaces backend unsupported-setting errors', async () => {
    vi.mocked(callUbus).mockResolvedValue({
      success: true,
      data: { success: false, message: 'wscale requires pre-SYN hook' },
    });
    await expect(desyncApi.clear('s1')).rejects.toThrow('pre-SYN hook');
  });
});

describe('Desync v2 editor contract', () => {
  it('accepts real v2 capabilities without legacy mode tables', async () => {
    vi.mocked(callUbus).mockResolvedValue({
      success: true,
      data: {
        success: true,
        available: true,
        capabilities: V2,
        editor: EDITOR_V2,
      },
    });
    const caps = await desyncApi.capabilities();
    expect(caps.supported).toBe(true);
    expect(caps.editor_version).toBe(2);
    expect(caps.parameters).toContain('profiles');
    expect(caps.stage_parameters?.split).not.toContain('blob');
  });
  it('freezes explicit programs without the removed custom preset', async () => {
    vi.mocked(callUbus).mockResolvedValue({
      success: true,
      data: {
        success: true,
        options: {
          preset: 'split',
          profiles: [],
          auto_tune: true,
          adaptive: { udp: false },
          socket: { wscale: 0 },
        },
      },
    });
    expect(await desyncApi.custom({ preset: 'split' })).toEqual({
      profiles: [],
      auto_tune: false,
      socket: { wscale: 0 },
    });
  });
});
