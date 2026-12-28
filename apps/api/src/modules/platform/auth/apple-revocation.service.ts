import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import appleSignin from 'apple-signin-auth';
import { AuthProvider } from '../../shared/database/schema/enums/auth-provider.enum';
import type { User } from '../../shared/database/types/user-select.type';
import { describeError } from '../../shared/error-tracking/describe-error.util';
import { AUTH_CONSTANTS } from './auth.constants';

const APPLE_AUTH_URL = 'https://appleid.apple.com/auth';
/** The fixed error codes of Apple, like invalid_grant. Any other text stays out of the log. */
const APPLE_ERROR = /^(?:invalid|unauthorized|unsupported)_[a-z_]{1,20}$/;

/** Ends the Sign in with Apple link of a user, as Apple asks for on account deletion. */
@Injectable()
export class AppleRevocationService {
  private readonly logger = new Logger(AppleRevocationService.name);

  constructor(private readonly configService: ConfigService) {}

  /** Never throws: a problem with Apple must not block the deletion. */
  async revoke(
    user: Pick<User, 'provider' | 'providerId'>,
    authorizationCode?: string,
  ): Promise<void> {
    if (user.provider !== AuthProvider.APPLE) {
      if (authorizationCode)
        this.logger.warn(
          'Apple code ignored: the account does not sign in with Apple',
        );
      return;
    }
    if (!authorizationCode) {
      this.logger.warn(
        'Apple tokens not revoked: the app sent no appleAuthorizationCode',
      );
      return;
    }
    try {
      const client = this.clientParams();
      if (!client) {
        this.logger.warn(
          'Apple tokens not revoked: APPLE_BUNDLE_ID, APPLE_TEAM_ID, APPLE_KEY_ID or APPLE_PRIVATE_KEY is not set',
        );
        return;
      }
      const response = await this.post('token', {
        ...client,
        grant_type: 'authorization_code',
        code: authorizationCode,
      });
      const { refresh_token: token, id_token: idToken } =
        await readFields(response);
      if (typeof token !== 'string')
        throw new Error('no refresh token in the answer');
      if (!user.providerId || subjectOf(idToken) !== user.providerId)
        throw new Error('the code is not from the Apple user of this account');
      await this.post('revoke', {
        ...client,
        token,
        token_type_hint: 'refresh_token',
      });
    } catch (error) {
      this.logger.warn(
        `Apple tokens not revoked: ${describeError(error).message}`,
      );
    }
  }

  private clientParams(): Record<string, string> | null {
    const clientID = this.configService.get<string>('APPLE_BUNDLE_ID');
    const teamID = this.configService.get<string>('APPLE_TEAM_ID');
    const keyIdentifier = this.configService.get<string>('APPLE_KEY_ID');
    const privateKey = this.configService.get<string>('APPLE_PRIVATE_KEY');
    if (!clientID || !teamID || !keyIdentifier || !privateKey) return null;
    return {
      client_id: clientID,
      client_secret: appleSignin.getClientSecret({
        clientID,
        teamID,
        keyIdentifier,
        privateKey,
      }),
    };
  }

  /** Own calls, because the ones of the SDK have no time limit and hide error answers. */
  private async post(
    path: 'token' | 'revoke',
    params: Record<string, string>,
  ): Promise<Response> {
    const response = await fetch(`${APPLE_AUTH_URL}/${path}`, {
      method: 'POST',
      body: new URLSearchParams(params),
      signal: AbortSignal.timeout(AUTH_CONSTANTS.PROVIDER_TIMEOUT_MS),
      // A redirect could send the code and the client secret to another host.
      redirect: 'error',
    });
    if (!response.ok) {
      const { error } = await readFields(response);
      const reason =
        typeof error === 'string' && APPLE_ERROR.test(error)
          ? error
          : 'no error code';
      throw new Error(`${path} answered HTTP ${response.status}, ${reason}`);
    }
    return response;
  }
}

/** A parse error could quote the tokens, so a bad answer just has no fields. */
async function readFields(
  response: Response,
): Promise<Record<string, unknown>> {
  const body: unknown = await response.json().catch(() => null);
  return { ...(body as object | null) };
}

/** Needs no signature check, because the token came straight from Apple over TLS. */
function subjectOf(idToken: unknown): unknown {
  try {
    const payload = String(idToken).split('.')[1] ?? '';
    const claims: unknown = JSON.parse(
      Buffer.from(payload, 'base64url').toString('utf8'),
    );
    return (claims as { sub?: unknown } | null)?.sub;
  } catch {
    return undefined;
  }
}
