// The e2e job of CI skips the API tests for MD-only PRs (task ci-skip-api-e2e-for-md).
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const ROOT = join(__dirname, '..');
const WORKFLOW = readFileSync(
  join(ROOT, '.github', 'workflows', 'ci.yml'),
  'utf8',
);

/** Top-level job blocks of the workflow, keyed by job id. */
function jobs(): Map<string, string> {
  const body = WORKFLOW.slice(WORKFLOW.indexOf('\njobs:\n') + 7);
  const result = new Map<string, string>();
  let current = '';
  for (const line of body.split('\n')) {
    const id = /^ {2}([a-z][\w-]*):\s*$/.exec(line)?.[1];
    if (id) current = id;
    else if (current)
      result.set(current, `${result.get(current) ?? ''}${line}\n`);
  }
  return result;
}

const job = (id: string) => jobs().get(id) ?? '';

const steps = (id: string) =>
  job(id)
    .split(/^ {6}- /m)
    .slice(1);

const stepIf = (step: string) => /^ {8}if: (.+)$/m.exec(step)?.[1] ?? '';

/** The `run: |` script of the step with `id: changes`, dedented like GitHub does. */
function changesScript(): string {
  const step = steps('e2e').find((s) => /^ {8}id: changes$/m.test(s)) ?? '';
  const block = /^ {8}run: \|\n((?: {10}.*\n|\s*\n)+)/m.exec(step)?.[1];
  if (!block) throw new Error('No run block in the step "changes"');
  return block.replace(/^ {10}/gm, '');
}

let tmp: string;
let count = 0;

/** No user or system git config, and no GIT_* from a surrounding git hook. */
function gitEnv(): NodeJS.ProcessEnv {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')),
  );
  return {
    ...env,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'test',
    GIT_AUTHOR_EMAIL: 'test@example.com',
    GIT_COMMITTER_NAME: 'test',
    GIT_COMMITTER_EMAIL: 'test@example.com',
  };
}

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync('git', args, {
    cwd,
    env: gitEnv(),
    encoding: 'utf8',
    timeout: 20_000,
  });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

const newDir = () => join(tmp, `d${++count}`);

type Edit = (repo: string) => void;

const write =
  (path: string, text = 'changed\n'): Edit =>
  (repo) => {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), text);
  };
const remove =
  (path: string): Edit =>
  (repo) =>
    rmSync(join(repo, path));
const move =
  (from: string, to: string): Edit =>
  (repo) =>
    renameSync(join(repo, from), join(repo, to));

const LONG = Array.from({ length: 30 }, (_, i) => `line ${i}\n`).join('');
const BASE = [
  write('README.md', LONG),
  write('docs/deep/a.md', 'a\n'),
  write('.claude/agents/x.md', 'x\n'),
  write('src/a.ts', LONG),
  write('notes.md', `${LONG}notes\n`),
];

function commit(repo: string, edits: Edit[]): void {
  for (const edit of edits) edit(repo);
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'change');
}

/** A repo whose HEAD is a merge commit of base and PR branch, like a GitHub PR checkout. */
function prRepo(prCommits: Edit[][], baseMoves: Edit[] = []): string {
  const repo = newDir();
  mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  // The runner is Linux; `git init` on macOS would turn case-insensitive matching on.
  git(repo, 'config', 'core.ignorecase', 'false');
  commit(repo, BASE);
  git(repo, 'checkout', '-q', '-b', 'pr');
  for (const edits of prCommits) commit(repo, edits);
  git(repo, 'checkout', '-q', 'main');
  if (baseMoves.length) commit(repo, baseMoves);
  git(repo, 'merge', '-q', '--no-ff', '-m', 'merge', 'pr');
  return repo;
}

function shallow(repo: string, depth: number): string {
  const clone = newDir();
  git(tmp, 'clone', '-q', '--depth', String(depth), `file://${repo}`, clone);
  git(clone, 'config', 'core.ignorecase', 'false');
  return clone;
}

/** Runs the step the way GitHub does (`bash -e {0}`). */
function runStep(cwd: string) {
  const script = `${newDir()}.sh`;
  const output = `${newDir()}.out`;
  writeFileSync(script, changesScript());
  writeFileSync(output, '');
  const r = spawnSync('bash', ['-e', script], {
    cwd,
    env: { ...gitEnv(), GITHUB_OUTPUT: output },
    encoding: 'utf8',
    timeout: 20_000,
  });
  return { code: r.status, output: readFileSync(output, 'utf8') };
}

const SKIP = { code: 0, output: 'md_only=true\n' };
const RUN_ALL = { code: 0, output: '' };

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'ci-md-skip-'));
});

afterAll(() => {
  if (tmp && existsSync(tmp)) rmSync(tmp, { recursive: true, force: true });
});

