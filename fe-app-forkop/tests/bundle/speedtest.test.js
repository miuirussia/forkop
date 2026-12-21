import { beforeEach, describe, expect, it } from 'vitest';
import { createHarness } from '../lib/luciForm.js';

let harness;
beforeEach(() => {
  harness = createHarness();
});

async function speedDialog() {
  harness.uci.add('forkop', 'section', 'main');
  harness.uci.set('forkop', 'main', 'action', 'connection');
  harness.uci.add('forkop', 'speedtest', 'speed');
  Object.entries({
    section: 'main',
    name: 'Download',
    check_interval: '15m',
    probe_timeout: '10s',
    max_bytes: '4194304',
    tolerance: '20',
    testing_url: 'https://speed.cloudflare.com/__down?bytes=4194304',
    idle_timeout: '30m',
    interrupt_exist_connections: '0',
    server_filter_mode: 'all',
  }).forEach(([key, value]) => harness.uci.set('forkop', 'speed', key, value));
  const map = new harness.form.Map('forkop');
  const grid = map.section(harness.form.GridSection, 'section');
  harness.bundle.createSectionContent(grid);
  const option = grid.children.find((item) => item.option === 'speedtest');
  expect(option.childType).toBe('speedtest');
  const dialog = await harness.openDialog(option, 'main', 'speed');
  const field = (name) =>
    dialog.map.children[0].children.find((item) => item.option === name);
  return { dialog, field, option };
}

describe('SpeedTest settings', () => {
  it('offers download providers and accepts a custom file URL', async () => {
    const { field } = await speedDialog();
    const url = field('testing_url');
    expect(url.default).toBe(
      'https://speed.cloudflare.com/__down?bytes=4194304',
    );
    expect(url.keylist).toEqual(
      expect.arrayContaining([
        'https://proof.ovh.net/files/10Mb.dat',
        'https://fsn1-speed.hetzner.com/100MB.bin',
        'https://nbg1-speed.hetzner.com/100MB.bin',
        'https://hel1-speed.hetzner.com/100MB.bin',
      ]),
    );
    expect(url.validate('speed', 'https://my.example/download.bin')).toBe(true);
    expect(field('probe_concurrency').default).toBe('1');
    expect(field('expected_status')).toBeUndefined();
  });

  it('validates download limits and the percentage threshold', async () => {
    const { field } = await speedDialog();
    for (const [name, good, bad] of [
      ['max_bytes', ['16384', '4194304'], ['', '16383', '4194305', '1.5']],
      [
        'max_total_bytes',
        ['0', '16384', '67108864', '9007199254740991'],
        ['', '-1', '16383', '1.5', 'abc', '9007199254740992'],
      ],
      ['tolerance', ['0', '100'], ['', '-1', '101']],
      ['check_interval', ['30s', '15m'], ['29s', '0s']],
      ['probe_timeout', ['1s', '1m'], ['0s', '61s']],
      [
        'probe_concurrency',
        ['1', '4', '64'],
        ['', '0', '-1', '65', '1.5', 'abc'],
      ],
    ]) {
      for (const value of good)
        expect(field(name).validate('speed', value), `${name}=${value}`).toBe(
          true,
        );
      for (const value of bad)
        expect(
          field(name).validate('speed', value),
          `${name}=${value}`,
        ).not.toBe(true);
    }
  });

  it('saves the number of parallel checks', async () => {
    const { dialog, field } = await speedDialog();
    field('probe_concurrency').formvalue = () => '4';
    expect(await dialog.save()).toEqual({ saved: true });
    expect(harness.uci.get('forkop', 'speed', 'probe_concurrency')).toBe('4');
  });

  it('saves and reloads the traffic limit per round', async () => {
    const { dialog, field, option } = await speedDialog();
    expect(field('max_total_bytes').default).toBe('0');
    field('max_total_bytes').formvalue = () => '16777216';
    expect(await dialog.save()).toEqual({ saved: true });
    expect(harness.uci.get('forkop', 'speed', 'max_total_bytes')).toBe(
      '16777216',
    );
    const reopened = await harness.openDialog(option, 'main', 'speed');
    expect(
      reopened.map.data.get(reopened.map.config, 'settings', 'max_total_bytes'),
    ).toBe('16777216');
  });
});
