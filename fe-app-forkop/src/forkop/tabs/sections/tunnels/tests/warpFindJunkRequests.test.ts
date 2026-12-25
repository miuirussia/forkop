import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { addWarpFindJunkOption } from '../warpFindJunk';
import type { WarpJunkStatus } from '../warpFindJunk';

vi.mock('../../../../services/coreFeatures.service', () => ({
  coreHasWarpFindJunk: () => true,
}));

class NodeStub {
  children: Array<NodeStub | string>;
  value: string;
  disabled = false;
  hidden = false;
  focused = false;
  scrollTop = 0;
  isConnected = true;
  style = { display: '' };
  textContent = '';
  onclick?: () => void;
  onchange?: () => void;
  constructor(
    readonly tag: string,
    readonly attrs: Record<string, unknown> = {},
    children: NodeStub | string | Array<NodeStub | string> = [],
  ) {
    this.children = Array.isArray(children) ? children : [children];
    this.hidden = !!attrs.hidden;
    this.value = String(attrs.value ?? '');
    if (tag === 'select') this.value = (this.children[0] as NodeStub).value;
    this.textContent = this.children
      .filter((child) => typeof child === 'string')
      .join('');
  }
  replaceChildren(...children: Array<NodeStub | string>) {
    this.children = children;
  }
  setAttribute(name: string, value: string) {
    this.attrs[name] = value;
  }
  querySelector(selector: string) {
    return nodes(this).find((node) =>
      selector.startsWith('.')
        ? node.attrs.class === selector.slice(1)
        : selector === '[aria-pressed="true"]' &&
          node.attrs['aria-pressed'] === 'true',
    );
  }
  focus() {
    this.focused = true;
  }
  click() {
    if (!this.disabled) this.onclick?.();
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

function button(root: NodeStub, label: string) {
  const result = nodes(root).find(
    (node) => node.tag === 'button' && node.textContent === label,
  );
  if (!result) throw new Error(`Missing button: ${label}`);
  return result;
}

const idle = (): WarpJunkStatus => ({
  run_id: '',
  running: false,
  max_attempts: 10,
  threshold_pct: 95,
  attempts: [],
});
const running = (): WarpJunkStatus => ({
  ...idle(),
  run_id: 'accepted',
  running: true,
});
const reply = (status: WarpJunkStatus) => ({
  code: 0,
  stdout: JSON.stringify({ success: true, ...status }),
  stderr: '',
});
const exec = vi.fn();

beforeEach(() => {
  vi.useFakeTimers();
  exec.mockReset();
  vi.stubGlobal('fs', { exec });
  vi.stubGlobal(
    'E',
    (
      tag: string | NodeStub[],
      attrs?: Record<string, unknown>,
      children?: NodeStub[],
    ) =>
      Array.isArray(tag)
        ? new NodeStub('fragment', {}, tag)
        : new NodeStub(tag, attrs, children),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

async function openPanel() {
  const option = {
    renderWidget: () => new NodeStub('button'),
    depends: vi.fn(),
  } as unknown as CBIOption;
  const section = { option: () => option } as unknown as CBISection;
  const set = vi.fn();
  addWarpFindJunkOption(section, {
    map: {
      config: 'dialog',
      data: { set },
      checkDepends: vi.fn(),
    } as unknown as CBIMap,
    tunnelId: 'warp',
    options: { jc: { option: 'amnezia_jc' } } as unknown as Record<
      string,
      CBIOption
    >,
    enabled: { option: 'amnezia_enabled' } as CBIOption,
  });
  const root = (await option.renderWidget(
    'settings',
    '0',
    '',
  )) as unknown as NodeStub;
  option.onclick?.(new Event('click'));
  await vi.advanceTimersByTimeAsync(0);
  return {
    root,
    set,
    panel: nodes(root).find((node) => node.attrs.class === 'fkp-warp-search')!,
  };
}

describe('WARP search request recovery', () => {
  it.each(['lost reply', 'conflict'])(
    'discovers and stops the running job after a start %s',
    async (failure) => {
      exec.mockResolvedValueOnce(reply(idle()));
      const { root, panel } = await openPanel();
      if (failure === 'lost reply')
        exec.mockRejectedValueOnce(new Error('ubus reply lost'));
      else
        exec.mockResolvedValueOnce({
          code: 1,
          stdout: JSON.stringify({
            success: false,
            message:
              'WARP scanner is busy or this search has already been replaced',
          }),
        });
      exec.mockResolvedValueOnce(reply(running()));
      button(root, 'Start search').click();
      await vi.advanceTimersByTimeAsync(0);
      expect(exec.mock.calls.map((call) => call[1][2])).toEqual([
        'status',
        'start',
        'status',
      ]);
      expect(button(root, 'Start search').disabled).toBe(true);
      expect(button(root, 'Stop search').disabled).toBe(false);
      exec.mockResolvedValueOnce(
        reply({ ...running(), running: false, cancelled: true }),
      );
      button(root, 'Stop search').click();
      await vi.advanceTimersByTimeAsync(0);
      expect(exec).toHaveBeenLastCalledWith('/usr/bin/forkop', [
        'warp_find_junk',
        'warp',
        'stop',
        '{"run_id":"accepted"}',
      ]);
      expect(button(root, 'Stop search').disabled).toBe(true);
      panel.isConnected = false;
      await vi.advanceTimersByTimeAsync(3000);
      expect(exec).toHaveBeenCalledTimes(4);
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it('does not reconcile or keep polling when the panel is detached during a failed start', async () => {
    exec.mockResolvedValueOnce(reply(idle()));
    const { root, panel } = await openPanel();
    let reject!: (reason: Error) => void;
    exec.mockImplementationOnce(
      () =>
        new Promise((_resolve, rejectRequest) => {
          reject = rejectRequest;
        }),
    );
    button(root, 'Start search').click();
    panel.isConnected = false;
    reject(new Error('disconnected'));
    await vi.advanceTimersByTimeAsync(3000);
    expect(exec).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('stops polling a recovered job once its panel is detached', async () => {
    exec
      .mockResolvedValueOnce(reply(idle()))
      .mockRejectedValueOnce(new Error('lost'))
      .mockResolvedValueOnce(reply(running()));
    const { root, panel } = await openPanel();
    button(root, 'Start search').click();
    await vi.advanceTimersByTimeAsync(0);
    expect(button(root, 'Stop search').disabled).toBe(false);
    panel.isConnected = false;
    await vi.advanceTimersByTimeAsync(3000);
    expect(exec).toHaveBeenCalledTimes(3);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('retries status when the accepted start and its first reconciliation both lose their replies', async () => {
    exec.mockResolvedValueOnce(reply(idle()));
    const { root, panel } = await openPanel();
    exec
      .mockRejectedValueOnce(new Error('start reply lost'))
      .mockRejectedValueOnce(new Error('status reply lost'))
      .mockResolvedValueOnce(reply(running()));
    button(root, 'Start search').click();
    await vi.advanceTimersByTimeAsync(0);
    expect(button(root, 'Start search').disabled).toBe(true);
    await vi.advanceTimersByTimeAsync(1500);
    expect(exec.mock.calls.map((call) => call[1][2])).toEqual([
      'status',
      'start',
      'status',
      'status',
    ]);
    expect(button(root, 'Stop search').disabled).toBe(false);
    panel.isConnected = false;
    await vi.advanceTimersByTimeAsync(1500);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('WARP probe diagnostics', () => {
  it('shows the last failed check in progress and completed attempts', async () => {
    const attempt = {
      attempt: 1,
      profile: 'dns',
      parameters: { jc: 5, jmin: 20, jmax: 80 },
      working: 0,
      scanned: 1,
      total: 2,
      pct: 0,
      incomplete: true,
      last_error: 'Cloudflare trace returned an error',
    };
    exec.mockResolvedValueOnce(reply({ ...running(), current: attempt }));
    const { root } = await openPanel();
    expect(nodes(root).map((node) => node.textContent)).toContain(
      'Last failed check: Cloudflare trace returned an error',
    );
    exec.mockResolvedValueOnce(
      reply({
        ...running(),
        running: false,
        attempts: [{ ...attempt, scanned: 2, incomplete: false }],
        current: undefined,
      }),
    );
    await vi.advanceTimersByTimeAsync(1500);
    expect(nodes(root).map((node) => node.textContent)).toContain(
      'Failed checks: 2 / 2. Last error: Cloudflare trace returned an error',
    );
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([27, 3, 0, 30])(
    'reports failed endpoints separately from %d successful checks',
    async (working) => {
      const attempt = {
        attempt: 1,
        profile: 'stun',
        parameters: { jc: 6, jmin: 32, jmax: 71 },
        working,
        scanned: 30,
        total: 30,
        pct: Math.floor((working * 100) / 30),
        last_error: 'WARP connectivity check failed',
      };
      exec.mockResolvedValueOnce(
        reply({
          ...idle(),
          run_id: 'done',
          attempts: [attempt],
          best: working ? attempt : undefined,
        }),
      );
      const { root } = await openPanel();
      const diagnostics = nodes(root).filter(
        (node) => node.attrs.class === 'fkp-warp-search__diagnostic',
      );
      expect(diagnostics.map((node) => node.textContent)).toEqual(
        working < 30
          ? [
              `Failed checks: ${30 - working} / 30. Last error: WARP connectivity check failed`,
            ]
          : [],
      );
      expect(button(root, 'Use selected parameters').disabled).toBe(
        working === 0,
      );
    },
  );
});

describe('WARP search controls and selection', () => {
  const attempt = (number: number, working = 2) => ({
    attempt: number,
    profile: 'dns',
    parameters: { jc: number, jmin: 20, jmax: 80 },
    working,
    scanned: 2,
    total: 2,
    pct: working * 50,
  });
  const find = (root: NodeStub, className: string) => {
    const node = nodes(root).find((node) => node.attrs.class === className);
    if (!node) throw new Error(`Missing ${className}`);
    return node;
  };

  it('only shows domain controls when the selected profile needs them', async () => {
    exec.mockResolvedValueOnce(reply(idle()));
    const { root } = await openPanel();
    const [profile, hosts] = nodes(root).filter(
      (node) => node.tag === 'select',
    );
    const domainFields = find(root, 'fkp-warp-search__domains');
    const custom = domainFields.children[1] as NodeStub;
    expect(domainFields.hidden).toBe(false);
    expect(custom.hidden).toBe(true);
    hosts.value = 'custom';
    hosts.onchange?.();
    expect(custom.hidden).toBe(false);
    profile.value = 'none';
    profile.onchange?.();
    expect(domainFields.hidden).toBe(true);
    expect(hosts.disabled).toBe(true);
    exec.mockResolvedValueOnce(reply(running()));
    button(root, 'Start search').click();
    await vi.advanceTimersByTimeAsync(0);
    expect(exec).toHaveBeenLastCalledWith('/usr/bin/forkop', [
      'warp_find_junk',
      'warp',
      'start',
      JSON.stringify({
        profile: 'none',
        host_preset: 'custom',
        domains: '',
        max_attempts: 10,
        threshold_pct: 95,
        per_subnet: 2,
      }),
    ]);
  });

  it('selects the best completed result and copies a different picked row to the tunnel draft', async () => {
    const best = attempt(1);
    exec.mockResolvedValueOnce(
      reply({
        ...idle(),
        run_id: 'done',
        attempts: [
          best,
          attempt(2, 1),
          attempt(3, 0),
          { ...attempt(4), incomplete: true },
        ],
        best,
      }),
    );
    const { root, set } = await openPanel();
    const rows = () =>
      nodes(root).filter(
        (node) => node.attrs.class === 'fkp-warp-search__attempt',
      );
    expect(rows()[0].attrs['aria-pressed']).toBe('true');
    expect(rows()[0].attrs['data-best']).toBe('true');
    expect(rows()[2].disabled).toBe(true);
    expect(rows()[3].disabled).toBe(true);
    expect(find(root, 'fkp-warp-search__footer').hidden).toBe(false);
    find(root, 'fkp-warp-search__attempts').scrollTop = 120;
    rows()[1].click();
    expect(rows()[1].focused).toBe(true);
    expect(find(root, 'fkp-warp-search__attempts').scrollTop).toBe(120);
    expect(rows()[0].attrs['aria-pressed']).toBe('false');
    expect(rows()[1].attrs['aria-pressed']).toBe('true');
    button(root, 'Use selected parameters').click();
    expect(set).toHaveBeenCalledWith(
      'dialog',
      'settings',
      'amnezia_enabled',
      '1',
    );
    expect(set).toHaveBeenCalledWith('dialog', 'settings', 'amnezia_jc', '2');
  });

  it('shows only the stop action while running and prevents applying or selecting attempts', async () => {
    const best = attempt(1);
    exec.mockResolvedValueOnce(reply({ ...running(), best, attempts: [best] }));
    const { root } = await openPanel();
    expect(button(root, 'Start search').hidden).toBe(true);
    expect(button(root, 'Stop search').hidden).toBe(false);
    expect(find(root, 'fkp-warp-search__attempt').disabled).toBe(true);
    expect(find(root, 'fkp-warp-search__footer').hidden).toBe(true);
    expect(button(root, 'Use selected parameters').disabled).toBe(true);
  });
});
