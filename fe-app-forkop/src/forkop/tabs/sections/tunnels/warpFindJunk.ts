import { E } from '../../../../helpers/element';
import { setModalOptionValue } from '../../../cbi/modal';
import { coreHasWarpFindJunk } from '../../../services/coreFeatures.service';

export const WARP_JUNK_KEYS = [
  'jc',
  'jmin',
  'jmax',
  'i1',
  'i2',
  'i3',
  'i4',
  'i5',
] as const;

export interface WarpJunkAttempt {
  attempt: number;
  parameters: Record<string, string | number>;
  profile: string;
  domain?: string;
  working: number;
  scanned: number;
  total: number;
  pct: number;
  latency?: number;
  last_error?: string;
  incomplete?: boolean;
}

export interface WarpJunkStatus {
  run_id: string;
  running: boolean;
  busy?: boolean;
  max_attempts: number;
  threshold_pct: number;
  attempts: WarpJunkAttempt[];
  current?: WarpJunkAttempt;
  best?: WarpJunkAttempt;
  cancelled?: boolean;
  error?: string;
}

export function usableWarpJunkAttempt(attempt?: WarpJunkAttempt) {
  return (
    !!attempt &&
    !attempt.incomplete &&
    attempt.total > 0 &&
    attempt.scanned === attempt.total &&
    attempt.working > 0
  );
}

export function applyWarpJunkAttempt(
  map: CBIMap,
  options: Record<string, CBIOption>,
  enabled: CBIOption,
  attempt: WarpJunkAttempt,
) {
  if (!usableWarpJunkAttempt(attempt)) return false;
  setModalOptionValue(map, enabled, '1');
  WARP_JUNK_KEYS.forEach((key) => {
    if (options[key])
      setModalOptionValue(
        map,
        options[key],
        String(attempt.parameters[key] ?? ''),
      );
  });
  map.checkDepends();
  return true;
}

export function warpJunkNumbers(
  attempts: string,
  threshold: string,
  perSubnet: string,
) {
  const values = [attempts, threshold, perSubnet];
  const bounds = [
    [1, 30],
    [50, 100],
    [1, 5],
  ];
  return values.every(
    (value, i) =>
      /^\d+$/u.test(value) &&
      Number(value) >= bounds[i][0] &&
      Number(value) <= bounds[i][1],
  );
}

function searchError(message: string) {
  const known: Record<string, string> = {
    'Start Forkop before searching for WARP parameters': _(
      'Start Forkop before searching for WARP parameters',
    ),
    'Save the WARP tunnel, apply settings and start Forkop before searching': _(
      'Save the WARP tunnel, apply settings and start Forkop before searching',
    ),
    'Apply the WARP tunnel and update sing-box-forkop to use parameter search':
      _(
        'Apply the WARP tunnel and update sing-box-forkop to use parameter search',
      ),
    'WARP scanner is busy or this search has already been replaced': _(
      'WARP scanner is busy or this search has already been replaced',
    ),
    'WARP parameter search request failed': _(
      'WARP parameter search request failed',
    ),
    'The core returned an invalid WARP parameter search response': _(
      'The core returned an invalid WARP parameter search response',
    ),
    'No working WARP parameter sets found': _(
      'No working WARP parameter sets found',
    ),
    'WARP parameter search exceeded 20 minutes': _(
      'WARP parameter search exceeded 20 minutes',
    ),
    'cannot register the separate WARP scanner profile': _(
      'Could not register the separate WARP scanner profile. Check the WARP request route in Settings',
    ),
    'WARP connectivity check failed': _('WARP connectivity check failed'),
    'WARP connectivity check timed out': _('WARP connectivity check timed out'),
    'WARP TLS certificate verification failed': _(
      'WARP TLS certificate verification failed',
    ),
    'Cloudflare trace returned an error': _(
      'Cloudflare trace returned an error',
    ),
    'Invalid Cloudflare trace response': _('Invalid Cloudflare trace response'),
    'Cloudflare trace did not confirm WARP': _(
      'Cloudflare trace did not confirm WARP',
    ),
    'Cannot construct WARP check': _('Cannot construct WARP check'),
  };
  return known[message] || message;
}

async function request(tunnelId: string, action: string, body?: object) {
  const response = await fs.exec('/usr/bin/forkop', [
    'warp_find_junk',
    tunnelId,
    action,
    body ? JSON.stringify(body) : '',
  ]);
  let data: WarpJunkStatus & { success?: boolean; message?: string };
  try {
    data = JSON.parse(response.stdout);
  } catch {
    throw new Error(
      response.stderr || _('Could not read WARP parameter search'),
    );
  }
  if (response.code || !data.success)
    throw new Error(
      searchError(data.message || '') ||
        response.stderr ||
        _('WARP parameter search failed'),
    );
  return data;
}

