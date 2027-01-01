import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { checkKey, createLocalStorage, notFound, type Config, type StorageAdapter } from '@kramik/server';

/**
 * A private S3 bucket, or a service that speaks the same language. Files pass through the API, which checks who is
 * asking; no link to the bucket is ever given out. Who may use the bucket comes from the server's own role, or from the
 * usual AWS_… settings.
 */
export function createS3Storage(c: Config): StorageAdapter {
  const Bucket = c.S3_BUCKET!;
  const s3 = new S3Client({
    region: c.S3_REGION,
    ...(c.S3_ENDPOINT && { endpoint: c.S3_ENDPOINT, forcePathStyle: true }),
    maxAttempts: 3,
    requestHandler: { requestTimeout: 15_000, connectionTimeout: 3_000 },
  });
  return {
    async put(key, body) {
      // A key is new by design. If it exists, something is wrong, and the old file must stay as it is.
      await s3.send(new PutObjectCommand({ Bucket, Key: checkKey(key), Body: body, IfNoneMatch: '*' }));
    },
    async get(key) {
      try {
        const r = await s3.send(new GetObjectCommand({ Bucket, Key: checkKey(key) }));
        return Buffer.from(await r.Body!.transformToByteArray());
      } catch (e) {
        throw (e as Error).name === 'NoSuchKey' ? notFound('File') : e;
      }
    },
    async remove(key) {
      await s3.send(new DeleteObjectCommand({ Bucket, Key: checkKey(key) })).catch(() => undefined);
    },
    async ready() {
      await s3.send(new HeadBucketCommand({ Bucket }));
    },
  };
}
export const createStorage = (c: Config): StorageAdapter =>
  c.STORAGE_ADAPTER === 's3' ? createS3Storage(c) : createLocalStorage(c.STORAGE_DIR);
