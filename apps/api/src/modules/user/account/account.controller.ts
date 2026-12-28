import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Patch,
  Post,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiNoContentResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import { PASSWORD_LIMIT_TEXT } from '../../platform/auth/auth.constants';
import { AuthRateLimit } from '../../platform/auth/decorators/auth-rate-limit.decorator';
import { ApiOkEnvelope } from '../../shared/common/decorators/api-common-responses.decorator';
import { GetUser } from '../../shared/common/decorators/get-user.decorator';
import { AccountService } from './account.service';
import { AccountResponseDto } from './dto/account-response.dto';
import { DeleteAccountDto } from './dto/delete-account.dto';
import { UpdateAccountDto } from './dto/update-account.dto';

@ApiTags('Account')
@ApiBearerAuth()
@ApiUnauthorizedResponse({ description: 'Authentication required' })
@Controller({ path: 'users/me', version: '1' })
export class AccountController {
  constructor(private readonly accountService: AccountService) {}

  @Get()
  @ApiOperation({ summary: 'Get the own account' })
  @ApiOkEnvelope(AccountResponseDto, { description: 'The account' })
  get(@GetUser('id') userId: number): Promise<AccountResponseDto> {
    return this.accountService.get(userId);
  }

  @Patch()
  @ApiOperation({
    summary: 'Change the own name',
    description: 'A missing field stays as it is and null clears it.',
  })
  @ApiOkEnvelope(AccountResponseDto, { description: 'The changed account' })
  @ApiBadRequestResponse({ description: 'Empty or too long name' })
  update(
    @GetUser('id') userId: number,
    @Body() dto: UpdateAccountDto,
  ): Promise<AccountResponseDto> {
    return this.accountService.update(userId, dto);
  }

  @AuthRateLimit(PASSWORD_LIMIT_TEXT)
  @Post('delete')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Delete the own account for good',
    description:
      'Send either `password` or a new `idToken` from the `provider` of the account; every token stops working at once.',
  })
  @ApiNoContentResponse({ description: 'Account and its data deleted' })
  @ApiBadRequestResponse({
    description:
      'Nothing deleted: AUTH_WRONG_PASSWORD, AUTH_SOCIAL_ACCOUNT (has no password), AUTH_REAUTH_FAILED (wrong or old ID token), AUTH_PROVIDER_DISABLED, or COMMON_VALIDATION_FAILED (neither or both sent)',
  })
  @ApiUnprocessableEntityResponse({
    description: 'USER_ADMIN_SELF_DELETE: admins cannot delete themselves',
  })
  delete(
    @GetUser('id') userId: number,
    @Body() dto: DeleteAccountDto,
  ): Promise<void> {
    return this.accountService.delete(userId, dto);
  }
}
