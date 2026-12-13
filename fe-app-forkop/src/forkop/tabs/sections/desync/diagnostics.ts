import { desyncActions, desyncField, desyncPanel } from './ui';
import { E } from '../../../../helpers/element';
import { relativeTime } from '../../../../helpers/relativeTime';

interface ObservationDiagnostics {
  phase?: string;
  cause?: string;
  outcome?: string;
  counts?: Record<string, number>;
}
interface LearningScore {
  diagnostics?: ObservationDiagnostics;
  protocols?: Record<string, LearningScore>;
  last_success?: string;
  last_failure?: string;
  handshakes?: number;
  verified?: number;
  suspected?: number;
  banned_until?: string;
  success?: number;
  failure?: number;
  latency_ms?: number;
  last_reason?: string;
}
interface LearningEntry {
  strategies?: Record<string, LearningScore>;
  updated?: string;
  pinned?: string;
  fallback?: boolean;
}
interface OutboundLearning {
  udp?: OutboundLearning;
  persistence_error?: string;
  candidates?: Record<string, { name?: string; profiles?: unknown[] }>;
  current?: string;
  reason?: string;
  active?: number;
  entries?: Record<string, LearningEntry>;
  entry_count?: number;
  entries_truncated?: boolean;
}
export interface DesyncDiagnostics {
  capability?: string;
  outbounds?: Record<string, OutboundLearning>;
}

function measurement(
  label: string,
  value: string | HTMLElement,
  className = '',
) {
  return E('div', {}, [
    E('dt', {}, label),
    E('dd', { class: className }, value),
  ]);
}

function updatedTime(value?: string) {
  if (!value) return E('span', {}, '—');
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return E('span', {}, value);
  return E(
    'time',
    { dateTime: value, title: value },
    relativeTime(date.getTime() / 1000),
  );
}

type LearningControl = (
  action: string,
  network: string,
  host: string,
  strategy: string,
) => Promise<void>;

function controls(
  value: OutboundLearning,
  network: string,
  control: LearningControl,
) {
  const host = E('input', {
    type: 'text',
    class: 'cbi-input-text',
    placeholder: 'example.org:443',
  });
  const strategy = E('select', { class: 'cbi-input-select' }, [
    E('option', { value: '' }, _('Select a strategy')),
    ...Object.entries(value.candidates || {}).map(([id, candidate]) =>
      E('option', { value: id }, candidate.name || id),
    ),
  ]);
  const status = E('p', { role: 'status' });
  const error = E('p', { role: 'alert', class: 'fkp-desync__error' });
  const labels = {
    pin: _('Pin strategy'),
    unpin: _('Resume automatic selection'),
    relearn: _('Relearn destination'),
    unban: _('Clear temporary bans'),
    forget: _('Forget destination'),
  };
  const buttons = Object.entries(labels).map(([action, label]) =>
    E(
      'button',
      {
        type: 'button',
        class: 'btn cbi-button',
        click: async () => {
          error.textContent = '';
          if (!host.value.trim() || (action === 'pin' && !strategy.value)) {
            error.textContent = !host.value.trim()
              ? _('Enter a destination host and port')
              : _('Select a strategy');
            (!host.value.trim() ? host : strategy).focus();
            return;
          }
          buttons.forEach((button) => {
            button.disabled = true;
          });
          status.textContent = _('Updating learning…');
          try {
            await control(
              action,
              network,
              host.value.trim(),
              action === 'pin' ? strategy.value : '',
            );
            status.textContent = _('Learning updated');
          } catch (reason) {
            error.textContent =
              reason instanceof Error ? reason.message : String(reason);
            status.textContent = '';
          } finally {
            buttons.forEach((button) => {
              button.disabled = false;
            });
          }
        },
      },
      label,
    ),
  );
  return desyncPanel(_('Manage learned destinations'), [
    E('div', { class: 'fkp-desync__fields' }, [
      desyncField(_('Destination'), host),
      desyncField(_('Strategy'), strategy),
    ]),
    desyncActions(buttons),
    status,
    error,
  ]);
}

function strategyName(value: OutboundLearning, id: string) {
  const short = /^(chain:|v2:)([a-f0-9]{7,})$/i.exec(id);
  return (
    value.candidates?.[id]?.name ||
    (short ? short[1] + short[2].slice(0, 6) : id)
  );
}

