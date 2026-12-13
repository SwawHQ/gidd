import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import { skillPath } from '../../../shared/paths.mjs';
import { toolsRoot } from '../../../shared/storage.mjs';
import { check } from '../shared/result.mjs';

export const id = 'tool.forwarding_runtime';

export async function run(context) {
  // Bun can run doctor, but gidd.cmd forwards tools through the prepared Node launcher.
  try {
    if (!lstatSync(join(toolsRoot(), 'node.link.cmd'), { throwIfNoEntry: false }))
      return check(id, 'missing', 'node_launcher_missing');
  } catch { return check(id, 'invalid', 'node_launcher_invalid'); }

  const shell = join(process.env.SystemRoot || 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe');
  const probe = await context.execute(shell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
    '-File', skillPath('scripts.powershell/tool-runtime.ps1'), '-CheckNode'], { timeoutMs: 15000 });
  if (probe.ok) {
    if (probe.text === 'ready') return check(id, 'ready', undefined, { name: 'node' });
    if (probe.text === 'invalid') return check(id, 'invalid', 'node_launcher_invalid');
    if (probe.text === 'nonlocal') return check(id, 'unsupported', 'forwarding_path_unsupported');
  }
  return check(id, 'failed', 'forwarding_probe_failed');
}
