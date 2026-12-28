// The real `fetch` against fake mail servers on 127.0.0.1. ZeptoMail is never contacted.
import {
  createServer,
  type IncomingHttpHeaders,
  type Server,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';
import { gzipSync } from 'node:zlib';
import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { MailService } from '../mail.service';
import { mailEndpoint } from '../utils/zeptomail.util';

const TOKEN = 'Zoho-enczapikey secret-mail-token';
const EMAIL = 'victim@mail.example';
const CODE = '918273';
const PRIVATE = new RegExp(`secret-|victim|${CODE}|<html`, 'i');

type Answer = (res: ServerResponse) => void;

const reply =
  (status: number, body: string, type = 'application/json'): Answer =>
  (res) => {
    res.writeHead(status, { 'content-type': type });
    res.end(body);
  };

let server: Server;
let url: string;
let answer: Answer;
let wire: {
  method: string;
  url: string;
  headers: IncomingHttpHeaders;
  body: string;
}[] = [];
let logged: string[] = [];

beforeAll(async () => {
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      wire.push({
        method: req.method!,
        url: req.url!,
        headers: req.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      });
      answer(res);
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((done) => server.close(() => done()));
});

beforeEach(() => {
  wire = [];
  logged = [];
  for (const level of ['log', 'warn', 'error', 'debug'] as const) {
    jest
      .spyOn(Logger.prototype, level)
      .mockImplementation((...args: unknown[]) => {
        logged.push(`${level} ${args.map(String).join('\n')}`);
      });
  }
});

afterEach(() => {
  jest.restoreAllMocks();
  server.closeAllConnections();
});

function service(extra: Record<string, string> = {}): MailService {
  const values: Record<string, string> = {
    ZEPTOMAIL_URL: url,
    ZEPTOMAIL_TOKEN: TOKEN,
    MAIL_FROM_ADDRESS: 'no-reply@app.example',
    MAIL_FROM_NAME: 'App',
    ...extra,
  };
  return new MailService({
    get: (key: string) => values[key],
  } as unknown as ConfigService);
}

/** The result of one send: `sent`, or the message the job would get. */
const send = (mail = service()): Promise<string> =>
  mail.sendVerificationEmail(EMAIL, CODE).then(
    () => 'sent',
    (error: Error) => error.message,
  );

const lines = (level: string) =>
  logged.filter((line) => line.startsWith(`${level} `));

async function expectFailure(mail?: MailService): Promise<string> {
  expect(await send(mail)).toBe('Failed to send email');
  expect(lines('error')).toHaveLength(1);
  expect(lines('log')).toEqual([]);
  expect(logged.join()).not.toMatch(PRIVATE);
  return lines('error')[0]!;
}

async function listen(handler: Answer) {
  const other = createServer((_req, res) => handler(res));
  await new Promise<void>((done) => other.listen(0, '127.0.0.1', done));
  return {
    port: (other.address() as AddressInfo).port,
    close: () => {
      other.closeAllConnections();
      return new Promise<void>((done) => other.close(() => done()));
    },
  };
}

describe('answers of the mail server', () => {
  it.each([
    [200, '{"data":[],"message":"OK"}'],
    [201, '{"data":[{"code":"EM_104"}]}'],
  ])('%i with JSON counts as sent', async (status, body) => {
    answer = reply(status, body);
    expect(await send()).toBe('sent');
    expect(lines('log')).toEqual(['log Mail sent: "Verify your email"']);
    expect(lines('error')).toEqual([]);
  });

  it.each([
    ['HTML', `<html>${EMAIL} ${CODE}</html>`],
    ['nothing', ''],
    ['the word null', 'null'],
    ['a JSON string', `"${EMAIL}"`],
    ['broken JSON', `{"email":"${EMAIL}"`],
    ['an array', `["${EMAIL}"]`],
    ['an empty array', '[]'],
    ['a number', '42'],
  ])('200 with %s is a failure', async (_name, body) => {
    answer = reply(200, body);
    expect(await expectFailure()).toContain('(HTTP 200): no JSON body');
  });

  it.each([500, 502, 503, 429])(
    '%i with HTML logs the status only',
    async (status) => {
      answer = reply(status, `<html>${EMAIL} ${TOKEN}</html>`, 'text/html');
      expect(await expectFailure()).toContain(`(HTTP ${status}): no JSON body`);
    },
  );

  it('401 with private text logs the status and the code only', async () => {
    const message = `${EMAIL} used code ${CODE} with token ${TOKEN}`;
    answer = reply(
      401,
      JSON.stringify({
        error: {
          code: 'TM_3601',
          message,
          details: [{ code: 'SERR_157', message }],
        },
        message,
      }),
    );
    expect(await expectFailure()).toContain('(HTTP 401): TM_3601');
  });

  it.each([
    ['a free text code', { error: { code: EMAIL, message: EMAIL } }],
    ['a code that is the OTP', { error: { code: CODE } }],
    ['a plain message', { message: EMAIL }],
    ['an array', [EMAIL]],
  ])('400 with %s logs no text of the answer', async (_name, body) => {
    answer = reply(400, JSON.stringify(body));
    expect(await expectFailure()).toContain('(HTTP 400)');
  });

  it.each([
    [
      'cut inside a 200',
      (res: ServerResponse) => {
        res.writeHead(200, { 'content-length': '500' });
        res.write(`{"data":"${EMAIL}`, () => res.destroy());
      },
    ],
    [
      'cut inside a 502',
      (res: ServerResponse) => {
        res.writeHead(502, { 'content-length': '500' });
        res.write(`<html>${EMAIL}`, () => res.destroy());
      },
    ],
    ['cut before the answer', (res: ServerResponse) => void res.destroy()],
  ])('a connection %s is a failure', async (_name, cut) => {
    answer = cut;
    await expectFailure();
  });

  it('a closed port is a failure that says why', async () => {
    const free = await listen(() => {});
    await free.close();
    const line = await expectFailure(
      service({ ZEPTOMAIL_URL: `http://127.0.0.1:${free.port}/` }),
    );
    expect(line).toContain('ECONNREFUSED');
    expect(line).toContain('\n    at ');
  });
});

describe('the request on the wire', () => {
  it.each([
    ['the host alone', '', '/v1.1/email'],
    ['a last slash', '/', '/v1.1/email'],
    ['/v1.1', '/v1.1', '/v1.1/email'],
    ['/v1.1/', '/v1.1/', '/v1.1/email'],
    ['/v1.1/email', '/v1.1/email', '/v1.1/email'],
    ['/v1.1/email/', '/v1.1/email/', '/v1.1/email'],
    ['a path in front', '/proxy/zepto', '/proxy/zepto/v1.1/email'],
    ['a path and /v1.1', '/proxy/v1.1/', '/proxy/v1.1/email'],
    ['a query', '/v1.1/email?https://', '/v1.1/email'],
  ])('with %s in ZEPTOMAIL_URL posts to %s', async (_name, tail, path) => {
    answer = reply(201, '{"data":[]}');
    const base = url.replace(/\/$/, '');
    expect(await send(service({ ZEPTOMAIL_URL: `${base}${tail}` }))).toBe(
      'sent',
    );
    expect(wire).toHaveLength(1);
    expect([wire[0]!.method, wire[0]!.url]).toEqual(['POST', path]);
  });

  it('sends the token as it is and the exact JSON body', async () => {
    answer = reply(201, '{"data":[]}');
    await send();
    const { headers, body } = wire[0]!;
    expect(headers.authorization).toBe(TOKEN);
    expect(headers['content-type']).toBe('application/json');
    expect(headers.accept).toBe('application/json');
    expect(JSON.parse(body)).toEqual({
      from: { address: 'no-reply@app.example', name: 'App' },
      to: [{ email_address: { address: EMAIL, name: EMAIL } }],
      subject: 'Verify your email',
      htmlbody: expect.stringContaining(CODE),
    });
  });

  it.each([
    'https://api.zeptomail.com',
    'https://api.zeptomail.com/',
    'https://api.zeptomail.com/v1.1/email',
  ])('builds the real ZeptoMail address from %s', (value) => {
    expect(mailEndpoint(value)).toBe('https://api.zeptomail.com/v1.1/email');
  });
});

describe('a hostile answer', () => {
  it.each([301, 302, 303, 307, 308])(
    'a %i redirect never reaches the second server',
    async (status) => {
      let hits = 0;
      const other = await listen((res) => {
        hits++;
        res.end('{}');
      });
      answer = (res) => {
        res.writeHead(status, {
          location: `http://127.0.0.1:${other.port}/x`,
        });
        res.end('{}');
      };
      expect(await expectFailure()).toContain('redirect');
      expect(hits).toBe(0);
      await other.close();
    },
  );

  const padded = (size: number) => `{"a":"${'x'.repeat(size - 8)}"}`;

  it('takes an answer of exactly 64 KB', async () => {
    answer = reply(200, padded(64 * 1024));
    expect(await send()).toBe('sent');
  });

  it('refuses one byte more', async () => {
    answer = reply(200, padded(64 * 1024 + 1));
    expect(await expectFailure()).toContain('the answer is too large');
  });

  it('counts the size after unzipping', async () => {
    answer = (res) => {
      res.writeHead(200, { 'content-encoding': 'gzip' });
      res.end(gzipSync(padded(20 * 1024 * 1024)));
    };
    expect(await expectFailure()).toContain('the answer is too large');
  });

  it('closes the connection of an endless answer', async () => {
    let closed: Promise<void> | undefined;
    answer = (res) => {
      res.writeHead(502);
      const timer = setInterval(() => res.write(EMAIL.repeat(1000)), 1);
      closed = new Promise((done) =>
        res.on('close', () => {
          clearInterval(timer);
          done();
        }),
      );
    };
    expect(await expectFailure()).toContain(
      '(HTTP 502): the answer is too large',
    );
    await closed;
  });
});

describe('the mail token', () => {
  it.each([
    ['a line break', 'Zoho-enczapikey secret-mail\nsecret-token'],
    ['a carriage return', 'Zoho-enczapikey secret-mail\rsecret-token'],
    ['a zero byte', 'Zoho-enczapikey secret-mail\u0000secret-token'],
    ['a non-Latin letter', 'Zoho-enczapikey secret-mail-ş-token'],
    ['only spaces', '   '],
  ])('with %s is not sent and not logged', async (_name, token) => {
    answer = reply(401, '{}');
    await expectFailure(service({ ZEPTOMAIL_TOKEN: token }));
    expect(wire).toEqual([]);
  });

  it('loses the line break at its end', async () => {
    answer = reply(201, '{}');
    expect(await send(service({ ZEPTOMAIL_TOKEN: `${TOKEN}\n` }))).toBe('sent');
    expect(wire[0]!.headers.authorization).toBe(TOKEN);
  });
});

describe('the 30 s limit', () => {
  /** Keeps the asked time, but lets the signal fire when the test says so. */
  function controlTimeout() {
    const controller = new AbortController();
    const spy = jest
      .spyOn(AbortSignal, 'timeout')
      .mockReturnValue(controller.signal);
    return {
      spy,
      fire: () =>
        controller.abort(new DOMException('timed out', 'TimeoutError')),
    };
  }

  it.each([
    ['no answer', () => {}],
    [
      'a half sent body',
      (res: ServerResponse) => {
        res.writeHead(200);
        res.write('{"data":');
      },
    ],
  ])(
    'ends %s, asks for 30 000 ms and closes the connection',
    async (_name, begin) => {
      let held: ServerResponse | undefined;
      let closed = false;
      answer = (res) => {
        begin(res);
        res.on('close', () => (closed = true));
        held = res;
      };
      const limit = controlTimeout();
      const done = send();
      while (!held) await new Promise((next) => setTimeout(next, 5));
      // Lets the client read what was sent before the limit fires.
      await new Promise((next) => setTimeout(next, 50));
      expect(limit.spy).toHaveBeenCalledWith(30_000);
      limit.fire();
      expect(await done).toBe('Failed to send email');
      for (let i = 0; i < 100 && !closed; i++) {
        await new Promise((next) => setTimeout(next, 10));
      }
      expect(closed).toBe(true);
      expect(lines('error')[0]).toContain('TimeoutError');
      expect(lines('log')).toEqual([]);
      expect(logged.join()).not.toMatch(PRIVATE);
    },
  );
});
