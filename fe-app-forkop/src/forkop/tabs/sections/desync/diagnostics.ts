import { desyncActions, desyncField, desyncPanel } from './ui';
import { E } from '../../../../helpers/element';
import { pageLanguage } from '../../../../helpers/relativeTime';

interface LearningScore {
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
    date.toLocaleString(pageLanguage(), {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    }),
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
    E(
      'p',
      {},
      _(
        'Changes affect the running core immediately. Forget removes learning for this destination; other destinations are kept.',
      ),
    ),
    E('div', { class: 'fkp-desync__fields' }, [
      desyncField(_('Destination'), host),
      desyncField(_('Strategy'), strategy),
    ]),
    desyncActions(buttons),
    status,
    error,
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
  return E(
    'div',
    { class: 'fkp-desync__diagnostics' },
    outbounds.map(([name, value]) => {
      const entries = Object.entries(value.entries || {});
      return E('section', { class: 'fkp-desync__outbound' }, [
        E('h4', { class: 'fkp-desync__heading' }, name),
        ...(value.persistence_error
          ? [
              E(
                'p',
                { role: 'alert', class: 'fkp-desync__error' },
                value.persistence_error,
              ),
            ]
          : []),
        E('dl', { class: 'fkp-desync__metrics fkp-desync__overview' }, [
          measurement(
            _('Current strategy'),
            value.current || _('No observations yet'),
          ),
          measurement(_('Switch reason'), value.reason || '—'),
          measurement(_('Active probes'), String(value.active ?? 0)),
          measurement(
            _('Learned destinations'),
            String(value.entry_count ?? entries.length),
          ),
        ]),
        ...(value.entries_truncated
          ? [
              E(
                'p',
                {},
                _(
                  'Only recent destinations are shown. The full history remains in the core cache.',
                ),
              ),
            ]
          : []),
        E(
          'ul',
          { class: 'fkp-desync__result-list' },
          entries.map(([destination, entry]) =>
            E('li', { class: 'fkp-desync__result fkp-desync__destination' }, [
              E(
                'dl',
                { class: 'fkp-desync__metrics fkp-desync__destination-header' },
                [
                  measurement(_('Destination'), destination),
                  measurement(_('Updated'), updatedTime(entry.updated)),
                  ...(entry.pinned
                    ? [measurement(_('Pinned strategy'), entry.pinned)]
                    : []),
                ],
              ),
              E(
                'ul',
                { class: 'fkp-desync__strategies' },
                Object.entries(entry.strategies || {}).map(
                  ([strategy, score]) =>
                    E('li', { class: 'fkp-desync__strategy' }, [
                      E(
                        'dl',
                        {
                          class:
                            'fkp-desync__metrics fkp-desync__strategy-metrics',
                        },
                        [
                          measurement(_('Strategy'), strategy),
                          measurement(
                            _('Success'),
                            String(score.success ?? 0),
                            (score.success ?? 0) > 0
                              ? 'fkp-desync__success'
                              : '',
                          ),
                          measurement(
                            _('Failed'),
                            String(score.failure ?? 0),
                            (score.failure ?? 0) > 0
                              ? 'fkp-desync__failure'
                              : '',
                          ),
                          ...(score.handshakes !== undefined
                            ? [
                                measurement(
                                  _('Handshakes'),
                                  String(score.handshakes),
                                ),
                              ]
                            : []),
                          ...(score.verified !== undefined
                            ? [
                                measurement(
                                  _('Verified deliveries'),
                                  String(score.verified),
                                ),
                              ]
                            : []),
                          ...(score.suspected
                            ? [
                                measurement(
                                  _('Suspected failures'),
                                  String(score.suspected),
                                  'fkp-desync__failure',
                                ),
                              ]
                            : []),
                          ...(score.banned_until &&
                          new Date(score.banned_until).getTime() > Date.now()
                            ? [
                                measurement(
                                  _('Banned until'),
                                  updatedTime(score.banned_until),
                                ),
                              ]
                            : []),
                          measurement(
                            _('Latency'),
                            score.latency_ms === undefined
                              ? '—'
                              : `${Math.round(score.latency_ms * 100) / 100} ms`,
                          ),
                        ],
                      ),
                      E(
                        'dl',
                        {
                          class:
                            'fkp-desync__metrics fkp-desync__strategy-reason',
                        },
                        [
                          measurement(
                            _('Switch reason'),
                            score.last_reason || '—',
                          ),
                        ],
                      ),
                    ]),
                ),
              ),
            ]),
          ),
        ),
        ...(!entries.length
          ? [
              E(
                'p',
                { class: 'fkp-desync__diagnostic-empty' },
                _('No observations yet'),
              ),
            ]
          : []),
        ...(control ? [controls(value, 'tcp', control)] : []),
        ...(value.udp
          ? [
              desyncPanel(_('UDP learning'), [
                renderDesyncDiagnostics({
                  outbounds: { UDP: { ...value.udp, udp: undefined } },
                }),
                ...(control ? [controls(value.udp, 'udp', control)] : []),
              ]),
            ]
          : []),
      ]);
    }),
  );
}
