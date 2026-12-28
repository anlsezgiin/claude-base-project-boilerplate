// Runs a TS file in a new Node process, in an empty folder so no env file is loaded.
import { spawn } from 'node:child_process';
import { createServer, type AddressInfo } from 'node:net';
import { join, resolve } from 'node:path';

const API_DIR = resolve(__dirname, '..');

export function spawnTs(
  file: string,
  args: string[],
  env: Record<string, string>,
  cwd: string,
  /** A child that is still alive after this is killed. */
  maxLifeMs = 60_000,
) {
  const child = spawn(
    process.execPath,
    ['-r', require.resolve('ts-node/register'), join(API_DIR, file), ...args],
    {
      cwd,
      env: {
        PATH: process.env.PATH ?? '',
        TS_NODE_PROJECT: join(API_DIR, 'tsconfig.json'),
        TS_NODE_COMPILER_OPTIONS: JSON.stringify({ rootDir: API_DIR }),
        ...env,
      },
    },
  );
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString()));
  child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
  const done = new Promise<number | null>((finish) => {
    const killer = setTimeout(() => child.kill('SIGKILL'), maxLifeMs);
    child.on('close', (code) => {
      clearTimeout(killer);
      finish(code);
    });
  });
  return { child, done, stdout: () => stdout, stderr: () => stderr };
}

export async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, done));
  const { port } = server.address() as AddressInfo;
  await new Promise<void>((done) => server.close(() => done()));
  return port;
}
