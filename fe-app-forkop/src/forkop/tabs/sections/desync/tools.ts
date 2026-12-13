import { summarizeDesyncResults } from './results';
import {
  probeCandidateLimit,
  probeCandidatePresets,
  probeTransportEligible,
} from './candidates';
import { renderProbeCatalogue } from './catalogue';
import {
  desyncActions,
  desyncField as field,
  desyncGroup,
  desyncPanel,
} from './ui';
import { E } from '../../../../helpers/element';
import { desyncApi, type DesyncJob, type DesyncResult } from './api';
import { createPending, type PendingOperation } from './pending';
import {
  importDesync,
  validateDesync,
  type DesyncOptions,
  type DesyncCapabilities,
} from './model';

export function renderDesyncTools(
  section: string,
  read: () => DesyncOptions,
  apply: (options: DesyncOptions) => void,
  capabilities: DesyncCapabilities,
  strategyLabels: Record<string, string>,
  getRevision: () => number,
  beginStrategy: () => PendingOperation,
) {
  const error = E('p', {
    role: 'alert',
    class: 'fkp-desync__error',
  });
  const target = E('input', {
    type: 'text',
    placeholder: 'example.org:443',
    class: 'cbi-input-text',
  });
  const protocol = E(
    'select',
    {},
    (capabilities.protocols || []).map((name) =>
      E(
        'option',
        {
          value: name,
          disabled:
            capabilities.protocols && !capabilities.protocols.includes(name)
              ? true
              : null,
        },
        name.toUpperCase(),
      ),
    ),
  );
  const candidates = E('textarea', {
    rows: 4,
    class: 'cbi-input-textarea',
    placeholder: '[{"preset":"split"},{"preset":"flowseal-general"}]',
  });
  const probeMode = E('select', {}, [
    E('option', { value: 'single' }, _('Fixed strategies')),
    ...(capabilities.probe_modes?.includes('adaptive')
      ? [E('option', { value: 'adaptive' }, _('Adaptive'))]
      : []),
    ...(capabilities.probe_modes?.includes('sweep')
      ? [E('option', { value: 'sweep' }, _('Sweep with direct baseline'))]
      : []),
  ]);
  const sni = E('input', { type: 'text', class: 'cbi-input-text' });
  const httpHost = E('input', { type: 'text', class: 'cbi-input-text' });
  const hostField = field(_('HTTP Host override'), httpHost);
  const refreshProtocol = () => {
    hostField.hidden =
      protocol.value !== 'http' ||
      !capabilities.probe_modes?.includes('single');
    target.placeholder =
      protocol.value === 'http' ? 'https://example.org/' : 'example.org:443';
  };
  protocol.addEventListener('change', refreshProtocol);
  refreshProtocol();
  let candidateRevision = 0;
  const pendingCandidate = createPending();
  candidates.addEventListener('input', () => {
    candidateRevision++;
  });
  candidates.addEventListener('change', () => {
    candidateRevision++;
  });
  const candidateLimit = probeCandidateLimit(capabilities);
  const setCandidates = (presets: string[]) => {
    candidateRevision++;
    candidates.value = JSON.stringify(
      presets.map((preset) => ({ preset, auto_tune: false })),
      null,
      2,
    );
  };
  const chooseDefaults = button(_('Use protocol defaults'), async () => {
    setCandidates(
      probeCandidatePresets(capabilities, protocol.value, target.value.trim()),
    );
  });
  const chooseFamilies = button(
    _('Use a sample of profile families'),
    async () => {
      setCandidates(
        probeCandidatePresets(
          capabilities,
          protocol.value,
          target.value.trim(),
          true,
        ),
      );
    },
  );
  const catalogue = renderProbeCatalogue(capabilities, protocol, setCandidates);
  const refreshMode = () => {
    const adaptive = probeMode.value === 'adaptive';
    chooseDefaults.disabled = adaptive;
    chooseFamilies.disabled = adaptive;
    catalogue.hidden = adaptive;
  };
  probeMode.addEventListener('change', refreshMode);
  refreshMode();
  const useCurrent = E(
    'button',
    {
      type: 'button',
      class: 'btn cbi-button',
      click: async () => {
        const current = ++candidateRevision;
        const revision = getRevision();
        const mode = probeMode.value;
        const previous = candidates.value;
        const operation = pendingCandidate.begin(
          () =>
            revision === getRevision() &&
            mode === probeMode.value &&
            current === candidateRevision &&
            candidates.value === previous,
        );
        try {
          const fixed =
            mode === 'adaptive'
              ? { ...(await desyncApi.validate(read())), auto_tune: true }
              : await desyncApi.custom(read());
          delete fixed.fallback;
          if (!operation.current() || !root.isConnected) return;
          candidates.value = JSON.stringify([fixed], null, 2);
          error.textContent = '';
        } catch (reason) {
          if (operation.current()) report(reason);
        } finally {
          operation.finish();
        }
      },
    },
    _('Test the current form strategy'),
  );
  const timeout = numeric('5', '1', '15');
  const repetitionLimit = Math.max(
    1,
    Math.min(5, capabilities.probe_limits?.repetitions ?? 3),
  );
  const repetitions = numeric('2', '1', String(repetitionLimit));
  const budget = numeric('60', '1', '120');
  const bytes = numeric('65536', '1024', '1048576');
  const verifyBytes = numeric('0', '0', '1048576');
  const status = E('p', {
    role: 'status',
    'aria-live': 'polite',
    'aria-label': _('Test progress'),
  });
  const results = E('div', { class: 'fkp-desync__results' });
  const resultSearch = E('input', { type: 'search', class: 'cbi-input-text' });
  const resultFilter = E('select', {}, [
    E('option', { value: '' }, _('All results')),
    E('option', { value: 'success' }, _('Successful only')),
    E('option', { value: 'failed' }, _('Failed only')),
  ]);
  let resultPage = 0;
  const resultCount = E('p', { role: 'status', 'aria-live': 'polite' });
  const previousResults = E(
    'button',
    {
      type: 'button',
      class: 'btn cbi-button',
      click: () => {
        resultPage--;
        refreshResults();
      },
    },
    _('Previous results'),
  );
  const nextResults = E(
    'button',
    {
      type: 'button',
      class: 'btn cbi-button',
      click: () => {
        resultPage++;
        refreshResults();
      },
    },
    _('Next results'),
  );
  const resultControls = E('div', {}, [
    E('div', { class: 'fkp-desync__fields' }, [
      field(_('Search test results'), resultSearch),
      field(_('Show results'), resultFilter),
    ]),
    resultCount,
  ]);
  for (const input of [resultSearch, resultFilter])
    input.addEventListener(input === resultSearch ? 'input' : 'change', () => {
      resultPage = 0;
      refreshResults();
    });
  let job: DesyncJob | undefined;
  let pending = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const root = E('div', { class: 'fkp-desync__tools' });
  const poll = async () => {
    if (!job || job.state !== 'running') return;
    const currentJob = job;
    if (!root.isConnected) {
      // A dialog closed during a run releases its isolated probes as well.
      void desyncApi.cancel(job.id).catch(() => undefined);
      return;
    }
    try {
      const progress = await desyncApi.progress(currentJob.id);
      if (job !== currentJob || pending) return;
      update(progress);
    } catch (reason) {
      if (job !== currentJob || pending) return;
      report(reason);
    }
    if (job.state === 'running') schedulePoll(1500);
  };
  function schedulePoll(delay: number) {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      void poll();
    }, delay);
  }
  function update(value: DesyncJob) {
    if (job?.id !== value.id) resultPage = 0;
    job = value;
    const state =
      {
        running: _('Running'),
        completed: _('Completed'),
        cancelled: _('Cancelled'),
        failed: _('Failed'),
      }[job.state] || job.state;
    status.textContent = `${state}: ${job.completed ?? job.results?.length ?? 0}/${job.total ?? '?'}${job.error ? ` — ${job.error}` : ''}`;
    if (job.improved_over_direct !== undefined)
      status.textContent += ` — ${job.improved_over_direct ? _('Desync improved reliability over direct') : _('No reliability improvement over direct')}`;
    status.setAttribute(
      'class',
      job.state === 'failed' || job.error ? 'fkp-desync__failure' : '',
    );
    start.disabled = pending || job.state === 'running';
    cancel.disabled = pending || job.state !== 'running';
    refreshResults();
  }
  function refreshResults() {
    const query = resultSearch.value.trim().toLowerCase();
    const items = summarizeDesyncResults(job?.results || [])
      .filter(
        (item) =>
          (!resultFilter.value ||
            item.success === (resultFilter.value === 'success')) &&
          (!query ||
            `${JSON.stringify(item.options)} ${item.error || ''} ${item.selected_strategy || ''}`
              .toLowerCase()
              .includes(query)),
      )
      .sort(
        (a, b) =>
          Number(!!b.baseline) - Number(!!a.baseline) ||
          (b.stability || 0) - (a.stability || 0),
      );
    const pages = Math.max(1, Math.ceil(items.length / 8));
    resultPage = Math.max(0, Math.min(resultPage, pages - 1));
    resultControls.hidden = !job?.results?.length;
    resultCount.textContent = _('%d results; page %d of %d').format(
      items.length,
      resultPage + 1,
      pages,
    );
    previousResults.hidden = pages <= 1;
    nextResults.hidden = pages <= 1;
    previousResults.disabled = resultPage === 0;
    nextResults.disabled = resultPage === pages - 1;
    results.replaceChildren(
      renderResults(items.slice(resultPage * 8, (resultPage + 1) * 8)),
    );
  }
  function report(reason: unknown) {
    error.textContent =
      reason instanceof Error ? reason.message : String(reason);
  }
  function button(label: string, action: () => Promise<void>) {
    const node = E(
      'button',
      {
        type: 'button',
        class: 'btn cbi-button',
        click: () => {
          error.textContent = '';
          node.disabled = true;
          void action()
            .catch(report)
            .finally(() => {
              node.disabled = false;
            });
        },
      },
      label,
    );
    return node;
  }
  function renderResults(items: DesyncResult[]) {
    const metric = (value: unknown, suffix = '') =>
      typeof value === 'number' ? `${value}${suffix}` : _('Not measured');
    const check = (value: unknown) =>
      typeof value === 'boolean'
        ? value
          ? _('Success')
          : _('Failed')
        : _('Not tested');
    const measurement = (label: string, value: string, failed = false) =>
      E('div', {}, [
        E('dt', {}, label),
        E('dd', { class: failed ? 'fkp-desync__failure' : '' }, value),
      ]);
    return E(
      'ul',
      { class: 'fkp-desync__result-list' },
      items.map((item) => {
        const choose = button(_('Use this strategy'), async () => {
          const operation = beginStrategy();
          try {
            const options = await desyncApi.custom(item.options);
            if (!operation.current() || !root.isConnected) return;
            const valid = validateDesync(options, capabilities);
            if (valid !== true) throw new Error(valid);
            apply(options);
            status.setAttribute('class', '');
            status.textContent = _(
              'Custom strategy copied to this form. Save the section and apply configuration to activate it.',
            );
          } catch (reason) {
            if (operation.current()) report(reason);
          } finally {
            operation.finish();
          }
        });
        choose.disabled = !item.success || item.baseline === true;
        const name = String(
          item.options.preset && item.options.preset !== 'custom'
            ? item.options.preset
            : item.options.mode || 'custom',
        );
        const verified =
          item.verification === 'connectivity' ? undefined : item.verified;
        return E('li', { class: 'fkp-desync__result' }, [
          E(
            'h5',
            { class: 'fkp-desync__result-title' },
            item.baseline
              ? _('Direct connection (baseline)')
              : job?.probe_mode === 'adaptive'
                ? _('Adaptive')
                : strategyLabels[name] || name,
          ),
          E('dl', { class: 'fkp-desync__metrics' }, [
            measurement(
              _('Result'),
              item.error || check(item.success),
              !!item.error || !item.success,
            ),
            measurement(_('Latency'), metric(item.latency_ms, ' ms')),
            measurement(_('Successful probes'), metric(item.stability, '%')),
          ]),
          desyncPanel(_('Probe details'), [
            ...(job?.probe_mode === 'adaptive'
              ? [
                  E(
                    'p',
                    {},
                    _(
                      'Stability measures Adaptive across repetitions. The selected manual recipe comes from one successful repetition.',
                    ),
                  ),
                ]
              : []),
            E('dl', { class: 'fkp-desync__metrics' }, [
              ...(['tls', 'http', 'quic'] as const).map((protocol) =>
                measurement(
                  protocol.toUpperCase(),
                  check(item[protocol]),
                  item[protocol] === false,
                ),
              ),
              measurement(_('Speed'), metric(item.throughput_bps, ' B/s')),
              ...(item.verified !== undefined
                ? [
                    measurement(
                      _('Verified delivery'),
                      check(verified),
                      verified === false,
                    ),
                  ]
                : []),
              ...(item.selected_strategy
                ? [measurement(_('Selected strategy'), item.selected_strategy)]
                : []),
              ...(item.error_kind
                ? [measurement(_('Error kind'), item.error_kind, !item.success)]
                : []),
              ...(item.stage
                ? [measurement(_('Failure stage'), item.stage, !item.success)]
                : []),
              ...(item.redirect_url
                ? [measurement(_('Redirect URL'), item.redirect_url)]
                : []),
              ...(item.server_name
                ? [measurement(_('Server name (SNI)'), item.server_name)]
                : []),
              ...(item.http_host
                ? [measurement(_('HTTP Host'), item.http_host)]
                : []),
              ...(item.selected
                ? [measurement(_('Selected by Sweep'), _('Yes'))]
                : []),
            ]),
          ]),
          desyncPanel(_('Strategy settings (JSON)'), [
            E(
              'pre',
              { class: 'fkp-desync__result-json' },
              JSON.stringify(item.options, null, 2),
            ),
          ]),
          desyncActions([choose]),
        ]);
      }),
    );
  }
  const start = E(
    'button',
    {
      type: 'button',
      class: 'btn cbi-button cbi-button-positive',
      click: () => {
        if (pending || job?.state === 'running') return;
        if (pendingCandidate.isPending()) {
          report(_('Resolving strategy…'));
          return;
        }
        error.textContent = '';
        void (async () => {
          const destination = target.value.trim();
          if (!validTarget(destination, protocol.value)) {
            target.focus();
            throw new Error(_('Enter a test target (host:port or URL)'));
          }
          if (probeMode.value === 'adaptive' && protocol.value === 'quic')
            throw new Error(
              _('Adaptive probes are TCP-only; use Sweep for QUIC'),
            );
          if (!validServerName(sni.value.trim())) {
            sni.focus();
            throw new Error(_('Invalid probe server name or HTTP Host'));
          }
          const host = protocol.value === 'http' ? httpHost.value.trim() : '';
          if (!validHttpHost(host)) {
            httpHost.focus();
            throw new Error(_('Invalid probe server name or HTTP Host'));
          }
          let strategies: DesyncOptions[];
          if (candidates.value.trim()) {
            const value: unknown = JSON.parse(candidates.value);
            if (
              !Array.isArray(value) ||
              !value.length ||
              value.length > candidateLimit
            )
              throw new Error(
                _('Provide 1 to %d candidate JSON objects').format(
                  candidateLimit,
                ),
              );
            strategies = value.map((value) =>
              importDesync(JSON.stringify(value), capabilities),
            );
          } else if (probeMode.value === 'adaptive') {
            strategies = [{ preset: 'auto', auto_tune: true }];
          } else {
            const kind =
              protocol.value === 'http' && destination.startsWith('http:')
                ? 'http_plain'
                : protocol.value;
            const presets = capabilities.probe_presets?.[kind];
            if (!presets?.length)
              throw new Error(_('Enter candidates for this protocol'));
            strategies = presets.map((preset) => ({
              preset,
              auto_tune: false,
            }));
          }
          if (probeMode.value === 'adaptive' && strategies.length !== 1)
            throw new Error(_('Adaptive probes require one strategy'));
          for (const options of strategies) {
            if (options.fallback)
              throw new Error(
                _('Probe candidates cannot use a fallback outbound'),
              );
            const preset = capabilities.preset_descriptions?.find(
              (entry) =>
                entry.name === options.preset &&
                !['auto', 'custom'].includes(entry.name),
            );
            if (
              preset &&
              !probeTransportEligible(
                { ...preset.options, ...options },
                protocol.value,
              )
            )
              throw new Error(_('Enter candidates for this protocol'));
            if (
              probeMode.value !== 'adaptive' &&
              (options.preset === 'auto' ||
                options.auto_tune === true ||
                options.adaptive !== undefined)
            )
              throw new Error(
                _('Tuner candidates must be fixed manual strategies'),
              );
            options.auto_tune = probeMode.value === 'adaptive';
            const valid = validateDesync(options, capabilities);
            if (valid !== true) throw new Error(valid);
          }
          for (const input of [timeout, repetitions, budget, bytes]) {
            if (!input.checkValidity() || !input.value) {
              input.reportValidity();
              return;
            }
          }
          if (
            capabilities.probe_modes?.includes('transfer') &&
            (!verifyBytes.checkValidity() ||
              !verifyBytes.value ||
              +verifyBytes.value > +bytes.value ||
              (protocol.value === 'quic' && +verifyBytes.value > 0))
          )
            throw new Error(
              _(
                'Transfer verification must fit the download limit and requires TCP.',
              ),
            );
          pending = true;
          start.disabled = true;
          status.setAttribute('class', '');
          status.textContent = _('Starting isolated strategy tests…');
          try {
            update(
              await desyncApi.start({
                section,
                target: destination,
                protocol: protocol.value,
                candidates: strategies,
                timeout: +timeout.value,
                repetitions: +repetitions.value,
                max_duration: +budget.value,
                max_bytes: +bytes.value,
                ...(+verifyBytes.value > 0
                  ? { verify_bytes: +verifyBytes.value }
                  : {}),
                ...(probeMode.value !== 'single'
                  ? { probe_mode: probeMode.value as 'adaptive' | 'sweep' }
                  : {}),
                ...(sni.value.trim() ? { sni: sni.value.trim() } : {}),
                ...(host ? { http_host: host } : {}),
              }),
            );
            schedulePoll(1000);
          } finally {
            pending = false;
            start.disabled = job?.state === 'running';
            cancel.disabled = job?.state !== 'running';
          }
        })().catch(report);
      },
    },
    _('Find a strategy'),
  );
  const cancel = E(
    'button',
    {
      type: 'button',
      class: 'btn cbi-button',
      disabled: true,
      click: () => {
        if (!job || pending) return;
        pending = true;
        cancel.disabled = true;
        if (timer) clearTimeout(timer);
        timer = undefined;
        void desyncApi
          .cancel(job.id)
          .then(update)
          .catch(report)
          .finally(() => {
            pending = false;
            start.disabled = job?.state === 'running';
            cancel.disabled = job?.state !== 'running';
            if (job?.state === 'running') schedulePoll(500);
          });
      },
    },
    _('Cancel tests'),
  );
  root.append(
    E(
      'p',
      {},
      _(
        'Tests use isolated connections. Active sections keep their configuration. Speed is measured only for suitable download targets; unavailable metrics are shown as not tested.',
      ),
    ),
    E('div', { class: 'fkp-desync__fields' }, [
      field(_('Test target'), target),
      field(_('Protocol'), protocol),
      ...(capabilities.probe_modes?.length
        ? [field(_('Probe mode'), probeMode)]
        : []),
      field(_('Server name (SNI)'), sni),
      hostField,
    ]),
    E(
      'p',
      {},
      _(
        'For an IP target, set SNI or HTTP Host to the real domain. SNI also overrides HTTP Host unless set separately. Redirects fail; test the final URL.',
      ),
    ),
    E(
      'p',
      {},
      _(
        'Adaptive uses one strategy and its retry limits. Sweep compares fixed strategies with direct on the same IP; results arrive after the comparison.',
      ),
    ),
    field(
      _('Candidates (JSON array; empty uses protocol defaults)'),
      candidates,
    ),
    desyncActions([useCurrent, chooseDefaults, chooseFamilies]),
    catalogue,
    desyncGroup(_('Test limits'), [
      E('div', { class: 'fkp-desync__fields' }, [
        field(_('Timeout per probe (seconds)'), timeout),
        field(_('Repetitions'), repetitions),
        field(_('Total time limit (seconds)'), budget),
        field(_('Download limit (bytes)'), bytes),
        ...(capabilities.probe_modes?.includes('transfer')
          ? [
              field(
                _('Verify response body (bytes, 0 checks connectivity)'),
                verifyBytes,
              ),
            ]
          : []),
      ]),
      E(
        'p',
        {},
        _(
          'At most %d candidates and %d trials each, plus a direct baseline in Sweep. One connection at a time.',
        ).format(candidateLimit, repetitionLimit),
      ),
    ]),
    desyncActions([start, cancel]),
    status,
    resultControls,
    results,
    desyncActions([previousResults, nextResults]),
  );
  refreshResults();
  return { error, testing: root };
}

