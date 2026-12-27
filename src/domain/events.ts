import { log } from '../shared/log';
import type { Deps } from './deps';
import { afterChange, audit, findOrder, markPaid, releasePending } from './orders';

export interface StripeEventRef {
  id: string;
  type: string;
  objectId: string;
}

/**
 * Only identifiers reach this function (EventBridge strips the payload), and the object is re-read from
 * Stripe. A forged or replayed event therefore cannot change the outcome.
 */
export async function handleStripeEvent(deps: Deps, event: StripeEventRef): Promise<void> {
  const { type, objectId } = event;

  if (type === 'checkout.session.completed' || type === 'checkout.session.expired') {
    const session = await deps.payments.getSession(objectId);
    if (session.app !== deps.config.app || !session.orderId) return;

    if (session.status === 'complete' && session.paid) {
      const result = await markPaid(deps, {
        orderId: session.orderId,
        sessionId: session.id,
        paymentIntentId: session.paymentIntentId,
      });
      // Not refunded automatically: a replay after the 30-day deletion looks the same.
      if (result === 'missing') log('paid_session_without_order', { sessionId: session.id });
      if (result === 'paid') await afterChange(deps, session.orderId);
    } else if (session.status === 'expired') {
      await releasePending(deps, session.orderId);
    }
    return;
  }

  if (type === 'charge.dispute.created') {
    const paymentIntentId = await deps.payments.getDisputePaymentIntent(objectId);
    const order = paymentIntentId && (await findOrder(deps.db, 'stripe_payment_intent_id', paymentIntentId));
    if (order) {
      await audit(deps.db, deps.now(), 'system', 'dispute_opened', order.order_no);
      log('dispute_opened', { orderNo: order.order_no });
    }
  }
}