export function addWarpFindJunkOption(
  section: CBISection,
  context: {
    map: CBIMap;
    tunnelId: string;
    options: Record<string, CBIOption>;
    enabled: CBIOption;
  },
) {
  const option = section.option(
    form.Button,
    '_warp_find_junk',
    _('WARP parameter search'),
  );
  option.inputtitle = _('Find parameters');
  option.depends({ tunnel_type: 'warp', warp_protocol: 'wireguard' });
  option.description = _(
    'Compare obfuscation parameters using real WARP connections. The search uses the applied tunnel and may take several minutes',
  );
  let panel: HTMLElement | undefined;
  let actions: HTMLElement;
  let show: (() => void) | undefined;
  const renderWidget = option.renderWidget;
  option.renderWidget = function (sectionId, optionIndex, cfgvalue) {
    const widget = renderWidget.call(
      this,
      sectionId,
      optionIndex,
      cfgvalue,
    ) as DocumentFragment;
    panel = E('div', { class: 'fkp-warp-search', hidden: true });
    actions = E('div', { class: 'fkp-warp-search__actions' }, [widget]);
    show = undefined;
    return E('div', { class: 'fkp-warp-search-option' }, [
      E('div', { class: 'fkp-warp-search__header' }, [
        E('h4', {}, _('WARP parameter search')),
        actions,
      ]),
      E('p', { class: 'fkp-warp-search__hint' }, option.description),
      panel,
    ]);
  };
  option.onclick = () => {
    if (!panel) return;
    if (!context.tunnelId || !coreHasWarpFindJunk()) {
      panel.hidden = false;
      panel.replaceChildren(
        E(
          'p',
          {},
          !context.tunnelId
            ? _(
                'Save the WARP tunnel, apply settings and start Forkop before searching',
              )
            : _('Update sing-box-forkop to search for WARP parameters'),
        ),
      );
      return;
    }
    if (!show) show = createPanel(panel, context, actions);
    show();
  };
}

