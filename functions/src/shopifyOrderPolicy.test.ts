import { test } from "node:test";
import assert from "node:assert/strict";
import * as crypto from "crypto";
import * as fs from "fs";
import * as path from "path";
import {
  buildShopifyTransaction, candidatesFor, fifoPick, isAllocatable, isWebhookTopic,
  orderDateISO, parseOrder, releasePatch, reservePatch, reverseTransactionPatch,
  reversePatch, shopifyAuditEntry, shopifyTransactionId, soldPatch, topicEnum,
  unfulfillableAlert, verifyShopifyHmac, webhookDocId,
} from "./shopifyOrderPolicy";

/**
 * EVERY DECISION THE ORDER WEBHOOK MAKES, without a store or a database.
 *
 * shopifyOrders.test.ts covers the control flow — which writes happen, in
 * what order, and which do NOT. This file covers what the writes say.
 */

/* ---------------- Fixtures ---------------- */

const SECRET = "shpss_test_secret";

const unit = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: "u1",
  kind: "device",
  deviceType: "Phone",
  brand: "Apple",
  model: "iPhone 13",
  storage: "128GB",
  color: "Midnight",
  condition: "Good",
  date: "2026-10-01",
  targetSalePrice: 520,
  purchaseCost: 300,
  repairCost: 40,
  soldDate: "",
  ...over,
});

const KEY = "apple|iphone 13|128gb|midnight|good";

const orderBody = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: 5550001,
  name: "#1042",
  created_at: "2026-12-09T19:30:00-05:00",
  email: "buyer@example.com",
  total_tax: 67.60,
  customer: { first_name: "Dana", last_name: "Patel", phone: "905-555-0100" },
  line_items: [{
    id: 991,
    variant_id: 44551122,
    sku: "FTT-APPLE-IPHONE-13-128GB-MIDNIGHT-GOOD",
    title: "iPhone 13",
    quantity: 1,
    price: "520.00",
    tax_lines: [{ price: "67.60", rate: 0.13 }],
  }],
  ...over,
});

const signed = (body: unknown, secret = SECRET) => {
  const raw = Buffer.from(JSON.stringify(body), "utf8");
  return { raw, hmac: crypto.createHmac("sha256", secret).update(raw).digest("base64") };
};

/* ---------------- HMAC ---------------- */

test("a valid signature passes", () => {
  const { raw, hmac } = signed(orderBody());
  assert.equal(verifyShopifyHmac(raw, hmac, SECRET), true);
});

test("a tampered body fails", () => {
  const { hmac } = signed(orderBody());
  const tampered = Buffer.from(JSON.stringify(orderBody({ total_tax: 0 })), "utf8");
  assert.equal(verifyShopifyHmac(tampered, hmac, SECRET), false);
});

test("a signature made with the wrong secret fails", () => {
  const { raw } = signed(orderBody());
  const { hmac } = signed(orderBody(), "not-the-secret");
  assert.equal(verifyShopifyHmac(raw, hmac, SECRET), false);
});

test("a missing header fails, and does not throw", () => {
  const { raw } = signed(orderBody());
  assert.equal(verifyShopifyHmac(raw, undefined, SECRET), false);
  assert.equal(verifyShopifyHmac(raw, "", SECRET), false);
  assert.equal(verifyShopifyHmac(raw, null, SECRET), false);
});

test("a header of the wrong LENGTH fails cleanly rather than throwing", () => {
  // timingSafeEqual throws on buffers of different lengths. Without the
  // length guard this would be a 500 — which Shopify retries — instead of a
  // 401, which it does not.
  const { raw } = signed(orderBody());
  assert.doesNotThrow(() => verifyShopifyHmac(raw, "short", SECRET));
  assert.equal(verifyShopifyHmac(raw, "short", SECRET), false);
});

test("an empty secret fails: an unconfigured function accepts nothing", () => {
  const { raw, hmac } = signed(orderBody());
  assert.equal(verifyShopifyHmac(raw, hmac, ""), false);
});

test("the signature is over the RAW bytes, not a re-serialised body", () => {
  // Re-stringifying a parsed body changes key order and number formatting.
  const body = orderBody();
  const { hmac } = signed(body);
  const reserialised = Buffer.from(JSON.stringify(JSON.parse(JSON.stringify(
    { name: body.name, id: body.id },
  ))), "utf8");
  assert.equal(verifyShopifyHmac(reserialised, hmac, SECRET), false);
});

/* ---------------- Topics ---------------- */

