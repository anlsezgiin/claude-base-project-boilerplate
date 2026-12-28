// The real client secret and the real fetch, but every request to Apple goes to a local server.
import { generateKeyPairSync, verify } from 'node:crypto';
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';
import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { AppleRevocationService } from '../apple-revocation.service';
import { AuthProvider } from '../../../shared/database/schema/enums/auth-provider.enum';
import { AUTH_CONSTANTS } from '../auth.constants';

const { privateKey, publicKey } = generateKeyPairSync('ec', {
  namedCurve: 'prime256v1',
});
const PEM = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
const CODE = 'secret-auth-code';
const REFRESH = 'secret-refresh-token';
const USER = { provider: AuthProvider.APPLE, providerId: 'apple-sub-1' };
/** Unsigned, like the service reads it: the answer comes from Apple over TLS. */
const jwtFor = (claims: unknown) =>
  `head.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.sig`;

const CONFIG: Record<string, string> = {
  APPLE_BUNDLE_ID: 'com.example.app',
  APPLE_TEAM_ID: 'TEAMID0123',
  APPLE_KEY_ID: 'KEYID01234',
  APPLE_PRIVATE_KEY: PEM,
};

type Answer = (res: ServerResponse) => void;
const reply =
  (
    status: number,
    body: string,
    headers: Record<string, string> = {},
  ): Answer =>
  (res) => {
    res.writeHead(status, { 'content-type': 'application/json', ...headers });
    res.end(body);
  };
const tokensWith = (idToken: unknown) =>
  reply(
    200,
    JSON.stringify({
      access_token: 'secret-access',
      refresh_token: REFRESH,
      id_token: idToken,
    }),
  );
const tokens = tokensWith(jwtFor({ sub: USER.providerId }));
const ok = reply(200, '');

interface Seen {
  method: string;
  path: string;
  type: string;
  form: Record<string, string>;
}

let server: Server;
let origin: string;
let answers: Answer[] = [];
let seen: Seen[] = [];
let urls: string[] = [];
let inits: RequestInit[] = [];
let logs: string[] = [];
const realFetch = global.fetch;
const realTimeout = AUTH_CONSTANTS.PROVIDER_TIMEOUT_MS;

