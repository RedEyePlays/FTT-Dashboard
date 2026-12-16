import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";

/**
 * THE SYNC ITSELF, WITH A FAKE SHOPIFY AND A FAKE FIRESTORE.
 *
 * shopifyPolicy.test.ts covers every decision; this covers the part that
 * makes those decisions actually happen — which calls go out, in what order,
 * and above all which calls DO NOT go out.
 *
 * `syncProductKey` takes its GraphQL function as an argument precisely so
 * this file can watch it. Nothing here touches a network or a real store.
 */

/* ---------------- A Firestore small enough to reason about ---------------- */

interface Doc { path: string; data: Record<string, unknown> }

class FakeDb {
  docs = new Map<string, Record<string, unknown>>();
  writes: { path: string; data: Record<string, unknown> }[] = [];
  reads: string[] = [];

  seed(path: string, data: Record<string, unknown>) { this.docs.set(path, data); }

  private where(prefix: string, field?: string, value?: unknown): Doc[] {
    const out: Doc[] = [];
    for (const [path, data] of this.docs) {
      if (!path.startsWith(`${prefix}/`)) continue;
      if (path.slice(prefix.length + 1).includes("/")) continue;   // direct children only
      if (field && data[field] !== value) continue;
      out.push({ path, data });
    }
    return out;
  }

  collection(prefix: string) {
    const self = this;
    const make = (field?: string, value?: unknown) => ({
      where: (f: string, _op: string, v: unknown) => make(f, v),
      get: async () => {
        self.reads.push(`${prefix}${field ? ` where ${field}==${String(value)}` : ""}`);
        const rows = self.where(prefix, field, value);
        return { docs: rows.map(r => ({ id: r.path.split("/").pop()!, data: () => r.data })) };
      },
    });
    return make();
  }

  doc(path: string) {
    const self = this;
    return {
      get: async () => {
        self.reads.push(path);
        const data = self.docs.get(path);
        return { exists: !!data, data: () => data };
      },
      set: async (data: Record<string, unknown>, _opts?: unknown) => {
        self.writes.push({ path, data });
        self.docs.set(path, { ...(self.docs.get(path) || {}), ...data });
      },
    };
  }

  batch() {
    const ops: { path: string; data: Record<string, unknown> }[] = [];
    const self = this;
    return {
      set: (ref: { path?: string } | any, data: Record<string, unknown>, _o?: unknown) => {
        ops.push({ path: ref.__path, data });
      },
      commit: async () => {
        for (const op of ops) {
          self.writes.push(op);
          self.docs.set(op.path, { ...(self.docs.get(op.path) || {}), ...op.data });
        }
      },
    };
  }
}

let db: FakeDb;

/** The fake, in the shape `syncProductKey` asks for. */
const store = () => ({
  collection: (p: string) => db.collection(p),
  doc: (p: string) => {
    const ref = db.doc(p) as Record<string, unknown>;
    ref.__path = p;
    return ref;
  },
  batch: () => db.batch(),
}) as unknown as Db;

import { Db, narrowableBrand, syncProductKey, syncRunSummary, tallyOutcomes, shopifyInventorySync } from "./shopifySync";
import { productKey } from "./shopifyPolicy";

/* ---------------- A Shopify that records rather than calls ---------------- */

const LOCATION = "gid://shopify/Location/9";

interface Call { op: string; query: string; variables: Record<string, unknown> }

function fakeShopify(opts: { existing?: boolean } = {}) {
  const calls: Call[] = [];
  const variantNode = (sku: string, n: number) => ({
    id: `gid://shopify/ProductVariant/${n}`, sku, inventoryItem: { id: `gid://shopify/InventoryItem/${n}` },
  });
  const graphql = async (query: string, variables: Record<string, unknown>) => {
    const op = /mutation (\w+)|query (\w+)/.exec(query);
    const name = op?.[1] || op?.[2] || "unknown";
    calls.push({ op: name, query, variables });
    if (name === "ProductByHandle") {
      if (!opts.existing) return { data: { productByIdentifier: null } };
      return {
        data: {
          productByIdentifier: {
            id: "gid://shopify/Product/1", status: "ACTIVE",
            variants: { nodes: [variantNode("FTT-APPLE-IPHONE-13-128GB-MIDNIGHT-GOOD", 1)] },
          },
        },
      };
    }
    if (name === "UpsertProduct") {
      const input = variables.input as { variants: { sku: string }[] };
      return {
        data: {
          productSet: {
            product: {
              id: "gid://shopify/Product/1",
              variants: { nodes: input.variants.map((v, i) => variantNode(v.sku, i + 1)) },
            },
            userErrors: [],
          },
        },
      };
    }
    return { data: { inventorySetQuantities: { inventoryAdjustmentGroup: { id: "g1" }, userErrors: [] } } };
  };
  return { graphql, calls, op: (n: string) => calls.filter(c => c.op === n) };
}

const phone = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  kind: "device", deviceType: "Phone", brand: "Apple", model: "iPhone 13",
  storage: "128GB", color: "Midnight", condition: "Good", batteryHealth: "91%",
  deviceStatus: "ready", targetSalePrice: 549, purchaseCost: 320, imei: "356789012345678",
  ...over,
});

const KEY = "apple|iphone 13";
const STATE = `user_data/ws1/shopifySync/${encodeURIComponent(KEY)}`;

beforeEach(() => { db = new FakeDb(); });

/* ===================================================================== *
 * THE KILL SWITCH
 * ===================================================================== */

test("KILL SWITCH OFF MEANS NO NETWORK CALL AND NO READ", async () => {
  // SHOPIFY_SYNC defaults to "off", so this is the shipped state: the
  // trigger fires on a real inventory write and does nothing at all. If this
  // ever stops being true, a store starts receiving products nobody asked
  // for the moment this deploys.
  let called = false;
  (globalThis as { fetch?: unknown }).fetch = () => { called = true; throw new Error("network"); };
  await (shopifyInventorySync as unknown as { run: (e: unknown) => Promise<void> }).run({
    params: { ws: "ws1", itemId: "i1" },
    data: { before: undefined, after: { data: () => phone() } },
  });
  assert.equal(called, false, "the trigger reached the network with the kill switch off");
  assert.deepEqual(db.reads, [], "the trigger read Firestore with the kill switch off");
  assert.deepEqual(db.writes, []);
});

/* ===================================================================== *
 * A NORMAL SYNC
 * ===================================================================== */

test("a product with stock is upserted, then its quantities are SET", async () => {
  db.seed("user_data/ws1/inventory/a", phone());
  db.seed("user_data/ws1/inventory/b", phone());
  const shop = fakeShopify();

  const outcome = await syncProductKey("ws1", KEY, shop.graphql, LOCATION, { brandHint: "Apple", now: 1000, db: store() });

  assert.equal(outcome, "synced");
  assert.deepEqual(shop.calls.map(c => c.op), ["ProductByHandle", "UpsertProduct", "SetInventory"]);

  // Two identical handsets are ONE variant with a count of two.
  const qty = (shop.op("SetInventory")[0].variables.input as
    { quantities: { quantity: number; changeFromQuantity: unknown }[] }).quantities;
  assert.equal(qty.length, 1);
  assert.equal(qty[0].quantity, 2);
  // Required since API 2026-04, and null is the documented opt-out of the
  // compare-and-swap check — right here because this side is the source of
  // truth for stock.
  assert.equal(qty[0].changeFromQuantity, null);
});

