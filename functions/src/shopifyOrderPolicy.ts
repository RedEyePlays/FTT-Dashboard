import * as crypto from "crypto";
import { groupKey, isSyncable, normalize } from "./shopifyPolicy";

/**
 * WHAT A SHOPIFY ORDER MEANS HERE, AND WHAT IT IS ALLOWED TO CHANGE.
 *
 * Pure: no network, no firebase-admin, no Firestore. shopifyOrders.ts is the
 * thin part that receives the HTTP request and runs the transactions; every
 * decision it makes is made here, so it can be tested without a store, a
 * database or a deploy — the same split as shopifyPolicy.ts / shopifySync.ts.
 *
 * THIS IS THE HALF THAT MAKES PUBLISHING SAFE. The sync pushes stock out;
 * until something comes back, a website sale is invisible, the next inventory
 * write recomputes an absolute count, and the sold unit goes back on sale.
 * That is the oversell. What closes it is narrow and specific: an order
 * reserves a PARTICULAR physical handset, `isShowroomEligible` already
 * excludes a reserved unit, and so the very next recount tells Shopify there
 * is one fewer.
 *
 * THE THREE THINGS THAT KEEP IT HONEST, all of them here:
 *
 *   • the HMAC is checked against the RAW body before anything is parsed or
 *     written, so an unsigned request cannot reach a single document;
 *   • every webhook id is recorded, because Shopify retries and a retry that
 *     reserved a second phone would be worse than one that did nothing;
 *   • a line with nothing available writes an ALERT rather than throwing. A
 *     throw is a non-2xx, a non-2xx is a retry, and retrying will not conjure
 *     a handset that was sold at the counter ninety seconds ago. Somebody has
 *     to refund or substitute, and that somebody is the owner.
 */

/* ---------------- Topics ---------------- */

/**
 * THE THREE TOPICS, and deliberately not `orders/updated`.
 *
 * create → hold the unit. paid → it is sold, and the money is booked.
 * cancelled → let it go. `orders/updated` fires on anything (a tag, a note,
 * a shipping address correction) and would make every edit a reason to
 * re-run allocation.
 */
export const WEBHOOK_TOPICS = ["orders/create", "orders/paid", "orders/cancelled"] as const;
export type WebhookTopic = typeof WEBHOOK_TOPICS[number];

export const isWebhookTopic = (t: unknown): t is WebhookTopic =>
  (WEBHOOK_TOPICS as readonly string[]).includes(String(t ?? "").trim().toLowerCase());

/** "orders/create" → "ORDERS_CREATE", which is what the GraphQL enum wants. */
export const topicEnum = (topic: string): string =>
  topic.trim().toUpperCase().replace(/[^A-Z0-9]+/g, "_");

/* ---------------- HMAC ---------------- */

/**
 * IS THIS REALLY FROM SHOPIFY?
 *
 * base64(HMAC-SHA256(raw body, app client secret)), compared to the
 * `X-Shopify-Hmac-Sha256` header. Three things are load-bearing:
 *
 *   • THE RAW BODY. Not the parsed object re-stringified — a re-serialised
 *     JSON differs from the bytes Shopify signed in key order, number
 *     formatting and whitespace, and would never match.
 *
 *   • A CONSTANT-TIME COMPARE, so a wrong signature cannot be refined one
 *     byte at a time by measuring how long the rejection took.
 *
 *   • THE LENGTH CHECK BEFORE IT. `crypto.timingSafeEqual` THROWS on buffers
 *     of different lengths. Without the guard a malformed header would come
 *     back as a 500 — which Shopify retries — instead of a clean 401, which
 *     it does not. Shopify's own documentation calls this out, and it is the
 *     kind of thing that only shows up when somebody probes the endpoint.
 *
 * Returns false, never throws. A missing header, an empty secret and a
 * forged signature are all the same answer: no.
 */
