import { FORKOP_UCI_PACKAGE } from '../../../constants';
import {
  DEFAULT_SPEED_TEST_URL,
  SPEED_TEST_URL_OPTIONS,
} from '../../../constants';
import { validateUrlField } from '../../../validators/validateUrl';
import {
  childItemNameCheck,
  isExistingChildItem,
  parentSectionIdForItem,
} from '../../cbi/childItems';
import { childPendingSettingsStore } from '../../cbi/itemSettings';
import {
  addDynamicListItem,
  updateDynamicListItemLabel,
} from '../../cbi/listItems';
import { normalizeDynamicListItems } from '../../cbi/listValues';
import { showChildItemSettingsModal } from '../../cbi/modal';
import { message } from '../../../validators/messages';
import { addGroupHealthCheckTailOptions } from './healthCheck';
import {
  addServerFilterOptions,
  groupServerFilterDescriptions,
} from './serverFilters';
import {
  nextSectionChildName,
  validateSectionChildListName,
} from './outboundNames';
import { optionMapValue } from './subscriptions/model';
import {
  singBoxDurationNanoseconds,
  validateRequiredSingBoxDuration,
} from '../../../validators/validateSingBoxDuration';

function validateSpeedTestTolerance(value: unknown) {
  const normalized = `${value ?? ''}`.trim();
  if (!normalized) {
    return message.required();
  }
  return /^[0-9]+$/.test(normalized) && Number(normalized) <= 100
    ? true
    : message.wholeNumber(0, 100);
}

function speedTestSettingsKeys() {
  return [
    'name',
    'check_interval',
    'probe_timeout',
    'probe_concurrency',
    'max_bytes',
    'max_total_bytes',
    'tolerance',
    'testing_url',
    'idle_timeout',
    'interrupt_exist_connections',
    'server_filter_mode',
    'include_outbounds',
    'include_regex',
    'exclude_outbounds',
    'exclude_types',
    'exclude_regex',
  ];
}

export function speedTestChildDefaults() {
  return {
    check_interval: '15m',
    tolerance: '20',
    testing_url: DEFAULT_SPEED_TEST_URL,
    probe_timeout: '10s',
    probe_concurrency: '1',
    max_bytes: '4194304',
    max_total_bytes: '0',
    idle_timeout: '30m',
    interrupt_exist_connections: '0',
    server_filter_mode: 'all',
  };
}

function defaultSpeedTestSettings(name: string) {
  return { name: `${name || ''}`, ...speedTestChildDefaults() };
}

