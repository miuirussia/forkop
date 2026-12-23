import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { renderCoreDialog } from '../coreDialog';
import { createInstallerRun } from '../installerRun';
import { installerApi } from '../installerApi';
import { executeShellCommand } from '../../../../helpers/executeShellCommand';

vi.mock('../../../../helpers/executeShellCommand', () => ({
  executeShellCommand: vi.fn(),
}));
vi.mock('../../../../helpers/element', () => ({
  E: (type: string, attrs: Record<string, unknown>, children: unknown) => ({
    type,
    attrs,
    children,
    value: '',
  }),
}));
interface Node {
  type: string;
  attrs: { click?: () => void };
  children: Node[] | string;
  value: string;
}
function all(nodes: Node[]): Node[] {
  return nodes.flatMap((node) => [
    node,
    ...(Array.isArray(node.children) ? all(node.children) : []),
  ]);
}
beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

it.each(['beta', 'stable'] as const)(
  'sends an explicit %s core selection through the run controller to the CLI',
  async (channel) => {
    vi.mocked(executeShellCommand).mockResolvedValue({
      stdout: '{"success":true,"id":"core-1","started":true}',
      stderr: '',
    });
    const run = createInstallerRun({
      api: installerApi,
      terminal: { write: vi.fn(), reset: vi.fn() },
      lang: () => 'en',
      onChange: vi.fn(),
      onStartFailed: vi.fn(),
      onAfterRun: vi.fn(),
    });
    let started: Promise<void> | undefined;
    const nodes = renderCoreDialog(
      { sing_box_version: '1.14.10-r3', sing_box_variant: 'full' },
      (selected, variant) => {
        started = run.start('core', variant, false, undefined, selected);
      },
    ) as unknown as Node[];
    const selects = all(nodes).filter((node) => node.type === 'select');
    expect(selects.map((node) => node.value)).toEqual(['stable', 'full']);
    selects[0].value = channel;
    selects[1].value = 'tiny';
    all(nodes).find(
      (node) => node.type === 'button' && node.children === 'Install',
    )!.attrs.click!();
    await started;
    expect(executeShellCommand).toHaveBeenCalledWith({
      command: '/usr/bin/forkop',
      args: ['installer_start', 'core', 'tiny', '0', 'en', '', channel],
      timeout: 15000,
    });
    expect(run.state.action).toBe('core');
    expect(run.state.running).toBe(true);
    expect(run.state.interactive).toBe(false);
  },
);

it.each([
  '1.15.0-beta.4-r2',
  '1.15.0~beta.4-r2',
  '1.15.0_beta4-r2',
  '1.15.0_rc1-r1',
  '1.15.0-alpha.2-r1',
])('recognizes the installed beta in native spelling %s', (version) => {
  const nodes = renderCoreDialog(
    { sing_box_version: version, sing_box_variant: 'base' },
    vi.fn(),
  ) as unknown as Node[];
  expect(all(nodes).find((node) => node.type === 'select')!.value).toBe('beta');
});
