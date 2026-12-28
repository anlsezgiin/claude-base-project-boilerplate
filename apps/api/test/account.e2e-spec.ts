// The account routes against real Postgres and Redis. Needs db-e2e and redis-e2e; see e2e-env.ts.
import { createHash, generateKeyPairSync, randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Pool } from 'pg';
import {
  E2E_PG_URL,
  E2E_REDIS_URL,
  assertOwnPostgres,
  assertOwnRedis,
} from './e2e-env';

const RUN = `${Date.now().toString(36)}${randomBytes(3).toString('hex')}`;
/** Own database, so this schema push never meets the one of app.e2e-spec.ts. */
const DB = 'e2e_account';
const dbUrl = Object.assign(new URL(E2E_PG_URL), { pathname: `/${DB}` }).href;
const QUEUE_PREFIX = `e2e-acct-${RUN}`;

process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = dbUrl;
process.env.REDIS_URL = E2E_REDIS_URL;
process.env.JWT_SECRET = 'e2e-jwt-secret-0123456789-abcdefghij';
process.env.JWT_EXPIRATION = '15m';
process.env.JWT_REFRESH_EXPIRATION = '7d';
process.env.RATE_LIMIT_REDIS_PREFIX = `e2e:${RUN}:acct:`;
process.env.QUEUE_PREFIX = QUEUE_PREFIX;
process.env.QUEUE_DEFAULT_ATTEMPTS = '3';
process.env.QUEUE_DEFAULT_BACKOFF_MS = '100';
process.env.AUTH_DEBUG_RETURN_OTP = 'true';
process.env.GOOGLE_CLIENT_ID = 'e2e-google-client';
process.env.APPLE_BUNDLE_ID = 'com.example.e2e';
process.env.APPLE_TEAM_ID = 'TEAMID0123';
process.env.APPLE_KEY_ID = 'KEYID01234';
// Made now, never stored. Escaped line breaks, as in a one-line env value.
process.env.APPLE_PRIVATE_KEY = generateKeyPairSync('ec', {
  namedCurve: 'prime256v1',
})
  .privateKey.export({ type: 'pkcs8', format: 'pem' })
  .toString()
  .replaceAll('\n', '\\n');
process.env.ZEPTOMAIL_TOKEN = 'Zoho-enczapikey secret-mail-token';
process.env.MAIL_FROM_ADDRESS = 'no-reply@app.example';
process.env.MAIL_FROM_NAME = 'App';
for (const key of ['SWAGGER_ENABLED', 'CORS_ORIGIN', 'SENTRY_DSN']) {
  delete process.env[key];
}
for (const key of ['SWAGGER_BASIC_AUTH_USER', 'SWAGGER_BASIC_AUTH_PASSWORD']) {
  delete process.env[key];
}

// Fake Google/Apple ID tokens: base64url JSON. The Apple client secret stays real.
jest.mock('google-auth-library', () => ({
  OAuth2Client: jest.fn().mockImplementation((clientId: string) => ({
    verifyIdToken: async (options: { idToken: string }) => {
      const payload = JSON.parse(
        Buffer.from(options.idToken, 'base64url').toString('utf8'),
      ) as Record<string, unknown>;
      if (payload.aud !== clientId) throw new Error('Wrong recipient');
      return { getPayload: () => payload };
    },
  })),
}));

jest.mock('apple-signin-auth', () => {
  const real = jest.requireActual('apple-signin-auth');
  return {
    __esModule: true,
    default: {
      getClientSecret: (real.default ?? real).getClientSecret,
      verifyIdToken: async (idToken: string, options: { audience: string }) => {
        const payload = JSON.parse(
          Buffer.from(idToken, 'base64url').toString('utf8'),
        ) as Record<string, unknown>;
        if (payload.aud !== options.audience) throw new Error('bad audience');
        return payload;
      },
    },
  };
});

