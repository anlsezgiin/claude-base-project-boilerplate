// The server log of the real app after real Postgres errors. Needs db-e2e and redis-e2e; see e2e-env.ts.
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Pool } from 'pg';
import {
  E2E_PG_URL,
  E2E_REDIS_URL,
  assertOwnPostgres,
  assertOwnRedis,
} from './e2e-env';
import { freePort, spawnTs } from './spawn-ts';

const RUN = `${Date.now().toString(36)}${randomBytes(3).toString('hex')}`;
/** Own database, so the probe table never meets the schema push of app.e2e-spec.ts. */
const DB = 'e2e_log';
const dbUrl = Object.assign(new URL(E2E_PG_URL), { pathname: `/${DB}` }).href;
const PERSONAL = /victim|Jane|\$2b\$|-secret/;

const env = (extra: Record<string, string>) => ({
  NODE_ENV: 'production',
  DATABASE_URL: dbUrl,
  REDIS_URL: E2E_REDIS_URL,
  JWT_SECRET: 'e2e-jwt-secret-0123456789-abcdefghij',
  JWT_EXPIRATION: '15m',
  JWT_REFRESH_EXPIRATION: '7d',
  RATE_LIMIT_REDIS_PREFIX: `e2e:${RUN}:log:`,
  QUEUE_PREFIX: `e2e-log-${RUN}`,
  ...extra,
});

let cwd: string;

/** Jest runs tests after a failed hook, so every app start checks the servers again. */
async function startOwn(file: string, extra: Record<string, string>) {
  await assertOwnRedis();
  await assertOwnPostgres();
  return spawnTs(file, [], env(extra), cwd);
}

beforeAll(async () => {
  await assertOwnRedis();
  await assertOwnPostgres();
  cwd = mkdtempSync(join(tmpdir(), 'log-personal-data-'));
  const admin = new Pool({ connectionString: E2E_PG_URL });
  const found = await admin.query(
    'select 1 from pg_database where datname = $1',
    [DB],
  );
  if (found.rowCount === 0) await admin.query(`create database ${DB}`);
  await admin.end();
  const pool = new Pool({ connectionString: dbUrl });
  await pool.query(
    'create table if not exists probe (email text not null constraint probe_email_unique unique, hash text)',
  );
  await pool.query(
    `create or replace function probe_raise(who text) returns void language plpgsql as $$ begin raise exception 'user % is blocked', who; end $$`,
  );
  await pool.end();
});

afterAll(() => rmSync(cwd, { recursive: true, force: true }));

/** node:http, because fetch refuses to set `referer`. */
const get = (url: string, headers: Record<string, string> = {}) =>
  new Promise<number>((done, fail) => {
    request(url, { headers }, (res) => {
      res.resume();
      res.on('end', () => done(res.statusCode ?? 0));
    })
      .on('error', fail)
      .end();
  });

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

