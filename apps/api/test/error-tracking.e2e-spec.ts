// Error tracking against a local fake Sentry that keeps the raw request bodies. The real Sentry is never contacted.
// Needs its own Postgres and Redis (`docker compose up -d --wait db-e2e redis-e2e`); see e2e-env.ts.
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import { createServer as createNetServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';
import {
  E2E_PG_URL,
  E2E_REDIS_URL as REDIS_URL,
  assertOwnPostgres,
  assertOwnRedis,
} from './e2e-env';

const API_DIR = resolve(__dirname, '..');
const RUN = `${Date.now().toString(36)}${randomBytes(3).toString('hex')}`;

interface FakeServer {
  url: string;
  bodies: string[];
  close: () => Promise<void>;
}

async function serve(
  handler: (req: IncomingMessage, res: ServerResponse) => void = (_req, res) =>
    res.end('{}'),
): Promise<FakeServer> {
  const bodies: string[] = [];
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const raw = Buffer.concat(chunks);
      const body = (
        req.headers['content-encoding'] === 'gzip' ? gunzipSync(raw) : raw
      ).toString('utf8');
      bodies.push(`${JSON.stringify(req.headers)}\n${body}`);
      handler(req, res);
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    bodies,
    close: () =>
      new Promise<void>((done) => {
        server.closeAllConnections();
        server.close(() => done());
      }),
  };
}

const dsnOf = (server: FakeServer) =>
  `${server.url.replace('http://', 'http://publickey@')}/1`;

/** Envelopes that carry an error event. */
const events = (server: FakeServer) =>
  server.bodies.filter((body) => body.includes('"type":"event"'));

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

async function waitFor(check: () => boolean, ms = 8000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out');
    await sleep(25);
  }
}

interface Child {
  code: number | null;
  signal: NodeJS.Signals | null;
  output: string;
  ms: number;
}

