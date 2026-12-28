import { Injectable, UnauthorizedException } from '@nestjs/common';
import { AppleRevocationService } from '../../platform/auth/apple-revocation.service';
import { AuthService } from '../../platform/auth/auth.service';
import { ReauthService } from '../../platform/auth/reauth.service';
import { DomainException } from '../../shared/common/errors/domain.exception';
import { UserErrorCode } from '../../shared/common/errors/enums/user-error-code.enum';
import { UserRepository } from '../../shared/database/repositories/user.repository';
import { UserRole } from '../../shared/database/schema/enums/user-role.enum';
import type { User } from '../../shared/database/types/user-select.type';
import { AccountResponseDto } from './dto/account-response.dto';
import { DeleteAccountDto } from './dto/delete-account.dto';
import { UpdateAccountDto } from './dto/update-account.dto';

@Injectable()
export class AccountService {
  constructor(
    private readonly userRepository: UserRepository,
    private readonly authService: AuthService,
    private readonly reauthService: ReauthService,
    private readonly appleRevocation: AppleRevocationService,
  ) {}

  async get(userId: number): Promise<AccountResponseDto> {
    return this.toAccount(await this.userRepository.findById(userId));
  }

  async update(
    userId: number,
    { firstName, lastName }: UpdateAccountDto,
  ): Promise<AccountResponseDto> {
    // Drizzle refuses an update without a value.
    if (firstName === undefined && lastName === undefined)
      return this.get(userId);
    return this.toAccount(
      await this.userRepository.updateNames(userId, { firstName, lastName }),
    );
  }

  async delete(
    userId: number,
    { password, idToken, appleAuthorizationCode }: DeleteAccountDto,
  ): Promise<void> {
    const user = this.assertFound(await this.userRepository.findById(userId));
    // A product must not lose its last admin by mistake.
    if (user.role === UserRole.ADMIN)
      throw new DomainException(UserErrorCode.ADMIN_SELF_DELETE);
    await this.reauthService.confirm(user, { password, idToken });
    // The row goes last: after a crash the account is still whole and the user can try again.
    await this.appleRevocation.revoke(user, appleAuthorizationCode);
    if (user.email) await this.authService.discardResetCode(user.email);
    await this.userRepository.deleteById(user.id);
  }

  /** The JWT guard found the user, so a missing row was deleted a moment ago. */
  private assertFound(user: User | undefined): User {
    if (!user) throw new UnauthorizedException('User not found');
    return user;
  }

  private toAccount(row: User | undefined): AccountResponseDto {
    const user = this.assertFound(row);
    return {
      id: user.id,
      email: user.email,
      firstName: user.firstName,
      lastName: user.lastName,
      role: user.role,
      isActive: user.isActive,
      createdAt: user.createdAt,
      updatedAt: user.updatedAt,
      emailVerified: user.emailVerified,
      picture: user.picture,
      provider: user.provider,
      hasPassword: user.password !== null,
    };
  }
}
