import { isNativeError } from 'node:util/types';

const ERROR_NAME = /^[A-Za-z][\w.]{0,60}$/;
/** A Postgres SQLSTATE like 23505, or a name like ECONNREFUSED. */
const ERROR_CODE = /^(?:[\dA-Z]{5}|[A-Z_]{3,50})$/;
const MAX_CAUSES = 5;

/** The name at the start of a stack: `TypeError` or `TypeError [ERR_X]`. */
const STACK_NAME = /^[\w.$]+(?: \[\w+\])?/;
/** A trace line must end in a code location: a file path, a Node module or a built-in. */
const TRACE_LINE =
  /^ {4}at (?:async )?(?:.+ \()?(?:(?:\/|[A-Z]:\\|node:|file:\/\/\/).*:\d+:\d+|<anonymous>|native|index \d+)\)?$/;

export function isTraceLine(line: string): boolean {
  return TRACE_LINE.test(line);
}

/** The stack without its `Name: message` start, or nothing when that start is not as expected. */
export function traceOf({ stack, message }: Error): string {
  const name = STACK_NAME.exec(stack ?? '')?.[0];
  if (!stack || !name) return '';
  let rest = stack.slice(name.length);
  if (rest.startsWith(': ')) {
    // The message was changed after the stack was made, so its end is unknown.
    if (!rest.startsWith(message, 2)) return '';
    rest = rest.slice(2 + message.length);
  }
  return rest.startsWith('\n    at ') ? rest : '';
}

/** The error and its causes, outermost first. */
export function errorChain(thrown: unknown): Error[] {
  const errors: Error[] = [];
  let current = thrown;
  while (
    (isNativeError(current) || current instanceof Error) &&
    errors.length <= MAX_CAUSES
  ) {
    if (errors.includes(current)) break;
    errors.push(current);
    current = current.cause;
  }
  return errors;
}

/** The class name, or `Error` when the name could be free text. */
export function errorName({ name }: Error): string {
  return ERROR_NAME.test(name) ? name : 'Error';
}

/** The code, or nothing when it could be free text. */
export function errorCode(error: Error): string | undefined {
  const { code } = error as { code?: unknown };
  return typeof code === 'string' && isErrorCode(code) ? code : undefined;
}

export function isErrorCode(code: string): boolean {
  return ERROR_CODE.test(code);
}
