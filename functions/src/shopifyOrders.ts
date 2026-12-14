import { onRequest, onCall, HttpsError, CallableRequest } from "firebase-functions/v2/https";
import { defineSecret, defineString } from "firebase-functions/params";
import * as admin from "firebase-admin";
import { groupKey, variantSku } from "./shopifyPolicy";
import { callShopify } from "./shopifySync";
import {
  Allocation, OrderLine, ShopifyOrder, WEBHOOK_TOPICS, WebhookTopic,
  buildShopifyTransaction, candidatesFor, fifoPick, isWebhookTopic, orderDateISO,
  parseOrder, releasePatch, reservePatch, reverseTransactionPatch, reversePatch,
  shopifyAuditEntry, shopifyTransactionId, soldPatch, topicEnum, unfulfillableAlert,
  verifyShopifyHmac, webhookDocId, webhookRecord,
} from "./shopifyOrderPolicy";

/**
 * SHOPIFY ORDERS COME BACK INTO THE DASHBOARD.
 *
 * This is the other half of shopifySync.ts, and it is the half that makes
 * publishing a product safe. Until it existed the integration was one-way: a
 * website sale was invisible here, the next inventory write recomputed an
 * absolute count, and the sold handset went back on sale. Shopify sales also
 * never reached `salesTransactions`, so the P&L, the sales-tax figure and
 * the year-end export were all short by whatever the website took.
 *
 * WHAT ARRIVES AND WHAT IT DOES:
 *
 *   orders/create     → reserve N specific handsets, oldest first.
 *   orders/paid       → mark them sold and write ONE sales transaction.
 *   orders/cancelled  → release them, or reverse the sale if it was paid.
 *
 * WHY EACH SAFEGUARD IS WHERE IT IS. Wrong allocation or double processing
 * corrupts stock and money, which is the worst failure this app has, so:
 *
 *   • the HMAC is verified against the RAW body BEFORE anything is parsed,
 *     so an unsigned request never reaches a write;
 *   • the webhook id is recorded, because Shopify retries and a retry that
 *     reserved a second phone would be worse than one that did nothing;
 *   • allocation happens inside a Firestore TRANSACTION, so two orders for
 *     the last unit cannot both win;
 *   • a line with nothing available writes an ALERT and returns 200. A throw
 *     is a non-2xx, a non-2xx is a retry, and a retry will not conjure a
 *     handset that was sold at the counter ninety seconds ago.
 *
 * THE FIRST HTTPS FUNCTION IN THIS CODEBASE. Everything else here is a
 * callable or a trigger; a webhook receiver cannot be either, because
 * Shopify posts a signed body to a plain URL.
 */

/* ---------------- Config ---------------- */

/**
 * The app's client secret — the SAME value the sync uses for the client
 * credentials grant, and the key Shopify signs webhook bodies with. One
 * secret, two jobs, because that is how Shopify's app model works: the
 * shared secret mints tokens and signs deliveries.
 */
const SHOPIFY_CLIENT_SECRET = defineSecret("SHOPIFY_CLIENT_SECRET");
const SHOPIFY_ADMIN_TOKEN = defineSecret("SHOPIFY_ADMIN_TOKEN");

/**
 * WHICH WORKSPACE THESE ORDERS BELONG TO.
 *
 * A webhook carries no Firebase identity at all — it is a signed POST from
 * Shopify and nothing more — so there is nothing in the request to resolve a
 * workspace from. One store, one workspace, set in config: an endpoint that
 * guessed the workspace would be an endpoint that could be made to write
 * into somebody else's.
 */
const SHOPIFY_WORKSPACE_ID = defineString("SHOPIFY_WORKSPACE_ID", { default: "" });
const SHOPIFY_STORE_DOMAIN = defineString("SHOPIFY_STORE_DOMAIN", { default: "" });