import { Logger, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { pushSchema } from 'drizzle-kit/api';
import { drizzle } from 'drizzle-orm/node-postgres';
import Redis from 'ioredis';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import {
  AUTH_CONSTANTS,
  AUTH_REDIS_KEYS,
} from '../src/modules/platform/auth/auth.constants';
import { MailQueueService } from '../src/modules/platform/mail/queue/mail-queue.service';
import {
  DOCS_PREFIX,
  configureVersioning,
} from '../src/modules/shared/common/config/app-versioning';
import { HttpExceptionFilter } from '../src/modules/shared/common/filters/http-exception.filter';
import { UserRepository } from '../src/modules/shared/database/repositories/user.repository';
import * as schema from '../src/modules/shared/database/schema';
import { setupSwagger } from '../src/swagger/setup-swagger';

let app: NestExpressApplication;
let pool: Pool;
let redis: Redis;
let mail: Server;
/** Status codes for the next mail requests; 201 when empty. */
let mailAnswers: number[] = [];
let mailRequests: string[] = [];
let ipSeq = 0;
let seq = 0;
let logs: string[] = [];

type AppleAnswer = () => Promise<Response>;
/** What the fake Apple answers, one per call. */
let appleAnswers: AppleAnswer[] = [];
let appleCalls: { path: string; form: Record<string, string> }[] = [];
const realFetch = global.fetch;

const json = (status: number, body: unknown): AppleAnswer => {
  return async () => new Response(JSON.stringify(body), { status });
};
const jwtFor = (claims: unknown) =>
  `head.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.sig`;
/** The token answer of Apple; its `id_token` names the Apple user of the code. */
const appleTokens = (idToken: unknown) =>
  json(200, { refresh_token: 'secret-refresh-token', id_token: idToken });
const appleOk = json(200, {});

const freshIp = () => {
  ipSeq += 1;
  return `10.77.${(ipSeq >> 8) & 255}.${ipSeq & 255}`;
};
const newEmail = (label: string) => {
  seq += 1;
  return `${label}.${RUN}.${seq}@e2e.example.com`;
};
const now = () => Math.floor(Date.now() / 1000);
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

type Method = 'get' | 'post' | 'patch' | 'delete';
const http = (method: Method, path: string, ip = freshIp()) =>
  request(app.getHttpServer())[method](path).set('X-Forwarded-For', ip);
const as = (token: string, method: Method, path: string, ip?: string) =>
  http(method, path, ip).auth(token, { type: 'bearer' });

const data = <T = Record<string, unknown>>(res: request.Response): T =>
  (res.body as { data: T }).data;
const code = (res: request.Response): string | undefined =>
  (res.body as { error?: { code: string } }).error?.code;

interface Session {
  accessToken: string;
  refreshToken: string;
  user: { id: number; email: string };
}

const query = async <T extends Record<string, unknown>>(
  text: string,
  values: unknown[] = [],
) => (await pool.query<T>(text, values)).rows;

const rowOf = async (id: number) =>
  (
    await query<Record<string, unknown>>('select * from users where id = $1', [
      id,
    ])
  )[0];

async function register(
  email = newEmail('user'),
  extra: Record<string, unknown> = {},
): Promise<Session & { password: string }> {
  const password = 'password123';
  const res = await http('post', '/api/v1/auth/register').send({
    email,
    password,
    ...extra,
  });
  expect(res.status).toBe(201);
  return { ...data<Session>(res), password };
}

const token = (payload: Record<string, unknown>) =>
  Buffer.from(JSON.stringify(payload)).toString('base64url');

type Provider = 'google' | 'apple';
const AUD = { google: 'e2e-google-client', apple: 'com.example.e2e' };

/** A new ID token for this person. `changes` overrides claims; undefined drops one. */
const idToken = (
  provider: Provider,
  email: string,
  changes: Record<string, unknown> = {},
) =>
  token({
    aud: AUD[provider],
    sub: `${provider}-${email}`,
    email,
    email_verified: true,
    iat: now(),
    ...changes,
  });

async function social(
  provider: Provider,
  email = newEmail(provider),
  extra: Record<string, unknown> = {},
  claims: Record<string, unknown> = {},
): Promise<Session> {
  const res = await http('post', `/api/v1/auth/${provider}`).send({
    idToken: idToken(provider, email, claims),
    ...extra,
  });
  expect({ status: res.status, body: res.body }).toMatchObject({
    status: 200,
  });
  return data<Session>(res);
}

const remove = (session: Session, body: object, ip?: string) =>
  as(session.accessToken, 'post', '/api/v1/users/me/delete', ip).send(body);

const me = (session: Session) =>
  as(session.accessToken, 'get', '/api/v1/users/me');

async function expectGone(session: Session): Promise<void> {
  expect(await rowOf(session.user.id)).toBeUndefined();
  expect((await me(session)).status).toBe(401);
  expect((await as(session.accessToken, 'get', '/api/v1/todos')).status).toBe(
    401,
  );
  const refresh = await http('post', '/api/v1/auth/refresh').send({
    refreshToken: session.refreshToken,
  });
  expect(refresh.status).toBe(401);
}

/** The account, its session and its refresh token are all still there. */
async function expectUntouched(session: Session): Promise<void> {
  expect((await me(session)).status).toBe(200);
  const refresh = await http('post', '/api/v1/auth/refresh').send({
    refreshToken: session.refreshToken,
  });
  expect(refresh.status).toBe(200);
}

beforeAll(async () => {
  // Before the first write: stop when a server is not ours.
  await assertOwnRedis();
  await assertOwnPostgres();
  const admin = new Pool({ connectionString: E2E_PG_URL });
  const found = await admin.query(
    'select 1 from pg_database where datname = $1',
    [DB],
  );
  if (found.rowCount === 0) await admin.query(`create database ${DB}`);
  await admin.end();
  pool = new Pool({ connectionString: dbUrl });
  const push = await pushSchema(schema, drizzle({ client: pool }));
  if (push.hasDataLoss) throw new Error('schema push would drop data');
  await push.apply();
  redis = new Redis(E2E_REDIS_URL);

  mail = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      mailRequests.push(body);
      res.writeHead(mailAnswers.shift() ?? 201);
      res.end('{"data":[]}');
    });
  });
  await new Promise<void>((done) => mail.listen(0, '127.0.0.1', done));
  process.env.ZEPTOMAIL_URL = `http://127.0.0.1:${(mail.address() as AddressInfo).port}/`;

  jest.spyOn(global, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input);
    if (url.startsWith(process.env.ZEPTOMAIL_URL!)) {
      return realFetch(input, init);
    }
    if (!url.startsWith('https://appleid.apple.com/auth/')) {
      throw new Error('no outside calls in tests');
    }
    appleCalls.push({
      path: new URL(url).pathname,
      form: Object.fromEntries(init!.body as URLSearchParams),
    });
    const answer = appleAnswers.shift();
    if (!answer) throw new Error('unexpected Apple call');
    return answer();
  });
  for (const level of ['log', 'warn', 'error', 'debug'] as const) {
    jest
      .spyOn(Logger.prototype, level)
      .mockImplementation((...args: unknown[]) => {
        logs.push(`${level} ${args.map(String).join(' ')}`);
      });
  }

  const moduleRef = await Test.createTestingModule({
    imports: [AppModule],
  }).compile();
  app = moduleRef.createNestApplication<NestExpressApplication>({
    logger: false,
  });
  app.set('trust proxy', 1);
  configureVersioning(app);
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );
  app.useGlobalFilters(new HttpExceptionFilter());
  setupSwagger(app, app.get(ConfigService), DOCS_PREFIX);
  await app.init();
}, 120_000);

beforeEach(() => {
  appleAnswers = [];
  appleCalls = [];
  mailAnswers = [];
  logs = [];
});

afterAll(async () => {
  await app?.close();
  mail?.closeAllConnections();
  mail?.close();
  await redis?.quit();
  await pool?.end();
  jest.restoreAllMocks();
});

