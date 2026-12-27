import { runCleanup } from '../domain/cleanup';
import { runtimeDeps } from './runtime';

const deps = runtimeDeps();

export const handler = () => runCleanup(deps);
