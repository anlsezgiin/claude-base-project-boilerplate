import { createPrivateKey, generateKeyPairSync } from 'node:crypto';
import { envSchema } from './env.schema';
import { validateEnv } from './env.validation';

const pem = (namedCurve: string) =>
  generateKeyPairSync('ec', { namedCurve })
    .privateKey.export({ type: 'pkcs8', format: 'pem' })
    .toString();
const KEY = pem('prime256v1');
const ALL: Record<string, string> = {
  APPLE_TEAM_ID: 'TEAMID0123',
  APPLE_KEY_ID: 'KEYID01234',
  APPLE_PRIVATE_KEY: KEY,
};
const VARS = Object.keys(ALL);

function failureOf(input: Record<string, unknown>): string {
  try {
    validateEnv(input);
    return '';
  } catch (error) {
    return (error as Error).message;
  }
}

describe('Apple key env vars', () => {
  it('boots with none, with three empty and with all three', () => {
    expect(failureOf({})).toBe('');
    expect(failureOf(Object.fromEntries(VARS.map((v) => [v, ''])))).toBe('');
    expect(failureOf(ALL)).toBe('');
  });

  it.each([
    ['escaped line breaks', KEY.replaceAll('\n', '\\n')],
    ['CRLF line breaks', KEY.replaceAll('\n', '\r\n')],
    ['space around it', `  ${KEY}  `],
  ])('reads a key with %s', (_name, value) => {
    const env = validateEnv({ ...ALL, APPLE_PRIVATE_KEY: value });
    expect(
      createPrivateKey(env.APPLE_PRIVATE_KEY!).asymmetricKeyDetails?.namedCurve,
    ).toBe('prime256v1');
  });

  const subsets = [1, 2, 3, 4, 5, 6].map((mask) =>
    VARS.filter((_v, i) => mask & (1 << i)),
  );
  it.each(subsets.map((set) => [set.join('+'), set] as const))(
    'refuses only %s',
    (_name, set) => {
      const input = Object.fromEntries(set.map((v) => [v, ALL[v]]));
      const parsed = envSchema.safeParse(input);
      expect(
        parsed.success ? [] : parsed.error.issues.map((i) => i.path.join('.')),
      ).toEqual(VARS.filter((v) => !set.includes(v)));
      expect(failureOf(input)).not.toContain('PRIVATE KEY-');
    },
  );

  const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const p256 = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  it.each([
    [
      'an RSA key',
      rsa.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    ],
    ['a P-384 key', pem('secp384r1')],
    [
      'a public key',
      p256.publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    ],
    [
      'an encrypted key',
      p256.privateKey
        .export({
          type: 'pkcs8',
          format: 'pem',
          cipher: 'aes-256-cbc',
          passphrase: 'pass',
        })
        .toString(),
    ],
    ['only the base64 lines', KEY.split('\n').slice(1, -2).join('')],
    ['a cut key', KEY.slice(0, 80)],
    ['a path', '/run/secrets/AuthKey.p8'],
  ])('refuses %s without quoting it', (_name, value) => {
    const text = failureOf({ ...ALL, APPLE_PRIVATE_KEY: value });
    expect(text).toContain('APPLE_PRIVATE_KEY');
    for (const line of value.split('\n')) {
      if (line.length > 8 && !line.startsWith('-----')) {
        expect(text).not.toContain(line);
      }
    }
  });

  it.each([
    ['9 characters', 'ABCDEF123'],
    ['11 characters', 'ABCDEF12345'],
    ['small letters', 'abcdef1234'],
    ['a dash', 'ABCDE-1234'],
  ])('refuses an ID with %s without quoting it', (_name, value) => {
    for (const name of ['APPLE_TEAM_ID', 'APPLE_KEY_ID']) {
      const text = failureOf({ ...ALL, [name]: value });
      expect(text).toContain(name);
      expect(text).not.toContain(value);
    }
  });
});