describe('GET /users/me', () => {
  const FIELDS = [
    'createdAt',
    'email',
    'emailVerified',
    'firstName',
    'hasPassword',
    'id',
    'isActive',
    'lastName',
    'picture',
    'provider',
    'role',
    'updatedAt',
  ];

  it('shows a password account, and no secret', async () => {
    const user = await register();
    const res = await me(user);
    expect(res.status).toBe(200);
    expect(Object.keys(data(res)).sort()).toEqual(FIELDS);
    expect(data(res)).toMatchObject({
      id: user.user.id,
      hasPassword: true,
      provider: null,
      emailVerified: false,
      picture: null,
    });
  });

  it.each(['google', 'apple'] as const)('shows a %s account', async (p) => {
    const res = await me(await social(p));
    expect(Object.keys(data(res)).sort()).toEqual(FIELDS);
    expect(data(res)).toMatchObject({
      hasPassword: false,
      provider: p,
      emailVerified: true,
    });
  });

  it('needs an access token, not none and not a refresh token', async () => {
    const user = await register();
    for (const [method, path] of [
      ['get', '/api/v1/users/me'],
      ['patch', '/api/v1/users/me'],
      ['post', '/api/v1/users/me/delete'],
    ] as const) {
      expect((await http(method, path)).status).toBe(401);
      const res = await as(user.refreshToken, method, path).send({
        password: user.password,
      });
      expect(res.status).toBe(401);
    }
    expect(await rowOf(user.user.id)).toBeDefined();
  });

  it('refuses a deactivated user on all three routes', async () => {
    const user = await register();
    await query('update users set is_active = false where id = $1', [
      user.user.id,
    ]);
    expect((await me(user)).status).toBe(401);
    expect((await remove(user, { password: user.password })).status).toBe(401);
    expect(await rowOf(user.user.id)).toBeDefined();
  });
});

describe('PATCH /users/me', () => {
  const patch = (session: Session, body: unknown) =>
    as(session.accessToken, 'patch', '/api/v1/users/me').send(body as object);

  it('changes, trims, keeps a missing field and clears with null', async () => {
    const user = await register(undefined, {
      firstName: 'Ada',
      lastName: 'Lovelace',
    });
    const empty = await patch(user, {});
    expect(empty.status).toBe(200);
    expect(data(empty)).toMatchObject({
      firstName: 'Ada',
      lastName: 'Lovelace',
    });
    const changed = await patch(user, { firstName: '  Grace \n' });
    expect(data(changed)).toMatchObject({
      firstName: 'Grace',
      lastName: 'Lovelace',
      hasPassword: true,
    });
    const cleared = await patch(user, { lastName: null });
    expect(data(cleared)).toMatchObject({ firstName: 'Grace', lastName: null });
    const both = await patch(user, { firstName: null, lastName: ' B ' });
    expect(data(both)).toMatchObject({ firstName: null, lastName: 'B' });
    expect(await rowOf(user.user.id)).toMatchObject({
      first_name: null,
      last_name: 'B',
    });
  });

  it('takes 100 characters, also with space around', async () => {
    const user = await register();
    const res = await patch(user, {
      firstName: `  ${'a'.repeat(100)}  `,
      lastName: 'ğ'.repeat(100),
    });
    expect(res.status).toBe(200);
  });

  it.each([
    ['blank', '   '],
    ['empty', ''],
    ['101 characters', 'a'.repeat(101)],
    ['a number', 5],
    ['a boolean', true],
    ['an array', ['a']],
    ['an object', { a: 'b' }],
  ])('refuses a name that is %s', async (_name, value) => {
    const user = await register(undefined, { firstName: 'Ada' });
    for (const field of ['firstName', 'lastName']) {
      const res = await patch(user, { [field]: value });
      expect(res.status).toBe(400);
      expect(code(res)).toBe('COMMON_VALIDATION_FAILED');
    }
    expect(data(await me(user)).firstName).toBe('Ada');
  });

  it.each([
    ['role', 'admin'],
    ['email', 'other@e2e.example.com'],
    ['isActive', false],
    ['password', 'new-password-1'],
    ['emailVerified', true],
    ['provider', 'google'],
    ['providerId', 'x'],
    ['picture', 'https://evil.example/x.png'],
    ['refreshToken', 'x'],
    ['id', 1],
    ['hasPassword', false],
  ])('refuses the extra field %s and changes nothing', async (key, value) => {
    const user = await register();
    const before = await rowOf(user.user.id);
    const res = await patch(user, { firstName: 'Eve', [key]: value });
    expect(res.status).toBe(400);
    expect(await rowOf(user.user.id)).toEqual(before);
  });

  it('cannot touch another account', async () => {
    const a = await register(undefined, { firstName: 'A' });
    const b = await register(undefined, { firstName: 'B' });
    await patch(a, { firstName: 'Changed' });
    expect(data(await me(b)).firstName).toBe('B');
  });

  it('answers 400, not 500, to a long name of emojis', async () => {
    const user = await register();
    const res = await patch(user, { firstName: '\u2764\uFE0F'.repeat(60) });
    expect(res.status).toBe(400);
  });
});

