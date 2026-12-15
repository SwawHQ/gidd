import { readFileSync } from 'node:fs';
import { skillPath } from '../shared/paths.mjs';
import { resolveLanguage } from '../shared/language.mjs';

export function printHelp(requestedLanguage, repository) {
  const language = resolveLanguage(requestedLanguage, 'unsupported_help_language', repository);
  const markdown = readFileSync(skillPath('references/gidd.help.' + language + '.md'), 'utf8');
  const block = /^\uFEFF?```text\r?\n(.+\n)```(?:\r?\n)?$/s.exec(markdown);
  if (!block) throw new Error('invalid_help_file');
  console.log(block[1]);
}
