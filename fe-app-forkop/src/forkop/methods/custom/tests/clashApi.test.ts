import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ClashAPI } from '../../../types';

const mocks = vi.hoisted(() => ({
  config: vi.fn(),
  clashApi: vi.fn(),
}));

vi.mock('../getConfigSections', () => ({ getConfigSections: mocks.config }));
vi.mock('../../shell', () => ({
  ForkopShellMethods: { clashApi: mocks.clashApi },
}));
vi.mock('../../../../helpers/getClashApiUrl', () => ({
  canUseDirectClashApi: () => true,
  getClashApiUrl: () => 'http://router.example:9090',
}));

beforeEach(() => {
  vi.resetModules();
  mocks.config.mockResolvedValue([
    { '.type': 'settings', latency_test_url: 'https://example.com/check' },
  ]);
  mocks.clashApi.mockReset();
  mocks.clashApi.mockResolvedValue({
    success: true,
    data: { status: 204, body: '' },
  });
});

afterEach(() => vi.unstubAllGlobals());

function proxy(name: string, type: string, all?: string[]): ClashAPI.ProxyBase {
  return { name, type, udp: true, history: [], ...(all ? { all } : {}) };
}

it.each(['direct', 'CLI'])(
  'loads omitted endpoints once through the %s transport, including nested groups',
  async (transport) => {
    const warp = proxy('Secured/External', 'WARP');
    const phobos = proxy('DirectNL/nl', 'Phobos');
    const fastest = {
      ...proxy('DirectNL/Fastest', 'URLTest', [phobos.name]),
      now: phobos.name,
    };
    const listed = {
      Secured: {
        ...proxy('Secured', 'Selector', [warp.name]),
        now: warp.name,
      },
      DirectNL: proxy('DirectNL', 'Selector', [fastest.name, phobos.name]),
    };
    const payloads: Record<string, unknown> = {
      '/proxies': { proxies: listed },
      '/proxies/Secured%2FExternal': warp,
      '/proxies/DirectNL%2FFastest': fastest,
      '/proxies/DirectNL%2Fnl': phobos,
    };
    const paths: string[] = [];
    const reply = (path: string) => {
      paths.push(path);
      expect(payloads).toHaveProperty(path);
      return JSON.stringify(payloads[path]);
    };
    if (transport === 'direct') {
      vi.stubGlobal(
        'fetch',
        vi.fn(async (url: string) => ({
          status: 200,
          text: async () => reply(new URL(url).pathname),
        })),
      );
    } else {
      vi.stubGlobal('fetch', undefined);
      mocks.clashApi.mockImplementation(
        async (method: string, path: string) => {
          expect(method).toBe('GET');
          return { success: true, data: { status: 200, body: reply(path) } };
        },
      );
    }
    const { getClashApiProxies } = await import('../clashApi');

    expect(await getClashApiProxies()).toEqual({
      success: true,
      data: {
        proxies: {
          ...listed,
          [warp.name]: warp,
          [phobos.name]: phobos,
          [fastest.name]: fastest,
        },
      },
    });
    expect(paths.sort()).toEqual(Object.keys(payloads).sort());
    if (transport === 'direct') expect(mocks.clashApi).not.toHaveBeenCalled();
  },
);

it('keeps listed proxies without extra reads when the snapshot is complete', async () => {
  const node = proxy('Office/Node', 'VLESS');
  const data = {
    proxies: {
      Office: proxy('Office', 'Selector', [node.name]),
      [node.name]: node,
    },
  };
  const fetchMock = vi.fn().mockResolvedValue({
    status: 200,
    text: async () => JSON.stringify(data),
  });
  vi.stubGlobal('fetch', fetchMock);
  const { getClashApiProxies } = await import('../clashApi');

  expect(await getClashApiProxies()).toEqual({ success: true, data });
  expect(fetchMock).toHaveBeenCalledOnce();
});