/**
 * READ, BUT DELIBERATELY NOT A GATE ON THIS ENDPOINT.
 *
 * `SHOPIFY_SYNC` stops stock going OUT. Turning it off does not take the
 * products down — they stay live on the website, buyable — so an order
 * webhook that honoured the same switch would turn "stop pushing stock" into
 * "stop recording website sales", which is the oversell it exists to
 * prevent, arrived at by pulling the emergency brake.
 *
 * So the kill switch stops the sync; unregistering the webhooks (or
 * unpublishing the products) is how you stop the orders. The value is shown
 * on the registration result purely so the owner can see both states at
 * once.
 */
const SHOPIFY_SYNC = defineString("SHOPIFY_SYNC", { default: "off" });

const REGION = "us-central1";

/**
 * The Firestore handle, as an argument rather than a global reach.
 *
 * Same reasoning as shopifySync.ts: the two things this file does that a
 * test cannot have — an HTTP request and a database — are both passed in, so
 * the tests exercise the real control flow (which writes happen, in what
 * order, and which do NOT) instead of a structural impression of it. The
 * default is the real one, so nothing in production says anything.
 */
export type Db = admin.firestore.Firestore;
const db = (): Db => admin.firestore();

/* ---------------- The endpoint ---------------- */

/**
 * `orders/create`, `orders/paid` and `orders/cancelled`, from Shopify.
 *
 * ALWAYS 200 ONCE THE SIGNATURE CHECKS OUT, short of a genuine database
 * failure. Shopify retries a non-2xx for days, and almost nothing that can
 * go wrong here is fixed by being asked again: a line we cannot fill is an
 * alert, an unknown variant is a log line, an already-processed delivery is
 * a no-op. 401 is reserved for "this did not come from Shopify", which no
 * retry will change either but which must never look like success.
 */
export const shopifyOrdersWebhook = onRequest(
  { region: REGION, secrets: [SHOPIFY_CLIENT_SECRET, SHOPIFY_ADMIN_TOKEN], maxInstances: 5 },
  async (req, res): Promise<void> => {
    if (req.method !== "POST") { res.status(405).send("POST only."); return; }

    // THE SIGNATURE FIRST, AGAINST THE RAW BYTES, before a single field of
    // the body is read. `req.rawBody` is what Shopify signed; the parsed
    // `req.body` re-serialised would differ in key order and number
    // formatting and would never match.
    const secret = SHOPIFY_CLIENT_SECRET.value().trim();
    if (!verifyShopifyHmac(req.rawBody, req.get("X-Shopify-Hmac-Sha256"), secret)) {
      res.status(401).send("Bad signature.");
      return;
    }

    const topic = String(req.get("X-Shopify-Topic") ?? "").trim().toLowerCase();
    if (!isWebhookTopic(topic)) { res.status(200).send("Ignored."); return; }

    const ws = SHOPIFY_WORKSPACE_ID.value().trim();
    if (!ws) {
      // Signed, genuine, and we have nowhere to put it. A 500 would have
      // Shopify retry for days against a configuration problem only a human
      // can fix, so this is logged loudly and accepted.
      console.error(JSON.stringify({ msg: "shopify_webhook_no_workspace", topic }));
      res.status(200).send("Not configured.");
      return;
    }

    const order = parseOrder(req.body);
    if (!order) { res.status(200).send("No order."); return; }

    const deliveryId = webhookDocId(req.get("X-Shopify-Webhook-Id")) || `${topic}-${order.id}`;
    try {
      res.status(200).send(await handleDelivery(ws, topic, order, deliveryId));
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      console.error(JSON.stringify({ msg: "shopify_webhook_failed", topic, orderId: order.id, message }));
      await recordError(ws, message);
      res.status(500).send("Failed.");
    }
  }
);

/**
 * ONE DELIVERY, PROCESSED AT MOST ONCE.
 *
 * Shopify retries a webhook it did not get a 2xx for, and occasionally
 * re-sends one it did. Both carry the SAME `X-Shopify-Webhook-Id`, and a
 * retry that reserved a second handset would be worse than one that did
 * nothing — so the id is claimed before any work starts.
 *
 * `create` RATHER THAN A READ-THEN-WRITE, and the difference matters: a read
 * followed by a write is two steps with a gap in the middle, and two
 * concurrent deliveries of the same retry would both find nothing and both
 * proceed. `create` fails outright if the document exists, so exactly one
 * caller wins.
 *
 * THE ENTRY IS REMOVED IF THE WORK THROWS, so the retry Shopify is about to
 * send can actually do it. Keeping it would turn one transient Firestore
 * failure into an order that is silently never processed — the oversell
 * again, by a different road.
 *
 * Exported with its database as an argument for the same reason
 * `processOrder` is: this is the guarantee the integration's safety rests
 * on, and a guarantee no test can reach is a hope.
 */
