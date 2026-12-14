import { existsSync, mkdirSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { atomicWrite, readJson } from './managed-storage.mjs';
import { plainPath } from './storage.mjs';
import { resolveLanguage } from './language.mjs';

import { activeTaskIds, pendingPublicationIds, taskId } from './task-directory.mjs';
import { pendingReplacements, prepareReplacement, newReplacementResult } from './task-replacements.mjs';

export function issueTemplate() {
  return readFileSync(new URL('../../references/contract/issue.md', import.meta.url));
}

const issueText = value => value.toString().replace(/^\uFEFF/, '').replaceAll('\r\n', '\n');

export function isIssueTemplate(text) {
  const normalize = value => issueText(value).trim();
  return text != null && normalize(text) === normalize(issueTemplate());
}

export function newLocalTask(storage, replaces) {
  const root = join(storage.path, 'tasks');
  const ids = activeTaskIds(storage);
  const pending = pendingReplacements(storage);
  const replacement = replaces === undefined ? undefined : prepareReplacement(root, replaces, ids, pending);
  if (replacement?.existing) return replacement.existing;
  const counter = join(root, 'last-id.json');
  const last = existsSync(counter) ? readJson(counter) : 0;
  if (!Number.isSafeInteger(last) || last < 0) throw new Error('draft_counter_invalid');
  const number = Math.max(last, Number(ids.at(-1) ?? 0), Number(pending.at(-1)?.task ?? 0),
    Number(pendingPublicationIds(storage).at(-1) ?? 0)) + 1;
  if (!Number.isSafeInteger(number)) throw new Error('draft_counter_invalid');
  const id = taskId(number), directory = join(root, replaces ? id + '-replaces-' + replaces + '-pending' : id);
  atomicWrite(counter, JSON.stringify(number));
  const staging = join(root, '.' + randomUUID());
  mkdirSync(staging);
  try {
    atomicWrite(join(staging, 'contract.toml'), '');
    atomicWrite(join(staging, 'issue.md'), issueTemplate());
    if (replacement) atomicWrite(join(staging, 'replacement.json'), JSON.stringify(replacement.metadata) + '\n');
    renameSync(staging, directory);
  } finally { if (existsSync(staging)) rmSync(staging, { recursive: true }); }
  if (replaces) return newReplacementResult(directory, id, replaces);
  const hint = resolveLanguage() === 'en'
    ? 'To exclude this contract from future task references, run gidd ' + id + '.ref exclude.'
    : '如不希望后续新任务参考本任务合同，运行 gidd ' + id + '.ref exclude。';
  return { task: id, directory, hint, next: 'gidd ' + id + '.steps', contract_path: join(directory, 'contract.toml'), issue_path: join(directory, 'issue.md') };
}

export function taskNotes(directory, text) {
  const file = join(directory, 'notes.json');
  plainPath(file);
  const notes = existsSync(file) ? readJson(file) : [];
  if (text !== undefined) {
    notes.push({ at: new Date().toISOString(), text });
    saveNotes(file, notes);
  }
  return notes;
}

function saveNotes(file, notes) {
  const json = JSON.stringify(notes) + '\n';
  if (Buffer.byteLength(json) > 1024 * 1024) throw new Error('task_notes_full');
  atomicWrite(file, json);
}

export const issueParts = text => text == null ? undefined : issueText(text).match(/^#[ \t]+([^\n]+)\n(?:\n)?([\s\S]*)$/);

export function issueDocument(directory) {
  const file = join(directory, 'issue.md');
  plainPath(file);
  let text;
  try { text = readFileSync(file, 'utf8'); } catch { throw new Error('issue_document_unreadable'); }
  const parts = issueParts(text);
  if (!parts || !parts[1].trim() || !parts[2].trim()) throw new Error('draft_issue_invalid');
  return { template: isIssueTemplate(text), title: parts[1], body: parts[2],
    hash: createHash('sha256').update(text).digest('hex') };
}
