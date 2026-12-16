import { onDocumentWritten } from "firebase-functions/v2/firestore";
import { onCall, HttpsError, CallableRequest } from "firebase-functions/v2/https";
import { defineSecret, defineString } from "firebase-functions/params";
import * as admin from "firebase-admin";
import {
  GroupImage, SHOPIFY_API_VERSION, ShopifyProductPayload, ThrottleStatus,
  backoffMs, buildProductPayload, inventoryQuantitiesInput, isSyncable,
  inventoryIdempotencyKey, legacyHandles, payloadHash, productKey,
  productKeysToRecompute, shouldSkipSync, syncEnabled,
} from "./shopifyPolicy";

/**
 * ONE-WAY INVENTORY SYNC: FTT-DASHBOARD → SHOPIFY.
 *
 * The dashboard is the source of truth for stock. Listing phones on Shopify
 * by hand is double entry, and a unit sold at the counter or on Facebook
 * Marketplace stays live on the website until somebody remembers to take it
 * down — so it can sell twice.
 *
 * READ THIS BEFORE PUBLISHING ANYTHING. This file is the listing half. On
 * its own it is ONE-WAY: if a customer buys on the website, the dashboard
 * does not know, and the next inventory write recomputes an absolute count
 * that puts the sold unit back on sale. That is an oversell. Two things keep
 * it theoretical:
 *
 *   • products are CREATED AS DRAFT, so nothing is buyable until the owner
 *     deliberately publishes it;
 *   • SHOPIFY_SYNC defaults to "off".
 *
 * THE OTHER HALF IS shopifyOrders.ts, and it is what makes publishing safe:
 * an `orders/create` webhook reserves a SPECIFIC handset, `isShowroomEligible`
 * already excludes a reserved unit, and so the very next recount here tells
 * Shopify there is one fewer. It has to be REGISTERED (Settings →
 * Integrations) before any of that happens — a deployed function nobody told
 * Shopify about receives nothing. Until it is, treat a published product as a
 * decision to accept the risk.
 *
 * The decisions — grouping, pricing, what may leave the building — are in
 * shopifyPolicy.ts and tested there. This file is the part that cannot be:
 * Firestore reads, HTTP, and the bookkeeping that makes a retry safe.
 */

/* ---------------- Config ---------------- */

/**
 * The Admin API token, in Secret Manager and never shipped to a client:
 *   firebase functions:secrets:set SHOPIFY_ADMIN_TOKEN
 *
 * WHICH TOKEN, AND A WRINKLE WORTH KNOWING BEFORE YOU TRY. Shopify no longer
 * lets anyone create an "admin-created custom app", which is where
 * non-expiring Admin API tokens came from. So:
 *
 *   • an EXISTING legacy custom app still has one, it still does not expire,
 *     and this secret is all that is needed;
 *   • a NEW integration means an app in the Dev Dashboard and the client
 *     credentials grant, whose token EXPIRES IN 24 HOURS — a static secret
 *     would work for a day and then stop.
 *
 * Both are supported. Set the token if you have one; otherwise set the
 * client id and secret and a token is fetched and cached per instance. The
 * app needs `write_products` and `write_inventory` either way.
 */
const SHOPIFY_ADMIN_TOKEN = defineSecret("SHOPIFY_ADMIN_TOKEN");
const SHOPIFY_CLIENT_SECRET = defineSecret("SHOPIFY_CLIENT_SECRET");

/** "flipthattech.myshopify.com" — the store's permanent domain, not its vanity one. */
const SHOPIFY_STORE_DOMAIN = defineString("SHOPIFY_STORE_DOMAIN", { default: "" });
/** "gid://shopify/Location/123" — which location's stock these counts are. */
const SHOPIFY_LOCATION_ID = defineString("SHOPIFY_LOCATION_ID", { default: "" });
/** Only for the client-credentials path above. Not a secret; the secret is. */
const SHOPIFY_CLIENT_ID = defineString("SHOPIFY_CLIENT_ID", { default: "" });

/**
 * THE KILL SWITCH, and it is off until somebody turns it on.
 *
 * Config rather than a deploy: the thing most likely to be needed in a hurry
 * is stopping this, and "off" has to be reachable faster than a build.
 */
const SHOPIFY_SYNC = defineString("SHOPIFY_SYNC", { default: "off" });

const SECRETS = [SHOPIFY_ADMIN_TOKEN, SHOPIFY_CLIENT_SECRET];

/**
 * The same secrets, for a function in another file that calls the sync.
 *
 * A Cloud Function only receives a secret it declares, so a callable that
 * ends by re-running the sync has to declare these too — otherwise the
 * token lookup fails at the last step with nothing to say why.
 */
export const SHOPIFY_SECRETS = SECRETS;

/** The configured Shopify location, for callers in other files. */
export const shopifyLocationId = (): string => SHOPIFY_LOCATION_ID.value().trim();
const REGION = "us-central1";

/* ---------------- The Shopify client ---------------- */

export interface ShopifyResponse {
  data?: Record<string, unknown>;
  errors?: unknown;
  extensions?: { cost?: { actualQueryCost?: number; throttleStatus?: ThrottleStatus } };
}