function observationTotals(entry: LearningEntry) {
  const scores = Object.values(entry.strategies || {});
  const reportsVerification = scores.some(
    (score) =>
      score.handshakes !== undefined ||
      score.verified !== undefined ||
      score.diagnostics !== undefined,
  );
  const sum = (field: 'handshakes' | 'verified' | 'failure') =>
    scores.reduce((total, score) => total + (score[field] || 0), 0);
  return {
    responses: reportsVerification ? sum('handshakes') : undefined,
    verified: reportsVerification ? sum('verified') : undefined,
    errors: sum('failure'),
  };
}

function observationMetrics(entry: LearningEntry) {
  const totals = observationTotals(entry);
  const count = (value?: number) =>
    value === undefined
      ? E('span', { title: _('Not reported by this core version') }, '—')
      : String(value);
  return E('dl', { class: 'fkp-desync__observation-metrics' }, [
    measurement(_('Server responses'), count(totals.responses)),
    measurement(_('Verified transfers'), count(totals.verified)),
    measurement(_('Errors'), count(totals.errors)),
  ]);
}

function observationReason(reason: string) {
  if (reason === 'initial probe budget exhausted')
    return _('No server response within the initial timeout.');
  if (reason === 'server response; transfer unverified')
    return _('The server replied; data transfer is not confirmed yet.');
  if (reason === 'verified transfer') return _('Data transfer confirmed.');
  if (reason === 'manual strategy') return _('Automatic learning is disabled.');
  if (reason === 'cleared') return _('Learning results cleared');
  if (reason === 'TLS alert') return _('The server returned a TLS alert.');
  if (/timeout|deadline exceeded/.test(reason))
    return _('The connection timed out.');
  if (/connection reset/.test(reason)) return _('The connection was reset.');
  if (/connection refused/.test(reason))
    return _('The destination refused the connection.');
  return _('Other observation');
}

// A summary of this entry's observations; the core also uses other destinations
// and protocol-specific evidence when selecting a strategy for a connection.
function bestObserved(entry: LearningEntry) {
  const scores = Object.entries(entry.strategies || {});
  if (entry.pinned)
    return [entry.pinned, entry.strategies?.[entry.pinned]] as const;
  const eligible = scores.filter(
    ([, score]) =>
      !(
        score.banned_until &&
        new Date(score.banned_until).getTime() > Date.now()
      ),
  );
  const recent = eligible
    .filter(
      ([, score]) =>
        score.last_success &&
        new Date(score.last_success).getTime() >
          new Date(score.last_failure || '1970-01-01').getTime(),
    )
    .sort(
      (a, b) => Date.parse(b[1].last_success!) - Date.parse(a[1].last_success!),
    );
  if (recent.length) return recent[0];
  return eligible.sort((a, b) => {
    const weight = (score: LearningScore) =>
      ((score.success || 0) + 1) /
      ((score.success || 0) + (score.failure || 0) + 2);
    return (
      weight(b[1]) - weight(a[1]) || (b[1].success || 0) - (a[1].success || 0)
    );
  })[0];
}

