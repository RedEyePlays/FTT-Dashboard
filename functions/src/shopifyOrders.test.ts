import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";

/**
 * THE ORDER WEBHOOK'S CONTROL FLOW, WITH A FAKE FIRESTORE.
 *
 * shopifyOrderPolicy.test.ts covers every decision; this covers the part
 * that cannot be made pure — which documents are written, in what order, and
 * above all which are NOT.
 *
 * The fake models the one Firestore behaviour this design actually leans on:
 * a transaction that reads a document somebody else writes before it commits
 * is RETRIED. Without that, "two concurrent orders for the last unit" would
 * be a test of nothing.
 */

/* ---------------- A Firestore small enough to reason about ---------------- */

interface Row { path: string; data: Record<string, unknown>; version: number }

let genCounter = 0;

class FakeDb {
  rows = new Map<string, Row>();
  writes: { path: string; data: Record<string, unknown> }[] = [];
  /** Runs once, inside the first attempt of the next transaction. */
  interleave?: () => Promise<void>;
  txAttempts = 0;

  seed(path: string, data: Record<string, unknown>) {
    this.rows.set(path, { path, data, version: 0 });
  }

  private put(path: string, data: Record<string, unknown>, merge: boolean) {
    const prev = this.rows.get(path);
    this.writes.push({ path, data });
    this.rows.set(path, {
      path,
      data: merge ? { ...(prev?.data ?? {}), ...data } : { ...data },
      version: (prev?.version ?? 0) + 1,
    });
  }

  private children(prefix: string): Row[] {
    const out: Row[] = [];
    for (const [path, row] of this.rows) {
      if (!path.startsWith(`${prefix}/`)) continue;
      if (path.slice(prefix.length + 1).includes("/")) continue;
      out.push(row);
    }
    return out;
  }

  collection(prefix: string): any {
    const self = this;
    const make = (field?: string, value?: unknown, cap?: number) => ({
      where: (f: string, _op: string, v: unknown) => make(f, v, cap),
      limit: (n: number) => make(field, value, n),
      // `collection("_ids").doc().id` is how the Admin SDK mints an id
      // without writing anything — which is what the audit entries use.
      doc: (id?: string) => {
        const generated = id ?? `gen${++genCounter}`;
        const ref = self.doc(`${prefix}/${generated}`);
        ref.id = generated;
        return ref;
      },
      get: async () => {
        let rows = self.children(prefix);
        if (field) rows = rows.filter(r => r.data[field] === value);
        if (cap != null) rows = rows.slice(0, cap);
        return {
          docs: rows.map(r => ({
            id: r.path.split("/").pop()!,
            ref: self.doc(r.path),
            data: () => r.data,
          })),
        };
      },
    });
    return make();
  }

  doc(path: string): any {
    const self = this;
    return {
      __path: path,
      get: async () => {
        const row = self.rows.get(path);
        return { exists: !!row, id: path.split("/").pop()!, data: () => row?.data };
      },
      set: async (data: Record<string, unknown>, opts?: { merge?: boolean }) => {
        self.put(path, data, !!opts?.merge);
      },
      create: async (data: Record<string, unknown>) => {
        if (self.rows.has(path)) throw new Error("ALREADY_EXISTS");
        self.put(path, data, false);
      },
      delete: async () => { self.rows.delete(path); },
    };
  }

  batch(): any {
    const ops: { path: string; data: Record<string, unknown>; merge: boolean }[] = [];
    const self = this;
    return {
      set: (ref: any, data: Record<string, unknown>, o?: { merge?: boolean }) =>
        ops.push({ path: ref.__path, data, merge: !!o?.merge }),
      commit: async () => { for (const op of ops) self.put(op.path, op.data, op.merge); },
    };
  }

