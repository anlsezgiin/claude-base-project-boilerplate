import { Global, Module, type OnApplicationShutdown } from '@nestjs/common';
import { flushErrorTracking } from './error-tracking';

/** Global modules shut down last, so errors from closing workers are flushed too. */
@Global()
@Module({})
export class ErrorTrackingModule implements OnApplicationShutdown {
  async onApplicationShutdown(): Promise<void> {
    await flushErrorTracking();
  }
}
