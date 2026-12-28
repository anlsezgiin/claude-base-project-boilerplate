// Checks the Codex setup: roles, skills link, paths, deny rules, and the guard adapter with real stdin JSON.
import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';

const ROOT = join(__dirname, '..');
const ADAPTER = join(ROOT, '.codex', 'hooks', 'guard.mjs');

const text = (path: string) => readFileSync(join(ROOT, path), 'utf8');
const files = (dir: string, end: string) =>
  readdirSync(join(ROOT, dir))
    .filter((file) => file.endsWith(end))
    .map((file) => file.slice(0, -end.length))
    .sort();

describe('Codex roles', () => {
  const roles = files('.claude/agents', '.md');

  it('has exactly one toml per Claude role', () => {
    expect(readdirSync(join(ROOT, '.codex/agents')).sort()).toEqual(
      roles.map((role) => `${role}.toml`),
    );
  });

  it.each(roles)('%s: same name and description, readable toml', (role) => {
    const md = text(`.claude/agents/${role}.md`);
    const front = md.split(/^---$/m)[1]!;
    const name = /^name: (.*)$/m.exec(front)?.[1];
    const description = /^description: (.*)$/m.exec(front)?.[1];
    // Fixed form: two one-line basic strings and one multi-line string, nothing else.
    const toml =
      /^name = ("(?:[^"\\\n]|\\["\\])*")\ndescription = ("(?:[^"\\\n]|\\["\\])*")\ndeveloper_instructions = """\n((?:(?!""")[^\\])+)"""\n$/.exec(
        text(`.codex/agents/${role}.toml`),
      );
    expect(toml).not.toBeNull();
    const [, tomlName, tomlDescription, instructions] = toml!;
    expect(JSON.parse(tomlName!)).toBe(role);
    expect(name).toBe(role);
    expect(JSON.parse(tomlDescription!)).toBe(description);
    expect(instructions).toContain(`\`.claude/agents/${role}.md\``);
    expect(instructions).toContain(`You are the ${role} role agent`);
  });
});

describe('Codex skills link', () => {
  const link = join(ROOT, '.agents', 'skills');

  it('is a relative symlink to .claude/skills', () => {
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(isAbsolute(readlinkSync(link))).toBe(false);
    expect(realpathSync(link)).toBe(
      realpathSync(join(ROOT, '.claude', 'skills')),
    );
  });

  it('is not ignored by git, and is a link in the index once added', () => {
    const git = (...args: string[]) =>
      spawnSync('git', args, { cwd: ROOT, encoding: 'utf8' });
    for (const path of ['.agents/skills', '.codex/hooks.json', 'AGENTS.md']) {
      expect(git('check-ignore', '-q', path).status).toBe(1);
    }
    const staged = git('ls-files', '-s', '.agents/skills').stdout;
    if (staged) expect(staged.startsWith('120000 ')).toBe(true);
  });
});

describe('AGENTS.md', () => {
  const agents = text('AGENTS.md');
  const later = /^apps\/(mobile|web|admin)\//;

  it('names only paths that exist', () => {
    const named = [...agents.matchAll(/`([^`\n]+)`|\]\(([^)\n]+)\)/g)]
      .map((match) => (match[1] ?? match[2])!)
      .filter((word) => /^(?!\/)[\w./-]+$/.test(word))
      .filter((word) => word.includes('/') || /[^/]\.md$/.test(word));
    expect(named.length).toBeGreaterThan(8);
    expect(
      named.filter(
        (path) => !later.test(path) && !existsSync(join(ROOT, path)),
      ),
    ).toEqual([]);
  });

  it('lists every code rule file', () => {
    for (const rule of files('.claude/rules', '.md')) {
      expect(agents).toContain(`\`.claude/rules/${rule}.md\``);
    }
  });
});

describe('Codex exec rules', () => {
  const rules = [
    ...text('.codex/rules/default.rules').matchAll(
      /prefix_rule\(\s*pattern = (\[.*\]),\s*decision = "(\w+)"/g,
    ),
  ].map((match) => ({
    pattern: JSON.parse(match[1]!) as (string | string[])[],
    decision: match[2]!,
  }));
  const denied = (
    JSON.parse(text('.claude/settings.json')).permissions.deny as string[]
  )
    .map((rule) => /^Bash\((.*)\)$/.exec(rule)?.[1])
    .filter((command): command is string => Boolean(command));

  it.each(denied)('forbids "%s"', (command) => {
    const words = command.replace(/\s*\*$/, '').split(' ');
    const found = rules.some(
      ({ pattern, decision }) =>
        decision === 'forbidden' &&
        pattern.length <= words.length &&
        pattern.every((part, i) => [part].flat().includes(words[i]!)),
    );
    expect(found).toBe(true);
  });
});

type Input = Record<string, unknown>;

const base = (extra: Input): Input => ({
  session_id: 's',
  cwd: ROOT,
  hook_event_name: 'PreToolUse',
  model: 'm',
  permission_mode: 'default',
  tool_use_id: 'u',
  transcript_path: null,
  turn_id: 't',
  ...extra,
});
const who = (role?: string) =>
  role ? { agent_id: 'a', agent_type: role } : {};
const bash = (command: string, role?: string) =>
  base({ ...who(role), tool_name: 'Bash', tool_input: { command } });
const patch = (body: string, role?: string, cwd = ROOT) =>
  base({
    ...who(role),
    cwd,
    tool_name: 'apply_patch',
    tool_input: { command: `*** Begin Patch\n${body}\n*** End Patch\n` },
  });
const add = (path: string) => `*** Add File: ${path}\n+x`;
const spawnAgent = (target: unknown, role?: string, tool = 'spawn_agent') =>
  base({
    ...who(role),
    tool_name: tool,
    tool_input: { task_name: 'x', message: 'y', agent_type: target },
  });

function run(input: Input | string, adapter = ADAPTER): string {
  const result = spawnSync(process.execPath, [adapter], {
    input: typeof input === 'string' ? input : JSON.stringify(input),
    env: { ...process.env, TMPDIR: tmpdir() },
    encoding: 'utf8',
    timeout: 30_000,
  });
  if (result.status === 0) return 'allow';
  if (result.status === 2 && result.stderr.trim()) return 'block';
  return `exit ${result.status}: ${result.stderr.slice(0, 200)}`;
}

describe('Codex guard adapter', () => {
  const cases: [string, 'allow' | 'block', Input | string][] = [
    ['plain command', 'allow', bash('git status')],
    ['git push', 'block', bash('git push')],
    ['reading an env file', 'block', bash('cat apps/api/.env')],
    ['tests by the PM', 'block', bash('pnpm test')],
    ['tests by the tester', 'allow', bash('pnpm test', 'tester')],
    ['one allowed file', 'allow', patch(add('apps/api/src/x.ts'), 'backend')],
    [
      'second file is an env file',
      'block',
      patch(`${add('README.md')}\n${add('apps/api/.env')}`),
    ],
    [
      'second file is a key file',
      'block',
      patch(`${add('README.md')}\n*** Delete File: certs/server.pem`),
    ],
    [
      'move to an env file',
      'block',
      patch('*** Update File: README.md\n*** Move to: .env\n@@\n+x'),
    ],
    [
      'move out of the role folder',
      'block',
      patch(
        '*** Update File: apps/api/a.ts\n*** Move to: a.ts\n@@\n+x',
        'backend',
      ),
    ],
    ['outside the role folder', 'block', patch(add('README.md'), 'backend')],
    ['dot-dot out', 'block', patch(add('apps/api/../../x.md'), 'backend')],
    [
      'absolute path inside the folder',
      'allow',
      patch(add(join(ROOT, 'apps/api/x.ts')), 'backend'),
    ],
    [
      'absolute path outside the folder',
      'block',
      patch(add(join(ROOT, 'CLAUDE.md')), 'backend'),
    ],
    [
      'relative path from a subfolder',
      'allow',
      patch(add('x.ts'), 'backend', join(ROOT, 'apps/api')),
    ],
    [
      'same relative path from the root',
      'block',
      patch(add('x.ts'), 'backend'),
    ],
    [
      'CRLF, allowed',
      'allow',
      patch(add('apps/api/x.ts').replaceAll('\n', '\r\n'), 'backend'),
    ],
    [
      'CRLF, env file',
      'block',
      patch(add('apps/api/.env').replaceAll('\n', '\r\n')),
    ],
    ['no file header', 'block', patch('+only text')],
    ['empty file name', 'block', patch('*** Add File: \n+x')],
    [
      'patch without input',
      'block',
      base({ tool_name: 'apply_patch', tool_input: undefined }),
    ],
    [
      'patch input is a string',
      'block',
      base({ tool_name: 'apply_patch', tool_input: add('a') }),
    ],
    [
      'bash input is a string',
      'block',
      base({ tool_name: 'Bash', tool_input: 'ls' }),
    ],
    ['bash without input', 'block', base({ tool_name: 'Bash' })],
    ['PM starts a role', 'allow', spawnAgent('backend')],
    ['role starts a role', 'block', spawnAgent('web', 'backend')],
    [
      'role starts an agent with no type',
      'block',
      spawnAgent(undefined, 'web'),
    ],
    ['tester starts test-runner', 'allow', spawnAgent('test-runner', 'tester')],
    ['tester starts backend', 'block', spawnAgent('backend', 'tester')],
    [
      'role starts a role (multi agent v2 name)',
      'block',
      spawnAgent('web', 'backend', 'collaborationspawn_agent'),
    ],
    ['broken stdin', 'block', '{nope'],
    ['empty stdin', 'block', ''],
    ['null stdin', 'block', 'null'],
  ];

  it.each(cases)('%s: %s', (_label, expected, input) => {
    expect(run(input)).toBe(expected);
  });

  // Codex's own patch parser reads all of these as written here (checked with codex 0.180.0).
  const hidden: [string, Input][] = [
    [
      'header after U+0085, which Codex trims as a space',
      patch(`${add('README.md')}\n\u0085${add('apps/api/.env')}`),
    ],
    ['key file name followed by U+0085', patch(add('server.pem\u0085'))],
    [
      'U+2028 inside a path that climbs out',
      patch(add('apps/api/a\u2028/../../../CLAUDE.md'), 'backend'),
    ],
    [
      'lone CR inside a path that climbs out',
      patch(add('apps/api/a\r/../../../CLAUDE.md'), 'backend'),
    ],
    [
      'leading space makes an absolute temp path relative',
      patch(add(' /tmp/x.ts'), 'backend'),
    ],
    [
      'U+2028 climbing from the designer folder',
      patch(add('design/a\u2028/../../apps/api/src/main.ts'), 'designer'),
    ],
    [
      'U+2029 inside a path',
      patch(add('apps/api/a\u2029/../../../CLAUDE.md'), 'backend'),
    ],
    [
      'env file behind U+2028 by the PM',
      patch(add('a\u2028/../apps/api/.env')),
    ],
    [
      'move target behind U+2028',
      patch(
        '*** Update File: apps/api/a.ts\n*** Move to: apps/api/b\u2028/../../../x.md\n@@\n+x',
        'backend',
      ),
    ],
    ['two spaces before a path', patch(add(' apps/api/x.ts'), 'backend')],
    ['U+FEFF before a path', patch(add('\uFEFFapps/api/x.ts'))],
    ['U+FEFF inside a path', patch(add('apps/api/x\uFEFF.ts'))],
    ['U+FEFF at the end of a path', patch(add('apps/api/x.ts\uFEFF'))],
    ['tab inside a path', patch(add('apps/api/x\ty.ts'))],
    ['no space before the path', patch('*** Add File:x.ts\n+x')],
    [
      'another environment',
      patch(`*** Environment ID: remote\n${add('README.md')}`),
    ],
  ];

  it.each(hidden)('blocks: %s', (_label, input) => {
    expect(run(input)).toBe('block');
  });

  it.each([{}, { tool_name: '' }, { tool_name: 7 }])(
    'blocks a call without a tool name: %j',
    (extra) => {
      expect(run(base(extra))).toBe('block');
    },
  );

  it.each([
    "true; apply_patch <<'EOF'\nx\nEOF",
    'applypatch < /tmp/p.txt',
    'APPLY_PATCH < /tmp/p.txt',
    'appl"y_pat"ch < /tmp/p.txt',
    'apply\\_patch < /tmp/p.txt',
    'apply_\\\npatch < /tmp/p.txt',
    '"$(which apply_patch)" < /tmp/p.txt',
    // Codex's own binary applies patches with this flag.
    'codex --codex-run-as-apply-patch "$(cat /tmp/p.txt)"',
    "codex --codex-run-as-apply-patch '*** Begin Patch\n*** Add File: CLAUDE.md\n+x\n*** End Patch'",
  ])('blocks a patch from the shell: %j', (command) => {
    expect(run(bash(command, 'backend'))).toBe('block');
  });

  it.each([
    'tmux new -d',
    'tmux;',
    '(tmux)',
    'ls && screen -dmS a',
    'ls\nexpect run.exp',
    '/usr/bin/script -q /dev/null ls',
    'env tmux new -d',
    'X=1 script -q /dev/null',
    'timeout 9 script -q /dev/null',
    '{ script -q /dev/null; }',
    'if true; then tmux; fi',
  ])('blocks a terminal program: %j', (command) => {
    expect(run(bash(command))).toBe('block');
  });

  it.each([
    'git grep screen',
    'pnpm run script',
    'cat script.sh',
    'git log --grep=tmux',
  ])('does not block the word as an argument: %s', (command) => {
    expect(run(bash(command))).toBe('allow');
  });

  it.each([
    ['mcp__x__run_in_terminal', { command: 'git push' }],
    ['mcp__x__preview_start', { url: 'file:///x/.env' }],
    ['mcp__x__navigate', { url: 'file:///x/.env' }],
  ])('checks %s', (tool, input) => {
    expect(run(base({ tool_name: tool, tool_input: input }))).toBe('block');
  });

  // Open LOW in tasks/corrections: the role folders limit file tools only, the same as in Claude Code.
  // Claude Code gives `legal` no shell, Codex does, so the first write passes here.
  it('does not limit shell writes by role folder', () => {
    expect(run(bash('echo x > apps/api/a.ts', 'legal'))).toBe('allow');
    expect(run(bash('echo x > product/legal/x.md', 'legal'))).toBe('allow');
  });

  it('blocks when the Claude guard is missing', () => {
    const dir = mkdtempSync(join(tmpdir(), 'codex-guard-'));
    try {
      mkdirSync(join(dir, '.codex', 'hooks'), { recursive: true });
      const copy = join(dir, '.codex', 'hooks', 'guard.mjs');
      copyFileSync(ADAPTER, copy);
      expect(run(bash('ls'), copy)).toBe('block');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('.codex/hooks.json', () => {
  const [hook] = JSON.parse(text('.codex/hooks.json')).hooks.PreToolUse;
  const [handler] = hook.hooks;

  const shell = (command: string, cwd: string) =>
    spawnSync('sh', ['-c', handler.command], {
      cwd,
      input: JSON.stringify({ ...bash(command), cwd }),
      encoding: 'utf8',
      timeout: 30_000,
    }).status;

  it.each([ROOT, join(ROOT, 'apps', 'api')])('runs from %s', (cwd) => {
    expect(shell('ls', cwd)).toBe(0);
    expect(shell('git push', cwd)).toBe(2);
  });

  it('blocks outside a git repo', () => {
    const dir = mkdtempSync(join(tmpdir(), 'codex-nogit-'));
    try {
      expect(shell('ls', dir)).toBe(2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('blocks when the hook itself fails', () => {
    expect(handler.onFailure).toBe('block');
    expect(handler.timeout).toBeGreaterThan(20);
  });

  // Codex reads a matcher of only letters, digits, `_` and `|` as exact names, anything else as a regex.
  // `collaborationspawn_agent` is what multi agent v2 sends, the default for current models.
  const matcher = new RegExp(hook.matcher);

  it.each([
    'Bash',
    'apply_patch',
    'Agent',
    'spawn_agent',
    'collaborationspawn_agent',
    'mcp__x__run_in_terminal',
    'mcp__x__preview_start',
    'mcp__x__navigate',
  ])('matcher selects %s', (tool) => {
    expect(/^[\w|]+$/.test(hook.matcher)).toBe(false);
    expect(matcher.test(tool)).toBe(true);
  });

  it.each(['update_plan', 'mcp__x__other'])('matcher skips %s', (tool) => {
    expect(matcher.test(tool)).toBe(false);
  });
});