  /**
   * A transaction with the one property the allocation relies on: if a
   * document it READ changes before it commits, the whole thing runs again
   * against the new state. That is what makes two orders for the last unit
   * end with one reservation and one alert.
   */
  async runTransaction<T>(fn: (tx: any) => Promise<T>): Promise<T> {
    for (let attempt = 0; attempt < 5; attempt++) {
      this.txAttempts++;
      const readVersions = new Map<string, number>();
      const staged: { path: string; data: Record<string, unknown>; merge: boolean }[] = [];
      const self = this;
      const tx = {
        getAll: async (...refs: any[]) => refs.map(r => {
          const row = self.rows.get(r.__path);
          readVersions.set(r.__path, row?.version ?? -1);
          return { exists: !!row, id: r.__path.split("/").pop()!, data: () => row?.data };
        }),
        get: async (ref: any) => {
          const row = self.rows.get(ref.__path);
          readVersions.set(ref.__path, row?.version ?? -1);
          return { exists: !!row, id: ref.__path.split("/").pop()!, data: () => row?.data };
        },
        set: (ref: any, data: Record<string, unknown>, o?: { merge?: boolean }) =>
          staged.push({ path: ref.__path, data, merge: !!o?.merge }),
      };

      const result = await fn(tx);

      if (attempt === 0 && this.interleave) {
        const run = this.interleave;
        this.interleave = undefined;
        await run();
      }

      const conflicted = [...readVersions].some(([path, v]) => (this.rows.get(path)?.version ?? -1) !== v);
      if (conflicted) continue;                       // somebody else got there: run again
      for (const op of staged) this.put(op.path, op.data, op.merge);
      return result;
    }
    throw new Error("transaction gave up after 5 attempts");
  }
}

let db: FakeDb;
const store = () => db as unknown as Db;
const WS = "ws1";

import { Db, handleDelivery, processOrder } from "./shopifyOrders";
import { parseOrder } from "./shopifyOrderPolicy";

/* ---------------- Fixtures ---------------- */

const KEY = "apple|iphone 13|128gb|midnight|good";
const SKU = "FTT-APPLE-IPHONE-13-128GB-MIDNIGHT-GOOD";

const seedUnit = (id: string, over: Record<string, unknown> = {}) => {
  db.seed(`user_data/${WS}/inventory/${id}`, {
    kind: "device", deviceType: "Phone",
    brand: "Apple", model: "iPhone 13", storage: "128GB", color: "Midnight", condition: "Good",
    date: "2026-10-01", targetSalePrice: 520, purchaseCost: 300, repairCost: 40,
    soldDate: "", sku: `PHN-${id}`, listedPlatforms: ["shopify"],
    ...over,
  });
};

const seedVariant = () => {
  db.seed(`user_data/${WS}/shopifyVariants/44551122`, {
    variantId: "44551122", groupKey: KEY, productKey: "apple|iphone 13",
    handle: "ftt-apple-iphone-13", sku: SKU, brandHint: "Apple",
  });
};

const order = (over: Record<string, unknown> = {}, lineOver: Record<string, unknown> = {}) =>
  parseOrder({
    id: 5550001, name: "#1042", created_at: "2026-12-09T19:30:00-05:00",
    email: "buyer@example.com", total_tax: 67.60,
    customer: { first_name: "Dana", last_name: "Patel" },
    line_items: [{
      id: 991, variant_id: 44551122, sku: SKU, title: "iPhone 13",
      quantity: 1, price: "520.00", tax_lines: [{ price: "67.60" }],
      ...lineOver,
    }],
    ...over,
  })!;

const inv = (id: string) => db.rows.get(`user_data/${WS}/inventory/${id}`)?.data ?? {};
const alerts = () => [...db.rows.values()].filter(r => r.path.includes("/shopifyOrderAlerts/"));
const audits = () => [...db.rows.values()].filter(r => r.path.includes("/auditLogs/"));
const sales = () => [...db.rows.values()].filter(r => r.path.includes("/salesTransactions/"));

beforeEach(() => { db = new FakeDb(); });

/* ---------------- orders/create ---------------- */

test("a new order reserves the oldest eligible unit and nothing else", async () => {
  seedVariant();
  seedUnit("new", { date: "2026-12-01" });
  seedUnit("old", { date: "2026-09-15" });

  const outcome = await processOrder(WS, "orders/create", order(), { db: store() });

  assert.equal(outcome, "reserved 1");
  assert.equal(inv("old").deviceStatus, "reserved");
  assert.equal(inv("old").shopifyOrderName, "#1042");
  assert.deepEqual(inv("old").listedPlatforms, []);
  assert.equal(inv("new").deviceStatus, undefined, "the newer unit must be untouched");
  assert.equal(alerts().length, 0);
});

