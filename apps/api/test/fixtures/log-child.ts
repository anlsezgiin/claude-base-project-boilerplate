// Child process for log-personal-data.e2e-spec.ts: the real app plus routes that fail with real Postgres errors.
import '../../src/instrument';
import {
  Controller,
  Get,
  Inject,
  Logger,
  Module,
  Redirect,
} from '@nestjs/common';
import { getQueueToken } from '@nestjs/bullmq';
import { ModuleRef, NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { Queue } from 'bullmq';
import { sql } from 'drizzle-orm';
import { Logger as PinoNestLogger } from 'nestjs-pino';
import { AppModule } from '../../src/app.module';
import { MailModule } from '../../src/modules/platform/mail/mail.module';
import { MailQueueService } from '../../src/modules/platform/mail/queue/mail-queue.service';
import { QUEUE_NAMES } from '../../src/modules/platform/queue/constants/queue.constants';
import { WebhookDeliveryModule } from '../../src/modules/platform/webhooks/webhook-delivery.module';
import { WebhookDeliveryService } from '../../src/modules/platform/webhooks/webhook-delivery.service';
import { configureVersioning } from '../../src/modules/shared/common/config/app-versioning';
import { Public } from '../../src/modules/shared/common/decorators/public.decorator';
import { HttpExceptionFilter } from '../../src/modules/shared/common/filters/http-exception.filter';
import { DATABASE_TOKENS } from '../../src/modules/shared/database/database.tokens';
import type { DrizzleDB } from '../../src/modules/shared/database/database.types';

const EMAIL = 'victim@mail.example';
const HASH = '$2b$12$abcdefghijklmnopqrstuuKQeQhF6m1nV8u9w0x1y2z3A4B5C6D7E';

@Public()
@Controller({ path: 'probe', version: '1' })
class ProbeController {
  constructor(
    @Inject(DATABASE_TOKENS.DRIZZLE) private readonly db: DrizzleDB,
  ) {}

  private insert(email: string | null) {
    return this.db.execute(
      sql`insert into probe (email, hash) values (${email}, ${HASH})`,
    );
  }

  @Get('unique')
  async unique(): Promise<void> {
    await this.db.execute(sql`delete from probe`);
    await this.insert(EMAIL);
    await this.insert(EMAIL);
  }

  @Get('not-null')
  async notNull(): Promise<void> {
    await this.insert(null);
  }

  @Get('cast')
  async cast(): Promise<void> {
    await this.db.execute(sql`select cast(${EMAIL} as integer)`);
  }

  @Get('nested')
  async nested(): Promise<void> {
    try {
      await this.cast();
    } catch (cause) {
      throw new Error(`could not load ${EMAIL}\nsecond line Jane-Roe@x.y`, {
        cause,
      });
    }
  }

  @Get('raise')
  async raise(): Promise<void> {
    await this.db.execute(sql`select probe_raise(${'Jane Roe'})`);
  }

  @Get('thrown-string')
  thrown(): never {
    throw EMAIL;
  }

  @Get('log-object')
  async logObject(): Promise<object> {
    await this.cast().catch((error: unknown) =>
      new Logger('Probe').error(error),
    );
    return {};
  }

  @Get('redirect')
  @Redirect('https://app.example/cb?token=location-secret')
  redirect(): void {}
}

/** Uses both queues, and emits a login error on each. */
@Public()
@Controller({ path: 'queues', version: '1' })
class QueueProbeController {
  constructor(
    private readonly modules: ModuleRef,
    private readonly mail: MailQueueService,
    private readonly hooks: WebhookDeliveryService,
  ) {}

  @Get()
  async use(): Promise<object> {
    await this.mail.enqueue({
      template: 'verify-email',
      to: EMAIL,
      // New every time: the mail worker skips a code it has sent before.
      code: String(Date.now()),
    });
    await this.hooks.deliver(
      { urlEnvVar: 'PROBE_HOOK_URL', secretEnvVar: 'PROBE_HOOK_SECRET' },
      ['item'],
    );
    return [QUEUE_NAMES.MAIL, QUEUE_NAMES.WEBHOOK_DELIVERY].map((name) => {
      // The same instances the app itself uses.
      const queue = this.modules.get<Queue>(getQueueToken(name), {
        strict: false,
      });
      const listeners = queue.listenerCount('error');
      queue.emit(
        'error',
        Object.assign(new Error('WRONGPASS probe'), {
          command: { name: 'auth', args: ['emit-secret'] },
        }),
      );
      return { name: queue.name, listeners };
    });
  }
}

@Module({
  imports: [AppModule, MailModule, WebhookDeliveryModule],
  controllers: [ProbeController, QueueProbeController],
})
class ProbeModule {}

async function main(): Promise<void> {
  const app = await NestFactory.create<NestExpressApplication>(ProbeModule, {
    bufferLogs: true,
  });
  app.useLogger(app.get(PinoNestLogger));
  configureVersioning(app);
  app.useGlobalFilters(new HttpExceptionFilter());
  await app.listen(Number(process.env.PORT), '127.0.0.1');
  process.stdout.write('LISTENING\n');
}

void main();