/** Swappable so the tests can assert "no network call" without one. */
export type GraphqlFn = (query: string, variables: Record<string, unknown>) => Promise<ShopifyResponse>;

let cachedToken: { value: string; expiresAt: number } | undefined;

/**
 * A token, from whichever of the two paths is configured.
 *
 * Cached per instance and refreshed a minute early, because a client
 * credentials token lasts 24 hours and a cold instance asking for a fresh
 * one on every call would be a request Shopify counts and we do not need.
 */
async function accessToken(force = false): Promise<string> {
  if (force) cachedToken = undefined;
  const direct = SHOPIFY_ADMIN_TOKEN.value().trim();
  if (direct) return direct;

  const id = SHOPIFY_CLIENT_ID.value().trim();
  const secret = SHOPIFY_CLIENT_SECRET.value().trim();
  const domain = SHOPIFY_STORE_DOMAIN.value().trim();
  if (!id || !secret || !domain) {
    throw new Error("Shopify is not configured: set SHOPIFY_ADMIN_TOKEN, or SHOPIFY_CLIENT_ID + SHOPIFY_CLIENT_SECRET.");
  }
  if (cachedToken && cachedToken.expiresAt > Date.now() + 60_000) return cachedToken.value;

  const res = await fetch(`https://${domain}/admin/oauth/access_token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "client_credentials", client_id: id, client_secret: secret }),
  });
  const body = (await res.json().catch(() => ({}))) as { access_token?: string; expires_in?: number };
  if (!res.ok || !body.access_token) throw new Error(`Shopify token request failed (${res.status}).`);
  cachedToken = {
    value: body.access_token,
    expiresAt: Date.now() + (Number(body.expires_in) || 3600) * 1000,
  };
  return cachedToken.value;
}

/** Everything one GraphQL call needs that a test cannot have. */
export interface ShopifyTransport {
  domain: string;
  /** `force` asks for a brand new token rather than the cached one. */
  getToken: (force?: boolean) => Promise<string>;
  fetchFn?: typeof fetch;
  sleepFn?: (ms: number) => Promise<void>;
}

/**
 * One GraphQL call, with the throttle respected and an expired token
 * recovered from.
 *
 * A 200 OK can still be a failure here — the GraphQL Admin API reports
 * errors in the body — so the status code is not the check. THROTTLED comes
 * back that way too, which is why the retry reads the bucket rather than a
 * Retry-After header.
 *
 * THE 401, AND WHY IT GETS ITS OWN BRANCH. A client credentials token lasts
 * 24 hours and is cached per instance; a token is also revocable, and the
 * cache is refreshed a minute early against a clock that is not Shopify's.
 * So the instance CAN end up holding a token Shopify has stopped accepting —
 * and the old code threw on any non-OK status, which meant every sync from
 * that instance failed until it was recycled. Nothing in the product said
 * why; the panel just showed "Shopify responded 401" for hours.
 *
 * So: clear the cache, fetch a fresh token, try once more. ONCE, and only
 * once — a second 401 is not a stale token, it is wrong credentials or a
 * revoked app, and retrying that is a loop that hammers Shopify while
 * reporting nothing useful.
 */
export async function shopifyRequest(
  query: string,
  variables: Record<string, unknown>,
  transport: ShopifyTransport,
): Promise<ShopifyResponse> {
  const { domain } = transport;
  if (!domain) throw new Error("SHOPIFY_STORE_DOMAIN is not set.");
  const doFetch = transport.fetchFn ?? fetch;
  const nap = transport.sleepFn ?? sleep;

  let refreshed = false;
  let force = false;
  for (let attempt = 0; attempt < 4; attempt++) {
    // `force` is only ever true on the one attempt that follows a 401, so a
    // throttle retry reuses the token it already has.
    const token = await transport.getToken(force);
    force = false;
    const res = await doFetch(`https://${domain}/admin/api/${SHOPIFY_API_VERSION}/graphql.json`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Shopify-Access-Token": token },
      body: JSON.stringify({ query, variables }),
    });
    const body = (await res.json().catch(() => ({}))) as ShopifyResponse;

    if (res.status === 401) {
      if (refreshed) throw new Error("Shopify responded 401 twice — check SHOPIFY_ADMIN_TOKEN or the app's credentials.");
      refreshed = true;
      force = true;
      continue;
    }

    const throttled = Array.isArray(body.errors)
      && body.errors.some((e: unknown) =>
        String((e as { extensions?: { code?: unknown } })?.extensions?.code ?? "") === "THROTTLED");
    if (res.status === 429 || throttled) {
      // Wait for the points the next attempt will need, from the bucket the
      // response just described, rather than a fixed sleep.
      const cost = body.extensions?.cost?.actualQueryCost ?? 100;
      await nap(Math.max(1000, backoffMs(body.extensions?.cost?.throttleStatus, cost)));
      continue;
    }
    if (!res.ok) throw new Error(`Shopify responded ${res.status}.`);
    if (body.errors) throw new Error(`Shopify GraphQL error: ${JSON.stringify(body.errors).slice(0, 400)}`);
    return body;
  }
  throw new Error("Shopify stayed throttled after three attempts.");
}

