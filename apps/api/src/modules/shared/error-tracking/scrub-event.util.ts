import { isNativeError } from 'node:util/types';
import {
  defaultStackParser,
  type ErrorEvent,
  type EventHint,
  type Exception,
  type StackFrame,
} from '@sentry/nestjs';

/** Error messages can hold SQL parameters or user input, so only these fixed texts are sent. */
const SAFE_MESSAGE =
  /^(?:Cannot (?:read|set) properties of (?:undefined|null)|Maximum call stack size exceeded|fetch failed)/;
const HIDDEN_MESSAGE = '[message hidden, see the server log]';

const ERROR_NAME = /^[A-Za-z][\w.]{0,60}$/;
/** A Postgres SQLSTATE like 23505, or a name like ECONNREFUSED. */
const ERROR_CODE = /^(?:[\dA-Z]{5}|[A-Z_]{3,50})$/;
const MAX_CAUSES = 5;

/** The name at the start of a stack: `TypeError` or `TypeError [ERR_X]`. */
const STACK_NAME = /^[\w.$]+(?: \[\w+\])?/;
/** A trace line must end in a code location: a file path, a Node module or a built-in. */
const TRACE_LINE =
  /^ {4}at (?:async )?(?:.+ \()?(?:(?:\/|[A-Z]:\\|node:|file:\/\/\/).*:\d+:\d+|<anonymous>|native|index \d+)\)?$/;

/** Accepts a trace without a message above it. One odd line and nothing is parsed. */
export function parseStack(stack: string): StackFrame[] {
  const lines = stack.split('\n').filter(Boolean);
  if (!lines.every((line) => TRACE_LINE.test(line))) return [];
  return defaultStackParser(lines.join('\n'));
}

/** Builds a new event from known safe fields, so anything the SDK adds later is dropped. */
export function scrubEvent(event: ErrorEvent, hint: EventHint): ErrorEvent {
  const code = findErrorCode(hint.originalException);
  return {
    type: undefined,
    event_id: event.event_id,
    timestamp: event.timestamp,
    level: event.level,
    platform: event.platform,
    environment: event.environment,
    release: event.release,
    contexts: { runtime: event.contexts?.runtime },
    tags: { ...event.tags, ...(code ? { error_code: code } : {}) },
    ...(event.user?.id ? { user: { id: event.user.id } } : {}),
    // Sentry must not guess the IP address from the connection.
    sdk: { settings: { infer_ip: 'never' } },
    exception: { values: buildExceptions(event, hint.originalException) },
  };
}

/** Built from the errors themselves: only there can the message be cut out of the stack. */
function buildExceptions(event: ErrorEvent, thrown: unknown): Exception[] {
  const mechanism = event.exception?.values?.at(-1)?.mechanism;
  const errors = errorChain(thrown);
  if (errors.length === 0) {
    return [{ type: 'Error', value: HIDDEN_MESSAGE, mechanism }];
  }
  // Sentry wants the deepest cause first.
  return errors
    .map((error, index) => ({
      type: ERROR_NAME.test(error.name) ? error.name : 'Error',
      value: SAFE_MESSAGE.exec(error.message)?.[0] ?? HIDDEN_MESSAGE,
      stacktrace: { frames: parseStack(traceOf(error)).map(scrubFrame) },
      ...(index === 0 ? { mechanism } : {}),
    }))
    .reverse();
}

/** The stack without its `Name: message` start, or nothing when that start is not as expected. */
function traceOf({ stack, message }: Error): string {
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

/** Leaves out source lines and local variables. */
function scrubFrame(frame: StackFrame): StackFrame {
  return {
    filename: frame.filename,
    module: frame.module,
    function: frame.function,
    lineno: frame.lineno,
    colno: frame.colno,
    in_app: frame.in_app,
  };
}

/** The error and its causes, outermost first. */
function errorChain(thrown: unknown): Error[] {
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

/** Drizzle wraps the Postgres error, so the code is often on a cause. */
function findErrorCode(thrown: unknown): string | undefined {
  return errorChain(thrown)
    .map((error) => (error as { code?: unknown }).code)
    .find(
      (code): code is string =>
        typeof code === 'string' && ERROR_CODE.test(code),
    );
}
