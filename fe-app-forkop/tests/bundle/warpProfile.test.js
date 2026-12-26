import { beforeEach, describe, expect, it } from 'vitest';

import { coreFeatures } from '../lib/coreFeatures.js';
import { createHarness } from '../lib/luciForm.js';

let harness;

beforeEach(() => {
  harness = createHarness();
  harness.bundle.setCoreFeatures({
    ...coreFeatures(),
    warp_autopilot: true,
    warp_masque: true,
  });
  harness.uci.add('forkop', 'section', 'sec');
  Object.assign(harness.store.get('sec'), {
    action: 'connection',
    enabled: '1',
    label: 'Home',
  });
});

const option = (section, name) =>
  section.children.find((child) => child.option === name);

function openTunnel(tunnelId = '') {
  const map = new harness.form.Map('forkop');
  const sections = map.section(harness.form.GridSection, 'section');
  delete sections.load;
  harness.bundle.createSectionContent(sections);
  return harness.openDialog(option(sections, 'tunnels'), 'sec', tunnelId, {
    adding: !tunnelId,
  });
}

async function pressGenerate() {
  const dialog = await openTunnel();
  await option(dialog.map.children[0], '_generate_warp_profile').onclick();
  const value = (name) =>
    dialog.map.data.get(dialog.map.config, 'settings', name);
  return {
    id: value('warp_profile_id'),
    token: value('warp_auth_token'),
    key: value('warp_private_key'),
  };
}

function seedWarpTunnel(extra = {}) {
  harness.uci.add('forkop', 'tunnel', 'tun');
  const stored = harness.store.get('tun');
  Object.assign(stored, {
    section: 'sec',
    kind: 'warp',
    name: 'WARP',
    warp_profile_id: 'profile-id',
    warp_profile_auth_token: 'auth-token',
    warp_profile_private_key: 'AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE=',
    ...extra,
  });
  return stored;
}

const masqueKey =
  'MHcCAQEEIJOGZczLpXTvOtJwf5sXEiT7o31q9oT+tuDf/29Dxhu7oAoGCCqGSM49AwEHoUQDQgAEgMdSOYlPZHsl2ARwe8lM8ANzxffIEEmwcezHLfwSkAoR+/ZHLf85Qx9HLnlZhQBkff6srLC4v8MtZ2KQtlDAvg==';

it('saves and reopens MASQUE while hiding WireGuard controls', async () => {
  const stored = seedWarpTunnel({
    warp_protocol: 'masque',
    warp_masque_version: '2',
    warp_profile_private_key: masqueKey,
    wireguard_mode: 'kernel',
    amnezia_jc: '-1',
    warp_autopilot: '1',
  });
  const dialog = await openTunnel('tun');
  const section = dialog.map.children[0];
  for (const name of [
    'wireguard_mode',
    'warp_keepalive',
    'amnezia_enabled',
    '_warp_find_junk',
    'warp_autopilot',
    'warp_autopilot_interval',
  ]) {
    expect(option(section, name).isActive('settings'), name).toBe(false);
  }
  expect(option(section, 'warp_masque_version').formvalue('settings')).toBe(
    '2',
  );
  expect(await dialog.save()).toEqual({ saved: true });
  expect(stored.warp_protocol).toBe('masque');
  expect(stored.warp_masque_version).toBe('2');
  expect(stored).not.toHaveProperty('wireguard_mode');
  expect(stored).not.toHaveProperty('amnezia_jc');
  expect(stored).not.toHaveProperty('warp_autopilot');
  const reopened = await openTunnel('tun');
  expect(
    option(reopened.map.children[0], 'warp_protocol').formvalue('settings'),
  ).toBe('masque');
});

it('asks for a MASQUE profile and ignores a response after switching protocols', async () => {
  seedWarpTunnel({ warp_protocol: 'masque' });
  const dialog = await openTunnel('tun');
  const section = dialog.map.children[0];
  let finish;
  let requested;
  harness.commands.generate_warp_profile = (...args) => {
    requested = args;
    return new Promise((resolve) => {
      finish = resolve;
    });
  };
  const pending = option(section, '_generate_warp_profile').onclick();
  expect(JSON.stringify(requested)).toContain('masque');
  option(section, 'warp_protocol').formvalue = () => 'wireguard';
  finish({
    code: 0,
    stdout: JSON.stringify({
      id: 'new-id',
      auth_token: 'new-token',
      private_key: masqueKey,
    }),
  });
  await pending;
  expect(
    dialog.map.data.get(dialog.map.config, 'settings', 'warp_profile_id'),
  ).toBe('profile-id');
});

