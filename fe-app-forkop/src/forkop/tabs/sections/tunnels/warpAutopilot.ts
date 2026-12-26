import { E } from '../../../../helpers/element';
import { wholeNumberField } from '../../../../validators/fields';
import { message } from '../../../../validators/messages';
import { coreHasWarpAutopilot } from '../../../services/coreFeatures.service';

export const WARP_AUTOPILOT_NUMBERS = {
  interval: [30, 10, 3600],
  failures: [3, 1, 10],
  cooldown: [120, 30, 86400],
  max_rtt: [1500, 0, 10000],
  candidates: [24, 1, 128],
} as const;

export const WARP_AUTOPILOT_KEYS = [
  'warp_autopilot',
  ...Object.keys(WARP_AUTOPILOT_NUMBERS).map((key) => `warp_autopilot_${key}`),
  'warp_autopilot_exclude_colos',
  'warp_autopilot_countries',
];

export function validLocationCodes(value: unknown, length: 2 | 3) {
  const entries = `${value ?? ''}`
    .trim()
    .split(/[ ,\s]+/u)
    .filter(Boolean);
  const pattern = length === 2 ? /^[a-z]{2}$/iu : /^[a-z]{3}$/iu;
  return entries.length <= 64 && entries.every((entry) => pattern.test(entry));
}

export function validWarpAutopilot(settings: ChildSettings) {
  if (settings.warp_autopilot !== '1') return true;
  return (
    coreHasWarpAutopilot() &&
    Object.entries(WARP_AUTOPILOT_NUMBERS).every(
      ([key, [, min, max]]) =>
        wholeNumberField(min, max)('', settings[`warp_autopilot_${key}`]) ===
        true,
    ) &&
    validLocationCodes(settings.warp_autopilot_exclude_colos, 3) &&
    validLocationCodes(settings.warp_autopilot_countries, 2)
  );
}

