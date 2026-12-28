// The e2e tests must stop before the first write when a server is not ours.
import { createServer, type AddressInfo } from 'node:net';
import {
  E2E_PG_URL,
  E2E_REDIS_URL,
  assertOwnPostgres,
  assertOwnRedis,
} from './e2e-env';
import { freePort } from './spawn-ts';

/** A foreign Redis with fixed answers that records every command. */
async function fakeRedis(answer: (command: string) => string) {
  const commands: string[] = [];
  const server = createServer((socket) => {
    socket.on('data', (chunk) => {
      const command = chunk.toString().trim();
      commands.push(command.split(' ')[0]!);
      socket.write(`${answer(command)}\r\n`);
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address() as AddressInfo;
  return {
    url: `redis://:e2e@127.0.0.1:${port}/15`,
    commands,
    close: () => new Promise<void>((done) => server.close(() => done())),
  };
}

describe('assertOwnRedis', () => {
  it('accepts ours', async () => {
    await expect(assertOwnRedis(E2E_REDIS_URL)).resolves.toBeUndefined();
  });

  it.each([
    ['needs no password', () => '+PONG', 'without a password'],
    [
      'has another password',
      (command: string) =>
        command === 'PING' ? '-NOAUTH Authentication required.' : '-WRONGPASS',
      'refuses the e2e password',
    ],
  ])('stops on a Redis that %s', async (_name, answer, message) => {
    const fake = await fakeRedis(answer);
    await expect(assertOwnRedis(fake.url)).rejects.toThrow(message);
    expect(fake.commands).toEqual(['PING', 'AUTH']);
    await fake.close();
  });

  it('stops with the start command when nothing listens', async () => {
    const url = `redis://:e2e@127.0.0.1:${await freePort()}`;
    await expect(assertOwnRedis(url)).rejects.toThrow('docker compose up');
  });
});

describe('assertOwnPostgres', () => {
  it('accepts ours', async () => {
    await expect(assertOwnPostgres(E2E_PG_URL)).resolves.toBeUndefined();
  });

  it('stops when the login is refused', async () => {
    const url = Object.assign(new URL(E2E_PG_URL), { password: 'other' }).href;
    await expect(assertOwnPostgres(url)).rejects.toThrow('Stopped');
  });
});