beforeAll(async () => {
  server = createServer((req: IncomingMessage, res) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      seen.push({
        method: req.method!,
        path: req.url!,
        type: String(req.headers['content-type']),
        form: Object.fromEntries(new URLSearchParams(body)),
      });
      (answers.shift() ?? ok)(res);
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => {
  server.closeAllConnections();
  server.close();
});

beforeEach(() => {
  answers = [];
  seen = [];
  urls = [];
  inits = [];
  logs = [];
  jest.spyOn(global, 'fetch').mockImplementation((input, init) => {
    const url = String(input);
    if (!url.startsWith('https://appleid.apple.com/')) {
      throw new Error(`unexpected host ${url}`);
    }
    urls.push(url);
    inits.push(init!);
    return realFetch(origin + new URL(url).pathname, init);
  });
  for (const level of ['log', 'warn', 'error', 'debug', 'verbose'] as const) {
    jest
      .spyOn(Logger.prototype, level)
      .mockImplementation((...args: unknown[]) => {
        logs.push(`${level} ${args.map(String).join(' ')}`);
      });
  }
});

afterEach(() => {
  jest.restoreAllMocks();
  Object.assign(AUTH_CONSTANTS, { PROVIDER_TIMEOUT_MS: realTimeout });
});

function service(config: Record<string, string> = CONFIG) {
  return new AppleRevocationService({
    get: (key: string) => config[key],
  } as unknown as ConfigService);
}

/** No code, token, key, client secret or email may be in any log line. */
function expectCleanLog() {
  const text = logs.join('\n');
  expect(text).not.toMatch(/secret-|BEGIN PRIVATE|eyJ|@|TEAMID0123|KEYID01234/);
  for (const request of seen) {
    expect(text).not.toContain(request.form.client_secret);
  }
}

const json = (part: string) =>
  JSON.parse(Buffer.from(part, 'base64url').toString()) as Record<
    string,
    unknown
  >;

it('exchanges the code and revokes the refresh token', async () => {
  answers = [tokens, ok];
  await service().revoke(USER, CODE);

  expect(urls).toEqual([
    'https://appleid.apple.com/auth/token',
    'https://appleid.apple.com/auth/revoke',
  ]);
  const secret = seen[0]!.form.client_secret!;
  const type = 'application/x-www-form-urlencoded;charset=UTF-8';
  expect(seen.map((s) => [s.method, s.type, s.form])).toEqual([
    [
      'POST',
      type,
      {
        client_id: 'com.example.app',
        client_secret: secret,
        grant_type: 'authorization_code',
        code: CODE,
      },
    ],
    [
      'POST',
      type,
      {
        client_id: 'com.example.app',
        client_secret: secret,
        token: REFRESH,
        token_type_hint: 'refresh_token',
      },
    ],
  ]);
  for (const init of inits) {
    expect(init.redirect).toBe('error');
    expect(init.signal).toBeInstanceOf(AbortSignal);
  }
  const [head, body, signature] = secret.split('.');
  expect(json(head!)).toMatchObject({ alg: 'ES256', kid: 'KEYID01234' });
  const claims = json(body!);
  expect(claims).toMatchObject({
    iss: 'TEAMID0123',
    sub: 'com.example.app',
    aud: 'https://appleid.apple.com',
  });
  expect(Number(claims.exp) - Number(claims.iat)).toBeLessThanOrEqual(300);
  expect(
    verify(
      'sha256',
      Buffer.from(`${head}.${body}`),
      { key: publicKey, dsaEncoding: 'ieee-p1363' },
      Buffer.from(signature!, 'base64url'),
    ),
  ).toBe(true);
  expect(logs).toEqual([]);
});

it.each(Object.keys(CONFIG))(
  'sends nothing and warns once when %s is not set',
  async (missing) => {
    await service({ ...CONFIG, [missing]: '' }).revoke(USER, CODE);
    expect(seen).toEqual([]);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toContain('not revoked');
    expectCleanLog();
  },
);

const invalidGrant = reply(400, '{"error":"invalid_grant"}');

it.each<[string, Answer[], number, string]>([
  ['HTTP 400 invalid_grant', [invalidGrant], 1, 'HTTP 400, invalid_grant'],
  [
    'an error text that is not a fixed code',
    [reply(400, '{"error":"secret-auth-code victim@mail.example"}')],
    1,
    'no error code',
  ],
  ['a 500 with HTML', [reply(500, '<html>secret-x</html>')], 1, 'HTTP 500'],
  ['broken JSON', [reply(200, '{"refresh_token":"secret-')], 1, 'no refresh'],
  ['a JSON string', [reply(200, '"secret-text"')], 1, 'no refresh'],
  ['JSON null', [reply(200, 'null')], 1, 'no refresh'],
  ['no refresh token', [reply(200, '{}')], 1, 'no refresh'],
  ['a number as token', [reply(200, '{"refresh_token":1}')], 1, 'no refresh'],
  ['a cut connection', [(res) => void res.destroy()], 1, 'not revoked'],
  [
    'a redirect',
    [reply(307, '', { location: '/elsewhere' })],
    1,
    'not revoked',
  ],
  ['a failing revoke', [tokens, invalidGrant], 2, 'revoke answered HTTP 400'],
  [
    'a redirect on revoke',
    [tokens, reply(308, '', { location: '/elsewhere' })],
    2,
    'not revoked',
  ],
])('%s only warns', async (_name, script, requests, warning) => {
  answers = [...script];
  await expect(service().revoke(USER, CODE)).resolves.toBeUndefined();
  expect(seen).toHaveLength(requests);
  expect(seen.map((s) => s.path)).not.toContain('/elsewhere');
  expect(logs).toHaveLength(1);
  expect(logs[0]).toContain(warning);
  expectCleanLog();
});

it.each<[string, Answer[]]>([
  ['the token call hangs', [() => {}]],
  [
    'the token answer stops in the middle',
    [
      (res) => {
        res.writeHead(200, { 'content-length': '500' });
        res.write('{"refresh_token":');
      },
    ],
  ],
  ['the revoke call hangs', [tokens, () => {}]],
])('ends within the time limit when %s', async (_name, script) => {
  Object.assign(AUTH_CONSTANTS, { PROVIDER_TIMEOUT_MS: 200 });
  answers = [...script];
  const began = Date.now();
  await service().revoke(USER, CODE);
  expect(Date.now() - began).toBeLessThan(2000);
  expect(logs).toHaveLength(1);
  expectCleanLog();
});

it('does not throw for a key that cannot sign', async () => {
  const broken = service({ ...CONFIG, APPLE_PRIVATE_KEY: 'secret-not-a-key' });
  await expect(broken.revoke(USER, CODE)).resolves.toBeUndefined();
  expect(seen).toEqual([]);
  expect(logs).toHaveLength(1);
  expectCleanLog();
});

it('keeps the three waits for a provider within 15 s together', () => {
  expect(realTimeout * 3).toBeLessThanOrEqual(15_000);
});

const NOT_FROM_USER = 'not from the Apple user';

it.each<[string, unknown]>([
  ['a foreign sub', jwtFor({ sub: 'someone-else' })],
  ['no sub', jwtFor({})],
  ['no id_token', undefined],
  ['a number', 5],
  ['no dots', 'secret-broken'],
  ['a payload that is not JSON', 'head.secret-broken.sig'],
  ['a null payload', jwtFor(null)],
  ['the sub as an array', jwtFor({ sub: [USER.providerId] })],
])('revokes nothing for an id_token with %s', async (_name, idToken) => {
  answers = [tokensWith(idToken)];
  await service().revoke(USER, CODE);
  expect(seen.map((s) => s.path)).toEqual(['/auth/token']);
  expect(logs).toHaveLength(1);
  expect(logs[0]).toContain(NOT_FROM_USER);
  expectCleanLog();
});

it.each([null, ''])(
  'revokes nothing for a stored providerId %j',
  async (providerId) => {
    answers = [tokensWith(jwtFor({ sub: providerId }))];
    await service().revoke({ ...USER, providerId }, CODE);
    expect(seen).toHaveLength(1);
    expect(logs).toHaveLength(1);
  },
);

it.each([AuthProvider.GOOGLE, null])(
  'never sends a code of an account with provider %j to Apple',
  async (provider) => {
    await service().revoke({ ...USER, provider }, CODE);
    expect(seen).toEqual([]);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toContain('Apple code ignored');
    expectCleanLog();
  },
);

it.each([undefined, ''])(
  'warns once for an Apple account with the code %j, not for another',
  async (code) => {
    await service().revoke({ ...USER, provider: AuthProvider.GOOGLE }, code);
    expect(logs).toEqual([]);
    await service().revoke(USER, code);
    expect(seen).toEqual([]);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toContain('sent no appleAuthorizationCode');
  },
);
