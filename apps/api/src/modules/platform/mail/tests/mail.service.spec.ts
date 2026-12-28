// The real zeptomail SDK against a fake mail server on 127.0.0.1. ZeptoMail is never contacted.
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';
import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { SendMailClient } from 'zeptomail';
import { MailService } from '../mail.service';

// The SDK forces https; only this switch is changed.
jest.mock('zeptomail', () => {
  const actual = jest.requireActual<{
    SendMailClient: new (options: object, client: object) => object;
  }>('zeptomail');
  class PlainHttpClient extends actual.SendMailClient {
    constructor(options: object) {
      super(options, { useHttps: false });
    }
  }
  return { ...actual, SendMailClient: PlainHttpClient };
});

const TOKEN = 'Zoho-enczapikey secret-mail-token';
const EMAIL = 'victim@mail.example';
const CODE = '918273';
const PRIVATE = new RegExp(`secret-|victim|${CODE}|<html`, 'i');

type Answer = (res: ServerResponse, req: IncomingMessage) => void;

const reply =
  (status: number, body: string, type = 'application/json'): Answer =>
  (res) => {
    res.writeHead(status, { 'content-type': type });
    res.end(body);
  };

let server: Server;
let url: string;
let answer: Answer;
let requests: IncomingMessage[] = [];
let logged: string[] = [];

beforeAll(async () => {
  server = createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      requests.push(req);
      answer(res, req);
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
  requests = [];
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
  jest.useRealTimers();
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

describe('answers of the mail server', () => {
  it.each([
    [200, '{"data":[],"message":"OK"}'],
    [201, '{"data":[{"code":"EM_104"}]}'],
  ])('%i with JSON counts as sent', async (status, body) => {
    answer = reply(status, body);
    expect(await send()).toBe('sent');
    expect(lines('log')).toEqual(['log Mail sent: "Verify your email"']);
    expect(lines('error')).toEqual([]);
    expect(requests[0]!.headers.authorization).toBe(TOKEN);
    expect(requests[0]!.url).toBe('/v1.1/email');
  });

  it.each([
    ['HTML', `<html>${EMAIL} ${CODE}</html>`],
    ['nothing', ''],
    ['the word null', 'null'],
    ['a JSON string', `"${EMAIL}"`],
    ['broken JSON', `{"email":"${EMAIL}"`],
  ])('200 with %s is a failure', async (_name, body) => {
    answer = reply(200, body);
    expect(await expectFailure()).toContain('The answer is not JSON');
  });

  it.each([500, 502, 503, 429])(
    '%i with HTML logs the status only',
    async (status) => {
      answer = reply(status, `<html>${EMAIL} ${TOKEN}</html>`, 'text/html');
      expect(await expectFailure()).toContain(`(HTTP ${status})`);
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
    expect(await expectFailure()).toContain(
      '(HTTP 401): Non-error thrown (object, code TM_3601)',
    );
  });

  it.each([
    ['a free text code', { error: { code: EMAIL, message: EMAIL } }],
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
    ['cut before the answer', (res: ServerResponse) => res.destroy()],
  ])('a connection %s is a failure', async (_name, cut) => {
    answer = cut;
    await expectFailure();
  });

  it('a closed port is a failure that says why', async () => {
    const free = createServer();
    await new Promise<void>((done) => free.listen(0, '127.0.0.1', done));
    const { port } = free.address() as AddressInfo;
    await new Promise<void>((done) => free.close(() => done()));
    const line = await expectFailure(
      service({ ZEPTOMAIL_URL: `http://127.0.0.1:${port}/` }),
    );
    expect(line).toContain('ECONNREFUSED');
    expect(line).toContain('\n    at ');
  });
});

describe('the mail token', () => {
  it('is inside the SDK error, so that error must never be logged raw', async () => {
    answer = (res) => res.destroy();
    const Client = SendMailClient as unknown as new (options: object) => {
      sendMail: (mail: object) => Promise<unknown>;
    };
    const error = (await new Client({ url, token: TOKEN })
      .sendMail({ from: {}, to: [{}], subject: 's', htmlbody: 'h' })
      .catch((thrown: unknown) => thrown)) as {
      originalError?: { config?: { headers?: { Authorization?: string } } };
    };
    expect(error.originalError?.config?.headers?.Authorization).toBe(TOKEN);
  });

  it.each([
    ['a line break', 'Zoho-enczapikey secret-mail\nsecret-token'],
    ['a non-Latin letter', 'Zoho-enczapikey secret-mail-ş-token'],
  ])('with %s is not logged', async (_name, token) => {
    answer = reply(401, '{}');
    await send(service({ ZEPTOMAIL_TOKEN: token }));
    expect(logged.join()).not.toMatch(PRIVATE);
  });
});

describe('the 15 s limit', () => {
  /** Sends to a server that holds the answer back, and returns how to give it. */
  async function hang() {
    let held: ServerResponse | undefined;
    answer = (res) => {
      held = res;
    };
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
    let result: string | undefined;
    const done = send().then((value) => (result = value));
    while (!held) await new Promise((next) => setImmediate(next));
    return { done, result: () => result, res: held };
  }

  it('fails the send after 15 s, not before', async () => {
    const call = await hang();
    await jest.advanceTimersByTimeAsync(14_999);
    expect(call.result()).toBeUndefined();
    await jest.advanceTimersByTimeAsync(1);
    await call.done;
    expect(call.result()).toBe('Failed to send email');
    expect(lines('error')[0]).toContain('TimeoutError');
    expect(logged.join()).not.toMatch(PRIVATE);
  });

  it.each([
    ['success', reply(201, '{"data":[]}')],
    ['error', reply(502, '<html></html>', 'text/html')],
    ['cut connection', (res: ServerResponse) => res.destroy()],
  ])('ignores a late %s', async (_name, late) => {
    const call = await hang();
    await jest.advanceTimersByTimeAsync(15_000);
    await call.done;
    jest.useRealTimers();
    late(call.res, requests[0]!);
    // An unhandled rejection would fail this test.
    await new Promise((next) => setTimeout(next, 200));
    expect(lines('error')).toHaveLength(1);
    expect(lines('log')).toEqual([]);
  });

  // Known gap: the SDK takes no abort signal. See tasks/corrections/zeptomail-crash.md.
  it.failing('closes the connection when the limit is reached', async () => {
    const call = await hang();
    await jest.advanceTimersByTimeAsync(15_000);
    await call.done;
    jest.useRealTimers();
    await new Promise((next) => setTimeout(next, 200));
    expect(call.res.socket?.destroyed ?? true).toBe(true);
  });

  it('leaves no timer behind after a fast answer', async () => {
    answer = reply(201, '{"data":[]}');
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
    expect(await send()).toBe('sent');
    expect(jest.getTimerCount()).toBe(0);
  });
});
