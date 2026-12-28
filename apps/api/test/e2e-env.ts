// The e2e servers: db-e2e and redis-e2e from docker-compose.yml. Other servers on this machine are never used.
import { connect } from 'node:net';
import { Pool } from 'pg';

export const E2E_PG_URL =
  process.env.E2E_PG_URL || 'postgres://e2e:e2e@127.0.0.1:55432/e2e';
export const E2E_REDIS_URL =
  process.env.E2E_REDIS_URL || 'redis://:e2e@127.0.0.1:56379';

const HINT = 'Start: docker compose up -d --wait db-e2e redis-e2e';

/** Sends inline commands on one socket and returns the first reply line of each. */
function redisReplies(url: URL, commands: string[]): Promise<string[]> {
  return new Promise((done, fail) => {
    const replies: string[] = [];
    let buffer = '';
    const socket = connect(Number(url.port || 6379), url.hostname);
    const stop = (error: Error) => {
      socket.destroy();
      fail(error);
    };
    socket.setTimeout(5000, () => stop(new Error('timeout')));
    socket.on('error', stop);
    socket.on('connect', () => socket.write(`${commands[0]}\r\n`));
    socket.on('data', (chunk) => {
      buffer += chunk.toString();
      if (!buffer.endsWith('\r\n')) return;
      replies.push(buffer.split('\r\n')[0]!);
      buffer = '';
      if (replies.length < commands.length) {
        socket.write(`${commands[replies.length]}\r\n`);
        return;
      }
      socket.destroy();
      done(replies);
    });
  });
}

/** Ours refuses a connection without a password and accepts the e2e one. Writes nothing. */
export async function assertOwnRedis(address = E2E_REDIS_URL): Promise<void> {
  const url = new URL(address);
  const where = `${url.hostname}:${url.port || 6379}`;
  let replies: string[];
  try {
    const auth = `AUTH ${decodeURIComponent(url.username) || 'default'} ${decodeURIComponent(url.password)}`;
    replies = await redisReplies(url, ['PING', auth]);
  } catch (error) {
    throw new Error(
      `No e2e Redis on ${where} (${(error as Error).message}). ${HINT}`,
    );
  }
  if (!replies[0]!.startsWith('-NOAUTH')) {
    throw new Error(
      `Stopped: Redis on ${where} takes commands without a password, so it is not the e2e Redis. ${HINT}`,
    );
  }
  if (replies[1] !== '+OK') {
    throw new Error(
      `Stopped: Redis on ${where} refuses the e2e password, so it is not the e2e Redis. ${HINT}`,
    );
  }
}

/** A foreign Postgres refuses the e2e login. */
export async function assertOwnPostgres(address = E2E_PG_URL): Promise<void> {
  const pool = new Pool({
    connectionString: address,
    connectionTimeoutMillis: 5000,
  });
  try {
    await pool.query('select 1');
  } catch (error) {
    const url = new URL(address);
    throw new Error(
      `Stopped: no e2e Postgres on ${url.hostname}:${url.port || 5432} (${(error as Error).message}). ${HINT}`,
    );
  } finally {
    await pool.end();
  }
}
