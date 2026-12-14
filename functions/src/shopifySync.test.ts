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

import { Db, syncProductKey, shopifyInventorySync } from "./shopifySync";

/* ---------------- A Shopify that records rather than calls ---------------- */

const LOCATION = "gid://shopify/Location/9";

interface Call { op: string; variables: Record<string, unknown> }

function fakeShopify(opts: { existing?: boolean } = {}) {
  const calls: Call[] = [];
  const variantNode = (sku: string, n: number) => ({
    id: `gid://shopify/ProductVariant/${n}`, sku, inventoryItem: { id: `gid://shopify/InventoryItem/${n}` },
  });
  const graphql = async (query: string, variables: Record<string, unknown>) => {
    const op = /mutation (\w+)|query (\w+)/.exec(query);
    const name = op?.[1] || op?.[2] || "unknown";
    calls.push({ op: name, variables });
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