describe('deletion with a password', () => {
  it('deletes the row, the todos and every token, and frees the email', async () => {
    const user = await register(undefined, { firstName: 'Ada' });
    const other = await register();
    for (const session of [user, other]) {
      const res = await as(session.accessToken, 'post', '/api/v1/todos').send({
        title: 'mine',
      });
      expect(res.status).toBe(201);
    }
    const res = await remove(user, { password: user.password });
    expect(res.status).toBe(204);
    expect(res.text).toBe('');
    await expectGone(user);
    const todos = 'select id from todos where user_id = $1';
    expect(await query(todos, [user.user.id])).toEqual([]);
    expect(await query(todos, [other.user.id])).toHaveLength(1);
    await expectUntouched(other);

    const login = await http('post', '/api/v1/auth/login').send({
      email: user.user.email,
      password: user.password,
    });
    expect(login.status).toBe(401);
    const again = await register(user.user.email);
    expect(again.user.id).not.toBe(user.user.id);
    expect(data(await me(again))).toMatchObject({
      firstName: null,
      emailVerified: false,
    });
    const list = await as(again.accessToken, 'get', '/api/v1/todos');
    expect(data(list)).toEqual([]);
    expect((await me(user)).status).toBe(401);
    // No Apple account, so no Apple warning.
    expect(logs.join('\n')).not.toContain('Apple');
  });

  it.each([
    ['neither', {}, 'COMMON_VALIDATION_FAILED'],
    [
      'both',
      { password: 'password123', idToken: 'x' },
      'COMMON_VALIDATION_FAILED',
    ],
    [
      'empty strings',
      { password: '', idToken: '' },
      'COMMON_VALIDATION_FAILED',
    ],
    ['nulls', { password: null, idToken: null }, 'COMMON_VALIDATION_FAILED'],
    [
      'only an Apple code',
      { appleAuthorizationCode: 'c' },
      'COMMON_VALIDATION_FAILED',
    ],
    ['a number', { password: 123 }, 'COMMON_VALIDATION_FAILED'],
    [
      'an extra field',
      { password: 'password123', userId: 1 },
      'COMMON_VALIDATION_FAILED',
    ],
    ['a wrong password', { password: 'wrong-password' }, 'AUTH_WRONG_PASSWORD'],
    ['a token without a provider', { idToken: 'abc' }, 'AUTH_REAUTH_FAILED'],
  ])('%s deletes nothing and logs nobody out', async (_name, body, error) => {
    const user = await register();
    const res = await remove(user, { ...body });
    expect({ status: res.status, code: code(res) }).toEqual({
      status: 400,
      code: error,
    });
    await expectUntouched(user);
    expect(appleCalls).toEqual([]);
  });

  it('a wrong password sends nothing to Apple and keeps the reset code', async () => {
    const user = await register();
    await http('post', '/api/v1/auth/forgot-password').send({
      email: user.user.email,
    });
    const key = AUTH_REDIS_KEYS.resetPassword(user.user.email);
    expect(await redis.get(key)).toBeTruthy();
    const res = await remove(user, {
      password: 'wrong-password',
      appleAuthorizationCode: 'secret-code',
    });
    expect(res.status).toBe(400);
    expect(appleCalls).toEqual([]);
    expect(await redis.get(key)).toBeTruthy();
  });

  it('allows 5 tries a minute per IP', async () => {
    const user = await register();
    const ip = freshIp();
    for (let i = 0; i < 5; i += 1) {
      const res = await remove(user, { password: 'wrong-password' }, ip);
      expect(res.status).toBe(400);
    }
    const res = await remove(user, { password: user.password }, ip);
    expect(res.status).toBe(429);
    expect(await rowOf(user.user.id)).toBeDefined();
  });

  it('old reset code and old verify session do not work, limits stay', async () => {
    const email = newEmail('leftovers');
    const user = await register(email);
    const resend = await http(
      'post',
      '/api/v1/auth/register/verify-email/resend',
    ).send({ email });
    const session = data<{ sessionToken: string; otp: string }>(resend);
    expect(session.otp).toBeTruthy();
    await http('post', '/api/v1/auth/forgot-password').send({ email });
    const key = AUTH_REDIS_KEYS.resetPassword(email);
    const resetCode = (await redis.get(key))!;
    expect(resetCode).toBeTruthy();
    await http('post', '/api/v1/auth/reset-password').send({
      email,
      code: 'wrong',
      newPassword: 'password456',
    });
    const mails = AUTH_REDIS_KEYS.codeMailsPerDay(email);
    const before = await redis.get(mails);
    const failures = await redis.get(AUTH_REDIS_KEYS.codeFailures(email));
    expect(Number(before)).toBeGreaterThan(0);

    expect((await remove(user, { password: user.password })).status).toBe(204);
    expect(await redis.exists(key, AUTH_REDIS_KEYS.attempts(key))).toBe(0);
    expect(await redis.get(mails)).toBe(before);
    expect(await redis.get(AUTH_REDIS_KEYS.codeFailures(email))).toBe(failures);
    expect(await redis.ttl(mails)).toBeGreaterThan(80_000);

    const again = await register(email);
    const reset = await http('post', '/api/v1/auth/reset-password').send({
      email,
      code: resetCode,
      newPassword: 'password456',
    });
    expect(code(reset)).toBe('AUTH_INVALID_CODE');
    const verify = await http(
      'post',
      '/api/v1/auth/register/verify-email',
    ).send({ sessionToken: session.sessionToken, otp: session.otp });
    expect(code(verify)).toBe('AUTH_INVALID_CODE');
    expect(data(await me(again)).emailVerified).toBe(false);
  });

  it('refuses an admin with 422, whatever the proof', async () => {
    const user = await register();
    await query("update users set role = 'admin' where id = $1", [
      user.user.id,
    ]);
    for (const password of [user.password, 'wrong-password']) {
      const res = await remove(user, { password });
      expect({ status: res.status, code: code(res) }).toEqual({
        status: 422,
        code: 'USER_ADMIN_SELF_DELETE',
      });
    }
    await expectUntouched(user);
  });

  it('an account with password and Google takes either proof', async () => {
    for (const proof of ['password', 'idToken'] as const) {
      const user = await register();
      await query('update users set email_verified = true where id = $1', [
        user.user.id,
      ]);
      const linked = await social('google', user.user.email);
      expect(linked.user.id).toBe(user.user.id);
      expect(data(await me(linked))).toMatchObject({
        hasPassword: true,
        provider: 'google',
      });
      const res = await remove(
        linked,
        proof === 'password'
          ? { password: user.password }
          : { idToken: idToken('google', user.user.email) },
      );
      expect(res.status).toBe(204);
      await expectGone(linked);
    }
  });
});

