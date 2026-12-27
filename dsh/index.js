import { fileURLToPath } from 'node:url';
import * as skillFilesystem from '@deepseek-ai/dsh-skill-filesystem';

export const name = 'secure-ec-skills';
export const inject = ['skills'];

/** Registers the shop skills of this package with DeepSeek Harness. */
export function apply(ctx) {
  ctx.plugin(skillFilesystem, {
    providerName: 'secure-ec',
    includeDefaultRoots: false,
    customSkillDirs: [fileURLToPath(new URL('../skills', import.meta.url))],
  });
}
