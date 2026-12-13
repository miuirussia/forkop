// The installed core describes its strategy fields, presets and portable bounds.
export type DesyncOptions = Record<string, unknown>;
export interface StrategySchema {
  type?: string;
  enum?: unknown[];
  minimum?: number;
  maximum?: number;
  minItems?: number;
  maxItems?: number;
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  $ref?: string;
  $defs?: Record<string, StrategySchema>;
  properties?: Record<string, StrategySchema>;
  required?: string[];
  additionalProperties?: boolean | StrategySchema;
  items?: StrategySchema;
  const?: unknown;
  anyOf?: StrategySchema[];
  oneOf?: StrategySchema[];
  allOf?: StrategySchema[];
}
export interface DesyncPreset {
  name: string;
  title: string;
  family?: number;
  options: DesyncOptions;
}
export interface DesyncCapabilities {
  supported: boolean;
  reason?: string;
  editor_version?: number;
  payloads?: string[];
  blobs?: string[];
  control_actions?: string[];
  stage_parameters?: Record<string, string[]>;
  modes?: string[];
  presets?: string[];
  protocols?: string[];
  probe_modes?: string[];
  probe_limits?: { candidates: number; repetitions: number };
  probe_presets?: Record<string, string[]>;
  parameters?: string[];
  unsupported?: Record<string, string>;
  platform?: string;
  requirements?: Record<string, string>;
  unsupported_modes?: Record<string, string>;
  schema?: StrategySchema;
  preset_descriptions?: DesyncPreset[];
}
export function object(value: unknown): value is DesyncOptions {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
function fail(key: string, reason: string): never {
  throw new Error(`${key}: ${reason}`);
}
export function resolveSchema(
  node: StrategySchema,
  root: StrategySchema,
  depth = 0,
): StrategySchema {
  if (!node || typeof node !== 'object' || Array.isArray(node))
    throw new Error(_('Invalid strategy schema'));
  if (!node.$ref) return node;
  const match = /^#\/\$defs\/([A-Za-z0-9_.-]+)$/.exec(node.$ref);
  const target = match && root.$defs?.[match[1]];
  if (!target || depth > 32) throw new Error(_('Invalid strategy schema'));
  return resolveSchema(target, root, depth + 1);
}
function checkSchema(
  value: unknown,
  node: StrategySchema,
  root: StrategySchema,
  path: string,
  incomplete: boolean,
  depth = 0,
) {
  if (depth > 32) fail(path, _('Strategy is too deeply nested'));
  node = resolveSchema(node, root);
  if (!incomplete && 'const' in node && value !== node.const)
    fail(path, _('Unsupported value'));
  for (const child of node.allOf || [])
    checkSchema(value, child, root, path, incomplete, depth + 1);
  const variants = node.anyOf || node.oneOf;
  if (variants) {
    const matches = variants.filter((child) => {
      try {
        checkSchema(value, child, root, path, incomplete, depth + 1);
        return true;
      } catch {
        return false;
      }
    }).length;
    if (!matches || (!incomplete && node.oneOf && matches !== 1))
      fail(path, _('Invalid value'));
  }
  const kind = Array.isArray(value)
    ? 'array'
    : value === null
      ? 'null'
      : typeof value;
  if (
    node.type &&
    !(
      node.type === kind ||
      (node.type === 'integer' &&
        typeof value === 'number' &&
        Number.isInteger(value))
    )
  )
    fail(path, _('Expected %s').format(node.type));
  if (typeof value === 'string') {
    if (path !== 'strategy.strategy' && /[\r\n\0]/.test(value))
      fail(path, _('Expected a single-line string'));
    if (node.pattern && !new RegExp(node.pattern).test(value))
      fail(path, _('Invalid value'));
  }
  if (object(value)) {
    for (const key of node.required || [])
      if (!(key in value)) fail(`${path}.${key}`, _('Required value'));
    for (const [key, entry] of Object.entries(value)) {
      const child =
        node.properties &&
        Object.prototype.hasOwnProperty.call(node.properties, key)
          ? node.properties[key]
          : undefined;
      if (child)
        checkSchema(
          entry,
          child,
          root,
          `${path}.${key}`,
          incomplete,
          depth + 1,
        );
      else if (node.additionalProperties === false)
        fail(key, _('Unknown desync parameter'));
      else if (object(node.additionalProperties))
        checkSchema(
          entry,
          node.additionalProperties,
          root,
          `${path}.${key}`,
          incomplete,
          depth + 1,
        );
    }
  }
  if (Array.isArray(value) && node.items)
    value.forEach((entry, i) =>
      checkSchema(
        entry,
        node.items!,
        root,
        `${path}[${i}]`,
        incomplete,
        depth + 1,
      ),
    );
  if (!incomplete) {
    if (node.enum && !node.enum.includes(value))
      fail(path, _('Unsupported value'));
    if (
      typeof value === 'number' &&
      ((node.minimum !== undefined && value < node.minimum) ||
        (node.maximum !== undefined && value > node.maximum))
    )
      fail(path, _('Value is outside the supported range'));
    const length =
      typeof value === 'string' || Array.isArray(value)
        ? value.length
        : undefined;
    const minimum = Array.isArray(value) ? node.minItems : node.minLength;
    const maximum = Array.isArray(value) ? node.maxItems : node.maxLength;
    if (
      length !== undefined &&
      ((minimum !== undefined && length < minimum) ||
        (maximum !== undefined && length > maximum))
    )
      fail(path, _('Value is outside the supported range'));
  }
}
function fields(
  options: DesyncOptions,
  capabilities?: DesyncCapabilities,
  incomplete = false,
) {
  if (capabilities?.schema)
    checkSchema(
      capabilities.editor_version === 2 && typeof options.strategy === 'string'
        ? Object.fromEntries(
            Object.entries(options).filter(([key]) => key !== 'strategy'),
          )
        : options,
      capabilities.schema,
      capabilities.schema,
      'strategy',
      incomplete,
    );
}

// Keep core syntax opaque. Only the installed core expands strategy strings;
// synchronous editing/validation handles the surrounding JSON and explicit fields.
export function importDesync(
  text: string,
  capabilities?: DesyncCapabilities,
): DesyncOptions {
  if (text.length > 32768) throw new Error(_('Strategy exceeds 32 KiB'));
  const trimmed = text.trim();
  const value: unknown = !trimmed
    ? {}
    : /^[{[]/.test(trimmed)
      ? JSON.parse(trimmed)
      : { strategy: text };
  if (!object(value)) fail(_('Strategy'), _('Expected a JSON object'));
  fields(value, capabilities, true);
  return value;
}
export function loadDesync(
  options: string,
  capabilities?: DesyncCapabilities,
): DesyncOptions {
  return importDesync(options || '{}', capabilities);
}
export function exportDesync(options: DesyncOptions): string {
  return Object.entries(options)
    .map(([key, value]) => `${key}=${JSON.stringify(value)}`)
    .join(' ');
}
export function customDesync(effective: DesyncOptions): DesyncOptions {
  // Only freeze a complete strategy normalized by the core, including overrides.
  const fixed: DesyncOptions = {
    ...structuredClone(effective),
    preset: 'custom',
    auto_tune: false,
  };
  delete fixed.adaptive;
  delete fixed.fallback;
  delete fixed.strategy;
  if (Array.isArray(fixed.profiles)) delete fixed.preset;
  return fixed;
}
export function validateDesync(
  options: DesyncOptions,
  capabilities?: DesyncCapabilities,
): true | string {
  try {
    if (capabilities && !capabilities.supported)
      throw new Error(
        capabilities.reason || _('The installed core does not support Desync'),
      );
    if (!object(options)) throw new Error(_('Expected a JSON object'));
    if (JSON.stringify(options).length > 32768)
      throw new Error(_('Strategy exceeds 32 KiB'));
    fields(options, capabilities);
    if (options.fallback && options.auto_tune === false)
      fail('fallback', _('Fallback requires automatic strategy selection'));
    for (const key of Object.keys(options))
      if (capabilities?.unsupported?.[key])
        fail(key, capabilities.unsupported[key]);
    const defaults = capabilities?.preset_descriptions?.find(
      (entry) => entry.name === options.preset,
    )?.options;
    const mode = String(options.mode ?? defaults?.mode ?? '');
    if (capabilities?.unsupported_modes?.[mode])
      fail('mode', capabilities.unsupported_modes[mode]);
    return true;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}