function createPanel(
  panel: HTMLElement,
  context: {
    map: CBIMap;
    tunnelId: string;
    options: Record<string, CBIOption>;
    enabled: CBIOption;
  },
  actions: HTMLElement,
) {
  const select = (values: [string, string][]) =>
    E(
      'select',
      { class: 'cbi-input-select' },
      values.map(([value, label]) => E('option', { value }, label)),
    ) as HTMLSelectElement;
  const profile = select([
    ['random', _('Random profile')],
    ['quic_initial', 'QUIC Initial'],
    ['dns', 'DNS'],
    ['stun', 'STUN'],
    ['dtls', 'DTLS'],
    ['sip', 'SIP'],
    ['none', _('Junk packets only')],
  ]);
  const hosts = select([
    ['default', _('Default domains')],
    ['ru_whitelist', _('Russian domains')],
    ['cdn', _('CDN domains')],
    ['custom', _('Custom domains')],
  ]);
  const domains = E('input', {
    type: 'text',
    class: 'cbi-input-text',
    placeholder: 'example.com, example.org',
    maxLength: 2048,
  }) as HTMLInputElement;
  const number = (value: number, min: number, max: number) =>
    E('input', {
      type: 'number',
      class: 'cbi-input-text',
      value: String(value),
      min: String(min),
      max: String(max),
      step: '1',
    }) as HTMLInputElement;
  const attempts = number(10, 1, 30),
    threshold = number(95, 50, 100),
    perSubnet = number(2, 1, 5);
  const field = (label: string, input: HTMLElement) =>
    E('label', { class: 'fkp-warp-search__field' }, [
      E('span', {}, label),
      input,
    ]);
  const domainFields = E('div', { class: 'fkp-warp-search__domains' }, [
    field(_('Signature domains'), hosts),
    field(_('Custom domains'), domains),
  ]);
  const customField = domainFields.children[1] as HTMLElement;
  const output = E('div', { class: 'fkp-warp-search__output' });
  const error = E('p', {
    class: 'fkp-warp-search__message',
    role: 'status',
    'aria-live': 'polite',
  });
  const button = (label: string, kind = 'action') =>
    E(
      'button',
      { type: 'button', class: `btn cbi-button cbi-button-${kind}` },
      label,
    ) as HTMLButtonElement;
  const start = button(_('Start search'), 'apply'),
    stop = button(_('Stop search'), 'remove'),
    apply = button(_('Use selected parameters'), 'apply');
  const selection = E('span', { class: 'fkp-warp-search__selection' });
  const footer = E('div', { class: 'fkp-warp-search__footer', hidden: true }, [
    selection,
    apply,
  ]);
  const inputs = [profile, hosts, domains, attempts, threshold, perSubnet];
  let state: WarpJunkStatus | undefined;
  let selected: number | undefined;
  let pending = false;
  let stopping = false;
  let reconciling = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function render() {
    const running = !!state?.running;
    inputs.forEach((input) => {
      input.disabled = pending || running;
    });
    const hasSignature = profile.value !== 'none';
    domainFields.hidden = !hasSignature;
    customField.hidden = hosts.value !== 'custom';
    hosts.disabled ||= !hasSignature;
    domains.disabled ||= !hasSignature || hosts.value !== 'custom';
    start.hidden = running;
    stop.hidden = !running;
    start.disabled = pending || running || reconciling || !!state?.busy;
    stop.disabled = pending || !running || stopping;
    apply.disabled =
      pending || running || reconciling || !usableWarpJunkAttempt(chosen());
    const active = chosen();
    footer.hidden = running || !usableWarpJunkAttempt(active);
    selection.textContent = active
      ? `${_('Attempt')} ${active.attempt} · ${active.working}/${active.total} (${active.pct}%)`
      : '';
    if (!state) return;
    const progress = state.current;
    const label =
      stopping && running
        ? _('Stopping search')
        : running
          ? _('Searching for WARP parameters')
          : state.cancelled
            ? _('Search stopped')
            : state.busy
              ? _('WARP scanner is busy')
              : state.run_id
                ? _('Search completed')
                : _('Ready to search');
    const scrollTop =
      output.querySelector('.fkp-warp-search__attempts')?.scrollTop ?? 0;
    output.replaceChildren(
      E('div', { class: 'fkp-warp-search__status', 'aria-live': 'polite' }, [
        E('strong', {}, label),
        ...(progress && running
          ? [
              E(
                'span',
                {},
                _('Attempt %d / %d; endpoints checked: %d / %d').format(
                  progress.attempt,
                  state.max_attempts,
                  progress.scanned,
                  progress.total,
                ),
              ),
              E('progress', {
                max: Math.max(1, progress.total),
                value: String(progress.scanned),
                'aria-label': _('Endpoints checked'),
              }),
            ]
          : []),
        ...(state.best
          ? [
              E(
                'span',
                {},
                _('Best result: %d%%; target: %d%%').format(
                  state.best.pct,
                  state.threshold_pct,
                ),
              ),
            ]
          : []),
        ...(progress?.last_error && running
          ? [
              E(
                'span',
                { class: 'fkp-warp-search__hint' },
                _('Last failed check: %s').format(
                  searchError(progress.last_error),
                ),
              ),
            ]
          : []),
      ]),
      ...(state.attempts.length
        ? [
            E(
              'div',
              {
                class: 'fkp-warp-search__attempts',
                role: 'group',
                'aria-label': _('WARP parameter search'),
              },
              state.attempts.map((attempt) => {
                const usable = usableWarpJunkAttempt(attempt);
                const isSelected =
                  usable && chosen()?.attempt === attempt.attempt;
                const isBest =
                  usable && state?.best?.attempt === attempt.attempt;
                const choose = E(
                  'button',
                  {
                    type: 'button',
                    class: 'fkp-warp-search__attempt',
                    'aria-pressed': String(isSelected),
                    'data-best': String(isBest),
                  },
                  [
                    E(
                      'span',
                      { class: 'fkp-warp-search__number' },
                      `#${attempt.attempt}`,
                    ),
                    E('span', { class: 'fkp-warp-search__signature' }, [
                      E('strong', {}, profileLabel(attempt.profile)),
                      ...(attempt.domain
                        ? [E('span', {}, attempt.domain)]
                        : []),
                      ...(isSelected
                        ? [
                            E(
                              'span',
                              { class: 'fkp-warp-search__badge' },
                              _('Selected'),
                            ),
                          ]
                        : []),
                    ]),
                    E(
                      'span',
                      { class: 'fkp-warp-search__parameters' },
                      `Jc ${attempt.parameters.jc} (${attempt.parameters.jmin}–${attempt.parameters.jmax})`,
                    ),
                    E(
                      'span',
                      { class: 'fkp-warp-search__score' },
                      `${attempt.working}/${attempt.total} (${attempt.pct}%)`,
                    ),
                    ...(attempt.working && attempt.latency != null
                      ? [
                          E(
                            'span',
                            { class: 'fkp-warp-search__latency' },
                            `${attempt.latency} ms`,
                          ),
                        ]
                      : []),
                    ...(attempt.incomplete
                      ? [
                          E(
                            'span',
                            { class: 'fkp-warp-search__diagnostic' },
                            _('Incomplete check'),
                          ),
                        ]
                      : []),
                    ...(attempt.last_error && attempt.scanned > attempt.working
                      ? [
                          E(
                            'span',
                            { class: 'fkp-warp-search__diagnostic' },
                            _('Failed checks: %d / %d. Last error: %s').format(
                              attempt.scanned - attempt.working,
                              attempt.scanned,
                              searchError(attempt.last_error),
                            ),
                          ),
                        ]
                      : []),
                  ],
                ) as HTMLButtonElement;
                choose.disabled = pending || running || reconciling || !usable;
                choose.onclick = () => {
                  selected = attempt.attempt;
                  render();
                  output
                    .querySelector<HTMLButtonElement>('[aria-pressed="true"]')
                    ?.focus({ preventScroll: true });
                };
                return choose;
              }),
            ),
          ]
        : []),
    );
    const list = output.querySelector('.fkp-warp-search__attempts');
    if (list) list.scrollTop = scrollTop;
    error.textContent = searchError(state.error || '');
  }

  function chosen() {
    return selected == null
      ? state?.best
      : state?.attempts.find((attempt) => attempt.attempt === selected);
  }

  function schedule() {
    clearTimeout(timer);
    if ((state?.running || state?.busy || reconciling) && panel.isConnected)
      timer = setTimeout(() => {
        void refresh();
      }, 1500);
  }

  async function perform(action: string, body?: object) {
    if (pending) return;
    pending = true;
    error.textContent = '';
    render();
    try {
      const next = await request(context.tunnelId, action, body);
      if (next.run_id !== state?.run_id) {
        selected = undefined;
        stopping = false;
      }
      state = next;
      reconciling = false;
      if (action === 'stop') stopping = true;
    } catch (reason) {
      if (action !== 'status') reconciling = true;
      error.textContent =
        reason instanceof Error ? reason.message : String(reason);
    } finally {
      pending = false;
      const failure = error.textContent;
      render();
      if (failure) error.textContent = failure;
      // A lost mutation reply or conflict can leave a job running. Read its
      // token immediately, then keep retrying status until its state is known.
      if (reconciling && action !== 'status' && panel.isConnected)
        void refresh();
      else schedule();
    }
  }

  async function refresh() {
    if (panel.isConnected) await perform('status');
  }

  start.onclick = () => {
    if (!warpJunkNumbers(attempts.value, threshold.value, perSubnet.value)) {
      error.textContent = _(
        'Use 1–30 attempts, a 50–100% target and 1–5 endpoints per subnet',
      );
      return;
    }
    if (
      hosts.value === 'custom' &&
      profile.value !== 'none' &&
      !domains.value.trim()
    ) {
      error.textContent = _('Specify at least one signature domain');
      return;
    }
    void perform('start', {
      profile: profile.value,
      host_preset: hosts.value,
      domains: hosts.value === 'custom' ? domains.value.trim() : '',
      max_attempts: Number(attempts.value),
      threshold_pct: Number(threshold.value),
      per_subnet: Number(perSubnet.value),
    });
  };
  stop.onclick = () => {
    void perform('stop', { run_id: state?.run_id });
  };
  apply.onclick = () => {
    const attempt = chosen();
    if (!attempt || state?.running) return;
    if (
      applyWarpJunkAttempt(
        context.map,
        context.options,
        context.enabled,
        attempt,
      )
    )
      error.textContent = _(
        'Parameters copied to the form. Save the tunnel and apply settings to use them',
      );
  };
  hosts.onchange = render;
  profile.onchange = render;
  actions.replaceChildren(start, stop);
  panel.replaceChildren(
    E('div', { class: 'fkp-warp-search__fields' }, [
      field(_('Signature profile'), profile),
      field(_('Maximum attempts'), attempts),
      field(_('Target successful checks, %'), threshold),
      field(_('Endpoints per subnet'), perSubnet),
    ]),
    domainFields,
    output,
    footer,
    error,
  );
  render();
  return () => {
    panel.hidden = false;
    void refresh();
  };
}

function profileLabel(profile: string) {
  const labels: Record<string, string> = {
    random: _('Random profile'),
    quic_initial: 'QUIC Initial',
    dns: 'DNS',
    stun: 'STUN',
    dtls: 'DTLS',
    sip: 'SIP',
    none: _('Junk packets only'),
  };
  return labels[profile] || profile;
}
