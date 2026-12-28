import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString } from 'class-validator';

export class DeleteAccountDto {
  @ApiPropertyOptional({
    description: 'For an account with a password. Not together with `idToken`.',
    example: 'password123',
  })
  @IsString()
  @IsOptional()
  password?: string;

  @ApiPropertyOptional({
    description:
      'From a new sign-in with the `provider` of the account, at most 5 minutes old.',
    example: 'eyJhbGciOiJSUzI1NiIsImtpZCI6IjEifQ...',
  })
  @IsString()
  @IsOptional()
  idToken?: string;

  @ApiPropertyOptional({
    description:
      'Send it whenever `provider` is `apple`, also with a password: it comes from a new Apple sign-in and ends the link to the app.',
    example: 'c6a5f0d2b1e94...',
  })
  @IsString()
  @IsOptional()
  appleAuthorizationCode?: string;
}
