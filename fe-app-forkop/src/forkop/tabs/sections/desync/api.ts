import type { DesyncDiagnostics } from './diagnostics';
import { callUbus } from '../../../../helpers/callUbus';
import type { DesyncCapabilities, DesyncOptions } from './model';
import {
  customDesync,
  object,
  type StrategySchema,
  type DesyncPreset,
} from './model';

type Reply<T> = T & { success: boolean; message?: string };
type CapabilityMatrix = Record<
  string,
  { supported: boolean; requirements: string }
>;
interface CoreDesyncCapabilities {
  schema: StrategySchema;
  editor_version: number;
  capability: string;
  version: number;
  supported: boolean;
  platform: string;
  active_api: string;
  limits: { attempts: number; max_bytes: number; timeout: string };
  modes?: string[];
  presets: string[];
  protocols: string[];
  probe_modes?: string[];
  parameters?: CapabilityMatrix;
  mode_support?: CapabilityMatrix;
}

function names(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every((name) => typeof name === 'string' && name !== '') &&
    new Set(value).size === value.length
  );
}
function matrix(value: unknown, expected: string[]) {
  return (
    object(value) &&
    expected.every((name) => {
      const entry = value[name];
      return (
        object(entry) &&
        typeof entry.supported === 'boolean' &&
        typeof entry.requirements === 'string'
      );
    })
  );
}
function currentCapabilities(core?: CoreDesyncCapabilities) {
  if (
    object(core) &&
    core.capability === 'forkop-desync-v2' &&
    core.version === 2 &&
    core.editor_version === 2 &&
    core.supported === true &&
    typeof core.platform === 'string' &&
    /^[a-z0-9]+$/.test(core.platform) &&
    core.active_api === '/desync' &&
    names(core.presets) &&
    names(core.protocols) &&
    object(core.schema) &&
    core.schema.type === 'object' &&
    object(core.schema.properties) &&
    core.schema.properties.profiles &&
    core.schema.additionalProperties === false
  )
    return true;
  return (
    object(core) &&
    core.capability === 'forkop-desync-v1' &&
    core.version === 1 &&
    core.editor_version === 1 &&
    core.supported === true &&
    typeof core.platform === 'string' &&
    /^[a-z0-9]+$/.test(core.platform) &&
    core.active_api === '/desync' &&
    names(core.modes) &&
    names(core.presets) &&
    names(core.protocols) &&
    (core.probe_modes === undefined || names(core.probe_modes)) &&
    object(core.schema) &&
    core.schema.type === 'object' &&
    object(core.schema.properties) &&
    Object.keys(core.schema.properties).length > 0 &&
    core.schema.additionalProperties === false &&
    matrix(core.parameters, Object.keys(core.schema.properties)) &&
    matrix(core.mode_support, core.modes)
  );
}
export interface DesyncResult {
  options: DesyncOptions;
  success: boolean;
  protocol?: string;
  candidate?: number;
  tls_version?: number;
  verified?: boolean;
  verification?: string;
  latency_ms?: number;
  stability?: number;
  throughput_bps?: number;
  tls?: boolean;
  http?: boolean;
  quic?: boolean;
  error?: string;
  error_kind?: string;
  stage?: string;
  selected_strategy?: string;
  server_name?: string;
  http_host?: string;
  redirect_url?: string;
  baseline?: boolean;
  selected?: boolean;
}
export interface DesyncJob {
  id: string;
  state: 'running' | 'completed' | 'cancelled' | 'failed';
  results: DesyncResult[];
  completed?: number;
  total?: number;
  error?: string;
  probe_mode?: 'single' | 'adaptive' | 'sweep';
  selected?: string;
  improved_over_direct?: boolean;
  resolved_address?: string;
}
export interface TuneRequest {
  section: string;
  target: string;
  protocol: string;
  probe_mode?: 'single' | 'adaptive' | 'sweep';
  sni?: string;
  http_host?: string;
  candidates: DesyncOptions[];
  timeout: number;
  repetitions: number;
  max_duration: number;
  max_bytes: number;
  verify_bytes?: number;
}
// Mutations are never retried: a lost answer may already have started or cancelled a job.
export async function desyncRequest<T>(
  method: string,
  payload: object = {},
): Promise<T> {
  const response = await callUbus<Reply<T>>({
    object: 'forkop',
    method,
    params: { payload: JSON.stringify(payload) },
    timeoutMs: 15000,
    retryUnavailable: false,
  });
  if (!response.success) throw new Error(response.message);
  if (!response.data.success)
    throw new Error(response.data.message || _('Desync request failed'));
  return response.data;
}
export const desyncApi = {
  capabilities: async (): Promise<DesyncCapabilities> => {
    const reply = await desyncRequest<{
      available: boolean;
      reason?: string;
      capabilities?: CoreDesyncCapabilities;
      editor?: { version: number; presets: DesyncPreset[] };
      limits?: { candidates: number; repetitions: number };
    }>('desync_capabilities');
    const core = reply.capabilities;
    if (
      !reply.available ||
      !core ||
      !currentCapabilities(core) ||
      reply.editor?.version !== core.editor_version ||
      !Array.isArray(reply.editor.presets)
    )
      return {
        supported: false,
        reason: reply.reason || _('The installed core does not support Desync'),
      };
    const matrix = core.parameters || {};
    const unsupported = Object.fromEntries(
      Object.entries(matrix)
        .filter(([, value]) => value.supported === false)
        .map(([key, value]) => [
          key,
          value.requirements || _('Unsupported by the installed core'),
        ]),
    );
    const requirements = Object.fromEntries(
      Object.entries(matrix)
        .filter(([, value]) => value.requirements)
        .map(([key, value]) => [key, value.requirements!]),
    );
    const unsupportedModes = Object.fromEntries(
      Object.entries(core.mode_support || {})
        .filter(([, value]) => value.supported === false)
        .map(([key, value]) => [
          key,
          value.requirements || _('Unsupported by the installed core'),
        ]),
    );
    return {
      ...core,
      probe_limits: reply.limits,
      parameters: Object.keys(core.schema.properties || {}),
      preset_descriptions: reply.editor!.presets,
      unsupported,
      requirements,
      unsupported_modes: unsupportedModes,
      supported: true,
    };
  },
  import: async (source: string): Promise<DesyncOptions> => {
    if (source.length > 32768) throw new Error(_('Strategy exceeds 32 KiB'));
    const reply = await desyncRequest<{ strategy: DesyncOptions }>(
      'desync_validate',
      { source },
    );
    return reply.strategy;
  },
  validate: async (options: DesyncOptions) => {
    const reply = await desyncRequest<{ options: DesyncOptions }>(
      'desync_validate',
      { options },
    );
    return reply.options;
  },
  custom: async (options: DesyncOptions): Promise<DesyncOptions> =>
    customDesync(await desyncApi.validate(options)),
  diagnostics: async (section: string) => {
    const response = await desyncRequest<{ diagnostics: DesyncDiagnostics }>(
      'desync_diagnostics',
      { section },
    );
    return response.diagnostics;
  },
  control: (
    section: string,
    action: string,
    network: string,
    host: string,
    strategy = '',
  ) =>
    desyncRequest('desync_control', {
      section,
      action,
      network,
      host,
      strategy,
    }),
  clear: (section: string) => desyncRequest('desync_clear_cache', { section }),
  start: (request: TuneRequest) =>
    desyncRequest<DesyncJob>('desync_tune_start', request),
  progress: (id: string) =>
    desyncRequest<DesyncJob>('desync_tune_progress', { id }),
  cancel: (id: string) =>
    desyncRequest<DesyncJob>('desync_tune_cancel', { id }),
};