export function verifyShopifyHmac(
  rawBody: Buffer | string | undefined,
  header: unknown,
  secret: string,
): boolean {
  const provided = typeof header === "string" ? header.trim() : "";
  if (!provided || !secret || rawBody == null) return false;

  const body = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(rawBody, "utf8");
  const computed = crypto.createHmac("sha256", secret).update(body).digest("base64");

  const a = Buffer.from(provided, "utf8");
  const b = Buffer.from(computed, "utf8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

/* ---------------- The order, as we read it ---------------- */

const str = (v: unknown): string => (typeof v === "string" ? v.trim() : typeof v === "number" ? String(v) : "");
const money = (v: unknown): number => {
  const n = typeof v === "number" ? v : parseFloat(str(v));
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
};
const count = (v: unknown): number => {
  const n = typeof v === "number" ? v : parseInt(str(v), 10);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
};

export interface OrderLine {
  /** Shopify's line item id — unique within the order. */
  id: string;
  /** The Shopify variant, which is how we find the group. Numeric, as a string. */
  variantId: string;
  /** The variant SKU — our `variantSku(key)`, and the fallback lookup. */
  sku: string;
  title: string;
  quantity: number;
  /** PER UNIT, exclusive of tax, as Shopify states it. */
  price: number;
  /** Total tax on the whole line, summed from its `tax_lines`. */
  tax: number;
}

export interface ShopifyOrder {
  id: string;
  /** "#1042" — what the customer quotes and what staff see on the shelf chip. */
  name: string;
  /** ISO 8601 WITH the store's offset, e.g. "2026-12-09T15:30:00-05:00". */
  createdAt: string;
  customerName: string;
  customerEmail?: string;
  customerPhone?: string;
  lines: OrderLine[];
  /** The order's total tax, from Shopify rather than recomputed. */
  totalTax: number;
  /**
   * What the payment provider charged, when the payload carries it at all.
   * See `platformFeeOf` — usually 0, and that is a known gap, not a claim
   * that the sale was free to take.
   */
  platformFee: number;
}

/**
 * THE PROCESSING FEE, IF SHOPIFY HAPPENS TO HAVE SENT ONE.
 *
 * An order webhook does NOT normally carry transaction fees: they live on
 * the order's transactions, which are a separate read, and for Shopify
 * Payments they are not final at `orders/paid` at all. So this reads
 * defensively and falls back to 0.
 *
 * A KNOWN GAP, SAID OUT LOUD RATHER THAN GUESSED AT. Zero is wrong — a
 * Shopify Payments sale costs roughly 2.9% + 30¢ — but it is wrong in a way
 * the owner can see and correct on the transaction, whereas an invented
 * percentage would be wrong in a way that looks like a measurement. Net
 * profit on a Shopify sale therefore reads slightly HIGH until the fee is
 * filled in. Closing it properly means reading the order's transactions
 * after settlement, which is its own change.
 */
function platformFeeOf(order: Record<string, unknown>): number {
  const txs = Array.isArray(order.transactions) ? (order.transactions as Record<string, unknown>[]) : [];
  let total = 0;
  for (const t of txs) {
    if (str(t.kind) && str(t.kind) !== "sale" && str(t.kind) !== "capture") continue;
    if (str(t.status) && str(t.status) !== "success") continue;
    // Shopify Payments puts the fee on the transaction's receipt or on its
    // `fees` array depending on the shape; both are read, neither is required.
    total += money(t.fee);
    const fees = Array.isArray(t.fees) ? (t.fees as Record<string, unknown>[]) : [];
    for (const f of fees) total += money(f.amount ?? (f.price as unknown));
  }
  return Math.round(total * 100) / 100;
}

/**
 * The order payload, reduced to the fields this integration acts on.
 *
 * AN ALLOW-LIST, like every other boundary in this integration: nothing from
 * Shopify is stored verbatim, so a new field appearing in a future API
 * version cannot quietly become part of a sales record.
 *
 * Returns undefined when there is no order id — which is the only thing here
 * that is not optional, because it is the idempotency key for everything
 * downstream.
 */
export function parseOrder(body: unknown): ShopifyOrder | undefined {
  if (!body || typeof body !== "object") return undefined;
  const o = body as Record<string, unknown>;
  const id = str(o.id);
  if (!id) return undefined;

  const customer = (o.customer ?? {}) as Record<string, unknown>;
  const name = [str(customer.first_name), str(customer.last_name)].filter(Boolean).join(" ");

  const rawLines = Array.isArray(o.line_items) ? (o.line_items as Record<string, unknown>[]) : [];
  const lines: OrderLine[] = rawLines.map(l => {
    const taxLines = Array.isArray(l.tax_lines) ? (l.tax_lines as Record<string, unknown>[]) : [];
    return {
      id: str(l.id),
      variantId: str(l.variant_id),
      sku: str(l.sku),
      title: str(l.title ?? l.name),
      quantity: count(l.quantity),
      price: money(l.price),
      tax: taxLines.reduce((s, t) => s + money(t.price), 0),
    };
  }).filter(l => l.quantity > 0);

  return {
    id,
    // Shopify always sends `name`; the fallback keeps a hand-made test
    // payload from producing an empty chip on the shelf.
    name: str(o.name) || `#${id}`,
    createdAt: str(o.processed_at) || str(o.created_at),
    customerName: name || str(o.email) || "Shopify customer",
    customerEmail: str(o.email) || str(customer.email) || undefined,
    customerPhone: str(o.phone) || str(customer.phone) || undefined,
    lines,
    totalTax: money(o.total_tax ?? o.current_total_tax),
    platformFee: platformFeeOf(o),
  };
}

/** The local calendar date of the order, from the offset Shopify sent with it. */
export function orderDateISO(order: Pick<ShopifyOrder, "createdAt">, fallbackNow: number): string {
  // `created_at` carries the STORE's UTC offset ("…T15:30:00-05:00"), so the
  // first ten characters are already the shop's own calendar date. Converting
  // through a Date would re-express it in the FUNCTION's zone, which is UTC,
  // and move an evening sale to tomorrow — the same bug domain/dates.ts
  // exists to avoid on the client.
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(order.createdAt || "");
  if (m) return m[1];
  const d = new Date(fallbackNow);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

/* ---------------- Which units may be allocated ---------------- */

/**
 * Could this unit be the one we ship?
 *
 * `isSyncable` is the whole of "for sale on the website right now" — it is
 * what put the unit in the count Shopify sold against, so it is what decides
 * which unit may answer for that sale. Reusing it rather than restating the
 * conditions is the point: the set we advertise and the set we allocate from
 * cannot drift apart.
 *
 * ONE CONDITION ON TOP: not already spoken for by another Shopify order.
 * `isSyncable` would say no to a reserved unit anyway, but only once the
 * reservation has been written — and inside one transaction we may be
 * looking at rows we are about to change.
 */
export function isAllocatable(item: Record<string, unknown>): boolean {
  if (str(item.shopifyOrderId)) return false;
  return isSyncable(item);
}

/**
 * THE OLDEST UNITS FIRST, and that is a stock decision, not a convenience.
 *
 * Two identical handsets on the shelf are not interchangeable to the shop:
 * one has been sitting for six weeks and one came in on Tuesday. Shipping
 * the old one keeps the aging-inventory alert meaningful and stops the shelf
 * silently accumulating a tail of units that are never the one picked.
 *
 * `date` is the intake date (YYYY-MM-DD, so a string sort is a date sort).
 * The id is the tiebreaker, purely so two runs over the same shelf allocate
 * the same phone — an allocation that depended on Firestore's iteration
 * order would be untestable and unrepeatable.
 */
export function fifoPick<T extends Record<string, unknown>>(candidates: T[], n: number): T[] {
  if (n <= 0) return [];
  return [...candidates]
    .sort((a, b) => {
      const byDate = str(a.date).localeCompare(str(b.date));
      return byDate !== 0 ? byDate : str(a.id).localeCompare(str(b.id));
    })
    .slice(0, n);
}

/** Units of one group key, filtered to the ones that may be allocated. */
export function candidatesFor<T extends Record<string, unknown>>(items: T[], key: string): T[] {
  return items.filter(i => groupKey(i) === key && isAllocatable(i));
}

/**
 * The raw brand string to narrow a Firestore query on, from a group key.
 *
 * Same trade and same limit as shopifySync.ts's `brandHint`: one equality on
 * one indexed field, the rest in memory. The key holds the NORMALIZED brand,
 * so this is only usable when the caller also has a raw spelling to try —
 * which the variant lookup document carries for exactly this reason.
 */
export const brandOfKey = (key: string): string => key.split("|")[0] ?? "";

export const matchesKeyBrand = (raw: unknown, key: string): boolean =>
  normalize(raw) === brandOfKey(key);

/* ---------------- The patches ---------------- */

/**
 * HOLD THIS UNIT FOR THIS ORDER.
 *
 * `reserved` is the status the shop already uses for "spoken for on a
 * layaway" — held, not yet paid off — which is exactly what an unpaid
 * Shopify order is. Reusing it means every screen that already understands
 * a held device understands this one, and `isShowroomEligible` excludes it
 * from the website count without a line of new code.
 *
 * `listedPlatforms` drops 'shopify' in the same write: the unit is no longer
 * live on the website, and leaving the flag would have the till warn about a
 * double sale that cannot happen.
 */
export function reservePatch(
  order: Pick<ShopifyOrder, "id" | "name">,
  item: Record<string, unknown>,
): Record<string, unknown> {
  const listed = Array.isArray(item.listedPlatforms) ? (item.listedPlatforms as string[]) : [];
  return {
    deviceStatus: "reserved",
    shopifyOrderId: order.id,
    shopifyOrderName: order.name,
    listedPlatforms: listed.filter(p => p !== "shopify"),
  };
}

/**
 * IT IS SOLD, and the unit says so in the shop's own vocabulary.
 *
 * The same fields a counter sale writes (hooks/useCheckout.ts), so the
 * device reads identically in reports, in the customer's history and in the
 * year-end export whether it went over the counter or through the website.
 * `platformName` is what tells those reports it was the website.
 */
export function soldPatch(
  order: ShopifyOrder,
  line: OrderLine,
  opts: { soldDate: string; unitTax: number; transactionId: string },
): Record<string, unknown> {
  return {
    deviceStatus: "sold",
    soldDate: opts.soldDate,
    soldTo: order.customerName,
    salePrice: line.price,
    platformName: "Shopify",
    taxCollected: Math.round(opts.unitTax * 100) / 100,
    transactionId: opts.transactionId,
    customerName: order.customerName,
    customerPhone: order.customerPhone ?? "",
    shopifyOrderId: order.id,
    shopifyOrderName: order.name,
    listedPlatforms: [],
  };
}

/**
 * LET IT GO — the cancellation of a reservation that never became a sale.
 *
 * Back to `ready` with the order fields cleared, and NOT back onto
 * `listedPlatforms`: the sync trigger owns that flag and will re-add it on
 * the recount this release causes. Writing it here would be two writers for
 * one field, and the one that lost would be the one telling the truth.
 */
export function releasePatch(): Record<string, unknown> {
  return {
    deviceStatus: "ready",
    shopifyOrderId: "",
    shopifyOrderName: "",
  };
}

/**
 * A CANCELLATION AFTER PAYMENT IS A RETURN, and it is written the way the
 * till writes one.
 *
 * These are services/firestoreDb.ts's `returnSale` device fields, verbatim:
 * sale date, buyer, price and transaction link cleared, the device back to
 * `ready`. Not re-derived and not improved on — a Shopify refund and a
 * counter refund must leave a device in the same state, or the two reverse
 * differently and only one of them matches what the reports expect.
 *
 * `shopifyOrderPolicy.test.ts` asserts these keys against that function's
 * source, so the two cannot drift apart silently.
 */
export function reversePatch(): Record<string, unknown> {
  return {
    soldDate: "",
    soldTo: "",
    salePrice: 0,
    deviceStatus: "ready",
    transactionId: "",
    shopifyOrderId: "",
    shopifyOrderName: "",
  };
}

/** The transaction's status patch, matching `returnSale`'s own. */
export function reverseTransactionPatch(now: number, refundAmount: number): Record<string, unknown> {
  return {
    status: "returned",
    returnedAt: now,
    returnedBy: "shopify",
    returnedByEmail: "",
    refundAmount: Math.round(refundAmount * 100) / 100,
  };
}

/* ---------------- The sales transaction ---------------- */

export interface Allocation {
  /** The inventory document, as read. */
  item: Record<string, unknown>;
  line: OrderLine;
}

/**
 * The id of the sale a Shopify order becomes. DERIVED, never random.
 *
 * Writing the same id twice overwrites rather than duplicating, so a webhook
 * that somehow slips past the id ledger still cannot produce two sales for
 * one order — the belt to the ledger's braces, and the reason the money side
 * of this is safe even if the bookkeeping side is not.
 */
export const shopifyTransactionId = (orderId: string): string => `shopify-${orderId}`;

/**
 * ONE SALE PER ORDER, in the shape the till writes.
 *
 * Built to match hooks/useCheckout.ts exactly — the same subtotal, the same
 * `totalCost = purchase + repair`, the same
 * `netProfit = subtotal − totalCost − platformFee − shipping`. A Shopify sale
 * that computed profit its own way would quietly disagree with every other
 * row in the P&L, and the disagreement would look like a business result
 * rather than a bug.
 *
 * WHAT IS DELIBERATELY ABSENT:
 *
 *   • `paymentMethod`. Shopify took the money through whatever gateway the
 *     customer chose; "card" would be a guess and the field is optional
 *     precisely so a sale with no known method reads as having none.
 *   • `shippingCost`. Shopify knows what it CHARGED the customer for
 *     postage, which is revenue. What this field means is what the box cost
 *     the shop, which nobody has told us. Zero is the honest answer.
 */
export function buildShopifyTransaction(
  order: ShopifyOrder,
  allocations: Allocation[],
  opts: { soldDate: string; now: number },
): Record<string, unknown> {
  const subtotal = allocations.reduce((s, a) => s + a.line.price, 0);
  const purchaseCost = allocations.reduce((s, a) => s + money(a.item.purchaseCost), 0);
  const repairCost = allocations.reduce((s, a) => s + money(a.item.repairCost), 0);
  const totalCost = purchaseCost + repairCost;
  const tax = order.totalTax;
  const platformFee = order.platformFee;

  const r2 = (n: number) => Math.round(n * 100) / 100;

  return {
    id: shopifyTransactionId(order.id),
    date: opts.soldDate,
    createdAt: Date.parse(order.createdAt) || opts.now,
    customerName: order.customerName,
    ...(order.customerPhone ? { customerPhone: order.customerPhone } : {}),
    ...(order.customerEmail ? { customerEmail: order.customerEmail } : {}),
    platformName: "Shopify",
    subtotal: r2(subtotal),
    tax: r2(tax),
    platformFee: r2(platformFee),
    purchaseCost: r2(purchaseCost),
    repairCost: r2(repairCost),
    totalCost: r2(totalCost),
    totalPaid: r2(subtotal + tax),
    netProfit: r2(subtotal - totalCost - platformFee),
    status: "completed",
    notes: `Shopify order ${order.name}`,
    lines: allocations.map(a => ({
      inventoryId: str(a.item.id),
      kind: "device",
      name: str(a.item.item) || a.line.title,
      sku: str(a.item.sku),
      quantity: 1,
      unitPrice: a.line.price,
      deviceType: str(a.item.deviceType) || undefined,
    })),
  };
}

/* ---------------- The alert ---------------- */

/**
 * NOTHING LEFT TO SHIP, and the owner has to know within the minute.
 *
 * This is the race the whole design accepts rather than prevents: a customer
 * buys the last iPhone 13 online while somebody at the counter is ringing up
 * the same handset. One of them is going to be disappointed and no amount of
 * code decides which — but somebody has to be TOLD, today, so they can
 * refund or offer the one that came in yesterday.
 *
 * A DOCUMENT RATHER THAN A THROWN ERROR. A throw is a 500, a 500 is a
 * Shopify retry, and the retry finds the shelf just as empty. The webhook
 * returns 200 and the shop finds out through the notification bell.
 *
 * The id is derived from the order and the line, so a retry writes the same
 * alert rather than a second one.
 */
export function unfulfillableAlert(
  order: Pick<ShopifyOrder, "id" | "name">,
  line: OrderLine,
  opts: { now: number; shortBy: number },
): Record<string, unknown> {
  return {
    id: `shopify-unfulfillable-${order.id}-${line.id}`,
    orderId: order.id,
    orderName: order.name,
    description: line.title || line.sku || "an item",
    sku: line.sku,
    shortBy: opts.shortBy,
    quantity: line.quantity,
    createdAt: opts.now,
  };
}

/* ---------------- The audit trail ---------------- */

export type ShopifyAuditAction =
  | "shopify.order.reserve"
  | "shopify.order.sold"
  | "shopify.order.release"
  | "shopify.order.reverse"
  | "shopify.order.unfulfillable";

/**
 * EVERY STATE CHANGE, in the same append-only collection the app's own
 * audit() writes to.
 *
 * The actor is the string "shopify" rather than a uid, because there is no
 * person: that is the fact worth recording. Shaped like
 * staffUserPolicy.ts's `buildCreateAuditEntry` so one reader renders both.
 */
export function shopifyAuditEntry(params: {
  id: string;
  now: number;
  action: ShopifyAuditAction;
  entityId: string;
  orderName: string;
  after?: Record<string, unknown>;
}): Record<string, unknown> {
  return {
    id: params.id,
    ts: params.now,
    userId: "shopify",
    userEmail: "",
    action: params.action,
    entityType: "inventory",
    entityId: params.entityId,
    after: { shopifyOrderName: params.orderName, ...(params.after ?? {}) },
  };
}

/* ---------------- Idempotency ---------------- */

/**
 * The document that says "this delivery has been dealt with".
 *
 * Shopify retries a webhook it did not get a 2xx for, and it also
 * occasionally delivers one twice having got a 2xx it did not hear. Both
 * arrive with the SAME `X-Shopify-Webhook-Id`, which is why that header is
 * the key rather than the order id: two genuinely different events about one
 * order (create, then paid) must both be processed.
 */
export const webhookDocId = (id: unknown): string =>
  String(id ?? "").trim().replace(/[^A-Za-z0-9_-]/g, "-").slice(0, 200);

export const webhookRecord = (params: {
  id: string; topic: string; orderId: string; now: number; outcome: string;
}): Record<string, unknown> => ({
  id: params.id,
  topic: params.topic,
  orderId: params.orderId,
  receivedAt: params.now,
  outcome: params.outcome,
});
