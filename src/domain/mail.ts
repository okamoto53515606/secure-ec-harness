import { hashToken, newToken } from '../shared/ids';
import { errorName, log } from '../shared/log';
import { addDays, type Deps, type Mailer } from './deps';
import { findOrder, getItems, type MailType, type Order } from './orders';
import { renderMail } from './templates';

const MAX_ATTEMPTS = 10;
const LOCK_MS = 2 * 60_000;

/** A fresh single-use link. The plain token exists only in the e-mail; we keep its hash. */
async function actionLink(deps: Deps, order: Order, type: MailType) {
  const { config } = deps;
  const link =
    type === 'order_received' && order.status === 'paid' && order.paid_at
      ? { action: 'cancel', deadline: addDays(order.paid_at, config.cancelDays) }
      : type === 'shipped' && order.status === 'shipped' && order.shipped_at
        ? { action: 'return', deadline: addDays(order.shipped_at, config.returnDays) }
        : undefined;
  if (!link || link.deadline <= deps.now()) return undefined;
  const token = newToken();
  await deps.db.query(
    `INSERT INTO ec.action_tokens (token_hash, order_id, type, expires_at) VALUES ($1,$2,$3,$4)`,
    [hashToken(token), order.id, link.action, link.deadline],
  );
  // The token is in the fragment so that it never reaches server or WAF logs.
  return { url: `${await deps.siteUrl()}/action.html?lang=${order.locale}#${token}`, deadline: link.deadline };
}

async function deliver(deps: Deps, mailer: Mailer, orderId: string, type: MailType) {
  const order = await findOrder(deps.db, 'id', orderId);
  if (!order?.stripe_session_id) return;
  const session = await deps.payments.getSession(order.stripe_session_id);
  if (!session.email) throw new Error('no recipient');
  const mail = renderMail(type, {
    shopName: deps.config.shopName,
    order,
    items: await getItems(deps.db, order.id),
    link: await actionLink(deps, order, type),
  });
  await mailer.send({ to: session.email, ...mail });
}

export async function processOutbox(deps: Deps, mailer: Mailer): Promise<{ sent: number; failed: number }> {
  const due = `sent_at IS NULL AND attempts < ${MAX_ATTEMPTS} AND (locked_until IS NULL OR locked_until < $1)`;
  const rows = await deps.db.query<{ id: string }>(
    `SELECT id FROM ec.mail_outbox WHERE ${due} ORDER BY created_at LIMIT 20`,
    [deps.now()],
  );
  let sent = 0;
  let failed = 0;
  for (const { id } of rows) {
    // Claim first so that concurrent workers do not send the same mail twice.
    const [claimed] = await deps.db.query<{ order_id: string; type: MailType; attempts: number }>(
      `UPDATE ec.mail_outbox SET attempts = attempts + 1, locked_until = $2
        WHERE id = $3 AND ${due} RETURNING order_id, type, attempts`,
      [deps.now(), new Date(deps.now().getTime() + LOCK_MS), id],
    );
    if (!claimed) continue;
    try {
      await deliver(deps, mailer, claimed.order_id, claimed.type);
      await deps.db.query(`UPDATE ec.mail_outbox SET sent_at = $2 WHERE id = $1`, [id, deps.now()]);
      sent++;
    } catch (error) {
      failed++;
      // Back off 2, 4, 8 ... minutes: about 17 hours before the mail is given up.
      await deps.db.query(`UPDATE ec.mail_outbox SET locked_until = $2 WHERE id = $1`, [
        id,
        new Date(deps.now().getTime() + 2 ** claimed.attempts * 60_000),
      ]);
      log('mail_failed', { mailId: id, type: claimed.type, attempts: claimed.attempts, error: errorName(error) });
    }
  }
  return { sent, failed };
}