export function addWarpAutopilotOptions(section: CBISection, tunnelId: string) {
  const enabled = section.option(
    form.Flag,
    'warp_autopilot',
    _('WARP Autopilot'),
    _(
      'Check the tunnel and find another endpoint when connectivity or location changes',
    ),
  );
  enabled.default = '0';
  enabled.validate = (_id, value) =>
    value !== '1' || coreHasWarpAutopilot()
      ? true
      : _('Update sing-box-forkop to use WARP Autopilot');
  enabled.depends({ tunnel_type: 'warp', warp_protocol: 'wireguard' });

  const labels = {
    interval: _('Check interval, seconds'),
    failures: _('Consecutive failures before replacement'),
    cooldown: _('Minimum time between replacements, seconds'),
    max_rtt: _('Maximum response time, milliseconds (0: unlimited)'),
    candidates: _('Maximum endpoints per search'),
  };
  Object.entries(WARP_AUTOPILOT_NUMBERS).forEach(([key, [value, min, max]]) => {
    const option = section.option(
      form.Value,
      `warp_autopilot_${key}`,
      labels[key as keyof typeof labels],
    );
    option.placeholder = String(value);
    option.rmempty = true;
    option.validate = wholeNumberField(min, max);
    option.depends({
      tunnel_type: 'warp',
      warp_protocol: 'wireguard',
      warp_autopilot: '1',
    });
  });

  const colos = section.option(
    form.Value,
    'warp_autopilot_exclude_colos',
    _('Excluded Cloudflare locations'),
    _(
      'Three-letter codes separated by spaces, for example DME LED. Empty: any location',
    ),
  );
  colos.rmempty = true;
  colos.validate = (_id, value) =>
    validLocationCodes(value, 3) ? true : message.fixSettings();
  colos.depends({
    tunnel_type: 'warp',
    warp_protocol: 'wireguard',
    warp_autopilot: '1',
  });

  const countries = section.option(
    form.Value,
    'warp_autopilot_countries',
    _('Allowed countries'),
    _(
      'Two-letter country codes separated by spaces, for example FI DE. Empty: any country',
    ),
  );
  countries.rmempty = true;
  countries.validate = (_id, value) =>
    validLocationCodes(value, 2) ? true : message.fixSettings();
  countries.depends({
    tunnel_type: 'warp',
    warp_protocol: 'wireguard',
    warp_autopilot: '1',
  });

  if (!tunnelId) return;
  const status = section.option(
    form.Button,
    '_warp_autopilot_status',
    _('WARP Autopilot status'),
  );
  status.inputtitle = _('Show status');
  status.depends({
    tunnel_type: 'warp',
    warp_protocol: 'wireguard',
    warp_autopilot: '1',
  });
  let panel: HTMLElement | undefined;
  const renderWidget = status.renderWidget;
  status.renderWidget = function (sectionId, optionIndex, cfgvalue) {
    const widget = renderWidget.call(
      this,
      sectionId,
      optionIndex,
      cfgvalue,
    ) as DocumentFragment;
    panel = E('div', { 'aria-live': 'polite' });
    return E([widget, panel]);
  };
  status.onclick = async () => {
    try {
      const reply = await fs.exec('/usr/bin/forkop', [
        'warp_autopilot_status',
        tunnelId,
      ]);
      if (reply.code)
        throw new Error(reply.stderr || _('Could not read Autopilot status'));
      const data = JSON.parse(reply.stdout) as {
        running: boolean;
        tunnels: {
          state: string;
          fails: number;
          checks: number;
          successes: number;
          swaps: number;
          active?: { address: string; port: number };
          colo?: string;
          country?: string;
          latency?: number;
          error?: string;
          history?: {
            at: number;
            endpoint: { address: string; port: number };
            colo: string;
            country: string;
          }[];
        }[];
      };
      const tunnel = data.tunnels[0];
      const states: Record<string, string> = {
        idle: _('Waiting'),
        checking: _('Checking'),
        healthy: _('Healthy'),
        degraded: _('Degraded'),
        scanning: _('Searching for an endpoint'),
        verifying: _('Verifying replacement'),
        backoff: _('Waiting before retry'),
      };
      panel?.replaceChildren(
        ...[
          E(
            'p',
            {},
            tunnel && data.running
              ? states[tunnel.state] || tunnel.state
              : _('Apply settings and start Forkop to enable Autopilot'),
          ),
          ...(tunnel
            ? [
                E(
                  'p',
                  {},
                  _('Successful checks: %d / %d; replacements: %d').format(
                    tunnel.successes,
                    tunnel.checks,
                    tunnel.swaps,
                  ),
                ),
                E(
                  'p',
                  {},
                  [
                    tunnel.active
                      ? `${tunnel.active.address}:${tunnel.active.port}`
                      : '',
                    tunnel.colo,
                    tunnel.country,
                    tunnel.latency != null ? `${tunnel.latency} ms` : '',
                  ]
                    .filter(Boolean)
                    .join(' · '),
                ),
                E('p', {}, tunnel.error || ''),
                ...(tunnel.history?.length
                  ? [
                      E('h4', {}, _('Recent endpoint changes')),
                      E(
                        'table',
                        { class: 'table' },
                        [...tunnel.history]
                          .reverse()
                          .map((entry) =>
                            E('tr', { class: 'tr' }, [
                              E(
                                'td',
                                { class: 'td' },
                                new Date(entry.at * 1000).toLocaleString(),
                              ),
                              E(
                                'td',
                                { class: 'td' },
                                `${entry.endpoint.address}:${entry.endpoint.port}`,
                              ),
                              E(
                                'td',
                                { class: 'td' },
                                `${entry.colo} · ${entry.country}`,
                              ),
                            ]),
                          ),
                      ),
                    ]
                  : []),
              ]
            : []),
        ],
      );
    } catch (error) {
      ui.addNotification(
        _('Forkop Error'),
        E('p', {}, error instanceof Error ? error.message : String(error)),
        'error',
      );
    }
  };
}
