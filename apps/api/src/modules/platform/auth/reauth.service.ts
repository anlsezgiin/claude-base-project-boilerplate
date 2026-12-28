import { BadRequestException, Injectable } from '@nestjs/common';
import { setTimeout } from 'node:timers/promises';
import { DomainException } from '../../shared/common/errors/domain.exception';
import { AuthErrorCode } from '../../shared/common/errors/enums/auth-error-code.enum';
import { AuthProvider } from '../../shared/database/schema/enums/auth-provider.enum';
import type { User } from '../../shared/database/types/user-select.type';
import { AUTH_CONSTANTS } from './auth.constants';
import { AuthService } from './auth.service';
import type { ReauthProof } from './interfaces/reauth-proof.interface';

/** Proves the user again, for actions where a stolen access token must not be enough. */
@Injectable()
export class ReauthService {
  constructor(private readonly authService: AuthService) {}

  async confirm(user: User, { password, idToken }: ReauthProof): Promise<void> {
    if (password && !idToken) {
      await this.authService.assertPassword(user, password);
    } else if (idToken && !password) {
      await this.assertFreshIdToken(user, idToken);
    } else {
      throw new BadRequestException(['send either password or idToken']);
    }
  }

  private async assertFreshIdToken(user: User, idToken: string): Promise<void> {
    // The SDKs load the provider's public keys without a time limit.
    const claims = await Promise.race([
      this.readClaims(user.provider, idToken),
      setTimeout(AUTH_CONSTANTS.PROVIDER_TIMEOUT_MS, null, { ref: false }),
    ]);
    const isFresh =
      Date.now() / 1000 - Number(claims?.iat) <=
      AUTH_CONSTANTS.REAUTH_TOKEN_MAX_AGE_SECONDS;
    if (!user.providerId || claims?.sub !== user.providerId || !isFresh)
      throw new DomainException(AuthErrorCode.REAUTH_FAILED);
  }

  private async readClaims(
    provider: AuthProvider | null,
    idToken: string,
  ): Promise<{ sub: string; iat: number | string } | null> {
    try {
      switch (provider) {
        case AuthProvider.GOOGLE:
          return (await this.authService.verifyGoogleToken(idToken)) ?? null;
        case AuthProvider.APPLE:
          return await this.authService.verifyAppleToken(idToken);
        default:
          return null;
      }
    } catch (error) {
      // A provider that is not set up keeps its own code.
      if (error instanceof DomainException) throw error;
      return null;
    }
  }
}