test("A NEW PRODUCT IS CREATED AS DRAFT, so nothing is buyable by accident", async () => {
  db.seed("user_data/ws1/inventory/a", phone());
  const shop = fakeShopify({ existing: false });
  await syncProductKey("ws1", KEY, shop.graphql, LOCATION, { brandHint: "Apple", db: store() });
  const input = shop.op("UpsertProduct")[0].variables.input as Record<string, unknown>;
  assert.equal(input.status, "DRAFT");
});

test("AND AN EXISTING ONE KEEPS THE STATUS THE OWNER CHOSE", async () => {
  // `productSet` is declarative: anything sent is applied. Sending DRAFT on
  // every sync would silently un-publish a published product every time a
  // phone sold.
  db.seed("user_data/ws1/inventory/a", phone());
  const shop = fakeShopify({ existing: true });
  await syncProductKey("ws1", KEY, shop.graphql, LOCATION, { brandHint: "Apple", db: store() });
  const input = shop.op("UpsertProduct")[0].variables.input as Record<string, unknown>;
  assert.ok(!("status" in input), "a re-sync must not restate the status");
  assert.ok(!("files" in input), "a re-sync must not restate the images");
});

test("the image is attached on create only", async () => {
  db.seed("user_data/ws1/inventory/a", phone({ photos: [{ url: "https://x/real.jpg", kind: "real" }] }));
  const shop = fakeShopify({ existing: false });
  await syncProductKey("ws1", KEY, shop.graphql, LOCATION, { brandHint: "Apple", db: store() });
  const input = shop.op("UpsertProduct")[0].variables.input as { files?: { originalSource: string }[] };
  assert.equal(input.files?.[0].originalSource, "https://x/real.jpg");
});

test("NOTHING PRIVATE IS IN THE VARIABLES THAT GO OVER THE WIRE", async () => {
  db.seed("user_data/ws1/inventory/a", phone({ notes: "hairline crack", soldTo: "" }));
  const shop = fakeShopify();
  await syncProductKey("ws1", KEY, shop.graphql, LOCATION, { brandHint: "Apple", db: store() });
  const wire = JSON.stringify(shop.calls);
  for (const secret of ["356789012345678", "320", "hairline crack"]) {
    assert.ok(!wire.includes(secret), `the wire carries ${secret}`);
  }
});

/* ===================================================================== *
 * SOLD OUT
 * ===================================================================== */

test("A SOLD-OUT PRODUCT GOES TO ZERO AND IS NEVER DELETED", async () => {
  db.seed(STATE, { handle: "ftt-apple-iphone-13", hash: "h", syncedAt: 1, quantity: 1 });
  db.seed("user_data/ws1/inventory/a", phone({ deviceStatus: "sold", soldDate: "2026-12-01" }));
  const shop = fakeShopify({ existing: true });

  const outcome = await syncProductKey("ws1", KEY, shop.graphql, LOCATION, { brandHint: "Apple", now: 2000, db: store() });

  assert.equal(outcome, "zeroed");
  // The page stays up and says sold out; the URL and its ranking survive.
  assert.ok(!shop.calls.some(c => /delete/i.test(c.op)), "a delete was attempted");
  assert.deepEqual(shop.calls.map(c => c.op), ["ProductByHandle", "SetInventory"]);
  const qty = (shop.op("SetInventory")[0].variables.input as { quantities: { quantity: number }[] }).quantities;
  assert.deepEqual(qty.map(q => q.quantity), [0]);
});

test("a product that was never pushed and has nothing to push does nothing", async () => {
  db.seed("user_data/ws1/inventory/a", phone({ deviceStatus: "sold", soldDate: "2026-12-01" }));
  const shop = fakeShopify();
  const outcome = await syncProductKey("ws1", KEY, shop.graphql, LOCATION, { brandHint: "Apple", db: store() });
  assert.equal(outcome, "skipped");
  assert.deepEqual(shop.calls, []);
});

/* ===================================================================== *
 * THE DEBOUNCE
 * ===================================================================== */

test("an identical payload moments later makes no call", async () => {
  db.seed("user_data/ws1/inventory/a", phone());
  const first = fakeShopify();
  await syncProductKey("ws1", KEY, first.graphql, LOCATION, { brandHint: "Apple", now: 1000, db: store() });
  assert.ok(first.calls.length > 0);

  const second = fakeShopify();
  const outcome = await syncProductKey("ws1", KEY, second.graphql, LOCATION, { brandHint: "Apple", now: 1500, db: store() });
  assert.equal(outcome, "skipped");
  assert.deepEqual(second.calls, [], "a no-op write reached Shopify");
});

test("BUT A REAL CHANGE IN THE SAME SECOND STILL GOES", async () => {
  db.seed("user_data/ws1/inventory/a", phone());
  const first = fakeShopify();
  await syncProductKey("ws1", KEY, first.graphql, LOCATION, { brandHint: "Apple", now: 1000, db: store() });

  db.seed("user_data/ws1/inventory/b", phone());          // a second unit arrives
  const second = fakeShopify({ existing: true });
  const outcome = await syncProductKey("ws1", KEY, second.graphql, LOCATION, { brandHint: "Apple", now: 1500, db: store() });
  assert.equal(outcome, "synced");
  const qty = (second.op("SetInventory")[0].variables.input as { quantities: { quantity: number }[] }).quantities;
  assert.equal(qty[0].quantity, 2);
});

/* ===================================================================== *
 * LISTED ELSEWHERE
 * ===================================================================== */

test("a synced unit is flagged 'shopify', so the till warns before it sells twice", async () => {
  db.seed("user_data/ws1/inventory/a", phone());
  const shop = fakeShopify();
  await syncProductKey("ws1", KEY, shop.graphql, LOCATION, { brandHint: "Apple", db: store() });
  const write = db.writes.find(w => w.path === "user_data/ws1/inventory/a");
  assert.deepEqual(write?.data.listedPlatforms, ["shopify"]);
});

test("…and the flag is cleared when it stops being listed", async () => {
  db.seed(STATE, { handle: "ftt-apple-iphone-13", hash: "h", syncedAt: 1 });
  db.seed("user_data/ws1/inventory/a", phone({ listedPlatforms: ["kijiji", "shopify"] }));
  db.seed("user_data/ws1/inventory/b", phone({ listedPlatforms: ["shopify"], deviceStatus: "reserved" }));
  const shop = fakeShopify({ existing: true });
  await syncProductKey("ws1", KEY, shop.graphql, LOCATION, { brandHint: "Apple", now: 9000, db: store() });

  // The reserved one loses the flag; the live one keeps it, and keeps Kijiji.
  const b = db.writes.find(w => w.path === "user_data/ws1/inventory/b");
  assert.deepEqual(b?.data.listedPlatforms, []);
  assert.equal(db.writes.some(w => w.path === "user_data/ws1/inventory/a"), false,
    "an already-correct flag was rewritten, which would re-trigger this function forever");
});

