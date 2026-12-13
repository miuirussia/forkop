import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('../api', () => ({
  desyncApi: {
    start: vi.fn(),
    progress: vi.fn(),
    cancel: vi.fn(),
    diagnostics: vi.fn(),
    clear: vi.fn(),
    capabilities: vi.fn(),
    validate: vi.fn(),
    import: vi.fn(),
    custom: vi.fn(),
  },
}));
vi.mock('../../../../../helpers/showToast', () => ({ showToast: vi.fn() }));
import { desyncApi } from '../api';
import { renderDesyncDiagnostics } from '../diagnostics';
import {
  desyncSupport,
  desyncV2Support,
} from '../../../../../../tests/lib/desync.js';
import { customDesync, type DesyncPreset } from '../model';
import { renderDesyncEditor, validateDesyncEditor } from '../widget';
import { addDesyncOptions } from '../form';
import { bindInlineValidation } from '../../../../cbi/validation';
import { saveSectionModal } from '../../../../cbi/modal';

class NodeStub {
  children: Array<NodeStub | string> = [];
  value = '';
  textContent = '';
  disabled = false;
  checked = false;
  hidden = false;
  isConnected = true;
  validity = { badInput: false };
  onchange: (() => void) | null = null;
  listeners = new Map<string, Array<() => void>>();
  constructor(
    readonly tag: string,
    readonly attrs: Record<string, unknown> = {},
    children: unknown = [],
  ) {
    this.value = String(attrs.value || '');
    // LuCI serializes every non-null attribute, including disabled=false.
    this.disabled = attrs.disabled != null;
    this.append(...(Array.isArray(children) ? children : [children]));
    if (tag === 'select')
      this.value =
        (
          this.children.find(
            (child) => child instanceof NodeStub && !child.disabled,
          ) as NodeStub
        )?.value || '';
  }
  append(...children: unknown[]) {
    this.children.push(...(children as Array<NodeStub | string>));
    this.textContent = this.children
      .filter((child) => typeof child === 'string')
      .join('');
  }
  replaceChildren(...children: unknown[]) {
    this.children = [];
    this.append(...children);
  }
  setAttribute(key: string, value: unknown) {
    this.attrs[key] = value;
  }
  addEventListener(key: string, listener: () => void) {
    this.listeners.set(key, [...(this.listeners.get(key) || []), listener]);
  }
  dispatchEvent(event: Event) {
    for (const listener of this.listeners.get(event.type) || []) listener();
    return true;
  }
  click() {
    if (!this.disabled)
      (this.attrs.click as ((event: Event) => void) | undefined)?.(
        new Event('click', { cancelable: true }),
      );
  }
  change(value: string) {
    this.value = value;
    this.dispatchEvent(new Event('change'));
    this.onchange?.();
  }
  focus() {}
  select() {}
  checkValidity() {
    return true;
  }
  reportValidity() {
    return true;
  }
  querySelectorAll(selector: string) {
    return nodes(this).filter((node) => node.tag === selector);
  }
}
function nodes(root: NodeStub): NodeStub[] {
  return [
    root,
    ...root.children.flatMap((child) =>
      typeof child === 'string' ? [] : nodes(child),
    ),
  ];
}
function observationValues(root: NodeStub) {
  return nodes(root)
    .filter((node) => node.attrs.class === 'fkp-desync__observation-metrics')
    .flatMap((node) => nodes(node).filter((child) => child.tag === 'dd'))
    .map((node) => node.textContent);
}
function button(root: NodeStub, label: string) {
  const found = nodes(root).find(
    (node) => node.tag === 'button' && node.textContent === label,
  );
  if (!found) throw new Error(label);
  return found;
}
function tab(root: NodeStub, label: string) {
  const found = nodes(root).find(
    (node) => node.attrs.role === 'tab' && node.textContent === label,
  );
  if (!found) throw new Error(label);
  return found;
}
function pane(root: NodeStub, label: string) {
  const id = tab(root, label).attrs['aria-controls'];
  return nodes(root).find((node) => node.attrs.id === id)!;
}
function control(root: NodeStub, label: string) {
  const found = nodes(root).find((node) => node.attrs['aria-label'] === label);
  if (!found) throw new Error(label);
  return found;
}
function field(root: NodeStub, label: string) {
  const row = nodes(root).find(
    (node) =>
      node.tag === 'label' &&
      (node.children[0] as NodeStub)?.textContent === label,
  );
  return row?.children[1] as NodeStub;
}
function editor(protocols = ['tls', 'http', 'quic'], overrides = {}) {
  const source = new NodeStub('textarea', {
    value:
      '{"preset":"auto","auto_tune":true,"adaptive":{"max_attempts":2},"seqovl":0}',
  });
  const root = renderDesyncEditor(
    source as unknown as Node,
    source as unknown as HTMLTextAreaElement,
    's1',
    { ...desyncSupport, ...overrides, protocols },
  ) as unknown as NodeStub;
  return { root, source };
}
async function settle() {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

function pendingStrategy() {
  let resolve!: (options: Record<string, unknown>) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<Record<string, unknown>>((pass, fail) => {
    resolve = pass;
    reject = fail;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  vi.mocked(desyncApi.import)
    .mockReset()
    .mockImplementation(async (source) => JSON.parse(source));
  vi.mocked(desyncApi.validate).mockImplementation(async (options) => options);
  vi.mocked(desyncApi.custom).mockImplementation(async (options) =>
    customDesync(options),
  );
  vi.stubGlobal(
    'E',
    (tag: string, attrs: Record<string, unknown>, children: unknown) =>
      new NodeStub(tag, attrs, children),
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
describe('compact learning diagnostics', () => {
  beforeEach(() =>
    vi.stubGlobal('document', { documentElement: { lang: 'en' } }),
  );
  it('shows fallback state for TCP and UDP even without strategy scores', () => {
    const root = renderDesyncDiagnostics({
      outbounds: {
        Desync: {
          entries: { 'host:tcp.example:443': { fallback: true } },
          udp: {
            entries: { 'host:udp.example:443': { fallback: true } },
          },
        },
      },
    }) as unknown as NodeStub;
    expect(
      nodes(root).filter((node) => node.attrs.class === 'fkp-desync__fallback'),
    ).toHaveLength(2);
    expect(
      nodes(root).some((node) => node.textContent === 'tcp.example:443'),
    ).toBe(true);
    expect(
      nodes(root).some((node) => node.textContent === 'udp.example:443'),
    ).toBe(true);
  });
  it('keeps new diagnostics and protocol evidence in collapsed details with full IDs', () => {
    const id = 'chain:64b841123456';
    const root = renderDesyncDiagnostics({
      outbounds: {
        Adaptive: {
          entry_count: 87,
          active: 0,
          current: id,
          reason: 'connect: timeout',
          entries: {
            'host:example.org:443': {
              updated: new Date().toISOString(),
              strategies: {
                [id]: {
                  success: 169,
                  failure: 89,
                  handshakes: 200,
                  verified: 169,
                  diagnostics: {
                    phase: 'connect',
                    cause: 'timeout',
                    outcome: 'failure',
                    counts: { timeout: 4, reset: 2 },
                  },
                  protocols: {
                    stun: {
                      success: 2,
                      failure: 0,
                      diagnostics: {
                        phase: 'udp',
                        cause: 'unverified_response',
                        outcome: 'observed',
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    }) as unknown as NodeStub;
    const table = nodes(root).find((node) => node.tag === 'table')!;
    const text = nodes(table)
      .map((node) => node.textContent)
      .join(' ');
    expect(text).toContain('chain:64b841');
    expect(text).toContain('Server responses');
    expect(text).toContain('Verified transfers');
    expect(text).toContain('Errors');
    expect(text).not.toContain('169/89');
    expect(
      nodes(root).find((node) => node.tag === 'time')?.attrs.title,
    ).toBeTruthy();
    const details = nodes(root).find((node) => node.tag === 'details')!;
    expect(details.attrs.open).toBeUndefined();
    const detailText = nodes(details)
      .map((node) => node.textContent)
      .join(' ');
    expect(detailText).toContain(id);
    expect(detailText).toContain('Server responses');
    expect(detailText).toContain('Verified transfers');
    expect(detailText).toContain('Timeout');
    expect(detailText).toContain('Unverified response');
    expect(detailText).toContain('STUN');
  });
  it('uses the latest network aggregate without adding duplicate destination and group counters', () => {
    const observations = {
      strategies: {
        split: { handshakes: 411, verified: 2, success: 2, failure: 226 },
      },
      updated: '2026-12-07T10:59:16Z',
    };
    const root = renderDesyncDiagnostics({
      outbounds: {
        Desync: {
          entries_truncated: true,
          reason: 'initial probe budget exhausted',
          entries: {
            'global|route:old': {
              ...observations,
              updated: '2026-12-06T10:59:16Z',
              strategies: { old: { handshakes: 900, verified: 800 } },
            },
            'global|route:current': observations,
            'host:example.org:443|route:current': observations,
            'parent:example.org:443|route:current': observations,
            'subnet:192.0.2.0/24:443|route:current': observations,
          },
        },
      },
    }) as unknown as NodeStub;
    const summary = nodes(root).find(
      (node) => node.attrs.class === 'fkp-desync__network-summary',
    )!;
    expect(
      nodes(summary)
        .filter((node) => node.tag === 'dd')
        .map((node) => node.textContent),
    ).toEqual(['411', '2', '226']);
    const tbody = nodes(root).find((node) => node.tag === 'tbody')!;
    expect(tbody.children).toHaveLength(1);
    expect(nodes(tbody).find((node) => node.tag === 'code')?.textContent).toBe(
      'example.org:443',
    );
    const allText = nodes(root)
      .map((node) => node.textContent)
      .join(' ');
    expect(allText).toContain('No server response within the initial timeout.');
    expect(allText).toContain('Destination list truncated');
    expect(allText).toContain('parent:example.org:443|route:current');
    expect(allText).toContain('initial probe budget exhausted');
  });
  it('shows first responses and failures across all strategies even when the best strategy has no verified transfers', () => {
    const root = renderDesyncDiagnostics({
      outbounds: {
        Desync: {
          entries: {
            'host:example.org:443': {
              strategies: {
                first: { handshakes: 7, verified: 0, failure: 0 },
                second: { handshakes: 2, verified: 1, failure: 10 },
              },
            },
          },
        },
      },
    }) as unknown as NodeStub;
    const table = nodes(root).find((node) => node.tag === 'table')!;
    expect(observationValues(table)).toEqual(['9', '1', '10']);
    expect(nodes(table).some((node) => node.textContent === 'first')).toBe(
      true,
    );
  });
  it('does not present legacy successes as verified transfers or invent totals from partial destination records', () => {
    const root = renderDesyncDiagnostics({
      outbounds: {
        Legacy: {
          entries_truncated: true,
          entries: {
            'host:example.org:443': {
              strategies: { split: { success: 5, failure: 2 } },
            },
          },
        },
      },
    }) as unknown as NodeStub;
    expect(
      nodes(root).some(
        (node) => node.attrs.class === 'fkp-desync__network-summary',
      ),
    ).toBe(false);
    const table = nodes(root).find((node) => node.tag === 'table')!;
    expect(
      nodes(table).filter(
        (node) => node.attrs.title === 'Not reported by this core version',
      ),
    ).toHaveLength(2);
    const details = nodes(root).find((node) => node.tag === 'details')!;
    expect(
      nodes(details).some((node) => node.textContent === 'Successful checks'),
    ).toBe(true);
  });
  it('keeps destination details flat and groups shared records without rendering every strategy at once', () => {
    const root = renderDesyncDiagnostics({
      outbounds: {
        Desync: {
          entries: {
            'host:example.org:443|route:1': {
              strategies: {
                split: { handshakes: 7, verified: 0 },
                fake: { failure: 3 },
              },
            },
            'global|route:1': { strategies: { split: { failure: 9 } } },
            'parent:example.org:443|route:1': {
              strategies: { fake: { failure: 3 } },
            },
            'subnet:192.0.2.0/24:443|route:1': {
              strategies: { split: { failure: 2 } },
            },
          },
        },
      },
    }) as unknown as NodeStub;
    const details = nodes(root).filter((node) => node.tag === 'details');
    expect(details).toHaveLength(2);
    for (const detail of details)
      expect(
        nodes(detail).filter((node) => node.tag === 'details'),
      ).toHaveLength(1);
    const [destination, network] = details;
    const headings = () =>
      nodes(destination)
        .filter((node) => node.tag === 'h5')
        .map((node) => node.textContent);
    expect(headings()).toEqual(['split']);
    const strategy = field(destination, 'Strategy');
    strategy.change('fake');
    expect(headings()).toEqual(['fake']);
    expect(
      nodes(network)
        .filter((node) => node.tag === 'optgroup')
        .map((node) => node.attrs.label),
    ).toEqual(['Networks', 'Domains', 'Subnets']);
    const record = field(network, 'Shared record');
    record.change('parent:example.org:443|route:1');
    expect(
      nodes(network).find(
        (node) => node.attrs.class === 'fkp-desync__record-key',
      )?.textContent,
    ).toBe('parent:example.org:443|route:1');
    expect(
      nodes(network)
        .filter((node) => node.tag === 'h5')
        .map((node) => node.textContent),
    ).toEqual(['fake']);
  });
  it('summarizes pins, recent verified results and bans without hiding other observations', () => {
    const root = renderDesyncDiagnostics({
      outbounds: {
        Adaptive: {
          entries: {
            pinned: {
              pinned: 'fixed',
              strategies: {
                fixed: { success: 1, failure: 2 },
                other: { success: 100 },
              },
            },
            recent: {
              strategies: {
                old: { success: 100 },
                new: { success: 1, last_success: new Date().toISOString() },
              },
            },
            banned: {
              strategies: {
                blocked: {
                  success: 100,
                  banned_until: new Date(Date.now() + 60000).toISOString(),
                },
                available: { success: 1 },
              },
            },
          },
        },
      },
    }) as unknown as NodeStub;
    const tbody = nodes(root).find((node) => node.tag === 'tbody')!;
    const rows = tbody.children as NodeStub[];
    expect(
      nodes(rows[0]).find(
        (node) => node.attrs.class === 'fkp-desync__strategy-name',
      )?.textContent,
    ).toBe('fixed');
    expect(
      nodes(rows[1]).find(
        (node) => node.attrs.class === 'fkp-desync__strategy-name',
      )?.textContent,
    ).toBe('new');
    expect(
      nodes(rows[2]).find(
        (node) => node.attrs.class === 'fkp-desync__strategy-name',
      )?.textContent,
    ).toBe('available');
    expect(nodes(root).some((node) => node.textContent === 'blocked')).toBe(
      true,
    );
  });
});

describe('duration editing', () => {
  it.each([
    ['Learning timeout (for example 10s)', 'timeout', ['1', '10', '10s']],
    ['Learning lifetime (for example 24h)', 'ttl', ['2', '24', '24h']],
  ])('recovers while typing %s', (label, key, values) => {
    const source = new NodeStub('textarea', { value: '{"preset":"auto"}' });
    const root = renderDesyncEditor(
      source as unknown as Node,
      source as unknown as HTMLTextAreaElement,
      'duration',
      desyncV2Support,
    ) as unknown as NodeStub;
    const input = control(root, label);
    for (const value of values) {
      input.value = value;
      input.dispatchEvent(new Event('input'));
    }
    expect(JSON.parse(source.value).adaptive[key]).toBe(
      values[values.length - 1],
    );
    expect(validateDesyncEditor(source as unknown as Node)).toBe(true);
    expect(input.attrs['aria-invalid']).toBe('false');
    input.value = 'invalid';
    input.dispatchEvent(new Event('input'));
    expect(validateDesyncEditor(source as unknown as Node)).not.toBe(true);
    expect(JSON.parse(source.value).adaptive[key]).toBe(
      values[values.length - 1],
    );
    input.value = values[values.length - 1];
    input.dispatchEvent(new Event('input'));
    expect(validateDesyncEditor(source as unknown as Node)).toBe(true);
  });
});

describe('Desync editor and tuner', () => {
  it('offers only applicable catalogue profiles and drops ineligible selections when the transport changes', () => {
    const { root, source } = editor();
    const before = source.value;
    const checkboxes = () =>
      nodes(root).filter((node) => node.attrs.type === 'checkbox');
    expect(checkboxes().some((node) => node.value === 'GT1')).toBe(false);
    const split = checkboxes().find((node) => node.value === 'split')!;
    split.checked = true;
    split.dispatchEvent(new Event('change'));
    field(root, 'Protocol').change('http');
    expect(checkboxes().find((node) => node.value === 'split')?.checked).toBe(
      true,
    );
    field(root, 'Search candidate profiles').change('no matches');
    field(root, 'Search candidate profiles').dispatchEvent(new Event('input'));
    field(root, 'Protocol').change('quic');
    expect(button(root, 'Use selected profiles').disabled).toBe(true);
    field(root, 'Search candidate profiles').change('');
    field(root, 'Search candidate profiles').dispatchEvent(new Event('input'));
    expect(checkboxes().map((node) => node.value)).toEqual([
      'GT1',
      'GT2',
      'GT3',
      'GT4',
    ]);
    checkboxes()[0].checked = true;
    checkboxes()[0].dispatchEvent(new Event('change'));
    field(root, 'Protocol').change('tls');
    expect(button(root, 'Use selected profiles').disabled).toBe(true);
    expect(checkboxes().find((node) => node.value === 'split')?.checked).toBe(
      false,
    );
    field(root, 'Protocol').change('quic');
    expect(checkboxes().every((node) => !node.checked)).toBe(true);
    expect(source.value).toBe(before);
  });

  it.each([
    ['tls', 'quic', 'split', 'GT1'],
    ['quic', 'tls', 'GT1', 'split'],
  ])(
    'refuses stale catalogue candidates after changing %s to %s and permits a matching replacement',
    async (from, to, previous, next) => {
      const { root, source } = editor();
      const before = source.value;
      field(root, 'Protocol').change(from);
      const split = nodes(root).find(
        (node) => node.attrs.type === 'checkbox' && node.value === previous,
      )!;
      split.checked = true;
      split.dispatchEvent(new Event('change'));
      button(root, 'Use selected profiles').click();
      field(root, 'Protocol').change(to);
      field(root, 'Test target').value = 'example.org:443';
      button(root, 'Find a strategy').click();
      await settle();
      expect(desyncApi.start).not.toHaveBeenCalled();
      expect(
        nodes(root).some(
          (node) => node.textContent === 'Enter candidates for this protocol',
        ),
      ).toBe(true);
      const gt = nodes(root).find(
        (node) => node.attrs.type === 'checkbox' && node.value === next,
      )!;
      gt.checked = true;
      gt.dispatchEvent(new Event('change'));
      button(root, 'Use selected profiles').click();
      vi.mocked(desyncApi.start).mockResolvedValueOnce({
        id: '1-2-3',
        state: 'completed',
        results: [],
      });
      button(root, 'Find a strategy').click();
      await settle();
      expect(desyncApi.start).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          protocol: to,
          candidates: [{ preset: next, auto_tune: false }],
        }),
      );
      expect(source.value).toBe(before);
    },
  );

  it('keeps an explicitly enabled TCP mechanism in a manually overridden UDP profile', async () => {
    const { root, source } = editor();
    const before = source.value;
    const options = { preset: 'GT1', mode: 'split', auto_tune: false };
    field(root, 'Candidates (JSON array; empty uses protocol defaults)').value =
      JSON.stringify([options]);
    field(root, 'Test target').value = 'example.org:443';
    vi.mocked(desyncApi.start).mockResolvedValueOnce({
      id: '1-2-3',
      state: 'completed',
      results: [],
    });
    button(root, 'Find a strategy').click();
    await settle();
    expect(desyncApi.start).toHaveBeenCalledWith(
      expect.objectContaining({ protocol: 'tls', candidates: [options] }),
    );
    expect(source.value).toBe(before);
  });

  it('pages and searches the candidate catalogue while keeping selections across filters', () => {
    const { root, source } = editor();
    const before = source.value;
    const checkboxes = () =>
      nodes(root).filter((node) => node.attrs.type === 'checkbox');
    expect(checkboxes()).toHaveLength(30);
    const first = checkboxes()[0];
    first.checked = true;
    first.dispatchEvent(new Event('change'));
    button(root, 'Show more profiles').click();
    expect(checkboxes()).toHaveLength(60);
    const search = field(root, 'Search candidate profiles');
    search.value = 'zapret-484';
    search.dispatchEvent(new Event('input'));
    expect(checkboxes()).toHaveLength(1);
    checkboxes()[0].checked = true;
    checkboxes()[0].dispatchEvent(new Event('change'));
    field(root, 'Profile family').change('1');
    expect(checkboxes()).toHaveLength(0);
    button(root, 'Use selected profiles').click();
    expect(
      JSON.parse(
        field(root, 'Candidates (JSON array; empty uses protocol defaults)')
          .value,
      ),
    ).toEqual([
      { preset: first.value, auto_tune: false },
      { preset: 'zapret-484', auto_tune: false },
    ]);
    expect(source.value).toBe(before);
  });

  it('enforces candidate selection limits without dropping selected profiles', () => {
    const { root } = editor(undefined, {
      probe_limits: { candidates: 2, repetitions: 3 },
    });
    const checkboxes = nodes(root).filter(
      (node) => node.attrs.type === 'checkbox',
    );
    for (const input of checkboxes.slice(0, 2)) {
      input.checked = true;
      input.dispatchEvent(new Event('change'));
    }
    expect(checkboxes[2].disabled).toBe(true);
    expect(checkboxes[0].disabled).toBe(false);
    checkboxes[0].checked = false;
    checkboxes[0].dispatchEvent(new Event('change'));
    expect(checkboxes[2].disabled).toBe(false);
  });

  it('fills a broader candidate set with representatives from every available family', async () => {
    const { root } = editor();
    button(root, 'Use a sample of profile families').click();
    await settle();
    const candidates = JSON.parse(
      field(root, 'Candidates (JSON array; empty uses protocol defaults)')
        .value,
    );
    expect(candidates).toHaveLength(29);
    expect(
      new Set(
        candidates
          .map(
            (candidate: { preset: string }) =>
              desyncSupport.preset_descriptions.find(
                (entry: DesyncPreset) => entry.name === candidate.preset,
              )?.family,
          )
          .filter(Boolean),
      ).size,
    ).toBe(23);
  });

  it('pages and filters a large result set without losing the matching strategy', async () => {
    const { root } = editor();
    vi.mocked(desyncApi.start).mockResolvedValueOnce({
      id: '1-2-3',
      state: 'completed',
      results: Array.from({ length: 32 }, (_, candidate) => ({
        candidate,
        options: { preset: `zapret-${candidate + 1}` },
        success: candidate % 2 === 0,
      })),
    });
    field(root, 'Test target').value = 'example.org:443';
    button(root, 'Find a strategy').click();
    await settle();
    const cards = () =>
      nodes(root).filter((node) => node.attrs.class === 'fkp-desync__result');
    expect(cards()).toHaveLength(8);
    expect(
      nodes(cards()[0]).find((node) => node.tag === 'details')?.attrs.open,
    ).toBeUndefined();
    button(root, 'Next results').click();
    expect(cards()).toHaveLength(8);
    field(root, 'Show results').change('failed');
    expect(
      cards().every((card) => button(card, 'Use this strategy').disabled),
    ).toBe(true);
    const search = field(root, 'Search test results');
    search.value = 'zapret-32';
    search.dispatchEvent(new Event('input'));
    expect(cards()).toHaveLength(1);
    expect(
      nodes(cards()[0]).find((node) => node.tag === 'pre')?.textContent,
    ).toContain('zapret-32');
  });
  it('starts Adaptive with one learning strategy and separate SNI/Host overrides', async () => {
    const { root } = editor();
    vi.mocked(desyncApi.start).mockResolvedValueOnce({
      id: '1-2-3',
      state: 'completed',
      results: [],
    });
    field(root, 'Probe mode').change('adaptive');
    field(root, 'Protocol').change('http');
    field(root, 'Test target').value = 'https://192.0.2.1/';
    field(root, 'Server name (SNI)').value = 'example.org';
    field(root, 'HTTP Host override').value = 'www.example.org';
    button(root, 'Find a strategy').click();
    await settle();
    expect(desyncApi.start).toHaveBeenCalledWith(
      expect.objectContaining({
        probe_mode: 'adaptive',
        protocol: 'http',
        sni: 'example.org',
        http_host: 'www.example.org',
        candidates: [{ preset: 'auto', auto_tune: true }],
      }),
    );
  });

  it('tests the current Adaptive form without flattening its retry options', async () => {
    const { root } = editor();
    field(root, 'Probe mode').change('adaptive');
    button(root, 'Test the current form strategy').click();
    await settle();
    expect(desyncApi.custom).not.toHaveBeenCalled();
    expect(
      JSON.parse(
        field(root, 'Candidates (JSON array; empty uses protocol defaults)')
          .value,
      ),
    ).toEqual([
      expect.objectContaining({
        auto_tune: true,
        adaptive: { max_attempts: 2 },
      }),
    ]);
  });

  it('rejects Adaptive over QUIC before starting a job', async () => {
    const { root } = editor();
    field(root, 'Probe mode').change('adaptive');
    field(root, 'Protocol').change('quic');
    field(root, 'Test target').value = 'example.org:443';
    button(root, 'Find a strategy').click();
    await settle();
    expect(desyncApi.start).not.toHaveBeenCalled();
    expect(
      nodes(root).some((node) => node.textContent.includes('TCP-only')),
    ).toBe(true);
  });

  it('keeps direct Sweep results as a baseline and copies only successful desync candidates', async () => {
    const { root } = editor();
    vi.mocked(desyncApi.start).mockResolvedValueOnce({
      id: '1-2-3',
      state: 'completed',
      improved_over_direct: true,
      results: [
        {
          candidate: -1,
          options: { mode: 'none' },
          baseline: true,
          success: true,
        },
        {
          candidate: 0,
          options: { mode: 'split', auto_tune: false },
          selected: true,
          success: true,
        },
      ],
    });
    field(root, 'Probe mode').change('sweep');
    field(root, 'Test target').value = 'example.org:443';
    button(root, 'Find a strategy').click();
    await settle();
    expect(desyncApi.start).toHaveBeenCalledWith(
      expect.objectContaining({ probe_mode: 'sweep' }),
    );
    const choices = nodes(root).filter(
      (node) =>
        node.tag === 'button' && node.textContent === 'Use this strategy',
    );
    expect(choices.map((node) => node.disabled)).toEqual([true, false]);
    expect(
      nodes(root).some((node) =>
        node.textContent.includes('improved reliability'),
      ),
    ).toBe(true);
  });

  it('hides unsupported modes for older cores and discards HTTP Host after changing protocol', async () => {
    const legacy = editor(['tls', 'http'], { probe_modes: undefined });
    expect(field(legacy.root, 'Probe mode')).toBeUndefined();
    const { root } = editor();
    vi.mocked(desyncApi.start).mockResolvedValueOnce({
      id: '1-2-3',
      state: 'completed',
      results: [],
    });
    field(root, 'Protocol').change('http');
    field(root, 'HTTP Host override').value = 'example.org';
    field(root, 'Protocol').change('tls');
    field(root, 'Test target').value = 'example.org:443';
    button(root, 'Find a strategy').click();
    await settle();
    expect(desyncApi.start).toHaveBeenCalledWith(
      expect.not.objectContaining({ http_host: expect.anything() }),
    );
  });

  it.each([
    'mode=fake_split auto_tune=false',
    '{"strategy":"mode=fake_split","auto_tune":false}',
  ])(
    'blocks saving the previous strategy during import of %s',
    async (text) => {
      const stored = '{"preset":"split","auto_tune":false}';
      const writes = vi.fn();
      vi.stubGlobal('uci', { get: () => stored, set: writes });
      vi.mocked(desyncApi.capabilities).mockResolvedValue(desyncSupport);
      const source = Object.assign(new NodeStub('textarea'), {
        tagName: 'TEXTAREA',
      });
      const option = {
        renderWidget: () => source,
        depends: vi.fn(),
        getUIElement: () => ({ node: source }),
      } as unknown as CBIOption;
      addDesyncOptions({ taboption: () => option } as unknown as CBISection);
      source.value = String(await option.load('s1'));
      const root = (await option.renderWidget(
        's1',
        '0',
        source.value,
      )) as unknown as NodeStub;
      const map = { save: () => option.write('s1', source.value) };
      const section = {
        getActiveModalMap: () => ({ querySelector: () => null }),
        handleModalCancel: vi.fn(),
      } as unknown as CBISection;
      vi.stubGlobal('dom', { findClassInstance: () => map });
      const save = () =>
        saveSectionModal(section, map as unknown as CBIMap, new Event('click'));
      const imported = pendingStrategy();
      vi.mocked(desyncApi.import).mockReturnValueOnce(imported.promise);
      control(root, 'Strategy import or export').value = text;
      button(root, 'Import strategy').click();

      // A save validation RPC could finish before the pending import reply.
      expect(await save()).toBe(false);
      expect(writes).not.toHaveBeenCalled();
      expect(section.handleModalCancel).not.toHaveBeenCalled();
      expect(desyncApi.validate).not.toHaveBeenCalled();
      expect(option.validate('s1', source.value)).toContain('Resolving');
      expect(JSON.parse(source.value)).toEqual(JSON.parse(stored));

      const options = { preset: 'fake_split', auto_tune: false };
      imported.resolve(options);
      await settle();
      expect(option.validate('s1', source.value)).toBe(true);
      expect(await save()).toBe(true);
      expect(writes).toHaveBeenCalledExactlyOnceWith(
        'forkop',
        's1',
        'desync_options',
        JSON.stringify(options),
      );
      expect(section.handleModalCancel).toHaveBeenCalledTimes(1);
    },
  );
  it('releases a failed import and permits a retry without changing the old strategy', async () => {
    const { root, source } = editor();
    const before = source.value;
    const imported = pendingStrategy();
    vi.mocked(desyncApi.import).mockReturnValueOnce(imported.promise);
    control(root, 'Strategy import or export').value = 'mode=split';
    button(root, 'Import strategy').click();
    expect(validateDesyncEditor(source as unknown as Node)).toContain(
      'Resolving',
    );
    imported.reject(new Error('core unavailable'));
    await settle();
    expect(source.value).toBe(before);
    expect(validateDesyncEditor(source as unknown as Node)).toBe(true);
    expect(
      nodes(root).some((n) => n.textContent.includes('core unavailable')),
    ).toBe(true);

    const retry = pendingStrategy();
    vi.mocked(desyncApi.import).mockReturnValueOnce(retry.promise);
    button(root, 'Import strategy').click();
    expect(validateDesyncEditor(source as unknown as Node)).toContain(
      'Resolving',
    );
    retry.resolve({ preset: 'split', auto_tune: false });
    await settle();
    expect(JSON.parse(source.value)).toEqual({
      preset: 'split',
      auto_tune: false,
    });
    expect(validateDesyncEditor(source as unknown as Node)).toBe(true);
  });
  it.each(['success', 'failure'])(
    'does not let a stale import %s unblock a newer import or Custom request',
    async (outcome) => {
      for (const next of ['import', 'custom']) {
        const { root, source } = editor();
        const before = source.value;
        const old = pendingStrategy();
        const latest = pendingStrategy();
        vi.mocked(desyncApi.import).mockReturnValueOnce(old.promise);
        const exchange = control(root, 'Strategy import or export');
        exchange.value = 'mode=split';
        button(root, 'Import strategy').click();
        if (next === 'import') {
          vi.mocked(desyncApi.import).mockReturnValueOnce(latest.promise);
          exchange.value = 'mode=tlsrec';
          exchange.dispatchEvent(new Event('input'));
          button(root, 'Import strategy').click();
        } else {
          vi.mocked(desyncApi.custom).mockReturnValueOnce(latest.promise);
          control(root, 'Strategy profile').change('custom');
        }
        expect(validateDesyncEditor(source as unknown as Node)).toContain(
          'Resolving',
        );
        if (outcome === 'success') old.resolve({ mode: 'split' });
        else old.reject(new Error('stale import failure'));
        await settle();
        expect(source.value).toBe(before);
        expect(validateDesyncEditor(source as unknown as Node)).toContain(
          'Resolving',
        );
        const options = { preset: 'custom', mode: 'tlsrec', auto_tune: false };
        latest.resolve(options);
        await settle();
        expect(JSON.parse(source.value)).toEqual(options);
        expect(validateDesyncEditor(source as unknown as Node)).toBe(true);
      }
    },
  );
  it.each(['success', 'failure'])(
    'ignores a late import %s after a newer import has already completed',
    async (outcome) => {
      const { root, source } = editor();
      const old = pendingStrategy();
      const latest = pendingStrategy();
      vi.mocked(desyncApi.import)
        .mockReturnValueOnce(old.promise)
        .mockReturnValueOnce(latest.promise);
      const exchange = control(root, 'Strategy import or export');
      exchange.value = 'mode=split';
      button(root, 'Import strategy').click();
      exchange.value = 'mode=tlsrec';
      button(root, 'Import strategy').click();
      const options = { preset: 'tlsrec', auto_tune: false };
      latest.resolve(options);
      await settle();
      expect(validateDesyncEditor(source as unknown as Node)).toBe(true);
      if (outcome === 'success') old.resolve({ preset: 'split' });
      else old.reject(new Error('stale import failure'));
      await settle();
      expect(JSON.parse(source.value)).toEqual(options);
      expect(validateDesyncEditor(source as unknown as Node)).toBe(true);
      expect(
        nodes(root).some((n) => n.textContent.includes('stale import failure')),
      ).toBe(false);
    },
  );
  it.each(['success', 'failure'])(
    'does not let a stale Custom %s unblock a newer import',
    async (outcome) => {
      const { root, source } = editor();
      const before = source.value;
      const custom = pendingStrategy();
      const imported = pendingStrategy();
      vi.mocked(desyncApi.custom).mockReturnValueOnce(custom.promise);
      vi.mocked(desyncApi.import).mockReturnValueOnce(imported.promise);
      control(root, 'Strategy profile').change('custom');
      control(root, 'Strategy import or export').value = 'mode=tlsrec';
      button(root, 'Import strategy').click();
      if (outcome === 'success') custom.resolve({ preset: 'custom' });
      else custom.reject(new Error('stale Custom failure'));
      await settle();
      expect(source.value).toBe(before);
      expect(validateDesyncEditor(source as unknown as Node)).toContain(
        'Resolving',
      );
      imported.reject(new Error('import failed'));
      await settle();
      expect(source.value).toBe(before);
      expect(validateDesyncEditor(source as unknown as Node)).toBe(true);
      expect(
        nodes(root).some((n) => n.textContent.includes('stale Custom failure')),
      ).toBe(false);
    },
  );
  it.each(['form', 'exchange'])(
    'releases pending import on newer %s edits even before its reply',
    async (kind) => {
      const { root, source } = editor();
      const imported = pendingStrategy();
      vi.mocked(desyncApi.import).mockReturnValueOnce(imported.promise);
      const exchange = control(root, 'Strategy import or export');
      exchange.value = 'mode=split';
      button(root, 'Import strategy').click();
      expect(validateDesyncEditor(source as unknown as Node)).toContain(
        'Resolving',
      );
      if (kind === 'form') control(root, 'TCP mode').change('tlsrec');
      else {
        exchange.value = 'mode=tlsrec';
        exchange.dispatchEvent(new Event('input'));
      }
      const before = source.value;
      expect(validateDesyncEditor(source as unknown as Node)).toBe(true);
      imported.reject(new Error('stale import failure'));
      await settle();
      expect(source.value).toBe(before);
      expect(validateDesyncEditor(source as unknown as Node)).toBe(true);
    },
  );
  it.each(['valid', 'chain', 'number', 'raw', 'reverted'])(
    'keeps UCI and the dialog intact after a newer %s edit during save, then allows a retry',
    async (kind) => {
      const stored = '{"preset":"split"}';
      let saved = stored;
      const writes = vi.fn(
        (_package: string, _section: string, _key: string, value: string) => {
          saved = value;
        },
      );
      vi.stubGlobal('uci', { get: () => saved, set: writes });
      vi.mocked(desyncApi.capabilities).mockResolvedValue(desyncSupport);
      const source = Object.assign(new NodeStub('textarea'), {
        tagName: 'TEXTAREA',
      });
      const option = {
        renderWidget: () => source,
        depends: vi.fn(),
        getUIElement: () => ({ node: source }),
      } as unknown as CBIOption;
      addDesyncOptions({ taboption: () => option } as unknown as CBISection);
      source.value = String(await option.load('s1'));
      const root = (await option.renderWidget(
        's1',
        '0',
        source.value,
      )) as unknown as NodeStub;
      source.value = '{"mode":"split","auto_tune":false}';
      source.dispatchEvent(new Event('input'));
      let finish!: (options: Record<string, unknown>) => void;
      vi.mocked(desyncApi.validate).mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      );
      const parent = { load: vi.fn(), reset: vi.fn() };
      const map = {
        save: () => option.write('s1', source.value),
        parent,
      };
      const modalNode = { querySelector: () => null };
      const section = {
        getActiveModalMap: () => modalNode,
        handleModalCancel: vi.fn(),
      } as unknown as CBISection;
      vi.stubGlobal('dom', { findClassInstance: () => map });
      const saving = saveSectionModal(
        section,
        map as unknown as CBIMap,
        new Event('click'),
      );
      expect(desyncApi.validate).toHaveBeenCalledWith({
        mode: 'split',
        auto_tune: false,
      });
      if (kind === 'valid' || kind === 'reverted') {
        control(root, 'TCP mode').change('tlsrec');
        if (kind === 'reverted') control(root, 'TCP mode').change('split');
      } else if (kind === 'chain') {
        control(root, 'Zapret stages (JSON array)').change('[{"kind":');
      } else if (kind === 'number') {
        const input = control(root, 'Fake packet TTL');
        input.validity.badInput = true;
        input.change('');
      } else {
        source.value = '{"mode":';
        source.dispatchEvent(new Event('input'));
      }
      const latest = source.value;
      finish({ mode: 'split', auto_tune: false });
      expect(await saving).toBe(false);
      expect(saved).toBe(stored);
      expect(writes).not.toHaveBeenCalled();
      expect(section.handleModalCancel).not.toHaveBeenCalled();
      expect(parent.load).not.toHaveBeenCalled();
      expect(parent.reset).not.toHaveBeenCalled();
      expect(source.value).toBe(latest);

      source.value = '{"mode":"tlsrec","auto_tune":false}';
      source.dispatchEvent(new Event('input'));
      expect(
        await saveSectionModal(
          section,
          map as unknown as CBIMap,
          new Event('click'),
        ),
      ).toBe(true);
      expect(writes).toHaveBeenCalledTimes(1);
      expect(JSON.parse(saved)).toEqual({
        mode: 'tlsrec',
        auto_tune: false,
      });
      expect(section.handleModalCancel).toHaveBeenCalledTimes(1);
    },
  );
  it.each(['oneOf', 'anyOf', 'allOf'] as const)(
    'round-trips scalar and composite JSON textarea values described by %s',
    (union) => {
      const { root, source } = editor(undefined, {
        schema: {
          ...desyncSupport.schema,
          properties: {
            ...desyncSupport.schema.properties,
            future_value: {
              [union]:
                union === 'allOf'
                  ? [{}]
                  : [
                      { type: 'string' },
                      { type: 'number' },
                      { type: 'boolean' },
                      { type: 'array' },
                      { type: 'object' },
                    ],
            },
          },
        },
      });
      const input = control(root, 'future_value');
      expect(input.tag).toBe('textarea');
      for (const value of [
        'default',
        '0',
        'false',
        '',
        false,
        0,
        [],
        [false, 0, '0'],
        { enabled: false, count: 0, label: '0' },
      ]) {
        source.value = JSON.stringify({ future_value: value });
        source.dispatchEvent(new Event('input'));
        expect(input.value).toBe(JSON.stringify(value));
        input.change(`${input.value} `);
        expect(validateDesyncEditor(source as unknown as Node)).toBe(true);
        expect(JSON.parse(source.value)).toEqual({ future_value: value });
        control(root, 'TCP mode').change('split');
        expect(input.value).toBe(JSON.stringify(value));
        expect(JSON.parse(source.value).future_value).toEqual(value);
      }
    },
  );
  it('imports runtime-advertised token names through core and preserves its syntax errors', async () => {
    const { root, source } = editor(undefined, {
      schema: {
        ...desyncSupport.schema,
        properties: {
          ...desyncSupport.schema.properties,
          http2_padding: { type: 'integer', minimum: 0 },
        },
      },
    });
    const raw = 'http2_padding=0 auto_tune=false';
    const expanded = { preset: 'auto', http2_padding: 0, auto_tune: false };
    vi.mocked(desyncApi.import).mockResolvedValueOnce(expanded);
    control(root, 'Strategy import or export').value = raw;
    button(root, 'Import strategy').click();
    await settle();
    expect(desyncApi.import).toHaveBeenCalledExactlyOnceWith(raw);
    expect(JSON.parse(source.value)).toEqual(expanded);
    control(root, 'Strategy import or export').value = 'repeats=1.0';
    vi.mocked(desyncApi.import).mockRejectedValueOnce(
      new Error('repeats must be an integer'),
    );
    button(root, 'Import strategy').click();
    await settle();
    expect(JSON.parse(source.value)).toEqual(expanded);
    expect(
      nodes(root).some(
        (n) =>
          n.attrs.role === 'alert' &&
          n.textContent.includes('repeats must be an integer'),
      ),
    ).toBe(true);
  });
  it('exports manually edited embedded strategies only after core expansion', async () => {
    const { root, source } = editor();
    source.value =
      '{"strategy":"mode=split repeats=1","auto_tune":false,"seqovl":0}';
    source.dispatchEvent(new Event('input'));
    const expanded = {
      preset: 'auto',
      mode: 'split',
      repeats: 1,
      auto_tune: false,
      seqovl: 0,
    };
    vi.mocked(desyncApi.import).mockResolvedValueOnce(expanded);
    button(root, 'Export string').click();
    await settle();
    expect(desyncApi.import).toHaveBeenCalledWith(source.value);
    const text = control(root, 'Strategy import or export').value;
    expect(text).toContain('seqovl=0');
    expect(text).not.toContain('strategy=');
  });

  it('does not replace newer exchange input after raw import validation', async () => {
    const { root, source } = editor();
    const before = source.value;
    let finish!: (options: Record<string, unknown>) => void;
    vi.mocked(desyncApi.import).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const exchange = control(root, 'Strategy import or export');
    exchange.value = 'mode=split';
    button(root, 'Import strategy').click();
    exchange.value = 'mode=tlsrec';
    exchange.dispatchEvent(new Event('input'));
    finish({ preset: 'auto', mode: 'split' });
    await settle();
    expect(source.value).toBe(before);
    expect(exchange.value).toBe('mode=tlsrec');
  });
  it('keeps the latest export choice when embedded expansion replies arrive out of order', async () => {
    const { root, source } = editor();
    source.value = '{"strategy":"mode=split"}';
    source.dispatchEvent(new Event('input'));
    const finish: Array<(options: Record<string, unknown>) => void> = [];
    vi.mocked(desyncApi.import).mockImplementation(
      () =>
        new Promise((resolve) => {
          finish.push(resolve);
        }),
    );
    button(root, 'Export JSON').click();
    button(root, 'Export string').click();
    finish[1]({ preset: 'auto', mode: 'split' });
    await settle();
    const exchange = control(root, 'Strategy import or export');
    const latest = exchange.value;
    expect(latest).toContain('mode="split"');
    finish[0]({ preset: 'auto', mode: 'split' });
    await settle();
    expect(exchange.value).toBe(latest);
  });
  it('resolves Custom through core using the complete current strategy and blocks premature saves', async () => {
    let finish!: (options: Record<string, unknown>) => void;
    vi.mocked(desyncApi.custom).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const { root, source } = editor();
    const options = {
      preset: 'fake_split',
      mode: 'split',
      auto_tune: false,
      seqovl: 0,
      fake_tls_random: false,
    };
    source.value = JSON.stringify(options);
    source.dispatchEvent(new Event('input'));
    const profile = control(root, 'Strategy profile');
    profile.value = 'custom';
    profile.dispatchEvent(new Event('input'));
    profile.dispatchEvent(new Event('change'));
    expect(desyncApi.custom).toHaveBeenCalledExactlyOnceWith(options);
    expect(JSON.parse(source.value)).toEqual(options);
    expect(validateDesyncEditor(source as unknown as Node)).toContain(
      'Resolving',
    );
    const fixed = {
      ...options,
      preset: 'custom',
      split_pos: 'midsld',
      udp_mode: 'none',
    };
    finish(fixed);
    await settle();
    expect(JSON.parse(source.value)).toEqual(fixed);
    expect(validateDesyncEditor(source as unknown as Node)).toBe(true);
    expect(JSON.parse(source.value)).not.toHaveProperty('ttl');
    expect(JSON.parse(source.value)).not.toHaveProperty('fooling');
  });
  it.each(['valid', 'chain', 'number', 'raw', 'preset'])(
    'keeps newer %s edits after a Custom normalization response',
    async (kind) => {
      let finish!: (options: Record<string, unknown>) => void;
      vi.mocked(desyncApi.custom).mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      );
      const { root, source } = editor();
      control(root, 'Strategy profile').change('custom');
      if (kind === 'valid') control(root, 'TCP mode').change('tlsrec');
      else if (kind === 'chain')
        control(root, 'Zapret stages (JSON array)').change('[{"kind":');
      else if (kind === 'number') {
        const input = control(root, 'Fake packet TTL');
        input.validity.badInput = true;
        input.change('');
      } else if (kind === 'raw') {
        source.value = '{"mode":';
        source.dispatchEvent(new Event('input'));
      } else control(root, 'Strategy profile').change('GT2');
      const before = source.value;
      const validation = validateDesyncEditor(source as unknown as Node);
      finish({ preset: 'custom', mode: 'split', auto_tune: false });
      await settle();
      expect(source.value).toBe(before);
      expect(validateDesyncEditor(source as unknown as Node)).toBe(validation);
    },
  );
  it('keeps the original strategy on normalization errors and allows a retry', async () => {
    vi.mocked(desyncApi.custom).mockRejectedValueOnce(
      new Error('core unavailable'),
    );
    const { root, source } = editor();
    const before = source.value;
    control(root, 'Strategy profile').change('custom');
    await settle();
    expect(source.value).toBe(before);
    expect(validateDesyncEditor(source as unknown as Node)).toContain(
      'core unavailable',
    );
    control(root, 'Strategy profile').change('custom');
    await settle();
    expect(JSON.parse(source.value)).toMatchObject({
      preset: 'custom',
      auto_tune: false,
    });
    expect(validateDesyncEditor(source as unknown as Node)).toBe(true);
  });
  it('ignores an old normalization error after newer edits', async () => {
    let reject!: (reason: Error) => void;
    vi.mocked(desyncApi.custom).mockImplementationOnce(
      () =>
        new Promise((_, fail) => {
          reject = fail;
        }),
    );
    const { root, source } = editor();
    control(root, 'Strategy profile').change('custom');
    control(root, 'TCP mode').change('tlsrec');
    const before = source.value;
    reject(new Error('old failure'));
    await settle();
    expect(source.value).toBe(before);
    expect(validateDesyncEditor(source as unknown as Node)).toBe(true);
  });
  it.each(['', '[{"preset":"tlsrec"}]'])(
    'rejects probe start while current-candidate normalization is pending over %s',
    async (previous) => {
      const { root } = editor();
      const candidates = field(
        root,
        'Candidates (JSON array; empty uses protocol defaults)',
      );
      candidates.value = previous;
      field(root, 'Test target').value = 'example.org:443';
      const normalized = pendingStrategy();
      vi.mocked(desyncApi.custom).mockReturnValueOnce(normalized.promise);
      button(root, 'Test the current form strategy').click();
      button(root, 'Find a strategy').click();
      expect(desyncApi.start).not.toHaveBeenCalled();
      expect(candidates.value).toBe(previous);

      const fixed = { preset: 'custom', mode: 'disorder', auto_tune: false };
      normalized.resolve(fixed);
      await settle();
      expect(JSON.parse(candidates.value)).toEqual([fixed]);
      vi.mocked(desyncApi.start).mockResolvedValueOnce({
        id: '1-2-3',
        state: 'completed',
        results: [],
      });
      button(root, 'Find a strategy').click();
      await settle();
      expect(desyncApi.start).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ candidates: [fixed] }),
      );
      expect(JSON.parse(candidates.value)).toEqual([fixed]);
    },
  );
  it('releases failed current-candidate normalization and blocks Start again during its retry', async () => {
    const { root } = editor();
    field(root, 'Test target').value = 'example.org:443';
    const candidates = field(
      root,
      'Candidates (JSON array; empty uses protocol defaults)',
    );
    candidates.value = '[{"preset":"tlsrec"}]';
    const failed = pendingStrategy();
    vi.mocked(desyncApi.custom).mockReturnValueOnce(failed.promise);
    button(root, 'Test the current form strategy').click();
    failed.reject(new Error('candidate normalization failed'));
    await settle();
    expect(candidates.value).toBe('[{"preset":"tlsrec"}]');
    expect(
      nodes(root).some((node) =>
        node.textContent.includes('candidate normalization failed'),
      ),
    ).toBe(true);
    vi.mocked(desyncApi.start).mockResolvedValue({
      id: '1-2-3',
      state: 'completed',
      results: [],
    });
    button(root, 'Find a strategy').click();
    await settle();
    expect(desyncApi.start).toHaveBeenCalledTimes(1);

    const retry = pendingStrategy();
    vi.mocked(desyncApi.custom).mockReturnValueOnce(retry.promise);
    button(root, 'Test the current form strategy').click();
    button(root, 'Find a strategy').click();
    expect(desyncApi.start).toHaveBeenCalledTimes(1);
    const fixed = { preset: 'custom', mode: 'split', auto_tune: false };
    retry.resolve(fixed);
    await settle();
    button(root, 'Find a strategy').click();
    await settle();
    expect(desyncApi.start).toHaveBeenLastCalledWith(
      expect.objectContaining({ candidates: [fixed] }),
    );
  });
  it.each(['success', 'failure'])(
    'a stale current-candidate %s cannot release a newer operation or relabel a started probe',
    async (outcome) => {
      const { root } = editor();
      field(root, 'Test target').value = 'example.org:443';
      const old = pendingStrategy(),
        latest = pendingStrategy();
      vi.mocked(desyncApi.custom)
        .mockReturnValueOnce(old.promise)
        .mockReturnValueOnce(latest.promise);
      button(root, 'Test the current form strategy').click();
      button(root, 'Test the current form strategy').click();
      if (outcome === 'success')
        old.resolve({ preset: 'custom', mode: 'split', auto_tune: false });
      else old.reject(new Error('stale candidate failure'));
      await settle();
      button(root, 'Find a strategy').click();
      expect(desyncApi.start).not.toHaveBeenCalled();

      const candidates = field(
        root,
        'Candidates (JSON array; empty uses protocol defaults)',
      );
      candidates.change('[{"preset":"tlsrec"}]');
      vi.mocked(desyncApi.start).mockResolvedValueOnce({
        id: '1-2-3',
        state: 'running',
        results: [],
      });
      button(root, 'Find a strategy').click();
      await settle();
      latest.resolve({ preset: 'custom', mode: 'disorder', auto_tune: false });
      await settle();
      expect(candidates.value).toBe('[{"preset":"tlsrec"}]');
      expect(desyncApi.start).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          candidates: [{ preset: 'tlsrec', auto_tune: false }],
        }),
      );
      expect(
        nodes(root).some((node) =>
          node.textContent.includes('stale candidate failure'),
        ),
      ).toBe(false);
    },
  );
  it('blocks saving a previous strategy while a probe result is being normalized', async () => {
    const stored = '{"preset":"split","auto_tune":false}';
    const writes = vi.fn();
    vi.stubGlobal('uci', { get: () => stored, set: writes });
    vi.mocked(desyncApi.capabilities).mockResolvedValue(desyncSupport);
    const source = Object.assign(new NodeStub('textarea'), {
      tagName: 'TEXTAREA',
    });
    const option = {
      renderWidget: () => source,
      depends: vi.fn(),
      getUIElement: () => ({ node: source }),
    } as unknown as CBIOption;
    addDesyncOptions({ taboption: () => option } as unknown as CBISection);
    source.value = String(await option.load('s1'));
    const root = (await option.renderWidget(
      's1',
      '0',
      source.value,
    )) as unknown as NodeStub;
    vi.mocked(desyncApi.start).mockResolvedValueOnce({
      id: '1-2-3',
      state: 'completed',
      results: [{ options: { preset: 'tlsrec' }, success: true }],
    });
    field(root, 'Test target').value = 'example.org:443';
    button(root, 'Find a strategy').click();
    await settle();
    const normalized = pendingStrategy();
    vi.mocked(desyncApi.custom).mockReturnValueOnce(normalized.promise);
    button(root, 'Use this strategy').click();
    expect(option.validate('s1', source.value)).toContain('Resolving');
    await expect(option.write('s1', source.value)).rejects.toThrow('Resolving');
    expect(desyncApi.validate).not.toHaveBeenCalled();
    expect(writes).not.toHaveBeenCalled();
    expect(source.value).toContain('split');
    const fixed = { preset: 'custom', mode: 'tlsrec', auto_tune: false };
    normalized.resolve(fixed);
    await settle();
    expect(option.validate('s1', source.value)).toBe(true);
    await option.write('s1', source.value);
    expect(writes).toHaveBeenCalledExactlyOnceWith(
      'forkop',
      's1',
      'desync_options',
      JSON.stringify(fixed),
    );
  });
  it.each([
    { outcome: 'success', order: 'before' },
    { outcome: 'failure', order: 'before' },
    { outcome: 'success', order: 'after' },
    { outcome: 'failure', order: 'after' },
  ])(
    'a stale result $outcome releases only its own save blocker $order newer completion',
    async ({ outcome, order }) => {
      for (const next of ['result', 'import', 'custom']) {
        const { root, source } = editor();
        vi.mocked(desyncApi.start).mockResolvedValueOnce({
          id: '1-2-3',
          state: 'completed',
          results: [
            { candidate: 0, options: { preset: 'split' }, success: true },
            { candidate: 1, options: { preset: 'tlsrec' }, success: true },
          ],
        });
        field(root, 'Test target').value = 'example.org:443';
        button(root, 'Find a strategy').click();
        await settle();
        const old = pendingStrategy(),
          latest = pendingStrategy();
        vi.mocked(desyncApi.custom).mockReturnValueOnce(old.promise);
        const choices = nodes(root).filter(
          (node) =>
            node.tag === 'button' && node.textContent === 'Use this strategy',
        );
        choices[0].click();
        if (next === 'import') {
          vi.mocked(desyncApi.import).mockReturnValueOnce(latest.promise);
          control(root, 'Strategy import or export').value = 'mode=tlsrec';
          button(root, 'Import strategy').click();
        } else {
          vi.mocked(desyncApi.custom).mockReturnValueOnce(latest.promise);
          if (next === 'result') choices[1].click();
          else control(root, 'Strategy profile').change('custom');
        }
        const finishOld = () => {
          if (outcome === 'success')
            old.resolve({ preset: 'custom', mode: 'split', auto_tune: false });
          else old.reject(new Error('stale result failure'));
        };
        const fixed = { preset: 'custom', mode: 'tlsrec', auto_tune: false };
        if (order === 'before') finishOld();
        else latest.resolve(fixed);
        await settle();
        if (order === 'before')
          expect(validateDesyncEditor(source as unknown as Node)).toContain(
            'Resolving',
          );
        else expect(validateDesyncEditor(source as unknown as Node)).toBe(true);
        if (order === 'before') latest.resolve(fixed);
        else finishOld();
        await settle();
        expect(
          nodes(root).some((node) =>
            node.textContent.includes('stale result failure'),
          ),
        ).toBe(false);
        expect(validateDesyncEditor(source as unknown as Node)).toBe(true);
        expect(JSON.parse(source.value)).toEqual(fixed);
      }
    },
  );
  it('releases a failed result save blocker and permits retrying the same result', async () => {
    const { root, source } = editor();
    vi.mocked(desyncApi.start).mockResolvedValueOnce({
      id: '1-2-3',
      state: 'completed',
      results: [{ options: { preset: 'tlsrec' }, success: true }],
    });
    field(root, 'Test target').value = 'example.org:443';
    button(root, 'Find a strategy').click();
    await settle();
    const before = source.value;
    const failed = pendingStrategy();
    vi.mocked(desyncApi.custom).mockReturnValueOnce(failed.promise);
    button(root, 'Use this strategy').click();
    expect(validateDesyncEditor(source as unknown as Node)).toContain(
      'Resolving',
    );
    failed.reject(new Error('result normalization failed'));
    await settle();
    expect(source.value).toBe(before);
    expect(validateDesyncEditor(source as unknown as Node)).toBe(true);
    expect(
      nodes(root).some((node) =>
        node.textContent.includes('result normalization failed'),
      ),
    ).toBe(true);
    const retry = pendingStrategy();
    vi.mocked(desyncApi.custom).mockReturnValueOnce(retry.promise);
    button(root, 'Use this strategy').click();
    expect(validateDesyncEditor(source as unknown as Node)).toContain(
      'Resolving',
    );
    retry.resolve({ preset: 'custom', mode: 'tlsrec', auto_tune: false });
    await settle();
    expect(validateDesyncEditor(source as unknown as Node)).toBe(true);
    expect(JSON.parse(source.value).mode).toBe('tlsrec');
  });
  it.each([
    ['form', 'success'],
    ['form', 'failure'],
    ['candidates', 'success'],
    ['candidates', 'failure'],
  ])(
    'keeps newer %s edits after current-candidate %s and permits starting their probes',
    async (kind, outcome) => {
      const normalized = pendingStrategy();
      vi.mocked(desyncApi.custom).mockReturnValueOnce(normalized.promise);
      const { root } = editor();
      field(root, 'Test target').value = 'example.org:443';
      const candidates = field(
        root,
        'Candidates (JSON array; empty uses protocol defaults)',
      );
      candidates.value = '[{"preset":"split"}]';
      button(root, 'Test the current form strategy').click();
      if (kind === 'form') control(root, 'TCP mode').change('tlsrec');
      else candidates.change('[{"preset":"tlsrec"}]');
      const before = candidates.value;
      vi.mocked(desyncApi.start).mockResolvedValueOnce({
        id: '1-2-3',
        state: 'running',
        results: [],
      });
      button(root, 'Find a strategy').click();
      await settle();
      expect(desyncApi.start).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          candidates: JSON.parse(before).map((value: object) => ({
            ...value,
            auto_tune: false,
          })),
        }),
      );
      if (outcome === 'success')
        normalized.resolve({
          preset: 'custom',
          mode: 'disorder',
          auto_tune: false,
        });
      else normalized.reject(new Error('obsolete candidate failure'));
      await settle();
      expect(candidates.value).toBe(before);
      expect(
        nodes(root).some((node) =>
          node.textContent.includes('obsolete candidate failure'),
        ),
      ).toBe(false);
    },
  );
  it.each(['success', 'failure'])(
    'keeps a newer draft after probe-result %s without retaining its save blocker',
    async (outcome) => {
      const { root, source } = editor();
      vi.mocked(desyncApi.start).mockResolvedValueOnce({
        id: '1-2-3',
        state: 'completed',
        results: [{ options: { preset: 'split' }, success: true }],
      });
      field(root, 'Test target').value = 'example.org:443';
      button(root, 'Find a strategy').click();
      await settle();
      const normalized = pendingStrategy();
      vi.mocked(desyncApi.custom).mockReturnValueOnce(normalized.promise);
      button(root, 'Use this strategy').click();
      expect(validateDesyncEditor(source as unknown as Node)).toContain(
        'Resolving',
      );
      const draft = control(root, 'Zapret stages (JSON array)');
      draft.change('[{"kind":');
      const before = source.value;
      expect(validateDesyncEditor(source as unknown as Node)).not.toContain(
        'Resolving',
      );
      if (outcome === 'success')
        normalized.resolve({
          preset: 'custom',
          mode: 'split',
          auto_tune: false,
        });
      else normalized.reject(new Error('obsolete result failure'));
      await settle();
      expect(source.value).toBe(before);
      expect(draft.value).toBe('[{"kind":');
      expect(validateDesyncEditor(source as unknown as Node)).not.toBe(true);
      expect(
        nodes(root).some((node) =>
          node.textContent.includes('obsolete result failure'),
        ),
      ).toBe(false);
    },
  );
  it('keeps the latest result choice when core replies arrive in reverse order', async () => {
    const { root, source } = editor();
    vi.mocked(desyncApi.start).mockResolvedValueOnce({
      id: '1-2-3',
      state: 'completed',
      results: [
        { candidate: 0, options: { preset: 'split' }, success: true },
        { candidate: 1, options: { preset: 'tlsrec' }, success: true },
      ],
    });
    field(root, 'Test target').value = 'example.org:443';
    button(root, 'Find a strategy').click();
    await settle();
    const finish: Array<(options: Record<string, unknown>) => void> = [];
    vi.mocked(desyncApi.custom).mockImplementation(
      () =>
        new Promise((resolve) => {
          finish.push(resolve);
        }),
    );
    const choices = nodes(root).filter(
      (node) =>
        node.tag === 'button' && node.textContent === 'Use this strategy',
    );
    choices[0].click();
    choices[1].click();
    const fixed = { preset: 'custom', mode: 'tlsrec', auto_tune: false };
    finish[1](fixed);
    await settle();
    finish[0]({ preset: 'custom', mode: 'split', auto_tune: false });
    await settle();
    expect(JSON.parse(source.value)).toEqual(fixed);
  });
  it('keeps the latest current-candidate request when core replies arrive in reverse order', async () => {
    const { root } = editor();
    const finish: Array<(options: Record<string, unknown>) => void> = [];
    vi.mocked(desyncApi.custom).mockImplementation(
      () =>
        new Promise((resolve) => {
          finish.push(resolve);
        }),
    );
    button(root, 'Test the current form strategy').click();
    button(root, 'Test the current form strategy').click();
    const fixed = { preset: 'custom', mode: 'tlsrec', auto_tune: false };
    finish[1](fixed);
    await settle();
    finish[0]({ preset: 'custom', mode: 'split', auto_tune: false });
    await settle();
    expect(
      JSON.parse(
        field(root, 'Candidates (JSON array; empty uses protocol defaults)')
          .value,
      ),
    ).toEqual([fixed]);
  });
  it.each(['chain', 'number'])(
    'keeps newer incomplete %s drafts after an import response',
    async (kind) => {
      let finish!: (options: Record<string, unknown>) => void;
      vi.mocked(desyncApi.import)
        .mockReset()
        .mockImplementation(async (source) => JSON.parse(source));
      vi.mocked(desyncApi.import).mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      );
      const { root, source } = editor();
      const before = source.value;
      control(root, 'Strategy import or export').value =
        '{"preset":"custom","mode":"split"}';
      button(root, 'Import strategy').click();
      const draft = control(
        root,
        kind === 'chain' ? 'Zapret stages (JSON array)' : 'Fake packet TTL',
      );
      if (kind === 'number') draft.validity.badInput = true;
      draft.change(kind === 'chain' ? '[{"kind":' : '');
      const value = draft.value;
      finish({ preset: 'custom', mode: 'split' });
      await settle();
      expect(source.value).toBe(before);
      expect(draft.value).toBe(value);
      expect(validateDesyncEditor(source as unknown as Node)).not.toBe(true);
    },
  );
  it('keeps newer form edits when an import validation reply arrives late', async () => {
    let finish!: (options: Record<string, unknown>) => void;
    vi.mocked(desyncApi.import)
      .mockReset()
      .mockImplementation(async (source) => JSON.parse(source));
    vi.mocked(desyncApi.import).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const { root, source } = editor();
    control(root, 'Strategy import or export').value =
      '{"preset":"custom","mode":"split"}';
    button(root, 'Import strategy').click();
    control(root, 'TCP mode').change('tlsrec');
    const edited = source.value;
    finish({ preset: 'custom', mode: 'split' });
    await settle();
    expect(source.value).toBe(edited);
    expect(JSON.parse(source.value).mode).toBe('tlsrec');
  });

  it('renders new parameters, modes and recipe families from a future core', async () => {
    const next = {
      modes: [...desyncSupport.modes, 'future_tcp'],
      presets: [...desyncSupport.presets, 'provider-profile'],
      parameters: [...desyncSupport.parameters, 'future_count'],
      schema: {
        ...desyncSupport.schema,
        properties: {
          ...desyncSupport.schema.properties,
          mode: {
            type: 'string',
            enum: [...desyncSupport.modes, 'future_tcp'],
          },
          preset: {
            type: 'string',
            enum: ['', ...desyncSupport.presets, 'provider-profile'],
          },
          future_count: { type: 'integer', minimum: 2, maximum: 7 },
        },
      },
      preset_descriptions: [
        ...desyncSupport.preset_descriptions,
        {
          name: 'provider-profile',
          title: 'Provider recipe',
          family: 91,
          options: { mode: 'future_tcp', future_count: 4 },
        },
      ],
    };
    const { root, source } = editor(['tls'], next);
    control(root, 'Strategy import or export').value =
      '{"preset":"provider-profile","future_count":5}';
    button(root, 'Import strategy').click();
    await settle();
    expect(control(root, 'future_count').value).toBe('5');
    expect(control(root, 'future_count').attrs.min).toBe('2');
    expect(
      nodes(root).find(
        (node) =>
          node.tag === 'optgroup' && node.attrs.label === 'Profile family 91',
      ),
    ).toBeDefined();
    vi.mocked(desyncApi.custom).mockResolvedValueOnce({
      preset: 'custom',
      mode: 'future_tcp',
      future_count: 5,
      auto_tune: false,
    });
    control(root, 'Strategy profile').change('custom');
    await settle();
    expect(JSON.parse(source.value)).toMatchObject({
      mode: 'future_tcp',
      future_count: 5,
      auto_tune: false,
    });
    control(root, 'future_count').change('8');
    expect(control(root, 'future_count').attrs['aria-invalid']).toBe('true');
  });

  it('groups the advertised profiles and preserves editable stages when switching to custom', async () => {
    const { root, source } = editor();
    control(root, 'Strategy import or export').value =
      '{"preset":"zapret-484"}';
    button(root, 'Import strategy').click();
    await settle();
    const profile = control(root, 'Strategy profile');
    expect(profile.value).toBe('zapret-484');
    expect(
      nodes(profile).filter((node) => node.tag === 'optgroup'),
    ).toHaveLength(23);
    expect(
      nodes(profile).filter(
        (node) => node.tag === 'option' && node.value.startsWith('zapret-'),
      ),
    ).toHaveLength(484);
    vi.mocked(desyncApi.custom).mockResolvedValueOnce(
      customDesync(
        desyncSupport.preset_descriptions.find(
          (entry: DesyncPreset) => entry.name === 'zapret-484',
        )!.options,
      ),
    );
    profile.change('custom');
    await settle();
    const fixed = JSON.parse(source.value);
    expect(fixed).toMatchObject({
      preset: 'custom',
      mode: 'chain',
      auto_tune: false,
    });
    expect(fixed.chain.length).toBeGreaterThan(0);
    expect(
      JSON.parse(control(root, 'Zapret stages (JSON array)').value),
    ).toEqual(fixed.chain);
    control(root, 'Zapret stages (JSON array)').change(
      '[{"kind":"tcpseg","pos":"0,endhost","badsum":false,"tcp_seq":0}]',
    );
    expect(JSON.parse(source.value).chain).toEqual([
      { kind: 'tcpseg', pos: '0,endhost', badsum: false, tcp_seq: 0 },
    ]);
    expect(
      nodes(root).find((node) => node.attrs.role === 'alert')?.textContent,
    ).toBe('');
    control(root, 'Zapret stages (JSON array)').change('[{');
    expect(validateDesyncEditor(source as unknown as Node)).not.toBe(true);
  });
  it('keeps empty preset and UDP range through imports, edits and exports', async () => {
    const { root, source } = editor();
    const options = {
      preset: '',
      mode: 'fake_split',
      udp_mode: 'auto',
      udp_out_range: '',
    };
    control(root, 'Strategy import or export').value = JSON.stringify(options);
    button(root, 'Import strategy').click();
    await settle();
    expect(JSON.parse(source.value)).toEqual(options);
    const profile = control(root, 'Strategy profile');
    expect(profile.value).toBe('');
    expect(
      nodes(profile).find((node) => node.tag === 'option' && node.value === '')
        ?.textContent,
    ).toBe('Core defaults (empty preset)');
    profile.change('');
    control(root, 'UDP packet range (inclusive)').change('1:4');
    control(root, 'UDP packet range (inclusive)').change('');
    control(root, 'HTTP modifications').change('hcsmix');
    const edited = { ...options, http_mod: 'hcsmix' };
    expect(JSON.parse(source.value)).toEqual(edited);
    expect(
      nodes(root).find((node) => node.attrs.role === 'alert')?.textContent,
    ).toBe('');
    for (const label of ['Export JSON', 'Export string']) {
      button(root, label).click();
      control(root, 'HTTP modifications').change('');
      vi.mocked(desyncApi.import).mockResolvedValueOnce(edited);
      button(root, 'Import strategy').click();
      await settle();
      expect(desyncApi.import).toHaveBeenLastCalledWith(
        control(root, 'Strategy import or export').value,
      );
      expect(JSON.parse(source.value)).toEqual(edited);
    }
    profile.change('split');
    profile.change('');
    expect(JSON.parse(source.value).preset).toBe('');
  });
  it('edits, exports and imports all extended strategy controls including false and zero', async () => {
    const { root, source } = editor();
    const changes: Array<[string, string, string, unknown]> = [
      ['TCP mode', 'fake_split', 'mode', 'fake_split'],
      ['Split TLS records first', 'true', 'tlsrec_first', true],
      ['TLS record split positions', 'midsld', 'tlsrec_pos', 'midsld'],
      ['TCP segment order', 'reverse', 'segment_order', 'reverse'],
      ['HTTP modifications', 'hcsmix,rmspace', 'http_mod', 'hcsmix,rmspace'],
      [
        'Fake packet placement',
        'before_between',
        'fake_placement',
        'before_between',
      ],
      ['Fake packet delay (for example 100ms)', '0s', 'fake_delay', '0s'],
      ['Randomize fake TLS', 'false', 'fake_tls_random', false],
      ['Fake TLS size (bytes, 0 keeps original)', '0', 'fake_tls_size', 0],
      ['Fake TLS template', 'compact', 'fake_tls_template', 'compact'],
      ['UDP mode', 'quic', 'udp_mode', 'quic'],
      ['QUIC CRYPTO split positions', 'sni+1', 'quic_split_pos', 'sni+1'],
      ['QUIC CRYPTO frame order', 'reverse', 'quic_order', 'reverse'],
    ];
    for (const [label, value, key, expected] of changes) {
      control(root, label).change(value);
      expect(JSON.parse(source.value)[key]).toEqual(expected);
    }
    const saved = JSON.parse(source.value);
    expect(
      nodes(root).find((node) => node.attrs.role === 'alert')?.textContent,
    ).toBe('');
    button(root, 'Export string').click();
    control(root, 'Randomize fake TLS').change('true');
    vi.mocked(desyncApi.import).mockResolvedValueOnce(saved);
    button(root, 'Import strategy').click();
    await settle();
    expect(JSON.parse(source.value)).toEqual(saved);
    expect(control(root, 'Randomize fake TLS').value).toBe('false');
    expect(control(root, 'Fake TLS size (bytes, 0 keeps original)').value).toBe(
      '0',
    );
    control(root, 'TCP mode').change('hostfakesplit');
    control(root, 'Fake TLS template').change('');
    control(root, 'Host fake mode').change('replace');
    expect(JSON.parse(source.value).hostfake_mode).toBe('replace');
    expect(
      nodes(root).find((node) => node.attrs.role === 'alert')?.textContent,
    ).toBe('');
  });
  it.each([
    {
      protocols: ['tls', 'http', 'quic'],
      disabled: [false, false, false],
      selected: 'tls',
    },
    {
      protocols: ['tls', 'http'],
      disabled: [false, false],
      selected: 'tls',
    },
    { protocols: ['http'], disabled: [false], selected: 'http' },
  ])(
    'keeps advertised protocols selectable with LuCI boolean attributes: $protocols',
    ({ protocols, disabled, selected }) => {
      const { root } = editor(protocols);
      const protocol = field(root, 'Protocol');
      expect(
        protocol.children.map((child) => (child as NodeStub).disabled),
      ).toEqual(disabled);
      expect(protocol.value).toBe(selected);
    },
  );
  it('keeps editor and tool errors visible after modal validation', async () => {
    const { root } = editor();
    const alerts = nodes(root).filter((node) => node.attrs.role === 'alert');
    alerts.forEach((alert) => {
      Object.assign(alert, {
        remove: () => root.children.splice(root.children.indexOf(alert), 1),
      });
    });
    // The LuCI field is valid, so its inline validator removes only alerts it owns.
    const luciField = {
      querySelector: (selector: string) =>
        selector === '.fkp-field-error'
          ? nodes(root).find((node) =>
              String(node.attrs.class || '')
                .split(' ')
                .includes('fkp-field-error'),
            )
          : null,
      querySelectorAll: () => [],
    };
    const modal = Object.assign(new EventTarget(), {
      querySelectorAll: () => [luciField],
      contains: (node: unknown) => node === luciField,
    });
    bindInlineValidation(
      modal as unknown as HTMLElement,
      { checkDepends: vi.fn() } as unknown as CBIMap,
    );
    expect(alerts.every((alert) => nodes(root).includes(alert))).toBe(true);

    control(root, 'Strategy import or export').value = '{';
    button(root, 'Import strategy').click();
    await settle();
    expect(alerts[0].textContent).not.toBe('');
    vi.mocked(desyncApi.start).mockRejectedValue(new Error('Offline'));
    field(root, 'Test target').value = 'example.org:443';
    button(root, 'Find a strategy').click();
    await settle();
    expect(alerts[1].textContent).toBe('Offline');

    const event = new Event('validation-success');
    Object.defineProperty(event, 'target', {
      value: { closest: () => luciField },
    });
    modal.dispatchEvent(event);
    expect(alerts.every((alert) => nodes(root).includes(alert))).toBe(true);
    expect(alerts[0].textContent).not.toBe('');
    expect(alerts[1].textContent).toBe('Offline');
  });
  it('preserves form edits across tabs and supports keyboard tab selection', async () => {
    const { root, source } = editor();
    expect(pane(root, 'Parameters').hidden).toBe(false);
    expect(
      nodes(root).some(
        (node) =>
          node.attrs.role === 'tab' && node.textContent === 'Diagnostics',
      ),
    ).toBe(false);
    expect(pane(root, 'Strategy testing').hidden).toBe(true);
    control(root, 'TCP mode').change('multi_split');
    const saved = source.value;
    tab(root, 'Strategy testing').click();
    expect(pane(root, 'Parameters').hidden).toBe(true);
    expect(pane(root, 'Strategy testing').hidden).toBe(false);
    expect(tab(root, 'Strategy testing').attrs['aria-selected']).toBe('true');
    expect(tab(root, 'Parameters').attrs.tabindex).toBe('-1');
    const keydown = tab(root, 'Strategy testing').attrs.keydown as (
      event: KeyboardEvent,
    ) => void;
    keydown({ key: 'Home', preventDefault() {} } as KeyboardEvent);
    expect(pane(root, 'Parameters').hidden).toBe(false);
    expect(tab(root, 'Parameters').attrs.tabindex).toBe('0');
    expect(control(root, 'TCP mode').value).toBe('multi_split');
    expect(source.value).toBe(saved);
  });
  it('edits advanced QUIC controls without losing false and zero, or declaring pre-SYN unsupported', async () => {
    const { root, source } = editor();
    control(root, 'UDP mode').change('auto');
    control(root, 'Enable QUIC desync').change('false');
    control(root, 'QUIC fake repetitions (0 inherits UDP repetitions)').change(
      '0',
    );
    control(root, 'Keep UDP socket').change('false');
    control(root, 'TCP window scale').change('0');
    control(root, 'SYN data (base64)').change('YWJjZA==');
    expect(JSON.parse(source.value)).toMatchObject({
      udp_mode: 'auto',
      quic_desync: false,
      quic_repeats: 0,
      udp_keep_socket: false,
      wscale: 0,
      syndata: 'YWJjZA==',
    });
    expect(
      nodes(root)
        .filter((node) => node.attrs.role === 'alert')
        .every((node) => !node.textContent),
    ).toBe(true);
    button(root, 'Export string').click();
    expect(control(root, 'Strategy import or export').value).toContain(
      'quic_desync=false',
    );
    expect(control(root, 'Strategy import or export').value).toContain(
      'quic_repeats=0',
    );
    control(root, 'QUIC fake repetitions (0 inherits UDP repetitions)').change(
      '',
    );
    expect(JSON.parse(source.value)).not.toHaveProperty('quic_repeats');
    vi.mocked(desyncApi.import).mockResolvedValueOnce({
      ...JSON.parse(source.value),
      quic_repeats: 0,
    });
    button(root, 'Import strategy').click();
    await settle();
    expect(JSON.parse(source.value)).toMatchObject({
      quic_desync: false,
      quic_repeats: 0,
    });
  });
  it('uses game UDP profiles as default QUIC tuner candidates', async () => {
    const { root } = editor();
    vi.mocked(desyncApi.start).mockResolvedValue({
      id: '1-2-3',
      state: 'completed',
      results: [],
    });
    field(root, 'Test target').value = 'example.org:443';
    field(root, 'Protocol').value = 'quic';
    button(root, 'Find a strategy').click();
    await settle();
    expect(desyncApi.start).toHaveBeenCalledWith(
      expect.objectContaining({
        protocol: 'quic',
        candidates: ['GT1', 'GT2', 'GT3', 'GT4'].map((preset) => ({
          preset,
          auto_tune: false,
        })),
      }),
    );
  });
  it('keeps advanced options while manual controls update the canonical source', async () => {
    const { root, source } = editor();
    expect(
      nodes(root).filter((node) => node.attrs['aria-label'] === 'Fake SNI'),
    ).toHaveLength(1);
    control(root, 'TCP mode').change('multi_split');
    expect(JSON.parse(source.value)).toMatchObject({
      mode: 'multi_split',
      seqovl: 0,
      adaptive: { max_attempts: 2 },
    });
    control(root, 'Strategy profile').change('custom');
    await settle();
    expect(JSON.parse(source.value)).toMatchObject({
      preset: 'custom',
      auto_tune: false,
    });
    expect(JSON.parse(source.value)).not.toHaveProperty('adaptive');
  });
  it('runs isolated probes, polls progress, and changes the form only on explicit Apply', async () => {
    const { root, source } = editor();
    tab(root, 'Strategy testing').click();
    const before = source.value;
    vi.mocked(desyncApi.start).mockResolvedValue({
      id: '1-2-3',
      state: 'running',
      results: [],
      completed: 0,
      total: 2,
    });
    vi.mocked(desyncApi.progress).mockResolvedValue({
      id: '1-2-3',
      state: 'completed',
      completed: 2,
      total: 2,
      results: [
        {
          options: { preset: 'split' },
          success: true,
          protocol: 'tls',
          latency_ms: 12,
        },
        { options: { preset: 'split' }, success: false, protocol: 'tls' },
      ],
    });
    field(root, 'Test target').value = 'example.org:443';
    button(root, 'Find a strategy').click();
    await settle();
    expect(desyncApi.start).toHaveBeenCalledWith(
      expect.objectContaining({
        section: 's1',
        protocol: 'tls',
        candidates: [
          { preset: 'split', auto_tune: false },
          { preset: 'tlsrec', auto_tune: false },
          { preset: 'fake_split', auto_tune: false },
        ],
      }),
    );
    expect(source.value).toBe(before);
    tab(root, 'Parameters').click();
    await vi.advanceTimersByTimeAsync(1000);
    expect(desyncApi.cancel).not.toHaveBeenCalled();
    tab(root, 'Strategy testing').click();
    expect(desyncApi.progress).toHaveBeenCalledWith('1-2-3');
    expect(source.value).toBe(before);
    expect(nodes(root).some((node) => node.textContent === '50%')).toBe(true);
    control(root, 'Adaptive limits (JSON object)').change('{');
    vi.mocked(desyncApi.custom).mockResolvedValueOnce({
      preset: 'custom',
      mode: 'split',
      split_pos: 'midsld',
      udp_mode: 'none',
      auto_tune: false,
    });
    button(root, 'Use this strategy').click();
    await settle();
    expect(validateDesyncEditor(source as unknown as Node)).toBe(true);
    expect(control(root, 'Adaptive limits (JSON object)').value).toBe('');
    expect(JSON.parse(source.value)).toEqual({
      preset: 'custom',
      mode: 'split',
      split_pos: 'midsld',
      udp_mode: 'none',
      auto_tune: false,
    });
  });
  it('labels every result metric and keeps raw strategy settings in closed details', async () => {
    const { root } = editor();
    const options = {
      preset: 'split',
      mode: 'split',
      split_pos: 'midsld',
      auto_tune: false,
    };
    vi.mocked(desyncApi.start).mockResolvedValue({
      id: '1-2-3',
      state: 'completed',
      results: [
        { options, success: true, protocol: 'tls', latency_ms: 726.65 },
      ],
    });
    field(root, 'Test target').value = 'example.org:443';
    button(root, 'Find a strategy').click();
    await settle();
    const card = nodes(root).find(
      (node) => node.attrs.class === 'fkp-desync__result',
    )!;
    expect(nodes(card).find((node) => node.tag === 'h5')?.textContent).toBe(
      'TCP segmentation (split)',
    );
    const metrics = nodes(card).filter((node) => node.tag === 'dt');
    const values = nodes(card).filter((node) => node.tag === 'dd');
    expect(
      Object.fromEntries(
        metrics.map((node, i) => [node.textContent, values[i].textContent]),
      ),
    ).toEqual({
      Result: 'Success',
      TLS: 'Success',
      HTTP: 'Not tested',
      QUIC: 'Not tested',
      Latency: '726.65 ms',
      'Successful probes': '100%',
      Speed: 'Not measured',
    });
    const details = nodes(card).find(
      (node) =>
        node.tag === 'details' &&
        nodes(node).some((child) => child.tag === 'pre'),
    )!;
    expect(details.attrs.open).toBeUndefined();
    expect(nodes(details).find((node) => node.tag === 'pre')?.textContent).toBe(
      JSON.stringify(options, null, 2),
    );
    expect(button(card, 'Use this strategy').disabled).toBe(false);
  });
  it('continues polling when cancellation is acknowledged before the worker stops', async () => {
    const { root } = editor();
    const running = { id: '1-2-3', state: 'running' as const, results: [] };
    vi.mocked(desyncApi.start).mockResolvedValue(running);
    vi.mocked(desyncApi.cancel).mockResolvedValue(running);
    vi.mocked(desyncApi.progress).mockResolvedValue({
      ...running,
      state: 'cancelled',
    });
    field(root, 'Test target').value = 'example.org:443';
    button(root, 'Find a strategy').click();
    await settle();
    button(root, 'Cancel tests').click();
    await settle();
    expect(desyncApi.cancel).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(500);
    expect(desyncApi.progress).toHaveBeenCalledWith('1-2-3');
    expect(button(root, 'Find a strategy').disabled).toBe(false);
  });
  it('keeps one polling loop after a failed cancellation request', async () => {
    const { root } = editor();
    const running = { id: '1-2-3', state: 'running' as const, results: [] };
    vi.mocked(desyncApi.start).mockResolvedValue(running);
    vi.mocked(desyncApi.progress).mockResolvedValue(running);
    vi.mocked(desyncApi.cancel).mockRejectedValue(new Error('Offline'));
    field(root, 'Test target').value = 'example.org:443';
    button(root, 'Find a strategy').click();
    await settle();
    button(root, 'Cancel tests').click();
    await settle();
    await vi.advanceTimersByTimeAsync(1500);
    expect(desyncApi.progress).toHaveBeenCalledTimes(1);
  });
  it('does not replace a new job with an older in-flight progress reply', async () => {
    const { root } = editor();
    const first = { id: '1-2-3', state: 'running' as const, results: [] };
    const second = { id: '4-5-6', state: 'running' as const, results: [] };
    let resolveOld!: (job: typeof first) => void;
    const oldProgress = new Promise<typeof first>((resolve) => {
      resolveOld = resolve;
    });
    vi.mocked(desyncApi.start)
      .mockResolvedValueOnce(first)
      .mockResolvedValueOnce(second);
    vi.mocked(desyncApi.progress)
      .mockImplementationOnce(() => oldProgress)
      .mockResolvedValue({ ...second, state: 'completed' });
    vi.mocked(desyncApi.cancel).mockResolvedValue({
      ...first,
      state: 'cancelled',
    });
    field(root, 'Test target').value = 'example.org:443';
    button(root, 'Find a strategy').click();
    await settle();
    await vi.advanceTimersByTimeAsync(1000);
    button(root, 'Cancel tests').click();
    await settle();
    button(root, 'Find a strategy').click();
    await settle();
    resolveOld(first);
    await settle();
    await vi.advanceTimersByTimeAsync(1000);
    expect(desyncApi.progress).toHaveBeenLastCalledWith(second.id);
  });
  it('does not replace the strategy on an invalid import', async () => {
    const { root, source } = editor();
    const before = source.value;
    control(root, 'Strategy import or export').value = '{"mode":"unsupported"}';
    button(root, 'Import strategy').click();
    await settle();
    expect(source.value).toBe(before);
    expect(
      nodes(root).some(
        (node) =>
          node.attrs.role === 'alert' && node.textContent.includes('mode'),
      ),
    ).toBe(true);
  });
  it('refuses malformed JSON drafts in LuCI validation and writes until they are repaired', async () => {
    const source = Object.assign(new NodeStub('textarea'), {
      tagName: 'TEXTAREA',
    });
    const writes = vi.fn();
    vi.stubGlobal('uci', { get: vi.fn(), set: writes, unset: vi.fn() });
    vi.mocked(desyncApi.capabilities).mockResolvedValue({ supported: true });
    const option = {
      renderWidget: () => source,
      depends: vi.fn(),
      getUIElement: () => ({ node: source }),
    } as unknown as CBIOption;
    addDesyncOptions({ taboption: () => option } as unknown as CBISection);
    source.value = String(await option.load('s1'));
    const root = (await option.renderWidget(
      's1',
      '0',
      source.value,
    )) as unknown as NodeStub;
    const adaptive = control(root, 'Adaptive limits (JSON object)');
    adaptive.change('{"max_attempts":');
    expect(option.validate('s1', source.value)).toContain('adaptive:');
    await expect(option.write('s1', source.value)).rejects.toThrow('adaptive:');
    expect(writes).not.toHaveBeenCalled();
    control(root, 'TCP mode').change('multi_split');
    expect(adaptive.value).toBe('{"max_attempts":');
    expect(adaptive.attrs['aria-invalid']).toBe('true');
    expect(option.validate('s1', source.value)).toContain('adaptive:');
    adaptive.change('{"max_attempts":3}');
    expect(option.validate('s1', source.value)).toBe(true);
    await option.write('s1', source.value);
    expect(writes).toHaveBeenCalledWith(
      'forkop',
      's1',
      'desync_options',
      expect.stringContaining('"max_attempts":3'),
    );
  });
  it('keeps malformed numeric input distinct from an intentionally empty override', async () => {
    const { root, source } = editor();
    control(root, 'TCP mode').change('fake');
    const ttl = control(root, 'Fake packet TTL');
    ttl.change('64');
    ttl.validity.badInput = true;
    ttl.value = '';
    ttl.dispatchEvent(new Event('input'));
    expect(JSON.parse(source.value).ttl).toBe(64);
    expect(validateDesyncEditor(source as unknown as Node)).toContain('ttl:');
    control(root, 'Delay (for example 100ms)').change('100ms');
    expect(ttl.value).toBe('');
    expect(ttl.attrs['aria-invalid']).toBe('true');
    ttl.validity.badInput = false;
    ttl.change('65');
    expect(validateDesyncEditor(source as unknown as Node)).toBe(true);
    expect(JSON.parse(source.value).ttl).toBe(65);
    ttl.change('');
    expect(JSON.parse(source.value)).not.toHaveProperty('ttl');
  });
  it('blocks exports of stale values and resets drafts on explicit strategy replacement', async () => {
    const { root, source } = editor();
    const adaptive = control(root, 'Adaptive limits (JSON object)');
    adaptive.value = '{';
    adaptive.dispatchEvent(new Event('input'));
    button(root, 'Export JSON').click();
    expect(control(root, 'Strategy import or export').value).toBe('');
    control(root, 'Strategy import or export').value =
      '{"preset":"custom","mode":"split","auto_tune":false}';
    button(root, 'Import strategy').click();
    await settle();
    expect(validateDesyncEditor(source as unknown as Node)).toBe(true);
    expect(adaptive.value).toBe('');
    adaptive.change('{');
    source.value = '{"preset":"auto","adaptive":{"max_attempts":4}}';
    source.dispatchEvent(new Event('input'));
    expect(validateDesyncEditor(source as unknown as Node)).toBe(true);
    expect(adaptive.value).toBe('{"max_attempts":4}');
    expect(adaptive.attrs['aria-invalid']).toBe('false');
  });
  it('marks an invalid setting and clears its error after correction', async () => {
    const { root } = editor();
    control(root, 'TCP mode').change('fake');
    const ttl = control(root, 'Fake packet TTL');
    ttl.change('0');
    expect(ttl.attrs['aria-invalid']).toBe('true');
    const alert = nodes(root).find(
      (node) => node.attrs.role === 'alert' && node.textContent,
    )!;
    expect(alert.attrs.class).toContain('fkp-desync__error');
    expect(alert.textContent).toContain('ttl:');
    expect(ttl.attrs['aria-describedby']).toBe(alert.attrs.id);
    ttl.change('64');
    expect(ttl.attrs['aria-invalid']).toBe('false');
    expect(alert.textContent).toBe('');
  });
  it('highlights failed jobs and failed protocol results', async () => {
    const { root } = editor();
    vi.mocked(desyncApi.start).mockResolvedValue({
      id: '1-2-3',
      state: 'failed',
      error: 'Connection timed out',
      results: [
        {
          options: { preset: 'split' },
          success: false,
          protocol: 'tls',
          error: 'TLS handshake failed',
        },
      ],
    });
    field(root, 'Test target').value = 'example.org:443';
    button(root, 'Find a strategy').click();
    await settle();
    const status = nodes(root).find(
      (node) => node.attrs['aria-label'] === 'Test progress',
    )!;
    expect(status.attrs.class).toBe('fkp-desync__failure');
    expect(status.textContent).toContain('Connection timed out');
    const failures = nodes(root).filter(
      (node) => node.tag === 'dd' && node.attrs.class === 'fkp-desync__failure',
    );
    expect(failures.map((node) => node.textContent)).toEqual([
      'TLS handshake failed',
      'Failed',
    ]);
    expect(button(root, 'Use this strategy').disabled).toBe(true);
  });
  it('closes a running tuner when the dialog is detached', async () => {
    const { root } = editor();
    vi.mocked(desyncApi.start).mockResolvedValue({
      id: '1-2-3',
      state: 'running',
      results: [],
    });
    vi.mocked(desyncApi.cancel).mockResolvedValue({
      id: '1-2-3',
      state: 'cancelled',
      results: [],
    });
    field(root, 'Test target').value = 'example.org:443';
    button(root, 'Find a strategy').click();
    await settle();
    const toolRoot = nodes(root).find(
      (node) => node.attrs.class === 'fkp-desync__tools',
    )!;
    toolRoot.isConnected = false;
    await vi.advanceTimersByTimeAsync(1000);
    expect(desyncApi.cancel).toHaveBeenCalledWith('1-2-3');
    expect(desyncApi.progress).not.toHaveBeenCalled();
  });
});

