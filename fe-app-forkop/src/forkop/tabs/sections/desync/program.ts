import { E } from '../../../../helpers/element';
import {
  resolveSchema,
  type DesyncCapabilities,
  type DesyncOptions,
  type StrategySchema,
} from './model';
import { desyncActions, desyncField, desyncPanel } from './ui';

let nextSuggestionId = 0;

// Edit explicit programs only. Preset expansion belongs to the installed core.
export function createProgramEditor(
  capabilities: DesyncCapabilities,
  read: () => DesyncOptions,
  write: (options: DesyncOptions) => void,
  report: (reason: unknown) => void,
  draft: (path: string, problem?: string) => void,
) {
  const root = E('div', { class: 'fkp-desync__program' });
  const schema = capabilities.schema!;
  let signature = '';
  let ownChange = false;
  const invalid = new Set<string>();
  const label = (key: string) =>
    ({
      name: _('Profile name'),
      network: _('Transport'),
      ports: _('Destination ports'),
      payload: _('Payload types'),
      out_range: _('Outgoing packet range'),
      kind: _('Operation'),
      pos: _('Split positions'),
      blob: _('Fake payload'),
      repeats: _('Fake packet repetitions'),
      delay: _('Delay (for example 100ms)'),
      ip_ttl: _('Fake packet TTL'),
      ip_autottl: _('Automatic TTL'),
      tls_mod: _('TLS modifications'),
      host: _('Fake HTTP Host'),
      ip_fragment: _('IP fragment size'),
      ipv6_ext: _('IPv6 extension'),
      increment: _('Padding increment (bytes)'),
      min: _('Minimum padding (bytes)'),
      max: _('Maximum padding (bytes)'),
      pattern: _('Padding pattern'),
    })[key] || key;

  function button(text: string, action: () => void, disabled = false) {
    return E(
      'button',
      {
        type: 'button',
        class: 'btn cbi-button',
        disabled: disabled ? true : null,
        click: () => {
          try {
            action();
          } catch (reason) {
            report(reason);
          }
        },
      },
      text,
    );
  }
  function change(
    action: (profiles: DesyncOptions[]) => void,
    rebuild = false,
  ) {
    try {
      if (rebuild && invalid.size)
        throw new Error(
          _('Correct invalid fields before changing profile structure'),
        );
      const options = read();
      if (!Array.isArray(options.profiles)) return;
      action(options.profiles as DesyncOptions[]);
      ownChange = true;
      write(options);
      ownChange = false;
      if (rebuild) {
        signature = '';
        sync(options);
      }
    } finally {
      ownChange = false;
    }
  }
  function fields(
    value: DesyncOptions,
    definition: StrategySchema,
    path: string,
    update: (key: string, value: unknown, remove: boolean) => void,
    primary: string[],
  ) {
    definition = resolveSchema(definition, schema);
    const main: HTMLElement[] = [],
      advanced: HTMLElement[] = [];
    for (const [key, unresolved] of Object.entries(
      definition.properties || {},
    )) {
      if (key === 'stages') continue;
      const allowed =
        typeof value.kind === 'string'
          ? capabilities.stage_parameters?.[value.kind]
          : undefined;
      if (allowed && !allowed.includes(key) && value[key] === undefined)
        continue;
      const node = resolveSchema(unresolved, schema);
      const array = node.type === 'array';
      const json =
        node.type === 'object' ||
        (array && resolveSchema(node.items || {}, schema).type !== 'string');
      const choices =
        node.enum?.map(String) ||
        (node.type === 'boolean' ? ['true', 'false'] : undefined);
      const control = choices
        ? E('select', { class: 'cbi-input-select' }, [
            ...(!definition.required?.includes(key)
              ? [E('option', { value: '' }, _('Core defaults'))]
              : []),
            ...choices.map((choice) =>
              E(
                'option',
                { value: choice },
                choice === 'true'
                  ? _('Enabled')
                  : choice === 'false'
                    ? _('Disabled')
                    : choice,
              ),
            ),
          ])
        : E('input', {
            type:
              node.type === 'integer' || node.type === 'number'
                ? 'number'
                : 'text',
            class: 'cbi-input-text',
          });
      const fieldPath = `${path}.${key}`;
      const error = E('small', { role: 'alert', class: 'fkp-desync__error' });
      control.value =
        value[key] === undefined
          ? ''
          : array && !json
            ? (value[key] as string[]).join(', ')
            : json
              ? JSON.stringify(value[key])
              : String(value[key]);
      control.setAttribute('aria-label', label(key));
      if (node.minimum !== undefined)
        control.setAttribute('min', String(node.minimum));
      if (node.maximum !== undefined)
        control.setAttribute('max', String(node.maximum));
      if (array)
        control.setAttribute('placeholder', _('Comma-separated values'));
      const updateControl = () => {
        try {
          if (
            (node.type === 'integer' || node.type === 'number') &&
            (control as HTMLInputElement).validity?.badInput
          )
            throw new Error(_('Value is outside the supported range'));
          const text = control.value.trim();
          const remove = text === '' && !definition.required?.includes(key);
          if (
            !remove &&
            (node.type === 'integer' || node.type === 'number') &&
            (!text ||
              !Number.isFinite(Number(text)) ||
              (node.type === 'integer' && !Number.isInteger(Number(text))) ||
              (node.minimum !== undefined && Number(text) < node.minimum) ||
              (node.maximum !== undefined && Number(text) > node.maximum))
          )
            throw new Error(_('Value is outside the supported range'));
          const next = remove
            ? undefined
            : json
              ? JSON.parse(text)
              : array
                ? text
                    .split(',')
                    .map((item) => item.trim())
                    .filter(Boolean)
                : node.type === 'boolean'
                  ? text === 'true'
                  : node.type === 'integer' || node.type === 'number'
                    ? Number(text)
                    : text;
          invalid.delete(fieldPath);
          draft(fieldPath);
          update(key, next, remove);
          error.textContent = '';
          control.setAttribute('aria-invalid', 'false');
        } catch (reason) {
          const message =
            reason instanceof Error ? reason.message : String(reason);
          invalid.add(fieldPath);
          draft(fieldPath, `${fieldPath}: ${message}`);
          error.textContent = message;
          control.setAttribute('aria-invalid', 'true');
        }
      };
      if (!choices) control.addEventListener('input', updateControl);
      control.addEventListener('change', updateControl);
      const field = desyncField(label(key), control);
      field.append(error);
      if (
        ['blob', 'pattern', 'seqovl_pattern'].includes(key) &&
        capabilities.blobs?.length
      ) {
        const id = `desync-blob-${++nextSuggestionId}`;
        control.setAttribute('list', id);
        field.append(
          E(
            'datalist',
            { id },
            capabilities.blobs.map((name) => E('option', { value: name })),
          ),
        );
      }
      (primary.includes(key) ? main : advanced).push(field);
    }
    return [
      E('div', { class: 'fkp-desync__fields' }, main),
      ...(advanced.length
        ? [
            desyncPanel(_('Packet modifiers'), [
              E('div', { class: 'fkp-desync__fields' }, advanced),
            ]),
          ]
        : []),
    ];
  }
  function sync(options: DesyncOptions) {
    const next = JSON.stringify(options.profiles);
    if (ownChange) {
      signature = next;
      return;
    }
    if (next === signature) return;
    signature = next;
    invalid.clear();
    if (!Array.isArray(options.profiles)) {
      root.replaceChildren(
        E(
          'p',
          {},
          _(
            'Profiles are inherited from the selected preset. Choose Custom settings to edit its TCP and UDP stages.',
          ),
        ),
      );
      return;
    }
    const profiles = options.profiles as DesyncOptions[];
    const profileSchema = resolveSchema(
      schema.properties!.profiles,
      schema,
    ).items!;
    const stageSchema = resolveSchema(
      resolveSchema(profileSchema, schema).properties!.stages,
      schema,
    ).items!;
    const cards = profiles.map((profile, index) => {
      const stages = Array.isArray(profile.stages)
        ? (profile.stages as DesyncOptions[])
        : [];
      const modifyProfile = (key: string, value: unknown, remove: boolean) =>
        change((list) => {
          if (remove) delete list[index][key];
          else list[index][key] = value;
        });
      const card = E('section', { class: 'fkp-desync__result' }, [
        E(
          'h5',
          { class: 'fkp-desync__result-title' },
          _('Profile %d').format(index + 1),
        ),
        ...fields(profile, profileSchema, `profiles[${index}]`, modifyProfile, [
          'name',
          'network',
          'ports',
          'payload',
          'out_range',
        ]),
        E(
          'ol',
          { class: 'fkp-desync__stages' },
          stages.map((stage, stageIndex) =>
            E('li', { class: 'fkp-desync__stage' }, [
              E(
                'h6',
                { class: 'fkp-desync__heading' },
                _('Stage %d').format(stageIndex + 1),
              ),
              ...fields(
                stage,
                stageSchema,
                `profiles[${index}].stages[${stageIndex}]`,
                (key, value, remove) =>
                  change((list) => {
                    const target = (list[index].stages as DesyncOptions[])[
                      stageIndex
                    ];
                    if (remove) delete target[key];
                    else target[key] = value;
                  }, key === 'kind'),
                ['kind', 'pos', 'blob', 'repeats'],
              ),
              desyncActions([
                button(
                  _('Move stage up'),
                  () =>
                    change((list) => {
                      const items = list[index].stages as DesyncOptions[];
                      [items[stageIndex - 1], items[stageIndex]] = [
                        items[stageIndex],
                        items[stageIndex - 1],
                      ];
                    }, true),
                  stageIndex === 0,
                ),
                button(
                  _('Remove stage'),
                  () =>
                    change(
                      (list) =>
                        (list[index].stages as DesyncOptions[]).splice(
                          stageIndex,
                          1,
                        ),
                      true,
                    ),
                  stages.length <= 1,
                ),
              ]),
            ]),
          ),
        ),
        desyncActions([
          button(
            _('Add stage'),
            () =>
              change((list) => {
                const items = list[index].stages as DesyncOptions[];
                if (profile.network === 'udp')
                  items.push({ kind: 'fake', blob: 'quic_initial' });
                else if (
                  items.some((item) =>
                    ['oob', 'disoob'].includes(String(item.kind)),
                  )
                )
                  items.unshift({ kind: 'tlsrec', pos: 'midsld' });
                else {
                  const terminal = items.findIndex(
                    (item) => item.kind === 'split',
                  );
                  items.splice(terminal < 0 ? items.length : terminal, 0, {
                    kind: 'fake',
                    blob: 'tls_google',
                    tcp_md5: true,
                  });
                }
              }, true),
            stages.length >= 16 ||
              (stages.length > 1 &&
                stages.some((item) =>
                  ['oob', 'disoob'].includes(String(item.kind)),
                )),
          ),
          button(
            _('Move profile up'),
            () =>
              change((list) => {
                [list[index - 1], list[index]] = [list[index], list[index - 1]];
              }, true),
            index === 0,
          ),
          button(_('Remove profile'), () =>
            change((list) => list.splice(index, 1), true),
          ),
        ]),
      ]);
      return card;
    });
    root.replaceChildren(
      ...(!profiles.length
        ? [
            E(
              'p',
              {},
              _(
                'No packet transformations. Add a profile to configure TCP or UDP.',
              ),
            ),
          ]
        : []),
      ...cards,
      desyncActions(
        ['tcp', 'udp'].map((network) =>
          button(
            network === 'tcp' ? _('Add TCP profile') : _('Add UDP profile'),
            () =>
              change(
                (list) =>
                  list.push({
                    network,
                    payload:
                      network === 'tcp'
                        ? ['tls_client_hello', 'http_req']
                        : ['quic_initial'],
                    stages: [
                      network === 'tcp'
                        ? { kind: 'split', pos: 'midsld' }
                        : { kind: 'fake', blob: 'quic_initial' },
                    ],
                  }),
                true,
              ),
            profiles.length >= 32,
          ),
        ),
      ),
    );
  }
  return { root, sync };
}
