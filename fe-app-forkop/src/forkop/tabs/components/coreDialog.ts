import { E } from '../../../helpers/element';
import type { Forkop } from '../../types';

export function renderCoreDialog(
  info: { sing_box_version: string; sing_box_variant: string },
  onInstall: (channel: Forkop.CoreChannel, variant: string) => void,
) {
  const channel = E('select', { class: 'cbi-input-select' }, [
    E('option', { value: 'stable' }, _('Stable')),
    E('option', { value: 'beta' }, _('Beta')),
  ]) as HTMLSelectElement;
  channel.value = /[~_-](alpha|beta|rc)\.?\d/.test(info.sing_box_version)
    ? 'beta'
    : 'stable';
  const variant = E(
    'select',
    { class: 'cbi-input-select' },
    ['base', 'full', 'tiny'].map((value) => E('option', { value }, value)),
  ) as HTMLSelectElement;
  variant.value = ['base', 'full', 'tiny'].includes(info.sing_box_variant)
    ? info.sing_box_variant
    : 'base';
  const field = (label: string, input: HTMLElement) =>
    E('p', {}, [
      E('label', { class: 'fkp_components-page__translation' }, [
        E('span', {}, label),
        input,
      ]),
    ]);
  return [
    E(
      'p',
      {},
      _('Installed version %s (%s)').format(
        info.sing_box_version,
        info.sing_box_variant,
      ),
    ),
    field(_('Release channel'), channel),
    field(_('Build'), variant),
    E(
      'p',
      {},
      _(
        'Beta is a preview release. Choosing stable can replace a newer beta. The service may stop briefly.',
      ),
    ),
    E('div', { class: 'button-row fkp-partial-modal__footer' }, [
      E(
        'button',
        {
          type: 'button',
          class: 'btn cbi-button',
          click: () => ui.hideModal(),
        },
        _('Cancel'),
      ),
      E(
        'button',
        {
          type: 'button',
          class: 'btn cbi-button cbi-button-apply',
          click: () => {
            ui.hideModal();
            onInstall(channel.value as Forkop.CoreChannel, variant.value);
          },
        },
        _('Install'),
      ),
    ]),
  ];
}