export async function handleDelivery(
  ws: string, topic: WebhookTopic, order: ShopifyOrder, deliveryId: string,
  opts: { db?: Db } = {},
): Promise<string> {
  const store = opts.db ?? db();
  const ledger = store.doc(`user_data/${ws}/shopifyWebhooks/${deliveryId}`);
  try {
    await ledger.create(webhookRecord({
      id: deliveryId, topic, orderId: order.id, now: Date.now(), outcome: "started",
    }));
  } catch {
    return "already processed";
  }

  let outcome: string;
  try {
    outcome = await processOrder(ws, topic, order, { db: store });
  } catch (e) {
    await ledger.delete().catch(() => { /* best effort */ });
    throw e;
  }
  await ledger.set({ outcome, finishedAt: Date.now() }, { merge: true }).catch(() => {});
  return outcome;
}

/**
 * THE WHOLE OF WHAT A VERIFIED DELIVERY DOES.
 *
 * Exported and taking its database as an argument so the tests can drive it
 * directly — everything above this line is HTTP plumbing and signature
 * checking, which is tested separately in shopifyOrderPolicy.test.ts.
 */
export async function processOrder(
  ws: string, topic: WebhookTopic, order: ShopifyOrder, opts: { db?: Db } = {},
): Promise<string> {
  const store = opts.db ?? db();
  if (topic === "orders/create") return reserveForOrder(store, ws, order);
  if (topic === "orders/paid") return markOrderPaid(store, ws, order);
  return cancelOrder(store, ws, order);
}

/* ---------------- Finding the shelf group a line sold ---------------- */

interface VariantRef { groupKey: string; brandHint: string }

/**
 * Which shelf group did this order line sell?
 *
 * By VARIANT ID first — the document shopifySync.ts writes the moment it
 * pushes a product, keyed by the numeric id a webhook actually carries.
 *
 * BY SKU AS A FALLBACK, and it earns its place: if somebody deletes and
 * re-creates the product in Shopify by hand, every variant id changes and
 * the lookup documents point at ids that no longer exist. The SKU is
 * derived from the group key (`variantSku`) and survives that, so the thread
 * between an order line and a shelf group is not a single point of failure.
 */
async function variantRef(store: Db, ws: string, line: OrderLine): Promise<VariantRef | undefined> {
  const read = (data: Record<string, unknown> | undefined): VariantRef | undefined => {
    const key = String(data?.groupKey ?? "");
    return key ? { groupKey: key, brandHint: String(data?.brandHint ?? "") } : undefined;
  };

  if (line.variantId) {
    const snap = await store.doc(`user_data/${ws}/shopifyVariants/${line.variantId}`).get();
    const hit = read(snap.data() as Record<string, unknown> | undefined);
    if (hit) return hit;
  }
  if (line.sku) {
    const q = await store.collection(`user_data/${ws}/shopifyVariants`)
      .where("sku", "==", line.sku).limit(1).get();
    const hit = read(q.docs[0]?.data() as Record<string, unknown> | undefined);
    if (hit) return hit;
  }
  return undefined;
}

/**
 * The units that could answer for one line.
 *
 * Narrowed on the raw brand — one equality on one indexed field, the same
 * trade shopifySync.ts makes and for the same reason — then matched on the
 * full group key in memory. Without a brand to narrow on it falls back to
 * the whole collection, which is correct but expensive; that only happens
 * for a lookup document written before `brandHint` existed.
 */
async function groupMembers(store: Db, ws: string, ref: VariantRef): Promise<Record<string, unknown>[]> {
  const col = store.collection(`user_data/${ws}/inventory`);
  const q = ref.brandHint ? col.where("brand", "==", ref.brandHint) : col;
  const snap = await q.get();
  return snap.docs.map(d => ({ id: d.id, ...d.data() } as Record<string, unknown>));
}

