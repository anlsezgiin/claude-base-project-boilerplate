// Broken mail answers against the real app and queue. Fake mail and Sentry servers; needs db-e2e and redis-e2e.
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import {
  E2E_PG_URL,
  E2E_REDIS_URL,
  assertOwnPostgres,
  assertOwnRedis,
} from './e2e-env';
import { freePort, spawnTs } from './spawn-ts';

const RUN = `${Date.now().toString(36)}${randomBytes(3).toString('hex')}`;
const TOKEN = 'Zoho-enczapikey secret-mail-token';
const PRIVATE = /secret-|victim/;

type Answer = (res: ServerResponse) => void;

const reply =
  (status: number, body: string, type = 'application/json'): Answer =>
  (res) => {
    res.writeHead(status, { 'content-type': type });
    res.end(body);
  };
const badGateway = reply(502, '<html>Bad gateway</html>', 'text/html');
const sent = reply(201, '{"data":[]}');

async function serve(handler: (body: string, res: ServerResponse) => void) {
  const server = createServer((req: IncomingMessage, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const raw = Buffer.concat(chunks);
      const gzip = req.headers['content-encoding'] === 'gzip';
      handler((gzip ? gunzipSync(raw) : raw).toString('utf8'), res);
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return {
    port: (server.address() as AddressInfo).port,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

let cwd: string;
let app: ReturnType<typeof spawnTs>;
let base: string;
let mail: Awaited<ReturnType<typeof serve>>;
let sentry: Awaited<ReturnType<typeof serve>>;
/** One answer per mail request; the last one repeats. */
let answers: Answer[] = [];
let mails: string[] = [];
let reports: string[] = [];

const output = () => `${app.stdout()}${app.stderr()}`;

async function waitFor(check: () => boolean, ms = 30_000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end || app.child.exitCode !== null) {
      throw new Error(`no result: ${output().slice(-3000)}`);
    }
    await sleep(50);
  }
}

beforeAll(async () => {
  await assertOwnRedis();
  await assertOwnPostgres();
  cwd = mkdtempSync(join(tmpdir(), 'mail-failure-'));
  mail = await serve((body, res) => {
    const answer = answers[Math.min(mails.length, answers.length - 1)]!;
    mails.push(body);
    answer(res);
  });
  sentry = await serve((body, res) => {
    reports.push(body);
    res.end('{}');
  });
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  app = spawnTs(
    'test/fixtures/log-child.ts',
    [],
    {
      NODE_ENV: 'production',
      DATABASE_URL: E2E_PG_URL,
      REDIS_URL: E2E_REDIS_URL,
      JWT_SECRET: 'e2e-jwt-secret-0123456789-abcdefghij',
      RATE_LIMIT_REDIS_PREFIX: `e2e:${RUN}:mail:`,
      QUEUE_PREFIX: `e2e-mail-${RUN}`,
      QUEUE_DEFAULT_ATTEMPTS: '3',
      QUEUE_DEFAULT_BACKOFF_MS: '200',
      ZEPTOMAIL_URL: `http://127.0.0.1:${mail.port}/v1.1/email`,
      ZEPTOMAIL_TOKEN: TOKEN,
      MAIL_FROM_ADDRESS: 'no-reply@app.example',
      MAIL_FROM_NAME: 'App',
      SENTRY_DSN: `http://publickey@127.0.0.1:${sentry.port}/1`,
      PORT: String(port),
    },
    cwd,
    // One app for the whole file, and the two 30 s cases take over a minute.
    300_000,
  );
  await waitFor(() => app.stdout().includes('LISTENING'), 45_000);
}, 60_000);

afterAll(async () => {
  app?.child.kill('SIGKILL');
  await app?.done;
  mail?.close();
  sentry?.close();
  rmSync(cwd, { recursive: true, force: true });
});

/** Queues one mail and returns a reader for the log written since then. */
async function queueMail(script: Answer[]): Promise<() => string> {
  answers = script;
  mails = [];
  reports = [];
  const from = app.stdout().length;
  const res = await fetch(`${base}/api/v1/queues`, {
    signal: AbortSignal.timeout(10_000),
  });
  expect(res.status).toBe(200);
  return () => `${app.stdout().slice(from)}${app.stderr()}`;
}

/** One per failed send: the start of the mail service's own log line. */
const SERVICE_ERROR = '"msg":"Failed to send \\"';
const count = (text: string, part: string) => text.split(part).length - 1;

async function expectAlive(): Promise<void> {
  expect(app.child.exitCode).toBeNull();
  expect((await fetch(`${base}/health`)).status).toBe(200);
}

it('an HTML 502 fails the job, a retry succeeds, the process lives', async () => {
  const log = await queueMail([badGateway, badGateway, sent]);
  await waitFor(() => log().includes('Mail sent'));
  expect(mails).toHaveLength(3);
  expect(log()).toContain('(HTTP 502)');
  expect(log()).toContain('failed (attempt 1/3)');
  expect(log()).toContain('failed (attempt 2/3)');
  expect(log()).not.toContain('<html');
  expect(log()).not.toMatch(PRIVATE);
  expect(reports.join()).not.toContain('"type":"event"');
  await expectAlive();
}, 60_000);

/** The verification code the probe route put in the mail body. */
const codeIn = (body: string): string => /\d{13}/.exec(body)![0];

it('a 401 keeps email, code and token out of the log and Sentry', async () => {
  const echo: Answer = (res) => {
    const message = `victim@mail.example ${codeIn(mails.at(-1)!)} ${TOKEN} secret-detail`;
    const error = { code: 'TM_3601', message, details: [message] };
    reply(401, JSON.stringify({ error }))(res);
  };
  const log = await queueMail([echo]);
  await waitFor(() => reports.join().includes('"type":"event"'));
  await sleep(500);
  // The verification code is the one the probe sent in the mail body.
  const code = codeIn(mails[0]!);
  expect(mails).toHaveLength(3);
  expect(log()).toContain('(HTTP 401)');
  expect(log()).toContain('TM_3601');
  expect(count(reports.join(), '"type":"event"')).toBe(1);
  for (const text of [log(), reports.join()]) {
    expect(text).not.toMatch(PRIVATE);
    expect(text).not.toContain(code);
  }
  await expectAlive();
}, 60_000);

it.each([
  ['200 with HTML', reply(200, '<html></html>', 'text/html')],
  ['an empty 200', reply(200, '')],
  ['a cut connection', (res: ServerResponse) => void res.destroy()],
  [
    'an answer cut in the middle',
    (res: ServerResponse) => {
      res.writeHead(200, { 'content-length': '500' });
      res.write('{"data":', () => res.destroy());
    },
  ],
])(
  '%s is retried until a good answer',
  async (_name, broken) => {
    const log = await queueMail([broken, sent]);
    await waitFor(() => log().includes('Mail sent'));
    expect(mails).toHaveLength(2);
    expect(count(log(), SERVICE_ERROR)).toBe(1);
    expect(log()).not.toMatch(PRIVATE);
    await expectAlive();
  },
  60_000,
);

it.each([
  ['success', sent],
  ['HTML 502', badGateway],
])(
  'no answer fails after 30 s, and a late %s changes nothing',
  async (_name, late) => {
    let answered = false;
    const slow: Answer = (res) => {
      setTimeout(() => {
        late(res);
        answered = true;
      }, 32_000);
    };
    const log = await queueMail([slow, sent]);
    const began = Date.now();
    await waitFor(() => log().includes('TimeoutError'), 40_000);
    expect(Date.now() - began).toBeGreaterThan(29_500);
    await waitFor(() => answered && log().includes('Mail sent'), 25_000);
    await sleep(1000);
    expect(count(log(), 'Mail sent')).toBe(1);
    expect(count(log(), SERVICE_ERROR)).toBe(1);
    expect(log()).not.toMatch(PRIVATE);
    await expectAlive();
  },
  90_000,
);
