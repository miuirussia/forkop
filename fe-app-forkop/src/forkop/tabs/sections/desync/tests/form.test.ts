import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('../api', () => ({
  desyncApi: { capabilities: vi.fn(), validate: vi.fn(), import: vi.fn() },
}));
import { desyncApi } from '../api';
import { addDesyncOptions } from '../form';
import {
  desyncSupport,
  desyncV2Support,
} from '../../../../../../tests/lib/desync.js';

const data: Record<string, string> = {};
const writes = vi.fn((_: string, _id: string, key: string, value: string) => {
  data[key] = value;
});
const removes = vi.fn((_: string, _id: string, key: string) => {
  delete data[key];
});
let option: CBIOption;
beforeEach(() => {
  Object.keys(data).forEach((key) => delete data[key]);
  writes.mockClear();
  removes.mockClear();
  vi.mocked(desyncApi.capabilities)
    .mockReset()
    .mockResolvedValue(desyncSupport);
  vi.mocked(desyncApi.validate)
    .mockReset()
    .mockImplementation(async (options) => options);
  vi.mocked(desyncApi.import).mockReset();
  vi.stubGlobal('uci', {
    get: (_: string, _id: string, key: string) => data[key],
    set: writes,
    unset: removes,
    sections: () => [
      { '.name': 's1', action: 'desync', label: 'Own' },
      { '.name': 'backup', action: 'connection', label: '  Backup  ' },
      { '.name': 'off', action: 'connection', label: 'Disabled', enabled: '0' },
      { '.name': 'dns', action: 'dns', label: 'DNS' },
    ],
  });
  option = { renderWidget: vi.fn(), depends: vi.fn() } as unknown as CBIOption;
  addDesyncOptions({
    taboption: (_: string, _kind: unknown, name: string) => {
      expect(name).toBe('desync_options');
      return option;
    },
  } as unknown as CBISection);
});
describe('section desync form storage', () => {
  it('saves fallback by the selected section label used by the core', async () => {
    vi.mocked(desyncApi.capabilities).mockResolvedValue(desyncV2Support);
    data.desync_options = '{"preset":"auto","fallback":"Backup"}';
    const value = await option.load('s1');
    expect(option.validate('s1', String(value))).toBe(true);
    await option.write('s1', value);
    expect(JSON.parse(data.desync_options)).toEqual({
      preset: 'auto',
      fallback: 'Backup',
    });
  });
  it.each(['Own', 'Disabled', 'DNS', 'Deleted'])(
    'rejects unavailable fallback %s without changing UCI',
    async (fallback) => {
      vi.mocked(desyncApi.capabilities).mockResolvedValue(desyncV2Support);
      data.desync_options = JSON.stringify({ preset: 'auto', fallback });
      const value = await option.load('s1');
      expect(option.validate('s1', String(value))).toContain(
        'enabled fallback section',
      );
      await expect(option.write('s1', value)).rejects.toThrow(
        'enabled fallback section',
      );
      expect(writes).not.toHaveBeenCalled();
      expect(desyncApi.validate).not.toHaveBeenCalled();
    },
  );
  it('keeps an omitted preset valid through local validation and core RPC save', async () => {
    const options = { mode: 'split', adaptive: { max_attempts: 2 } };
    data.desync_options = JSON.stringify(options);
    const value = await option.load('s1');
    expect(option.validate('s1', String(value))).toBe(true);
    await option.write('s1', value);
    expect(desyncApi.validate).toHaveBeenCalledWith(options);
    expect(JSON.parse(data.desync_options)).toEqual(options);
  });
  it('expands stored core syntax once without freezing preset defaults', async () => {
    const saved =
      '{"strategy":"http2_padding=0 auto_tune=true","preset":"","auto_tune":false,"seqovl":0}';
    data.desync_options = saved;
    const expanded = {
      preset: '',
      auto_tune: false,
      seqovl: 0,
      http2_padding: 0,
    };
    vi.mocked(desyncApi.capabilities).mockResolvedValue({
      ...desyncSupport,
      schema: {
        ...desyncSupport.schema,
        properties: {
          ...desyncSupport.schema.properties,
          http2_padding: { type: 'integer', minimum: 0 },
        },
      },
    });
    vi.mocked(desyncApi.import).mockResolvedValueOnce(expanded);
    const value = await option.load('s1');
    expect(desyncApi.import).toHaveBeenCalledExactlyOnceWith(saved);
    expect(option.validate('s1', String(value))).toBe(true);
    await option.write('s1', value);
    expect(JSON.parse(data.desync_options)).toEqual(expanded);
    expect(JSON.parse(data.desync_options)).not.toHaveProperty('split_pos');
  });
  it('retries an unavailable catalogue on the next load instead of retaining the failed promise', async () => {
    data.desync_options = '{"preset":"split","auto_tune":false}';
    vi.mocked(desyncApi.capabilities).mockResolvedValueOnce({
      supported: false,
      reason: 'catalogue unavailable',
    });
    const failed = await option.load('s1');
    expect(option.validate('s1', String(failed))).toBe('catalogue unavailable');
    const retried = await option.load('s1');
    expect(option.validate('s1', String(retried))).toBe(true);
    expect(desyncApi.capabilities).toHaveBeenCalledTimes(2);
    await option.load('s2');
    expect(desyncApi.capabilities).toHaveBeenCalledTimes(2);
    expect(writes).not.toHaveBeenCalled();
  });
  it('saves stored quoted SNI lists while preserving explicit false and zero', async () => {
    data.desync_options = JSON.stringify({
      strategy: 'mode=fake_split fake_sni_pool="a.example,b.example"',
      auto_tune: false,
      seqovl: 0,
      fake_tls_random: false,
    });
    vi.mocked(desyncApi.import).mockResolvedValueOnce({
      mode: 'fake_split',
      fake_sni_pool: ['a.example', 'b.example'],
      auto_tune: false,
      seqovl: 0,
      fake_tls_random: false,
    });
    const value = await option.load('s1');
    expect(option.validate('s1', String(value))).toBe(true);
    await option.write('s1', value);
    expect(JSON.parse(data.desync_options)).toEqual({
      mode: 'fake_split',
      fake_sni_pool: ['a.example', 'b.example'],
      auto_tune: false,
      seqovl: 0,
      fake_tls_random: false,
    });
  });
  it('keeps empty preset and UDP range overrides when loading and saving', async () => {
    data.desync_options = JSON.stringify({
      strategy: 'preset=GT2 udp_out_range=1:4',
      preset: '',
      mode: 'fake_split',
      udp_mode: 'auto',
      udp_out_range: '',
    });
    vi.mocked(desyncApi.import).mockResolvedValueOnce({
      preset: '',
      mode: 'fake_split',
      udp_mode: 'auto',
      udp_out_range: '',
    });
    const value = (await option.load('s1')) as string;
    expect(option.validate('s1', value)).toBe(true);
    await option.write('s1', value);
    expect(JSON.parse(data.desync_options)).toEqual({
      preset: '',
      mode: 'fake_split',
      udp_mode: 'auto',
      udp_out_range: '',
    });
  });
  it('loads embedded strategy and saves canonical JSON without writing the active runtime', async () => {
    data.desync_options =
      '{"strategy":"mode=fake_split ttl=2","auto_tune":false,"seqovl":0,"tlsrec_first":false,"fake_sni_pool":["a.example"]}';
    vi.mocked(desyncApi.import).mockResolvedValueOnce({
      mode: 'fake_split',
      ttl: 2,
      auto_tune: false,
      seqovl: 0,
      tlsrec_first: false,
      fake_sni_pool: ['a.example'],
    });
    const value = (await option.load('s1')) as string;
    expect(option.validate('s1', value)).toBe(true);
    expect(writes).not.toHaveBeenCalled();
    await option.write('s1', value);
    expect(JSON.parse(data.desync_options)).toEqual({
      mode: 'fake_split',
      ttl: 2,
      auto_tune: false,
      seqovl: 0,
      tlsrec_first: false,
      fake_sni_pool: ['a.example'],
    });
    expect(removes).not.toHaveBeenCalled();
    expect(writes).toHaveBeenCalledTimes(1);
  });
  it('preserves JSON when the action hides its field', async () => {
    data.desync_options = '{"mode":"split"}';
    await option.load('s1');
    option.remove('s1');
    expect(data.desync_options).toBe('{"mode":"split"}');
    expect(writes).not.toHaveBeenCalled();
    expect(removes).not.toHaveBeenCalled();
    expect(option.depends).toHaveBeenCalledWith('action', 'desync');
    expect(option.retain).toBe(true);
  });
  it('saves separate QUIC false/zero overrides and raw fake socket choice through ordinary UCI', async () => {
    data.desync_options =
      '{"strategy":"udp_mode=auto quic_desync=true quic_repeats=4","quic_desync":false,"quic_repeats":0,"udp_keep_socket":false}';
    vi.mocked(desyncApi.import).mockResolvedValueOnce({
      udp_mode: 'auto',
      quic_desync: false,
      quic_repeats: 0,
      udp_keep_socket: false,
    });
    const value = (await option.load('s1')) as string;
    expect(option.validate('s1', value)).toBe(true);
    await option.write('s1', value);
    expect(JSON.parse(data.desync_options)).toEqual({
      udp_mode: 'auto',
      quic_desync: false,
      quic_repeats: 0,
      udp_keep_socket: false,
    });
    expect(removes).not.toHaveBeenCalled();
  });
  it('blocks unsupported installed cores and keeps invalid saved content available to repair', async () => {
    data.desync_options = '{"unknown":true}';
    vi.mocked(desyncApi.capabilities).mockResolvedValue({
      supported: false,
      reason: 'upgrade to r23',
    });
    const value = (await option.load('s1')) as string;
    expect(value).toContain('unknown');
    expect(option.validate('s1', value)).toBe('upgrade to r23');
    await expect(option.write('s1', value)).rejects.toThrow('upgrade to r23');
    expect(writes).not.toHaveBeenCalled();
  });
  it('keeps storage unchanged when the authoritative core rejects a combination', async () => {
    data.desync_options = '{"mode":"split"}';
    await option.load('s1');
    vi.mocked(desyncApi.validate).mockRejectedValue(
      new Error('new core constraint'),
    );
    await expect(
      option.write('s1', '{"mode":"split","http_mod":"rmspace"}'),
    ).rejects.toThrow('new core constraint');
    expect(writes).not.toHaveBeenCalled();
  });
  it('deduplicates support checks across section rows', async () => {
    await Promise.all([option.load('s1'), option.load('s2')]);
    expect(desyncApi.capabilities).toHaveBeenCalledTimes(1);
  });
});
