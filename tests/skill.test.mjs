import { readdirSync } from 'node:fs';
import { posix } from 'node:path';
import { readFlowSchema, validateTaskFlow } from '../skills/gidd/scripts.js/shared/task-flow.mjs';
import { test } from 'node:test';
import { assert, fixture, join, repo, readFileSync, write } from './support/helpers.mjs';
import { templateName } from './support/task-flow.mjs';
import { validateFrontmatter, validateLocalLinks, validateSkill } from '../dev/validate-skill.mjs';
import { parse } from '../skills/gidd/scripts.js/vendor/toml.mjs';
import { remoteAddress } from '../skills/gidd/scripts.js/shared/config.mjs';

const directory = join(repo, 'skills/gidd/references/flow');
const deliveryActions = {
  'github-issue.publish': [],
  'github-issue.commit-push': ['push'],
  'github-issue.merge-push': ['direct_merge', 'push'],
  'github-issue.pr-create': ['push', 'pr_write', 'pr_confirm', 'pr_create', 'pr_ready'],
  'github-issue.pr-merge': ['push', 'pr_create', 'pr_merge', 'target_sync'],
  'local-issue.commit': [],
  'local-issue.commit-push': ['push'],
  'local-issue.merge': ['direct_merge'],
  'local-issue.merge-push': ['direct_merge', 'push'],
};

const skill = (header = 'name: example\ndescription: A useful skill.', body = '# Instructions\n') => `---\n${header}\n---\n${body}`;

test('GIDD skill metadata and local Markdown links are valid', () => {
  const errors = validateSkill(join(repo, 'skills/gidd'));
  assert.deepEqual(errors, [], errors.join('\n'));
});

test('the standalone skill includes both licenses and its Windows entry points', () => {
  const root = join(repo, 'skills/gidd');
  const license = path => readFileSync(path, 'utf8').replaceAll('\r\n', '\n');
  assert.equal(license(join(root, 'LICENSE')), license(join(repo, 'LICENSE')));
  for (const name of ['scripts.js/vendor/toml.LICENSE', 'scripts.js/bun-runtime.toml', 'scripts.js/shared/windows-exit-codes.mjs',
    '.gitattributes', 'tools.ensure.cmd', 'gidd.cmd'])
    assert.ok(readFileSync(join(root, name), 'utf8').trim(), name);
});