/* ---------------- orders/create: reserve ---------------- */

/**
 * HOLD A SPECIFIC HANDSET FOR THIS ORDER.
 *
 * ONE TRANSACTION PER LINE, not one for the whole order. Two reasons: a
 * Firestore transaction is bounded, and more importantly a line we cannot
 * fill must not roll back the lines we can. A customer who ordered a phone
 * and a tablet and whose tablet is gone should still have their phone held.
 *
 * The transaction re-reads every candidate by id before writing. The query
 * outside it is just a shortlist: between the query and the commit a
 * colleague may have sold one at the counter, and the re-read inside the
 * transaction is what sees that — and what makes two concurrent orders for
 * the last unit end with one reservation and one alert rather than two
 * reservations.
 */
async function reserveForOrder(store: Db, ws: string, order: ShopifyOrder): Promise<string> {
  let reserved = 0;
  let short = 0;

  for (const line of order.lines) {
    const ref = await variantRef(store, ws, line);
    if (!ref) {
      // Not one of ours — the owner lists other things on the same store.
      console.info(JSON.stringify({ msg: "shopify_line_not_ours", sku: line.sku, variantId: line.variantId }));
      continue;
    }
    const shortlist = await groupMembers(store, ws, ref);
    const picked = await store.runTransaction(async tx => {
      const ids = candidatesFor(shortlist, ref.groupKey).map(i => String(i.id));
      if (!ids.length) return [] as Record<string, unknown>[];

      // ALL READS BEFORE ANY WRITE — Firestore's rule, not a style choice.
      const refs = ids.map(id => store.doc(`user_data/${ws}/inventory/${id}`));
      const snaps = await tx.getAll(...refs);
      const fresh = snaps
        .filter(s => s.exists)
        .map(s => ({ id: s.id, ...s.data() } as Record<string, unknown>));

      const take = fifoPick(candidatesFor(fresh, ref.groupKey), line.quantity);
      for (const item of take) {
        tx.set(store.doc(`user_data/${ws}/inventory/${String(item.id)}`),
          reservePatch(order, item), { merge: true });
      }
      return take;
    });

    reserved += picked.length;
    for (const item of picked) {
      await writeAudit(store, ws, {
        action: "shopify.order.reserve",
        entityId: String(item.id),
        orderName: order.name,
        after: { deviceStatus: "reserved", sku: String(item.sku ?? "") },
      });
    }

    const missing = line.quantity - picked.length;
    if (missing > 0) {
      short += missing;
      await raiseUnfulfillable(store, ws, order, line, missing);
    }
  }

  return `reserved ${reserved}${short ? `, short ${short}` : ""}`;
}

/**
 * NOTHING LEFT TO SHIP — a warning, not a crash.
 *
 * Written to its own collection rather than thrown, because the only useful
 * response is a person refunding or substituting, and the only way to reach
 * that person is the notification bell they already watch. The alert's id is
 * derived from the order and line, so a retry rewrites it rather than
 * stacking a second copy.
 */
async function raiseUnfulfillable(
  store: Db, ws: string, order: ShopifyOrder, line: OrderLine, shortBy: number,
): Promise<void> {
  const alert = unfulfillableAlert(order, line, { now: Date.now(), shortBy });
  await store.doc(`user_data/${ws}/shopifyOrderAlerts/${String(alert.id)}`).set(alert, { merge: true });
  await writeAudit(store, ws, {
    action: "shopify.order.unfulfillable",
    entityId: String(alert.id),
    orderName: order.name,
    after: { shortBy, sku: line.sku },
  });
}

/* ---------------- orders/paid: sell ---------------- */

/**
 * THE MONEY SIDE. The reserved units become sold and ONE sales transaction
 * is written for the order.
 *
 * The units are found by `shopifyOrderId`, which `orders/create` stamped —
 * not by re-running allocation. Re-allocating here would be a second chance
 * to pick a different handset, and the one the customer was promised is the
 * one that was held.
 *
 * WHEN `orders/paid` ARRIVES WITH NOTHING RESERVED, which happens when the
 * store takes payment at checkout and both webhooks land together, the
 * reservation is run first. The id ledger makes that safe: this is a
 * different delivery id, so it is a different piece of work.
 */
