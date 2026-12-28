import { ApiProperty } from '@nestjs/swagger';
import { UserResponseDto } from '../../../platform/auth/dto/user-response.dto';
import { AuthProvider } from '../../../shared/database/schema/enums/auth-provider.enum';

export class AccountResponseDto extends UserResponseDto {
  @ApiProperty({ example: true })
  emailVerified: boolean;

  @ApiProperty({
    type: String,
    nullable: true,
    example: 'https://example.com/jane.png',
  })
  picture: string | null;

  @ApiProperty({
    description: 'The Google or Apple sign-in used last, or null.',
    enum: AuthProvider,
    enumName: 'AuthProvider',
    nullable: true,
    example: AuthProvider.GOOGLE,
  })
  provider: AuthProvider | null;

  @ApiProperty({ example: false })
  hasPassword: boolean;
}
