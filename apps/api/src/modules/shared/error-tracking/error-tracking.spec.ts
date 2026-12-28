import {
  InternalServerErrorException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { init, isEnabled, captureException, flush } from '@sentry/nestjs';
import { DrizzleQueryError } from 'drizzle-orm/errors';
import {
  flushErrorTracking,
  initErrorTracking,
  reportError,
  reportFailedJob,
} from './error-tracking';
import { parseStack, scrubEvent } from './scrub-event.util';

jest.mock('@sentry/nestjs', () => ({
  ...jest.requireActual<object>('@sentry/nestjs'),
  init: jest.fn(),
  isEnabled: jest.fn(() => false),
  captureException: jest.fn(),
  flush: jest.fn(),
}));

/** The event the SDK would hand to `beforeSend` for this error. */
function scrubbed(error: Error): string {
  const event = scrubEvent(
    {
      type: undefined,
      exception: {
        values: [
          {
            type: error.name,
            value: error.message,
            stacktrace: { frames: parseStack(error.stack ?? '') },
          },
        ],
      },
    },
    { originalException: error },
  );
  return JSON.stringify(event);
}

beforeEach(() => jest.clearAllMocks());
afterEach(() => {
  delete process.env.SENTRY_DSN;
});

describe('initErrorTracking', () => {
  it.each([undefined, '', '   ', '\n\t'])('does nothing for DSN %j', (dsn) => {
    if (dsn === undefined) delete process.env.SENTRY_DSN;
    else process.env.SENTRY_DSN = dsn;
    initErrorTracking();
    expect(init).not.toHaveBeenCalled();
  });
});

describe('reporting while off', () => {
  it('neither captures nor flushes', async () => {
    reportError(new Error('boom'));
    reportFailedJob(new Error('boom'), 'mail', undefined);
    await flushErrorTracking();
    expect(captureException).not.toHaveBeenCalled();
    expect(flush).not.toHaveBeenCalled();
  });
});

describe('reportError while on', () => {
  beforeEach(() => jest.mocked(isEnabled).mockReturnValue(true));
  afterEach(() => jest.mocked(isEnabled).mockReturnValue(false));

  it('never throws when the SDK does', () => {
    jest.mocked(captureException).mockImplementationOnce(() => {
      throw new Error('sdk broke');
    });
    expect(() => reportError(new Error('x'))).not.toThrow();
  });

  it('skips a job that will be retried and reports a final one', () => {
    reportFailedJob(new Error('x'), 'mail', { name: 'send' });
    expect(captureException).not.toHaveBeenCalled();
    reportFailedJob(new Error('x'), 'mail', { name: 'send', finishedOn: 1 });
    reportFailedJob(new Error('x'), 'mail', undefined);
    expect(captureException).toHaveBeenCalledTimes(2);
  });
});

describe('scrubbing', () => {
  const EMAIL = 'victim@mail.example';

  it('hides a Drizzle style message with parameters', () => {
    const error = new Error(
      `Failed query: insert into "users" values ($1, $2)\nparams: ${EMAIL},$2b$12$hashhashhash`,
    );
    const out = scrubbed(error);
    expect(out).not.toContain(EMAIL);
    expect(out).not.toContain('hashhash');
    expect(out).toContain('[message hidden');
  });

  it('keeps only the fixed part of an allowed message', () => {
    const out = scrubbed(new Error(`fetch failed for ${EMAIL}`));
    expect(out).toContain('fetch failed');
    expect(out).not.toContain(EMAIL);
  });

  it('drops message lines that look like frames, away from the trace', () => {
    const out = scrubbed(
      new Error(`bad input\n    at ${EMAIL}:1:1\nmore text`),
    );
    expect(out).not.toContain(EMAIL);
  });

  // User input that ends a message sits directly above the real trace.
  it.each([
    `    at ${EMAIL}`,
    `    at ${EMAIL}:1:1`,
    `    at hunter2-password (${EMAIL}:1:1)`,
  ])('drops a last message line like %j', (line) => {
    const out = scrubbed(new Error(`params: title\n${line}`));
    expect(out).not.toContain(EMAIL);
    expect(out).not.toContain('hunter2');
  });

  it('drops user, request, extra, breadcrumbs and server name', () => {
    const event = scrubEvent(
      {
        type: undefined,
        user: { id: '7', email: EMAIL, ip_address: '1.2.3.4' },
        request: { url: `http://x/?q=${EMAIL}` },
        extra: { password: 'hunter2' },
        breadcrumbs: [{ message: EMAIL }],
        server_name: 'secret-host',
        message: EMAIL,
        contexts: { culture: { locale: 'tr' } },
      },
      {},
    );
    const out = JSON.stringify(event);
    expect(out).not.toMatch(/victim|hunter2|1\.2\.3\.4|secret-host|locale/);
    expect(event.user).toEqual({ id: '7' });
  });

  it('ends on a circular cause and reads the code from a cause', () => {
    const inner = Object.assign(new Error('dup'), { code: '23505' });
    const outer = new Error('wrap', { cause: inner });
    expect(scrubbed(outer)).toContain('"error_code":"23505"');
    const a = new Error('a');
    const b = new Error('b', { cause: a });
    a.cause = b;
    expect(() => scrubbed(a)).not.toThrow();
  });

  it('does not send a code that could be free text', () => {
    const error = Object.assign(new Error('x'), { code: EMAIL });
    expect(scrubbed(error)).not.toContain(EMAIL);
  });
});

describe('frames built from the error itself', () => {
  const EMAIL = 'victim@mail.example';
  const exceptions = (thrown: unknown) =>
    scrubEvent({ type: undefined }, { originalException: thrown }).exception
      ?.values ?? [];
  const framesOf = (thrown: unknown) =>
    exceptions(thrown).at(-1)?.stacktrace?.frames ?? [];
  const sent = (thrown: unknown) => JSON.stringify(exceptions(thrown));

  it('keeps the frames of a normal error', () => {
    expect(framesOf(new Error('plain')).length).toBeGreaterThan(0);
    expect(framesOf(new Error('')).length).toBeGreaterThan(0);
    expect(framesOf(new TypeError('two\nlines')).length).toBeGreaterThan(0);
  });

  it('keeps the frames of a Nest 5xx', () => {
    for (const error of [
      new InternalServerErrorException(),
      new InternalServerErrorException(`bad ${EMAIL}`),
      new ServiceUnavailableException({ detail: EMAIL }),
    ]) {
      expect(framesOf(error).length).toBeGreaterThan(0);
      expect(sent(error)).not.toContain(EMAIL);
    }
  });

  it('keeps the frames of a Node error with a code in its name', () => {
    // Jest's VM leaves the code out of the stack, so it is written the way plain Node does.
    const error = new TypeError(`bad ${EMAIL}`);
    error.stack = error.stack?.replace('TypeError', 'TypeError [ERR_X]');
    expect(framesOf(error).length).toBeGreaterThan(0);
    expect(sent(error)).not.toContain(EMAIL);
  });

  it('cuts the message of a cause that ends like a trace line', () => {
    const cause = new Error(`x\n    at /home/${EMAIL}:1:1`);
    const error = new Error('outer', { cause });
    expect(sent(error)).not.toContain(EMAIL);
    expect(exceptions(error)).toHaveLength(2);
    for (const value of exceptions(error))
      expect(value.stacktrace?.frames?.length).toBeGreaterThan(0);
  });

  it('cuts a last line that looks like a real trace line', () => {
    const error = new Error(`x\n    at /home/${EMAIL}:1:1`);
    expect(sent(error)).not.toContain(EMAIL);
    expect(framesOf(error).length).toBeGreaterThan(0);
  });

  it.each([
    ['replaced', () => 'new text'],
    ['emptied', () => ''],
    ['extended', (old: string) => `${old} and more`],
  ])(
    'leaks nothing when the message is %s after the stack',
    (_name, change) => {
      const error = new Error(`first ${EMAIL}\n    at /home/${EMAIL}:1:1`);
      expect(error.stack).toContain(EMAIL);
      error.message = change(error.message);
      expect(sent(error)).not.toContain(EMAIL);
    },
  );

  it('sends no frames for a stack that was rewritten', () => {
    const error = new Error('x');
    error.stack = `Error: x\n    at /a/b.js:1:1\n${EMAIL}`;
    expect(framesOf(error)).toEqual([]);
  });

  it('keeps the frames of a Drizzle error and of its cause', () => {
    const cause = Object.assign(new Error(`Key (email)=(${EMAIL}) exists`), {
      code: '23505',
    });
    const error = new DrizzleQueryError('insert', [EMAIL, 'hash'], cause);
    expect(exceptions(error)).toHaveLength(2);
    for (const value of exceptions(error))
      expect(value.stacktrace?.frames?.length).toBeGreaterThan(0);
    expect(sent(error)).not.toContain(EMAIL);
  });
});

/** The handler is module state, so this runs one time and in order. */
describe('the crash handler when the Sentry flush never ends', () => {
  it('reports the first crash only and ends the process after 2.5 s', () => {
    jest.useFakeTimers();
    const listen = jest.spyOn(process, 'on').mockReturnValue(process);
    const exit = jest
      .spyOn(process, 'exit')
      .mockImplementation(() => undefined as never);
    const print = jest.spyOn(console, 'error').mockImplementation(() => {});
    const before = process.exitCode;
    jest.mocked(isEnabled).mockReturnValue(true);
    jest.mocked(flush).mockReturnValue(new Promise<boolean>(() => {}));

    initErrorTracking();
    const crash = listen.mock.calls.find(
      ([event]) => event === 'uncaughtException',
    )?.[1] as (error: unknown) => void;
    crash(new Error('first'));
    crash(new Error('second'));
    const exitCode = process.exitCode;
    process.exitCode = before;

    expect(exitCode).toBe(1);
    expect(captureException).toHaveBeenCalledTimes(1);
    expect(flush).toHaveBeenCalledTimes(1);
    expect(print).toHaveBeenCalledTimes(2);
    jest.advanceTimersByTime(2499);
    expect(exit).not.toHaveBeenCalled();
    jest.advanceTimersByTime(1);
    expect(exit).toHaveBeenCalledWith(1);

    jest.mocked(isEnabled).mockReturnValue(false);
    jest.restoreAllMocks();
    jest.useRealTimers();
  });
});