async function markOrderPaid(store: Db, ws: string, order: ShopifyOrder): Promise<string> {
  let held = await reservedUnits(store, ws, order.id);
  if (!held.length) {
    await reserveForOrder(store, ws, order);
    held = await reservedUnits(store, ws, order.id);
  }
  if (!held.length) return "nothing allocated";

  const soldDate = orderDateISO(order, Date.now());
  const transactionId = shopifyTransactionId(order.id);

  // Pair each held unit with the line it answers for, so the sale price on
  // the device is the price the customer actually paid for THAT line.
  const allocations: Allocation[] = [];
  const remaining = new Map(order.lines.map(l => [l.id, l.quantity]));
  for (const item of held) {
    const line = order.lines.find(l => (remaining.get(l.id) ?? 0) > 0 && lineMatches(l, item))
      ?? order.lines.find(l => (remaining.get(l.id) ?? 0) > 0);
    if (!line) continue;
    remaining.set(line.id, (remaining.get(line.id) ?? 1) - 1);
    allocations.push({ item, line });
  }
  if (!allocations.length) return "nothing allocated";

  const transaction = buildShopifyTransaction(order, allocations, { soldDate, now: Date.now() });

  // THE TAX, SPLIT BY WHAT EACH UNIT COST rather than evenly. A $200 phone
  // and an $800 phone in one order did not attract the same tax, and the
  // per-device figure feeds the remittance report.
  const subtotal = allocations.reduce((s, a) => s + a.line.price, 0);

  const batch = store.batch();
  for (const a of allocations) {
    const unitTax = subtotal > 0 ? (order.totalTax * a.line.price) / subtotal : 0;
    batch.set(store.doc(`user_data/${ws}/inventory/${String(a.item.id)}`),
      soldPatch(order, a.line, { soldDate, unitTax, transactionId }), { merge: true });
  }
  // ONE transaction document, with a DERIVED id — written twice it overwrites
  // rather than duplicating, which is the belt to the ledger's braces.
  batch.set(store.doc(`user_data/${ws}/salesTransactions/${transactionId}`), transaction);
  await batch.commit();

  for (const a of allocations) {
    await writeAudit(store, ws, {
      action: "shopify.order.sold",
      entityId: String(a.item.id),
      orderName: order.name,
      after: { salePrice: a.line.price, transactionId },
    });
  }
  return `sold ${allocations.length}`;
}

/**
 * Does this held unit answer for this line?
 *
 * Through `variantSku` rather than a second copy of the rule: the SKU on the
 * order line was produced by that function on the way out, so the only
 * honest way to recognise it on the way back in is to call it again.
 * Returns false when either side is unknown, and the caller then falls back
 * to the first line with quantity left — a one-line order, which is almost
 * all of them, pairs correctly either way.
 */
function lineMatches(line: OrderLine, item: Record<string, unknown>): boolean {
  const key = groupKey(item);
  if (!key || !line.sku) return false;
  return variantSku(key) === line.sku;
}

async function reservedUnits(store: Db, ws: string, orderId: string): Promise<Record<string, unknown>[]> {
  const snap = await store.collection(`user_data/${ws}/inventory`)
    .where("shopifyOrderId", "==", orderId).get();
  return snap.docs.map(d => ({ id: d.id, ...d.data() } as Record<string, unknown>));
}

/* ---------------- orders/cancelled: release or reverse ---------------- */

/**
 * THE ORDER IS OFF.
 *
 * A unit that was only RESERVED goes straight back to `ready`, the order
 * fields are cleared, and the sync trigger relists it on the next recount.
 *
 * A unit that was already SOLD is a different thing: money changed hands and
 * a sales transaction exists. That is reversed THE WAY A COUNTER RETURN IS
 * REVERSED — the same device fields, the same `status: 'returned'` stamp
 * with `returnedAt`/`refundAmount` — rather than through a second, parallel
 * reversal path of this integration's own. Two ways to undo a sale is two
 * ways for the reports to disagree.
 */