test("quantity 2 reserves two units", async () => {
  seedVariant();
  seedUnit("a", { date: "2026-09-15" });
  seedUnit("b", { date: "2026-10-20" });
  seedUnit("c", { date: "2026-12-01" });

  await processOrder(WS, "orders/create", order({}, { quantity: 2 }), { db: store() });

  assert.equal(inv("a").deviceStatus, "reserved");
  assert.equal(inv("b").deviceStatus, "reserved");
  assert.equal(inv("c").deviceStatus, undefined);
  assert.equal(alerts().length, 0);
});

test("an empty group writes an alert, does not throw, and reserves nothing", async () => {
  seedVariant();                       // the product was pushed, but the shelf is bare

  const outcome = await processOrder(WS, "orders/create", order(), { db: store() });

  assert.equal(outcome, "reserved 0, short 1");
  assert.equal(alerts().length, 1);
  assert.equal(alerts()[0].data.orderName, "#1042");
  assert.equal(alerts()[0].data.shortBy, 1);
});

test("a partly fillable line reserves what it can AND raises the shortfall", async () => {
  seedVariant();
  seedUnit("only-one");

  const outcome = await processOrder(WS, "orders/create", order({}, { quantity: 3 }), { db: store() });

  assert.equal(outcome, "reserved 1, short 2");
  assert.equal(inv("only-one").deviceStatus, "reserved");
  assert.equal(alerts()[0].data.shortBy, 2);
});

test("two concurrent orders for the last unit: one reserved, one alert", async () => {
  seedVariant();
  seedUnit("last");

  // The second order runs to completion INSIDE the first one's transaction,
  // before it commits — which is exactly the race this design exists for.
  db.interleave = async () => {
    await processOrder(WS, "orders/create",
      order({ id: 5550002, name: "#1043" }), { db: store() });
  };

  await processOrder(WS, "orders/create", order(), { db: store() });

  const held = inv("last");
  assert.equal(held.deviceStatus, "reserved");
  // Whoever won, exactly ONE order holds it, and the other got an alert.
  assert.ok(["#1042", "#1043"].includes(String(held.shopifyOrderName)));
  assert.equal(alerts().length, 1, "the loser must get exactly one alert");
  assert.notEqual(alerts()[0].data.orderName, held.shopifyOrderName);
  assert.ok(db.txAttempts > 2, "the losing transaction must have been retried");
});

test("a line for a variant we never pushed is ignored, not alerted", async () => {
  // The owner sells other things on the same store; a t-shirt is not our
  // problem and must not raise an inventory alert.
  seedUnit("a");
  const outcome = await processOrder(WS, "orders/create", order(), { db: store() });
  assert.equal(outcome, "reserved 0");
  assert.equal(alerts().length, 0);
  assert.equal(inv("a").deviceStatus, undefined);
});

test("a unit already held by another order is not taken again", async () => {
  seedVariant();
  seedUnit("held", { date: "2026-09-01", deviceStatus: "reserved", shopifyOrderId: "999" });
  seedUnit("free", { date: "2026-11-01" });

  await processOrder(WS, "orders/create", order(), { db: store() });

  assert.equal(inv("held").shopifyOrderId, "999");
  assert.equal(inv("free").deviceStatus, "reserved");
});

test("every reservation is audited", async () => {
  seedVariant();
  seedUnit("a");
  await processOrder(WS, "orders/create", order(), { db: store() });
  const entry = audits().find(a => a.data.action === "shopify.order.reserve");
  assert.ok(entry, "no audit entry for the reservation");
  assert.equal(entry!.data.userId, "shopify");
  assert.equal(entry!.data.entityId, "a");
});

/* ---------------- orders/paid ---------------- */

