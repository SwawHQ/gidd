import { isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isGitHubCloud } from './execution-env.mjs';

// A malformed GitHub remote must not bypass account and repository checks.
const isCloudHost = hostname => isGitHubCloud(hostname.toLowerCase().replace(/\.$/, ''));

export function gitTransport(url) {
  if (!url || /[\x00-\x1f\x7f]/.test(url)) return;
  // A colon before the first slash distinguishes scp-style addresses from paths.
  if (isAbsolute(url) || !/^[^/\\]*:/.test(url)) return 'path';
  if (/[?#]/.test(url)) return;
  const scp = /^(?:[a-z0-9._-]+@)?([a-z0-9.-]+):(?!\/\/).+/i.exec(url);
  if (scp && !url.includes('::')) return isCloudHost(scp[1]) ? undefined : 'ssh';
  if (!/^(?:https?|ssh|git|file):\/\//i.test(url)) return;
  try {
    const parsed = new URL(url);
    if (parsed.password || (parsed.username && parsed.protocol !== 'ssh:')) return;
    if (parsed.protocol === 'file:') return isAbsolute(fileURLToPath(parsed)) ? 'file' : undefined;
    if (!parsed.hostname || isCloudHost(parsed.hostname) || parsed.pathname === '/') return;
    return parsed.protocol.slice(0, -1);
  } catch { return; }
}
