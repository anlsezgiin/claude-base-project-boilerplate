import {
  BadRequestException,
  HttpException,
  InternalServerErrorException,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  type ArgumentsHost,
} from '@nestjs/common';
import { reportError } from '../../error-tracking/error-tracking';
import { HttpExceptionFilter } from './http-exception.filter';

jest.mock('../../error-tracking/error-tracking', () => ({
  reportError: jest.fn(),
}));

function run(exception: unknown, request: object = {}): void {
  const response = { status: () => ({ json: () => undefined }) };
  const host = {
    switchToHttp: () => ({
      getResponse: () => response,
      getRequest: () => ({ method: 'GET', url: '/x?token=abc', ...request }),
    }),
  } as unknown as ArgumentsHost;
  new HttpExceptionFilter().catch(exception, host);
}

beforeAll(() => {
  jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
});
beforeEach(() => jest.mocked(reportError).mockClear());

describe('HttpExceptionFilter error reports', () => {
  it.each([
    new BadRequestException(),
    new NotFoundException(),
    new HttpException('slow down', 429),
    new HttpException('x', 499),
  ])('does not report %s', (exception) => {
    run(exception);
    expect(reportError).not.toHaveBeenCalled();
  });

  it.each([
    new InternalServerErrorException(),
    new ServiceUnavailableException(),
    new Error('boom'),
    'thrown string',
    { password: 'x' },
    undefined,
  ])('reports %s once', (exception) => {
    run(exception);
    expect(reportError).toHaveBeenCalledTimes(1);
  });

  it('sends the route pattern, not the URL', () => {
    run(new Error('x'), { route: { path: '/todos/:id' } });
    expect(jest.mocked(reportError).mock.calls[0]?.[1]).toEqual({
      method: 'GET',
      route: '/todos/:id',
      userId: undefined,
    });
  });

  // users.id is a serial column, so `request.user.id` is a number.
  it('sends the ID of the logged in user', () => {
    run(new Error('x'), { user: { id: 42 } });
    expect(jest.mocked(reportError).mock.calls[0]?.[1]?.userId).toBe('42');
  });
});
