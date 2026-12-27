import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { adjustStock, buildCatalog, setShippingRate, upsertProduct } from '../domain/catalog';
import { adminHandler } from './admin-envelope';
import { env, runtimeDeps } from './runtime';

const deps = runtimeDeps();
const s3 = new S3Client({});

async function publishCatalog(_params: unknown, dryRun: boolean) {
  const catalog = await buildCatalog(deps.db, deps.config, deps.now());
  if (!dryRun) {
    await s3.send(
      new PutObjectCommand({
        Bucket: env('SITE_BUCKET'),
        Key: 'data/catalog.json',
        Body: JSON.stringify(catalog),
        ContentType: 'application/json; charset=utf-8',
        CacheControl: 'max-age=60',
      }),
    );
  }
  return { products: catalog.products.length, shippingRates: catalog.shipping.length, path: '/data/catalog.json' };
}

export const handler = adminHandler({
  upsertProduct: (params, dryRun) => upsertProduct(deps.db, params, dryRun),
  adjustStock: (params, dryRun) => adjustStock(deps.db, params, dryRun),
  setShippingRate: (params, dryRun) => setShippingRate(deps.db, params, dryRun),
  publishCatalog,
});