/* ===================================================================== *
 * THE READ IS NARROW
 * ===================================================================== */

test("THE TRIGGER'S READ IS ONE BRAND, NOT THE WHOLE SHELF", async () => {
  // A full scan per inventory write would be hundreds of reads for a
  // one-field edit, and a bulk retag would pay it once per unit before the
  // debounce ever got a chance to help.
  db.seed("user_data/ws1/inventory/a", phone());
  const shop = fakeShopify();
  await syncProductKey("ws1", KEY, shop.graphql, LOCATION, { brandHint: "Apple", db: store() });
  assert.ok(db.reads.some(r => r.includes("where brand==Apple")), db.reads.join(" | "));
  assert.ok(!db.reads.includes("user_data/ws1/inventory"), "the trigger scanned the whole collection");
});

test("the backfill hands its own rows in, so one scan serves every product", async () => {
  const shop = fakeShopify();
  await syncProductKey("ws1", KEY, shop.graphql, LOCATION, {
    items: [phone(), phone()],
    now: 1000,
    db: store(),
  });
  assert.ok(!db.reads.some(r => r.startsWith("user_data/ws1/inventory")),
    "the backfill re-read inventory per product");
  const qty = (shop.op("SetInventory")[0].variables.input as { quantities: { quantity: number }[] }).quantities;
  assert.equal(qty[0].quantity, 2);
});

test("case and spacing drift in the MODEL still lands in one group", async () => {
  db.seed("user_data/ws1/inventory/a", phone({ model: "iPhone 13" }));
  db.seed("user_data/ws1/inventory/b", phone({ model: "iphone  13 " }));
  const shop = fakeShopify();
  await syncProductKey("ws1", KEY, shop.graphql, LOCATION, { brandHint: "Apple", db: store() });
  const qty = (shop.op("SetInventory")[0].variables.input as { quantities: { quantity: number }[] }).quantities;
  assert.equal(qty[0].quantity, 2);
});

/* ===================================================================== *
 * FAILURE
 * ===================================================================== */

test("a userErrors response is a failure, not a silent success", async () => {
  // Shopify answers 200 OK with the refusal in the body, so the status code
  // is not the check.
  db.seed("user_data/ws1/inventory/a", phone());
  const graphql = async (query: string) => {
    if (/ProductByHandle/.test(query)) return { data: { productByIdentifier: null } };
    return { data: { productSet: { product: null, userErrors: [{ message: "Handle is invalid" }] } } };
  };
  await assert.rejects(
    () => syncProductKey("ws1", KEY, graphql, LOCATION, { brandHint: "Apple", db: store() }),
    /Handle is invalid/,
  );
  // And nothing was recorded as synced, so the next write retries.
  assert.equal(db.writes.some(w => w.path === STATE), false);
});

/* ===================================================================== *
 * THE REVERSE LOOKUP — what order import needs from this
 * ===================================================================== */

test("a sync records which Shopify variant each shelf group became", async () => {
  // WITHOUT THIS, order import cannot work at all. An orders/create webhook
  // names a variant id and nothing else useful — no brand, no model, no
  // storage — so there is no way to say which group was sold, the unit is
  // never identified, and the oversell stays open.
  db.seed("user_data/ws1/inventory/a", phone());
  const shop = fakeShopify();
  await syncProductKey("ws1", KEY, shop.graphql, LOCATION, { brandHint: "Apple", db: store() });

  const lookup = db.writes.find(w => w.path.includes("/shopifyVariants/"));
  assert.ok(lookup, "no variant lookup document was written");
  // Keyed by the NUMERIC id, because that is the form a webhook carries.
  assert.match(lookup!.path, /\/shopifyVariants\/\d+$/);
  // KEY here is the PRODUCT key (brand|model); the lookup is per VARIANT,
  // so it carries the full group key — which is the point of it.
  assert.equal(lookup!.data.productKey, KEY);
  assert.equal(lookup!.data.groupKey, "apple|iphone 13|128gb|midnight|good");
  assert.equal(lookup!.data.sku, "FTT-APPLE-IPHONE-13-128GB-MIDNIGHT-GOOD");
  // The RAW brand, not the normalized one — a Firestore query needs the
  // string actually stored on the units.
  assert.equal(lookup!.data.brandHint, "Apple");
});

test("the product document carries the variant ids too, keyed by group", async () => {
  db.seed("user_data/ws1/inventory/a", phone());
  const shop = fakeShopify();
  await syncProductKey("ws1", KEY, shop.graphql, LOCATION, { brandHint: "Apple", db: store() });

  const state = db.writes.find(w => w.path === STATE)!;
  const ids = state.data.variantIds as Record<string, string>;
  // Percent-encoded, so a model with a dot in it ("Galaxy S10 5.0") cannot
  // become two nested map levels under { merge: true }.
  const key = Object.keys(ids)[0];
  assert.equal(decodeURIComponent(key), "apple|iphone 13|128gb|midnight|good");
  assert.match(ids[key], /^gid:\/\/shopify\/ProductVariant\/\d+$/);
});

test("zeroing a sold-out product writes no variant lookup", async () => {
  // Nothing was pushed, so there is nothing to map. A lookup written here
  // would point an order at a group with no stock in it.
  db.seed(STATE, { handle: "ftt-apple-iphone-13", hash: "x", syncedAt: 1 });
  const shop = fakeShopify({ existing: true });
  const outcome = await syncProductKey("ws1", KEY, shop.graphql, LOCATION, { brandHint: "Apple", db: store() });
  assert.equal(outcome, "zeroed");
  assert.equal(db.writes.some(w => w.path.includes("/shopifyVariants/")), false);
});

/* ===================================================================== *
 * THE PHOTO CREDIT, ON THE FILE
 * ===================================================================== */

test("a stock photo is uploaded with its credit in the alt text", () => {
  // The description carries it on the page; this keeps it attached to the
  // file itself, so it survives somebody reusing the image elsewhere in
  // Shopify. The licences are CC-BY / CC-BY-SA — dropping attribution on the
  // way to a public storefront is a breach, not a tidy-up.
  const shop = fakeShopify();
  db.seed("user_data/ws1/inventory/a", phone({
    photos: [{ id: "p1", url: "https://x/stock.jpg", kind: "stock", credit: "Alice · CC BY-SA 4.0" }],
  }));
  return syncProductKey("ws1", KEY, shop.graphql, LOCATION, { brandHint: "Apple", db: store() })
    .then(() => {
      const input = shop.op("UpsertProduct")[0].variables.input as { files?: { alt: string }[] };
      assert.ok(input.files, "no image was sent");
      assert.equal(input.files![0].alt, "Apple iPhone 13 — photo: Alice · CC BY-SA 4.0");
    });
});

