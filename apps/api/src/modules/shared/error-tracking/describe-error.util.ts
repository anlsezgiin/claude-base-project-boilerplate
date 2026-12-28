import {
  errorChain,
  errorCode,
  errorName,
  isErrorCode,
  isTraceLine,
  traceOf,
} from './error-parts.util';

const HIDDEN = '[hidden]';

/** One match makes the whole word private. */
const PRIVATE_WORD = new RegExp(
  [
    // An email or a login in a URL, but not a package name like `/@nestjs/core`.
    /[^@/'"]@|[/'"]@(?![\w.-]+\/)|%(?:25)*40/,
    // A URL query or fragment, but not the JavaScript `a?.b`.
    /\?(?!\.|\[hidden\]$)\S|\?\.[^?\s]*=|#[\w-]+=/,
    // A bcrypt hash, a long hex hash or a JWT.
    /\$2[aby]\$|[\da-f]{40}|(?<![a-z])eyJ[\w-]{10}/,
  ]
    .map(({ source }) => source)
    .join('|'),
  'i',
);
/** Here Drizzle, Postgres, Redis, JSON.parse and Node start to print raw values. */
const VALUES_FOLLOW =
  /(?:\nparams: |Key \([^)]{0,300}\)=\(|with args beginning with: |Unexpected token |rejected with the reason )[^]*$/;

/** A Postgres SQLSTATE: unlike a Node code it always has a digit. */
const SQLSTATE = /^(?=.*\d)[\dA-Z]{5}$/;
/** The messages of these only name tables, columns, roles and limits. Others can quote a value. */
const SAFE_SQLSTATE =
  /^(?:(?:08|25|28|3D|40|53|55|57).{3}|42(?:501|701|703|710|883|P01|P07))$/;
/** An API error code like TM_3601. */
const VENDOR_CODE = /^[A-Z]{2,5}_\d{2,5}$/;
const SQL_NAME = /^[\w$.-]{1,63}$/;

/** The first line of a cause in a stack that `describeError` wrote. */
const OWN_HEADER = /^[A-Za-z][\w.]{0,60}(?: \[\w{1,50}\])?$/;
const CAUSED_BY = 'caused by: ';

export interface ErrorText {
  message: string;
  stack?: string;
}

/**
 * The text of an error for the server log: SQL, codes, table names and frames, but no values.
 * Never throws, so logging cannot break the caller.
 */
export function describeError(thrown: unknown): ErrorText {
  try {
    const errors = errorChain(thrown);
    if (errors.length === 0) {
      const code = codeOfObject(thrown);
      return {
        message: `Non-error thrown (${typeof thrown}${code ? `, code ${code}` : ''})`,
      };
    }
    const stack = errors.map(safeStack).join(`\n${CAUSED_BY}`);
    return {
      message: errors.map(safeMessage).join(` | ${CAUSED_BY}`),
      stack: stack.includes('\n    at ') ? stack : undefined,
    };
  } catch {
    return { message: 'Error that cannot be read' };
  }
}

/** Message and stack in one text, for `console.error`. */
export function formatError(thrown: unknown): string {
  const { message, stack } = describeError(thrown);
  return stack ? `${message}\n${stack}` : message;
}

/** Hides emails, URL queries, hashes and SQL parameters. A second run changes nothing more. */
export function hideValues(text: string): string {
  return text
    .replace(VALUES_FOLLOW, ' [values hidden]')
    .replace(/\S+/g, (word) =>
      PRIVATE_WORD.test(word) || isLoginUrl(word) ? HIDDEN : word,
    );
}

/** Any other `@` in a URL counts too, because a password can hold every character. */
function isLoginUrl(word: string): boolean {
  return word.includes('://') && word.includes('@');
}

/** Keeps the path of a URL and hides its query, also when the query has no `=`. */
export function hideUrlValues(url: string): string {
  const path = url.split(/[?#]/, 1)[0] ?? '';
  const safePath = path.split('/').map(hideValues).join('/');
  return path.length < url.length ? `${safePath}?${HIDDEN}` : safePath;
}

/** The body of a ZeptoMail error is a plain `{ error: { code, message, details } }`. */
export function codeOfObject(thrown: unknown): string | undefined {
  const body = thrown as { code?: unknown; error?: { code?: unknown } } | null;
  return [body?.code, body?.error?.code].find(
    (code): code is string =>
      typeof code === 'string' && (isErrorCode(code) || VENDOR_CODE.test(code)),
  );
}

function safeMessage(error: Error): string {
  const code = errorCode(error);
  if (code && SQLSTATE.test(code)) return databaseMessage(error, code);
  const name = errorName(error);
  const message = hideValues(String(error.message));
  return [
    name === 'Error' ? '' : name,
    code && !message.includes(code) ? code : '',
    message,
  ]
    .filter(Boolean)
    .join(': ');
}

/** `detail`, `where` and most messages of a Postgres error hold values, so they are left out. */
function databaseMessage(error: Error, code: string): string {
  const fields: Record<string, unknown> = { ...error };
  const where = ['table', 'column', 'constraint', 'position']
    .filter((key) => SQL_NAME.test(String(fields[key] ?? '')))
    .map((key) => `${key} ${String(fields[key])}`)
    .join(', ');
  const text = SAFE_SQLSTATE.test(code)
    ? hideValues(String(error.message))
    : '[message hidden]';
  return `database error ${code}${where ? ` (${where})` : ''}: ${text}`;
}

function safeStack(error: Error): string {
  if (isOwnStack(error.stack ?? '')) return error.stack ?? '';
  const code = errorCode(error);
  const header = `${errorName(error)}${code ? ` [${code}]` : ''}`;
  const trace = traceOf(error);
  return trace.split('\n').slice(1).every(isTraceLine)
    ? `${header}${trace}`
    : header;
}

/** nestjs-pino puts the text of `describeError` into a new error, which must keep its frames. */
function isOwnStack(stack: string): boolean {
  return stack
    .split('\n')
    .every(
      (line, index) =>
        (index > 0 && isTraceLine(line)) ||
        ((index === 0 || line.startsWith(CAUSED_BY)) &&
          OWN_HEADER.test(line.replace(CAUSED_BY, ''))),
    );
}