describe('deletion with Google or Apple', () => {
  it.each(['google', 'apple'] as const)(
    'deletes a %s account with a new ID token',
    async (provider) => {
      const user = await social(provider);
      const res = await remove(user, {
        idToken: idToken(provider, user.user.email),
      });
      expect(res.status).toBe(204);
      await expectGone(user);
      const again = await social(provider, user.user.email);
      expect(again.user.id).not.toBe(user.user.id);
    },
  );

  const cases: [string, (p: Provider, email: string) => string][] = [
    ['another sub', (p, e) => idToken(p, e, { sub: 'someone-else' })],
    ['no sub', (p, e) => idToken(p, e, { sub: undefined })],
    ['a token of another person', (p) => idToken(p, newEmail('foreign'))],
    ['an iat of 6 minutes ago', (p, e) => idToken(p, e, { iat: now() - 360 })],
    ['no iat', (p, e) => idToken(p, e, { iat: undefined })],
    ['a word as iat', (p, e) => idToken(p, e, { iat: 'now' })],
    ['garbage', () => 'secret-garbage'],
    [
      'a token of the other provider',
      (p, e) => idToken(p === 'google' ? 'apple' : 'google', e),
    ],
    [
      'the other provider with the right sub',
      (p, e) =>
        idToken(p === 'google' ? 'apple' : 'google', e, { sub: `${p}-${e}` }),
    ],
  ];

  describe.each(['google', 'apple'] as const)('%s account', (provider) => {
    it.each(cases)('refuses %s', async (_name, make) => {
      const user = await social(provider);
      const res = await remove(user, {
        idToken: make(provider, user.user.email),
        appleAuthorizationCode: 'secret-code',
      });
      expect({ status: res.status, code: code(res) }).toEqual({
        status: 400,
        code: 'AUTH_REAUTH_FAILED',
      });
      expect(appleCalls).toEqual([]);
      await expectUntouched(user);
    });

    it('has no password', async () => {
      const user = await social(provider);
      const res = await remove(user, { password: 'password123' });
      expect(code(res)).toBe('AUTH_SOCIAL_ACCOUNT');
      await expectUntouched(user);
    });

    it.each([null, ''])('refuses a stored providerId %j', async (stored) => {
      const user = await social(provider);
      await query('update users set provider_id = $1 where id = $2', [
        stored,
        user.user.id,
      ]);
      const res = await remove(user, {
        idToken: idToken(provider, user.user.email, { sub: stored ?? '' }),
      });
      expect(code(res)).toBe('AUTH_REAUTH_FAILED');
      await expectUntouched(user);
    });
  });
});

describe('Apple revocation during deletion', () => {
  const removeApple = async (extra: object = {}) => {
    const user = await social('apple');
    const res = await remove(user, {
      idToken: idToken('apple', user.user.email),
      ...extra,
    });
    return { user, res };
  };
  const warnings = () => logs.filter((line) => /Apple/.test(line));
  const expectClean = (email: string) => {
    const text = logs.join('\n');
    expect(text).not.toMatch(/secret-|BEGIN PRIVATE|eyJ|TEAMID0123/);
    expect(text).not.toContain(email);
    for (const call of appleCalls) {
      expect(text).not.toContain(call.form.client_secret);
    }
  };

  it('revokes with the code and warns about nothing', async () => {
    const email = newEmail('apple');
    appleAnswers = [appleTokens(jwtFor({ sub: `apple-${email}` })), appleOk];
    const user = await social('apple', email);
    const res = await remove(user, {
      idToken: idToken('apple', email),
      appleAuthorizationCode: 'secret-code',
    });
    expect(res.status).toBe(204);
    expect(appleCalls.map((c) => c.path)).toEqual([
      '/auth/token',
      '/auth/revoke',
    ]);
    expect(appleCalls[0]!.form.code).toBe('secret-code');
    expect(appleCalls[1]!.form.token).toBe('secret-refresh-token');
    expect(warnings()).toEqual([]);
    await expectGone(user);
  });

  it.each([undefined, ''])(
    'with the code %j warns exactly once and deletes',
    async (appleAuthorizationCode) => {
      const { user, res } = await removeApple({ appleAuthorizationCode });
      expect(res.status).toBe(204);
      expect(appleCalls).toEqual([]);
      expect(warnings()).toHaveLength(1);
      expectClean(user.user.email);
      await expectGone(user);
    },
  );

  it.each<[string, AppleAnswer]>([
    ['invalid_grant', json(400, { error: 'invalid_grant' })],
    ['broken JSON', async () => new Response('{"refresh_token":"secret-')],
    [
      'a network error',
      async () => {
        throw new TypeError('fetch failed');
      },
    ],
    ['no refresh token', json(200, {})],
  ])('still answers 204 on %s', async (_name, answer) => {
    appleAnswers = [answer];
    const { user, res } = await removeApple({
      appleAuthorizationCode: 'secret-code',
    });
    expect(res.status).toBe(204);
    expect(warnings()).toHaveLength(1);
    expectClean(user.user.email);
    await expectGone(user);
  });
});

describe('at the same time', () => {
  it('two deletions never answer 500', async () => {
    for (let i = 0; i < 5; i += 1) {
      const user = await register();
      const body = { password: user.password };
      const results = await Promise.all([
        remove(user, body),
        remove(user, body),
      ]);
      const statuses = results.map((r) => r.status);
      expect(statuses).toContain(204);
      for (const status of statuses) expect([204, 401]).toContain(status);
      await expectGone(user);
    }
  });

  it.each(['refresh', 'login'] as const)(
    'a %s during a deletion leaves no working token',
    async (kind) => {
      for (let i = 0; i < 6; i += 1) {
        const user = await register();
        const other =
          kind === 'refresh'
            ? http('post', '/api/v1/auth/refresh').send({
                refreshToken: user.refreshToken,
              })
            : http('post', '/api/v1/auth/login').send({
                email: user.user.email,
                password: user.password,
              });
        const [deleted, racing] = await Promise.all([
          remove(user, { password: user.password }),
          sleep(i * 40).then(() => other),
        ]);
        expect(deleted.status).toBe(204);
        expect([200, 401]).toContain(racing.status);
        await expectGone(user);
        if (racing.status === 200) {
          const tokens = data<Session>(racing);
          await expectGone({ ...user, ...tokens, user: user.user });
        }
      }
    },
  );

  it('a token of a deleted user never reaches a later account', async () => {
    const user = await register();
    await remove(user, { password: user.password });
    const forged = await new JwtService({}).signAsync(
      { sub: user.user.id, email: user.user.email, tokenType: 'access' },
      { secret: process.env.JWT_SECRET, expiresIn: '1m' },
    );
    await register(user.user.email);
    expect((await as(forged, 'get', '/api/v1/users/me')).status).toBe(401);
  });
});

