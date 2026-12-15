import { windowsExitCodes } from '../../../shared/attached-process.mjs';
import { check } from '../shared/result.mjs';

export const id = 'tool.forwarding_runtime';

export async function run() {
  // Node preserves Windows exit codes natively. Probe Bun against our own process
  // without executing a launcher or looking up another runtime.
  const name = process.versions.bun ? 'bun' : 'node';
  try {
    const windows = await windowsExitCodes();
    if (windows) windows.observe(process.pid)();
    return check(id, 'ready', undefined, { name });
  } catch { return check(id, 'failed', 'forwarding_runtime_unavailable', { name }); }
}
