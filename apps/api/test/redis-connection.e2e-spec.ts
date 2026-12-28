// How the real app treats Redis and database URLs, and their passwords. Needs db-e2e and redis-e2e; see e2e-env.ts.
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import {
  createConnection,
  createServer as createNetServer,
  type AddressInfo,
  type Server,
  type Socket,
} from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  E2E_PG_URL,
  E2E_REDIS_URL,
  assertOwnPostgres,
  assertOwnRedis,
} from './e2e-env';
import { freePort, spawnTs } from './spawn-ts';

const RUN = `${Date.now().toString(36)}${randomBytes(3).toString('hex')}`;
const LEFT = 'Zq9left';
const RIGHT = 'Zq9right';
const PARTS = new RegExp(`${LEFT}|${RIGHT}`);

let cwd: string;

beforeAll(async () => {
  await assertOwnRedis();
  await assertOwnPostgres();
  cwd = mkdtempSync(join(tmpdir(), 'redis-connection-'));
});

afterAll(() => rmSync(cwd, { recursive: true, force: true }));

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** Jest runs tests after a failed hook, so every app start checks the servers again. */
async function startApp(file: string, extra: Record<string, string>) {
  await assertOwnRedis();
  await assertOwnPostgres();
  const port = await freePort();
  const app = spawnTs(
    file,
    [],
    {
      NODE_ENV: 'production',
      DATABASE_URL: E2E_PG_URL,
      REDIS_URL: E2E_REDIS_URL,
      JWT_SECRET: 'e2e-jwt-secret-0123456789-abcdefghij',
      RATE_LIMIT_REDIS_PREFIX: `e2e:${RUN}:conn:`,
      QUEUE_PREFIX: `e2e-conn-${RUN}-${port}`,
      PORT: String(port),
      ...extra,
    },
    cwd,
  );
  const output = () => `${app.stdout()}${app.stderr()}`;
  const waitFor = async (check: () => boolean, ms = 40_000) => {
    const end = Date.now() + ms;
    while (!check()) {
      if (Date.now() > end || app.child.exitCode !== null) return false;
      await sleep(50);
    }
    return true;
  };
  const stop = async () => {
    app.child.kill('SIGKILL');
    await app.done;
  };
  return {
    ...app,
    url: `http://127.0.0.1:${port}`,
    output,
    waitFor,
    stop,
  };
}

describe('a REDIS_URL that cannot be used', () => {
  const hostPart = '@127.0.0.1:56379';

  it.each([
    ['/', `redis://:${LEFT}/${RIGHT}${hostPart}`],
    ['?', `redis://:${LEFT}?${RIGHT}${hostPart}`],
    ['#', `redis://:${LEFT}#${RIGHT}${hostPart}`],
    ['%', `redis://:${LEFT}%${RIGHT}${hostPart}`],
    ['a user and /', `redis://default:${LEFT}/${RIGHT}${hostPart}`],
    ['another scheme', `http://:${LEFT}${RIGHT}${hostPart}`],
  ])(
    'with %s stops the startup and prints no part of the password',
    async (_name, REDIS_URL) => {
      const app = await startApp('src/main.ts', { REDIS_URL });
      expect(await app.done).toBe(1);
      expect(app.output()).toContain('REDIS_URL: must be a valid redis://');
      expect(app.output()).not.toMatch(PARTS);
    },
    90_000,
  );

  // Known gap: the digits parse as a port, so the app starts. See tasks/corrections/log-personal-data.md.
  it.each(['/', '?', '#'])(
    'with %s after digits prints no part of the password',
    async (mark) => {
      const app = await startApp('src/main.ts', {
        REDIS_URL: `redis://default:4444${mark}${RIGHT}${hostPart}`,
      });
      await Promise.race([app.done, sleep(15_000)]);
      await app.stop();
      expect(app.output()).not.toMatch(PARTS);
    },
    90_000,
  );
});

describe('a DATABASE_URL that cannot be parsed', () => {
  it.each(['/', '?', '#', '%'])(
    'with %s in the password prints no part of it',
    async (mark) => {
      const app = await startApp('src/main.ts', {
        DATABASE_URL: `postgres://e2e:${LEFT}${mark}${RIGHT}@127.0.0.1:55432/e2e`,
        FIRST_ADMIN_EMAIL: 'victim@mail.example',
        FIRST_ADMIN_PASSWORD: 'admin-pass-secret',
      });
      expect(await app.done).toBe(1);
      expect(app.output()).not.toMatch(PARTS);
      expect(app.output()).not.toMatch(/victim|admin-pass-secret/);
    },
    90_000,
  );
});

describe('a refused Redis login', () => {
  it('is logged by every client, queue and worker, without the password', async () => {
    const url = Object.assign(new URL(E2E_REDIS_URL), {
      password: `${LEFT}${RIGHT}`,
    }).href;
    const app = await startApp('test/fixtures/log-child.ts', {
      REDIS_URL: url,
    });
    await app.waitFor(() => app.stdout().includes('LISTENING'));
    // A request too: its rate limit fails and goes through the exception filter.
    const request = fetch(`${app.url}/api/v1/queues`, {
      signal: AbortSignal.timeout(20_000),
    }).catch(() => undefined);
    const contexts = [
      '"context":"Redis"',
      '"context":"Redis rate limit"',
      '"context":"Queue mail-send"',
      '"context":"Queue webhook-delivery"',
      'Mail worker error',
      'Webhook worker error',
    ];
    await app.waitFor(
      () => contexts.every((context) => app.output().includes(context)),
      20_000,
    );
    await request;
    await app.stop();
    const log = app.output();
    for (const context of contexts) expect(log).toContain(context);
    expect(log).toContain('WRONGPASS');
    expect(log).not.toMatch(PARTS);
    expect(log).not.toMatch(/"command"|command:|args:/);
  }, 90_000);
});