test("a REAL photo gets the plain title — the shop took it", () => {
  const shop = fakeShopify();
  db.seed("user_data/ws1/inventory/a", phone({ photos: [{ url: "https://x/real.jpg", kind: "real" }] }));
  return syncProductKey("ws1", KEY, shop.graphql, LOCATION, { brandHint: "Apple", db: store() })
    .then(() => {
      const input = shop.op("UpsertProduct")[0].variables.input as { files?: { alt: string }[] };
      assert.ok(input.files, "no image was sent");
      assert.equal(input.files![0].alt, "Apple iPhone 13");
      assert.ok(!input.files![0].alt.includes("photo:"));
    });
});

/* ===================================================================== *
 * A TOKEN SHOPIFY HAS STOPPED ACCEPTING
 * ===================================================================== */

import { shopifyRequest } from "./shopifySync";

/** A fetch that answers 401 for the first `n` calls, then succeeds. */
const failingFetch = (n: number) => {
  const seen: string[] = [];
  let calls = 0;
  const fn = (async (_url: string, init: { headers: Record<string, string> }) => {
    seen.push(init.headers["X-Shopify-Access-Token"]);
    calls++;
    if (calls <= n) return { status: 401, ok: false, json: async () => ({}) };
    return { status: 200, ok: true, json: async () => ({ data: { ok: true } }) };
  }) as unknown as typeof fetch;
  return { fn, seen, count: () => calls };
};

test("A 401 REFRESHES THE TOKEN AND RETRIES ONCE, and the second try succeeds", async () => {
  // A client credentials token lasts 24 hours, is cached per instance and is
  // revocable. So an instance CAN hold a token Shopify has stopped taking —
  // and the old code threw on any non-OK status, which meant every sync from
  // that instance failed until it was recycled, with nothing in the product
  // saying why.
  const f = failingFetch(1);
  let minted = 0;
  const body = await shopifyRequest("query X { ok }", {}, {
    domain: "shop.myshopify.com",
    getToken: async (force) => { if (force) minted++; return force ? "fresh" : "stale"; },
    fetchFn: f.fn,
  });

  assert.deepEqual(body.data, { ok: true });
  assert.equal(f.count(), 2, "exactly one retry");
  assert.deepEqual(f.seen, ["stale", "fresh"], "the retry must use a NEW token, not the cached one");
  assert.equal(minted, 1, "the token is re-minted exactly once");
});

test("a SECOND 401 throws — that is not a stale token", async () => {
  // Wrong credentials or a revoked app. Retrying that is a loop that hammers
  // Shopify while reporting nothing useful.
  const f = failingFetch(99);
  await assert.rejects(
    () => shopifyRequest("query X { ok }", {}, {
      domain: "shop.myshopify.com",
      getToken: async () => "whatever",
      fetchFn: f.fn,
    }),
    /401 twice/,
  );
  assert.equal(f.count(), 2, "two attempts, then stop");
});

test("a throttle retry does NOT re-mint the token", async () => {
  // Only a 401 means the token is the problem. Asking Shopify for a fresh
  // one on every throttled call would be a request it counts, for nothing.
  let calls = 0;
  let minted = 0;
  const fn = (async () => {
    calls++;
    if (calls === 1) {
      return {
        status: 200, ok: true,
        json: async () => ({
          errors: [{ extensions: { code: "THROTTLED" } }],
          extensions: { cost: { actualQueryCost: 10, throttleStatus: { currentlyAvailable: 0, restoreRate: 50 } } },
        }),
      };
    }
    return { status: 200, ok: true, json: async () => ({ data: { ok: true } }) };
  }) as unknown as typeof fetch;

  const body = await shopifyRequest("query X { ok }", {}, {
    domain: "shop.myshopify.com",
    getToken: async (force) => { if (force) minted++; return "tok"; },
    fetchFn: fn,
    sleepFn: async () => {},
  });
  assert.deepEqual(body.data, { ok: true });
  assert.equal(minted, 0);
});

/* ===================================================================== *
 * MEMBERSHIP — the silent 0/150
 * ===================================================================== */

test("FTT-000828 REGRESSION: a blank-brand unit is found and pushed", async () => {
  // THE BUG. #259 taught `productKey` to infer brand and model from the item
  // name, and this function kept picking a product's members with the STORED
  // fields. Almost no record has them, so `members` was empty,
  // `buildProductPayload([])` returned null, there was no prior handle to
  // zero out, and it returned "skipped" — 150 times, reported as success.
  //
  // FTT-000828's real fields: an iPhone 15 Pro with no deviceType, no brand
  // and no model.
  db.seed("user_data/ws1/inventory/i828", {
    kind: "device", sku: "FTT-000828", item: "iPhone 15 Pro",
    storage: "128GB", color: "Blue", condition: "Good",
    targetSalePrice: 650, deviceStatus: "ready", soldDate: "",
    purchaseCost: 400, imei: "350000000000828",
  });
  const shop = fakeShopify();
  const outcome = await syncProductKey("ws1", "apple|iphone 15 pro", shop.graphql, LOCATION, { db: store() });

  assert.equal(outcome, "synced");
  assert.equal(shop.op("UpsertProduct").length, 1, "nothing was pushed to Shopify");
  const input = shop.op("UpsertProduct")[0].variables.input as { title: string; variants: { price: string }[] };
  assert.equal(input.title, "Apple iPhone 15 Pro");
  assert.equal(input.variants.length, 1);
});

test("a stored brand and an INFERRED one for the same model are ONE product", async () => {
  // The intended consequence of matching on the key: two spellings of one
  // phone now group, where the raw-field filter kept them apart (or, more
  // often, dropped the inferred one entirely).
  db.seed("user_data/ws1/inventory/stored", phone({ item: "iPhone 13" }));
  db.seed("user_data/ws1/inventory/inferred", phone({ brand: "", model: "", item: "iPhone 13" }));
  db.seed("user_data/ws1/inventory/typedlong", phone({ brand: "", model: "", item: "iphone 13 128GB Midnight Unlocked" }));

  const shop = fakeShopify();
  const outcome = await syncProductKey("ws1", KEY, shop.graphql, LOCATION, { db: store() });

  assert.equal(outcome, "synced");
  const qty = (shop.op("SetInventory")[0].variables.input as { quantities: { quantity: number }[] }).quantities;
  assert.equal(qty.length, 1, "they must be one variant, not three");
  assert.equal(qty[0].quantity, 3);
});

test("a unit belonging to ANOTHER product is not swept in", async () => {
  db.seed("user_data/ws1/inventory/a", phone({ brand: "", model: "", item: "iPhone 13" }));
  db.seed("user_data/ws1/inventory/b", phone({ brand: "", model: "", item: "iPhone 14" }));
  const shop = fakeShopify();
  await syncProductKey("ws1", KEY, shop.graphql, LOCATION, { db: store() });
  const qty = (shop.op("SetInventory")[0].variables.input as { quantities: { quantity: number }[] }).quantities;
  assert.equal(qty[0].quantity, 1);
});

