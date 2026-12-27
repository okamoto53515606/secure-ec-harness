import { readOnlyQuery } from '../domain/admin';
import { adminHandler } from './admin-envelope';
import { database } from './runtime';

// Connects as ec_reader, which can only SELECT from the reporting views.
const db = database();

export const handler = adminHandler({
  sql: (params) => readOnlyQuery(db, params),
});
