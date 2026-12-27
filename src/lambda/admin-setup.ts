import { dsqlDb } from '../shared/db';
import { log } from '../shared/log';
import { DB_ROLES, SCHEMA_STATEMENTS } from '../shared/schema';
import { adminHandler } from './admin-envelope';
import { env } from './runtime';

const db = dsqlDb({ host: env('DB_HOST'), region: env('AWS_REGION'), user: 'admin' });
const ALL_RELATIONS = [...new Set(Object.values(DB_ROLES).flatMap((grants) => Object.keys(grants)))];

async function migrate(_params: unknown, dryRun: boolean) {
  const roleArns = JSON.parse(env('ROLE_ARNS')) as Record<string, string[]>;
  if (dryRun) return { statements: SCHEMA_STATEMENTS.length, roles: Object.keys(DB_ROLES) };

  for (const statement of SCHEMA_STATEMENTS) await db.query(statement);
  for (const [role, grants] of Object.entries(DB_ROLES)) {
    const [existing] = await db.query(`SELECT 1 FROM pg_roles WHERE rolname = $1`, [role]);
    if (!existing) await db.query(`CREATE ROLE ${role} WITH LOGIN`);
    const schemas = new Set(Object.keys(grants).map((relation) => relation.split('.')[0]));
    for (const schema of schemas) await db.query(`GRANT USAGE ON SCHEMA ${schema} TO ${role}`);
    for (const relation of ALL_RELATIONS) {
      if (schemas.has(relation.split('.')[0])) await db.query(`REVOKE ALL ON ${relation} FROM ${role}`);
    }
    for (const [relation, privileges] of Object.entries(grants)) {
      await db.query(`GRANT ${privileges} ON ${relation} TO ${role}`);
    }
    for (const arn of roleArns[role] ?? []) await db.query(`AWS IAM GRANT ${role} TO '${arn}'`);
    log('role_ready', { role });
  }
  return { statements: SCHEMA_STATEMENTS.length, roles: Object.keys(DB_ROLES) };
}

async function status() {
  const counts: Record<string, number> = {};
  for (const table of ['products', 'shipping_rates', 'orders', 'mail_outbox']) {
    const [row] = await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM ec.${table}`);
    counts[table] = row!.n;
  }
  return counts;
}

export const handler = adminHandler({ migrate, status });
