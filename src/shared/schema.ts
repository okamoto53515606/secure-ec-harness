/**
 * Database definition. DSQL allows one DDL statement per transaction, so every entry runs on its own.
 * All statements are idempotent. There is deliberately no column for personal data.
 */
export const SCHEMA_STATEMENTS: string[] = [
  `CREATE SCHEMA IF NOT EXISTS ec`,
  `CREATE SCHEMA IF NOT EXISTS reporting`,
  `CREATE TABLE IF NOT EXISTS ec.products (
     sku text PRIMARY KEY,
     name_ja text NOT NULL,
     name_en text NOT NULL,
     description_ja text NOT NULL DEFAULT '',
     description_en text NOT NULL DEFAULT '',
     price_jpy int CHECK (price_jpy > 0),
     price_usd int CHECK (price_usd > 0),
     active boolean NOT NULL DEFAULT true)`,
  `CREATE TABLE IF NOT EXISTS ec.inventory (
     sku text PRIMARY KEY REFERENCES ec.products (sku),
     on_hand int NOT NULL DEFAULT 0 CHECK (on_hand >= 0),
     reserved int NOT NULL DEFAULT 0 CHECK (reserved >= 0))`,
  `CREATE TABLE IF NOT EXISTS ec.shipping_rates (
     country text NOT NULL,
     currency text NOT NULL,
     amount int NOT NULL CHECK (amount >= 0),
     PRIMARY KEY (country, currency))`,
  `CREATE TABLE IF NOT EXISTS ec.orders (
     id uuid PRIMARY KEY,
     order_no text NOT NULL UNIQUE,
     request_id uuid NOT NULL UNIQUE,
     status text NOT NULL CHECK (status IN
       ('pending_payment','paid','cancelled','preparing','shipped','return_requested','returned')),
     locale text NOT NULL,
     currency text NOT NULL,
     country text NOT NULL,
     shipping_amount int NOT NULL,
     total int NOT NULL,
     stripe_session_id text,
     stripe_payment_intent_id text,
     reason_code text,
     carrier text,
     tracking_number text,
     created_at timestamptz NOT NULL,
     paid_at timestamptz,
     shipped_at timestamptz,
     closed_at timestamptz,
     refunded_at timestamptz)`,
  `CREATE INDEX ASYNC IF NOT EXISTS orders_status ON ec.orders (status)`,
  `CREATE INDEX ASYNC IF NOT EXISTS orders_closed_at ON ec.orders (closed_at)`,
  `CREATE INDEX ASYNC IF NOT EXISTS orders_payment_intent ON ec.orders (stripe_payment_intent_id)`,
  `CREATE TABLE IF NOT EXISTS ec.order_items (
     order_id uuid NOT NULL REFERENCES ec.orders (id),
     sku text NOT NULL,
     qty int NOT NULL CHECK (qty > 0),
     unit_price int NOT NULL,
     PRIMARY KEY (order_id, sku))`,
  `CREATE TABLE IF NOT EXISTS ec.action_tokens (
     token_hash text PRIMARY KEY,
     order_id uuid NOT NULL REFERENCES ec.orders (id),
     type text NOT NULL CHECK (type IN ('cancel','return')),
     expires_at timestamptz NOT NULL,
     used_at timestamptz)`,
  `CREATE INDEX ASYNC IF NOT EXISTS action_tokens_order ON ec.action_tokens (order_id)`,
  `CREATE TABLE IF NOT EXISTS ec.mail_outbox (
     id uuid PRIMARY KEY,
     order_id uuid NOT NULL REFERENCES ec.orders (id),
     type text NOT NULL,
     attempts int NOT NULL DEFAULT 0,
     locked_until timestamptz,
     sent_at timestamptz,
     created_at timestamptz NOT NULL)`,
  `CREATE INDEX ASYNC IF NOT EXISTS mail_outbox_order ON ec.mail_outbox (order_id)`,
  `CREATE TABLE IF NOT EXISTS ec.audit_log (
     id uuid PRIMARY KEY,
     at timestamptz NOT NULL,
     actor text NOT NULL,
     action text NOT NULL,
     order_no text)`,
  `CREATE INDEX ASYNC IF NOT EXISTS audit_log_at ON ec.audit_log (at)`,
  `CREATE TABLE IF NOT EXISTS ec.sales_daily (
     day date NOT NULL,
     sku text NOT NULL,
     country text NOT NULL,
     currency text NOT NULL,
     qty int NOT NULL,
     amount int NOT NULL,
     PRIMARY KEY (day, sku, country, currency))`,

  `CREATE OR REPLACE VIEW reporting.orders AS SELECT order_no, status, locale, currency, country,
     shipping_amount, total, reason_code, carrier, tracking_number,
     created_at, paid_at, shipped_at, closed_at, refunded_at FROM ec.orders`,
  `CREATE OR REPLACE VIEW reporting.order_items AS SELECT o.order_no, i.sku, i.qty, i.unit_price
     FROM ec.order_items i JOIN ec.orders o ON o.id = i.order_id`,
  `CREATE OR REPLACE VIEW reporting.products AS SELECT sku, name_ja, name_en, description_ja,
     description_en, price_jpy, price_usd, active FROM ec.products`,
  `CREATE OR REPLACE VIEW reporting.inventory AS SELECT sku, on_hand, reserved,
     on_hand - reserved AS available FROM ec.inventory`,
  `CREATE OR REPLACE VIEW reporting.shipping_rates AS SELECT country, currency, amount FROM ec.shipping_rates`,
  `CREATE OR REPLACE VIEW reporting.sales_daily AS SELECT day, sku, country, currency, qty, amount FROM ec.sales_daily`,
  `CREATE OR REPLACE VIEW reporting.audit_log AS SELECT at, actor, action, order_no FROM ec.audit_log`,
  `CREATE OR REPLACE VIEW reporting.mail_status AS SELECT o.order_no, m.type, m.attempts, m.created_at, m.sent_at
     FROM ec.mail_outbox m JOIN ec.orders o ON o.id = m.order_id`,
];

