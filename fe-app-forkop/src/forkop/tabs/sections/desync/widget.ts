import { createProgramEditor } from './program';
import { E } from '../../../../helpers/element';
import { renderDesyncTools } from './tools';
import {
  desyncActions,
  desyncField,
  desyncGroup,
  desyncPanel,
  desyncTabs,
} from './ui';
import {
  resolveSchema,
  exportDesync,
  importDesync,
  validateDesync,
} from './model';
import type { DesyncCapabilities, DesyncOptions } from './model';
import { desyncApi } from './api';
import { createPending, type PendingOperation } from './pending';

type Kind = 'text' | 'number' | 'boolean' | 'json';
const editorValidators = new WeakMap<Node, () => true | string>();
const editorRevisions = new WeakMap<Node, () => number>();

export function validateDesyncEditor(node?: Node) {
  return (node && editorValidators.get(node)?.()) || true;
}

export function getDesyncEditorRevision(node?: Node) {
  return node ? editorRevisions.get(node)?.() : undefined;
}

export function renderDesyncEditor(
  sourceNode: Node,
  source: HTMLTextAreaElement,
  sectionId: string,
  capabilities: DesyncCapabilities,
  sectionChoices: string[] = [],
) {
  const programs = capabilities.editor_version === 2;
  const fallbackChoices = capabilities.schema?.properties?.fallback
    ? sectionChoices
    : undefined;
  const errorId = `desync-error-${sectionId}`;
  const presetDescriptionId = `desync-preset-description-${sectionId}`;
  const presetDescription = E('small', {
    id: presetDescriptionId,
    hidden: true,
  });
  const error = E('p', {
    id: errorId,
    class: 'fkp-desync__error',
    role: 'alert',
    tabindex: '-1',
  });
  const choiceLabels: Record<string, string> = {
    auto: _('Automatic selection (auto)'),
    custom: _('Custom settings (custom)'),
    none: _('Disabled (none)'),
    split: _('TCP segmentation (split)'),
    disorder: _('Out-of-order segments (disorder)'),
    tlsrec: _('TLS record fragmentation (tlsrec)'),
    fake: _('Fake packets (fake)'),
    fake_split: _('Fake packets + segmentation (fake_split)'),
    oob: _('TCP urgent data (oob)'),
    multi_split: _('Multiple segments (multi_split)'),
    fake_disorder: _('Fake packets + reordering (fake_disorder)'),
    multi_disorder: _('Multiple reordered segments (multi_disorder)'),
    disoob: _('Reordering + urgent data (disoob)'),
    hostfakesplit: _('Fake HTTP Host + segmentation (hostfakesplit)'),
    chain: _('Zapret stage chain (chain)'),
    quic: _('QUIC only (quic)'),
    stun: _('STUN only (stun)'),
    GT1: _('Game traffic profile 1 (GT1)'),
    GT2: _('Game traffic profile 2 (GT2)'),
    GT3: _('Game traffic profile 3 (GT3)'),
    GT4: _('Game traffic profile 4 (GT4)'),
    true: _('Enabled'),
    false: _('Disabled'),
    before: _('Before real segments (before)'),
    between: _('Between real segments (between)'),
    before_between: _('Before and between real segments (before_between)'),
    original: _('Original ClientHello (original)'),
    compact: _('Compact ClientHello (compact)'),
    legacy: _('Legacy decoy (legacy)'),
    replace: _('Replace host (replace)'),
  };
  const descriptions = capabilities.preset_descriptions || [];
  const families = [
    ...new Set(
      descriptions
        .map((entry) => entry.family)
        .filter((family) => family !== undefined),
    ),
  ];
  for (const entry of descriptions) {
    const label =
      entry.title === entry.name ? entry.name : `${entry.name}: ${entry.title}`;
    choiceLabels[entry.name] ||=
      label.length > 60 ? `${label.slice(0, 59)}…` : label;
  }
  const controls = new Map<
    string,
    HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement
  >();
  const jsonFields = new Set<string>();
  const drafts = new Map<string, string>();
  let revision = 0;
  let exchangeRevision = 0;
  const pendingStrategy = createPending();
  let updating = false;
  let editedKey: string | undefined;
  function beginStrategy(current = ++revision, transfer?: number) {
    return pendingStrategy.begin(
      () =>
        revision === current &&
        (transfer === undefined || exchangeRevision === transfer),
    );
  }
  function draftProblem() {
    return pendingStrategy.isPending()
      ? _('Resolving strategy…')
      : drafts.values().next().value || true;
  }
  editorValidators.set(sourceNode, draftProblem);
  editorRevisions.set(sourceNode, () => revision);
  function read() {
    const invalid = draftProblem();
    if (invalid !== true) throw new Error(invalid);
    return importDesync(source.value, capabilities);
  }
  function report(reason: unknown, fieldKey?: string) {
    const message = reason instanceof Error ? reason.message : String(reason);
    error.textContent = [
      ...new Set([...drafts.values(), message].filter(Boolean)),
    ].join('\n');
    const key =
      fieldKey ||
      message
        .split(':', 1)[0]
        .replace(/^strategy\./, '')
        .split(/[.[]/, 1)[0];
    for (const [name, control] of controls) {
      control.setAttribute(
        'aria-invalid',
        String(drafts.has(name) || name === key),
      );
    }
  }
  let programEditor: ReturnType<typeof createProgramEditor> | undefined;
  function sync() {
    try {
      const options = importDesync(source.value, capabilities);
      for (const [key, control] of controls) {
        if (drafts.has(key) || key === editedKey) continue;
        const parts = key.split('.');
        const value =
          parts.length === 2
            ? (options[parts[0]] as DesyncOptions | undefined)?.[parts[1]]
            : options[key];
        if (
          key === 'fallback' &&
          typeof value === 'string' &&
          value &&
          !fallbackChoices?.includes(value) &&
          !Array.from(control.querySelectorAll('option')).some(
            (option) => option.value === value,
          )
        )
          control.append(
            E(
              'option',
              { value },
              _('%s (section is unavailable)').format(value),
            ),
          );
        control.value =
          value === undefined
            ? key === 'preset'
              ? programs && Array.isArray(options.profiles)
                ? 'custom'
                : 'auto'
              : ''
            : jsonFields.has(key) || typeof value === 'object'
              ? JSON.stringify(value)
              : String(value);
      }
      programEditor?.sync(options);
      presetDescription.textContent =
        descriptions.find(
          (entry) => entry.name === controls.get('preset')?.value,
        )?.title || '';
      presetDescription.hidden = !presetDescription.textContent;
      const valid = validateDesync(options, capabilities);
      report(valid === true ? '' : valid);
    } catch (reason) {
      report(reason);
    }
  }
  function set(options: DesyncOptions, key?: string) {
    // Keep incomplete field input in its draft, so the next keystroke can
    // still read the last valid source and complete values such as "10s".
    const encoded = JSON.stringify(options, null, 2);
    importDesync(encoded, capabilities);
    revision++;
    if (!key) drafts.clear();
    editedKey = key;
    updating = true;
    try {
      source.value = encoded;
      source.dispatchEvent(new Event('input', { bubbles: true }));
      source.dispatchEvent(new Event('change', { bubbles: true }));
      sync();
    } finally {
      updating = false;
      editedKey = undefined;
    }
  }
  function row(
    key: string,
    label: string,
    kind: Kind = 'text',
    choices?: string[],
  ) {
    const rootSchema = capabilities.schema;
    const path = key.split('.');
    const parentSchema =
      path.length === 2 && rootSchema?.properties?.[path[0]] && rootSchema
        ? resolveSchema(rootSchema.properties[path[0]], rootSchema)
        : rootSchema;
    const fieldSchema = parentSchema?.properties?.[path[path.length - 1]];
    const definition =
      fieldSchema && rootSchema
        ? resolveSchema(fieldSchema, rootSchema)
        : undefined;
    if (definition?.enum) choices = definition.enum.map(String);
    if (programs && key === 'preset') choices = [...(choices || []), 'custom'];
    if (definition?.type === 'boolean') kind = 'boolean';
    if (definition?.type === 'integer' || definition?.type === 'number')
      kind = 'number';
    if (definition?.type === 'object' || definition?.type === 'array')
      kind = 'json';
    if (definition?.anyOf || definition?.oneOf || definition?.allOf)
      kind = 'json';
    const control =
      choices || kind === 'boolean'
        ? E('select', { class: 'cbi-input-select' }, [
            ...(key === 'preset'
              ? programs
                ? []
                : [
                    E(
                      'option',
                      { value: '' },
                      _('Core defaults (empty preset)'),
                    ),
                  ]
              : [
                  E(
                    'option',
                    { value: '' },
                    key === 'fallback'
                      ? _('Disabled')
                      : programs
                        ? _('Core defaults')
                        : _('Inherit preset'),
                  ),
                ]),
            ...(key === 'preset'
              ? (choices || []).filter(
                  (value) =>
                    !descriptions.find((entry) => entry.name === value)?.family,
                )
              : choices || ['true', 'false']
            ).map((value) =>
              E(
                'option',
                {
                  value,
                  title:
                    key === 'preset'
                      ? descriptions.find((entry) => entry.name === value)
                          ?.title
                      : undefined,
                },
                key === 'fallback'
                  ? value
                  : key === 'udp_mode' && value === 'auto'
                    ? _('QUIC and STUN (auto)')
                    : choiceLabels[value] || value,
              ),
            ),
            ...(key === 'preset'
              ? families.map((family) =>
                  E(
                    'optgroup',
                    { label: _('Profile family %s').format(String(family)) },
                    descriptions
                      .filter((entry) => entry.family === family)
                      .map((entry) =>
                        E(
                          'option',
                          { value: entry.name, title: entry.title },
                          choiceLabels[entry.name],
                        ),
                      ),
                  ),
                )
              : []),
          ])
        : kind === 'json'
          ? E('textarea', { rows: 2, class: 'cbi-input-textarea' })
          : E('input', {
              type: kind === 'number' ? 'number' : 'text',
              class: 'cbi-input-text',
            });
    if (kind === 'number' && definition) {
      if (definition.minimum !== undefined)
        control.setAttribute('min', String(definition.minimum));
      if (definition.maximum !== undefined)
        control.setAttribute('max', String(definition.maximum));
    }
    control.setAttribute('aria-label', label);
    control.setAttribute(
      'aria-describedby',
      key === 'preset' ? `${errorId} ${presetDescriptionId}` : errorId,
    );
    controls.set(key, control);
    if (kind === 'json' && !choices) jsonFields.add(key);
    const update = async () => {
      const current = ++revision;
      let operation: PendingOperation | undefined;
      try {
        const options = importDesync(source.value, capabilities);
        if (
          kind === 'number' &&
          (control as HTMLInputElement).validity?.badInput
        )
          throw new Error(_('%s: needs a whole number').format(key));
        const value = control.value.trim();
        if (key === 'preset' && value === 'custom') {
          for (const [name, problem] of drafts)
            if (name !== key) throw new Error(problem);
          // Keep the displayed profile aligned with the source until core resolves it.
          control.value = String(options.preset ?? 'auto');
          operation = beginStrategy(current);
          const fixed = await desyncApi.custom(options);
          if (revision !== current) return;
          drafts.delete(key);
          set(fixed);
          return;
        }
        const parent: DesyncOptions =
          path.length === 2
            ? { ...((options[path[0]] as DesyncOptions | undefined) || {}) }
            : options;
        const leaf = path[path.length - 1];
        if (!value && !['preset', 'udp_out_range'].includes(key))
          delete parent[leaf];
        else
          parent[leaf] =
            kind === 'boolean'
              ? value === 'true'
              : kind === 'number'
                ? Number(value)
                : kind === 'json'
                  ? JSON.parse(value)
                  : value;
        if (path.length === 2) {
          if (Object.keys(parent).length) options[path[0]] = parent;
          else delete options[path[0]];
        }
        if (programs && key === 'preset') {
          delete options.profiles;
          for (const path of drafts.keys())
            if (path.startsWith('profiles[')) drafts.delete(path);
        }
        if (key === 'preset' && value === 'auto') options.auto_tune = true;
        drafts.delete(key);
        set(options, key);
      } catch (reason) {
        if (revision !== current) return;
        const message =
          reason instanceof Error ? reason.message : String(reason);
        drafts.set(
          key,
          message.startsWith(`${key}:`) ? message : `${key}: ${message}`,
        );
        report(drafts.get(key)!, key);
      } finally {
        operation?.finish();
      }
    };
    if (!choices && kind !== 'boolean')
      control.addEventListener('input', update);
    control.addEventListener('change', update);
    const unavailable =
      capabilities.unsupported?.[key] ||
      (capabilities.parameters && !capabilities.parameters.includes(path[0])
        ? _('Unsupported by the installed core')
        : '');
    const field = desyncField(label, control);
    if (key === 'preset') field.append(presetDescription);
    if (unavailable || capabilities.requirements?.[key]) {
      field.append(
        E('small', {}, unavailable || capabilities.requirements![key]),
      );
    }
    return field;
  }
  const fields = (children: HTMLElement[]) =>
    E('div', { class: 'fkp-desync__fields' }, children);
  const preset = E(
    'div',
    { class: 'fkp-desync__preset' },
    row('preset', _('Strategy profile'), 'text', capabilities.presets || []),
  );
  function legacyGroups() {
    const manual = desyncGroup(_('TCP and TLS'), [
      E(
        'p',
        {},
        _(
          'Empty fields use the selected profile. To keep a fixed strategy, disable automatic selection in Adaptive mode.',
        ),
      ),
      fields([
        row('mode', _('TCP mode'), 'text', capabilities.modes || []),
        row('chain', _('Zapret stages (JSON array)'), 'json'),
        row('split_pos', _('Split positions')),
        row('delay', _('Delay (for example 100ms)')),
        row('fake_sni', _('Fake SNI')),
        row('fake_host', _('Fake HTTP Host')),
        row('repeats', _('Fake packet repetitions'), 'number'),
        row('ttl', _('Fake packet TTL'), 'number'),
      ]),
      E(
        'p',
        {},
        _(
          'Split positions accept byte offsets and markers: sni, midsld+1, host+1, endhost-1, sniext+1, extlen.',
        ),
      ),
      E(
        'p',
        {},
        _(
          'Zapret profiles contain ordered TCP stages. To edit a profile, select Custom settings and change the stage JSON. Configure TCP transformations inside each stage; UDP and Adaptive settings remain separate.',
        ),
      ),
    ]);
    const advancedTcp = desyncGroup(_('Advanced TCP settings'), [
      E(
        'p',
        {},
        _(
          'Unsupported settings are rejected with a reason. Desync requires its own direct socket and cannot connect through another outbound.',
        ),
      ),
      fields([
        row('fooling', _('Fooling methods')),
        row('tlsrec_first', _('Split TLS records first'), 'boolean'),
        row('tlsrec_pos', _('TLS record split positions')),
        row('segment_order', _('TCP segment order')),
        row('http_mod', _('HTTP modifications')),
        row('fake_placement', _('Fake packet placement'), 'text', [
          'before',
          'between',
          'before_between',
        ]),
        row('fake_delay', _('Fake packet delay (for example 100ms)')),
        row('fake_tls_random', _('Randomize fake TLS'), 'boolean'),
        row(
          'fake_tls_size',
          _('Fake TLS size (bytes, 0 keeps original)'),
          'number',
        ),
        row('fake_tls_template', _('Fake TLS template'), 'text', [
          'original',
          'compact',
        ]),
        row('hostfake_mode', _('Host fake mode'), 'text', [
          'legacy',
          'replace',
        ]),
        row('seqovl', _('Sequence overlap (bytes)'), 'number'),
        row('autottl', _('Automatic TTL'), 'boolean'),
        row('fake_payload', _('Fake TCP payload (base64)')),
        row('fake_sni_pool', _('Fake SNI pool (JSON array)'), 'json'),
        row('ipfrag', _('IP fragment size'), 'number'),
        row('syndata', _('SYN data (base64)')),
        row('wsize', _('TCP window size'), 'number'),
        row('wscale', _('TCP window scale'), 'number'),
      ]),
      E(
        'p',
        {},
        _(
          'TLS record positions require tlsrec or splitting TLS records first. Segment order accepts forward, reverse, sni_last or a permutation such as 2,1,3 and requires Linux raw TCP. HTTP modifications accept unique hcsmix, dcsmix, rmspace tokens separated by commas.',
        ),
      ),
      E(
        'p',
        {},
        _(
          'Fake settings require a fake TCP mode. Interleaving requires segmentation. An explicit fake delay of 0s disables the inherited delay. Host replacement requires hostfakesplit and cannot use a custom payload or fake TLS transformations.',
        ),
      ),
    ]);
    const udp = desyncGroup(_('UDP and QUIC'), [
      fields([
        row('udp_mode', _('UDP mode'), 'text', [
          'none',
          'quic',
          'stun',
          'auto',
        ]),
        row('udp_repeats', _('UDP fake repetitions'), 'number'),
        row('udp_ttl', _('UDP fake TTL'), 'number'),
        row('quic_desync', _('Enable QUIC desync'), 'boolean'),
        row(
          'quic_repeats',
          _('QUIC fake repetitions (0 inherits UDP repetitions)'),
          'number',
        ),
        row('udplen', _('UDP padding length'), 'number'),
      ]),
      E(
        'p',
        {},
        _(
          'QUIC desync is enabled by default in UDP modes quic and auto. False skips QUIC fake packets and resizing while auto mode still handles STUN. QUIC repetitions 1–16 override only QUIC series; 0 uses UDP repetitions.',
        ),
      ),
    ]);
    const adaptive = desyncGroup(_('Adaptive mode'), [
      E(
        'p',
        {},
        _(
          'Adaptive chooses strategies for future connections and retries only eligible initial TLS data within configured limits. Learning uses cache.db when available and otherwise stays in memory.',
        ),
      ),
      fields([row('auto_tune', _('Automatic strategy selection'), 'boolean')]),
    ]);
    const advancedUdp = desyncGroup(_('Advanced UDP settings'), [
      fields([
        row('udp_fake_payload', _('Fake UDP payload (base64)')),
        row('udp_out_range', _('UDP packet range (inclusive)')),
        row('udp_keep_socket', _('Keep UDP socket'), 'boolean'),
        row('quic_split_pos', _('QUIC CRYPTO split positions')),
        row('quic_order', _('QUIC CRYPTO frame order')),
      ]),
      E(
        'p',
        {},
        _(
          'True sends fake packets through the retained UDP session socket. False opens a temporary raw injector for each fake series on Linux with CAP_NET_RAW. Both preserve the same source address and port; the session socket receives replies.',
        ),
      ),
      E(
        'p',
        {},
        _(
          'QUIC CRYPTO transformations require UDP mode quic or auto and enabled QUIC desync. Positions use CRYPTO stream offsets or semantic markers. Order accepts forward, reverse, sni_last or a permutation and requires split positions. Frames are reordered within one Initial packet.',
        ),
      ),
    ]);
    const advancedAdaptive = desyncGroup(_('Adaptive mode'), [
      row('adaptive', _('Adaptive limits (JSON object)'), 'json'),
      E(
        'p',
        {},
        _(
          'Adaptive keys: max_attempts, max_concurrent, max_entries, ttl, timeout, max_buffer, network_id. Durations include a unit, for example 5s or 24h.',
        ),
      ),
    ]);

    return {
      manual,
      advancedTcp,
      udp,
      adaptive,
      advancedUdp,
      advancedAdaptive,
    };
  }
  const exchange = E('textarea', {
    rows: 5,
    class: 'cbi-input-textarea',
    'aria-label': _('Strategy import or export'),
  });
  exchange.addEventListener('input', () => {
    exchangeRevision++;
  });
  const importButton = E(
    'button',
    {
      type: 'button',
      class: 'btn cbi-button',
      click: async () => {
        const current = ++revision;
        const transfer = ++exchangeRevision;
        let operation: PendingOperation | undefined;
        try {
          importDesync(exchange.value, capabilities);
          operation = beginStrategy(current, transfer);
          const options = await desyncApi.import(exchange.value);
          if (revision !== current || exchangeRevision !== transfer) return;
          const valid = validateDesync(options, capabilities);
          if (valid !== true) throw new Error(valid);
          set(options);
        } catch (reason) {
          if (revision !== current || exchangeRevision !== transfer) return;
          report(reason);
          error.focus();
        } finally {
          operation?.finish();
        }
      },
    },
    _('Import strategy'),
  );
  const exportButton = (
    label: string,
    stringify: (options: DesyncOptions) => string,
  ) =>
    E(
      'button',
      {
        type: 'button',
        class: 'btn cbi-button',
        click: async () => {
          const current = revision;
          const transfer = ++exchangeRevision;
          try {
            let options = read();
            if (options.strategy !== undefined)
              options = await desyncApi.import(JSON.stringify(options));
            if (revision !== current || exchangeRevision !== transfer) return;
            exchange.value = stringify(options);
            exchange.focus();
            exchange.select();
          } catch (reason) {
            if (revision === current && exchangeRevision === transfer)
              report(reason);
          }
        },
      },
      label,
    );
  const transfer = desyncGroup(_('Import and export'), [
    E(
      'p',
      {},
      _(
        'Import a JSON object or a key=value strategy. Import replaces the form strategy; explicit JSON fields override imported strategy values.',
      ),
    ),
    exchange,
    desyncActions([
      importButton,
      exportButton(_('Export JSON'), (value) => JSON.stringify(value, null, 2)),
      exportButton(_('Export string'), exportDesync),
    ]),
    desyncGroup(_('Strategy JSON'), [sourceNode as HTMLElement]),
  ]);
  source.addEventListener('input', () => {
    if (!updating) {
      revision++;
      drafts.clear();
    }
    sync();
  });
  const tools = renderDesyncTools(
    sectionId,
    read,
    set,
    capabilities,
    choiceLabels,
    () => revision,
    beginStrategy,
  );
  const transferPanel = desyncPanel(_('Import and export'), [transfer]);
  const recovery = desyncPanel(_('Previous strategy'), [
    E(
      'p',
      {},
      _(
        'This strategy uses fields from an older core. Export the original JSON before selecting a new preset. Your saved configuration changes only after Save and Apply.',
      ),
    ),
    E(
      'button',
      {
        type: 'button',
        class: 'btn cbi-button',
        click: () => {
          exchange.value = source.value;
          transferPanel.open = true;
          exchange.focus();
          exchange.select();
        },
      },
      _('Export original JSON'),
    ),
    E(
      'button',
      {
        type: 'button',
        class: 'btn cbi-button',
        click: () => {
          exchange.value = source.value;
          set({ preset: 'auto' });
          recovery.hidden = true;
        },
      },
      _('Use automatic selection'),
    ),
  ]);
  recovery.hidden = true;
  if (programs) {
    try {
      importDesync(source.value, capabilities);
    } catch {
      recovery.hidden = false;
      recovery.open = true;
    }
  }
  let groups: HTMLElement[];
  if (programs) {
    programEditor = createProgramEditor(
      capabilities,
      () => importDesync(source.value, capabilities),
      (options) => set(options, 'profiles'),
      report,
      (path, problem) => {
        if (problem) drafts.set(path, problem);
        else drafts.delete(path);
        revision++;
      },
    );
    groups = [
      desyncGroup(_('Transport profiles'), [
        E(
          'p',
          {},
          _(
            'Profiles match transport, ports and payload types. Stages run in order; the first matching profile handles the connection.',
          ),
        ),
        programEditor.root,
      ]),
      desyncGroup(_('Adaptive mode'), [
        E(
          'p',
          {},
          _(
            'TCP and UDP learn independently. Handshakes and verified data delivery are tracked separately.',
          ),
        ),
        fields([
          row('auto_tune', _('Automatic strategy selection'), 'boolean'),
          ...(fallbackChoices
            ? [row('fallback', _('Fallback section'), 'text', fallbackChoices)]
            : []),
          row('adaptive.udp', _('Learn UDP strategies'), 'boolean'),
          row('adaptive.relearn', _('Background relearning'), 'boolean'),
          row(
            'adaptive.quic_fallback',
            _('Fall back from blocked QUIC'),
            'boolean',
          ),
        ]),
        E(
          'p',
          {},
          _(
            'QUIC fallback rejects new blocked QUIC flows so applications can retry over TCP.',
          ),
        ),
        ...(fallbackChoices
          ? [
              E(
                'p',
                {},
                _(
                  'When Adaptive cannot reach a destination, future connections to that host and port use the fallback section. Other destinations keep using Desync. Requires automatic strategy selection.',
                ),
              ),
            ]
          : []),
      ]),
      desyncPanel(_('Learning limits'), [
        fields([
          row('adaptive.max_attempts', _('Maximum attempts'), 'number'),
          row('adaptive.max_concurrent', _('Concurrent probes'), 'number'),
          row('adaptive.max_entries', _('Learned destination limit'), 'number'),
          row('adaptive.ttl', _('Learning lifetime (for example 24h)')),
          row('adaptive.timeout', _('Learning timeout (for example 10s)')),
          row('adaptive.max_buffer', _('Retry buffer (bytes)'), 'number'),
          row(
            'adaptive.verify_bytes',
            _('Delivery verification (bytes)'),
            'number',
          ),
          row('adaptive.network_id', _('Network identifier')),
          row(
            'adaptive.candidates',
            _('Candidate presets (JSON array)'),
            'json',
          ),
          row(
            'adaptive.programs',
            _('Additional programs (JSON array)'),
            'json',
          ),
        ]),
      ]),
      desyncPanel(_('Socket controls'), [
        E(
          'p',
          {},
          _(
            'Socket controls apply before connecting and require Linux. Empty fields use core defaults.',
          ),
        ),
        fields([
          row('socket.observe_ttl', _('Observe server TTL'), 'boolean'),
          row('socket.wsize', _('TCP window size'), 'number'),
          row('socket.wscale', _('TCP window scale'), 'number'),
          row('socket.syndata', _('SYN payload blob')),
          row('socket.syn_ttl', _('SYN TTL'), 'number'),
        ]),
      ]),
      transferPanel,
    ];
  } else {
    const legacy = legacyGroups();
    groups = [
      legacy.manual,
      legacy.udp,
      legacy.adaptive,
      desyncPanel(_('Advanced settings'), [
        legacy.advancedTcp,
        legacy.advancedUdp,
        legacy.advancedAdaptive,
        transfer,
      ]),
    ];
  }
  const extra = Object.keys(capabilities.schema?.properties || {})
    .filter(
      (key) =>
        !controls.has(key) &&
        ![
          'strategy',
          ...(programs ? ['profiles', 'adaptive', 'socket'] : []),
        ].includes(key),
    )
    .map((key) => row(key, key));
  sync();
  const parameters = E('div', {}, [
    recovery,
    preset,
    ...groups,
    ...(extra.length
      ? [desyncGroup(_('Additional core settings'), extra)]
      : []),
  ]);
  return E('div', { class: 'fkp-desync' }, [
    error,
    tools.error,
    desyncTabs(`desync-${sectionId}`, [
      { key: 'parameters', label: _('Parameters'), content: parameters },
      { key: 'testing', label: _('Strategy testing'), content: tools.testing },
    ]),
  ]);
}