function numeric(value: string, min: string, max: string) {
  return E('input', {
    type: 'number',
    step: '1',
    value,
    min,
    max,
    required: true,
    class: 'cbi-input-text',
  });
}

export function validTarget(value: string, protocol: string) {
  if (!value || /[\s\r\n]/.test(value)) return false;
  if (protocol === 'http') {
    if (!/^https?:\/\//.test(value) || value.includes('#')) return false;
    try {
      const url = new URL(value);
      return (
        ['http:', 'https:'].includes(url.protocol) &&
        !url.username &&
        !url.password &&
        !!url.hostname
      );
    } catch {
      return false;
    }
  }
  const match = /^(?:[A-Za-z0-9._-]+|\[[A-Fa-f0-9:]+\]):([0-9]+)$/.exec(value);
  return !!match && +match[1] >= 1 && +match[1] <= 65535;
}

export function validServerName(value: string) {
  return (
    value.length <= 253 &&
    !/[\s/@?#\\]/.test(value) &&
    ![...value].some(
      (char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127,
    )
  );
}

export function validHttpHost(value: string) {
  if (!value) return true;
  if (!validServerName(value)) return false;
  try {
    const url = new URL(`http://${value}`);
    return !!url.hostname && url.pathname === '/' && url.port !== '0';
  } catch {
    return false;
  }
}