test("THE KEY AND THE MEMBERSHIP TEST CANNOT DISAGREE", async () => {
  // The property the fix actually buys: for every unit on a shelf, the
  // product it is a member of is exactly the one `productKey` names. The old
  // code had two answers to that question and they drifted apart.
  const shelf: Record<string, Record<string, unknown>> = {
    a: phone({ brand: "", model: "", item: "iPhone 15 Pro", storage: "256GB" }),
    b: phone({ brand: "", model: "", item: "iphone 15 pro 256GB Blue", color: "Blue" }),
    c: phone({ brand: "Apple", model: "iPhone 13" }),
    d: phone({ brand: "", model: "", item: "Galaxy S24", color: "Black" }),
    e: phone({ brand: "", model: "", item: "Moto G" }),          // no key at all
  };
  for (const [id, item] of Object.entries(shelf)) db.seed(`user_data/ws1/inventory/${id}`, item);

  const items = Object.entries(shelf).map(([id, i]) => ({ id, ...i }));
  for (const item of items) {
    const key = productKey(item);
    const members = items.filter(i => productKey(i) === key);
    if (!key) {
      assert.equal(members.every(m => productKey(m) === undefined), true);
      continue;
    }
    assert.ok(members.includes(item), `${item.id} is not in its own product`);
    for (const m of members) assert.equal(productKey(m), key);
  }
});

/* ===================================================================== *
 * THE VARIANT LOOKUP'S brandHint
 * ===================================================================== */

test("brandHint is only stored when a unit ACTUALLY carries that brand", async () => {
  // It is read back by shopifyOrders.ts straight into
  // `where("brand", "==", hint)`. An INFERRED brand matches no document, so
  // an order for such a product would find nothing to reserve and raise an
  // unfulfillable alert for a phone sitting on the shelf.
  db.seed("user_data/ws1/inventory/a", phone({ brand: "", model: "", item: "iPhone 13" }));
  const shop = fakeShopify();
  await syncProductKey("ws1", KEY, shop.graphql, LOCATION, { db: store() });
  const lookup = db.writes.find(w => w.path.includes("/shopifyVariants/"))!;
  assert.equal(lookup.data.brandHint, "", "an inferred brand must not become a query value");
});

test("and it IS stored when the brand is really on the record", async () => {
  db.seed("user_data/ws1/inventory/a", phone());
  const shop = fakeShopify();
  await syncProductKey("ws1", KEY, shop.graphql, LOCATION, { db: store() });
  const lookup = db.writes.find(w => w.path.includes("/shopifyVariants/"))!;
  assert.equal(lookup.data.brandHint, "Apple");
});

/* ===================================================================== *
 * THE TRIGGER'S READ — see the shelf, or see nothing
 * ===================================================================== */

test("a BLANK stored brand narrows on nothing, so the whole shelf is read", async () => {
  // Since #259 a product's brand is usually inferred while the field is
  // blank. Narrowing on a blank reads NO documents, which is how a product
  // silently ends up with no members — the bug this PR is about, one step
  // earlier.
  assert.equal(narrowableBrand(undefined, { brand: "", item: "iPhone 15 Pro" }, "apple|iphone 15 pro"), undefined);
  assert.equal(narrowableBrand(undefined, { item: "iPhone 15 Pro" }, "apple|iphone 15 pro"), undefined);
  assert.equal(narrowableBrand(undefined, { brand: "   " }, "apple|iphone 15 pro"), undefined);
});

test("a stored brand that IS the key's brand narrows on it", async () => {
  assert.equal(narrowableBrand(undefined, { brand: "Apple" }, "apple|iphone 13"), "Apple");
  // Normalised for the comparison, stored verbatim for the query.
  assert.equal(narrowableBrand(undefined, { brand: " apple " }, "apple|iphone 13"), "apple");
});

test("a stored brand that DISAGREES with the key narrows on nothing", async () => {
  // A unit typed "Samsung" whose name reads as an iPhone would otherwise
  // narrow the iPhone product's read to Samsung documents and find none.
  assert.equal(narrowableBrand(undefined, { brand: "Samsung", item: "iPhone 13" }, "apple|iphone 13"), undefined);
});

test("and either side of the write can supply it", async () => {
  assert.equal(narrowableBrand({ brand: "Apple" }, { brand: "" }, "apple|iphone 13"), "Apple");
});

test("reading with NO hint sees a blank-brand unit; narrowing on a brand it lacks does not", async () => {
  // The read itself, end to end: the same unit, found or missed purely on
  // whether the query was narrowed.
  db.seed("user_data/ws1/inventory/i828", {
    kind: "device", sku: "FTT-000828", item: "iPhone 15 Pro", storage: "128GB",
    color: "Blue", condition: "Good", targetSalePrice: 650, deviceStatus: "ready",
  });

  const full = fakeShopify();
  assert.equal(
    await syncProductKey("ws1", "apple|iphone 15 pro", full.graphql, LOCATION, { db: store() }),
    "synced",
  );
  assert.match(db.reads.find(r => r.includes("inventory")) ?? "", /inventory$/, "expected an unnarrowed read");

  // AND WHAT A WRONG HINT ACTUALLY COSTS, which is worse than skipping.
  // The product has been pushed by now, so a read that finds no members
  // does not quietly do nothing — it concludes the product has sold out and
  // ZEROES EVERY VARIANT on the live store. A phone on the shelf, taken off
  // sale by a query that looked in the wrong place.
  db.writes.length = 0; db.reads.length = 0;
  const narrowed = fakeShopify({ existing: true });
  assert.equal(
    await syncProductKey("ws1", "apple|iphone 15 pro", narrowed.graphql, LOCATION, { brandHint: "Apple", db: store() }),
    "zeroed",
  );
  const zeroed = narrowed.op("SetInventory")[0].variables.input as { quantities: { quantity: number }[] };
  assert.equal(zeroed.quantities[0].quantity, 0, "a wrong hint takes live stock off sale");
});

/* ===================================================================== *
 * A RUN THAT DID NOTHING MUST NOT REPORT SUCCESS
 * ===================================================================== */

test("ALL SKIPPED WITH UNITS ELIGIBLE IS RECORDED AS AN ERROR", async () => {
  // The exact failure: 150 products, every one skipped, nothing failed, and
  // 33 units listable on the shelf. The panel showed "0 of 150 synced" and
  // there was nothing anywhere to say the sync had misbehaved.
  const out = syncRunSummary({ synced: 0, skipped: 150, failed: 0, eligible: 33, now: 7 });
  assert.match(String(out.lastError), /No eligible units matched their product key/);
  assert.match(String(out.lastError), /33 unit\(s\) are listable but 150 product\(s\)/);
  assert.equal(out.lastErrorAt, 7);
  assert.equal(out.lastSyncSkipped, 150);
  assert.equal(out.lastSyncEligible, 33);
});

