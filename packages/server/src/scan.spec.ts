import { createServer, type AddressInfo, type Server } from 'node:net';
import { clamdScanner, EICAR, scannedStorage } from './scan';
import type { StorageAdapter } from './storage';

/** Speaks as much of clamd's protocol as the client uses. */
let answer: (file: Buffer) => string | null;
let clamd: Server;
let port: number;
beforeAll(async () => {
  clamd = createServer((s) => {
    let got = Buffer.alloc(0);
    s.on('data', (d) => {
      got = Buffer.concat([got, d]);
      const start = 'zINSTREAM\0'.length;
      if (got.length < start || got.toString('latin1', 0, start) !== 'zINSTREAM\0') return;
      const parts: Buffer[] = [];
      for (let at = start; at + 4 <= got.length;) {
        const n = got.readUInt32BE(at);
        if (n === 0) {
          const a = answer(Buffer.concat(parts));
          if (a !== null) s.end(`${a}\0`);
          return;
        }
        parts.push(got.subarray(at + 4, at + 4 + n));
        at += 4 + n;
      }
    });
    s.on('error', () => undefined);
  });
  await new Promise<void>((ok) => clamd.listen(0, '127.0.0.1', ok));
  port = (clamd.address() as AddressInfo).port;
});
afterAll(() => void clamd.close());
const scan = (file: Buffer) => clamdScanner('127.0.0.1', port, 300)(file);

it('sends the whole file and understands the answer', async () => {
  const file = Buffer.alloc(200_000, 'kramik');
  answer = (got) => (got.equals(file) ? 'stream: OK' : 'stream: Broken FOUND');
  expect(await scan(file)).toBe(true);
  answer = () => 'stream: Eicar-Test-Signature FOUND';
  expect(await scan(Buffer.from(EICAR))).toBe(false);
});
it('never takes silence, an error or a dead scanner for a yes', async () => {
  for (const a of [null, '', 'INSTREAM size limit exceeded. ERROR', 'stream: OK or not']) {
    answer = () => a;
    await expect(scan(Buffer.from('x'))).rejects.toThrow('Virus scan failed');
  }
  await expect(clamdScanner('127.0.0.1', 1, 300)(Buffer.from('x'))).rejects.toThrow('Virus scan failed');
});
it('stores only what is clean', async () => {
  const kept: string[] = [];
  const inner = { put: async (k: string) => void kept.push(k) } as unknown as StorageAdapter;
  const put = (said: boolean | Error) =>
    scannedStorage(inner, async () => {
      if (said instanceof Error) throw said;
      return said;
    }).put(String(said), Buffer.from('x'));
  await put(true);
  await expect(put(false)).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  await expect(put(new Error('away'))).rejects.toMatchObject({ code: 'UNAVAILABLE' });
  expect(kept).toEqual(['true']);
});