/** The real transport: this project's config, Secret Manager and the network. */
export const callShopify: GraphqlFn = (query, variables) =>
  shopifyRequest(query, variables, {
    domain: SHOPIFY_STORE_DOMAIN.value().trim(),
    getToken: accessToken,
  });

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

/* ---------------- The two mutations ---------------- */

const PRODUCT_BY_HANDLE = `#graphql
  query ProductByHandle($handle: String!) {
    productByIdentifier(identifier: { handle: $handle }) {
      id
      status
      variants(first: 100) {
        nodes { id sku inventoryItem { id } }
      }
      media(first: 1) { nodes { id } }
    }
  }`;

const PRODUCT_SET = `#graphql
  mutation UpsertProduct($input: ProductSetInput!, $identifier: ProductSetIdentifiers!) {
    productSet(input: $input, identifier: $identifier, synchronous: true) {
      product {
        id
        variants(first: 100) {
          nodes { id sku inventoryItem { id } }
        }
      }
      userErrors { field message }
    }
  }`;

/*
 * THE @idempotent DIRECTIVE IS NOT OPTIONAL. Since API 2026-04
 * `inventorySetQuantities` refuses to run without it, and this project pins
 * 2026-10 — so every stock write came back "The @idempotent directive is
 * required for this mutation but was not provided", the products were
 * created by `productSet`, and eighteen drafts sat at zero advertising
 * nothing.
 *
 * The directive goes on the FIELD, after its arguments and before the
 * selection set, with the key as an operation variable. See
 * shopifyPolicy.ts's `inventoryIdempotencyKey` for what goes in it and why
 * that is the hard part.
 */
const INVENTORY_SET = `#graphql
  mutation SetInventory($input: InventorySetQuantitiesInput!, $idempotencyKey: String!) {
    inventorySetQuantities(input: $input) @idempotent(key: $idempotencyKey) {
      inventoryAdjustmentGroup { id }
      userErrors { field message code }
    }
  }`;

interface ExistingProduct {
  id: string;
  status: string;
  variants: { id: string; sku: string; inventoryItemId: string }[];
  /** Does it have any media at all? Decides whether we may send pictures. */
  hasMedia: boolean;
}

async function readProduct(graphql: GraphqlFn, handle: string): Promise<ExistingProduct | undefined> {
  const body = await graphql(PRODUCT_BY_HANDLE, { handle });
  const p = (body.data?.productByIdentifier ?? undefined) as Record<string, any> | undefined;
  if (!p?.id) return undefined;
  return {
    id: String(p.id),
    status: String(p.status ?? ""),
    variants: ((p.variants?.nodes ?? []) as Record<string, any>[]).map(v => ({
      id: String(v.id ?? ""),
      sku: String(v.sku ?? ""),
      inventoryItemId: String(v.inventoryItem?.id ?? ""),
    })),
    hasMedia: ((p.media?.nodes ?? []) as unknown[]).length > 0,
  };
}

/**
 * Find the product, at this handle or at one it used to have.
 *
 * See `legacyHandles`. The extra reads only happen for a product that is NOT
 * at its current handle, which after the first sync of each renamed model is
 * the nineteen drafts and nothing else.
 */
async function findProduct(
  graphql: GraphqlFn,
  handle: string,
): Promise<{ product: ExistingProduct; handle: string } | undefined> {
  const here = await readProduct(graphql, handle);
  if (here) return { product: here, handle };
  for (const old of legacyHandles(handle)) {
    const found = await readProduct(graphql, old);
    if (found) return { product: found, handle: old };
  }
  return undefined;
}

/**
 * Upsert one product, then set its variant quantities.
 *
 * THE STATUS IS ONLY EVER SET ON CREATE, and that is not a detail.
 * `productSet` is DECLARATIVE: it writes the complete state of the product,
 * so anything sent is applied and anything omitted is dropped. Sending
 * `status: DRAFT` on every sync would quietly un-publish a product the owner
 * had deliberately published, every time a phone sold. So it is sent only
 * when there is no product yet, and an existing one keeps whatever the owner
 * chose.
 *
 * The image follows the same rule and for the same reason: sent when the
 * product is created, left alone afterwards, so a better photo somebody
 * uploaded in Shopify is not overwritten by a shelf snapshot on the next
 * write.
 */
/** A file entry for Shopify, with the credit in the alt text. */
function fileFor(title: string, image: GroupImage): Record<string, unknown> {
  // THE CREDIT IN THE ALT TEXT TOO, for a stock photo. The description
  // carries it on the page (shopifyPolicy.ts's buildProductPayload); this
  // keeps it attached to the file itself, so it survives somebody later
  // reusing the image elsewhere in Shopify. A real photo is the shop's own
  // and gets the plain title — there is nobody to credit.
  const alt = image.credit ? `${title} — photo: ${image.credit}` : title;
  return { originalSource: image.url, contentType: "IMAGE", alt };
}