test("but a shelf with genuinely nothing to list is NOT an error", async () => {
  // Everything skipped and nothing eligible is a quiet afternoon, not a bug.
  const out = syncRunSummary({ synced: 0, skipped: 150, failed: 0, eligible: 0, now: 7 });
  assert.equal(out.lastError, null);
});

test("and nor is a run that actually pushed something", async () => {
  const out = syncRunSummary({ synced: 12, skipped: 138, failed: 0, eligible: 33, now: 7 });
  assert.equal(out.lastError, null);
  assert.equal(out.lastSyncProducts, 12);
  assert.equal(out.lastSyncSkipped, 138);
});

test("a run with failures leaves the per-product error alone", async () => {
  // recordError has already written the real message and key; clearing it
  // here would replace "productSet refused: Handle is invalid" with nothing.
  const out = syncRunSummary({ synced: 3, skipped: 1, failed: 2, eligible: 9, now: 7 });
  assert.equal("lastError" in out, false);
  assert.equal(out.lastSyncFailed, 2);
});

test("every run records all three outcomes, whatever happened", async () => {
  for (const run of [
    { synced: 0, skipped: 0, failed: 0, eligible: 0, now: 1 },
    { synced: 5, skipped: 2, failed: 1, eligible: 9, now: 1 },
  ]) {
    const out = syncRunSummary(run);
    assert.equal(out.lastSyncProducts, run.synced);
    assert.equal(out.lastSyncSkipped, run.skipped);
    assert.equal(out.lastSyncFailed, run.failed);
  }
});

test("A SKIPPED PRODUCT IS NOT A SUCCESS", async () => {
  // Counting it as one is precisely how a sync that did nothing 150 times
  // reported 150 successes.
  assert.deepEqual(tallyOutcomes(["skipped", "skipped", "skipped"]), { synced: 0, skipped: 3 });
  assert.deepEqual(tallyOutcomes(["synced", "skipped"]), { synced: 1, skipped: 1 });
  assert.deepEqual(tallyOutcomes([]), { synced: 0, skipped: 0 });
});

test("but ZEROING a sold-out product IS — it is a push, not a no-op", async () => {
  assert.deepEqual(tallyOutcomes(["zeroed", "zeroed"]), { synced: 2, skipped: 0 });
});

test("storedBrandHint refuses a stored brand that disagrees with the product", async () => {
  // It goes straight into `where("brand", "==", hint)`. A unit typed
  // "Samsung" whose name reads as an iPhone would narrow the iPhone
  // product's read to Samsung documents and find none of it.
  db.seed("user_data/ws1/inventory/a", phone({ brand: "Samsung", model: "", item: "iPhone 13" }));
  const shop = fakeShopify();
  await syncProductKey("ws1", KEY, shop.graphql, LOCATION, { db: store() });
  const lookup = db.writes.find(w => w.path.includes("/shopifyVariants/"));
  assert.equal(lookup?.data.brandHint, "", "a disagreeing brand must not become a query value");
});

/* ===================================================================== *
 * THE @idempotent DIRECTIVE
 * ===================================================================== */

test("THE SetInventory DOCUMENT CARRIES THE DIRECTIVE", async () => {
  // Since API 2026-04 the mutation refuses to run without it, and this
  // project pins 2026-10. Without it every stock write came back "The
  // @idempotent directive is required for this mutation but was not
  // provided" — products created, eighteen drafts sitting at zero.
  db.seed("user_data/ws1/inventory/a", phone());
  const shop = fakeShopify();
  await syncProductKey("ws1", KEY, shop.graphql, LOCATION, { db: store(), storeDomain: "s.myshopify.com" });

  const call = shop.op("SetInventory")[0];
  assert.ok(call, "no inventory write was attempted");
  assert.match(call.query, /@idempotent\(key: \$idempotencyKey\)/);
  // Declared on the operation, or the variable is unused and the server
  // rejects the document.
  assert.match(call.query, /\$idempotencyKey: String!/);
  assert.match(String(call.variables.idempotencyKey), /^ftt-inv-[0-9a-f]{64}$/);
});

test("zeroing a sold-out product sends a key too, and a DIFFERENT one", async () => {
  // It is the same mutation, so it fails the same way without a key — and
  // its intent (everything to 0) is not the intent of the set that put stock
  // there, so it must not reuse that key.
  db.seed(STATE, { handle: "ftt-apple-iphone-13", hash: "x", syncedAt: 1, writeEpoch: 0 });
  const shop = fakeShopify({ existing: true });
  const outcome = await syncProductKey("ws1", KEY, shop.graphql, LOCATION, { db: store(), storeDomain: "s.myshopify.com" });
  assert.equal(outcome, "zeroed");

  const zeroCall = shop.op("SetInventory")[0];
  assert.match(String(zeroCall.variables.idempotencyKey), /^ftt-inv-[0-9a-f]{64}$/);
  const zeroedTo = (zeroCall.variables.input as { quantities: { quantity: number }[] }).quantities;
  assert.equal(zeroedTo[0].quantity, 0);

  // The same items at a non-zero count is a different intent and a different
  // key. Fresh fake so the two runs do not share recorded state.
  db = new FakeDb();
  db.seed("user_data/ws1/inventory/a", phone());
  const setShop = fakeShopify({ existing: true });
  await syncProductKey("ws1", KEY, setShop.graphql, LOCATION, { db: store(), storeDomain: "s.myshopify.com" });
  assert.notEqual(
    setShop.op("SetInventory")[0].variables.idempotencyKey,
    zeroCall.variables.idempotencyKey,
  );
});

test("THE OTHER MUTATIONS DO NOT GET ONE, because they do not take one", async () => {
  // Checked against the 2026-10 schema: neither `productSet` nor
  // `webhookSubscriptionCreate` carries the idempotency caution, and sending
  // the directive to a mutation that does not define it is a document the
  // server rejects outright. Asserted so a future "add it everywhere" tidy
  // cannot quietly break the sync.
  db.seed("user_data/ws1/inventory/a", phone());
  const shop = fakeShopify();
  await syncProductKey("ws1", KEY, shop.graphql, LOCATION, { db: store(), storeDomain: "s.myshopify.com" });

  const upsert = shop.op("UpsertProduct")[0];
  assert.ok(!upsert.query.includes("@idempotent"), "productSet must not carry the directive");
  assert.equal(upsert.variables.idempotencyKey, undefined);
  // And the read never does.
  assert.ok(!shop.op("ProductByHandle")[0].query.includes("@idempotent"));
});

/* ===================================================================== *
 * THE EIGHTEEN STUCK DRAFTS
 * ===================================================================== */

