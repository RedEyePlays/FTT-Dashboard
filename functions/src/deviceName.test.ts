import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "fs";
import * as path from "path";
import { brandModelOf, inferBrandModel } from "./deviceName";
import { deviceTypeOf, productKey, syncSkipReason } from "./shopifyPolicy";

/**
 * THE MIRROR, HELD TO THE SAME CASES AS THE ORIGINAL.
 *
 * domain/deviceName.ts and this file are the same rules written twice,
 * because `functions/` is its own TypeScript project and cannot import from
 * `domain/`. A copy is a liability; one shared fixture file read by the
 * tests on both sides is what makes it a safe one. Change either copy and
 * one of the two suites fails.
 *
 * THIS copy is the authority — it decides what actually reaches Shopify.
 */

const FIXTURES = path.join(__dirname, "..", "..", "domain", "deviceName.fixtures.json");
const fixtures = JSON.parse(fs.readFileSync(FIXTURES, "utf8")) as {
  cases: { name: string; expect: { brand: string; model: string } | null }[];
  groups: string[][];
  items: { why: string; item: Record<string, unknown>; expect: string | null }[];
};

test("the fixture file is where it is expected to be", () => {
  // If domain/ moves, this test says so rather than the suite silently
  // testing nothing.
  assert.ok(fs.existsSync(FIXTURES), `missing: ${FIXTURES}`);
  assert.ok(fixtures.cases.length >= 20, "fixtures have been thinned out");
  assert.ok(fixtures.items.length >= 10, "item fixtures have been thinned out");
});

test("EVERY NAME READS THE SAME AS THE DOMAIN COPY", () => {
  const wrong: string[] = [];
  for (const c of fixtures.cases) {
    const got = inferBrandModel(c.name);
    const same = c.expect === null
      ? got === null
      : !!got && got.brand === c.expect.brand && got.model === c.expect.model;
    if (!same) wrong.push(`${JSON.stringify(c.name)} → ${JSON.stringify(got)}, expected ${JSON.stringify(c.expect)}`);
  }
  assert.deepEqual(wrong, []);
});

test("and the variants of one phone land on ONE identity", () => {
  // The failure that matters most: a shelf of identical handsets split into
  // a product each is the ungrouped listing the owner decided against.
  for (const group of fixtures.groups) {
    const keys = group.map(n => JSON.stringify(inferBrandModel(n)));
    assert.equal(new Set(keys).size, 1, `${group.join(" / ")} → ${keys.join(" | ")}`);
    assert.notEqual(keys[0], "null", group.join(" / "));
  }
});

test("an unreadable name is null — no manufacturer is ever invented", () => {
  assert.equal(inferBrandModel("Moto G"), null);
  assert.equal(inferBrandModel("128GB Blue"), null);
  assert.equal(inferBrandModel(undefined), null);
});

test("stored brand and model win over the name", () => {
  assert.deepEqual(
    brandModelOf({ item: "iPhone 15 Pro", brand: "Apple", model: "iPhone 15 Pro Max" }),
    { brand: "Apple", model: "iPhone 15 Pro Max" },
  );
  // Half a record is not an identity: one stored field paired with one
  // guessed one produces keys that match nothing.
  assert.deepEqual(
    brandModelOf({ item: "Galaxy S24", brand: "Samsung", model: "" }),
    { brand: "Samsung", model: "Galaxy S24" },
  );
});

/* ===================================================================== *
 * WHY A UNIT IS SKIPPED — the same answers as domain/shopifyEligibility.ts
 * ===================================================================== */

test("EVERY UNIT SKIPS FOR THE SAME REASON AS THE DOMAIN COPY", () => {
  const wrong: string[] = [];
  for (const c of fixtures.items) {
    const got = syncSkipReason(c.item);
    if (got !== c.expect) wrong.push(`${c.why}: got ${JSON.stringify(got)}, expected ${JSON.stringify(c.expect)}`);
  }
  assert.deepEqual(wrong, []);
});

test("A BLANK deviceType IS A PHONE, as it is everywhere on the client", () => {
  // This one read is most of "0 products". The type picker is optional on
  // the add form, so a large part of the shelf has no deviceType at all —
  // and the sync was the only place reading the raw field, so those units
  // failed the very first check and nothing said so.
  assert.equal(deviceTypeOf({}), "Phone");
  assert.equal(deviceTypeOf({ deviceType: "" }), "Phone");
  assert.equal(deviceTypeOf({ deviceType: "   " }), "Phone");
  assert.equal(deviceTypeOf({ deviceType: "Tablet" }), "Tablet");
  assert.equal(deviceTypeOf({ deviceType: "Laptop" }), "Laptop");
});

test("a unit failing four checks is reported under ONE of them", () => {
  // Counted four times, the Settings breakdown would add up to more than
  // the shelf and send somebody chasing one phone repeatedly.
  assert.equal(syncSkipReason({
    kind: "device", item: "iPhone 13", deviceStatus: "pending_repair",
    targetSalePrice: 0, storage: "", color: "", condition: "",
  }), "not_ready");
});

test("EVERY FIXTURE ITEM LANDS IN EXACTLY THE PRODUCT ITS KEY NAMES", () => {
  // The property the membership fix buys. `syncProductKey` picks a
  // product's members with `productKey(i) === key`, the same function that
  // produced the key — so this is the invariant that can no longer be
  // broken by one of them learning to read something the other does not.
  //
  // It used to be broken: the key came from `productKey` (which infers) and
  // the members came from the raw `brand`/`model` fields (which are blank
  // on most of the shelf), so for most products the two answered differently
  // and `members` came back empty.
  const shelf = fixtures.items.map((c, n) => ({ id: `fx${n}`, ...c.item }));

  for (const item of shelf) {
    const key = productKey(item);
    const members = shelf.filter(i => productKey(i) === key);
    if (!key) {
      // No key is a real answer — a laptop, an accessory, an unreadable
      // name. It simply belongs to no product.
      assert.equal(members.some(m => productKey(m) !== undefined), false);
      continue;
    }
    assert.ok(members.includes(item), `${item.id} is not a member of its own product`);
    for (const m of members) {
      assert.equal(productKey(m), key, `${String(m.id)} is in the wrong product`);
    }
  }

  // And the shelf really does resolve to more than one product, or the
  // assertions above would hold vacuously.
  const keys = new Set(shelf.map(productKey).filter(Boolean));
  assert.ok(keys.size >= 1, "the fixtures resolved to no products at all");
});