async function upsertProduct(
  graphql: GraphqlFn,
  payload: ShopifyProductPayload,
  locationId: string,
  intent: { storeDomain: string; epoch: number },
): Promise<{ sku: string; variantId: string }[]> {
  const found = await findProduct(graphql, payload.handle);
  const existing = found?.product;
  // THE HANDLE THAT IS ALREADY ON THE STORE WINS. A handle never moves, so a
  // product first pushed as `ftt-apple-iphone-14` stays there even though the
  // model now reads "iPhone 14 Plus" — otherwise this write creates a second
  // product and the first one keeps advertising a phone that is sold.
  const handle = found?.handle ?? payload.handle;

  // PICTURES ARE SENT ON CREATE, AND TO A PRODUCT THAT HAS NONE.
  //
  // `productSet` is declarative, so a `files` list sent on every sync would
  // overwrite a better photo somebody uploaded in Shopify. The original rule
  // was therefore "on create only" — but that leaves the nineteen drafts
  // already on the store with no image for ever, which is the whole thing
  // this change is meant to fix. "Has no media at all" is the narrowest
  // widening that fixes them: there is nothing of the owner's to overwrite.
  const sendImages = !existing || !existing.hasMedia;

  const input: Record<string, unknown> = {
    handle,
    title: payload.title,
    descriptionHtml: payload.descriptionHtml,
    productType: payload.productType,
    vendor: payload.vendor,
    productOptions: payload.productOptions,
    variants: payload.variants.map(v => ({
      optionValues: v.optionValues,
      price: v.price,
      sku: v.sku,
      inventoryItem: { tracked: true },
      ...(sendImages && v.image ? { file: fileFor(payload.title, v.image) } : {}),
    })),
  };
  if (!existing) {
    // NEW PRODUCTS ARE NOT BUYABLE. See this file's header.
    input.status = "DRAFT";
  }
  if (sendImages) {
    // Every distinct picture, deduplicated: Shopify needs a variant's file to
    // be among the product's own media, and two colours can share one render
    // when the library had only a colourless file for the model.
    const seen = new Map<string, GroupImage>();
    if (payload.image) seen.set(payload.image.url, payload.image);
    for (const v of payload.variants) {
      if (v.image && !seen.has(v.image.url)) seen.set(v.image.url, v.image);
    }
    if (seen.size) {
      input.files = [...seen.values()].map(img => fileFor(payload.title, img));
    }
  }

  const body = await graphql(PRODUCT_SET, {
    input,
    identifier: { handle },
  });
  const result = (body.data?.productSet ?? {}) as Record<string, any>;
  const errs = (result.userErrors ?? []) as { message?: string }[];
  if (errs.length) throw new Error(`productSet refused: ${errs.map(e => e.message).join("; ")}`);

  // The variants come back from the mutation itself, so the quantities go to
  // the inventory items this call just created or confirmed — never to ids
  // read before the write, which a concurrent sync could have replaced.
  const variants = ((result.product?.variants?.nodes ?? []) as Record<string, any>[]).map(v => ({
    sku: String(v.sku ?? ""),
    variantId: String(v.id ?? ""),
    inventoryItemId: String(v.inventoryItem?.id ?? ""),
  }));
  const bySku = new Map(variants.map(v => [v.sku, v.inventoryItemId]));

  const rows = payload.variants
    .map(v => ({ inventoryItemId: bySku.get(v.sku) || "", quantity: v.onHand }))
    .filter(r => r.inventoryItemId);
  if (!rows.length) return variants.map(v => ({ sku: v.sku, variantId: v.variantId }));

  const inventoryBody = await graphql(INVENTORY_SET, {
    input: {
      name: "available",
      reason: "correction",
      referenceDocumentUri: "ftt-dashboard://inventory-sync",
      quantities: inventoryQuantitiesInput(rows, locationId),
    },
    idempotencyKey: inventoryIdempotencyKey({ ...intent, locationId, rows }),
  });
  const invErrs = ((inventoryBody.data?.inventorySetQuantities as Record<string, any>)?.userErrors ?? []) as
    { message?: string }[];
  if (invErrs.length) {
    throw new Error(`inventorySetQuantities refused: ${invErrs.map(e => e.message).join("; ")}`);
  }
  return variants.map(v => ({ sku: v.sku, variantId: v.variantId }));
}

/**
 * A product whose last unit sold: every variant goes to zero and the product
 * STAYS.
 *
 * Deleting it would break the URL, any link to it, and whatever search
 * ranking the page earned — and the shop will have another iPhone 13 next
 * week. "Sold out" is the honest state and it is also the useful one.
 */
async function zeroOutProduct(
  graphql: GraphqlFn,
  handle: string,
  locationId: string,
  intent: { storeDomain: string; epoch: number },
): Promise<void> {
  const existing = await readProduct(graphql, handle);
  if (!existing) return;                        // never pushed; nothing to zero
  const rows = existing.variants
    .filter(v => v.inventoryItemId)
    .map(v => ({ inventoryItemId: v.inventoryItemId, quantity: 0 }));
  if (!rows.length) return;
  await graphql(INVENTORY_SET, {
    idempotencyKey: inventoryIdempotencyKey({ ...intent, locationId, rows }),
    input: {
      name: "available",
      reason: "correction",
      referenceDocumentUri: "ftt-dashboard://inventory-sync",
      quantities: inventoryQuantitiesInput(rows, locationId),
    },
  });
}

