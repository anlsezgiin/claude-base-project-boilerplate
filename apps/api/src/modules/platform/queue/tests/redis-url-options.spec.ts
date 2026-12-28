import Redis from 'ioredis';
import { redisUrlToOptions } from '../queue.module';

/** What ioredis itself reads from the URL, without connecting. */
function cacheOptions(url: string) {
  const client = new Redis(url, { lazyConnect: true });
  const { options } = client;
  client.disconnect();
  return options;
}

const pick = (options: object) => {
  const o = options as Record<string, unknown>;
  return {
    host: o.host,
    port: Number(o.port),
    db: Number(o.db ?? 0),
    username: o.username || undefined,
    password: o.password || undefined,
    tls: Boolean(o.tls),
  };
};

describe('redisUrlToOptions', () => {
  it.each([
    'redis://localhost',
    'redis://localhost:6390',
    'redis://localhost:6390/',
    'redis://localhost:6390/3',
    'redis://localhost:6390/3?db=5',
    'redis://localhost:6390?db=5',
    'redis://localhost:6390/?db=5',
    'redis://:p%40%3A%2F@cache:6379/1',
    'redis://user:pw@10.0.0.1:6379',
    'rediss://default:pw@cache.example:6380/0',
    'redis://[::1]:6379',
    'redis://:pw@[2001:db8::1]:6380/2',
  ])('reads %s like the cache client', (url) => {
    expect(pick(redisUrlToOptions(url))).toEqual(pick(cacheOptions(url)));
  });

  it('removes the brackets of an IPv6 host', () => {
    expect(redisUrlToOptions('redis://[::1]:1').host).toBe('::1');
  });
});
