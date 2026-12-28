import {
  defaultStackParser,
  type ErrorEvent,
  type EventHint,
  type Exception,
  type StackFrame,
} from '@sentry/nestjs';
import {
  errorChain,
  errorCode,
  errorName,
  isTraceLine,
  traceOf,
} from './error-parts.util';

/** Error messages can hold SQL parameters or user input, so only these fixed texts are sent. */
const SAFE_MESSAGE =
  /^(?:Cannot (?:read|set) properties of (?:undefined|null)|Maximum call stack size exceeded|fetch failed)/;
const HIDDEN_MESSAGE = '[message hidden, see the server log]';

/** Accepts a trace without a message above it. One odd line and nothing is parsed. */
export function parseStack(stack: string): StackFrame[] {
  const lines = stack.split('\n').filter(Boolean);
  if (!lines.every(isTraceLine)) return [];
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
      type: errorName(error),
      value: SAFE_MESSAGE.exec(error.message)?.[0] ?? HIDDEN_MESSAGE,
      stacktrace: { frames: parseStack(traceOf(error)).map(scrubFrame) },
      ...(index === 0 ? { mechanism } : {}),
    }))
    .reverse();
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

/** Drizzle wraps the Postgres error, so the code is often on a cause. */
function findErrorCode(thrown: unknown): string | undefined {
  return errorChain(thrown)
    .map(errorCode)
    .find((code) => code !== undefined);
}
