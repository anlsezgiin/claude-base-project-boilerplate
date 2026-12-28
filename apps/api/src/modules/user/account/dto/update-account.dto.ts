import { Transform } from 'class-transformer';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsNotEmpty, IsOptional, IsString } from 'class-validator';
import { FitsVarchar } from '../../../shared/common/decorators/fits-varchar.decorator';

export class UpdateAccountDto {
  @ApiPropertyOptional({
    description: 'null clears it.',
    type: String,
    nullable: true,
    example: 'Jane',
    minLength: 1,
    maxLength: 100,
  })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @IsNotEmpty()
  @FitsVarchar(100)
  @IsOptional()
  firstName?: string | null;

  @ApiPropertyOptional({
    description: 'null clears it.',
    type: String,
    nullable: true,
    example: 'Doe',
    minLength: 1,
    maxLength: 100,
  })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @IsNotEmpty()
  @FitsVarchar(100)
  @IsOptional()
  lastName?: string | null;
}