describe.each(['production', 'test'])('request logs, NODE_ENV=%s', (mode) => {
  let base: string;
  let child: ReturnType<typeof spawnTs>;
  const output = () => `${child.stdout()}${child.stderr()}`;

  beforeAll(async () => {
    const port = await freePort();
    base = `http://127.0.0.1:${port}`;
    child = await startOwn('test/fixtures/log-child.ts', {
      NODE_ENV: mode,
      PORT: String(port),
    });
    const end = Date.now() + 45_000;
    while (!child.stdout().includes('LISTENING')) {
      if (Date.now() > end || child.child.exitCode !== null) {
        throw new Error(`no start: ${output().slice(0, 3000)}`);
      }
      await sleep(50);
    }
  }, 60_000);

  afterAll(async () => {
    child?.child.kill('SIGKILL');
    await child?.done;
  });

  /** The log lines one request made. */
  async function logOf(
    path: string,
    headers: Record<string, string> = {},
    status = 500,
  ): Promise<string> {
    const from = child.stdout().length;
    expect(await get(`${base}${path}`, headers)).toBe(status);
    const end = Date.now() + 8000;
    while (!/request (completed|errored)/.test(child.stdout().slice(from))) {
      if (Date.now() > end) {
        throw new Error(`no request log: ${child.stdout().slice(from)}`);
      }
      await sleep(25);
    }
    await sleep(200);
    return `${child.stdout().slice(from)}${child.stderr()}`;
  }

  it.each([
    ['unique', ['23505', 'constraint probe_email_unique', 'table probe']],
    ['not-null', ['23502', 'column email', 'table probe']],
    ['cast', ['22P02', 'select cast($1 as integer)']],
    ['nested', ['22P02', 'select cast($1 as integer)', 'caused by']],
    ['raise', ['P0001', 'select probe_raise($1)']],
  ])(
    'a real %s error keeps route, status, code and frames, no values',
    async (route, expected) => {
      const log = await logOf(`/api/v1/probe/${route}`);
      for (const part of [
        ...expected,
        `GET /api/v1/probe/${route} -> 500 COMMON_INTERNAL_ERROR`,
        'log-child.ts',
      ]) {
        expect(log).toContain(part);
      }
      expect(log).not.toMatch(PERSONAL);
    },
  );

  it('a thrown string is not printed', async () => {
    const log = await logOf('/api/v1/probe/thrown-string');
    expect(log).toContain('Non-error thrown (string)');
    expect(log).not.toMatch(PERSONAL);
  });

  it('an error object logged through the Nest Logger is safe', async () => {
    const log = await logOf('/api/v1/probe/log-object', {}, 200);
    expect(log).toContain('22P02');
    expect(log).not.toMatch(PERSONAL);
  });

  it.each([
    '/api/v1/nope?email=victim@mail.example',
    '/api/v1/nope?victim-secret',
    '/api/v1/nope?q=victim%40mail.example#frag',
    '/api/v1/nope/victim%40mail.example',
    '/api/v1/nope/victim%2540mail.example?a=%2540',
  ])('%s is not logged with its values', async (path) => {
    const log = await logOf(path, {}, 404);
    expect(log).toContain('-> 404 COMMON_NOT_FOUND');
    expect(log).toContain('/api/v1/nope');
    expect(log).not.toMatch(PERSONAL);
  });

  it('logs only the allowed request headers', async () => {
    const log = await logOf(
      '/health',
      {
        authorization: 'Bearer auth-secret',
        cookie: 'sid=cookie-secret',
        'x-api-key': 'key-secret',
        referer: 'https://app.example/reset?token=referer-secret',
        'x-user': 'victim@mail.example',
        'proxy-authorization': 'Basic proxy-secret',
        'user-agent': 'probe-agent (victim@mail.example)',
        'content-type': 'text/plain',
        'x-request-id': 'request-id-7',
        'x-forwarded-for': '203.0.113.7',
      },
      200,
    );
    for (const value of ['probe-agent', 'request-id-7', '203.0.113.7']) {
      expect(log).toContain(value);
    }
    expect(log).toContain('text/plain');
    expect(log).not.toMatch(
      /authorization|cookie|x-api-key|referer|x-user|app\.example/i,
    );
    expect(log).not.toMatch(PERSONAL);
  });

  it('hides the redirect location header', async () => {
    const log = await logOf('/api/v1/probe/redirect', {}, 302);
    expect(log).toContain('location');
    expect(log).not.toMatch(PERSONAL);
  });
});

/** The admin seed fails at startup: its query has the admin email as a parameter. */
describe('a startup failure in main.ts', () => {
  const noTables = Object.assign(new URL(dbUrl), {
    search: '?options=-c%20search_path%3Dnowhere',
  }).href;

  it.each([
    ['production', ''],
    ['test', ''],
    ['production', 'http://publickey@127.0.0.1:1/1'],
  ])(
    'NODE_ENV=%s, DSN %j: says why, without the admin email',
    async (mode, dsn) => {
      const result = await startOwn('src/main.ts', {
        NODE_ENV: mode,
        DATABASE_URL: noTables,
        SENTRY_DSN: dsn,
        PORT: String(await freePort()),
        FIRST_ADMIN_EMAIL: 'victim@mail.example',
        FIRST_ADMIN_PASSWORD: 'admin-pass-secret',
      });
      expect(await result.done).toBe(1);
      const log = `${result.stdout()}${result.stderr()}`;
      expect(log).toContain('42P01');
      expect(log).toContain('first-admin.seed');
      expect(log).not.toMatch(PERSONAL);
    },
    90_000,
  );
});
