import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { firstValueFrom, from, timeout } from 'rxjs';
import { ApiError, SendMailClient } from 'zeptomail';
import { describeError } from '../../shared/error-tracking/describe-error.util';
import { getVerifyEmailTemplate } from './templates/verify-email-template';
import { getPasswordResetTemplate } from './templates/password-reset-template';

/** The SDK has no time limit, so a hung call would hold a worker slot forever. */
const SEND_TIMEOUT_MS = 15_000;

/** The type files of the SDK do not resolve here, so its classes are `any`. */
function isApiError(
  error: unknown,
): error is { statusCode: number; data: unknown } {
  return error instanceof ApiError;
}

@Injectable()
export class MailService {
  private readonly logger = new Logger(MailService.name);
  private readonly client: SendMailClient | null;
  private readonly fromAddress: string | null;
  private readonly fromName: string | null;

  constructor(private readonly configService: ConfigService) {
    const url = this.configService.get<string>('ZEPTOMAIL_URL');
    const token = this.configService.get<string>('ZEPTOMAIL_TOKEN');
    this.fromAddress =
      this.configService.get<string>('MAIL_FROM_ADDRESS') ?? null;
    this.fromName = this.configService.get<string>('MAIL_FROM_NAME') ?? null;
    this.client = url && token ? new SendMailClient({ url, token }) : null;
  }

  async sendVerificationEmail(to: string, code: string): Promise<void> {
    await this.sendHtml(
      to,
      'Verify your email',
      getVerifyEmailTemplate({ code }),
    );
  }

  async sendPasswordResetEmail(to: string, code: string): Promise<void> {
    await this.sendHtml(
      to,
      'Reset your password',
      getPasswordResetTemplate({ code }),
    );
  }

  /** Throws on send failure so the mail queue worker can retry. */
  private async sendHtml(
    to: string,
    subject: string,
    htmlbody: string,
  ): Promise<void> {
    if (!this.client || !this.fromAddress || !this.fromName) {
      this.logger.warn(
        `Mail not configured (ZEPTOMAIL_*, MAIL_FROM_*). "${subject}" not sent.`,
      );
      return;
    }
    try {
      const sending = this.client.sendMail({
        from: { address: this.fromAddress, name: this.fromName },
        to: [{ email_address: { address: to, name: to } }],
        subject,
        htmlbody,
      });
      const answer: unknown = await firstValueFrom(
        from(sending).pipe(timeout(SEND_TIMEOUT_MS)),
      );
      // The SDK also resolves when a 2xx answer is HTML or empty.
      if (typeof answer !== 'object' || answer === null) {
        throw new Error('The answer is not JSON');
      }
      // No address in the logs: it is personal data.
      this.logger.log(`Mail sent: "${subject}"`);
    } catch (error) {
      // The message of an ApiError is text from the answer, so log only its status and code.
      const isAnswer = isApiError(error);
      const { message, stack } = describeError(isAnswer ? error.data : error);
      const status = isAnswer ? ` (HTTP ${error.statusCode})` : '';
      this.logger.error(
        `Failed to send "${subject}"${status}: ${message}`,
        stack,
      );
      throw new Error('Failed to send email');
    }
  }
}
