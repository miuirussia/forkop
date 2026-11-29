import { summarizeDesyncResults } from './results';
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
    placeholder: '[{"preset":"split"},{"preset":"fake_split"}]',
  });
  let candidateRevision = 0;
  const pendingCandidate = createPending();
  candidates.addEventListener('input', () => {
    candidateRevision++;
  });
  candidates.addEventListener('change', () => {
    candidateRevision++;
  });
  const useCurrent = E(
    'button',
    {
      type: 'button',
      class: 'btn cbi-button',
      click: async () => {
        const current = ++candidateRevision;
        const revision = getRevision();
        const previous = candidates.value;
        const operation = pendingCandidate.begin(
          () =>
            revision === getRevision() &&
            current === candidateRevision &&
            candidates.value === previous,
        );
        try {
          const fixed = await desyncApi.custom(read());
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
  const repetitions = numeric('2', '1', '3');
  const budget = numeric('60', '1', '120');
  const bytes = numeric('65536', '1024', '1048576');
  const status = E('p', { role: 'status', 'aria-live': 'polite' });
  const results = E('div', { class: 'fkp-desync__results' });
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
    job = value;
    const state =
      {
        running: _('Running'),
        completed: _('Completed'),
        cancelled: _('Cancelled'),
        failed: _('Failed'),
      }[job.state] || job.state;
    status.textContent = `${state}: ${job.completed ?? job.results?.length ?? 0}/${job.total ?? '?'}${job.error ? ` — ${job.error}` : ''}`;
    status.setAttribute(
      'class',
      job.state === 'failed' || job.error ? 'fkp-desync__failure' : '',
    );
    start.disabled = pending || job.state === 'running';
    cancel.disabled = pending || job.state !== 'running';
    results.replaceChildren(
      renderResults(summarizeDesyncResults(job.results || [])),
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
        choose.disabled = !item.success;
        const name = String(
          item.options.preset && item.options.preset !== 'custom'
            ? item.options.preset
            : item.options.mode || 'custom',
        );
        return E('li', { class: 'fkp-desync__result' }, [
          E(
            'h5',
            { class: 'fkp-desync__result-title' },
            strategyLabels[name] || name,
          ),
          E('dl', { class: 'fkp-desync__metrics' }, [
            measurement(
              _('Result'),
              item.error || check(item.success),
              !!item.error || !item.success,
            ),
            ...(['tls', 'http', 'quic'] as const).map((protocol) =>
              measurement(
                protocol.toUpperCase(),
                check(item[protocol]),
                item[protocol] === false,
              ),
            ),
            measurement(_('Latency'), metric(item.latency_ms, ' ms')),
            measurement(_('Successful probes'), metric(item.stability, '%')),
            measurement(_('Speed'), metric(item.throughput_bps, ' B/s')),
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
          let strategies: DesyncOptions[];
          if (candidates.value.trim()) {
            const value: unknown = JSON.parse(candidates.value);
            if (!Array.isArray(value) || !value.length || value.length > 8)
              throw new Error(_('Provide 1 to 8 candidate JSON objects'));
            strategies = value.map((value) =>
              importDesync(JSON.stringify(value), capabilities),
            );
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
          for (const options of strategies) {
            if (
              options.preset === 'auto' ||
              options.auto_tune === true ||
              options.adaptive !== undefined
            )
              throw new Error(
                _('Tuner candidates must be fixed manual strategies'),
              );
            options.auto_tune = false;
            const valid = validateDesync(options, capabilities);
            if (valid !== true) throw new Error(valid);
          }
          for (const input of [timeout, repetitions, budget, bytes]) {
            if (!input.checkValidity() || !input.value) {
              input.reportValidity();
              return;
            }
          }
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
    ]),
    field(
      _('Candidates (JSON array; empty uses protocol defaults)'),
      candidates,
    ),
    desyncActions([useCurrent]),
    desyncGroup(_('Test limits'), [
      E('div', { class: 'fkp-desync__fields' }, [
        field(_('Timeout per probe (seconds)'), timeout),
        field(_('Repetitions'), repetitions),
        field(_('Total time limit (seconds)'), budget),
        field(_('Download limit (bytes)'), bytes),
      ]),
      E(
        'p',
        {},
        _('At most 8 candidates and 24 probes, one connection at a time.'),
      ),
    ]),
    desyncActions([start, cancel]),
    status,
    results,
  );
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