/* ---------------- Syncing one product key ---------------- */

/**
 * The Firestore handle, as an argument rather than a global reach.
 *
 * Same reasoning as `graphql` above: the two things this file does that a
 * test cannot have — a network and a database — are both passed in, so the
 * tests exercise the real control flow instead of a structural impression of
 * it. The default is the real one, so no caller in production says anything.
 */
export type Db = admin.firestore.Firestore;
const db = (): Db => admin.firestore();

/**
 * Read every unit of one brand+model, then push it.
 *
 * The query is on `brand` and `model` — fields Firestore can index — and the
 * rest of the filtering is done in memory by `isSyncable`, because
 * "eligible" is five conditions across four fields and a composite index per
 * combination is not a trade worth making for a shelf this size.
 */
export async function syncProductKey(
  ws: string,
  key: string,
  graphql: GraphqlFn,
  locationId: string,
  opts: {
    items?: Record<string, unknown>[]; brandHint?: string; now?: number; db?: Db;
    /** Injected by the tests; the real one comes from config. */
    storeDomain?: string;
  } = {},
): Promise<"synced" | "zeroed" | "skipped"> {
  const now = opts.now ?? Date.now();
  const store = opts.db ?? db();

  /*
   * WHICH DOCUMENTS TO READ.
   *
   * The backfill has already read the whole collection once and hands the
   * rows in — one scan for every product rather than one per product.
   *
   * The trigger has not. Where it CAN narrow it does: one equality on the
   * stored `brand`, no composite index, and the rest of the matching in
   * memory. A full scan on every inventory write would otherwise be hundreds
   * of document reads per keystroke-sized edit.
   *
   * IT NARROWS ONLY WHEN THE STORED BRAND IS THE KEY'S BRAND. Since #259 a
   * product's brand is usually INFERRED from the item name, and the stored
   * field is blank — there is nothing to put in a `where` clause, and
   * narrowing on a blank would read nothing at all. So the caller passes no
   * hint for those, and this falls back to reading the whole collection.
   *
   * THAT READ COSTS REAL MONEY AND IT IS ACCEPTED DELIBERATELY. One write to
   * a blank-brand device reads every inventory document in the workspace —
   * ~830 at the time of writing, against a Firestore free tier of 50,000
   * reads a day. The debounce (DEBOUNCE_MS) keeps a bulk edit from paying it
   * per unit. At ten times this shelf size it would want fixing properly,
   * which means a normalized brand field written on every save and a
   * backfill to populate it: a separate change, deliberately not this one.
   *
   * MATCHED ON THE NORMALIZED VALUE, so "iPhone 13 " and "iphone 13" are one
   * product: the same rule `groupKey` uses, applied to the read.
   */
  const items = opts.items ?? await (async () => {
    const hint = (opts.brandHint ?? "").trim();
    const q = hint
      ? store.collection(`user_data/${ws}/inventory`).where("brand", "==", hint)
      : store.collection(`user_data/${ws}/inventory`);
    const snap = await q.get();
    return snap.docs.map(d => ({ id: d.id, ...d.data() } as Record<string, unknown>));
  })();

  /*
   * MEMBERSHIP IS DECIDED BY THE SAME FUNCTION THAT MADE THE KEY.
   *
   * This line used to match on the stored `brand` and `model` fields while
   * the key was built by `productKey`, which since #259 infers both from the
   * item name. Almost no record has those fields filled in, so for most of
   * the shelf the filter matched NOTHING: `members` was empty,
   * `buildProductPayload([])` returned null, there was no prior handle to
   * zero out, and the function returned "skipped". That is the whole of
   * "0 of 150 products synced" with no failures — the sync did nothing, 150
   * times, and reported success each time.
   *
   * Asking `productKey` is not a tidier spelling of the old filter, it is
   * the point: the key and the membership test can no longer disagree,
   * whatever `productKey` learns to read next.
   */
  const members = items.filter(i => productKey(i) === key);

  const payload = buildProductPayload(members);
  const stateRef = store.doc(`user_data/${ws}/shopifySync/${encodeURIComponent(key)}`);
  const storeDomain = opts.storeDomain ?? SHOPIFY_STORE_DOMAIN.value().trim();

  if (!payload) {
    // Nothing eligible left. If this product was ever pushed, it is sold out
    // rather than gone.
    const prior = (await stateRef.get()).data() as Record<string, unknown> | undefined;
    const handle = String(prior?.handle ?? "");
    if (!handle) return "skipped";
    const epoch = writeEpoch(prior);
    await zeroOutProduct(graphql, handle, locationId, { storeDomain, epoch });
    await stateRef.set(
      { handle, hash: "", syncedAt: now, quantity: 0, writeEpoch: epoch + 1, error: null },
      { merge: true },
    );
    return "zeroed";
  }

  const hash = payloadHash(payload);
  const prior = (await stateRef.get()).data() as Record<string, unknown> | undefined;
  if (shouldSkipSync(prior, hash, now)) return "skipped";

  // THE EPOCH ADVANCES ONLY ON SUCCESS. It is read here, used in the key,
  // and written back incremented below — which is only reached if the push
  // worked. A failed attempt therefore retries under the SAME key (safe to
  // repeat), while the next genuinely new write gets a fresh one even if it
  // happens to restore an earlier quantity.
  const epoch = writeEpoch(prior);
  const variants = await upsertProduct(graphql, payload, locationId, { storeDomain, epoch });

  // WHICH VARIANT IS WHICH GROUP — the half of this that order import needs.
  //
  // An `orders/create` webhook names a Shopify variant id and nothing else
  // useful: no brand, no model, no storage. Without a reverse lookup there
  // is no way to say which shelf group was sold, so the sold unit is never
  // identified and the oversell stays open. Written here because this is the
  // only moment the two ids are in the same place.
  const bySku = new Map(variants.filter(v => v.sku && v.variantId).map(v => [v.sku, v.variantId]));
  await recordVariants(store, ws, key, payload, bySku, now, members);

  await stateRef.set(
    {
      handle: payload.handle,
      hash,
      syncedAt: now,
      quantity: payload.variants.reduce((n, v) => n + v.onHand, 0),
      writeEpoch: epoch + 1,
      // The variant ids keyed by GROUP KEY as well, so the product document
      // alone answers "what did we push" without a second query.
      variantIds: Object.fromEntries(
        payload.variants.map(v => [variantFieldKey(v.groupKey), bySku.get(v.sku) || ""]),
      ),
      error: null,
    },
    { merge: true },
  );

  // "Listed elsewhere" on the units that are live, so the till's existing
  // double-sell warning names Shopify before somebody rings one up.
  await markListed(store, ws, members);
  return "synced";
}