it('keeps available nodes when an omitted member returns 404 and stops at cycles', async () => {
  const group = {
    ...proxy('Office', 'Selector', ['Office/Nested', 'Office/Gone']),
    now: 'Office/Gone',
  };
  const nested = proxy('Office/Nested', 'Selector', ['Office', 'Office/Gone']);
  const fetchMock = vi.fn(async (url: string) => {
    const path = new URL(url).pathname;
    return {
      status: path === '/proxies/Office%2FGone' ? 404 : 200,
      text: async () =>
        JSON.stringify(
          path === '/proxies'
            ? { proxies: { Office: group } }
            : path === '/proxies/Office%2FNested'
              ? nested
              : { message: 'Resource not found' },
        ),
    };
  });
  vi.stubGlobal('fetch', fetchMock);
  const { getClashApiProxies } = await import('../clashApi');

  expect(await getClashApiProxies()).toEqual({
    success: true,
    data: { proxies: { Office: group, [nested.name]: nested } },
  });
  expect(fetchMock).toHaveBeenCalledTimes(3);
});

it('loads selected and fallback level endpoints when all is absent', async () => {
  const selected = proxy('Office/Selected', 'WARP');
  const backup = proxy('Office/Backup', 'Phobos');
  const group = {
    ...proxy('Office', 'Fallback'),
    now: selected.name,
    groups: [{ outbounds: [selected.name, backup.name] }],
  };
  const payloads: Record<string, unknown> = {
    '/proxies': { proxies: { Office: group } },
    '/proxies/Office%2FSelected': selected,
    '/proxies/Office%2FBackup': backup,
  };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => ({
      status: 200,
      text: async () => JSON.stringify(payloads[new URL(url).pathname]),
    })),
  );
  const { getClashApiProxies } = await import('../clashApi');

  expect(await getClashApiProxies()).toEqual({
    success: true,
    data: {
      proxies: {
        Office: group,
        [selected.name]: selected,
        [backup.name]: backup,
      },
    },
  });
});

it('preserves a failed proxy listing without requesting members', async () => {
  const fetchMock = vi.fn().mockResolvedValue({
    status: 503,
    text: async () => JSON.stringify({ message: 'Unavailable' }),
  });
  vi.stubGlobal('fetch', fetchMock);
  const { getClashApiProxies } = await import('../clashApi');

  expect(await getClashApiProxies()).toEqual({
    success: false,
    error: 'Unavailable',
    status: 503,
  });
  expect(fetchMock).toHaveBeenCalledOnce();
});

it('chooses the CLI before sending concurrent first mutations to an unreachable controller', async () => {
  const fetchMock = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'));
  vi.stubGlobal('fetch', fetchMock);
  const { updateClashApiProxyProviders } = await import('../clashApi');

  expect((await updateClashApiProxyProviders(['one', 'two'])).success).toBe(
    true,
  );
  expect(fetchMock).toHaveBeenCalledOnce();
  expect(fetchMock).toHaveBeenCalledWith(
    'http://router.example:9090/version',
    expect.anything(),
  );
  expect(mocks.clashApi).toHaveBeenCalledTimes(2);
});

it('asks for the exit of an outbound by its encoded tag', async () => {
  const report = {
    outbound: 'main/sub1/🇳🇱 Node',
    ipv4: { address: '203.0.113.7', country: 'NL' },
    ipv6: { error: 'connection refused' },
  };
  const fetchMock = vi.fn().mockResolvedValue({
    status: 200,
    text: async () => JSON.stringify(report),
  });
  vi.stubGlobal('fetch', fetchMock);
  const { getClashApiProxyExit } = await import('../clashApi');

  expect(await getClashApiProxyExit('main-out/selector')).toEqual({
    success: true,
    data: report,
  });
  expect(fetchMock).toHaveBeenLastCalledWith(
    'http://router.example:9090/proxies/main-out%2Fselector/exit?timeout=5000',
    expect.anything(),
  );
});

it('loads the configured test URL before the first latency request', async () => {
  const fetchMock = vi
    .fn()
    .mockResolvedValue({ status: 200, text: async () => '{}' });
  vi.stubGlobal('fetch', fetchMock);
  const { getClashApiProxyLatency } = await import('../clashApi');

  await getClashApiProxyLatency('node');
  expect(fetchMock).toHaveBeenLastCalledWith(
    'http://router.example:9090/proxies/node/delay?url=https%3A%2F%2Fexample.com%2Fcheck&timeout=5000',
    expect.anything(),
  );
});