const ORDER_TABLES = ['orders', 'order_items', 'action_tokens', 'mail_outbox'];

/** Database role per Lambda function: table -> privileges. */
export const DB_ROLES: Record<string, Record<string, string>> = {
  ec_checkout: {
    'ec.products': 'SELECT',
    'ec.shipping_rates': 'SELECT',
    'ec.inventory': 'SELECT, UPDATE',
    'ec.orders': 'SELECT, INSERT, UPDATE, DELETE',
    'ec.order_items': 'SELECT, INSERT, DELETE',
  },
  ec_action: {
    'ec.products': 'SELECT',
    'ec.order_items': 'SELECT',
    'ec.inventory': 'SELECT, UPDATE',
    'ec.orders': 'SELECT, UPDATE',
    'ec.action_tokens': 'SELECT, UPDATE',
    'ec.mail_outbox': 'SELECT, INSERT',
    'ec.audit_log': 'SELECT, INSERT',
    'ec.sales_daily': 'SELECT, INSERT, UPDATE',
  },
  ec_events: {
    'ec.products': 'SELECT',
    'ec.inventory': 'SELECT, UPDATE',
    'ec.orders': 'SELECT, UPDATE, DELETE',
    'ec.order_items': 'SELECT, DELETE',
    'ec.mail_outbox': 'SELECT, INSERT',
    'ec.audit_log': 'SELECT, INSERT',
    'ec.sales_daily': 'SELECT, INSERT, UPDATE',
  },
  ec_mail: {
    'ec.products': 'SELECT',
    'ec.orders': 'SELECT',
    'ec.order_items': 'SELECT',
    'ec.mail_outbox': 'SELECT, UPDATE',
    'ec.action_tokens': 'SELECT, INSERT',
  },
  ec_cleanup: {
    'ec.products': 'SELECT',
    'ec.inventory': 'SELECT, UPDATE',
    ...Object.fromEntries(ORDER_TABLES.map((t) => [`ec.${t}`, 'SELECT, UPDATE, DELETE'])),
    'ec.mail_outbox': 'SELECT, INSERT, UPDATE, DELETE',
    'ec.audit_log': 'SELECT, INSERT, DELETE',
    'ec.sales_daily': 'SELECT, INSERT, UPDATE',
  },
  ec_admin: {
    'ec.products': 'SELECT, INSERT, UPDATE',
    'ec.inventory': 'SELECT, INSERT, UPDATE',
    'ec.shipping_rates': 'SELECT, INSERT, UPDATE, DELETE',
    'ec.orders': 'SELECT, UPDATE',
    'ec.order_items': 'SELECT',
    'ec.action_tokens': 'SELECT, UPDATE',
    'ec.mail_outbox': 'SELECT, INSERT, UPDATE',
    'ec.audit_log': 'SELECT, INSERT',
    'ec.sales_daily': 'SELECT, INSERT, UPDATE',
  },
  // Read-only SQL for the AI: reporting views only.
  ec_reader: Object.fromEntries(
    ['orders', 'order_items', 'products', 'inventory', 'shipping_rates', 'sales_daily', 'audit_log', 'mail_status'].map(
      (v) => [`reporting.${v}`, 'SELECT'],
    ),
  ),
};
