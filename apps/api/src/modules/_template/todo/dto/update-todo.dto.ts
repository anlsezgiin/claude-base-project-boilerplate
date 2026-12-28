import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsOptional, IsString, MinLength } from 'class-validator';
import { FitsVarchar } from '../../../shared/common/decorators/fits-varchar.decorator';

export class UpdateTodoDto {
  @ApiPropertyOptional({ example: 'Buy groceries', maxLength: 255 })
  @IsString()
  @MinLength(1)
  @FitsVarchar(255)
  @IsOptional()
  title?: string;

  @ApiPropertyOptional({ example: true })
  @IsBoolean()
  @IsOptional()
  completed?: boolean;
}
