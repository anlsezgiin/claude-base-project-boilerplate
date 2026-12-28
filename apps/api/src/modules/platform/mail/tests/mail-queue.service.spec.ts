import type { ConfigService } from '@nestjs/config';
import type { Queue } from 'bullmq';
import { MailQueueService } from '../queue/mail-queue.service';
import type { MailJob } from '../queue/mail-queue.types';

it('removes a mail job when done and after its last try, and keeps retries', async () => {
  const add = jest.fn();
  const service = new MailQueueService(
    { add } as unknown as Queue<MailJob>,
    { get: () => undefined } as unknown as ConfigService,
  );
  const job: MailJob = { template: 'verify-email', to: 'a@b.c', code: '1' };
  await service.enqueue(job);
  expect(add).toHaveBeenCalledWith('verify-email', job, {
    attempts: 3,
    backoff: { type: 'exponential', delay: 1000 },
    removeOnComplete: true,
    removeOnFail: true,
  });
});