it.each(['system', 'kernel'])(
  'saves and clears the WARP %s mode',
  async (mode) => {
    const stored = seedWarpTunnel();
    const dialog = await openTunnel('tun');
    const field = option(dialog.map.children[0], 'wireguard_mode');
    expect(field.isActive('settings')).toBe(true);
    expect(field.keylist).toEqual(['userspace', 'system', 'kernel']);
    expect(field.formvalue('settings')).toBe('userspace');
    field.formvalue = () => mode;
    expect(await dialog.save()).toEqual({ saved: true });
    expect(stored.wireguard_mode).toBe(mode);

    const reopened = await openTunnel('tun');
    const reopenedMode = option(reopened.map.children[0], 'wireguard_mode');
    expect(reopenedMode.formvalue('settings')).toBe(mode);
    reopenedMode.formvalue = () => 'userspace';
    expect(await reopened.save()).toEqual({ saved: true });
    expect(stored).not.toHaveProperty('wireguard_mode');
  },
);

it('reads the former WARP Kernel flag and saves it as a mode', async () => {
  const stored = seedWarpTunnel({ warp_kernel: '1' });
  const dialog = await openTunnel('tun');
  const field = option(dialog.map.children[0], 'wireguard_mode');
  expect(field.formvalue('settings')).toBe('kernel');
  expect(await dialog.save()).toEqual({ saved: true });
  expect(stored.wireguard_mode).toBe('kernel');
  expect(stored).not.toHaveProperty('warp_kernel');
});

it('saves Autopilot settings and can clear all location filters', async () => {
  const stored = seedWarpTunnel();
  const dialog = await openTunnel('tun');
  const fields = dialog.map.children[0];
  option(fields, 'warp_autopilot').formvalue = () => '1';
  option(fields, 'warp_autopilot_interval').formvalue = () => '15';
  option(fields, 'warp_autopilot_exclude_colos').formvalue = () => 'dme led';
  option(fields, 'warp_autopilot_countries').formvalue = () => 'fi de';
  expect(await dialog.save()).toEqual({ saved: true });
  expect(stored).toMatchObject({
    warp_autopilot: '1',
    warp_autopilot_interval: '15',
    warp_autopilot_exclude_colos: 'DME LED',
    warp_autopilot_countries: 'FI DE',
  });
  const reopened = await openTunnel('tun');
  const reopenedFields = reopened.map.children[0];
  expect(option(reopenedFields, 'warp_autopilot').formvalue('settings')).toBe(
    '1',
  );
  expect(
    option(reopenedFields, '_warp_autopilot_status').isActive('settings'),
  ).toBe(true);
  option(reopenedFields, 'warp_autopilot_exclude_colos').formvalue = () => '';
  option(reopenedFields, 'warp_autopilot_countries').formvalue = () => '';
  expect(await reopened.save()).toEqual({ saved: true });
  expect(stored).not.toHaveProperty('warp_autopilot_exclude_colos');
  expect(stored).not.toHaveProperty('warp_autopilot_countries');
});

it('keeps the default and explicit mode when changing tunnel type', async () => {
  const dialog = await openTunnel();
  const fields = dialog.map.children[0];
  const mode = option(fields, 'wireguard_mode');
  const type = option(fields, 'tunnel_type');
  expect(mode.formvalue('settings')).toBe('userspace');
  type.formvalue = () => 'warp';
  type.onchange(null, 'settings', 'warp');
  expect(mode.formvalue('settings')).toBe('userspace');

  mode.formvalue = () => 'kernel';
  type.formvalue = () => 'wireguard';
  type.onchange(null, 'settings', 'wireguard');
  expect(mode.formvalue('settings')).toBe('kernel');
});

describe('the WARP profile button', () => {
  it('fills the profile the router generated', async () => {
    harness.commands.generate_warp_profile = () =>
      Promise.resolve({
        code: 0,
        stdout: JSON.stringify({
          id: 'profile-id',
          auth_token: 'auth-token',
          private_key: 'private-key',
        }),
      });

    expect(await pressGenerate()).toEqual({
      id: 'profile-id',
      token: 'auth-token',
      key: 'private-key',
    });
    expect(harness.notifications).toEqual([]);
  });

  it('leaves a refused generation to the alert its log line raises', async () => {
    harness.commands.generate_warp_profile = () =>
      Promise.resolve({
        code: 1,
        stdout: '',
        stderr:
          'Failed to generate WARP profile: net/http: TLS handshake timeout\n',
      });

    const filled = await pressGenerate();

    expect(harness.notifications).toEqual([]);
    expect(filled.id ?? '').toBe('');
  });

  it('says why when the call never reached the router', async () => {
    harness.commands.generate_warp_profile = () =>
      Promise.reject(new Error('XHR request timed out'));

    await pressGenerate();

    expect(harness.notifications).toEqual([
      { title: 'Forkop Error', text: 'XHR request timed out', kind: 'error' },
    ]);
  });
});
