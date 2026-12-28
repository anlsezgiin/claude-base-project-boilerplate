import { DrizzleQueryError } from 'drizzle-orm/errors';
import {
  describeError,
  formatError,
  hideUrlValues,
  hideValues,
} from './describe-error.util';

const EMAIL = 'victim@mail.example';
const HASH = '$2b$12$abcdefghijklmnopqrstuuKQeQhF6m1nV8u9w0x1y2z3A4B5C6D7E';

const textOf = (thrown: unknown) => formatError(thrown);

const pgError = (code: string, message: string, extra: object = {}) =>
  Object.assign(new Error(message), { code, ...extra });

describe('describeError', () => {
  it('keeps the SQL and drops the parameters of a Drizzle error', () => {
    const cause = pgError('23505', 'duplicate key value', {
      detail: `Key (email)=(${EMAIL}) already exists.`,
      table: 'users',
      constraint: 'users_email_unique',
    });
    const error = new DrizzleQueryError(
      'insert into "users" ("email","password") values ($1,$2)',
      [EMAIL, HASH, 'Jane Roe'],
      cause,
    );
    const text = textOf(error);
    expect(text).toContain('insert into "users"');
    expect(text).toContain('database error 23505');
    expect(text).toContain('table users, constraint users_email_unique');
    expect(text).toContain('\n    at ');
    expect(text).not.toMatch(/victim|\$2b\$|Jane|Roe/);
  });

  it.each([
    ['newlines', `line one\nparams: ${EMAIL}\nsecond@mail.example,Jane Roe`],
    ['fake frames', `x\n    at /home/${EMAIL}:1:1\n    at ${HASH}`],
    ['the marker itself', `[hidden] ${EMAIL} [hidden]?${EMAIL}`],
    ['a URL query', 'GET http://h/x?token=victim-token failed'],
    ['%40', 'no user victim%40mail.example'],
    ['%2540', 'no user victim%2540mail.example'],
    ['a $2y$ hash', 'bad hash $2y$10$victimvictimvictim'],
    ['a long hex token', `token ${'ab12'.repeat(16)}`],
  ])('hides values with %s, in message and stack', (_name, message) => {
    const text = textOf(new Error(message));
    expect(text).not.toMatch(
      /victim@|victim%|victim-token|second@|\$2[aby]\$|ab12ab12|Jane/,
    );
    expect(text).toContain('\n    at ');
  });

  it.each([
    ['22P02', `invalid input syntax for type integer: "Jane Roe"`],
    ['P0001', 'user Jane Roe is blocked'],
    ['22001', 'value too long: Jane Roe'],
    ['23514', 'row violates check: Jane Roe'],
    ['42601', 'syntax error at or near "Jane Roe"'],
  ])('hides the whole message of SQLSTATE %s', (code, message) => {
    const text = textOf(pgError(code, message, { where: 'Jane Roe' }));
    expect(text).not.toContain('Jane');
    expect(text).toContain(`database error ${code}`);
  });

  it.each(['42P01', '53300', '57014', '40001', '28P01'])(
    'keeps the message of SQLSTATE %s',
    (code) => {
      expect(describeError(pgError(code, 'relation "todos"')).message).toBe(
        `database error ${code}: relation "todos"`,
      );
    },
  );

  it('ignores table and constraint fields that are not names', () => {
    const text = textOf(
      pgError('23505', 'dup', { table: EMAIL, constraint: 'Jane Roe' }),
    );
    expect(text).not.toMatch(/victim|Jane/);
  });

  it('ignores a code, a name or a non-error cause that is free text', () => {
    const error = pgError(EMAIL, 'boom');
    error.name = `Jane Roe ${EMAIL}`;
    error.cause = { email: EMAIL };
    expect(textOf(error)).not.toMatch(/victim|Jane/);
  });

  it.each([
    ['string', EMAIL],
    ['object', { email: EMAIL }],
    ['number', 5],
    ['undefined', undefined],
    ['object', null],
  ])('never prints a thrown %s', (type, thrown) => {
    expect(describeError(thrown)).toEqual({
      message: `Non-error thrown (${type})`,
    });
  });

  it('ends on a cause loop and never throws', () => {
    const a = new Error('a');
    a.cause = new Error('b', { cause: a });
    expect(describeError(a).message).toBe('a | caused by: b');
    const broken = new Error('x');
    Object.defineProperty(broken, 'message', {
      get: () => {
        throw new Error(EMAIL);
      },
    });
    expect(describeError(broken)).toEqual({
      message: 'Error that cannot be read',
    });
  });

  it('stays safe when the message changed after the stack was made', () => {
    const error = new Error(`first ${EMAIL}\n    at /home/${EMAIL}:1:1`);
    expect(error.stack).toContain('victim');
    error.message = 'other';
    expect(textOf(error)).not.toContain('victim');
  });

  it('gives the same result when its own output runs through it again', () => {
    const first = describeError(
      new DrizzleQueryError(
        'select 1',
        [EMAIL],
        pgError('42P01', 'relation "todos" does not exist'),
      ),
    );
    const again = new Error(first.message);
    again.stack = first.stack;
    expect(describeError(again)).toEqual(first);
  });
});