/** Runs a TS file in a new Node process, in an empty folder so no env file is loaded. */
function start(
  file: string,
  args: string[],
  env: Record<string, string>,
  cwd: string,
) {
  const began = Date.now();
  const child = spawn(
    process.execPath,
    [
      '-r',
      // Type checked: transpile-only turns type imports in decorators into real requires.
      require.resolve('ts-node/register'),
      join(API_DIR, file),
      ...args,
    ],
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
  let output = '';
  child.stdout.on('data', (chunk: Buffer) => (output += chunk.toString()));
  child.stderr.on('data', (chunk: Buffer) => (output += chunk.toString()));
  const done = new Promise<Child>((finish) => {
    const killer = setTimeout(() => child.kill('SIGKILL'), 40_000);
    child.on('close', (code, signal) => {
      clearTimeout(killer);
      finish({ code, signal, output, ms: Date.now() - began });
    });
  });
  return { child, done, text: () => output };
}

let emptyDir: string;
let sentry: FakeServer;
/** Sentry that accepts a connection and never answers. */
let blackhole: FakeServer;

beforeAll(async () => {
  await assertOwnRedis();
  await assertOwnPostgres();
  emptyDir = mkdtempSync(join(tmpdir(), 'error-tracking-'));
  sentry = await serve();
  blackhole = await serve(() => undefined);
});

afterAll(async () => {
  await sentry.close();
  await blackhole.close();
  rmSync(emptyDir, { recursive: true, force: true });
});

beforeEach(() => {
  sentry.bodies.length = 0;
});

const run = (mode: string, env: Record<string, string>) =>
  start('test/fixtures/error-child.ts', [mode], env, emptyDir).done;

describe('what reaches Sentry', () => {
  it.each(['string', 'object', 'frozen', 'circular', 'drizzle'])(
    'sends one scrubbed event for a %s',
    async (mode) => {
      const result = await run(mode, { SENTRY_DSN: dsnOf(sentry) });
      expect(result.output).toBe('');
      expect(result.code).toBe(0);
      expect(events(sentry)).toHaveLength(1);
      expect(sentry.bodies.join()).not.toMatch(/secret|mail\.example/i);
    },
  );

  it('sends a real Drizzle and pg error with frames and without the value', async () => {
    const result = await run('pg', {
      SENTRY_DSN: dsnOf(sentry),
      PG_URL: E2E_PG_URL,
    });
    expect(result.output).toBe('');
    expect(events(sentry)).toHaveLength(1);
    const payload = sentry.bodies.join();
    expect(payload).not.toMatch(/secret|mail\.example/);
    expect(payload).toContain('"error_code":"22P02"');
    // Both the Drizzle error and its pg cause keep their trace.
    expect(payload.match(/"stacktrace":\{"frames":\[\{/g)).toHaveLength(2);
  }, 30_000);

  it('keeps the Postgres error code of a Drizzle error', async () => {
    await run('drizzle', { SENTRY_DSN: dsnOf(sentry) });
    expect(sentry.bodies.join()).toContain('"error_code":"23505"');
  });

  it.each(['uncaught', 'rejection', 'rejection-string'])(
    '%s: one event, exit code 1',
    async (mode) => {
      const result = await run(mode, { SENTRY_DSN: dsnOf(sentry) });
      expect(result.code).toBe(1);
      expect(events(sentry)).toHaveLength(1);
      expect(sentry.bodies.join()).not.toMatch(/secret|mail\.example/i);
    },
  );

  it('uncaught exception with a dead Sentry still ends', async () => {
    const result = await run('uncaught', { SENTRY_DSN: dsnOf(blackhole) });
    expect(result.code).toBe(1);
    expect(result.ms).toBeLessThan(15_000);
  }, 30_000);

  it.each(['', '   '])('DSN %j: nothing is sent', async (dsn) => {
    const result = await run('frozen', { SENTRY_DSN: dsn });
    expect(result.code).toBe(0);
    expect(result.output).toBe('');
    expect(sentry.bodies).toEqual([]);
  });

  it('a URL that is not a DSN does not break the process', async () => {
    const result = await run('frozen', { SENTRY_DSN: sentry.url });
    expect(result.code).toBe(0);
    expect(sentry.bodies).toEqual([]);
  });
});

describe('uncaught errors', () => {
  const MODES = [
    'uncaught',
    'rejection',
    'rejection-string',
    'rejection-object',
    'query',
    'query-rejection',
  ];

  /** Safe text and exit code 1. A plain message stays in the server log, values do not. */
  const expectSafeExit = (result: Child) => {
    expect(result.code).toBe(1);
    expect(result.output).toContain('Uncaught error:');
    expect(result.output).not.toMatch(
      /mail\.example|detail-secret|rejected-secret-string/i,
    );
  };

  it.each(MODES)('%s: safe text and one fatal event', async (mode) => {
    const result = await run(mode, { SENTRY_DSN: dsnOf(sentry) });
    expectSafeExit(result);
    expect(events(sentry)).toHaveLength(1);
    expect(events(sentry)[0]).toContain('"level":"fatal"');
    expect(events(sentry)[0]).toContain('"handled":false');
    expect(sentry.bodies.join()).not.toMatch(/secret|mail\.example/i);
  });

  it.each(MODES)('%s without a DSN: safe text, exit 1', async (mode) => {
    const result = await run(mode, { SENTRY_DSN: '' });
    expectSafeExit(result);
    expect(sentry.bodies).toEqual([]);
  });

  it('keeps SQL, code and frames of a failed query on stderr', async () => {
    const result = await run('query', { SENTRY_DSN: '' });
    expect(result.output).toContain('select 1 where email = $1');
    expect(result.output).toContain('database error 23505');
    expect(result.output).toContain('error-child.ts');
  });

  it('two crashes in a row with a dead Sentry still end', async () => {
    const result = await run('twice', { SENTRY_DSN: dsnOf(blackhole) });
    expectSafeExit(result);
    expect(result.ms).toBeLessThan(15_000);
  }, 30_000);

  it('two crashes in a row: one fatal event, for the first', async () => {
    const result = await run('twice', { SENTRY_DSN: dsnOf(sentry) });
    expectSafeExit(result);
    expect(events(sentry)).toHaveLength(1);
  });
});

/** Env of the real main.ts and migrate.ts. */
const appEnv = (extra: Record<string, string>) => ({
  NODE_ENV: 'test',
  DATABASE_URL: 'postgres://postgres:url-secret@127.0.0.1:1/app',
  REDIS_URL,
  JWT_SECRET: 'e2e-jwt-secret-0123456789-abcdefghij',
  JWT_EXPIRATION: '15m',
  JWT_REFRESH_EXPIRATION: '7d',
  RATE_LIMIT_REDIS_PREFIX: `e2e:${RUN}:err:`,
  QUEUE_PREFIX: `e2e-err-${RUN}`,
  ...extra,
});

async function freePort(): Promise<number> {
  const server = createNetServer();
  await new Promise<void>((done) => server.listen(0, done));
  const { port } = server.address() as AddressInfo;
  await new Promise<void>((done) => server.close(() => done()));
  return port;
}

describe('main.ts and migrate.ts', () => {
  const migrationsDir = () => {
    const dir = mkdtempSync(join(emptyDir, 'migrate-'));
    mkdirSync(join(dir, 'drizzle', 'meta'), { recursive: true });
    writeFileSync(
      join(dir, 'drizzle', 'meta', '_journal.json'),
      '{"version":"7","dialect":"postgresql","entries":[]}',
    );
    return dir;
  };

  const migrate = (dsn: string) =>
    start('src/migrate.ts', [], appEnv({ SENTRY_DSN: dsn }), migrationsDir())
      .done;

  it('reports a failed migration once and exits 1', async () => {
    const result = await migrate(dsnOf(sentry));
    expect(result.code).toBe(1);
    expect(result.output).toContain('ECONNREFUSED');
    expect(events(sentry)).toHaveLength(1);
    expect(sentry.bodies.join()).not.toContain('url-secret');
  }, 60_000);

  it('ends in time when a migration fails and Sentry never answers', async () => {
    const result = await migrate(dsnOf(blackhole));
    expect(result.code).toBe(1);
    expect(result.ms).toBeLessThan(20_000);
  }, 60_000);

  /** The port is already in use, so `app.listen` fails. */
  async function portTaken(dsn: string): Promise<Child> {
    const taken = createNetServer();
    await new Promise<void>((done) => taken.listen(0, done));
    const { port } = taken.address() as AddressInfo;
    const env = appEnv({ SENTRY_DSN: dsn, PORT: String(port) });
    const result = await start('src/main.ts', [], env, emptyDir).done;
    await new Promise<void>((done) => taken.close(() => done()));
    return result;
  }

  it('reports a startup failure once and exits 1', async () => {
    const result = await portTaken(dsnOf(sentry));
    expect(result.code).toBe(1);
    expect(result.output).toContain('EADDRINUSE');
    expect(events(sentry)).toHaveLength(1);
  }, 60_000);

  it('ends in time on a startup failure when Sentry never answers', async () => {
    const result = await portTaken(dsnOf(blackhole));
    expect(result.code).toBe(1);
    expect(result.output).toContain('EADDRINUSE');
    expect(result.ms).toBeLessThan(30_000);
  }, 60_000);

  it('reports bad env vars once and exits 1', async () => {
    const env = appEnv({
      SENTRY_DSN: dsnOf(sentry),
      NODE_ENV: 'production',
      JWT_SECRET: 'short',
      PORT: String(await freePort()),
    });
    const result = await start('src/main.ts', [], env, emptyDir).done;
    expect(result.code).toBe(1);
    expect(result.output).toContain('JWT_SECRET');
    expect(events(sentry)).toHaveLength(1);
  }, 60_000);

  it.each([
    ['answers', () => dsnOf(sentry)],
    ['never answers', () => dsnOf(blackhole)],
  ])(
    'stops on SIGTERM with a pending report when Sentry %s',
    async (name, dsn) => {
      const preload = join(emptyDir, `report-${name.length}.js`);
      // Reports one error as soon as the app answers on its port.
      writeFileSync(
        preload,
        // Worker threads (pino-pretty) load this too, and they have no app.
        `const timer = require('node:worker_threads').isMainThread && setInterval(async () => {
  try {
    await fetch('http://127.0.0.1:' + process.env.PORT + '/health');
  } catch {
    return;
  }
  clearInterval(timer);
  const key = Object.keys(require.cache).find((k) => k.endsWith('error-tracking/error-tracking.ts'));
  require.cache[key].exports.reportError(new Error('x'));
  process.stdout.write('REPORTED');
}, 100);`,
      );
      const env = appEnv({
        SENTRY_DSN: dsn(),
        PORT: String(await freePort()),
        NODE_OPTIONS: `-r ${preload}`,
      });
      const app = start('src/main.ts', [], env, emptyDir);
      await waitFor(() => app.text().includes('REPORTED'), 30_000).catch(
        (error: unknown) => {
          app.child.kill('SIGKILL');
          throw new Error(`${String(error)}: ${app.text().slice(0, 900)}`);
        },
      );
      const began = Date.now();
      app.child.kill('SIGTERM');
      const result = await app.done;
      expect(result.signal ?? result.code).toBe('SIGTERM');
      expect(Date.now() - began).toBeLessThan(8000);
    },
    60_000,
  );
});

describe('HTTP errors', () => {
  let app: import('@nestjs/platform-express').NestExpressApplication;
  let base: string;

  beforeAll(async () => {
    process.env.SENTRY_DSN = dsnOf(sentry);
    const { initErrorTracking } =
      await import('../src/modules/shared/error-tracking/error-tracking');
    initErrorTracking();
    const common = await import('@nestjs/common');
    const { Test } = await import('@nestjs/testing');
    const { HttpExceptionFilter } =
      await import('../src/modules/shared/common/filters/http-exception.filter');

    class Probe {
      boom(): never {
        throw new Error('params: handler-secret@mail.example');
      }
      missing(): never {
        throw new common.NotFoundException();
      }
      body(): object {
        return {};
      }
    }
    const route = (name: keyof Probe, decorator: MethodDecorator) =>
      decorator(
        Probe.prototype,
        name,
        Object.getOwnPropertyDescriptor(Probe.prototype, name)!,
      );
    route('boom', common.Post('boom/:id'));
    route('missing', common.Get('missing'));
    route('body', common.Post('body'));
    common.Controller('probe')(Probe);

    const moduleRef = await Test.createTestingModule({
      controllers: [Probe],
    }).compile();
    app = moduleRef.createNestApplication({ bodyParser: false, logger: false });
    app.useBodyParser('json', { limit: '1kb' });
    app.useGlobalFilters(new HttpExceptionFilter());
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();
  });

  afterAll(async () => {
    await app?.close();
    delete process.env.SENTRY_DSN;
  });

  const send = (path: string, init: RequestInit = {}) =>
    fetch(`${base}${path}`, {
      method: 'POST',
      ...init,
      headers: { 'content-type': 'application/json', ...init.headers },
    });

  it('sends a 500 once, with the route pattern and no request data', async () => {
    const res = await send('/probe/boom/path-secret?token=query-secret', {
      headers: {
        authorization: 'Bearer auth-secret',
        cookie: 'sid=cookie-secret',
        'x-api-key': 'key-secret',
        'x-forwarded-for': '203.0.113.77',
        'user-agent': 'agent-secret',
      },
      body: JSON.stringify({ password: 'body-secret' }),
    });
    expect(res.status).toBe(500);
    await waitFor(() => events(sentry).length > 0);
    await sleep(300);
    expect(events(sentry)).toHaveLength(1);
    const all = sentry.bodies.join();
    expect(all).not.toMatch(/secret|203\.0\.113\.77|mail\.example/);
    expect(all).toContain('"route":"/probe/boom/:id"');
  });

  it.each([
    ['a 404', '/probe/missing', { method: 'GET' }, 404],
    ['an unknown route', '/nope?x=1', { method: 'GET' }, 404],
    ['malformed JSON', '/probe/body', { body: '{"a":' }, 400],
    [
      'a body over the limit',
      '/probe/body',
      { body: JSON.stringify({ a: 'x'.repeat(5000) }) },
      413,
    ],
    ['a bad percent escape', '/probe/boom/%E0%A4%A', {}, 400],
    [
      'an unknown charset',
      '/probe/body',
      {
        body: '{}',
        headers: { 'content-type': 'application/json;charset=no' },
      },
      415,
    ],
  ])('does not send %s', async (_name, path, init, status) => {
    const res = await send(path, init);
    await sleep(300);
    expect({ status: res.status, events: events(sentry).length }).toEqual({
      status,
      events: 0,
    });
  });
});

describe('queue jobs', () => {
  const deliver = async (responses: number[]): Promise<number> => {
    const { Queue, Worker } = await import('bullmq');
    const { WebhookDeliveryProcessor } =
      await import('../src/modules/platform/webhooks/queue/webhook-delivery.processor');
    let hits = 0;
    const receiver = await serve((_req, res) => {
      res.statusCode = responses[Math.min(hits, responses.length - 1)]!;
      hits += 1;
      res.end();
    });
    const config = {
      get: (key: string) => (key === 'URL' ? receiver.url : 'whsec'),
    };
    const processor = new WebhookDeliveryProcessor(config as never);
    const name = `err-${RUN}-${randomBytes(4).toString('hex')}`;
    const connection = { url: REDIS_URL, maxRetriesPerRequest: null };
    const queue = new Queue(name, { connection });
    const worker = new Worker(name, (job) => processor.process(job), {
      connection,
    });
    let settled = false;
    worker.on('failed', (job, error) => {
      processor.onFailed(job, error);
      if (job?.finishedOn) settled = true;
    });
    worker.on('completed', () => (settled = true));
    await queue.add(
      'deliver',
      {
        endpoint: { urlEnvVar: 'URL', secretEnvVar: 'SECRET' },
        chunkIndex: 0,
        chunkCount: 1,
        items: ['item-secret'],
      },
      { attempts: 3, backoff: { type: 'fixed', delay: 100 } },
    );
    await waitFor(() => settled, 15_000);
    await sleep(400);
    await worker.close();
    await queue.obliterate({ force: true });
    await queue.close();
    await receiver.close();
    return hits;
  };

  it('reports a job once, after the last of three attempts', async () => {
    expect(await deliver([500])).toBe(3);
    expect(events(sentry)).toHaveLength(1);
    expect(sentry.bodies.join()).not.toContain('item-secret');
  }, 30_000);

  it('reports an UnrecoverableError at once', async () => {
    expect(await deliver([400])).toBe(1);
    expect(events(sentry)).toHaveLength(1);
  }, 30_000);

  it('says nothing when the second try works', async () => {
    expect(await deliver([500, 200])).toBe(2);
    expect(events(sentry)).toHaveLength(0);
  }, 30_000);
});