function scoreDetails(id: string, score: LearningScore): HTMLElement {
  const diagnostics = score.diagnostics;
  const diagnosticLabels: Record<string, string> = {
    timeout: _('Timeout'),
    eof: _('Connection closed'),
    reset: _('Connection reset'),
    tls_alert: _('TLS alert'),
    stall: _('Transfer stalled'),
    slow_read: _('Slow transfer'),
    refused: _('Connection refused'),
    unreachable: _('Destination unreachable'),
    permission: _('Permission denied'),
    transport: _('Transport error'),
    verified_transfer: _('Verified transfer'),
    unverified_response: _('Unverified response'),
  };
  const phaseLabels: Record<string, string> = {
    connect: _('Connection establishment'),
    first_flight: _('Initial exchange'),
    verification: _('Verification'),
    transfer: _('Data transfer'),
    udp: 'UDP',
  };
  const outcomeLabels: Record<string, string> = {
    verified: _('Verified transfer'),
    observed: _('Unverified response'),
    suspected: _('Suspected failure'),
    failure: _('Failed'),
  };
  return E('section', { class: 'fkp-desync__score-detail' }, [
    E('h5', { class: 'fkp-desync__heading' }, id),
    E('dl', { class: 'fkp-desync__metrics' }, [
      measurement(_('Successful checks'), String(score.success ?? 0)),
      measurement(_('Errors'), String(score.failure ?? 0)),
      ...(score.handshakes !== undefined
        ? [measurement(_('Server responses'), String(score.handshakes))]
        : []),
      ...(score.verified !== undefined
        ? [measurement(_('Verified transfers'), String(score.verified))]
        : []),
      ...(score.suspected !== undefined
        ? [measurement(_('Suspected failures'), String(score.suspected))]
        : []),
      measurement(
        _('Latency'),
        score.latency_ms === undefined
          ? '—'
          : `${Math.round(score.latency_ms * 100) / 100} ms`,
      ),
      ...(score.banned_until && Date.parse(score.banned_until) > Date.now()
        ? [measurement(_('Banned until'), updatedTime(score.banned_until))]
        : []),
      ...(score.last_reason
        ? [measurement(_('Technical reason'), score.last_reason)]
        : []),
      ...(diagnostics
        ? [
            measurement(
              _('Observation phase'),
              phaseLabels[diagnostics.phase || ''] || diagnostics.phase || '—',
            ),
            measurement(
              _('Observation cause'),
              diagnosticLabels[diagnostics.cause || ''] ||
                diagnostics.cause ||
                '—',
            ),
            measurement(
              _('Observation outcome'),
              outcomeLabels[diagnostics.outcome || ''] ||
                diagnostics.outcome ||
                '—',
            ),
            ...Object.entries(diagnostics.counts || {})
              .filter(([, count]) => count > 0)
              .map(([cause, count]) =>
                measurement(diagnosticLabels[cause] || cause, String(count)),
              ),
          ]
        : []),
    ]),
    ...Object.entries(score.protocols || {}).map(([protocol, detail]) =>
      scoreDetails(protocol.toUpperCase(), detail),
    ),
  ]);
}

function strategyDetails(value: OutboundLearning, entry: LearningEntry) {
  const scores = Object.entries(entry.strategies || {});
  if (!scores.length) return E('p', {}, _('No observations yet'));
  const select = E(
    'select',
    { class: 'cbi-input-select' },
    scores.map(([id]) => E('option', { value: id }, strategyName(value, id))),
  );
  const best = bestObserved(entry)?.[0];
  select.value = scores.some(([id]) => id === best) ? best! : scores[0][0];
  const result = E('div');
  const update = () =>
    result.replaceChildren(
      scoreDetails(select.value, entry.strategies![select.value]),
    );
  select.onchange = update;
  update();
  return E('div', { class: 'fkp-desync__record-details' }, [
    desyncField(_('Strategy'), select),
    result,
  ]);
}

function sharedDetails(
  value: OutboundLearning,
  entries: Array<[string, LearningEntry]>,
) {
  const select = E(
    'select',
    { class: 'cbi-input-select' },
    [
      { label: _('Networks'), prefix: 'global' },
      { label: _('Domains'), prefix: 'parent:' },
      { label: _('Subnets'), prefix: 'subnet:' },
    ].flatMap(({ label, prefix }) => {
      const group = entries.filter(([key]) => key.startsWith(prefix));
      return group.length
        ? [
            E(
              'optgroup',
              { label },
              group.map(([key]) => E('option', { value: key }, key)),
            ),
          ]
        : [];
    }),
  );
  select.value = entries[0][0];
  const result = E('div');
  const update = () => {
    const [key, entry] = entries.find(([key]) => key === select.value)!;
    result.replaceChildren(
      E('code', { class: 'fkp-desync__record-key' }, key),
      strategyDetails(value, entry),
    );
  };
  select.onchange = update;
  update();
  return E('div', { class: 'fkp-desync__record-details' }, [
    desyncField(_('Shared record'), select),
    result,
  ]);
}

