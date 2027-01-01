import { createStorage } from '@kramik/api';
import { createLocalStorage, loadConfig, type StorageAdapter } from '@kramik/server';
import { CreateBucketCommand, S3Client } from '@aws-sdk/client-s3';
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

/** Set in CI, and here with: docker compose --profile s3 up -d --wait files; S3_TEST_ENDPOINT=http://127.0.0.1:59000 */
const endpoint = process.env.S3_TEST_ENDPOINT;
const login = { AWS_ACCESS_KEY_ID: 'kramik-local', AWS_SECRET_ACCESS_KEY: 'kramik-local-only' };
const Bucket = `kramik-${randomUUID()}`;
const ours = (bucket = Bucket) =>
  createStorage(
    loadConfig({
      ...process.env,
      STORAGE_ADAPTER: 's3',
      S3_BUCKET: bucket,
      S3_REGION: 'ap-south-1',
      S3_ENDPOINT: endpoint,
    }),
  );
const kinds: [string, () => StorageAdapter][] = [
  ['the local folder', () => createLocalStorage(mkdtempSync(path.join(tmpdir(), 'kramik-storage-')))],
  ...(endpoint ? ([['S3', () => ours()]] as [string, () => StorageAdapter][]) : []),
];
beforeAll(async () => {
  if (!endpoint) return;
  Object.assign(process.env, login);
  const s3 = new S3Client({ region: 'ap-south-1', endpoint, forcePathStyle: true });
  await s3.send(new CreateBucketCommand({ Bucket }));
});
describe.each(kinds)('files in %s', (_name, make) => {
  it('keeps a file exactly, never overwrites one, and deletes it', async () => {
    const s = make();
    const key = `evidence/${randomUUID()}`;
    const body = Buffer.from(Array.from({ length: 70_000 }, (_, i) => i % 256));
    await s.ready();
    await s.put(key, body);
    expect((await s.get(key)).equals(body)).toBe(true);
    await expect(s.put(key, Buffer.from('other'))).rejects.toThrow();
    expect((await s.get(key)).equals(body)).toBe(true);
    await s.remove(key);
    await expect(s.get(key)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await s.remove(key);
  });
  it('accepts no other names', async () => {
    const s = make();
    for (const key of ['../secrets', 'photos/../../x', 'other/1', `photos/${randomUUID()}/x`]) {
      await expect(s.get(key)).rejects.toThrow('Invalid storage key');
      await expect(s.put(key, Buffer.from('x'))).rejects.toThrow('Invalid storage key');
    }
  });
});
(endpoint ? it : it.skip)('notices a bucket that does not exist', async () => {
  await expect(ours(`kramik-${randomUUID()}`).ready()).rejects.toThrow();
});