test('built-in flows, schemas and the Issue template use English independent of the command language', () => {
  assert.match(readFileSync(join(directory, 'issue.md'), 'utf8'), /^## Acceptance criteria$/m);
  for (const name of readdirSync(directory, { recursive: true })) {
    // Flow drafts can use the reviewers' language until they become built-in templates.
    if (/^drafts[\\/][^\\/]+\.toml$/.test(name)) continue;
    if (/\.(toml|json|md)$/.test(name))
      assert.doesNotMatch(readFileSync(join(directory, name), 'utf8'), /\p{Script=Han}/u, name);
  }
});

test('GIDD modules keep shared capabilities independent of operations and command entries', () => {
  const root = join(repo, 'skills/gidd/scripts.js');
  const checked = new Set();
  const visit = (file, chain = []) => {
    if (checked.has(file) || file.startsWith('vendor/')) return;
    assert.ok(!chain.includes(file), 'Import cycle: ' + [...chain, file].join(' -> '));
    const source = readFileSync(join(root, file), 'utf8');
    // Follow relative imports and re-exports in the shipped ES modules.
    const imports = /(?:\bfrom\s*|\bimport\s*(?:\(\s*)?)['"](\.[^'"]+\.mjs)['"]/g;
    for (const [, specifier] of source.matchAll(imports)) {
      const child = posix.join(posix.dirname(file), specifier);
      if (file.startsWith('shared/')) assert.ok(child.startsWith('shared/') || child.startsWith('vendor/'), file + ' -> ' + child);
      if (file.startsWith('operations/')) assert.ok(!child.startsWith('commands/'), file + ' -> ' + child);
      visit(child, [...chain, file]);
    }
    checked.add(file);
  };
  for (const file of readdirSync(root, { recursive: true })) {
    if (file.endsWith('.mjs')) visit(file.replaceAll('\\', '/'));
  }
});

test('task flow templates keep the fixed delivery plans and their authorization rules', () => {
  const schema = readFlowSchema();
  assert.equal(schema.properties.schema.const, 'gidd.task-flow/v1');
  assert.equal(schema.additionalProperties, false);
  for (const key of ['mode', 'authorization']) {
    assert.equal(schema.properties[key], undefined);
    assert.equal(schema.required.includes(key), false);
  }
  for (const key of ['workspace', 'steps']) assert.ok(schema.required.includes(key), key);
  assert.equal(schema.properties.steps.type, 'array');
  assert.equal(schema.properties.steps.items.$ref, '#/$defs/step');
  assert.deepEqual(schema.oneOf.map(rule => rule.title).sort(), Object.keys(deliveryActions).sort());
  const stepSchema = schema.$defs.step, grants = schema.$defs.authorization.enum;
  assert.deepEqual(grants, ['auto', 'ask']);
  assert.deepEqual(stepSchema.required, ['action', 'authorization']);
  assert.equal(stepSchema.additionalProperties, false);
  assert.equal(stepSchema.properties.authorization.$ref, '#/$defs/authorization');
  assert.equal(stepSchema.properties.error_authorization.$ref, '#/$defs/authorization');
  const errorRule = stepSchema.allOf[0];
  assert.deepEqual(errorRule.if.properties.action.enum, ['direct_merge', 'push', 'pr_merge', 'target_sync']);
  assert.deepEqual(errorRule.then.required, ['error_authorization']);
  assert.equal(errorRule.else.properties.error_authorization, false);
  assert.equal(schema.if.properties.steps.prefixItems[0].properties.action.const, 'issue_pull');
  assert.deepEqual(schema.then.required, ['github']);
  assert.deepEqual(schema.then.properties.github.required, ['issue']);
  assert.deepEqual(schema.properties.github.properties.issue.required, ['number']);
  const actions = new Set(), files = [];
  for (const { title: mode, properties } of schema.oneOf) {
    const github = mode.startsWith('github-issue.');
    const only = mode === 'github-issue.publish';
    const review = mode === 'github-issue.pr-create';
    const delivery = deliveryActions[mode];
    const setup = review ? [] : [github ? ['issue_write', 'issue_confirm', 'issue_push'] : ['issue_write', 'issue_confirm']];
    if (github && !only) setup.push(['issue_pull', 'issue_confirm']);
    const sequences = properties.steps.oneOf ?? [properties.steps];
    assert.equal(sequences.length, setup.length);
    for (const [i, start] of setup.entries()) {
      const file = templateName(mode, start[0] === 'issue_pull' ? 'pull' : 'publish') + '.toml';
      files.push(file);
      const text = readFileSync(join(directory, file), 'utf8');
      const flow = parse(text);
      assert.equal(flow.schema, schema.properties.schema.const);
      assert.equal(flow.mode, undefined);
      assert.equal(flow.authorization, undefined);
      assert.equal(flow.workspace, only ? 'none' : mode.includes('.commit') ? 'target' : 'worktree');
      const pushFrom = delivery.includes('pr_create') ? 'work' : 'target';
      assert.equal(flow.push_from, delivery.includes('push') ? pushFrom : undefined);
      assert.equal(properties.workspace.const, flow.workspace);
      assert.deepEqual(properties.push_from, flow.push_from ? { const: flow.push_from } : false);
      const order = only ? [...start, 'cleanup'] : [...start, 'workspace_prepare', 'development', 'internal_acceptance', 'add', 'commit', ...delivery];
      if (!only && !review) {
        if (github) order.push('close_issue');
        order.push('cleanup');
      }
      assert.deepEqual(flow.steps.map(step => step.action), order, file);
      assert.doesNotMatch(flow.steps[1].description, /ask the user to confirm/i, file);
      assert.match(flow.steps_prompt, /'ask'.*user's approval/, file);
      assert.deepEqual(sequences[i].prefixItems.map(item => item.properties.action.const), order);
      assert.equal(sequences[i].minItems, order.length);
      assert.equal(sequences[i].maxItems, order.length);
      for (const action of order) actions.add(action);
      for (const [key, field] of Object.entries(schema.properties.target.properties)) {
        if (only && key === 'branch') { assert.equal(flow.target.branch, undefined); continue; }
        assert.match(flow.target[key], new RegExp(field.pattern));
      }
      if (github) {
        assert.deepEqual(flow.github, review ? { repository: 'team/project' } : {}, file);
        assert.deepEqual(flow.git, review ? {
          fetch_url: 'https://github.com/team/project.git', push_url: 'git@github.com:contributor/project.git',
        } : only ? undefined : {}, file);
        const linked = parse(text.replace('# issue.number = 123', 'issue.number = 42'));
        assert.equal(linked.github.issue?.number, 42, file);
        assert.equal(validateTaskFlow(linked), mode, file);
      } else assert.equal(flow.github, undefined);
      for (const step of flow.steps) {
        assert.match(step.description, /\S/);
        assert.equal(step.authorization, 'ask', file + ':' + step.action);
        const hasError = errorRule.if.properties.action.enum.includes(step.action);
        const keys = ['action', 'authorization', 'description'];
        if (hasError) keys.push('error_authorization');
        if (review && ['workspace_prepare', 'push'].includes(step.action)) {
          keys.push('before');
          assert.match(step.before, /\S/);
        }
        assert.deepEqual(Object.keys(step).sort(), keys.sort());
        if (hasError) assert.equal(step.error_authorization, 'ask', file + ':' + step.action);
      }
    }
  }
  assert.deepEqual(new Set(stepSchema.properties.action.enum), actions);
  assert.deepEqual(readdirSync(directory).filter(file => file.endsWith('.toml')).sort(), files.sort());
});

test('optional flow Git examples preserve defaults and mode limits', () => {
  const schema = readFlowSchema();
  assert.equal(schema.required.includes('git'), false);
  assert.equal(schema.required.includes('github'), false);
  for (const rule of schema.oneOf) {
    const mode = rule.title;
    if (!mode.startsWith('github-issue.') || rule.properties.git === false) continue;
    const filled = parse(readFileSync(join(directory, templateName(mode) + '.toml'), 'utf8'));
    if (mode === 'github-issue.pr-create') {
      filled.github.repository = schema.properties.github.properties.repository.examples[0];
      filled.github.issue = { number: 42 };
    }
    for (const [key, field] of Object.entries(schema.properties.git.properties)) {
      if (rule.properties.git?.properties[key] !== false) filled.git[key] = field.examples[0];
    }
    filled.github.account = schema.properties.github.properties.account.examples[0];
    assert.equal(validateTaskFlow(filled), mode);
    for (const [key, value] of Object.entries(filled.git)) {
      const field = schema.properties.git.properties[key];
      const limit = rule.properties.git?.properties[key];
      assert.notEqual(limit, false, mode + ':' + key);
      assert.equal(typeof value, field.type, key);
      if (field.enum) assert.ok(field.enum.includes(value), key);
      if (limit?.enum) assert.ok(limit.enum.includes(value), key);
      if (field.pattern) assert.match(value, new RegExp(field.pattern));
    }
    for (const key of ['fetch_url', 'push_url']) {
      assert.equal(remoteAddress(filled.git[key])?.identity, 'https://github.com/team/repo');
    }
    assert.equal(filled.git.push_branch, 'review/task');
    if (filled.push_from === 'work') assert.notEqual(filled.git.push_branch, filled.target.branch);
    assert.match(filled.github.account, new RegExp(schema.properties.github.properties.account.pattern));
    assert.equal(schema.properties.git.properties.credential_provider.default, 'native');
    if (mode === 'github-issue.commit-push') {
      assert.equal(rule.properties.git.properties.work_branch, false);
      assert.equal(rule.properties.git.properties.merge_method, false);
      assert.equal(filled.git.work_branch, undefined);
      assert.equal(filled.git.merge_method, undefined);
    } else if (mode === 'github-issue.pr-create') {
      assert.equal(filled.git.work_branch, 'task/example');
      assert.equal(rule.properties.git.properties.merge_method, false);
      assert.equal(filled.git.merge_method, undefined);
    } else {
      assert.equal(filled.git.work_branch, 'task/example');
      const methods = rule.properties.git?.properties.merge_method?.enum ?? schema.properties.git.properties.merge_method.enum;
      assert.deepEqual(methods, mode === 'github-issue.merge-push' ? ['merge', 'squash'] : ['merge', 'squash', 'rebase']);
    }
  }
});

test('task flow patterns reject empty text and invalid target paths', () => {
  const schema = readFlowSchema();
  const fields = [
    [schema.properties.target.properties.repository, ['D:/repo', '\\\\server\\share\\repo'], ['', 'repo', 'D:repo', 'D:/repo\nother', 'D:/repo\n', 'D:/repo\r']],
    [schema.properties.target.properties.branch, ['main', 'feature/task'], ['', 'refs/heads/main', '-main', 'two branches', 'main\n']],
    [schema.properties.github.properties.repository, ['org/repo', 'Team-1/.github'], ['', 'repo', 'team/repo.git', 'host/team/repo', '../repo', 'team/..', 'team/repo\n']],
    [schema.properties.git.properties.push_branch, ['release', 'review/task'], ['', 'refs/heads/release', '-release', 'two branches', 'release\n']],
  ];
  for (const [field, accepted, rejected] of fields) {
    const pattern = new RegExp(field.pattern);
    for (const value of accepted) assert.equal(pattern.test(value), true, JSON.stringify(value));
    for (const value of rejected) assert.equal(pattern.test(value), false, JSON.stringify(value));
  }
});

test('frontmatter accepts YAML multiline text, comments and optional metadata under CRLF', () => {
  const source = skill('name: example # comment\ndescription: >-\n  Prepare tools.\n  Use them for development.\nlicense: MIT\nmetadata:\n  short-description: "Tools: development"');
  const { metadata, body } = validateFrontmatter(source.replaceAll('\n', '\r\n'), 'example');
  assert.equal(metadata.description, 'Prepare tools. Use them for development.');
  assert.equal(metadata.metadata['short-description'], 'Tools: development');
  assert.equal(body, '# Instructions\r\n');
});

test('frontmatter rejects malformed YAML, invalid metadata and unfinished instructions', () => {
  for (const source of [
    '+++\nname = "example"\n+++',
    '---\nname: example',
    skill('name: [unterminated'),
    skill('name: example\nname: example\ndescription: Text'),
    skill('- example'),
    skill('null'),
    skill('name: example'),
    skill('name: Example\ndescription: Text'),
    skill('name: ex--ample\ndescription: Text'),
    skill('name: another\ndescription: Text'),
    skill('name: 123\ndescription: Text'),
    skill('name: example\ndescription: []'),
    skill('name: example\ndescription: "  "'),
    skill(`name: example\ndescription: ${'a'.repeat(1025)}`),
    skill('name: example\ndescription: "<placeholder>"'),
    skill('name: example\ndescription: "[TODO: describe]"'),
    skill('name: example\ndescription: Text\nunknown: true'),
    skill(undefined, '[TODO: Write the instructions.]'),
  ]) assert.throws(() => validateFrontmatter(source, 'example'), undefined, source);
  assert.doesNotThrow(() => validateFrontmatter(skill(undefined, '```md\n[TODO: Example only.]\n```\n`[TODO: Inline example.]`'), 'example'));
});

test('Markdown links resolve from their document and exclude code, remote URLs and anchors', () => {
  const f = fixture();
  try {
    const file = join(f.root, 'references/guide.md');
    write(file, '');
    write(join(f.root, '资源 (一).md'), '# 标题');
    const markdown = [
      '[reference][guide]',
      '[guide]: <../资源 (一).md> "Local title"',
      '![image](../%E8%B5%84%E6%BA%90%20%28%E4%B8%80%29.md#heading)',
      '[nested](../资源\(一\).md)',
      '[web](https://example.com/missing) [anchor](#heading)',
      '[mail](mailto:test@example.com) [relative URL](//example.com/missing)',
      '`[inline example](missing.md)`',
      '~~~md\n[fenced example](missing.md)\n~~~',
      '    [indented example](missing.md)',
    ].join('\n\n');
    // Parentheses and spaces are valid file names; the Markdown parser, rather
    // than a link regex, determines which characters belong to the destination.
    write(join(f.root, '资源(一).md'), '');
    assert.deepEqual(validateLocalLinks(markdown, file), []);
    assert.deepEqual(validateLocalLinks('[bad](missing.md)\n![bad](bad%ZZ.md)', file), [
      'Missing local link: missing.md', 'Invalid local link: bad%ZZ.md',
    ]);
  } finally { f.dispose(); }
});

test('skill validation reports nested document failures with source paths', () => {
  const f = fixture();
  try {
    const directory = join(f.root, 'example');
    write(join(directory, 'SKILL.md'), skill(undefined, '[guide](references/guide.md)'));
    write(join(directory, 'references/guide.md'), '[broken][resource]\n\n[resource]: missing.toml');
    const errors = validateSkill(directory);
    assert.equal(errors.length, 1);
    assert.ok(errors[0].includes(join(directory, 'references/guide.md')));
    assert.match(errors[0], /Missing local link: missing.toml/);
  } finally { f.dispose(); }
});