describe('names and picture after a social sign-in', () => {
  const google = { given_name: 'Goo', family_name: 'Gle' };

  it('a name changed with PATCH survives a Google login', async () => {
    const email = newEmail('keep-name');
    const first = await social(
      'google',
      email,
      {},
      {
        ...google,
        picture: 'https://example.com/1.png',
      },
    );
    await as(first.accessToken, 'patch', '/api/v1/users/me').send({
      firstName: 'Mine',
    });
    const second = await social(
      'google',
      email,
      {},
      {
        ...google,
        picture: 'https://example.com/2.png',
      },
    );
    expect(data(await me(second))).toMatchObject({
      firstName: 'Mine',
      lastName: 'Gle',
      picture: 'https://example.com/2.png',
    });
    const third = await social('google', email, {}, { picture: '' });
    expect(data(await me(third)).picture).toBe('https://example.com/2.png');
  });

  it('an unverified account takes names and picture only from the provider', async () => {
    const user = await register(undefined, {
      firstName: 'Stranger',
      lastName: 'Danger',
    });
    await query('update users set picture = $1 where id = $2', [
      'https://evil.example/x.png',
      user.user.id,
    ]);
    const linked = await social(
      'google',
      user.user.email,
      {},
      {
        given_name: 'Real',
      },
    );
    expect(linked.user.id).toBe(user.user.id);
    expect(data(await me(linked))).toMatchObject({
      firstName: 'Real',
      lastName: null,
      picture: null,
      hasPassword: false,
    });
  });

  it('an Apple link without names leaves none of the stranger', async () => {
    const user = await register(undefined, {
      firstName: 'Stranger',
      lastName: 'Danger',
    });
    const linked = await social('apple', user.user.email);
    expect(data(await me(linked))).toMatchObject({
      firstName: null,
      lastName: null,
      hasPassword: false,
    });
  });
});

describe('mail jobs in Redis', () => {
  const leftovers = async () => {
    const keys = await redis.keys(`${QUEUE_PREFIX}:mail-send:*`);
    const jobs = keys.filter((key) => /:\d+$/.test(key));
    const sets = await Promise.all(
      ['completed', 'failed'].map((set) =>
        redis.zcard(`${QUEUE_PREFIX}:mail-send:${set}`),
      ),
    );
    return { jobs, sets };
  };
  const send = async (to: string) => {
    mailRequests = [];
    await app.get(MailQueueService).enqueue({
      template: 'verify-email',
      to,
      code: randomBytes(6).toString('hex'),
    });
  };
  async function settle(requests: number): Promise<void> {
    const end = Date.now() + 10_000;
    while (
      mailRequests.filter((r) => r.includes('job-probe')).length < requests
    ) {
      if (Date.now() > end) throw new Error('mail not sent');
      await sleep(25);
    }
    await sleep(500);
  }

  it.each<[string, number[], number]>([
    ['sent at once', [], 1],
    ['sent on the third try', [500, 500], 3],
    ['failed for good', [500, 500, 500], 3],
  ])('a job %s is gone', async (_name, answers, requests) => {
    await sleep(500);
    mailAnswers = [...answers];
    await send(newEmail('job-probe'));
    await settle(requests);
    expect(mailRequests).toHaveLength(requests);
    expect(await leftovers()).toEqual({ jobs: [], sets: [0, 0] });
    const events = await redis.xrange(
      `${QUEUE_PREFIX}:mail-send:events`,
      '-',
      '+',
    );
    expect(JSON.stringify(events)).not.toContain('job-probe');
  });
});

describe('wrong password limit', () => {
  const change = (session: Session, currentPassword: string) =>
    as(session.accessToken, 'patch', '/api/v1/auth/change-password').send({
      currentPassword,
      newPassword: 'password123',
    });
  const wrong = 'wrong-password';
  const key = (session: Session) =>
    AUTH_REDIS_KEYS.passwordFailures(session.user.id);
  const failTimes = async (session: Session, times: number) => {
    for (let i = 0; i < times; i += 1) {
      const res =
        i % 2 === 0
          ? await change(session, wrong)
          : await remove(session, { password: wrong });
      expect({ i, code: code(res) }).toEqual({
        i,
        code: 'AUTH_WRONG_PASSWORD',
      });
    }
  };

  it('blocks both routes after 10 wrong tries, only for this user', async () => {
    const user = await register();
    const other = await register();
    await failTimes(user, 10);
    for (const res of [
      await change(user, user.password),
      await change(user, wrong),
      await remove(user, { password: user.password }),
      await remove(user, { password: wrong }),
    ]) {
      expect({ status: res.status, code: code(res) }).toEqual({
        status: 429,
        code: 'COMMON_RATE_LIMITED',
      });
    }
    expect(await rowOf(user.user.id)).toBeDefined();
    const ttl = await redis.ttl(key(user));
    expect(ttl).toBeGreaterThan(86_300);
    expect(ttl).toBeLessThanOrEqual(86_400);
    // Login is not part of this limit.
    const login = await http('post', '/api/v1/auth/login').send({
      email: user.user.email,
      password: user.password,
    });
    expect(login.status).toBe(200);
    expect((await change(other, other.password)).status).toBe(200);
    const gone = await remove(other, { password: other.password });
    expect(gone.status).toBe(204);
  });

  it('lets no more than 10 of 30 parallel guesses be compared', async () => {
    const user = await register();
    const results = await Promise.all(
      Array.from({ length: 30 }, (_v, i) =>
        i % 2 === 0 ? change(user, wrong) : remove(user, { password: wrong }),
      ),
    );
    const statuses = results.map((r) => r.status);
    expect(statuses.filter((status) => status === 400)).toHaveLength(10);
    expect(statuses.filter((status) => status === 429)).toHaveLength(20);
  });

  it('starts again after a correct password', async () => {
    const user = await register();
    await failTimes(user, 9);
    expect((await change(user, user.password)).status).toBe(200);
    expect(await redis.exists(key(user))).toBe(0);
    await failTimes(user, 10);
    expect((await change(user, user.password)).status).toBe(429);
  });

  it('starts again after a password reset', async () => {
    const user = await register();
    await failTimes(user, 10);
    await http('post', '/api/v1/auth/forgot-password').send({
      email: user.user.email,
    });
    const resetCode = await redis.get(
      AUTH_REDIS_KEYS.resetPassword(user.user.email),
    );
    const reset = await http('post', '/api/v1/auth/reset-password').send({
      email: user.user.email,
      code: resetCode,
      newPassword: 'password456',
    });
    expect(reset.status).toBe(200);
    expect((await remove(user, { password: 'password456' })).status).toBe(204);
  });

  it('a change ends the old refresh token and the old password', async () => {
    const user = await register();
    const res = await as(
      user.accessToken,
      'patch',
      '/api/v1/auth/change-password',
    ).send({ currentPassword: user.password, newPassword: 'password456' });
    expect(res.status).toBe(200);
    const refresh = await http('post', '/api/v1/auth/refresh').send({
      refreshToken: user.refreshToken,
    });
    expect(refresh.status).toBe(401);
    expect((await change(user, user.password)).status).toBe(400);
  });

  it('two changes at the same time: only one wins', async () => {
    const user = await register();
    const results = await Promise.all(
      ['password-one', 'password-two'].map((newPassword) =>
        as(user.accessToken, 'patch', '/api/v1/auth/change-password').send({
          currentPassword: user.password,
          newPassword,
        }),
      ),
    );
    expect(results.map((r) => r.status).sort()).toEqual([200, 400]);
  });
});