test("paying marks the held units sold and writes ONE sales transaction", async () => {
  seedVariant();
  seedUnit("a");
  await processOrder(WS, "orders/create", order(), { db: store() });
  const outcome = await processOrder(WS, "orders/paid", order(), { db: store() });

  assert.equal(outcome, "sold 1");
  assert.equal(inv("a").deviceStatus, "sold");
  assert.equal(inv("a").soldDate, "2026-12-09");
  assert.equal(inv("a").soldTo, "Dana Patel");
  assert.equal(inv("a").salePrice, 520);
  assert.equal(inv("a").platformName, "Shopify");
  assert.equal(inv("a").taxCollected, 67.6);

  assert.equal(sales().length, 1);
  const tx = sales()[0].data;
  assert.equal(tx.subtotal, 520);
  assert.equal(tx.tax, 67.6);
  assert.equal(tx.netProfit, 180);
  assert.equal(tx.platformName, "Shopify");
});

test("the same order paid twice still leaves exactly one sale", async () => {
  // The id ledger stops this upstream, but the derived transaction id is the
  // belt to that braces: even if a delivery slips through twice, the second
  // write overwrites the first rather than booking the money again.
  seedVariant();
  seedUnit("a");
  await processOrder(WS, "orders/create", order(), { db: store() });
  await processOrder(WS, "orders/paid", order(), { db: store() });
  await processOrder(WS, "orders/paid", order(), { db: store() });

  assert.equal(sales().length, 1);
  assert.equal(sales()[0].data.subtotal, 520);
});

test("paid with nothing reserved reserves first, then sells", async () => {
  // A store that captures payment at checkout can deliver both webhooks at
  // once; orders/paid must not quietly book nothing.
  seedVariant();
  seedUnit("a");
  const outcome = await processOrder(WS, "orders/paid", order(), { db: store() });
  assert.equal(outcome, "sold 1");
  assert.equal(inv("a").deviceStatus, "sold");
});

test("tax is split across two units by what each cost", async () => {
  seedVariant();
  db.seed(`user_data/${WS}/shopifyVariants/44551133`, {
    variantId: "44551133", groupKey: "apple|iphone 13|256gb|midnight|good",
    sku: "FTT-APPLE-IPHONE-13-256GB-MIDNIGHT-GOOD", brandHint: "Apple",
  });
  seedUnit("cheap");
  seedUnit("dear", { storage: "256GB", targetSalePrice: 780 });

  const two = order({ total_tax: 130 }, {});
  two.lines.push({
    id: "992", variantId: "44551133", sku: "FTT-APPLE-IPHONE-13-256GB-MIDNIGHT-GOOD",
    title: "iPhone 13", quantity: 1, price: 780, tax: 0,
  });

  await processOrder(WS, "orders/create", two, { db: store() });
  await processOrder(WS, "orders/paid", two, { db: store() });

  const cheapTax = Number(inv("cheap").taxCollected);
  const dearTax = Number(inv("dear").taxCollected);
  assert.ok(dearTax > cheapTax, "the dearer phone must carry more tax");
  assert.equal(Math.round((cheapTax + dearTax) * 100) / 100, 130);
});

/* ---------------- orders/cancelled ---------------- */

test("cancelling a reservation puts the unit back on the shelf", async () => {
  seedVariant();
  seedUnit("a");
  await processOrder(WS, "orders/create", order(), { db: store() });
  const outcome = await processOrder(WS, "orders/cancelled", order(), { db: store() });

  assert.equal(outcome, "released 1, reversed 0");
  assert.equal(inv("a").deviceStatus, "ready");
  assert.equal(inv("a").shopifyOrderId, "");
  assert.equal(inv("a").shopifyOrderName, "");
  assert.equal(sales().length, 0);
});

test("cancelling a PAID order reverses it the way a return does", async () => {
  seedVariant();
  seedUnit("a");
  await processOrder(WS, "orders/create", order(), { db: store() });
  await processOrder(WS, "orders/paid", order(), { db: store() });
  const outcome = await processOrder(WS, "orders/cancelled", order(), { db: store() });

  assert.equal(outcome, "released 0, reversed 1");
  assert.equal(inv("a").deviceStatus, "ready");
  assert.equal(inv("a").soldDate, "");
  assert.equal(inv("a").soldTo, "");
  assert.equal(inv("a").salePrice, 0);
  assert.equal(inv("a").transactionId, "");

  const tx = sales()[0].data;
  assert.equal(tx.status, "returned");
  assert.equal(tx.refundAmount, 587.6);
  assert.ok(tx.returnedAt, "a reversal must be stamped with when");
});

