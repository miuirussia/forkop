import { describe, expect, it } from 'vitest';
import {
  customDesync,
  exportDesync,
  importDesync,
  loadDesync,
  validateDesync,
} from '../model';
import { desyncSupport as support } from '../../../../../../tests/lib/desync.js';

describe('runtime strategy schema and interchange', () => {
  it('does not inject preset-only defaults into an effective Custom strategy', () => {
    expect(
      customDesync({
        preset: 'custom',
        mode: 'none',
        udp_mode: 'quic',
        quic_desync: false,
        quic_repeats: 0,
      }),
    ).toEqual({
      preset: 'custom',
      mode: 'none',
      udp_mode: 'quic',
      quic_desync: false,
      quic_repeats: 0,
      auto_tune: false,
    });
  });
  it('removes adaptive routing when freezing a fixed transport program', () => {
    expect(
      customDesync({
        profiles: [],
        auto_tune: true,
        adaptive: { udp: true },
        fallback: 'Backup',
      }),
    ).toEqual({ profiles: [], auto_tune: false });
  });
  it.each([
    'fake_sni_pool="a.example,b.example"',
    'fake_sni_pool=a.example,b.example',
    'fake_sni_pool=["a.example","b.example"]',
  ])(
    'keeps existing SNI list syntax opaque until core expansion: %s',
    (strategy) => {
      const saved = JSON.stringify({
        strategy: `mode=fake_split ${strategy}`,
        auto_tune: false,
        seqovl: 0,
      });
      expect(loadDesync(saved, support)).toEqual({
        strategy: `mode=fake_split ${strategy}`,
        auto_tune: false,
        seqovl: 0,
      });
    },
  );
  it('preserves embedded source and explicit overrides for the core', () => {
    const options = loadDesync(
      '{"strategy":"mode=fake_split ttl=4 auto_tune=true seqovl=1","ttl":8,"auto_tune":false,"seqovl":0}',
      support,
    );
    expect(options).toEqual({
      strategy: 'mode=fake_split ttl=4 auto_tune=true seqovl=1',
      ttl: 8,
      auto_tune: false,
      seqovl: 0,
    });
    expect(validateDesync(options, support)).toBe(true);
    expect(importDesync(JSON.stringify(options), support)).toEqual(options);
    expect(importDesync(exportDesync({ seqovl: 0 }), support)).toEqual({
      strategy: 'seqovl=0',
    });
  });
  it.each([
    'mode=split mode=fake',
    'nonsense',
    'ttl=abc',
    'tlsrec_first=1',
    'strategy=mode=split',
  ])('leaves token syntax decisions to core: %s', (text) => {
    expect(importDesync(text, support)).toEqual({ strategy: text });
  });
  it.each([
    { ttl: '3' },
    { repeats: 17 },
    { unknown: true },
    { routing_mark: 1 },
    { mode: 'magic' },
    { adaptive: { max_attempts: 100 } },
  ])('validates portable schema fields %j', (options) => {
    expect(validateDesync(options, support)).not.toBe(true);
  });
  it('accepts additive modes, presets, nested keys and bounds from a future core', () => {
    const next = {
      ...support,
      schema: {
        ...support.schema,
        properties: {
          ...support.schema.properties,
          mode: { type: 'string', enum: ['new_tcp'] },
          preset: { type: 'string', enum: ['provider-profile'] },
          new_count: { type: 'integer', minimum: 2, maximum: 4 },
          new_options: {
            type: 'object',
            properties: { enabled: { type: 'boolean' } },
            additionalProperties: false,
          },
        },
      },
      preset_descriptions: [
        {
          name: 'provider-profile',
          title: 'Provider',
          family: 77,
          options: { mode: 'new_tcp', new_count: 3 },
        },
      ],
    };
    const options = importDesync(
      JSON.stringify({
        preset: 'provider-profile',
        new_count: 4,
        new_options: { enabled: false },
      }),
      next,
    );
    expect(validateDesync(options, next)).toBe(true);
    expect(customDesync({ ...options, mode: 'new_tcp' })).toMatchObject({
      mode: 'new_tcp',
      new_count: 4,
      new_options: { enabled: false },
      preset: 'custom',
      auto_tune: false,
    });
    expect(validateDesync({ ...options, new_count: 5 }, next)).not.toBe(true);
  });
  it('supports future union fields without knowing their option names', () => {
    const next = {
      ...support,
      schema: {
        ...support.schema,
        properties: {
          ...support.schema.properties,
          future_union: {
            oneOf: [
              { type: 'string', enum: ['default'] },
              { type: 'array', items: { type: 'integer', minimum: 0 } },
            ],
          },
        },
      },
    };
    expect(validateDesync({ future_union: 'default' }, next)).toBe(true);
    expect(validateDesync({ future_union: [0, 2] }, next)).toBe(true);
    expect(validateDesync({ future_union: [false] }, next)).not.toBe(true);
  });
  it('defers cross-field rules to the installed core', () => {
    expect(
      validateDesync({ mode: 'split', fake_tls_random: true }, support),
    ).toBe(true);
  });
  it('keeps unsupported core and platform reasons', () => {
    expect(validateDesync({}, { supported: false, reason: 'upgrade' })).toBe(
      'upgrade',
    );
    expect(
      validateDesync(
        { preset: 'fake' },
        { ...support, unsupported_modes: { fake: 'raw TCP unavailable' } },
      ),
    ).toContain('raw TCP unavailable');
  });
  it('bounds the strategy envelope', () => {
    expect(validateDesync({ strategy: 'x'.repeat(32769) }, support)).toContain(
      '32 KiB',
    );
    expect(() => importDesync('[]', support)).toThrow();
  });
});

it('keeps v2 raw strategy strings opaque while rejecting removed JSON fields', async () => {
  const { desyncV2Support } = await import(
    '../../../../../../tests/lib/desync.js'
  );
  expect(importDesync('preset=split auto_tune=false', desyncV2Support)).toEqual(
    { strategy: 'preset=split auto_tune=false' },
  );
  expect(() => importDesync('{"mode":"split"}', desyncV2Support)).toThrow(
    'mode',
  );
  expect(
    validateDesync(
      { profiles: [], auto_tune: false, socket: { wscale: 0 } },
      desyncV2Support,
    ),
  ).toBe(true);
});