/**
 * A group key, safe to use as a MAP KEY inside a document.
 *
 * `{ merge: true }` on a nested map treats a dot in a key as a path
 * separator, so a model written "Galaxy S10 5.0" would silently become two
 * nested levels. Percent-encoding sidesteps it, and it is the same encoding
 * the `shopifySync/{key}` document id already uses.
 */
const variantFieldKey = (groupKey: string): string => encodeURIComponent(groupKey);

/** "gid://shopify/ProductVariant/4455" → "4455", which is what a webhook sends. */
export const variantNumericId = (gid: string): string => (/(\d+)\s*$/.exec(gid || "")?.[1] ?? "");

/**
 * THE REVERSE LOOKUP: Shopify variant id → the shelf group it stands for.
 *
 * One document per variant, keyed by the NUMERIC id, because that is the
 * form an order webhook carries (`line_items[].variant_id`) and a lookup by
 * document id is one read with no index.
 *
 * `brandHint` rides along for the same reason it does in the trigger above:
 * the group key holds the normalized brand, and a Firestore query needs the
 * raw string that is actually stored on the units.
 *
 * The SKU is stored too. It is derived (`variantSku`) and therefore
 * redundant — right up until somebody re-creates a product in Shopify by
 * hand and the variant ids all change, at which point the SKU is the only
 * thread left between an order line and a shelf group.
 */
async function recordVariants(
  store: Db,
  ws: string,
  ownerKey: string,
  payload: ShopifyProductPayload,
  bySku: Map<string, string>,
  now: number,
  members: Record<string, unknown>[],
): Promise<void> {
  const batch = store.batch();
  let writes = 0;
  for (const v of payload.variants) {
    const id = variantNumericId(bySku.get(v.sku) || "");
    if (!id) continue;
    batch.set(store.doc(`user_data/${ws}/shopifyVariants/${id}`), {
      variantId: id,
      groupKey: v.groupKey,
      productKey: ownerKey,
      handle: payload.handle,
      sku: v.sku,
      /*
       * THE STORED BRAND, OR NOTHING — never the inferred one.
       *
       * This is read back by shopifyOrders.ts's `groupMembers`, which puts
       * it straight into `where("brand", "==", hint)`. Since #259
       * `payload.vendor` can be an INFERRED brand ("Apple" read out of
       * "iPhone 15 Pro") while the stored field is blank, and that query
       * matches no documents at all — so an order for such a product would
       * find no unit to reserve and raise an unfulfillable alert for a phone
       * sitting on the shelf.
       *
       * Empty means "do not narrow", and `groupMembers` already falls back
       * to the full collection for it. Slower, and correct.
       */
      brandHint: storedBrandHint(members, payload.vendor),
      updatedAt: now,
    }, { merge: true });
    writes++;
  }
  if (writes) await batch.commit();
}

/**
 * How many times this product has been pushed successfully.
 *
 * Absent on every document written before this existed, which reads as 0 —
 * so the first write after deploying gets a key nothing has seen, which is
 * exactly what the eighteen stuck drafts need.
 */
