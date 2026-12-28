import { Logger } from '@nestjs/common';
import { describeError } from './describe-error.util';

interface ErrorEmitter {
  on(event: 'error', listener: (error: Error) => void): unknown;
}

/**
 * Logs the errors of a Redis client or queue. Without a listener they are printed raw, and a failed
 * login holds the password. No stack: a Redis that is down makes many errors.
 */
export function logErrorsOf<T extends ErrorEmitter>(
  client: T,
  name: string,
): T {
  const logger = new Logger(name);
  client.on('error', (error) => logger.error(describeError(error).message));
  return client;
}
