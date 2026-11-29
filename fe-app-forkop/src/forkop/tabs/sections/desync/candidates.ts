import type { DesyncCapabilities, DesyncOptions } from './model';

export function probeCandidateLimit(capabilities: DesyncCapabilities) {
  return Math.max(1, Math.min(32, capabilities.probe_limits?.candidates ?? 8));
}

export function probeTransportEligible(
  options: DesyncOptions,
  protocol: string,
) {
  if (protocol === 'quic')
    return (
      ['auto', 'quic'].includes(String(options.udp_mode)) &&
      options.quic_desync !== false
    );
  return options.mode !== 'none' || (protocol === 'http' && !!options.http_mod);
}

export function probeCandidatePresets(
  capabilities: DesyncCapabilities,
  protocol: string,
  target: string,
  extended = false,
) {
  const kind =
    protocol === 'http' && target.startsWith('http:') ? 'http_plain' : protocol;
  const names = new Set(capabilities.probe_presets?.[kind] || []);
  if (extended) {
    const families = new Set<number>();
    for (const entry of capabilities.preset_descriptions || []) {
      if (['auto', 'custom'].includes(entry.name)) continue;
      if (capabilities.unsupported_modes?.[String(entry.options.mode)])
        continue;
      if (!probeTransportEligible(entry.options, protocol)) continue;
      if (
        kind === 'http_plain' &&
        (entry.options.mode === 'tlsrec' || entry.options.tlsrec_first === true)
      )
        continue;
      if (entry.family !== undefined) {
        if (families.has(entry.family)) continue;
        families.add(entry.family);
      }
      names.add(entry.name);
    }
  }
  return [...names].slice(0, probeCandidateLimit(capabilities));
}
