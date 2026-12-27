import Stripe from 'stripe';
import type { Currency, Locale } from './validate';

export interface CheckoutInput {
  orderId: string;
  orderNo: string;
  app: string;
  locale: Locale;
  currency: Currency;
  country: string;
  shippingAmount: number;
  items: { sku: string; name: string; qty: number; unitPrice: number }[];
  successUrl: string;
  cancelUrl: string;
  expiresAt: Date;
}

export interface ShippingAddress {
  name: string;
  phone: string;
  postalCode: string;
  country: string;
  state: string;
  city: string;
  line1: string;
  line2: string;
}

export interface SessionInfo {
  id: string;
  status: 'open' | 'complete' | 'expired';
  paid: boolean;
  url: string | null;
  app: string | null;
  orderId: string | null;
  paymentIntentId: string | null;
  email: string | null;
  shipping: ShippingAddress | null;
}

export interface Payments {
  createSession(input: CheckoutInput): Promise<{ id: string; url: string }>;
  getSession(id: string): Promise<SessionInfo>;
  expireSession(id: string): Promise<void>;
  refund(paymentIntentId: string, idempotencyKey: string): Promise<void>;
  setMetadata(paymentIntentId: string, metadata: Record<string, string>): Promise<void>;
  getDisputePaymentIntent(disputeId: string): Promise<string | null>;
}

const idOf = (value: string | { id: string } | null | undefined) =>
  typeof value === 'string' ? value : (value?.id ?? null);

export function stripePayments(secretKey: () => Promise<string>): Payments {
  let client: Promise<Stripe> | undefined;
  const stripe = () =>
    (client ??= secretKey()
      .then((key) => new Stripe(key, { maxNetworkRetries: 2, timeout: 10_000 }))
      .catch((error) => {
        client = undefined;
        throw error;
      }));

  return {
    async createSession(input) {
      const metadata = { app: input.app, order_id: input.orderId, order_no: input.orderNo };
      const session = await (await stripe()).checkout.sessions.create(
        {
          mode: 'payment',
          // Cards (including Apple Pay / Google Pay) only, so every sale is captured immediately.
          allowed_payment_method_types: ['card'],
          locale: input.locale,
          client_reference_id: input.orderNo,
          line_items: input.items.map((item) => ({
            quantity: item.qty,
            price_data: {
              currency: input.currency,
              unit_amount: item.unitPrice,
              product_data: { name: item.name, metadata: { sku: item.sku } },
            },
          })),
          shipping_address_collection: { allowed_countries: [input.country as 'JP'] },
          shipping_options: [
            {
              shipping_rate_data: {
                type: 'fixed_amount',
                display_name: input.locale === 'ja' ? '送料' : 'Shipping',
                fixed_amount: { amount: input.shippingAmount, currency: input.currency },
              },
            },
          ],
          phone_number_collection: { enabled: true },
          metadata,
          // Stripe is the long-term order record.
          payment_intent_data: {
            metadata: {
              ...metadata,
              items: input.items.map((i) => `${i.sku}x${i.qty}`).join(',').slice(0, 500),
            },
          },
          success_url: input.successUrl,
          cancel_url: input.cancelUrl,
          expires_at: Math.floor(input.expiresAt.getTime() / 1000),
        },
        { idempotencyKey: `checkout-${input.orderId}` },
      );
      return { id: session.id, url: session.url! };
    },

    async getSession(id) {
      const s = await (await stripe()).checkout.sessions.retrieve(id);
      const details = s.collected_information?.shipping_details;
      return {
        id: s.id,
        status: s.status as SessionInfo['status'],
        paid: s.payment_status === 'paid',
        url: s.url,
        app: s.metadata?.app ?? null,
        orderId: s.metadata?.order_id ?? null,
        paymentIntentId: idOf(s.payment_intent),
        email: s.customer_details?.email ?? null,
        shipping: details
          ? {
              name: details.name ?? '',
              phone: s.customer_details?.phone ?? '',
              postalCode: details.address.postal_code ?? '',
              country: details.address.country ?? '',
              state: details.address.state ?? '',
              city: details.address.city ?? '',
              line1: details.address.line1 ?? '',
              line2: details.address.line2 ?? '',
            }
          : null,
      };
    },

    async expireSession(id) {
      await (await stripe()).checkout.sessions.expire(id);
    },

    async refund(paymentIntentId, idempotencyKey) {
      try {
        await (await stripe()).refunds.create({ payment_intent: paymentIntentId }, { idempotencyKey });
      } catch (error) {
        if ((error as { code?: string }).code !== 'charge_already_refunded') throw error;
      }
    },

    async setMetadata(paymentIntentId, metadata) {
      await (await stripe()).paymentIntents.update(paymentIntentId, { metadata });
    },

    async getDisputePaymentIntent(disputeId) {
      const dispute = await (await stripe()).disputes.retrieve(disputeId);
      return idOf(dispute.payment_intent);
    },
  };
}