describe('a social link in the middle of a password request', () => {
  /** Runs `step` right before the write of the password request, so the race is always lost. */
  function before(
    method: 'updateRefreshTokenIfPassword' | 'replacePassword',
    step: () => Promise<unknown>,
  ) {
    const repository = app.get(UserRepository, { strict: false });
    const original = repository[method].bind(repository) as (
      ...values: unknown[]
    ) => Promise<boolean>;
    return jest
      .spyOn(repository, method)
      .mockImplementationOnce(async (...args: unknown[]) => {
        await step();
        return original(...args);
      });
  }

  async function expectOnlyOwner(email: string, owner: Session) {
    expect(await rowOf(owner.user.id)).toMatchObject({
      email,
      password: null,
      refresh_token: createHash('sha256')
        .update(owner.refreshToken)
        .digest('hex'),
    });
    const login = await http('post', '/api/v1/auth/login').send({
      email,
      password: 'password123',
    });
    expect(login.status).toBe(401);
    const refresh = await http('post', '/api/v1/auth/refresh').send({
      refreshToken: owner.refreshToken,
    });
    expect(refresh.status).toBe(200);
  }

  it.each(['google', 'apple'] as const)(
    'during a login: no session of the first person (%s)',
    async (provider) => {
      const first = await register();
      const email = first.user.email;
      let owner: Session | undefined;
      const spy = before('updateRefreshTokenIfPassword', async () => {
        owner = await social(provider, email);
      });
      const res = await http('post', '/api/v1/auth/login').send({
        email,
        password: first.password,
      });
      expect(spy).toHaveBeenCalled();
      spy.mockRestore();
      expect({ status: res.status, code: code(res) }).toEqual({
        status: 401,
        code: 'AUTH_INVALID_CREDENTIALS',
      });
      expect(data(res)).toBeUndefined();
      await expectOnlyOwner(email, owner!);
    },
  );

  it('during register: no session and no password stay', async () => {
    const email = newEmail('race-register');
    let owner: Session | undefined;
    const spy = before('updateRefreshTokenIfPassword', async () => {
      owner = await social('google', email);
    });
    const res = await http('post', '/api/v1/auth/register').send({
      email,
      password: 'password123',
    });
    spy.mockRestore();
    expect({ status: res.status, code: code(res) }).toEqual({
      status: 401,
      code: 'AUTH_INVALID_CREDENTIALS',
    });
    expect(data(res)).toBeUndefined();
    await expectOnlyOwner(email, owner!);
  });

  it('during a password change: the password does not come back', async () => {
    const first = await register();
    const email = first.user.email;
    let owner: Session | undefined;
    const spy = before('replacePassword', async () => {
      owner = await social('google', email);
    });
    const res = await as(
      first.accessToken,
      'patch',
      '/api/v1/auth/change-password',
    ).send({ currentPassword: first.password, newPassword: 'password456' });
    spy.mockRestore();
    expect({ status: res.status, code: code(res) }).toEqual({
      status: 400,
      code: 'AUTH_WRONG_PASSWORD',
    });
    await expectOnlyOwner(email, owner!);
    expect((await rowOf(owner!.user.id))!.password).toBeNull();
  });

  it('after the login: the link ends that session', async () => {
    const first = await register();
    const login = await http('post', '/api/v1/auth/login').send({
      email: first.user.email,
      password: first.password,
    });
    const owner = await social('google', first.user.email);
    const refresh = await http('post', '/api/v1/auth/refresh').send({
      refreshToken: data<Session>(login).refreshToken,
    });
    expect(refresh.status).toBe(401);
    await expectOnlyOwner(first.user.email, owner);
  });
});

describe('Apple code of the wrong kind', () => {
  it.each<[string, unknown]>([
    ['a foreign sub', jwtFor({ sub: 'someone-else' })],
    ['no id_token', undefined],
    ['a broken id_token', 'secret-broken'],
  ])('with %s revokes nothing, warns once and deletes', async (_n, answer) => {
    appleAnswers = [appleTokens(answer)];
    const user = await social('apple');
    const res = await remove(user, {
      idToken: idToken('apple', user.user.email),
      appleAuthorizationCode: 'secret-code',
    });
    expect(res.status).toBe(204);
    expect(appleCalls.map((c) => c.path)).toEqual(['/auth/token']);
    expect(logs.filter((line) => /Apple/.test(line))).toHaveLength(1);
    expect(logs.join('\n')).not.toMatch(/secret-|someone-else/);
    await expectGone(user);
  });

  it('of a Google account goes nowhere', async () => {
    const user = await social('google');
    const res = await remove(user, {
      idToken: idToken('google', user.user.email),
      appleAuthorizationCode: 'secret-code',
    });
    expect(res.status).toBe(204);
    expect(appleCalls).toEqual([]);
    expect(logs.filter((line) => /Apple/.test(line))).toHaveLength(1);
    expect(logs.join('\n')).not.toContain('secret-');
    await expectGone(user);
  });
});

