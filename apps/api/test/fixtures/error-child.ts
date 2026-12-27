// Child process for error-tracking.e2e-spec.ts: starts error tracking like main.ts, then fails in one way.
import { sql } from 'drizzle-orm';
import { DrizzleQueryError } from 'drizzle-orm/errors';
import { drizzle } from 'drizzle-orm/node-postgres';
import {
  flushErrorTracking,
  initErrorTracking,
  reportError,
} from '../../src/modules/shared/error-tracking/error-tracking';

initErrorTracking();

const mode = process.argv[2] ?? '';

async function main(): Promise<void> {
  const crashes: Record<string, () => void> = {
    uncaught: () => {
      throw new Error('params: uncaught-secret@mail.example');
    },
    rejection: () => void Promise.reject(new Error('rejected-secret')),
    'rejection-string': () => void Promise.reject('rejected-secret-string'),
  };
  if (crashes[mode]) {
    setTimeout(crashes[mode], 10);
    setTimeout(() => process.exit(99), 8000);
    return;
  }
  if (mode === 'pg') {
    // A real Drizzle error with the pg cause. The query only casts a value, so nothing is written.
    const db = drizzle(process.env.PG_URL ?? '');
    await db
      .execute(sql`select cast(${'pg-secret@mail.example'} as integer)`)
      .catch((error: unknown) => reportError(error));
    await db.$client.end();
    await flushErrorTracking();
    return;
  }
  const circular = new Error('circular-secret');
  circular.cause = new Error('inner-secret', { cause: circular });
  const values: Record<string, unknown> = {
    string: 'thrown-secret@mail.example',
    object: { password: 'object-secret', email: 'o@mail.example' },
    frozen: Object.freeze(new Error('frozen-secret')),
    circular,
    drizzle: new DrizzleQueryError(
      'insert into "users" ("email","password") values ($1,$2)',
      ['drizzle-secret@mail.example', '$2b$12$drizzlesecrethash'],
      Object.assign(new Error('Key (email)=(pg-secret@mail.example) exists'), {
        code: '23505',
        detail: 'detail-secret',
      }),
    ),
  };
  reportError(values[mode], { method: 'GET' });
  await flushErrorTracking();
}

void main();
