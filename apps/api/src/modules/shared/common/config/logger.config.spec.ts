import { Writable } from 'node:stream';
import { Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { DrizzleQueryError } from 'drizzle-orm/errors';
import { Logger as PinoNestLogger, LoggerModule } from 'nestjs-pino';
import { describeError } from '../../error-tracking/describe-error.util';
import { pinoHttpOptions } from './logger.config';

const EMAIL = 'victim@mail.example';
let output = '';

const stream = new Writable({
  write(chunk: Buffer, _encoding, done) {
    output += chunk.toString();
    done();
  },
});

const failure = () =>
  new DrizzleQueryError(
    'select 1 where email = $1',
    [EMAIL],
    Object.assign(new Error(`Key (email)=(${EMAIL}) exists`), {
      code: '23505',
      detail: EMAIL,
    }),
  );

beforeAll(async () => {
  const moduleRef = await Test.createTestingModule({
    imports: [
      LoggerModule.forRoot({
        pinoHttp: [{ ...pinoHttpOptions, transport: undefined }, stream],
      }),
    ],
  }).compile();
  Logger.overrideLogger(moduleRef.get(PinoNestLogger));
});

beforeEach(() => (output = ''));

/** Each call shape the Nest Logger allows with an error object. */
describe('the Nest Logger with these pino options', () => {
  const logger = new Logger('Probe');

  it.each([
    ['error(err)', () => logger.error(failure())],
    ['warn(err)', () => logger.warn(failure())],
    ['log(err)', () => logger.log(failure())],
    ['fatal(err)', () => logger.fatal(failure())],
    ['error({ err })', () => logger.error({ err: failure() })],
    ['error(text, stack)', () => logger.error('failed', failure().stack)],
  ])('%s writes no value', (_name, call) => {
    call();
    expect(output).toContain('Probe');
    expect(output).not.toContain('victim');
  });

  it('keeps code, SQL and frames of a logged error object', () => {
    logger.error(failure());
    const line = JSON.parse(output) as {
      msg: string;
      err: { message: string; stack: string };
    };
    expect(line.msg).toContain('select 1 where email = $1');
    expect(line.err.message).toContain('database error 23505');
    expect(line.err.stack).toContain('\n    at ');
  });

  // The app's call shape. A raw `error.stack` here loses its frames: see the corrections file.
  it('keeps the frames of error(message, describeError stack)', () => {
    const { stack } = describeError(new Error('plain'));
    logger.error('it failed', stack);
    expect(output).toContain('it failed');
    expect(output).toContain('logger.config.spec');
  });
});
