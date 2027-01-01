import { connect } from 'node:net';
import type { Config } from './config';
import { AppError } from './errors';
import type { StorageAdapter } from './storage';

/** True when the file is clean. Anything else than a clear answer is an error, never a yes. */
export type Scanner = (body: Buffer) => Promise<boolean>;

/** The harmless file that every virus scanner reports, for trying out that a finding is handled. */
export const EICAR = 'X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*';
/** Development stand-in: finds nothing except the test file. */
const devScanner: Scanner = (body) => Promise.resolve(!body.includes(EICAR));

const CHUNK = 64 * 1024;
/** ClamAV's daemon, over its INSTREAM command. The file goes nowhere else. */
export function clamdScanner(host: string, port: number, timeoutMs = 30_000): Scanner {
  return (body) =>
    new Promise((resolve, reject) => {
      const s = connect({ host, port });
      let said = '';
      const fail = (why: string) => {
        s.destroy();
        reject(new Error(`Virus scan failed: ${why}`));
      };
      s.setTimeout(timeoutMs, () => fail('no answer in time'));
      s.on('error', (e: NodeJS.ErrnoException) => fail(e.code ?? 'connection'));
      s.on('data', (d) => (said += d.toString('latin1')));
      s.on('close', () => {
        const answer = said.replaceAll('\0', '').trim();
        if (answer === 'stream: OK') resolve(true);
        else if (/^stream: .+ FOUND$/.test(answer)) resolve(false);
        else fail(answer.slice(0, 80) || 'empty answer');
      });
      s.write('zINSTREAM\0');
      const size = Buffer.alloc(4);
      for (let i = 0; i < body.length; i += CHUNK) {
        const part = body.subarray(i, i + CHUNK);
        size.writeUInt32BE(part.length);
        s.write(Buffer.concat([size, part]));
      }
      s.write(Buffer.alloc(4));
    });
}
export const createScanner = (c: Config): Scanner =>
  c.SCAN_ADAPTER === 'clamd' ? clamdScanner(c.CLAMD_HOST, c.CLAMD_PORT) : devScanner;

/** No file is stored unless the scanner said it is clean. While the scanner is away, uploads are refused. */
export const scannedStorage = (inner: StorageAdapter, scan: Scanner): StorageAdapter => ({
  ...inner,
  async put(key, body) {
    let clean: boolean;
    try {
      clean = await scan(body);
    } catch {
      throw new AppError('UNAVAILABLE', 'Files cannot be checked right now. Please try again later.');
    }
    if (!clean)
      throw new AppError('VALIDATION_FAILED', 'This file cannot be accepted', {
        fieldErrors: { file: ['Our check found something harmful in this file'] },
      });
    await inner.put(key, body);
  },
});