test("A PRODUCT WHOSE LAST SYNC FAILED AT THE INVENTORY STEP IS RETRIED", async () => {
  // This is what has to be true for Sync all to fill the existing drafts.
  // The failure throws inside upsertProduct, BEFORE the state document is
  // written — so no hash was ever stored, and the debounce has nothing to
  // match against. It is the absent hash that saves this, not the shared
  // `now`.
  db.seed("user_data/ws1/inventory/a", phone());
  const failing = async (query: string, variables: Record<string, unknown>) => {
    if (/ProductByHandle/.test(query)) return { data: { productByIdentifier: null } };
    if (/UpsertProduct/.test(query)) {
      const input = variables.input as { variants: { sku: string }[] };
      return {
        data: {
          productSet: {
            product: {
              id: "gid://shopify/Product/1",
              variants: { nodes: input.variants.map((v, i) => ({ id: `gid://shopify/ProductVariant/${i}`, sku: v.sku, inventoryItem: { id: `gid://shopify/InventoryItem/${i}` } })) },
            },
            userErrors: [],
          },
        },
      };
    }
    return {
      data: {
        inventorySetQuantities: {
          inventoryAdjustmentGroup: null,
          userErrors: [{ message: "The @idempotent directive is required for this mutation but was not provided." }],
        },
      },
    };
  };

  await assert.rejects(
    () => syncProductKey("ws1", KEY, failing, LOCATION, { db: store(), storeDomain: "s.myshopify.com" }),
    /@idempotent directive is required/,
  );
  // NOTHING was recorded as synced, which is what makes the retry possible.
  const state = db.docs.get(STATE);
  assert.equal(state, undefined, "a failed run must not store a hash");

  // And the retry goes straight through.
  const shop = fakeShopify();
  assert.equal(
    await syncProductKey("ws1", KEY, shop.graphql, LOCATION, { db: store(), storeDomain: "s.myshopify.com" }),
    "synced",
  );
  assert.equal(shop.op("SetInventory").length, 1);
});

test("a RETRY reuses the key; the next real change does not", async () => {
  // Reuse after a failure, regenerate after a success — Shopify's own rule.
  db.seed("user_data/ws1/inventory/a", phone());
  const first = fakeShopify();
  await syncProductKey("ws1", KEY, first.graphql, LOCATION, { db: store(), storeDomain: "s.myshopify.com", now: 1 });
  const firstKey = first.op("SetInventory")[0].variables.idempotencyKey;
  assert.equal(Number(db.docs.get(STATE)!.writeEpoch), 1, "a success must advance the epoch");

  // A second unit arrives: a genuinely different count, so a new key either
  // way — but the epoch has moved too.
  db.seed("user_data/ws1/inventory/b", phone());
  const second = fakeShopify();
  await syncProductKey("ws1", KEY, second.graphql, LOCATION, { db: store(), storeDomain: "s.myshopify.com", now: 999_999 });
  assert.notEqual(second.op("SetInventory")[0].variables.idempotencyKey, firstKey);

  // AND THE CASE A QUANTITY DIGEST ALONE CANNOT SEE: back to one unit, the
  // same intent as the very first write. A stable key would be the key
  // Shopify already applied, and the write would vanish.
  db.docs.delete("user_data/ws1/inventory/b");
  const third = fakeShopify();
  await syncProductKey("ws1", KEY, third.graphql, LOCATION, { db: store(), storeDomain: "s.myshopify.com", now: 1_999_999 });
  assert.notEqual(
    third.op("SetInventory")[0].variables.idempotencyKey, firstKey,
    "returning to an earlier quantity must not reuse the earlier key",
  );
});

test("A FAILED ATTEMPT AND ITS RETRY CARRY THE SAME KEY", async () => {
  // The directive's whole purpose. If the retry arrives under a new key,
  // Shopify treats it as a new operation — which for an absolute set is
  // harmless but means the protection does nothing at all, and the next
  // mutation this pattern is copied to may not be absolute.
  db.seed("user_data/ws1/inventory/a", phone());

  const keys: unknown[] = [];
  const mk = (failInventory: boolean) => async (query: string, variables: Record<string, unknown>) => {
    if (/ProductByHandle/.test(query)) return { data: { productByIdentifier: null } };
    if (/UpsertProduct/.test(query)) {
      const input = variables.input as { variants: { sku: string }[] };
      return {
        data: {
          productSet: {
            product: {
              id: "gid://shopify/Product/1",
              variants: { nodes: input.variants.map((v, i) => ({ id: `gid://shopify/ProductVariant/${i}`, sku: v.sku, inventoryItem: { id: `gid://shopify/InventoryItem/${i}` } })) },
            },
            userErrors: [],
          },
        },
      };
    }
    keys.push(variables.idempotencyKey);
    return failInventory
      ? { data: { inventorySetQuantities: { inventoryAdjustmentGroup: null, userErrors: [{ message: "upstream timeout" }] } } }
      : { data: { inventorySetQuantities: { inventoryAdjustmentGroup: { id: "g1" }, userErrors: [] } } };
  };

  await assert.rejects(() => syncProductKey("ws1", KEY, mk(true), LOCATION, { db: store(), storeDomain: "s.myshopify.com", now: 1 }));
  await syncProductKey("ws1", KEY, mk(false), LOCATION, { db: store(), storeDomain: "s.myshopify.com", now: 999_999 });

  assert.equal(keys.length, 2);
  assert.equal(keys[0], keys[1], "the retry of a failed write must reuse its key");
});

/* ===================================================================== *
 * A HANDLE NEVER MOVES
 * ===================================================================== */

/** A Shopify where exactly these handles already hold a product. */
function shopifyWithHandles(handles: string[], opts: { media?: boolean } = {}) {
  const calls: Call[] = [];
  const graphql = async (query: string, variables: Record<string, unknown>) => {
    const op = /mutation (\w+)|query (\w+)/.exec(query);
    const name = op?.[1] || op?.[2] || "unknown";
    calls.push({ op: name, query, variables });
    if (name === "ProductByHandle") {
      const asked = String((variables as { handle?: string }).handle ?? "");
      if (!handles.includes(asked)) return { data: { productByIdentifier: null } };
      return {
        data: {
          productByIdentifier: {
            id: "gid://shopify/Product/1",
            status: "ACTIVE",
            variants: { nodes: [] },
            media: { nodes: opts.media ? [{ id: "gid://shopify/MediaImage/1" }] : [] },
          },
        },
      };
    }
    if (name === "UpsertProduct") {
      const input = variables.input as { variants: { sku: string }[] };
      return {
        data: {
          productSet: {
            product: {
              id: "gid://shopify/Product/1",
              variants: {
                nodes: input.variants.map((v, i) => ({
                  id: `gid://shopify/ProductVariant/${i + 1}`,
                  sku: v.sku,
                  inventoryItem: { id: `gid://shopify/InventoryItem/${i + 1}` },
                })),
              },
            },
            userErrors: [],
          },
        },
      };
    }
    return { data: { inventorySetQuantities: { inventoryAdjustmentGroup: { id: "g" }, userErrors: [] } } };
  };
  return { graphql, calls, upserts: () => calls.filter(c => c.op === "UpsertProduct") };
}

const plus = (over: Record<string, unknown> = {}) => phone({
  brand: "", model: "", item: "iPhone 14+", ...over,
});

