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
  isConnected = true;
  style = { display: '' };
  textContent = '';
  onclick?: () => void;
  constructor(
    readonly tag: string,
    readonly attrs: Record<string, unknown> = {},
    children: NodeStub | string | Array<NodeStub | string> = [],
  ) {
    this.children = Array.isArray(children) ? children : [children];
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
  addWarpFindJunkOption(section, {
    map: {} as CBIMap,
    tunnelId: 'warp',
    options: {},
    enabled: {} as CBIOption,
  });
  const root = (await option.renderWidget(
    'settings',
    '0',
    '',
  )) as unknown as NodeStub;
  option.onclick?.(new Event('click'));
  await vi.advanceTimersByTimeAsync(0);
  return { root, panel: root.children[1] as NodeStub };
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
      'Cloudflare trace returned an error',
    );
    expect(vi.getTimerCount()).toBe(0);
  });
});