test("only the three order topics are accepted", () => {
  assert.equal(isWebhookTopic("orders/create"), true);
  assert.equal(isWebhookTopic("orders/paid"), true);
  assert.equal(isWebhookTopic("orders/cancelled"), true);
  // `orders/updated` fires on a tag or a note and must not re-run allocation.
  assert.equal(isWebhookTopic("orders/updated"), false);
  assert.equal(isWebhookTopic("products/update"), false);
  assert.equal(isWebhookTopic(undefined), false);
});

test("topicEnum produces the GraphQL enum name", () => {
  assert.equal(topicEnum("orders/create"), "ORDERS_CREATE");
  assert.equal(topicEnum("orders/cancelled"), "ORDERS_CANCELLED");
});

/* ---------------- Parsing ---------------- */

test("the order is reduced to the fields we act on", () => {
  const order = parseOrder(orderBody())!;
  assert.equal(order.id, "5550001");
  assert.equal(order.name, "#1042");
  assert.equal(order.customerName, "Dana Patel");
  assert.equal(order.customerEmail, "buyer@example.com");
  assert.equal(order.totalTax, 67.6);
  assert.equal(order.lines.length, 1);
  assert.equal(order.lines[0].variantId, "44551122");
  assert.equal(order.lines[0].price, 520);
  assert.equal(order.lines[0].tax, 67.6);
});

test("an order with no id is not an order", () => {
  assert.equal(parseOrder({ name: "#1" }), undefined);
  assert.equal(parseOrder(undefined), undefined);
  assert.equal(parseOrder("{}"), undefined);
});

test("a zero-quantity line is dropped", () => {
  const order = parseOrder(orderBody({
    line_items: [{ id: 1, quantity: 0, price: "10.00" }, { id: 2, quantity: 2, price: "10.00" }],
  }))!;
  assert.equal(order.lines.length, 1);
  assert.equal(order.lines[0].quantity, 2);
});

test("the processing fee is 0 when Shopify does not send one", () => {
  // The known gap, asserted so it stays a known one. Net profit on a website
  // sale reads slightly high until the owner fills the fee in.
  assert.equal(parseOrder(orderBody())!.platformFee, 0);
});

test("the processing fee is read when the payload does carry it", () => {
  const order = parseOrder(orderBody({
    transactions: [{ kind: "sale", status: "success", fee: "15.38" }],
  }))!;
  assert.equal(order.platformFee, 15.38);
});

test("a refunded or failed transaction's fee is not counted", () => {
  const order = parseOrder(orderBody({
    transactions: [
      { kind: "refund", status: "success", fee: "9.99" },
      { kind: "sale", status: "failure", fee: "5.00" },
    ],
  }))!;
  assert.equal(order.platformFee, 0);
});

test("the sale's date is the STORE's calendar date, not UTC's", () => {
  // 19:30 in Brampton on the 9th is 00:30 UTC on the 10th. Converting
  // through a Date in a UTC function would book an evening sale to tomorrow.
  const order = parseOrder(orderBody())!;
  assert.equal(orderDateISO(order, Date.parse("2026-12-10T00:30:00Z")), "2026-12-09");
});

test("with no order timestamp at all the date falls back to now", () => {
  assert.equal(orderDateISO({ createdAt: "" }, Date.parse("2026-12-10T00:30:00Z")), "2026-12-10");
});

/* ---------------- Allocation ---------------- */

test("an eligible unit may be allocated", () => {
  assert.equal(isAllocatable(unit()), true);
});

test("a unit already claimed by another order may not", () => {
  assert.equal(isAllocatable(unit({ shopifyOrderId: "5550002" })), false);
});

test("a unit that is not for sale on the website may not", () => {
  assert.equal(isAllocatable(unit({ deviceStatus: "reserved" })), false);
  assert.equal(isAllocatable(unit({ soldDate: "2026-12-01" })), false);
  assert.equal(isAllocatable(unit({ targetSalePrice: 0 })), false);
  // No colour recorded: not listed, so not allocatable either. The set we
  // advertise and the set we allocate from are the same set.
  assert.equal(isAllocatable(unit({ color: "" })), false);
});

test("FIFO picks the oldest unit", () => {
  const picked = fifoPick([
    unit({ id: "new", date: "2026-12-01" }),
    unit({ id: "old", date: "2026-09-15" }),
    unit({ id: "mid", date: "2026-10-20" }),
  ], 1);
  assert.deepEqual(picked.map(p => p.id), ["old"]);
});

