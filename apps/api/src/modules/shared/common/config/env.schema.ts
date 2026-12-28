import { createPrivateKey } from 'node:crypto';
import { z } from 'zod';

const optionalNumber = z.coerce.number().int().positive().optional();

/** Checked here, because `new URL()` and the Redis client print a bad URL with its password. */
function isRedisUrl(value: string): boolean {
  try {
    const { username, password, pathname, search, hash } = new URL(value);
    decodeURIComponent(username + password);
    // An @ after the host means that a / ? or # in the password cut the URL too early.
    if (`${pathname}${search}${hash}`.includes('@')) return false;
    // Lowercase only: ioredis does not turn TLS on for `REDISS://`.
    return /^rediss?:\/\//.test(value);
  } catch {
    return false;
  }
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

/** Mail holds a token and login codes, so plain http is only for a fake server on this machine. */
function isMailUrl(value: string): boolean {
  if (!URL.canParse(value)) return false;
  const { protocol, hostname } = new URL(value);
  return (
    protocol === 'https:' ||
    (protocol === 'http:' && LOOPBACK_HOSTS.has(hostname))
  );
}

/** Apple keys are EC P-256. The reason of a failure is dropped, so it can never quote the key. */
function isAppleKey(value: string): boolean {
  try {
    const { asymmetricKeyDetails } = createPrivateKey(value);
    return asymmetricKeyDetails?.namedCurve === 'prime256v1';
  } catch {
    return false;
  }
}

const appleId = z
  .string()
  .trim()
  .regex(/^(?:[A-Z\d]{10})?$/, 'must be the 10-character ID from Apple')
  .optional();

const APPLE_KEY_VARS = [
  'APPLE_TEAM_ID',
  'APPLE_KEY_ID',
  'APPLE_PRIVATE_KEY',
] as const;

// Unknown keys pass through, so webhooks can read their own env vars by name.
export const envSchema = z
  .looseObject({
    NODE_ENV: z
      .enum(['development', 'production', 'test'])
      .default('development'),
    PORT: z.coerce.number().int().positive().default(3000),
    CORS_ORIGIN: z.string().optional(),
    BODY_PARSER_LIMIT: z.string().default('1mb'),

    // Database: DATABASE_URL wins over the separate parts.
    DATABASE_URL: z.string().optional(),
    DATABASE_HOST: z.string().default('localhost'),
    DATABASE_PORT: z.coerce.number().int().positive().default(5432),
    DATABASE_USER: z.string().default('postgres'),
    DATABASE_PASSWORD: z.string().default(''),
    DATABASE_NAME: z.string().default('app'),

    REDIS_URL: z
      .string()
      .refine(isRedisUrl, {
        message:
          'must be a valid redis:// or rediss:// URL, with special characters in the password percent-encoded',
      })
      .default('redis://localhost:6379'),

    JWT_SECRET: z.string().min(1).default('secret'),
    JWT_EXPIRATION: z.string().default('15m'),
    JWT_REFRESH_EXPIRATION: z.string().default('7d'),

    // Server-to-server key for @ApiKeyAuth() routes. When unset those routes always reject.
    API_KEY: z.string().optional(),

    GOOGLE_CLIENT_ID: z.string().optional(),
    APPLE_BUNDLE_ID: z.string().optional(),
    // Revokes the Sign in with Apple tokens of a deleted account. All three or none; empty = unset.
    APPLE_TEAM_ID: appleId,
    APPLE_KEY_ID: appleId,
    APPLE_PRIVATE_KEY: z
      .string()
      .trim()
      .transform((value) => value.replaceAll('\\n', '\n'))
      .refine((value) => value === '' || isAppleKey(value), {
        message:
          'must be the text of the .p8 key file from Apple, with real line breaks or \\n',
      })
      .optional(),

    // Email verification flow overrides (defaults live in auth.constants.ts).
    AUTH_EMAIL_VERIFY_SESSION_TTL_SECONDS: optionalNumber,
    AUTH_OTP_MAX_ATTEMPTS: optionalNumber,
    AUTH_RESEND_RATE_LIMIT_MAX: optionalNumber,
    AUTH_RESEND_RATE_LIMIT_WINDOW_SECONDS: optionalNumber,
    // 'true' returns the code in the response for local testing. Ignored in production.
    AUTH_DEBUG_RETURN_OTP: z.enum(['true', 'false']).optional(),

    QUEUE_PREFIX: z.string().optional(),
    QUEUE_CONCURRENCY: z.coerce.number().int().positive().default(5),
    QUEUE_DEFAULT_ATTEMPTS: z.coerce.number().int().positive().default(3),
    QUEUE_DEFAULT_BACKOFF_MS: z.coerce.number().int().positive().default(1000),

    RATE_LIMIT_TTL: z.coerce.number().int().positive().default(60000),
    RATE_LIMIT_MAX: z.coerce.number().int().positive().default(100),
    RATE_LIMIT_REDIS_PREFIX: z.string().default('throttle:'),

    // Mail (ZeptoMail). Mail is skipped with a warning until these are set.
    ZEPTOMAIL_URL: z
      .string()
      .refine(isMailUrl, { message: 'must be a valid https:// URL' })
      .optional(),
    ZEPTOMAIL_TOKEN: z.string().optional(),
    MAIL_FROM_ADDRESS: z.email().optional(),
    MAIL_FROM_NAME: z.string().optional(),
    MAIL_LOGO_URL: z.url().optional(),
    APP_PUBLIC_URL: z.url().optional(),

    // Error tracking (Sentry). Empty or unset = off. Read in error-tracking.ts before this check runs.
    SENTRY_DSN: z
      .string()
      .trim()
      .pipe(z.union([z.literal(''), z.url()]))
      .optional(),
    SENTRY_ENVIRONMENT: z.string().optional(),

    SWAGGER_ENABLED: z.enum(['true', 'false']).optional(),
    SWAGGER_BASIC_AUTH_USER: z.string().optional(),
    SWAGGER_BASIC_AUTH_PASSWORD: z.string().optional(),
    SWAGGER_SERVERS: z.string().optional(),

    // First admin seed: set both to create an admin once on startup.
    FIRST_ADMIN_EMAIL: z.email().optional(),
    FIRST_ADMIN_PASSWORD: z.string().min(8).optional(),
  })
  .superRefine((env, ctx) => {
    // The 'secret' default is for local dev only. Production needs a real secret.
    if (
      env.NODE_ENV === 'production' &&
      (env.JWT_SECRET === 'secret' || env.JWT_SECRET.length < 32)
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['JWT_SECRET'],
        message:
          'JWT_SECRET must be a non-default value of at least 32 characters when NODE_ENV is production',
      });
    }
    const missing = APPLE_KEY_VARS.filter((key) => !env[key]);
    if (missing.length < APPLE_KEY_VARS.length) {
      for (const key of missing) {
        ctx.addIssue({
          code: 'custom',
          path: [key],
          message: `${APPLE_KEY_VARS.join(', ')} must be set together`,
        });
      }
    }
    if (Boolean(env.FIRST_ADMIN_EMAIL) !== Boolean(env.FIRST_ADMIN_PASSWORD)) {
      ctx.addIssue({
        code: 'custom',
        path: [
          env.FIRST_ADMIN_EMAIL ? 'FIRST_ADMIN_PASSWORD' : 'FIRST_ADMIN_EMAIL',
        ],
        message:
          'FIRST_ADMIN_EMAIL and FIRST_ADMIN_PASSWORD must be set together',
      });
    }
  });