function learningSection(
  name: string,
  value: OutboundLearning,
  network: string,
  control?: LearningControl,
): HTMLElement {
  const entries = Object.entries(value.entries || {}).sort(
    (a, b) =>
      (Date.parse(b[1].updated || '') || 0) -
      (Date.parse(a[1].updated || '') || 0),
  );
  // Shared records contain the same observations as individual destinations.
  // Use one network aggregate for the overview, never sum the scopes together.
  const overall = entries.find(([key]) => /^global(?:\||$)/.test(key));
  const isShared = (key: string) =>
    /^(?:global(?:\||$)|parent:|subnet:)/.test(key);
  const destinations = entries.filter(([key]) => !isShared(key));
  const shared = entries.filter(([key]) => isShared(key));
  return E('section', { class: 'fkp-desync__outbound' }, [
    E('h4', { class: 'fkp-desync__heading' }, name),
    E('p', { class: 'fkp-desync__learning-summary' }, [
      _('Active checks: %s').format(String(value.active ?? 0)),
      ...(value.current
        ? [
            ' · ',
            _('Last observed strategy'),
            ': ',
            E(
              'span',
              { title: value.current },
              strategyName(value, value.current),
            ),
          ]
        : []),
    ]),
    ...(overall
      ? [
          E('section', { class: 'fkp-desync__network-summary' }, [
            E('h5', { class: 'fkp-desync__heading' }, _('Network summary')),
            observationMetrics(overall[1]),
          ]),
        ]
      : []),
    ...(value.reason
      ? [
          E(
            'p',
            { class: 'fkp-desync__learning-reason' },
            _('Latest observation: %s').format(observationReason(value.reason)),
          ),
        ]
      : []),
    ...(value.persistence_error
      ? [
          E(
            'p',
            { role: 'alert', class: 'fkp-desync__error' },
            value.persistence_error,
          ),
        ]
      : []),
    ...(value.entries_truncated
      ? [E('p', {}, _('Destination list truncated'))]
      : []),
    ...(destinations.length
      ? [
          E('table', { class: 'fkp-desync__learning-table' }, [
            E(
              'thead',
              {},
              E('tr', {}, [
                E('th', { scope: 'col' }, _('Destination')),
                E('th', { scope: 'col' }, _('Results across all strategies')),
              ]),
            ),
            E(
              'tbody',
              {},
              destinations.map(([destination, entry]) => {
                const best = bestObserved(entry);
                return E('tr', {}, [
                  E('th', { scope: 'row' }, [
                    E(
                      'code',
                      {},
                      destination.replace(/^host:/, '').split('|route:')[0],
                    ),
                    E('span', { class: 'fkp-desync__updated' }, [
                      _('Updated'),
                      ': ',
                      updatedTime(entry.updated),
                    ]),
                  ]),
                  E('td', {}, [
                    ...(entry.fallback
                      ? [
                          E(
                            'p',
                            { class: 'fkp-desync__fallback' },
                            _('Using fallback outbound'),
                          ),
                        ]
                      : []),
                    observationMetrics(entry),
                    ...(best
                      ? [
                          E('p', { class: 'fkp-desync__observed-strategy' }, [
                            _('Best observed strategy'),
                            ': ',
                            E(
                              'span',
                              {
                                title: best[0],
                                class: 'fkp-desync__strategy-name',
                              },
                              strategyName(value, best[0]),
                            ),
                            ...(entry.pinned
                              ? [
                                  E(
                                    'span',
                                    { class: 'fkp-desync__pinned' },
                                    ` · ${_('Pinned strategy')}`,
                                  ),
                                ]
                              : []),
                          ]),
                        ]
                      : []),
                    E('details', { class: 'fkp-desync__destination-details' }, [
                      E('summary', {}, _('Strategy details')),
                      E(
                        'code',
                        { class: 'fkp-desync__record-key' },
                        destination,
                      ),
                      strategyDetails(value, entry),
                    ]),
                  ]),
                ]);
              }),
            ),
          ]),
        ]
      : [
          E(
            'p',
            { class: 'fkp-desync__diagnostic-empty' },
            entries.length
              ? _('No individual destinations')
              : _('No observations yet'),
          ),
        ]),
    ...(entries.length || value.reason
      ? [
          desyncPanel(_('Network details'), [
            E(
              'p',
              {},
              _('Learning records (including shared groups): %s').format(
                String(value.entry_count ?? entries.length),
              ),
            ),
            ...(value.reason ? [E('p', {}, value.reason)] : []),
            ...(shared.length ? [sharedDetails(value, shared)] : []),
          ]),
        ]
      : []),
    ...(control ? [controls(value, network, control)] : []),
    ...(value.udp
      ? [learningSection(_('UDP learning'), value.udp, 'udp', control)]
      : []),
  ]);
}

export function renderDesyncDiagnostics(
  snapshot: DesyncDiagnostics,
  control?: LearningControl,
): HTMLElement {
  const outbounds = Object.entries(snapshot.outbounds || {});
  if (!outbounds.length)
    return E(
      'p',
      { class: 'fkp-desync__diagnostic-empty' },
      _('No active Desync outbound. Save and apply the section first.'),
    );
  return E('div', { class: 'fkp-desync__diagnostics' }, [
    ...outbounds.map(([name, value]) =>
      learningSection(name, value, 'tcp', control),
    ),
  ]);
}
