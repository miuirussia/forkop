import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './paths.js';

export const desyncCapabilities = JSON.parse(
  fs.readFileSync(
    path.join(ROOT, 'tests/fixtures/desync_capabilities.json'),
    'utf8',
  ),
);
export const desyncContract = JSON.parse(
  fs.readFileSync(
    path.join(ROOT, 'tests/fixtures/desync_extensions.json'),
    'utf8',
  ),
);

export const desyncEditor = JSON.parse(
  fs.readFileSync(path.join(ROOT, 'tests/fixtures/desync_editor.json'), 'utf8'),
);
export const desyncSupport = {
  ...desyncCapabilities,
  probe_limits: {
    candidates: desyncCapabilities.limits.max_candidates,
    repetitions: desyncCapabilities.limits.sweep_max_attempts,
  },
  parameters: Object.keys(desyncCapabilities.parameters),
  preset_descriptions: desyncEditor.presets,
};

export const desyncV2Capabilities = JSON.parse(
  fs.readFileSync(
    path.join(ROOT, 'tests/fixtures/desync_v2_capabilities.json'),
    'utf8',
  ),
);
export const desyncV2Editor = JSON.parse(
  fs.readFileSync(
    path.join(ROOT, 'tests/fixtures/desync_v2_editor.json'),
    'utf8',
  ),
);
export const desyncV2Support = {
  ...desyncV2Capabilities,
  parameters: Object.keys(desyncV2Capabilities.schema.properties),
  preset_descriptions: desyncV2Editor.presets,
};
