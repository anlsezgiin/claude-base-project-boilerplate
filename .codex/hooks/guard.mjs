// Runs the Claude Code guard for Codex, so both tools follow the same rules.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '../..');
const GUARD = resolve(ROOT, '.claude/hooks/guard.mjs');
// Shorter than the timeout in hooks.json, so the reason still reaches Codex.
const TIME_LIMIT_MS = 20_000;
const PATCH_FILE = /^\*\*\* (?:(?:Add|Update|Delete) File|Move to):(.*)$/s;
// The same characters Codex trims. `\s` misses U+0085 and adds U+FEFF.
const EDGE_SPACE = /^\p{White_Space}+|\p{White_Space}+$/gu;
const HIDDEN_CHARACTER = /[\p{C}\u2028\u2029]/u;
// Codex does not check text typed into a running program, so a shell inside these would be unchecked.
const TERMINAL_PROGRAM =
  /(?:^|[;&|(`\n])\s*(?:(?:\w+=\S*|\{|then|do|else|env|exec|command|nohup|time|timeout\s+\S+)\s+)*(?:\S*\/)?(?:tmux|screen|expect|script)(?=[\s;&|)]|$)/;

process.on('uncaughtException', () =>
  block('The guard could not check this call, so it is blocked to be safe.'),
);

const started = Date.now();
const input = JSON.parse(readFileSync(0, 'utf8'));
for (const call of claudeCalls(input)) check(call);
process.exit(0);

/** The same call as Claude Code would send it. A patch becomes one write per file. */
function claudeCalls({ tool_name, tool_input }) {
  const tool = tool_name;
  if (typeof tool !== 'string' || !tool)
    block('The tool of this call could not be read.');
  if (tool === 'apply_patch')
    return patchFiles(tool_input?.command).map((file) => ({
      tool_name: 'Write',
      tool_input: { file_path: resolve(String(input.cwd ?? ROOT), file) },
    }));
  if (tool === 'Agent' || tool.endsWith('spawn_agent'))
    return [
      {
        tool_name: 'Agent',
        tool_input: { subagent_type: tool_input?.agent_type },
      },
    ];
  if (tool === 'Bash') checkShell(tool_input?.command);
  return [{ tool_name: tool, tool_input }];
}

function patchFiles(patch) {
  if (typeof patch !== 'string') block('This patch could not be read.');
  const files = new Set();
  for (const raw of patch.split('\n')) {
    const line = raw.replace(EDGE_SPACE, '');
    if (line.startsWith('*** Environment ID:'))
      block('A patch for another environment cannot be checked.');
    const path = PATCH_FILE.exec(line)?.[1];
    if (path === undefined) continue;
    const file = path.replace(EDGE_SPACE, '');
    if (!file || path !== ` ${file}` || HIDDEN_CHARACTER.test(file))
      block('A file name in this patch could not be read.');
    files.add(file);
  }
  if (!files.size) block('The files of this patch could not be read.');
  return [...files];
}

/** Shell forms that only exist in Codex. The Claude guard checks the rest. */
function checkShell(command) {
  if (typeof command !== 'string') block('This command could not be read.');
  const plain = command.replace(/\\\n/g, '').replace(/["'\\]/g, '');
  if (/apply[-_]?patch/i.test(plain))
    block('Change files with the apply_patch tool, not from the shell.');
  if (TERMINAL_PROGRAM.test(plain))
    block('Text typed into tmux, screen, expect or script cannot be checked.');
}

function check(call) {
  const left = TIME_LIMIT_MS - (Date.now() - started);
  if (left <= 0) block('The check took too long, so the call is blocked.');
  const result = spawnSync(process.execPath, [GUARD], {
    input: JSON.stringify({ ...input, ...call }),
    env: { ...process.env, CLAUDE_PROJECT_DIR: ROOT },
    encoding: 'utf8',
    timeout: left,
  });
  if (result.status !== 0)
    block(result.stderr?.trim() || 'The guard did not finish.');
}

function block(message) {
  process.stderr.write(`${message}\n`);
  process.exit(2);
}
