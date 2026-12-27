import type { Currency, Locale } from '../shared/validate';
import type { Item, MailType, Order } from './orders';

export function formatMoney(amount: number, currency: Currency): string {
  return currency === 'jpy' ? `¥${amount.toLocaleString('en-US')}` : `$${(amount / 100).toFixed(2)}`;
}

function formatDate(date: Date, locale: Locale): string {
  const timeZone = locale === 'ja' ? 'Asia/Tokyo' : 'UTC';
  const text = new Intl.DateTimeFormat(locale === 'ja' ? 'ja-JP' : 'en-US', {
    timeZone,
    dateStyle: 'long',
    timeStyle: 'short',
  }).format(date);
  return `${text} ${locale === 'ja' ? '(日本時間)' : 'UTC'}`;
}

interface Context {
  shopName: string;
  order: Order;
  items: Item[];
  link?: { url: string; deadline: Date };
}

const SUBJECTS: Record<MailType, Record<Locale, string>> = {
  order_received: { ja: 'ご注文を承りました', en: 'Order confirmation' },
  cancelled: { ja: 'ご注文をキャンセルしました', en: 'Your order was cancelled' },
  shipped: { ja: '商品を発送しました', en: 'Your order has shipped' },
  return_received: { ja: '返品の申請を受け付けました', en: 'Return request received' },
  return_rejected: { ja: '返品を承れませんでした', en: 'Your return was not accepted' },
  returned: { ja: '返品と返金の手続きが完了しました', en: 'Return and refund completed' },
};

const BODY: Record<MailType, Record<Locale, (c: Context) => string[]>> = {
  order_received: {
    ja: (c) => [
      'ご注文ありがとうございます。',
      ...(c.link
        ? ['', '出荷前のキャンセルは、次のページで手続きできます。', c.link.url, `期限: ${formatDate(c.link.deadline, 'ja')}`]
        : []),
    ],
    en: (c) => [
      'Thank you for your order.',
      ...(c.link
        ? ['', 'You can cancel before shipment on this page:', c.link.url, `Valid until: ${formatDate(c.link.deadline, 'en')}`]
        : []),
    ],
  },
  cancelled: {
    ja: () => ['ご注文をキャンセルしました。お支払いは全額返金します。反映まで数日かかることがあります。'],
    en: () => ['Your order was cancelled and will be refunded in full. It may take a few days to appear.'],
  },
  shipped: {
    ja: (c) => [
      '商品を発送しました。',
      `配送会社: ${c.order.carrier}`,
      `追跡番号: ${c.order.tracking_number}`,
      ...(c.link ? ['', '返品の申請は、次のページで手続きできます。', c.link.url, `期限: ${formatDate(c.link.deadline, 'ja')}`] : []),
    ],
    en: (c) => [
      'Your order has shipped.',
      `Carrier: ${c.order.carrier}`,
      `Tracking number: ${c.order.tracking_number}`,
      ...(c.link
        ? ['', 'To request a return, use this page:', c.link.url, `Valid until: ${formatDate(c.link.deadline, 'en')}`]
        : []),
    ],
  },
  return_received: {
    ja: () => ['返品の申請を受け付けました。返送方法は当店のサイトの返品案内をご確認ください。商品の到着を確認した後に返金します。'],
    en: () => ['We received your return request. See the return policy on our site for how to send it back. We refund after the item arrives.'],
  },
  return_rejected: {
    ja: () => ['確認の結果、今回の返品は承れませんでした。詳しくは当店へお問い合わせください。'],
    en: () => ['We could not accept this return. Please contact us for details.'],
  },
  returned: {
    ja: () => ['返品を確認し、全額返金の手続きをしました。反映まで数日かかることがあります。'],
    en: () => ['We received your return and issued a full refund. It may take a few days to appear.'],
  },
};

export function renderMail(type: MailType, context: Context): { subject: string; text: string } {
  const { shopName, order, items } = context;
  const locale = order.locale;
  const ja = locale === 'ja';
  const lines = [
    ...BODY[type][locale](context),
    '',
    `${ja ? '注文番号' : 'Order number'}: ${order.order_no}`,
    ...items.map(
      (i) => `- ${(ja ? i.name_ja : i.name_en) ?? i.sku} x ${i.qty}  ${formatMoney(i.unit_price * i.qty, order.currency)}`,
    ),
    `${ja ? '送料' : 'Shipping'}: ${formatMoney(order.shipping_amount, order.currency)}`,
    `${ja ? '合計' : 'Total'}: ${formatMoney(order.total, order.currency)}`,
    '',
    shopName,
  ];
  return { subject: `[${shopName}] ${SUBJECTS[type][locale]} (${order.order_no})`, text: lines.join('\n') };
}
