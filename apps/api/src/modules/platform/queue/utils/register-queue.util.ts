import { BullModule, type RegisterQueueOptions } from '@nestjs/bullmq';
import type { DynamicModule } from '@nestjs/common';
import { Queue } from 'bullmq';
import { logErrorsOf } from '../../../shared/error-tracking/log-errors.util';

class LoggedQueue extends Queue {
  constructor(...args: ConstructorParameters<typeof Queue>) {
    super(...args);
    logErrorsOf(this, `Queue ${this.name}`);
  }
}

/** Use this instead of `BullModule.registerQueue()`, so connection errors are logged safely. */
export function registerQueue(options: RegisterQueueOptions): DynamicModule {
  BullModule.queueClass = LoggedQueue;
  return BullModule.registerQueue(options);
}
