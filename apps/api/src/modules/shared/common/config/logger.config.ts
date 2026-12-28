import { stdSerializers, type Options } from 'pino-http';
import {
  describeError,
  hideUrlValues,
  hideValues,
} from '../../error-tracking/describe-error.util';
import { errorName } from '../../error-tracking/error-parts.util';

/** Only these request headers are logged. Others can hold tokens, cookies, emails or URLs. */
const LOGGED_HEADERS = [
  'user-agent',
  'content-type',
  'content-length',
  'x-request-id',
  'x-forwarded-for',
];

/** Request log without tokens, query values or raw errors. Same in development and production. */
export const pinoHttpOptions: Options = {
  redact: {
    paths: ['res.headers["set-cookie"]', 'res.headers.location'],
    censor: '[redacted]',
  },
  // The serializers below get the raw request, response and error.
  wrapSerializers: false,
  serializers: {
    req: serializeRequest,
    res: stdSerializers.res,
    err: serializeError,
  },
  hooks: {
    // Without a text, pino would copy the raw message of an error into `msg`.
    logMethod(args, method) {
      const [first, text] = args as unknown[];
      const err =
        first instanceof Error ? first : (first as { err?: unknown })?.err;
      if (err && text === undefined) {
        const fields = first instanceof Error ? { err } : first;
        method.apply(this, [fields, describeError(err).message]);
      } else {
        method.apply(this, args);
      }
    },
  },
  transport:
    process.env.NODE_ENV !== 'production'
      ? { target: 'pino-pretty' }
      : undefined,
};

function serializeRequest(req: Parameters<typeof stdSerializers.req>[0]) {
  const { id, method, url, headers, remoteAddress, remotePort } =
    stdSerializers.req(req);
  return {
    id,
    method,
    url: hideUrlValues(url ?? ''),
    headers: Object.fromEntries(
      LOGGED_HEADERS.filter((key) => headers[key] !== undefined).map((key) => [
        key,
        hideValues(String(headers[key])),
      ]),
    ),
    remoteAddress,
    remotePort,
  };
}

function serializeError(err: unknown) {
  return {
    type: err instanceof Error ? errorName(err) : typeof err,
    ...describeError(err),
  };
}
