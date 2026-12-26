import { validateWireGuardKey } from '../../../../helpers/wireguard';
import {
  coreHas,
  coreHasWarpMasque,
} from '../../../services/coreFeatures.service';

export function warpUsesMasque(settings: ChildSettings) {
  return settings.tunnel_type === 'warp' && settings.warp_protocol === 'masque';
}

export function validWarpPrivateKey(value: unknown, masque: boolean) {
  if (!masque) return validateWireGuardKey(`${value ?? ''}`);
  try {
    const bytes = atob(`${value ?? ''}`.trim());
    const scalar = Array.from(bytes.slice(7, 39), (byte) =>
      byte.charCodeAt(0).toString(16).padStart(2, '0'),
    ).join('');
    return (
      // SEC1: version 1, 32-byte scalar, named P-256 curve, uncompressed public key.
      bytes.length === 121 &&
      bytes.startsWith('\x30\x77\x02\x01\x01\x04\x20') &&
      bytes.slice(39, 57) === atob('oAoGCCqGSM49AwEHoUQDQgAE') &&
      scalar > '0'.repeat(64) &&
      scalar <
        'ffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551'
    );
  } catch {
    return false;
  }
}

export function warpMasqueSupport(version: unknown) {
  if (!coreHasWarpMasque())
    return _('Update sing-box-forkop to use WARP MASQUE');
  if (`${version || '3'}` !== '2' && !coreHas('quic'))
    return _('WARP MASQUE over HTTP/3 requires QUIC support');
  return true;
}