test("A RENAMED MODEL KEEPS WRITING TO THE HANDLE ALREADY ON THE STORE", async () => {
  // "iPhone 14+" now reads "iPhone 14 Plus", so the handle it derives is
  // `ftt-apple-iphone-14-plus` — but the live draft is at the old
  // `ftt-apple-iphone-14`. Writing to the new one would create a SECOND
  // product and leave the first advertising a phone that is sold.
  db.seed("user_data/ws1/inventory/a", plus());
  const shop = shopifyWithHandles(["ftt-apple-iphone-14"]);
  await syncProductKey("ws1", "apple|iphone 14 plus", shop.graphql, LOCATION, { db: store() });

  const input = shop.upserts()[0].variables.input as { handle: string };
  assert.equal(input.handle, "ftt-apple-iphone-14");
  assert.deepEqual(shop.upserts()[0].variables.identifier, { handle: "ftt-apple-iphone-14" });
  assert.equal(shop.upserts().length, 1);        // one product, not two
});

test("a Samsung that gained its Galaxy keeps its old handle too", async () => {
  db.seed("user_data/ws1/inventory/a", phone({
    brand: "", model: "", item: "Samsung S24 Ultra", color: "Titanium Blue",
  }));
  const shop = shopifyWithHandles(["ftt-samsung-s24-ultra"]);
  await syncProductKey("ws1", "samsung|galaxy s24 ultra", shop.graphql, LOCATION, { db: store() });
  assert.equal((shop.upserts()[0].variables.input as { handle: string }).handle,
    "ftt-samsung-s24-ultra");
});

test("with nothing at either handle, the new one is used", async () => {
  db.seed("user_data/ws1/inventory/a", plus());
  const shop = shopifyWithHandles([]);
  await syncProductKey("ws1", "apple|iphone 14 plus", shop.graphql, LOCATION, { db: store() });
  assert.equal((shop.upserts()[0].variables.input as { handle: string }).handle,
    "ftt-apple-iphone-14-plus");
});

test("AND A PRODUCT AT THE CURRENT HANDLE IS NOT SEARCHED FOR ELSEWHERE", async () => {
  db.seed("user_data/ws1/inventory/a", plus());
  const shop = shopifyWithHandles(["ftt-apple-iphone-14-plus", "ftt-apple-iphone-14"]);
  await syncProductKey("ws1", "apple|iphone 14 plus", shop.graphql, LOCATION, { db: store() });
  const reads = shop.calls.filter(c => c.op === "ProductByHandle");
  assert.equal(reads.length, 1);
  assert.equal((shop.upserts()[0].variables.input as { handle: string }).handle,
    "ftt-apple-iphone-14-plus");
});

/* ===================================================================== *
 * PICTURES
 * ===================================================================== */

const withPhoto = (colour: string, url: string, over: Record<string, unknown> = {}) => phone({
  color: colour,
  photos: [{ kind: "stock", url, credit: "Product image: manufacturer press image" }],
  ...over,
});

test("EACH COLOUR'S VARIANT CARRIES ITS OWN FILE", async () => {
  db.seed("user_data/ws1/inventory/a", withPhoto("Blue", "https://ftt/blue.jpg"));
  db.seed("user_data/ws1/inventory/b", withPhoto("Gold", "https://ftt/gold.jpg"));
  const shop = shopifyWithHandles([]);
  await syncProductKey("ws1", KEY, shop.graphql, LOCATION, { db: store() });

  const input = shop.upserts()[0].variables.input as {
    variants: { optionValues: { optionName: string; name: string }[]; file?: { originalSource: string } }[];
    files?: { originalSource: string }[];
  };
  const byColour = new Map(input.variants.map(v =>
    [v.optionValues.find(o => o.optionName === "Color")!.name, v.file?.originalSource]));
  assert.equal(byColour.get("Blue"), "https://ftt/blue.jpg");
  assert.equal(byColour.get("Gold"), "https://ftt/gold.jpg");

  // Both are also among the product's own media, which Shopify requires for
  // a variant to be allowed to point at one.
  const sources = (input.files ?? []).map(f => f.originalSource).sort();
  assert.deepEqual(sources, ["https://ftt/blue.jpg", "https://ftt/gold.jpg"]);
});

test("two colours sharing one render send one file, not two", async () => {
  // The library had only a colourless file for this model.
  db.seed("user_data/ws1/inventory/a", withPhoto("Blue", "https://ftt/one.jpg"));
  db.seed("user_data/ws1/inventory/b", withPhoto("Gold", "https://ftt/one.jpg"));
  const shop = shopifyWithHandles([]);
  await syncProductKey("ws1", KEY, shop.graphql, LOCATION, { db: store() });
  const input = shop.upserts()[0].variables.input as { files?: unknown[] };
  assert.equal((input.files ?? []).length, 1);
});

test("A PRODUCT THAT HAS MEDIA IS NOT SENT PICTURES — the owner's win", async () => {
  // `productSet` is declarative: a files list on every sync would overwrite a
  // better photo somebody uploaded in Shopify.
  db.seed("user_data/ws1/inventory/a", withPhoto("Blue", "https://ftt/blue.jpg"));
  const shop = shopifyWithHandles(["ftt-apple-iphone-13"], { media: true });
  await syncProductKey("ws1", KEY, shop.graphql, LOCATION, { db: store() });

  const input = shop.upserts()[0].variables.input as {
    files?: unknown[]; variants: { file?: unknown }[];
  };
  assert.equal(input.files, undefined);
  for (const v of input.variants) assert.equal(v.file, undefined);
});

test("BUT A DRAFT WITH NO MEDIA AT ALL GETS ITS FIRST IMAGE", async () => {
  // The nineteen live drafts. "On create only" would leave them blank for
  // ever, which is the thing this change exists to fix.
  db.seed("user_data/ws1/inventory/a", withPhoto("Blue", "https://ftt/blue.jpg"));
  const shop = shopifyWithHandles(["ftt-apple-iphone-13"], { media: false });
  await syncProductKey("ws1", KEY, shop.graphql, LOCATION, { db: store() });
  const input = shop.upserts()[0].variables.input as { files?: { originalSource: string }[] };
  assert.deepEqual((input.files ?? []).map(f => f.originalSource), ["https://ftt/blue.jpg"]);
});

test("the credit travels in the alt text, and a real photo carries none", async () => {
  db.seed("user_data/ws1/inventory/a", withPhoto("Blue", "https://ftt/blue.jpg"));
  db.seed("user_data/ws1/inventory/b", phone({
    color: "Gold", photos: [{ kind: "real", url: "https://ftt/shelf.jpg" }],
  }));
  const shop = shopifyWithHandles([]);
  await syncProductKey("ws1", KEY, shop.graphql, LOCATION, { db: store() });
  const input = shop.upserts()[0].variables.input as { files: { originalSource: string; alt: string }[] };
  const alt = new Map(input.files.map(f => [f.originalSource, f.alt]));
  assert.match(alt.get("https://ftt/blue.jpg")!, /manufacturer press image/);
  assert.equal(alt.get("https://ftt/shelf.jpg"), "Apple iPhone 13");
});
