import { E } from '../../../../helpers/element';
import { desyncActions, desyncField, desyncPanel } from './ui';
import type { DesyncCapabilities } from './model';
import { probeCandidateLimit, probeTransportEligible } from './candidates';

// Render only a page of the core catalogue; filtering never changes candidates
// already selected on another page or in another family.
export function renderProbeCatalogue(
  capabilities: DesyncCapabilities,
  protocol: HTMLSelectElement,
  apply: (presets: string[]) => void,
) {
  const limit = probeCandidateLimit(capabilities);
  const entries = (capabilities.preset_descriptions || []).filter(
    (entry) =>
      !['auto', 'custom'].includes(entry.name) &&
      !capabilities.unsupported_modes?.[String(entry.options.mode)],
  );
  const selected = new Set<string>();
  const search = E('input', { type: 'search', class: 'cbi-input-text' });
  const family = E('select', { class: 'cbi-input-select' }, [
    E('option', { value: '' }, _('All profile families')),
    E('option', { value: 'selected' }, _('Selected profiles')),
    E('option', { value: 'base' }, _('Built-in profiles')),
    ...[
      ...new Set(
        entries
          .map((entry) => entry.family)
          .filter((value) => value !== undefined),
      ),
    ].map((value) =>
      E(
        'option',
        { value: String(value) },
        _('Profile family %s').format(String(value)),
      ),
    ),
  ]);
  const count = E('p', { role: 'status', 'aria-live': 'polite' });
  const list = E('div', { class: 'fkp-desync__catalogue' });
  let shown = 30;
  const more = E(
    'button',
    {
      type: 'button',
      class: 'btn cbi-button',
      click: () => {
        shown += 30;
        render();
      },
    },
    _('Show more profiles'),
  );
  const use = E(
    'button',
    {
      type: 'button',
      class: 'btn cbi-button',
      click: () => apply([...selected]),
    },
    _('Use selected profiles'),
  );
  const clear = E(
    'button',
    {
      type: 'button',
      class: 'btn cbi-button',
      click: () => {
        selected.clear();
        render();
      },
    },
    _('Clear selection'),
  );
  function render() {
    const eligible = entries.filter((entry) =>
      probeTransportEligible(entry.options, protocol.value),
    );
    const names = new Set(eligible.map((entry) => entry.name));
    for (const name of selected) if (!names.has(name)) selected.delete(name);
    const query = search.value.trim().toLowerCase();
    const matches = eligible.filter(
      (entry) =>
        (!query ||
          `${entry.name} ${entry.title}`.toLowerCase().includes(query)) &&
        (!family.value ||
          (family.value === 'selected'
            ? selected.has(entry.name)
            : family.value === 'base'
              ? entry.family === undefined
              : String(entry.family) === family.value)),
    );
    count.textContent = _('%d selected of %d; %d matching profiles').format(
      selected.size,
      limit,
      matches.length,
    );
    list.replaceChildren(
      ...matches.slice(0, shown).map((entry) => {
        const input = E('input', {
          type: 'checkbox',
          value: entry.name,
          'aria-label': entry.name,
        });
        input.checked = selected.has(entry.name);
        input.disabled = !input.checked && selected.size >= limit;
        input.addEventListener('change', () => {
          if (input.checked && selected.size < limit) selected.add(entry.name);
          else selected.delete(entry.name);
          // Keep focus on the checkbox while refreshing limits and counts.
          count.textContent = _(
            '%d selected of %d; %d matching profiles',
          ).format(selected.size, limit, matches.length);
          for (const node of list.querySelectorAll<HTMLInputElement>('input'))
            node.disabled = !node.checked && selected.size >= limit;
          use.disabled = selected.size === 0;
          clear.disabled = selected.size === 0;
          if (family.value === 'selected') render();
        });
        return E(
          'label',
          { class: 'fkp-desync__catalogue-row', title: entry.title },
          [
            input,
            E('span', {}, [
              E('strong', {}, entry.name),
              E('small', {}, entry.title),
            ]),
          ],
        );
      }),
    );
    more.hidden = matches.length <= shown;
    use.disabled = selected.size === 0;
    clear.disabled = selected.size === 0;
  }
  for (const input of [search, family])
    input.addEventListener(input === search ? 'input' : 'change', () => {
      shown = 30;
      render();
    });
  protocol.addEventListener('change', () => {
    shown = 30;
    render();
  });
  render();
  return desyncPanel(_('Choose candidates from the catalogue'), [
    E('div', { class: 'fkp-desync__fields' }, [
      desyncField(_('Search candidate profiles'), search),
      desyncField(_('Profile family'), family),
    ]),
    count,
    list,
    desyncActions([more, clear, use]),
  ]);
}
