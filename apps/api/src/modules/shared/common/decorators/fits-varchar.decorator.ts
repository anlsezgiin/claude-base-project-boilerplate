import { ValidateBy, type ValidationArguments } from 'class-validator';

const hasNul = (value: unknown): boolean =>
  typeof value === 'string' && value.includes('\u0000');

/** For text in a `varchar(max)` column. `MaxLength` skips emoji variation selectors and allows NUL, PostgreSQL does not. */
export function FitsVarchar(max: number): PropertyDecorator {
  return ValidateBy({
    name: 'fitsVarchar',
    constraints: [max],
    validator: {
      validate: (value: unknown) =>
        typeof value === 'string' &&
        !hasNul(value) &&
        Array.from(value).length <= max,
      defaultMessage: (args?: ValidationArguments) =>
        hasNul(args?.value)
          ? '$property must not contain a NUL character'
          : '$property must be shorter than or equal to $constraint1 characters',
    },
  });
}