describe('hideUrlValues', () => {
  it.each([
    ['/a?token=victim', '/a?[hidden]'],
    ['/a?victim', '/a?[hidden]'],
    ['/a?', '/a?[hidden]'],
    ['/a#victim', '/a?[hidden]'],
    ['/a?x=1?y=victim#z', '/a?[hidden]'],
    ['/u/victim@mail.example', '/u/[hidden]'],
    ['/u/victim%40mail.example/x', '/u/[hidden]/x'],
    ['/u/victim%2540mail.example', '/u/[hidden]'],
    ['/api/v1/todos/12', '/api/v1/todos/12'],
    ['', ''],
  ])('%j becomes %j', (url, safe) => {
    expect(hideUrlValues(url)).toBe(safe);
    expect(hideUrlValues(safe)).toBe(safe);
  });
});

describe('very long input', () => {
  const n = 200_000;
  it.each([
    ['one word', 'a'.repeat(n)],
    ['almost hex hashes', `${'a'.repeat(39)}g`.repeat(n / 40)],
    ['percent escapes', '%25'.repeat(n / 3)],
    ['many Key (', 'Key ('.repeat(n / 5)],
    ['fake frames', `    at ${' (/a:1:1'.repeat(n / 8)}x`],
    ['many lines', `\n    at /a:1:1`.repeat(n / 14)],
    ['many question marks', '?'.repeat(n)],
    ['many ?.', '?.'.repeat(n / 2)],
    ['many #', `#${'a'.repeat(20)}`.repeat(n / 21)],
    ['many /@', '/@a.'.repeat(n / 4)],
    ['many quoted @', `'@${'a'.repeat(30)}`.repeat(n / 32)],
    ['many eyJ', 'eyJaaaaaaaaa.'.repeat(n / 13)],
  ])(
    'stays fast with %s',
    (_name, text) => {
      const began = Date.now();
      hideValues(text);
      describeError(new Error(text));
      hideUrlValues(`/${text}`);
      expect(Date.now() - began).toBeLessThan(2000);
    },
    20_000,
  );
});

describe('round 2 patterns', () => {
  const JWT = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl';
  it.each([
    JWT,
    `"${JWT}"`,
    `Bearer:${JWT}`,
    `token=${JWT}`,
    'https://app.example/cb#access_token=victim',
    '/x?.token=victim',
    "victim'@mail.example",
    '"victim"@mail.example',
    'victim+tag@mail.example',
    'redis://:victim@cache:6379',
    'postgres://app:victim@10.0.0.1/db',
  ])('hides %j', (word) => {
    expect(hideValues(word)).toBe('[hidden]');
  });

  it.each([
    "'/app/node_modules/@nestjs/core'",
    '/app/node_modules/@nestjs/core/index.js',
    "'@nestjs/common'",
    '@sentry/nestjs',
    'a?.b',
    'keyJsonParsingFailed',
    'todos#create',
  ])('keeps %j', (word) => {
    expect(hideValues(word)).toBe(word);
  });

  it.each([
    [
      { error: { code: 'TM_3601', message: EMAIL, details: [EMAIL] } },
      'TM_3601',
    ],
    [{ code: 'ECONNRESET', message: EMAIL }, 'ECONNRESET'],
  ])('logs only the code of a rejected object %#', (thrown, code) => {
    expect(describeError(thrown)).toEqual({
      message: `Non-error thrown (object, code ${code})`,
    });
  });

  it.each([
    { error: { code: EMAIL } },
    { error: { code: 'Jane Roe' } },
    { error: { code: 'TM_3601 Jane' } },
    { error: { code: 3601 } },
    { error: { message: 'Jane Roe' } },
    { error: null },
  ])('logs no free text from %j', (thrown) => {
    expect(describeError(thrown)).toEqual({
      message: 'Non-error thrown (object)',
    });
  });
});

describe('a login URL in a message', () => {
  it.each([
    "redis://default:secret'@cache",
    'redis://default:secret/@cache',
    'redis://default:secret"@cache',
    "rediss://:secret'@cache",
    'redis://secret/@cache',
    'amqp://u:secret/more@mq/vhost',
    '"redis://u:secret\'@cache",',
  ])('hides %s', (value) => {
    expect(hideValues(`connect ${value} failed`)).toBe(
      'connect [hidden] failed',
    );
  });

  it('keeps a URL without a login', () => {
    const text = 'connect redis://cache:6379/1 failed';
    expect(hideValues(text)).toBe(text);
  });
});
