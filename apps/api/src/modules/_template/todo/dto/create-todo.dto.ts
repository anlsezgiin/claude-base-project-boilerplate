import { ApiProperty } from '@nestjs/swagger';
import { IsString, MinLength } from 'class-validator';
import { FitsVarchar } from '../../../shared/common/decorators/fits-varchar.decorator';

export class CreateTodoDto {
  @ApiProperty({ example: 'Buy groceries', maxLength: 255 })
  @IsString()
  @MinLength(1)
  @FitsVarchar(255)
  title: string;
}