async function cancelOrder(store: Db, ws: string, order: ShopifyOrder): Promise<string> {
  const held = await reservedUnits(store, ws, order.id);
  if (!held.length) return "nothing to release";

  const sold = held.filter(i => String(i.deviceStatus) === "sold" || String(i.soldDate ?? ""));
  const reserved = held.filter(i => !sold.includes(i));

  const batch = store.batch();
  for (const item of reserved) {
    batch.set(store.doc(`user_data/${ws}/inventory/${String(item.id)}`), releasePatch(), { merge: true });
  }
  for (const item of sold) {
    batch.set(store.doc(`user_data/${ws}/inventory/${String(item.id)}`), reversePatch(), { merge: true });
  }
  if (sold.length) {
    const txId = shopifyTransactionId(order.id);
    const snap = await store.doc(`user_data/${ws}/salesTransactions/${txId}`).get();
    const paid = Number((snap.data() as Record<string, unknown> | undefined)?.totalPaid ?? 0);
    batch.set(store.doc(`user_data/${ws}/salesTransactions/${txId}`),
      reverseTransactionPatch(Date.now(), paid), { merge: true });
  }
  await batch.commit();

  for (const item of reserved) {
    await writeAudit(store, ws, {
      action: "shopify.order.release", entityId: String(item.id), orderName: order.name,
      after: { deviceStatus: "ready" },
    });
  }
  for (const item of sold) {
    await writeAudit(store, ws, {
      action: "shopify.order.reverse", entityId: String(item.id), orderName: order.name,
      after: { deviceStatus: "ready", reversed: true },
    });
  }

  // The order's alert, if it raised one, is moot now.
  const alerts = await store.collection(`user_data/${ws}/shopifyOrderAlerts`)
    .where("orderId", "==", order.id).get();
  for (const doc of alerts.docs) {
    await doc.ref.set({ resolvedAt: Date.now() }, { merge: true }).catch(() => {});
  }

  return `released ${reserved.length}, reversed ${sold.length}`;
}

/* ---------------- Bookkeeping ---------------- */

async function writeAudit(store: Db, ws: string, params: {
  action: Parameters<typeof shopifyAuditEntry>[0]["action"];
  entityId: string; orderName: string; after?: Record<string, unknown>;
}): Promise<void> {
  const entry = shopifyAuditEntry({
    id: store.collection("_ids").doc().id,
    now: Date.now(),
    action: params.action,
    entityId: params.entityId,
    orderName: params.orderName,
    after: params.after,
  });
  // Best effort: an audit write failing must not undo a stock change that
  // already committed, and the alternative — rolling the stock back — would
  // leave Shopify and the shelf disagreeing to protect a log line.
  await store.doc(`user_data/${ws}/auditLogs/${String(entry.id)}`).set(entry).catch(() => {});
}

async function recordError(ws: string, message: string): Promise<void> {
  await db().doc(`user_data/${ws}/meta/shopify`).set({
    lastOrderError: message.slice(0, 500),
    lastOrderErrorAt: Date.now(),
  }, { merge: true }).catch(() => {});
}

/* ---------------- Registering the subscriptions ---------------- */

const WEBHOOK_CREATE = `#graphql
  mutation RegisterWebhook($topic: WebhookSubscriptionTopic!, $subscription: WebhookSubscriptionInput!) {
    webhookSubscriptionCreate(topic: $topic, webhookSubscription: $subscription) {
      webhookSubscription { id topic }
      userErrors { field message }
    }
  }`;

const WEBHOOKS_LIST = `#graphql
  query ExistingWebhooks {
    webhookSubscriptions(first: 100) {
      nodes { id topic endpoint { ... on WebhookHttpEndpoint { callbackUrl } } }
    }
  }`;