describe('Desync v2 transport programs', () => {
  function program(
    options: Record<string, unknown> = { preset: 'auto' },
    choices: string[] = [],
  ) {
    const source = new NodeStub('textarea', { value: JSON.stringify(options) });
    const root = renderDesyncEditor(
      source as unknown as Node,
      source as unknown as HTMLTextAreaElement,
      'v2',
      desyncV2Support,
      choices,
    ) as unknown as NodeStub;
    return { root, source };
  }
  it('selects and clears a fallback section using its outbound tag', () => {
    const { root, source } = program({ preset: 'auto' }, ['Backup', 'Other']);
    const fallback = control(root, 'Fallback section');
    expect(
      nodes(fallback)
        .filter((node) => node.tag === 'option')
        .map((node) => node.value),
    ).toEqual(['', 'Backup', 'Other']);
    fallback.change('Backup');
    expect(JSON.parse(source.value)).toEqual({
      preset: 'auto',
      fallback: 'Backup',
    });
    fallback.change('');
    expect(JSON.parse(source.value)).toEqual({ preset: 'auto' });
  });
  it('preserves an unavailable fallback during unrelated edits and lets the user replace it', () => {
    const { root, source } = program({ preset: 'auto', fallback: 'Removed' }, [
      'Backup',
    ]);
    const fallback = control(root, 'Fallback section');
    expect(fallback.value).toBe('Removed');
    expect(
      nodes(fallback).some(
        (node) => node.textContent === 'Removed (section is unavailable)',
      ),
    ).toBe(true);
    control(root, 'Background relearning').change('false');
    expect(JSON.parse(source.value).fallback).toBe('Removed');
    fallback.change('Backup');
    expect(JSON.parse(source.value).fallback).toBe('Backup');
  });
  it('offers only named presets for v2', () => {
    const { root } = program();
    const presets = nodes(control(root, 'Strategy profile')).filter(
      (node) => node.tag === 'option',
    );
    expect(presets.map((node) => node.value)).toEqual([
      ...desyncV2Support.presets,
      'custom',
    ]);
    expect(presets.some((node) => node.value === '')).toBe(false);
  });
  it('discards invalid profile drafts when a named preset replaces the profiles', () => {
    const { root, source } = program({
      profiles: [
        { network: 'tcp', stages: [{ kind: 'fake', blob: 'tls_google' }] },
      ],
      auto_tune: false,
      socket: { wscale: 0 },
    });
    control(root, 'Fake packet repetitions').change('1.5');
    control(root, 'TCP window size').change('64');
    expect(validateDesyncEditor(source as unknown as Node)).toContain(
      'profiles[0].stages[0].repeats',
    );

    control(root, 'Strategy profile').change('split');
    expect(JSON.parse(source.value)).toEqual({
      preset: 'split',
      auto_tune: false,
      socket: { wscale: 0, wsize: 64 },
    });
    expect(validateDesyncEditor(source as unknown as Node)).toBe(true);
    expect(
      nodes(root).some(
        (node) => node.attrs['aria-label'] === 'Fake packet repetitions',
      ),
    ).toBe(false);
    expect(
      nodes(root)
        .filter((node) => node.attrs.role === 'alert')
        .every((node) => node.textContent === ''),
    ).toBe(true);
    button(root, 'Export JSON').click();
    expect(
      JSON.parse(control(root, 'Strategy import or export').value),
    ).toEqual(JSON.parse(source.value));
  });
  it('keeps unrelated invalid drafts when a preset replaces the profiles', () => {
    const { root, source } = program({
      profiles: [
        { network: 'tcp', stages: [{ kind: 'fake', blob: 'tls_google' }] },
      ],
      auto_tune: true,
    });
    control(root, 'Fake packet repetitions').change('1.5');
    const programs = control(root, 'Additional programs (JSON array)');
    programs.change('[');
    control(root, 'Strategy profile').change('split');

    expect(JSON.parse(source.value)).toEqual({
      preset: 'split',
      auto_tune: true,
    });
    expect(validateDesyncEditor(source as unknown as Node)).toContain(
      'adaptive.programs:',
    );
    expect(programs.value).toBe('[');
    expect(programs.attrs['aria-invalid']).toBe('true');
    button(root, 'Export JSON').click();
    expect(control(root, 'Strategy import or export').value).toBe('');

    programs.change('[]');
    expect(validateDesyncEditor(source as unknown as Node)).toBe(true);
    expect(JSON.parse(source.value)).toEqual({
      preset: 'split',
      auto_tune: true,
      adaptive: { programs: [] },
    });
  });
  it.each([
    { verification: 'connectivity', verified: false, expected: 'Not tested' },
    { verification: 'transfer', verified: true, expected: 'Success' },
    { verification: 'transfer', verified: false, expected: 'Failed' },
    { verification: undefined, verified: false, expected: 'Failed' },
  ])(
    'renders $verification verification ($verified) as $expected',
    async ({ verification, verified, expected }) => {
      const { root } = program();
      vi.mocked(desyncApi.start).mockResolvedValue({
        id: '1-2-3',
        state: 'completed',
        results: [
          {
            options: { preset: 'split', auto_tune: false },
            protocol: 'http',
            success: expected !== 'Failed',
            verification,
            verified,
          },
        ],
      });
      field(root, 'Protocol').change('http');
      field(root, 'Test target').value = 'https://example.org/large';
      field(root, 'Verify response body (bytes, 0 checks connectivity)').change(
        verification === 'transfer' ? '32768' : '0',
      );
      button(root, 'Find a strategy').click();
      await settle();
      expect(desyncApi.start).toHaveBeenCalledOnce();
      const request = vi.mocked(desyncApi.start).mock.calls[0][0];
      if (verification === 'transfer') expect(request.verify_bytes).toBe(32768);
      else expect(request).not.toHaveProperty('verify_bytes');

      const measurement = nodes(root).find(
        (node) =>
          node.tag === 'div' &&
          (node.children[0] as NodeStub)?.tag === 'dt' &&
          (node.children[0] as NodeStub).textContent === 'Verified delivery',
      )!;
      expect(measurement).toBeDefined();
      const value = measurement.children[1] as NodeStub;
      expect(value.textContent).toBe(expected);
      expect(value.attrs.class).toBe(
        expected === 'Failed' ? 'fkp-desync__failure' : '',
      );
    },
  );
  it('materializes preset profiles without sending a removed custom preset to the core', async () => {
    vi.mocked(desyncApi.custom).mockResolvedValue({
      profiles: [
        { network: 'tcp', stages: [{ kind: 'split', pos: 'midsld' }] },
      ],
      auto_tune: false,
    });
    const { root, source } = program();
    control(root, 'Strategy profile').change('custom');
    await settle();
    expect(JSON.parse(source.value)).not.toHaveProperty('preset');
    button(root, 'Add UDP profile').click();
    const options = JSON.parse(source.value);
    expect(options.profiles.map((p: { network: string }) => p.network)).toEqual(
      ['tcp', 'udp'],
    );
    expect(options.profiles[1].stages).toEqual([
      { kind: 'fake', blob: 'quic_initial' },
    ]);
    button(root, 'Remove profile').click();
    expect(JSON.parse(source.value).profiles).toHaveLength(1);
  });
  it('preserves independent adaptive fields and explicit socket zeros', () => {
    const { root, source } = program({
      preset: 'split',
      adaptive: { udp: false, verify_bytes: 32768 },
      socket: { wscale: 0 },
    });
    control(root, 'Background relearning').change('false');
    control(root, 'TCP window size').change('64');
    expect(JSON.parse(source.value)).toEqual({
      preset: 'split',
      adaptive: { udp: false, verify_bytes: 32768, relearn: false },
      socket: { wscale: 0, wsize: 64 },
    });
    control(root, 'TCP window size').change('');
    expect(JSON.parse(source.value).socket).toEqual({ wscale: 0 });
  });
  it('orders stages and keeps an explicitly empty direct program', () => {
    const { root, source } = program({
      profiles: [
        {
          network: 'tcp',
          stages: [
            { kind: 'split', pos: '1' },
            { kind: 'tlsrec', pos: 'midsld' },
          ],
        },
      ],
      auto_tune: false,
    });
    const moves = nodes(root).filter(
      (n) => n.tag === 'button' && n.textContent === 'Move stage up',
    );
    moves[1].click();
    expect(
      JSON.parse(source.value).profiles[0].stages.map(
        (s: { kind: string }) => s.kind,
      ),
    ).toEqual(['tlsrec', 'split']);
    button(root, 'Remove profile').click();
    expect(JSON.parse(source.value)).toEqual({
      profiles: [],
      auto_tune: false,
    });
    button(root, 'Add TCP profile').click();
    control(root, 'Strategy profile').change('tlsrec');
    expect(JSON.parse(source.value)).toEqual({
      preset: 'tlsrec',
      auto_tune: false,
    });
  });
  it('retains invalid stage duration drafts until corrected, even after another field changes', () => {
    const { root, source } = program({
      profiles: [
        {
          network: 'tcp',
          stages: [{ kind: 'split', pos: '1', delay: '100ms' }],
        },
      ],
      auto_tune: false,
    });
    const delay = control(root, 'Delay (for example 100ms)');
    delay.value = 'invalid';
    delay.dispatchEvent(new Event('input'));
    expect(delay.attrs['aria-invalid']).toBe('true');
    expect(validateDesyncEditor(source as unknown as Node)).not.toBe(true);
    expect(JSON.parse(source.value).profiles[0].stages[0].delay).toBe('100ms');
    control(root, 'TCP window size').change('64');
    expect(validateDesyncEditor(source as unknown as Node)).not.toBe(true);
    delay.value = '200ms';
    delay.dispatchEvent(new Event('input'));
    expect(validateDesyncEditor(source as unknown as Node)).toBe(true);
    expect(JSON.parse(source.value).profiles[0].stages[0].delay).toBe('200ms');
  });
  it('edits STUN padding through the advertised stage parameters', () => {
    const { root, source } = program({
      profiles: [
        {
          network: 'udp',
          payload: ['stun'],
          stages: [{ kind: 'stunpad', increment: 32 }],
        },
      ],
      auto_tune: false,
    });
    expect(control(root, 'Operation').value).toBe('stunpad');
    control(root, 'Padding increment (bytes)').change('64');
    control(root, 'Padding pattern').change('hex:abcd');
    expect(JSON.parse(source.value).profiles[0].stages[0]).toEqual({
      kind: 'stunpad',
      increment: 64,
      pattern: 'hex:abcd',
    });
    expect(validateDesyncEditor(source as unknown as Node)).toBe(true);
  });
  it('blocks save for invalid stage drafts and permits correcting the same field', () => {
    const { root, source } = program({
      profiles: [
        { network: 'tcp', stages: [{ kind: 'fake', blob: 'tls_google' }] },
      ],
      auto_tune: false,
    });
    const repeats = control(root, 'Fake packet repetitions');
    repeats.change('1.5');
    expect(validateDesyncEditor(source as unknown as Node)).not.toBe(true);
    expect(JSON.parse(source.value).profiles[0].stages).toEqual([
      { kind: 'fake', blob: 'tls_google' },
    ]);
    repeats.change('2');
    expect(validateDesyncEditor(source as unknown as Node)).toBe(true);
    expect(JSON.parse(source.value).profiles[0].stages[0].repeats).toBe(2);
  });
  it.each([
    {
      label: 'Split positions',
      value: 'midsld ',
      name: 'Original',
      pos: 'midsld',
    },
    { label: 'Profile name', value: 'Updated ', name: 'Updated', pos: '1' },
  ])('rejects a pending save after $label input without blur', async (edit) => {
    const options = {
      profiles: [
        {
          name: 'Original',
          network: 'tcp',
          stages: [{ kind: 'split', pos: '1' }],
        },
      ],
      auto_tune: false,
    };
    const stored = JSON.stringify(options);
    const writes = vi.fn();
    vi.stubGlobal('uci', {
      get: () => stored,
      set: writes,
      sections: () => [],
    });
    vi.mocked(desyncApi.capabilities).mockResolvedValue(desyncV2Support);
    const source = Object.assign(new NodeStub('textarea'), {
      tagName: 'TEXTAREA',
    });
    const option = {
      renderWidget: () => source,
      depends: vi.fn(),
      getUIElement: () => ({ node: source }),
    } as unknown as CBIOption;
    addDesyncOptions({ taboption: () => option } as unknown as CBISection);
    source.value = String(await option.load('v2'));
    const root = (await option.renderWidget(
      'v2',
      '0',
      source.value,
    )) as unknown as NodeStub;
    const pending = pendingStrategy();
    vi.mocked(desyncApi.validate).mockReturnValueOnce(pending.promise);
    const map = {
      save: () => option.write('v2', source.value),
      parent: { load: vi.fn(), reset: vi.fn() },
    };
    const section = {
      getActiveModalMap: () => ({ querySelector: () => null }),
      handleModalCancel: vi.fn(),
    } as unknown as CBISection;
    vi.stubGlobal('dom', { findClassInstance: () => map });
    const save = () =>
      saveSectionModal(section, map as unknown as CBIMap, new Event('click'));
    const saving = save();
    expect(desyncApi.validate).toHaveBeenCalledWith(options);

    const input = control(root, edit.label);
    input.focus();
    input.value = edit.value;
    input.dispatchEvent(new Event('input'));
    pending.resolve(options);
    expect(await saving).toBe(false);
    expect(writes).not.toHaveBeenCalled();
    expect(section.handleModalCancel).not.toHaveBeenCalled();
    expect(control(root, edit.label)).toBe(input);
    expect(input.value).toBe(edit.value);
    const latest = {
      ...options,
      profiles: [
        {
          name: edit.name,
          network: 'tcp',
          stages: [{ kind: 'split', pos: edit.pos }],
        },
      ],
    };
    expect(JSON.parse(source.value)).toEqual(latest);
    expect(await save()).toBe(true);
    expect(writes).toHaveBeenCalledExactlyOnceWith(
      'forkop',
      'v2',
      'desync_options',
      JSON.stringify(latest),
    );
    expect(section.handleModalCancel).toHaveBeenCalledOnce();
  });
  it.each(['input', 'change'])(
    'keeps numeric badInput as an invalid draft on %s until corrected or explicitly cleared',
    (event) => {
      const { root, source } = program({
        profiles: [
          {
            network: 'tcp',
            stages: [{ kind: 'fake', blob: 'tls_google', repeats: 6 }],
          },
        ],
        auto_tune: false,
      });
      const original = source.value;
      const repeats = control(root, 'Fake packet repetitions');
      repeats.validity.badInput = true;
      repeats.value = '';
      repeats.dispatchEvent(new Event(event));
      expect(source.value).toBe(original);
      expect(validateDesyncEditor(source as unknown as Node)).toContain(
        'profiles[0].stages[0].repeats',
      );
      expect(repeats.attrs['aria-invalid']).toBe('true');
      control(root, 'TCP window size').change('64');
      button(root, 'Add stage').click();
      expect(control(root, 'Fake packet repetitions')).toBe(repeats);
      expect(repeats.value).toBe('');
      expect(JSON.parse(source.value).profiles[0].stages).toHaveLength(1);
      expect(JSON.parse(source.value).profiles[0].stages[0].repeats).toBe(6);
      expect(validateDesyncEditor(source as unknown as Node)).not.toBe(true);

      repeats.validity.badInput = false;
      repeats.value = '2';
      repeats.dispatchEvent(new Event(event));
      expect(control(root, 'Fake packet repetitions')).toBe(repeats);
      expect(JSON.parse(source.value).profiles[0].stages[0].repeats).toBe(2);
      expect(JSON.parse(source.value).socket.wsize).toBe(64);
      expect(validateDesyncEditor(source as unknown as Node)).toBe(true);
      expect(repeats.attrs['aria-invalid']).toBe('false');
      repeats.value = '';
      repeats.dispatchEvent(new Event(event));
      expect(JSON.parse(source.value).profiles[0].stages[0]).not.toHaveProperty(
        'repeats',
      );
      expect(validateDesyncEditor(source as unknown as Node)).toBe(true);
    },
  );
});
