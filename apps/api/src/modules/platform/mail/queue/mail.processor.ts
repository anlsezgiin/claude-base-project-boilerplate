import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger, OnApplicationShutdown } from '@nestjs/common';
import { Job } from 'bullmq';
import {
  DEFAULT_QUEUE_CONCURRENCY,
  QUEUE_NAMES,
} from '../../queue/constants/queue.constants';
import { describeError } from '../../../shared/error-tracking/describe-error.util';
import { reportFailedJob } from '../../../shared/error-tracking/error-tracking';
import { RedisService } from '../../../shared/redis/redis.service';
import { MailService } from '../mail.service';
import { MailJob } from './mail-queue.types';

/** Read from `process.env` because the decorator runs before DI. */
const CONCURRENCY = Math.max(
  1,
  Number(process.env.QUEUE_CONCURRENCY ?? DEFAULT_QUEUE_CONCURRENCY),
);

// Dedup window for OTP mail. The key is claimed before the send, so duplicate
// jobs can't both send. It holds `sending:<job id>`, then `sent`.
const MAIL_DEDUP_TTL_SECONDS = 900;

/** Sends queued mail. A failed send throws, so BullMQ retries it. */
@Processor(QUEUE_NAMES.MAIL, { concurrency: CONCURRENCY })
export class MailProcessor extends WorkerHost implements OnApplicationShutdown {
  private readonly logger = new Logger(MailProcessor.name);

  constructor(
    private readonly mail: MailService,
    private readonly redis: RedisService,
  ) {
    super();
  }

  async process(job: Job<MailJob>): Promise<void> {
    const data = job.data;

    const dedupKey = `mail:sent:${data.template}:${data.to}:${data.code}`;
    const claim = `sending:${job.id}`;
    const claimed = await this.redis.acquireLock(
      dedupKey,
      MAIL_DEDUP_TTL_SECONDS,
      claim,
    );
    // Its own claim means that a shutdown stopped this job during the send, so it sends again.
    if (!claimed && (await this.redis.get(dedupKey)) !== claim) {
      this.logger.debug(
        `Mail ${data.template} already sent; skipping duplicate`,
      );
      return;
    }

    try {
      await this.send(data);
    } catch (err) {
      // Release the claim so BullMQ's retry can re-send.
      await this.redis.del(dedupKey);
      throw err;
    }
    await this.markSent(dedupKey);
  }

  /** Never throws: the mail is out, and a failed job would send it again. */
  private async markSent(dedupKey: string): Promise<void> {
    try {
      await this.redis.setWithExpirySeconds(
        dedupKey,
        'sent',
        MAIL_DEDUP_TTL_SECONDS,
      );
    } catch (err) {
      this.logger.warn(
        `Could not mark a mail as sent: ${describeError(err).message}`,
      );
    }
  }

  /** Add a case here for each new `MailJob` template. */
  private async send(data: MailJob): Promise<void> {
    switch (data.template) {
      case 'verify-email':
        await this.mail.sendVerificationEmail(data.to, data.code);
        return;
      case 'password-reset':
        await this.mail.sendPasswordResetEmail(data.to, data.code);
        return;
    }
  }

  async onApplicationShutdown(): Promise<void> {
    if (!this.worker.isRunning()) return;
    await this.worker.close();
  }

  /** Without a listener BullMQ prints the raw error to the console. */
  @OnWorkerEvent('error')
  onError(err: Error): void {
    this.logger.error(`Mail worker error: ${describeError(err).message}`);
  }

  @OnWorkerEvent('failed')
  onFailed(job: Job<MailJob> | undefined, err: Error): void {
    reportFailedJob(err, QUEUE_NAMES.MAIL, job);
    // BullMQ passes no job when a stalled job was already removed.
    if (!job) {
      this.logger.error(`Mail worker failure: ${describeError(err).message}`);
      return;
    }
    const attempts = job.opts.attempts ?? 1;
    this.logger.error(
      `Mail job ${job.id} (${job.data.template}) failed (attempt ${job.attemptsMade}/${attempts}): ${describeError(err).message}`,
    );
  }
}