describe('CI step "changes": which PRs skip the API e2e tests', () => {
  const check = (repo: string, expected: typeof SKIP) => {
    const clone = shallow(repo, 2); // what fetch-depth: 2 gives
    expect({ full: runStep(repo), shallow: runStep(clone) }).toEqual({
      full: expected,
      shallow: expected,
    });
  };

  it.each<[string, Edit[]]>([
    ['a root MD', [write('README.md')]],
    ['a nested MD', [write('docs/deep/a.md')]],
    ['an MD in a hidden folder', [write('.claude/agents/x.md')]],
    [
      'new, changed and deleted MDs',
      [write('new/n.md'), write('README.md'), remove('docs/deep/a.md')],
    ],
    ['a renamed MD', [move('notes.md', 'renamed.md')]],
    ['an MD name with spaces and non-ASCII', [write('docs/ğ ü file.md')]],
  ])('skips for %s', (_name, edits) => {
    check(prRepo([edits]), SKIP);
  });

  it.each<[string, Edit[]]>([
    ['MD plus one .ts', [write('README.md'), write('src/a.ts')]],
    ['a .ts renamed to .md', [move('src/a.ts', 'src/a.md')]],
    ['an .md renamed to .ts', [move('notes.md', 'notes.ts')]],
    ['a deleted .ts next to an MD', [write('README.md'), remove('src/a.ts')]],
    ['a new x.md.ts', [write('src/x.md.ts')]],
    ['a .ts inside a folder named x.md', [write('x.md/a.ts')]],
    ['a .ts inside a nested folder named x.md', [write('src/x.md/a.ts')]],
    ['capital .MD (safe side)', [write('SHOUT.MD')]],
    ['.mdx', [write('docs/page.mdx')]],
    ['a file named md without a dot', [write('docs/md')]],
    ['the workflow itself', [write('.github/workflows/ci.yml')]],
  ])('runs everything for %s', (_name, edits) => {
    check(prRepo([edits]), RUN_ALL);
  });

  // Known gap in tasks/corrections: git also matches the pathspec as a literal folder name.
  it.failing(
    'runs everything for a .ts inside a folder literally named *.md',
    () => {
      check(prRepo([[write('*.md/a.ts')]]), RUN_ALL);
    },
  );

  it('looks at every commit of the PR, not only the last one', () => {
    check(prRepo([[write('src/a.ts')], [write('README.md')]]), RUN_ALL);
  });

  it('ignores code that only the base branch changed', () => {
    check(prRepo([[write('README.md')]], [write('src/a.ts')]), SKIP);
  });

  it('runs everything, without failing the job, when HEAD^1 is missing', () => {
    const repo = prRepo([[write('README.md')]]);
    expect(runStep(shallow(repo, 1))).toEqual(RUN_ALL);
  });

  it('runs everything, without failing the job, outside a git repo', () => {
    const dir = newDir();
    mkdirSync(dir);
    expect(runStep(dir)).toEqual(RUN_ALL);
  });
});

describe('CI workflow wiring', () => {
  const SKIP_IF = "steps.changes.outputs.md_only != 'true'";

  it('keeps the three job names and never skips a whole job or workflow', () => {
    expect([...jobs().keys()]).toEqual(['secret-scan', 'check', 'e2e']);
    for (const block of jobs().values())
      expect(block).not.toMatch(/^ {4}(if|name):/m);
    expect(WORKFLOW).not.toMatch(/paths(-ignore)?:/);
  });

  it('puts the skip condition on exactly the containers and API e2e steps', () => {
    const skipped = steps('e2e')
      .filter((s) => stepIf(s).includes('md_only'))
      .map((s) => [/^run: (.+)$/m.exec(s)?.[1], stepIf(s)]);
    expect(skipped).toEqual([
      ['docker compose up -d --wait db-e2e redis-e2e', SKIP_IF],
      ['pnpm -r --if-present run test:e2e', SKIP_IF],
    ]);
  });

  it('always runs the repo tests, and the check only on pull requests', () => {
    const all = steps('e2e');
    const repoTests = all.find((s) => s.startsWith('run: pnpm test:repo'));
    expect(repoTests).toBeDefined();
    expect(stepIf(repoTests ?? '')).toBe('');
    const changes = all.find((s) => /^ {8}id: changes$/m.test(s)) ?? '';
    expect(stepIf(changes)).toBe("github.event_name == 'pull_request'");
    expect(changes).not.toMatch(/continue-on-error/);
    expect(job('e2e')).toMatch(/^ {10}fetch-depth: 2\b/m);
    for (const id of ['secret-scan', 'check'])
      expect(job(id)).not.toMatch(/md_only|^ {8}if:/m);
  });

  // CI runs the two halves of `pnpm test:e2e` itself, so a third part must be added there too.
  it('covers everything the root test:e2e script runs', () => {
    const pkg = JSON.parse(
      readFileSync(join(ROOT, 'package.json'), 'utf8'),
    ) as { scripts: Record<string, string> };
    expect(pkg.scripts['test:e2e']).toBe(
      'pnpm test:repo && pnpm -r --if-present run test:e2e',
    );
  });
});
