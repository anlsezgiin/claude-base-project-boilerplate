// Mail jobs around a stop of the real app (src/main.ts). Fake mail server; needs db-e2e and redis-e2e.
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Queue } from 'bullmq';
import Redis from 'ioredis';
import {
  E2E_PG_URL,
  E2E_REDIS_URL,
  assertOwnPostgres,
  assertOwnRedis,
} from './e2e-env';
import { freePort, spawnTs } from './spawn-ts';

const RUN = `${Date.now().toString(36)}${randomBytes(3).toString('hex')}`;
const PREFIX = `e2e-shut-${RUN}`;

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

async function until(check: () => unknown, ms = 30_000): Promise<void> {
  const end = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > end) throw new Error('timed out');
    await sleep(50);
  }
}

let cwd: string;
let redis: Redis;
let queue: Queue;
let mail: Server;
let mailUrl: string;
/** Mail requests that wait for an answer of the test. */
let held: ServerResponse[] = [];
const apps: ReturnType<typeof spawnTs>[] = [];

beforeAll(async () => {
  await assertOwnRedis();
  await assertOwnPostgres();
  cwd = mkdtempSync(join(tmpdir(), 'mail-shutdown-'));
  redis = new Redis(E2E_REDIS_URL, { maxRetriesPerRequest: null });
  queue = new Queue('mail-send', { connection: redis, prefix: PREFIX });
  mail = createServer((req, res) => {
    req.resume();
    req.on('end', () => held.push(res));
  });
  await new Promise<void>((done) => mail.listen(0, '127.0.0.1', done));
  mailUrl = `http://127.0.0.1:${(mail.address() as AddressInfo).port}/`;
});

beforeEach(async () => {
  held = [];
  await queue.obliterate({ force: true });
});

afterEach(async () => {
  for (const app of apps.splice(0)) {
    app.child.kill('SIGKILL');
    await app.done;
  }
});

afterAll(async () => {
  await queue?.obliterate({ force: true });
  await queue?.close();
  await redis?.quit();
  mail?.closeAllConnections();
  mail?.close();
  rmSync(cwd, { recursive: true, force: true });
});

async function startApp() {
  await assertOwnRedis();
  await assertOwnPostgres();
  const port = await freePort();
  const app = spawnTs(
    'src/main.ts',
    [],
    {
      NODE_ENV: 'production',
      DATABASE_URL: E2E_PG_URL,
      REDIS_URL: E2E_REDIS_URL,
      JWT_SECRET: 'e2e-jwt-secret-0123456789-abcdefghij',
      RATE_LIMIT_REDIS_PREFIX: `e2e:${RUN}:shut:`,
      QUEUE_PREFIX: PREFIX,
      ZEPTOMAIL_URL: mailUrl,
      ZEPTOMAIL_TOKEN: 'Zoho-enczapikey secret-mail-token',
      MAIL_FROM_ADDRESS: 'no-reply@app.example',
      MAIL_FROM_NAME: 'App',
      PORT: String(port),
    },
    cwd,
  );
  apps.push(app);
  await until(
    () =>
      fetch(`http://127.0.0.1:${port}/health`).then(
        (res) => res.ok,
        () => false,
      ),
    45_000,
  );
  return app;
}

async function addMail(code = randomBytes(8).toString('hex')) {
  const job = await queue.add(
    'verify-email',
    { template: 'verify-email', to: 'victim@mail.example', code },
    { attempts: 3, backoff: { type: 'fixed', delay: 200 } },
  );
  const key = `mail:sent:verify-email:victim@mail.example:${code}`;
  return { job, code, key };
}

const answer = (res: ServerResponse, status = 201) => {
  res.writeHead(status);
  res.end(status < 300 ? '{"data":[]}' : '<html></html>');
};

/** Stops the app while the mail server still holds the request, then answers. */
async function stopDuringSend(status: number) {
  const app = await startApp();
  const sent = await addMail();
  await until(() => held.length === 1);
  expect(await redis.get(sent.key)).toBe(`sending:${sent.job.id}`);
  app.child.kill('SIGTERM');
  await sleep(1000);
  // It waits for the send that is under way.
  expect(app.child.exitCode).toBeNull();
  answer(held[0]!, status);
  await app.done;
  return { ...sent, log: `${app.stdout()}${app.stderr()}` };
}

it('SIGTERM during a good send gives one mail', async () => {
  const { job, log } = await stopDuringSend(201);
  expect(log).toContain('Mail sent');
  expect(await job.getState()).toBe('completed');
  await startApp();
  await sleep(2000);
  expect(held).toHaveLength(1);
}, 90_000);

it('SIGTERM during a failing send sends it again after a restart', async () => {
  const { job, key, log } = await stopDuringSend(502);
  expect(log).toContain('(HTTP 502)');
  expect(log).not.toMatch(/victim|secret-/);
  await startApp();
  await until(() => held.length === 2);
  answer(held[1]!);
  await until(async () => (await redis.get(key)) === 'sent');
  await until(async () => (await job.getState()) === 'completed');
}, 90_000);

it('a job cut off by SIGKILL is sent again', async () => {
  const app = await startApp();
  const { job, key } = await addMail();
  await until(() => held.length === 1);
  app.child.kill('SIGKILL');
  await app.done;
  expect(await redis.get(key)).toBe(`sending:${job.id}`);
  // Skips the wait of BullMQ: the job lock runs out and the job is marked as stalled.
  const base = `${PREFIX}:mail-send`;
  await redis.del(`${base}:${job.id}:lock`, `${base}:stalled-check`);
  await redis.sadd(`${base}:stalled`, job.id!);
  await startApp();
  await until(() => held.length === 2);
  answer(held[1]!);
  await until(async () => (await redis.get(key)) === 'sent');
  await until(async () => (await job.getState()) === 'completed');
  expect(await redis.ttl(key)).toBeGreaterThan(800);
}, 90_000);

it('two jobs with the same code send one mail', async () => {
  await startApp();
  const first = await addMail();
  await until(() => held.length === 1);
  const second = await addMail(first.code);
  await until(async () => (await second.job.getState()) === 'completed');
  answer(held[0]!);
  await until(async () => (await first.job.getState()) === 'completed');
  await sleep(1000);
  expect(held).toHaveLength(1);
  expect(await redis.get(first.key)).toBe('sent');
}, 90_000);

// The app's jobs remove themselves; a job stopped by a shutdown must still be sent first.
it('SIGTERM during a failing send keeps a self-removing job until it is sent', async () => {
  await startApp();
  const code = randomBytes(8).toString('hex');
  const job = await queue.add(
    'verify-email',
    { template: 'verify-email', to: 'victim@mail.example', code },
    {
      attempts: 3,
      backoff: { type: 'fixed', delay: 200 },
      removeOnComplete: true,
      removeOnFail: true,
    },
  );
  await until(() => held.length === 1);
  const app = apps[0]!;
  app.child.kill('SIGTERM');
  await sleep(500);
  answer(held[0]!, 502);
  await app.done;
  expect(await queue.getJob(job.id!)).toBeDefined();
  await startApp();
  await until(() => held.length === 2);
  answer(held[1]!);
  await until(async () => !(await queue.getJob(job.id!)));
}, 90_000);