/**
 * "Register the Shopify webhooks" — owner-only, from Settings → Integrations.
 *
 * WHY THE MUTATION AND NOT THE APP CONFIG FILE, because Shopify's own
 * documentation offers both and the choice is not obvious. The TOML
 * (`[[webhooks.subscriptions]]`) route creates APP-WIDE subscriptions,
 * applied to every shop the app is installed on, and it is managed by the
 * Shopify CLI deploying an app's configuration. This is not a distributed
 * app and there is no CLI in this deploy pipeline: it is one shop, one
 * endpoint. For that, Shopify's documentation is explicit — "shop-specific
 * subscriptions by Shopify's GraphQL Admin API ... use the
 * webhookSubscriptionCreate mutation" — which is what this does, from a
 * button, with no extra toolchain for the owner to install.
 *
 * IDEMPOTENT: the existing subscriptions are read first and a topic already
 * pointing at this endpoint is left alone, so pressing the button twice does
 * not produce two deliveries of every order.
 */
export const shopifyRegisterWebhooks = onCall(
  { region: REGION, secrets: [SHOPIFY_CLIENT_SECRET, SHOPIFY_ADMIN_TOKEN], timeoutSeconds: 120 },
  async (request: CallableRequest<unknown>) => {
    const uid = request.auth?.uid;
    if (!uid) throw new HttpsError("unauthenticated", "Sign in first.");

    const userSnap = await db().doc(`users/${uid}`).get();
    const user = userSnap.data() as Record<string, unknown> | undefined;
    const ws = String(user?.workspaceId ?? "");
    if (!ws || user?.disabled === true) throw new HttpsError("permission-denied", "Not allowed.");
    if (user?.role !== "owner") {
      throw new HttpsError("permission-denied", "Only the owner can register Shopify webhooks.");
    }
    if (ws !== SHOPIFY_WORKSPACE_ID.value().trim()) {
      throw new HttpsError("failed-precondition",
        "SHOPIFY_WORKSPACE_ID is not set to this workspace, so orders would arrive with nowhere to go.");
    }

    const callbackUrl = webhookUrl();
    if (!callbackUrl) {
      throw new HttpsError("failed-precondition",
        "SHOPIFY_WEBHOOK_URL is not set. Deploy the functions, then set it to the shopifyOrdersWebhook URL.");
    }

    const existing = await callShopify(WEBHOOKS_LIST, {});
    const already = new Set(
      (((existing.data?.webhookSubscriptions as Record<string, any>)?.nodes ?? []) as Record<string, any>[])
        .filter(n => String(n?.endpoint?.callbackUrl ?? "") === callbackUrl)
        .map(n => String(n?.topic ?? "")),
    );

    const registered: string[] = [];
    const skipped: string[] = [];
    for (const topic of WEBHOOK_TOPICS) {
      const enumName = topicEnum(topic);
      if (already.has(enumName)) { skipped.push(topic); continue; }
      const body = await callShopify(WEBHOOK_CREATE, {
        topic: enumName,
        subscription: { callbackUrl, format: "JSON" },
      });
      const result = (body.data?.webhookSubscriptionCreate ?? {}) as Record<string, any>;
      const errs = (result.userErrors ?? []) as { message?: string }[];
      if (errs.length) {
        throw new HttpsError("failed-precondition",
          `Shopify refused ${topic}: ${errs.map(e => e.message).join("; ")}`);
      }
      registered.push(topic);
    }

    await db().doc(`user_data/${ws}/meta/shopify`).set({
      webhooksRegisteredAt: Date.now(),
      webhookUrl: callbackUrl,
      webhookTopics: [...registered, ...skipped],
    }, { merge: true });

    return { registered, skipped, callbackUrl, store: SHOPIFY_STORE_DOMAIN.value().trim(), sync: SHOPIFY_SYNC.value() };
  }
);

/**
 * Where Shopify should post.
 *
 * Set explicitly rather than derived, because a Cloud Functions URL depends
 * on the project, the region and whether the function is behind a rewrite —
 * and a webhook registered against a guessed URL fails silently, which is
 * the one failure mode this integration cannot afford.
 */
const SHOPIFY_WEBHOOK_URL = defineString("SHOPIFY_WEBHOOK_URL", { default: "" });
const webhookUrl = (): string => {
  const url = SHOPIFY_WEBHOOK_URL.value().trim();
  return /^https:\/\//i.test(url) ? url : "";
};
