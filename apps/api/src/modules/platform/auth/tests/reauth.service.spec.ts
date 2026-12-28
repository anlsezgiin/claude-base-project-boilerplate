import { BadRequestException } from '@nestjs/common';
import { DomainException } from '../../../shared/common/errors/domain.exception';
import { AuthErrorCode } from '../../../shared/common/errors/enums/auth-error-code.enum';
import { AuthProvider } from '../../../shared/database/schema/enums/auth-provider.enum';
import type { User } from '../../../shared/database/types/user-select.type';
import { AUTH_CONSTANTS } from '../auth.constants';
import type { AuthService } from '../auth.service';
import { ReauthService } from '../reauth.service';

const now = () => Math.floor(Date.now() / 1000);
const failed = expect.objectContaining({ code: AuthErrorCode.REAUTH_FAILED });

const userWith = (overrides: Partial<User> = {}): User =>
  ({
    id: 1,
    password: null,
    provider: AuthProvider.GOOGLE,
    providerId: 'sub-1',
    ...overrides,
  }) as User;

describe('ReauthService', () => {
  const auth = {
    assertPassword: jest.fn(),
    verifyGoogleToken: jest.fn(),
    verifyAppleToken: jest.fn(),
  };
  const service = new ReauthService(auth as unknown as AuthService);
  const claims = (value: unknown) => {
    auth.verifyGoogleToken.mockResolvedValue(value);
    auth.verifyAppleToken.mockResolvedValue(value);
  };
  const confirmToken = (user = userWith()) =>
    service.confirm(user, { idToken: 't' });

  beforeEach(() => jest.resetAllMocks());

  it.each([
    ['neither', {}],
    ['both', { password: 'a', idToken: 'b' }],
    ['two empty strings', { password: '', idToken: '' }],
    ['only an empty password', { password: '' }],
    ['only an empty token', { idToken: '' }],
    ['two nulls', { password: null, idToken: null }],
  ])('answers 400 for %s and checks nothing', async (_name, proof) => {
    await expect(
      service.confirm(userWith(), proof as never),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(auth.assertPassword).not.toHaveBeenCalled();
    expect(auth.verifyGoogleToken).not.toHaveBeenCalled();
    expect(auth.verifyAppleToken).not.toHaveBeenCalled();
  });

  it('checks a password with the password check only', async () => {
    const user = userWith({ password: 'hash' });
    await service.confirm(user, { password: 'pw', idToken: '' });
    expect(auth.assertPassword).toHaveBeenCalledWith(user, 'pw');
    expect(auth.verifyGoogleToken).not.toHaveBeenCalled();
  });

  it.each([
    [AuthProvider.GOOGLE, 1, 0],
    [AuthProvider.APPLE, 0, 1],
  ])(
    'uses only the verifier of the %s account',
    async (provider, google, apple) => {
      claims({ sub: 'sub-1', iat: now() });
      await confirmToken(userWith({ provider }));
      expect(auth.verifyGoogleToken).toHaveBeenCalledTimes(google);
      expect(auth.verifyAppleToken).toHaveBeenCalledTimes(apple);
    },
  );

  it.each<[string, () => unknown]>([
    ['missing', () => undefined],
    ['null', () => null],
    ['a word', () => 'soon'],
    ['an object', () => ({})],
    ['zero', () => 0],
    ['302 s old', () => now() - 302],
    ['one day old', () => now() - 86_400],
  ])('refuses an iat that is %s', async (_name, iat) => {
    claims({ sub: 'sub-1', iat: iat() });
    await expect(confirmToken()).rejects.toEqual(failed);
  });

  it.each<[string, () => unknown]>([
    ['now', () => now()],
    ['290 s old', () => now() - 290],
    ['a numeric string', () => String(now())],
  ])('accepts an iat that is %s', async (_name, iat) => {
    claims({ sub: 'sub-1', iat: iat() });
    await expect(confirmToken()).resolves.toBeUndefined();
  });

  it.each([
    ['another sub', 'sub-1', 'sub-2'],
    ['no sub', 'sub-1', undefined],
    ['an empty providerId and an empty sub', '', ''],
    ['a null providerId and no sub', null, undefined],
    ['a null providerId and a null sub', null, null],
  ])('refuses %s', async (_name, providerId, sub) => {
    claims({ sub, iat: now() });
    await expect(confirmToken(userWith({ providerId }))).rejects.toEqual(
      failed,
    );
  });

  it('refuses an ID token for an account without a provider', async () => {
    claims({ sub: 'sub-1', iat: now() });
    await expect(confirmToken(userWith({ provider: null }))).rejects.toEqual(
      failed,
    );
    expect(auth.verifyGoogleToken).not.toHaveBeenCalled();
    expect(auth.verifyAppleToken).not.toHaveBeenCalled();
  });

  it('refuses when the verifier rejects or has no payload', async () => {
    auth.verifyGoogleToken.mockRejectedValueOnce(new Error('x'));
    await expect(confirmToken()).rejects.toEqual(failed);
    auth.verifyGoogleToken.mockResolvedValueOnce(undefined);
    await expect(confirmToken()).rejects.toEqual(failed);
  });

  it('keeps the code of a provider that is not set up', async () => {
    auth.verifyGoogleToken.mockRejectedValue(
      new DomainException(AuthErrorCode.PROVIDER_DISABLED),
    );
    await expect(confirmToken()).rejects.toEqual(
      expect.objectContaining({ code: AuthErrorCode.PROVIDER_DISABLED }),
    );
  });

  it('gives up on a hanging verifier', async () => {
    const limit = AUTH_CONSTANTS.PROVIDER_TIMEOUT_MS;
    Object.assign(AUTH_CONSTANTS, { PROVIDER_TIMEOUT_MS: 50 });
    try {
      auth.verifyGoogleToken.mockReturnValue(new Promise(() => {}));
      const began = Date.now();
      await expect(confirmToken()).rejects.toEqual(failed);
      expect(Date.now() - began).toBeLessThan(2000);
    } finally {
      Object.assign(AUTH_CONSTANTS, { PROVIDER_TIMEOUT_MS: limit });
    }
  });
});
