import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { exportShipments, importResults, type FileStore } from '../domain/shipping';
import { DomainError } from '../shared/log';
import { adminHandler } from './admin-envelope';
import { env, runtimeDeps } from './runtime';

const MAX_IMPORT_BYTES = 512 * 1024;

const deps = runtimeDeps();
const s3 = new S3Client({});
const Bucket = env('SHIPPING_BUCKET');

const store: FileStore = {
  async put(Key, Body) {
    await s3.send(new PutObjectCommand({ Bucket, Key, Body, ContentType: 'text/csv; charset=utf-8' }));
  },
  async get(Key) {
    const object = await s3.send(new GetObjectCommand({ Bucket, Key })).catch((error: Error) => {
      if (error.name === 'NoSuchKey') throw new DomainError('not_found', 'no such file', 404);
      throw error;
    });
    if ((object.ContentLength ?? 0) > MAX_IMPORT_BYTES) throw new DomainError('invalid_csv', 'file is too large');
    return object.Body!.transformToString('utf-8');
  },
  async delete(Key) {
    await s3.send(new DeleteObjectCommand({ Bucket, Key }));
  },
};

export const handler = adminHandler({
  export: (params, dryRun) => exportShipments(deps, store, params, dryRun),
  importResults: (params, dryRun) => importResults(deps, store, params, dryRun),
});
