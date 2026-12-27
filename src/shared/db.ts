import { DsqlSigner } from '@aws-sdk/dsql-signer';
import pg from 'pg';

export interface Querier {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
}

export interface Db extends Querier {
  /** Runs `fn` in a transaction. `fn` may run more than once after a write conflict. */
  tx<T>(fn: (q: Querier) => Promise<T>): Promise<T>;
}

const RECONNECT_AFTER_MS = 50 * 60 * 1000;
const MAX_ATTEMPTS = 5;

// DSQL uses optimistic concurrency: conflicting commits fail with SQLSTATE 40001.
const isConflict = (error: unknown) => (error as { code?: string }).code === '40001';

export async function withConflictRetry<T>(run: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await run();
    } catch (error) {
      if (!isConflict(error) || attempt >= MAX_ATTEMPTS) throw error;
      await new Promise((r) => setTimeout(r, Math.random() * 50 * 2 ** attempt));
    }
  }
}

export function dsqlDb(options: { host: string; region: string; user: string }): Db {
  const { host, region, user } = options;
  const signer = new DsqlSigner({ hostname: host, region });
  let client: pg.Client | undefined;
  let connectedAt = 0;

  async function connection(): Promise<pg.Client> {
    if (client && Date.now() - connectedAt < RECONNECT_AFTER_MS) return client;
    await client?.end().catch(() => {});
    const next = new pg.Client({
      host,
      user,
      port: 5432,
      database: 'postgres',
      ssl: { rejectUnauthorized: true },
      password: () =>
        user === 'admin' ? signer.getDbConnectAdminAuthToken() : signer.getDbConnectAuthToken(),
    });
    next.on('error', () => {
      if (client === next) client = undefined;
    });
    await next.connect();
    client = next;
    connectedAt = Date.now();
    return next;
  }

  const querier = (c: pg.Client): Querier => ({
    async query<T>(sql: string, params: unknown[] = []) {
      // Extended protocol rejects multiple statements in one string.
      const result = await c.query({ text: sql, values: params, queryMode: 'extended' } as pg.QueryConfig);
      return result.rows as T[];
    },
  });

  return {
    async query<T>(sql: string, params?: unknown[]) {
      const c = await connection();
      return withConflictRetry(() => querier(c).query<T>(sql, params));
    },
    async tx<T>(fn: (q: Querier) => Promise<T>) {
      const c = await connection();
      return withConflictRetry(async () => {
        await c.query('BEGIN');
        try {
          const result = await fn(querier(c));
          await c.query('COMMIT');
          return result;
        } catch (error) {
          await c.query('ROLLBACK').catch(() => {
            client = undefined;
          });
          throw error;
        }
      });
    },
  };
}
