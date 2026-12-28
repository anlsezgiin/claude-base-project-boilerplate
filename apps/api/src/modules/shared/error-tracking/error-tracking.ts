import {
  captureException,
  flush,
  init,
  isEnabled,
  type ExhaustiveDataCollection,
} from '@sentry/nestjs';
import type { ErrorContext } from './error-context.interface';
import { formatError } from './describe-error.util';
import { parseStack, scrubEvent } from './scrub-event.util';

const FLUSH_TIMEOUT_MS = 2000;

/** The SDK collects all of this by default. A new category in an SDK update fails the build. */
const COLLECT_NOTHING = {
  userInfo: false,
  cookies: false,
  httpHeaders: false,
  httpBodies: [],
  urlQueryParams: false,
  graphQL: { document: false, variables: false },
  genAI: { inputs: false, outputs: false },
  mcp: { inputs: false, outputs: false },
  databaseQueryData: false,
  queues: false,
  stackFrameVariables: false,
  frameContextLines: 0,
} satisfies ExhaustiveDataCollection;

/** Runs before the env vars are validated. Without SENTRY_DSN nothing is sent. */
export function initErrorTracking(): void {
  // Node turns unhandled rejections into uncaught exceptions, so this covers both.
  process.on('uncaughtException', logReportAndExit);

  const dsn = process.env.SENTRY_DSN?.trim();
  if (!dsn) return;

  init({
    dsn,
    environment:
      process.env.SENTRY_ENVIRONMENT?.trim() ||
      process.env.NODE_ENV ||
      'development',
    // The defaults would report every queue retry and patch modules at load time.
    defaultIntegrations: false,
    enableRuntimeChannelInjection: false,
    dataCollection: COLLECT_NOTHING,
    includeServerName: false,
    maxBreadcrumbs: 0,
    sendClientReports: false,
    spotlight: false,
    shutdownTimeout: FLUSH_TIMEOUT_MS,
    stackParser: parseStack,
    beforeSend: scrubEvent,
  });
}

let crashed = false;

/** Node and the SDK would print the raw error, with the SQL parameters of a failed query. */
function logReportAndExit(error: unknown): void {
  process.exitCode = 1;
  console.error('Uncaught error:', formatError(error));
  // Only the first crash is reported. Later ones are often just its result.
  if (crashed) return;
  crashed = true;
  // Ends the process also when the flush never does.
  setTimeout(() => process.exit(1), FLUSH_TIMEOUT_MS + 500).unref();
  if (isErrorTrackingOn()) {
    captureException(error, {
      captureContext: { level: 'fatal' },
      mechanism: { handled: false, type: 'auto.node.onuncaughtexception' },
    });
  }
  void flushErrorTracking().finally(() => process.exit(1));
}

/** False when SENTRY_DSN is empty, not a real DSN, or init never ran (tests). */
export function isErrorTrackingOn(): boolean {
  return isEnabled();
}

/** Sends one unexpected error. Never throws, so a failed report cannot break the caller. */
export function reportError(
  error: unknown,
  { userId, ...tags }: ErrorContext = {},
): void {
  if (!isErrorTrackingOn()) return;
  try {
    captureException(error, {
      tags: { ...tags },
      ...(userId ? { user: { id: userId } } : {}),
    });
  } catch {
    // The caller has already logged the error itself.
  }
}

/** Skips jobs that BullMQ will retry: only the final failure sets `finishedOn`. */
export function reportFailedJob(
  error: Error,
  queue: string,
  job: { name: string; finishedOn?: number } | undefined,
): void {
  // No job means it stalled too often and was already removed, so it is final too.
  if (job && !job.finishedOn) return;
  reportError(error, { queue, job: job?.name });
}

/** Waits a short time for reports that are still on their way. */
export async function flushErrorTracking(): Promise<void> {
  if (isErrorTrackingOn()) await flush(FLUSH_TIMEOUT_MS);
}
