import { SendEmailCommand, SESv2Client } from '@aws-sdk/client-sesv2';
import type { Mailer } from '../domain/deps';
import { processOutbox } from '../domain/mail';
import { log } from '../shared/log';
import { env, runtimeDeps } from './runtime';

const deps = runtimeDeps();
const ses = new SESv2Client({});

const mailer: Mailer = {
  async send({ to, subject, text }) {
    await ses.send(
      new SendEmailCommand({
        FromEmailAddress: env('SENDER_EMAIL'),
        Destination: { ToAddresses: [to] },
        Content: {
          Simple: {
            Subject: { Data: subject, Charset: 'UTF-8' },
            Body: { Text: { Data: text, Charset: 'UTF-8' } },
          },
        },
      }),
    );
  },
};

export async function handler() {
  // Leave the queue untouched until a sender exists, so that no attempts are used up.
  if (!process.env.SENDER_EMAIL) {
    log('mail_sender_not_configured');
    return { sent: 0, failed: 0 };
  }
  const result = await processOutbox(deps, mailer);
  log('mail', result);
  return result;
}