test("cancelling resolves the alert the order raised", async () => {
  seedVariant();
  seedUnit("a");
  await processOrder(WS, "orders/create", order({}, { quantity: 2 }), { db: store() });
  assert.equal(alerts()[0].data.resolvedAt, undefined);

  await processOrder(WS, "orders/cancelled", order({}, { quantity: 2 }), { db: store() });
  assert.ok(alerts()[0].data.resolvedAt, "a cancelled order's alert is moot");
});

test("cancelling an order we never saw does nothing at all", async () => {
  seedVariant();
  seedUnit("a");
  const before = db.writes.length;
  const outcome = await processOrder(WS, "orders/cancelled", order(), { db: store() });
  assert.equal(outcome, "nothing to release");
  assert.equal(db.writes.length, before, "no writes for an unknown order");
});

test("releasing does NOT re-add the shopify listing flag", async () => {
  // The sync trigger owns listedPlatforms; writing it here too would give one
  // field two writers, and the loser would be the one telling the truth.
  seedVariant();
  seedUnit("a");
  await processOrder(WS, "orders/create", order(), { db: store() });
  await processOrder(WS, "orders/cancelled", order(), { db: store() });
  assert.deepEqual(inv("a").listedPlatforms, [], "the trigger relists it, not this");
});

/* ---------------- Idempotency ---------------- */

test("the same webhook id twice gives ONE reservation and ONE sale", async () => {
  // Shopify retries anything it did not hear a 2xx for, and occasionally
  // re-sends one it did. A retry that reserved a second handset would be
  // worse than one that did nothing.
  seedVariant();
  seedUnit("a", { date: "2026-09-01" });
  seedUnit("b", { date: "2026-10-01" });

  const first = await handleDelivery(WS, "orders/create", order(), "delivery-1", { db: store() });
  const again = await handleDelivery(WS, "orders/create", order(), "delivery-1", { db: store() });

  assert.equal(first, "reserved 1");
  assert.equal(again, "already processed");
  assert.equal(inv("a").deviceStatus, "reserved");
  assert.equal(inv("b").deviceStatus, undefined, "the retry must not take a second phone");

  await handleDelivery(WS, "orders/paid", order(), "delivery-2", { db: store() });
  await handleDelivery(WS, "orders/paid", order(), "delivery-2", { db: store() });
  assert.equal(sales().length, 1);
});

test("a DIFFERENT delivery about the same order still runs — create then paid", async () => {
  // The ledger is keyed on the DELIVERY, not the order: two genuinely
  // different events about one order must both be processed.
  seedVariant();
  seedUnit("a");
  await handleDelivery(WS, "orders/create", order(), "d1", { db: store() });
  const paid = await handleDelivery(WS, "orders/paid", order(), "d2", { db: store() });
  assert.equal(paid, "sold 1");
  assert.equal(inv("a").deviceStatus, "sold");
});

test("a delivery that FAILS releases its ledger entry so the retry can work", async () => {
  // Keeping it would turn one transient Firestore failure into an order
  // that is silently never processed.
  seedVariant();
  seedUnit("a");

  const broken = {
    ...store(),
    collection: () => { throw new Error("Firestore unavailable"); },
    doc: (p: string) => db.doc(p),
  } as unknown as Db;

  await assert.rejects(
    () => handleDelivery(WS, "orders/create", order(), "d1", { db: broken }),
    /Firestore unavailable/,
  );
  assert.equal(db.rows.has(`user_data/${WS}/shopifyWebhooks/d1`), false,
    "the ledger entry must be gone so Shopify's retry can do the work");

  // And the retry, against a working database, does.
  const retry = await handleDelivery(WS, "orders/create", order(), "d1", { db: store() });
  assert.equal(retry, "reserved 1");
});
