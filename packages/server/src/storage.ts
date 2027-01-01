import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { AppError, notFound } from './errors';

/** Private object storage. Callers authorise every read; nothing here is served publicly by path. */
export interface StorageAdapter {
  put(key: string, body: Buffer): Promise<void>;
  get(key: string): Promise<Buffer>;
  remove(key: string): Promise<void>;
  /** Fails when files cannot be stored now. */
  ready(): Promise<void>;
}
/** Names are made by Kramik, never by a person, so nothing else can be a file here. */
export function checkKey(key: string) {
  if (!/^(photos|evidence)\/[0-9a-f-]{36}$/.test(key)) throw new Error('Invalid storage key');
  return key;
}
/** Development adapter: files on local disk. Config refuses it in staging and production. */
export function createLocalStorage(dir: string): StorageAdapter {
  const root = path.resolve(dir);
  const at = (key: string) => path.join(root, checkKey(key));
  return {
    async put(key, body) {
      await mkdir(path.dirname(at(key)), { recursive: true });
      await writeFile(at(key), body, { flag: 'wx' });
    },
    get: async (key) =>
      readFile(at(key)).catch((e: NodeJS.ErrnoException) => {
        throw e.code === 'ENOENT' ? notFound('File') : e;
      }),
    remove: async (key) => unlink(at(key)).catch(() => undefined),
    ready: async () => void (await mkdir(root, { recursive: true })),
  };
}

const SIGNATURES: [mime: string, test: (b: Buffer) => boolean][] = [
  ['image/jpeg', (b) => b.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))],
  [
    'image/png',
    (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  ],
  ['image/webp', (b) => b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP'],
  ['application/pdf', (b) => b.toString('latin1', 0, 5) === '%PDF-'],
];
/** Decides the type from the bytes. The browser's file name and content type are never trusted. */
export function sniffFile(body: Buffer, allowed: readonly string[]): string {
  const mime = SIGNATURES.find(([, test]) => test(body))?.[0];
  if (!mime || !allowed.includes(mime))
    throw new AppError('VALIDATION_FAILED', 'This file type is not supported', {
      fieldErrors: { file: ['Use a JPG, PNG or WebP image, or a PDF where documents are allowed'] },
    });
  return mime;
}