const writeEpoch = (prior: Record<string, unknown> | undefined): number => {
  const n = Number(prior?.writeEpoch ?? 0);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0;
};

/**
 * A brand string a Firestore equality query can be trusted with.
 *
 * Returns the stored `brand` only when some member of the product actually
 * carries it AND it is the brand the product is listed under. Anything else
 * returns "", which every consumer reads as "read the whole collection".
 */
function storedBrandHint(members: Record<string, unknown>[], vendor: string): string {
  const want = vendor.trim().toLowerCase().replace(/\s+/g, " ");
  if (!want) return "";
  const stored = members
    .map(m => String(m.brand ?? "").trim())
    .find(b => b && b.toLowerCase().replace(/\s+/g, " ") === want);
  return stored ?? "";
}

/**
 * Add or remove 'shopify' on each unit's `listedPlatforms`.
 *
 * Only ever touches that one field, and only when it would change — an
 * unconditional write here would re-trigger this very function on every
 * unit, forever.
 */
async function markListed(store: Db, ws: string, items: Record<string, unknown>[]): Promise<void> {
  const batch = store.batch();
  let writes = 0;
  for (const item of items) {
    const id = String(item.id ?? "");
    if (!id) continue;
    const current = Array.isArray(item.listedPlatforms) ? (item.listedPlatforms as string[]) : [];
    const has = current.includes("shopify");
    const should = isSyncable(item);
    if (has === should) continue;
    const next = should ? [...current, "shopify"] : current.filter(p => p !== "shopify");
    batch.set(store.doc(`user_data/${ws}/inventory/${id}`), { listedPlatforms: next }, { merge: true });
    writes++;
  }
  if (writes) await batch.commit();
}

/* ---------------- The trigger ---------------- */

/**
 * Every inventory write, filtered down to the ones that could change a
 * listing — the same trigger shape as deviceImage.ts's autoDevicePhoto.
 *
 * BOTH SIDES OF THE WRITE are recomputed, because an edit to the model or
 * the colour moves a unit from one product to another and leaves the old one
 * over-counted.
 */
export const shopifyInventorySync = onDocumentWritten(
  { document: "user_data/{ws}/inventory/{itemId}", region: REGION, secrets: SECRETS },
  async (event) => {
    if (!syncEnabled(SHOPIFY_SYNC.value())) return;
    const locationId = SHOPIFY_LOCATION_ID.value().trim();
    if (!locationId) return;

    const before = event.data?.before?.data() as Record<string, unknown> | undefined;
    const after = event.data?.after?.data() as Record<string, unknown> | undefined;
    const keys = productKeysToRecompute(before, after);
    if (!keys.length) return;

    const ws = event.params.ws as string;
    for (const key of keys) {
      const brandHint = narrowableBrand(before, after, key);
      try {
        await syncProductKey(ws, key, callShopify, locationId, { brandHint });
      } catch (e) {
        // One product failing must not stop the others, and the owner needs
        // to be able to see it without reading logs.
        await recordError(ws, key, e);
      }
    }
  }
);

/**
 * The stored brand this write can safely narrow the read on, or undefined.
 *
 * ONLY WHEN A STORED BRAND IS THE KEY'S BRAND. Since #259 a product's brand
 * is usually INFERRED from the item name while the stored field is blank,
 * and there is nothing to put in a `where` clause — narrowing on a blank
 * reads nothing, which is how a product silently ends up with no members.
 * Undefined means "read the whole collection", which is slower and right.
 *
 * It also refuses a stored brand that DISAGREES with the key: a unit typed
 * as "Samsung" whose name reads as an iPhone would otherwise narrow the
 * iPhone product's read to Samsung documents and find none of it.
 *
 * Exported for its tests: this one line decides whether a trigger sees the
 * shelf or sees nothing, and it is not reachable through the trigger itself
 * without the Cloud Functions params runtime.
 */
export type SyncOutcome = "synced" | "zeroed" | "skipped";

/**
 * How many products a run actually did something to.
 *
 * "zeroed" COUNTS AS SYNCED: taking a sold-out product's variants to 0 is a
 * push to Shopify, not a no-op. "skipped" is the one that means nothing
 * happened, and counting it as a success is precisely how a sync that did
 * nothing 150 times reported 150 successes.
 */
export function tallyOutcomes(outcomes: SyncOutcome[]): { synced: number; skipped: number } {
  let synced = 0;
  let skipped = 0;
  for (const o of outcomes) {
    if (o === "skipped") skipped++; else synced++;
  }
  return { synced, skipped };
}

/**
 * WHAT A FINISHED BACKFILL RECORDS — and whether it admits to having failed.
 *
 * "0 of 150 products synced", no failures, 33 units eligible on the shelf:
 * that is what this bug looked like from the Settings panel, and there was
 * nothing anywhere to say otherwise. Two things change that.
 *
 * `skipped` IS COUNTED AND KEPT, so the shape of a run is visible instead of
 * a run that did nothing looking exactly like a run with nothing to do.
 *
 * AND THE SERVER CHECKS ITS OWN WORK. It has just read every inventory
 * document, so it knows how many units IT considers listable. If that is
 * more than zero and nothing was pushed, the two halves of this function
 * disagree with each other — that is a bug, not a quiet afternoon — and it
 * is written where the panel already looks for errors.
 *
 * Pure, and exported, because it is the part of the backfill worth pinning:
 * the loop around it needs auth, secrets and the params runtime.
 */