test("quantity 2 takes the two oldest, in order", () => {
  const picked = fifoPick([
    unit({ id: "c", date: "2026-12-01" }),
    unit({ id: "a", date: "2026-09-15" }),
    unit({ id: "b", date: "2026-10-20" }),
  ], 2);
  assert.deepEqual(picked.map(p => p.id), ["a", "b"]);
});

test("two units with the same intake date allocate deterministically", () => {
  const rows = [unit({ id: "z", date: "2026-09-15" }), unit({ id: "a", date: "2026-09-15" })];
  assert.deepEqual(fifoPick(rows, 1).map(p => p.id), ["a"]);
  assert.deepEqual(fifoPick([...rows].reverse(), 1).map(p => p.id), ["a"]);
});

test("asking for more than exists returns what there is, not an error", () => {
  assert.equal(fifoPick([unit()], 3).length, 1);
  assert.equal(fifoPick([], 1).length, 0);
  assert.equal(fifoPick([unit()], 0).length, 0);
});

test("only units of the asked-for group are candidates", () => {
  const rows = [
    unit({ id: "match" }),
    unit({ id: "other-colour", color: "Blue" }),
    unit({ id: "other-model", model: "iPhone 14" }),
    unit({ id: "taken", shopifyOrderId: "9" }),
  ];
  assert.deepEqual(candidatesFor(rows, KEY).map(r => r.id), ["match"]);
});

/* ---------------- The patches ---------------- */

test("reserving holds the unit and takes it off the website", () => {
  const patch = reservePatch({ id: "5550001", name: "#1042" }, unit({ listedPlatforms: ["shopify", "ebay"] }));
  assert.equal(patch.deviceStatus, "reserved");
  assert.equal(patch.shopifyOrderId, "5550001");
  assert.equal(patch.shopifyOrderName, "#1042");
  // 'shopify' goes; a hand-ticked eBay listing is the owner's and stays.
  assert.deepEqual(patch.listedPlatforms, ["ebay"]);
});

test("selling writes the same fields the till writes", () => {
  const order = parseOrder(orderBody())!;
  const patch = soldPatch(order, order.lines[0], {
    soldDate: "2026-12-09", unitTax: 67.6, transactionId: "shopify-5550001",
  });
  assert.equal(patch.deviceStatus, "sold");
  assert.equal(patch.soldDate, "2026-12-09");
  assert.equal(patch.soldTo, "Dana Patel");
  assert.equal(patch.salePrice, 520);
  assert.equal(patch.platformName, "Shopify");
  assert.equal(patch.taxCollected, 67.6);
  assert.equal(patch.transactionId, "shopify-5550001");
  assert.deepEqual(patch.listedPlatforms, []);
});

test("releasing puts the unit back and clears the order, but not the listing flag", () => {
  const patch = releasePatch();
  assert.equal(patch.deviceStatus, "ready");
  assert.equal(patch.shopifyOrderId, "");
  assert.equal(patch.shopifyOrderName, "");
  // The sync trigger owns listedPlatforms. Two writers for one field means
  // the one that loses is the one telling the truth.
  assert.equal("listedPlatforms" in patch, false);
});

/**
 * THE SOURCE SCAN. A Shopify refund and a counter refund must leave a device
 * in the same state, and the compiler cannot see that services/firestoreDb.ts
 * and this file agree — they are different subprojects and one of them never
 * imports the other. So the test reads the till's own return path and asserts
 * every device field it writes is written here too.
 */
