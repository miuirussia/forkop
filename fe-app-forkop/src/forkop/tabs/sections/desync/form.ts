import { required } from '../../../cbi/required';
import { FORKOP_UCI_PACKAGE } from '../../../../constants';
import { desyncApi } from './api';
import { importDesync, loadDesync, validateDesync } from './model';
import type { DesyncCapabilities, DesyncOptions } from './model';
import { subscriptionDownloadTargetChoices } from '../references';
import {
  getDesyncEditorRevision,
  renderDesyncEditor,
  validateDesyncEditor,
} from './widget';

function fallbackSectionTags(sectionId: string) {
  return subscriptionDownloadTargetChoices(sectionId).map(
    (choice) => choice.label.trim() || choice.value,
  );
}

function fallbackProblem(options: DesyncOptions, sectionId: string) {
  return !options.fallback ||
    fallbackSectionTags(sectionId).some((tag) => tag === options.fallback)
    ? true
    : _('Select an enabled fallback section other than this section');
}

export function addDesyncOptions(section: CBISection) {
  let capabilities: Promise<DesyncCapabilities> | undefined;
  const support = new Map<string, DesyncCapabilities>();
  const option = section.taboption(
    'settings',
    form.TextValue,
    'desync_options',
    _('Desync'),
    _(
      'Presets provide defaults; explicit options override them. Custom disables Adaptive. Normal section conditions, DNS and global QUIC blocking still apply.',
    ),
  );
  option.modalonly = true;
  option.retain = true;
  option.rows = 8;
  option.depends('action', 'desync');
  option.load = async function (sectionId: string) {
    // Probe even if a section starts with another action: switching to Desync must be validated.
    let requested: Promise<DesyncCapabilities> | undefined;
    try {
      requested = capabilities ||= desyncApi.capabilities();
      const result = await requested;
      support.set(sectionId, result);
      if (!result.supported && capabilities === requested)
        capabilities = undefined;
    } catch (reason) {
      if (capabilities === requested) capabilities = undefined;
      support.set(sectionId, {
        supported: false,
        reason: _('Cannot verify Desync support: %s').format(
          reason instanceof Error ? reason.message : String(reason),
        ),
      });
    }
    const saved = String(
      uci.get(FORKOP_UCI_PACKAGE, sectionId, 'desync_options') || '{}',
    );
    try {
      let options = loadDesync(saved, support.get(sectionId));
      if (options.strategy !== undefined && support.get(sectionId)?.supported)
        options = await desyncApi.import(saved);
      return JSON.stringify(options, null, 2);
    } catch {
      return saved;
    }
  };
  option.validate = required(function (sectionId: string, value: string) {
    try {
      const draft = validateDesyncEditor(this.getUIElement?.(sectionId)?.node);
      if (draft !== true) return draft;
      const options = importDesync(value, support.get(sectionId));
      const valid = validateDesync(
        options,
        support.get(sectionId) || {
          supported: false,
          reason: _('Desync support has not been verified'),
        },
      );
      return valid === true ? fallbackProblem(options, sectionId) : valid;
    } catch (reason) {
      return reason instanceof Error ? reason.message : String(reason);
    }
  });
  option.write = async function (sectionId: string, value: unknown) {
    const node = this.getUIElement?.(sectionId)?.node;
    const revision = getDesyncEditorRevision(node);
    const draft = validateDesyncEditor(node);
    if (draft !== true) throw new Error(draft);
    const options = importDesync(String(value || '{}'), support.get(sectionId));
    const valid = validateDesync(options, support.get(sectionId));
    if (valid !== true) throw new Error(valid);
    const fallback = fallbackProblem(options, sectionId);
    if (fallback !== true) throw new Error(fallback);
    await desyncApi.validate(options);
    // Reject stale saves so LuCI keeps the newer draft open and UCI unchanged.
    if (
      this.getUIElement?.(sectionId)?.node !== node ||
      getDesyncEditorRevision(node) !== revision
    )
      throw new Error(_('Strategy changed during validation. Save again.'));
    uci.set(
      FORKOP_UCI_PACKAGE,
      sectionId,
      'desync_options',
      JSON.stringify(options),
    );
  };
  // Hidden action changes must keep existing strategies.
  option.remove = function () {};
  const baseRender = option.renderWidget;
  option.renderWidget = async function (sectionId, index, value) {
    const sourceNode = await baseRender.call(this, sectionId, index, value);
    const source =
      (sourceNode as HTMLElement).tagName === 'TEXTAREA'
        ? (sourceNode as HTMLTextAreaElement)
        : (sourceNode as HTMLElement).querySelector('textarea');
    if (!source) return sourceNode;
    return renderDesyncEditor(
      sourceNode,
      source,
      sectionId,
      support.get(sectionId) || { supported: false },
      support.get(sectionId)?.schema?.properties?.fallback
        ? fallbackSectionTags(sectionId)
        : [],
    );
  };
}