describe('working connections', () => {
  /** Both queues deliver, and both have an error listener. */
  async function expectBothQueues(redisUrl: string): Promise<void> {
    const received: string[] = [];
    const hook = createServer((req, res) => {
      received.push(String(req.headers['x-webhook-signature'] ?? req.url));
      res.end();
    });
    await new Promise<void>((done) => hook.listen(0, '127.0.0.1', done));
    const { port } = hook.address() as AddressInfo;
    const app = await startApp('test/fixtures/log-child.ts', {
      REDIS_URL: redisUrl,
      PROBE_HOOK_URL: `http://127.0.0.1:${port}/hook`,
      PROBE_HOOK_SECRET: 'probe-hook-secret',
    });
    try {
      expect(await app.waitFor(() => app.stdout().includes('LISTENING'))).toBe(
        true,
      );
      const res = await fetch(`${app.url}/api/v1/queues`, {
        signal: AbortSignal.timeout(15_000),
      }).catch((error: unknown) => {
        const failed = app
          .output()
          .split('\n')
          .filter((line) => line.includes('ENOTFOUND'));
        throw new Error(`${String(error)}\n${failed.slice(0, 2).join('\n')}`);
      });
      const { data } = (await res.json()) as {
        data: { name: string; listeners: number }[];
      };
      expect(data.map((queue) => queue.name)).toEqual([
        'mail-send',
        'webhook-delivery',
      ]);
      for (const queue of data) expect(queue.listeners).toBeGreaterThan(0);
      await app.waitFor(
        () => received.length > 0 && app.output().includes('not sent'),
        15_000,
      );
      expect(received).toHaveLength(1);
      // The mail worker took its job: ZeptoMail is not set, so it only warns.
      expect(app.output()).toContain('Mail not configured');
      expect(app.output()).toContain('"context":"Queue mail-send"');
      expect(app.output()).toContain('"context":"Queue webhook-delivery"');
      expect(app.output()).not.toMatch(/emit-secret|victim/);
      const ready = await fetch(`${app.url}/health/ready`);
      expect(ready.status).toBe(200);
    } finally {
      await app.stop();
      hook.closeAllConnections();
      await new Promise<void>((done) => hook.close(() => done()));
    }
  }

  /** A TCP server on one address; returns its port and a close call. */
  async function listen(host: string, onSocket: (socket: Socket) => void) {
    const sockets = new Set<Socket>();
    const server: Server = createNetServer((socket) => {
      sockets.add(socket);
      socket.on('error', () => socket.destroy());
      onSocket(socket);
    });
    await new Promise<void>((done) => server.listen(0, host, done));
    return {
      port: (server.address() as AddressInfo).port,
      close: () => {
        for (const socket of sockets) socket.destroy();
        server.close();
      },
    };
  }

  it('queues work on the normal address', async () => {
    await expectBothQueues(E2E_REDIS_URL);
  }, 90_000);

  /** The e2e Redis only listens on 127.0.0.1, so this forwards from ::1. */
  async function withIpv6Redis(use: (url: string) => Promise<void>) {
    const target = new URL(E2E_REDIS_URL);
    const proxy = await listen('::1', (socket) => {
      const redis = createConnection(Number(target.port), target.hostname);
      redis.on('error', () => socket.destroy());
      socket.pipe(redis).pipe(socket);
    });
    try {
      await use(`redis://:e2e@[::1]:${proxy.port}`);
    } finally {
      proxy.close();
    }
  }

  it('the cache and rate limit clients work on an IPv6 address', async () => {
    await withIpv6Redis(async (REDIS_URL) => {
      const app = await startApp('test/fixtures/log-child.ts', { REDIS_URL });
      try {
        await app.waitFor(() => app.stdout().includes('LISTENING'));
        const ready = await fetch(`${app.url}/health/ready`, {
          signal: AbortSignal.timeout(10_000),
        });
        expect(ready.status).toBe(200);
      } finally {
        await app.stop();
      }
    });
  }, 90_000);

  // Known bug, older than this work: tasks/todo/queue-ipv6-redis-url.md.
  it.failing(
    'queues work on an IPv6 address',
    async () => {
      await withIpv6Redis(expectBothQueues);
    },
    90_000,
  );

  it('a rediss:// URL opens TLS on every connection', async () => {
    const firstBytes: number[] = [];
    const server = await listen('127.0.0.1', (socket) => {
      socket.once('data', (chunk: Buffer) => {
        firstBytes.push(chunk[0]!);
        socket.destroy();
      });
    });
    const app = await startApp('test/fixtures/log-child.ts', {
      REDIS_URL: `rediss://:${LEFT}@127.0.0.1:${server.port}`,
    });
    await app.waitFor(() => firstBytes.length >= 6, 25_000);
    await app.stop();
    server.close();
    expect(firstBytes.length).toBeGreaterThanOrEqual(6);
    // 22 is the TLS handshake. A plain client would start with `*`.
    expect([...new Set(firstBytes)]).toEqual([22]);
    expect(app.output()).not.toMatch(PARTS);
  }, 90_000);
});
