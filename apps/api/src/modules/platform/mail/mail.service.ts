import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  codeOfObject,
  describeError,
} from '../../shared/error-tracking/describe-error.util';
import { getVerifyEmailTemplate } from './templates/verify-email-template';
import { getPasswordResetTemplate } from './templates/password-reset-template';
import {
  mailEndpoint,
  mailHeaders,
  readJsonObject,
} from './utils/zeptomail.util';

/** Long enough for a slow send: a mail that arrives after a timeout is sent again. */
const SEND_TIMEOUT_MS = 30_000;

@Injectable()
export class MailService {
  private readonly logger = new Logger(MailService.name);
  private readonly endpoint: string | null;
  private readonly token: string | null;
  private readonly fromAddress: string | null;
  private readonly fromName: string | null;

  constructor(private readonly configService: ConfigService) {
    const url = this.configService.get<string>('ZEPTOMAIL_URL');
    this.endpoint = url ? mailEndpoint(url) : null;
    this.token = this.configService.get<string>('ZEPTOMAIL_TOKEN') ?? null;
    this.fromAddress =
      this.configService.get<string>('MAIL_FROM_ADDRESS') ?? null;
    this.fromName = this.configService.get<string>('MAIL_FROM_NAME') ?? null;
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
    const { endpoint, token, fromAddress, fromName } = this;
    if (!endpoint || !token || !fromAddress || !fromName) {
      this.logger.warn(
        `Mail not configured (ZEPTOMAIL_*, MAIL_FROM_*). "${subject}" not sent.`,
      );
      return;
    }
    let status = '';
    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: mailHeaders(token),
        body: JSON.stringify({
          from: { address: fromAddress, name: fromName },
          to: [{ email_address: { address: to, name: to } }],
          subject,
          htmlbody,
        }),
        // Also ends a slow read of the answer.
        signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
        // A redirect could send the mail to another host.
        redirect: 'error',
      });
      status = ` (HTTP ${response.status})`;
      const answer = await readJsonObject(response);
      // Only the code: the message of ZeptoMail can hold the address.
      if (!response.ok) {
        throw new Error(codeOfObject(answer) ?? 'no error code');
      }
      // No address in the logs: it is personal data.
      this.logger.log(`Mail sent: "${subject}"`);
    } catch (error) {
      const { message, stack } = describeError(error);
      this.logger.error(
        `Failed to send "${subject}"${status}: ${message}`,
        stack,
      );
      throw new Error('Failed to send email');
    }
  }
}