test("the reversal writes exactly the device fields returnSale writes", () => {
  const src = fs.readFileSync(
    path.join(__dirname, "..", "..", "services", "firestoreDb.ts"), "utf8",
  );
  const fn = src.slice(src.indexOf("export async function returnSale"));
  const body = fn.slice(0, fn.indexOf("await batch.commit();"));
  const resell = /payload\.resellDevices\.forEach\([\s\S]*?\{ merge: true \}/.exec(body);
  assert.ok(resell, "could not find returnSale's resell-device write — has it moved?");

  const patch = reversePatch();
  for (const field of ["soldDate", "soldTo", "salePrice", "deviceStatus", "transactionId"]) {
    assert.ok(resell![0].includes(`${field}:`), `returnSale no longer writes ${field}`);
    assert.ok(field in patch, `the Shopify reversal does not write ${field}`);
  }
  assert.equal(patch.deviceStatus, "ready");
  assert.equal(patch.salePrice, 0);
});

test("the reversed transaction is stamped the way a return is", () => {
  const patch = reverseTransactionPatch(1_765_000_000_000, 587.6);
  assert.equal(patch.status, "returned");
  assert.equal(patch.returnedAt, 1_765_000_000_000);
  assert.equal(patch.refundAmount, 587.6);
});

/* ---------------- The sales transaction ---------------- */

test("the transaction id is derived from the order, so writing it twice overwrites", () => {
  assert.equal(shopifyTransactionId("5550001"), "shopify-5550001");
  assert.equal(shopifyTransactionId("5550001"), shopifyTransactionId("5550001"));
});

test("one order becomes one sale with the right money", () => {
  const order = parseOrder(orderBody())!;
  const tx = buildShopifyTransaction(
    order,
    [{ item: unit(), line: order.lines[0] }],
    { soldDate: "2026-12-09", now: 1 },
  );
  assert.equal(tx.id, "shopify-5550001");
  assert.equal(tx.date, "2026-12-09");
  assert.equal(tx.platformName, "Shopify");
  assert.equal(tx.subtotal, 520);
  assert.equal(tx.tax, 67.6);
  assert.equal(tx.totalPaid, 587.6);
  assert.equal(tx.purchaseCost, 300);
  assert.equal(tx.repairCost, 40);
  assert.equal(tx.totalCost, 340);
  // subtotal − totalCost − platformFee, exactly as hooks/useCheckout.ts.
  assert.equal(tx.netProfit, 180);
  assert.equal((tx.lines as unknown[]).length, 1);
});

test("two units in one order are two lines on one sale", () => {
  const order = parseOrder(orderBody({
    total_tax: 135.2,
    line_items: [{
      id: 991, variant_id: 44551122, sku: "FTT-X", title: "iPhone 13",
      quantity: 2, price: "520.00", tax_lines: [{ price: "135.20" }],
    }],
  }))!;
  const tx = buildShopifyTransaction(order, [
    { item: unit({ id: "a" }), line: order.lines[0] },
    { item: unit({ id: "b" }), line: order.lines[0] },
  ], { soldDate: "2026-12-09", now: 1 });
  assert.equal(tx.subtotal, 1040);
  assert.equal(tx.purchaseCost, 600);
  assert.equal(tx.netProfit, 1040 - 680);
  assert.equal((tx.lines as unknown[]).length, 2);
});

test("a processing fee, when known, comes off net profit and nothing else", () => {
  const order = parseOrder(orderBody({
    transactions: [{ kind: "sale", status: "success", fee: "15.38" }],
  }))!;
  const tx = buildShopifyTransaction(order, [{ item: unit(), line: order.lines[0] }],
    { soldDate: "2026-12-09", now: 1 });
  assert.equal(tx.platformFee, 15.38);
  assert.equal(tx.subtotal, 520, "revenue must not be reduced by a fee");
  assert.equal(tx.totalPaid, 587.6, "what the customer paid must not move");
  assert.equal(tx.netProfit, 520 - 340 - 15.38);
});

test("no payment method is claimed for a website sale", () => {
  const order = parseOrder(orderBody())!;
  const tx = buildShopifyTransaction(order, [{ item: unit(), line: order.lines[0] }],
    { soldDate: "2026-12-09", now: 1 });
  assert.equal("paymentMethod" in tx, false);
  assert.equal("shippingCost" in tx, false);
});

/* ---------------- The alert ---------------- */

test("an unfulfillable line produces one stable alert", () => {
  const order = parseOrder(orderBody())!;
  const a = unfulfillableAlert(order, order.lines[0], { now: 7, shortBy: 1 });
  const b = unfulfillableAlert(order, order.lines[0], { now: 9, shortBy: 1 });
  assert.equal(a.id, b.id, "a retry must rewrite the alert, not stack a second");
  assert.equal(a.orderName, "#1042");
  assert.equal(a.shortBy, 1);
  assert.equal(a.description, "iPhone 13");
});

/* ---------------- Audit + idempotency ---------------- */

test("every state change names shopify as the actor, not a person", () => {
  const e = shopifyAuditEntry({
    id: "e1", now: 5, action: "shopify.order.reserve", entityId: "u1", orderName: "#1042",
  });
  assert.equal(e.userId, "shopify");
  assert.equal(e.action, "shopify.order.reserve");
  assert.equal(e.entityType, "inventory");
  assert.equal(e.entityId, "u1");
  assert.deepEqual(e.after, { shopifyOrderName: "#1042" });
});

test("the webhook id is sanitised into a document id", () => {
  assert.equal(webhookDocId("b54557e4-bc9f-4b9d-9a4f-000000000000"), "b54557e4-bc9f-4b9d-9a4f-000000000000");
  assert.equal(webhookDocId("a/b"), "a-b");
  assert.equal(webhookDocId(undefined), "");
});