export function syncRunSummary(run: {
  synced: number; skipped: number; failed: number; eligible: number; now: number;
}): Record<string, unknown> {
  const wentNowhere = run.synced === 0 && run.failed === 0 && run.eligible > 0;
  const message = "No eligible units matched their product key on the server — "
    + `${run.eligible} unit(s) are listable but ${run.skipped} product(s) were all skipped. `
    + "This is a bug in the sync, not a problem with your stock.";
  return {
    lastSyncAt: run.now,
    lastSyncProducts: run.synced,
    lastSyncSkipped: run.skipped,
    lastSyncFailed: run.failed,
    lastSyncEligible: run.eligible,
    ...(wentNowhere
      ? { lastError: message, lastErrorAt: run.now, lastErrorKey: "" }
      : run.failed ? {} : { lastError: null }),
  };
}

export function narrowableBrand(
  before: Record<string, unknown> | undefined,
  after: Record<string, unknown> | undefined,
  key: string,
): string | undefined {
  const want = key.split("|")[0];
  return [after, before]
    .map(i => String(i?.brand ?? "").trim())
    .find(b => b && b.toLowerCase().replace(/\s+/g, " ") === want);
}

async function recordError(ws: string, key: string, e: unknown): Promise<void> {
  const message = e instanceof Error ? e.message : String(e);
  await db().doc(`user_data/${ws}/meta/shopify`).set(
    { lastError: message.slice(0, 500), lastErrorAt: Date.now(), lastErrorKey: key },
    { merge: true },
  ).catch(() => { /* the sync failing is the news; this failing is not */ });
}

/* ---------------- The backfill ---------------- */

/**
 * "Sync all to Shopify" — the first upload, and the way back from anything.
 *
 * OWNER ONLY, with the role read from Firestore by uid the way every other
 * privileged callable here does it: a role in the request body is not read
 * and cannot be forged.
 *
 * It recomputes every product from scratch, so it is also the recovery path
 * when the trigger has missed writes — after a spell with the kill switch
 * off, say.
 */
export const shopifySyncAll = onCall(
  { region: REGION, secrets: SECRETS, timeoutSeconds: 540 },
  async (request: CallableRequest<unknown>) => {
    const uid = request.auth?.uid;
    if (!uid) throw new HttpsError("unauthenticated", "Sign in first.");

    const userSnap = await db().doc(`users/${uid}`).get();
    const user = userSnap.data() as Record<string, unknown> | undefined;
    const ws = String(user?.workspaceId ?? "");
    if (!ws || user?.disabled === true) throw new HttpsError("permission-denied", "Not allowed.");
    if (user?.role !== "owner") {
      throw new HttpsError("permission-denied", "Only the owner can sync to Shopify.");
    }

    if (!syncEnabled(SHOPIFY_SYNC.value())) {
      throw new HttpsError("failed-precondition", "Shopify sync is turned off (SHOPIFY_SYNC).");
    }
    const locationId = SHOPIFY_LOCATION_ID.value().trim();
    if (!locationId) {
      throw new HttpsError("failed-precondition", "SHOPIFY_LOCATION_ID is not set.");
    }

    // ONE SCAN FOR THE WHOLE RUN. The rows are handed to each product below
    // rather than re-read per key, so a shelf of 800 devices is 800 document
    // reads for the whole backfill and not 800 per product.
    const snap = await db().collection(`user_data/${ws}/inventory`).get();
    const items = snap.docs.map(d => ({ id: d.id, ...d.data() } as Record<string, unknown>));
    const keys = new Set<string>();
    for (const item of items) {
      for (const key of productKeysToRecompute(undefined, item)) keys.add(key);
    }
    // Products that have been pushed before but have nothing eligible now:
    // they are sold out, not gone, and the backfill is where that is caught.
    const pushed = await db().collection(`user_data/${ws}/shopifySync`).get();
    for (const doc of pushed.docs) {
      const key = decodeURIComponent(doc.id);
      if (key.includes("|")) keys.add(key);
    }

    const outcomes: SyncOutcome[] = [];
    let failed = 0;
    const now = Date.now();
    for (const key of keys) {
      try {
        // `now` is passed so the debounce cannot skip a product inside one
        // backfill run — every key here is being asked for deliberately.
        outcomes.push(await syncProductKey(ws, key, callShopify, locationId, { items, now }));
      } catch (e) {
        failed++;
        await recordError(ws, key, e);
      }
    }
    const { synced, skipped } = tallyOutcomes(outcomes);

    const eligible = items.filter(isSyncable).length;
    await db().doc(`user_data/${ws}/meta/shopify`).set(
      syncRunSummary({ synced, skipped, failed, eligible, now }),
      { merge: true },
    );
    return { products: keys.size, synced, skipped, failed, eligible };
  }
);