describe('text that must fit the column', () => {
  const emoji = '\u{1F600}';
  const heart = '\u2764\uFE0F';
  const fits = (max: number): [string, string][] => [
    ['emoji', emoji.repeat(max)],
    [
      'variation selectors',
      heart.repeat(Math.floor(max / 2)) + 'a'.repeat(max % 2),
    ],
    ['letters', 'a'.repeat(max)],
  ];
  const over = (max: number): [string, string][] => [
    ...fits(max).map(([n, v]): [string, string] => [n, `${v}a`]),
    ['only variation selectors', `a${'\uFE0F'.repeat(max)}`],
    ['a NUL', 'a\u0000b'],
  ];

  it.each(fits(100))('takes 100 code points of %s', async (_name, value) => {
    const names = { firstName: value, lastName: value };
    const user = await register(undefined, names);
    const res = await as(user.accessToken, 'patch', '/api/v1/users/me').send(
      names,
    );
    expect(res.status).toBe(200);
    expect(data(res)).toMatchObject(names);
    const apple = await social('apple', newEmail('fits'), names);
    expect((await rowOf(apple.user.id))!.first_name).toBe(value);
  });

  it.each(over(100))('refuses %s with 400 everywhere', async (_name, value) => {
    const user = await register();
    for (const field of ['firstName', 'lastName']) {
      const patched = await as(
        user.accessToken,
        'patch',
        '/api/v1/users/me',
      ).send({ [field]: value });
      const registered = await http('post', '/api/v1/auth/register').send({
        email: newEmail('over'),
        password: 'password123',
        [field]: value,
      });
      const email = newEmail('over-apple');
      const apple = await http('post', '/api/v1/auth/apple').send({
        idToken: idToken('apple', email),
        [field]: value,
      });
      expect([patched.status, registered.status, apple.status]).toEqual([
        400, 400, 400,
      ]);
    }
  });

  const todo = (user: Session, method: 'post' | 'patch', path: string) =>
    as(user.accessToken, method, `/api/v1/todos${path}`);

  it.each(fits(255))(
    'takes a todo title of 255 code points of %s',
    async (_name, title) => {
      const user = await register();
      const created = await todo(user, 'post', '').send({ title });
      expect(created.status).toBe(201);
      const id = data<{ id: number }>(created).id;
      const changed = await todo(user, 'patch', `/${id}`).send({ title });
      expect(changed.status).toBe(200);
      expect(data(changed).title).toBe(title);
    },
  );

  it.each(over(255))(
    'refuses a todo title with %s over the limit',
    async (_name, title) => {
      const user = await register();
      const created = await todo(user, 'post', '').send({ title: 'ok' });
      const id = data<{ id: number }>(created).id;
      expect((await todo(user, 'post', '').send({ title })).status).toBe(400);
      const changed = await todo(user, 'patch', `/${id}`).send({ title });
      expect(changed.status).toBe(400);
    },
  );
});

describe('Swagger', () => {
  interface Schema {
    type?: string;
    nullable?: boolean;
    properties?: Record<string, Schema>;
    required?: string[];
  }
  interface Doc {
    paths: Record<
      string,
      Record<string, { tags: string[]; responses: Record<string, unknown> }>
    >;
    components: { schemas: Record<string, Schema> };
  }

  it.each(['docs', 'mobile/docs'])(
    '%s shows the Account routes',
    async (view) => {
      const res = await http('get', `/${DOCS_PREFIX}/${view}/openapi.json`);
      expect(res.status).toBe(200);
      const doc = res.body as Doc;
      const one = doc.paths['/api/v1/users/me']!;
      const del = doc.paths['/api/v1/users/me/delete']!.post!;
      expect([one.get!.tags, one.patch!.tags, del.tags]).toEqual([
        ['Account'],
        ['Account'],
        ['Account'],
      ]);
      expect(Object.keys(del.responses).sort()).toEqual([
        '204',
        '400',
        '401',
        '422',
        '429',
      ]);
      const { schemas } = doc.components;
      expect(
        Object.keys(schemas.AccountResponseDto!.properties!).sort(),
      ).toEqual([
        'createdAt',
        'email',
        'emailVerified',
        'firstName',
        'hasPassword',
        'id',
        'isActive',
        'lastName',
        'picture',
        'provider',
        'role',
        'updatedAt',
      ]);
      const types = (name: string, fields: string[]) =>
        Object.fromEntries(
          fields.map((f) => [f, schemas[name]!.properties![f]!.type]),
        );
      const names = ['email', 'firstName', 'lastName', 'picture'];
      expect(types('AccountResponseDto', names)).toEqual(
        Object.fromEntries(names.map((f) => [f, 'string'])),
      );
      const update = schemas.UpdateAccountDto!;
      expect(update.required ?? []).toEqual([]);
      expect(types('UpdateAccountDto', ['firstName', 'lastName'])).toEqual({
        firstName: 'string',
        lastName: 'string',
      });
      const body = schemas.DeleteAccountDto!;
      expect(Object.keys(body.properties!).sort()).toEqual([
        'appleAuthorizationCode',
        'idToken',
        'password',
      ]);
      expect(body.required ?? []).toEqual([]);
    },
  );

  it('knows the two new error codes', async () => {
    const res = await http('get', `/${DOCS_PREFIX}/docs/openapi.json`);
    expect(JSON.stringify(res.body)).toContain('AUTH_REAUTH_FAILED');
    expect(JSON.stringify(res.body)).toContain('USER_ADMIN_SELF_DELETE');
  });
});

it('keeps the provider time limit at 5 s', () => {
  expect(AUTH_CONSTANTS.PROVIDER_TIMEOUT_MS).toBe(5_000);
});