function addSpeedTestItemOptions(
  itemSection: CBISection,
  options: Partial<ChildItemDialogContext> = {},
) {
  const parentSectionForItem =
    typeof options.parentSectionId === 'function'
      ? options.parentSectionId
      : parentSectionIdForItem;

  let o = itemSection.option(form.Value, 'name', _('Group name'));
  o.load = function (itemId: string) {
    return optionMapValue(this, itemId, 'name') || '';
  };
  o.validate = childItemNameCheck(options);

  o = itemSection.option(
    form.Value,
    'testing_url',
    _('Download URL'),
    _('Downloads through each server to measure its speed'),
  );
  o.default = DEFAULT_SPEED_TEST_URL;
  SPEED_TEST_URL_OPTIONS.forEach(({ url, label }) =>
    o.value(url, `${label} (${url})`),
  );
  o.validate = function (_itemId: string, value: unknown) {
    return validateUrlField(value);
  };

  o = itemSection.option(
    form.Value,
    'check_interval',
    _('Check interval'),
    _('How often every server of the group is checked'),
  );
  o.default = '15m';
  o.validate = function (_itemId: string, value: unknown) {
    const valid = validateRequiredSingBoxDuration(value);
    if (valid !== true) return valid;
    return (singBoxDurationNanoseconds(value) ?? 0) >= 30e9
      ? true
      : _('Use an interval of at least 30 seconds');
  };

  o = itemSection.option(
    form.Value,
    'probe_timeout',
    _('Check timeout'),
    _('Maximum time to check one server'),
  );
  o.default = '10s';
  o.validate = function (_itemId: string, value: unknown) {
    const nanoseconds = singBoxDurationNanoseconds(value);
    return nanoseconds != null && nanoseconds >= 1 && nanoseconds <= 60e9
      ? true
      : _('Use a positive duration up to 1 minute');
  };

  o = itemSection.option(
    form.Value,
    'probe_concurrency',
    _('Parallel checks'),
    _(
      'Maximum simultaneous server downloads. Parallel checks share bandwidth and may affect measured speeds',
    ),
  );
  o.default = '1';
  o.validate = function (_itemId: string, value: unknown) {
    const normalized = `${value ?? ''}`.trim();
    if (!normalized) return message.required();
    const count = Number(normalized);
    return /^[0-9]+$/.test(normalized) && count >= 1 && count <= 64
      ? true
      : message.wholeNumber(1, 64);
  };

  o = itemSection.option(
    form.Value,
    'max_bytes',
    _('Download size (bytes)'),
    _('Maximum bytes downloaded through one server per round'),
  );
  o.default = '4194304';
  o.value('262144', '256 KiB');
  o.value('1048576', '1 MiB');
  o.value('4194304', '4 MiB');
  o.validate = function (_itemId: string, value: unknown) {
    const normalized = `${value ?? ''}`.trim();
    if (!normalized) return message.required();
    const count = Number(normalized);
    return /^[0-9]+$/.test(normalized) && count >= 16384 && count <= 4194304
      ? true
      : message.wholeNumber(16384, 4194304);
  };

  o = itemSection.option(
    form.Value,
    'max_total_bytes',
    _('Maximum traffic per round (bytes)'),
    _(
      'Total download budget shared equally between servers, excluding protocol overhead. 0 disables the additional limit. If the budget cannot cover 16 KiB per server, servers are checked in rotating batches',
    ),
  );
  o.default = '0';
  o.value('0', _('Unlimited'));
  o.value('4194304', '4 MiB');
  o.value('16777216', '16 MiB');
  o.value('67108864', '64 MiB');
  o.validate = function (_itemId: string, value: unknown) {
    const normalized = `${value ?? ''}`.trim();
    if (!normalized) return message.required();
    const count = Number(normalized);
    const valid =
      /^[0-9]+$/.test(normalized) &&
      Number.isSafeInteger(count) &&
      (count === 0 || count >= 16384);
    return valid
      ? true
      : _('Use 0 or a whole number of bytes of at least 16384');
  };

  o = itemSection.option(
    form.Value,
    'tolerance',
    _('Speed difference (%)'),
    _('Switch when another server is faster by more than this percentage'),
  );
  o.default = '20';
  o.validate = function (_itemId: string, value: unknown) {
    return validateSpeedTestTolerance(value);
  };

  addGroupHealthCheckTailOptions(itemSection, '30m', 'check_interval');

  addServerFilterOptions(itemSection, parentSectionForItem, {
    groupContext: true,
    modeLabel: _('Server filter'),
    modeDescription: _('Which servers end up in the group'),
    modes: [
      { value: 'all', label: _('All servers') },
      { value: 'exclude', label: _('All except selected') },
      { value: 'include', label: _('Only selected') },
    ],
    ...groupServerFilterDescriptions(),
  });
}

export function showSpeedTestSettingsModal(
  _section_id: string,
  itemValue: unknown,
  option: CBIOption,
  widget: CBIWidget,
  itemNode: Element | null,
  context: ChildItemModalContext = {},
) {
  const defaultName = context.adding
    ? nextSectionChildName(_section_id, 'SpeedTest')
    : '';
  return showChildItemSettingsModal(_section_id, itemValue, option, {
    typeName: 'speedtest',
    valueOption: 'name',
    keys: speedTestSettingsKeys(),
    itemNode,
    defaults: () => defaultSpeedTestSettings(defaultName),
    addOptions: addSpeedTestItemOptions,
    validateName: (value: unknown) =>
      validateSectionChildListName(
        _section_id,
        'speedtest',
        widget,
        itemNode,
        value,
      ),
    title: (name: string) => {
      const normalized = `${name || ''}`.trim();
      return !normalized || /^speedtest-[a-z0-9]+-\d+$/.test(normalized)
        ? _('SpeedTest settings')
        : _('SpeedTest: %s').format(normalized);
    },
    afterSave: (
      itemId: string,
      inputValue: unknown,
      settings: ChildSettings,
      existing: boolean,
    ) => {
      const displayName = `${settings.name || inputValue || ''}`.trim();

      if (existing) {
        updateDynamicListItemLabel(itemNode, displayName);
        return;
      }

      if (context.adding) {
        addDynamicListItem(widget, displayName, displayName);
      } else {
        updateDynamicListItemLabel(itemNode, displayName);
      }
    },
  });
}

export function validateSpeedTestItemsBeforeSave(
  section_id: string,
  values: unknown,
  option: CBIOption,
) {
  const store = childPendingSettingsStore(option, section_id);

  for (const value of normalizeDynamicListItems(values)) {
    const itemId = `${value || ''}`;
    let name = '';

    if (isExistingChildItem(section_id, itemId, 'speedtest')) {
      name = `${uci.get(FORKOP_UCI_PACKAGE, itemId, 'name') || ''}`;
    } else if (store[itemId]) {
      name = `${store[itemId].name || ''}`;
    }

    if (!`${name || ''}`.trim()) {
      return message.item(_('SpeedTest'), message.fixSettings());
    }
  }

  return true;
}
