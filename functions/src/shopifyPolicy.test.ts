import { test } from "node:test";
import assert from "node:assert/strict";
import { SALE_GRADES, saleGrade } from "./showroomPolicy";
import * as fs from "fs";
import * as path from "path";
import { FORBIDDEN_ITEM_FIELDS } from "./showroomPolicy";
import {
  DEBOUNCE_MS, OPTION_NAMES, SHOPIFY_API_VERSION, SYNCABLE_DEVICE_TYPES,
  ShopifyProductPayload, backoffMs, batteryRange, buildProductPayload, describeGroup,
  displayColour, displayStorage, groupImage, legacyHandles, groupKey, inventoryIdempotencyKey, productKey, syncSkipReason, inventoryQuantitiesInput, isSyncable, keysToRecompute, normalize,
  payloadHash, productHandle, productKeysToRecompute, shouldSkipSync, syncEnabled,
  variantPrice, variantSku,
} from "./shopifyPolicy";

/**
 * SHOPIFY IS A PUBLIC WEBSITE AND THE SHOP IS NOT THE ONLY ONE READING IT.
 *
 * Two things these are protecting, in order of how badly they would go
 * wrong: nothing private leaves the building, and the number next to a phone
 * is the number of phones.
 */

/** A phone as it is actually stored, with everything private on it. */
const stored = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: "inv-1",
  kind: "device",
  sku: "PHN-000123",
  deviceType: "Phone",
  brand: "Apple",
  model: "iPhone 13",
  item: "iPhone 13",
  storage: "128GB",
  color: "Midnight",
  condition: "Good",
  batteryHealth: "91%",
  deviceStatus: "ready",
  targetSalePrice: 549,
  // None of this may ever appear in a payload.
  purchaseCost: 320,
  repairCost: 40,
  imei: "356789012345678",
  serial: "C02X1234",
  manufacturerBarcode: "0194252',",
  boughtFrom: "Kijiji",
  purchaseSource: "Marketplace",
  boughtFromCustomerId: "cus-9",
  boughtFromPhone: "416-555-0100",
  customerName: "Dana Wu",
  customerPhone: "416-555-0199",
  customerId: "cus-1",
  soldTo: "",
  soldDate: "",
  salePrice: 0,
  notes: "hairline crack top-left",
  createdBy: "u1",
  createdByEmail: "owner@shop.test",
  shareToken: "tok-1",
  pcBuildId: "",
  quantity: 1,
  listedPlatforms: ["kijiji"],
  photos: [
    { id: "p1", url: "https://x/stock.jpg", kind: "stock", addedBy: "u1", addedAt: 1 },
    { id: "p2", url: "https://x/real.jpg", kind: "real", addedBy: "u1", addedAt: 2 },
  ],
  ...over,
});

/* ===================================================================== *
 * THE API VERSION IS PINNED
 * ===================================================================== */

test("the API version is pinned to one constant", () => {
  // Shopify removes a version a year after release, so an unpinned
  // integration breaks on somebody else's schedule. It is also load-bearing:
  // inventorySetQuantities changed its required fields in 2026-04.
  assert.match(SHOPIFY_API_VERSION, /^\d{4}-\d{2}$/);
  assert.equal(SHOPIFY_API_VERSION, "2026-10");
});

/* ===================================================================== *
 * GROUPING
 * ===================================================================== */

test("groupKey normalizes case and whitespace", () => {
  const a = groupKey(stored({ brand: "Apple", model: "iPhone 13" }));
  const b = groupKey(stored({ brand: "apple", model: "iphone 13 " }));
  const c = groupKey(stored({ brand: " APPLE ", model: "iPhone  13" }));
  assert.equal(a, b);
  assert.equal(a, c);
  assert.equal(a, "apple|iphone 13|128gb|midnight|good");
});

test("a different storage, colour or condition is a different variant", () => {
  const base = groupKey(stored());
  assert.notEqual(groupKey(stored({ storage: "256GB" })), base);
  assert.notEqual(groupKey(stored({ color: "Blue" })), base);
  assert.notEqual(groupKey(stored({ condition: "Fair" })), base);
  // …but the same model, so one Shopify PRODUCT.
  assert.equal(productHandle(stored({ storage: "256GB" })), productHandle(stored()));
});

test("groupKey is undefined for anything that cannot be grouped", () => {
  for (const over of [{ storage: "" }, { color: "" }, { condition: "" }]) {
    assert.equal(groupKey(stored(over)), undefined, JSON.stringify(over));
  }
  assert.equal(groupKey(stored({ deviceType: "Laptop" })), undefined);
});

test("A BLANK brand AND model NO LONGER BLOCK GROUPING — the name carries them", () => {
  // This is the bug the whole change is for. Almost no record has brand or
  // model filled in; a device is added by typing "iPhone 15 Pro 128GB Blue"
  // into the name, which is the right amount of work at a counter. The sync
  // required both fields and listed nothing, with no error to look at.
  const named = stored({ brand: "", model: "  ", item: "iPhone 13" });
  assert.equal(groupKey(named), groupKey(stored()));
  assert.equal(productKey(named), "apple|iphone 13");
});

test("but a name nothing can be read out of IS still ungroupable", () => {
  // "Moto G" is a real phone the shop may well have. Inventing "Motorola"
  // from it would put a product on a public site under a manufacturer's name
  // on the strength of a regex, so it stays off and is reported instead.
  const unknown = stored({ brand: "", model: "", item: "Moto G" });
  assert.equal(groupKey(unknown), undefined);
  assert.equal(syncSkipReason(unknown), "unknown_brand");
});

test("THE HANDLE IS STABLE — it moves for nothing that stops being true", () => {
  // It is the upsert identity. A handle that changed with the data would
  // create a SECOND product and leave the first one live with a stale count.
  const handle = productHandle(stored());
  assert.equal(handle, "ftt-apple-iphone-13");
  for (const over of [
    { targetSalePrice: 999 }, { condition: "Fair" }, { storage: "512GB" },
    { color: "Blue" }, { batteryHealth: "72%" }, { deviceStatus: "ready" },
  ]) {
    assert.equal(productHandle(stored(over)), handle, JSON.stringify(over));
  }
  // Case and spacing do not move it either.
  assert.equal(productHandle(stored({ brand: "APPLE", model: " iPhone  13 " })), handle);
});

test("the handle is URL-safe whatever is typed into the model field", () => {
  const h = productHandle(stored({ brand: "Samsung", model: "Galaxy S22+ (5G)" }));
  assert.equal(h, "ftt-samsung-galaxy-s22-5g");
  assert.match(String(h), /^ftt-[a-z0-9-]+$/);
});

test("normalize is the one rule both sides use", () => {
  assert.equal(normalize("  iPhone   13 "), "iphone 13");
  assert.equal(normalize(undefined), "");
  assert.equal(normalize(42), "");
});

/* ===================================================================== *
 * ELIGIBILITY — the same answer as the showroom tablet
 * ===================================================================== */

test("ELIGIBILITY REUSES isShowroomEligible, so the kiosk and the site agree", () => {
  assert.equal(isSyncable(stored()), true);
  // Everything the showroom already excludes.
  assert.equal(isSyncable(stored({ deviceStatus: "reserved" })), false);
  assert.equal(isSyncable(stored({ deviceStatus: "sold" })), false);
  assert.equal(isSyncable(stored({ deviceStatus: "pending_repair" })), false);
  assert.equal(isSyncable(stored({ soldDate: "2026-12-01" })), false);
  assert.equal(isSyncable(stored({ kind: "accessory" })), false);
  assert.equal(isSyncable(stored({ targetSalePrice: 0 })), false);
  assert.equal(isSyncable(stored({ targetSalePrice: undefined })), false);
  // An empty status is "ready" — a device nobody has touched is for sale.
  assert.equal(isSyncable(stored({ deviceStatus: "" })), true);
});

test("LAPTOPS AND DESKTOPS ARE OUT OF SCOPE — their specs do not fit three slots", () => {
  assert.deepEqual([...SYNCABLE_DEVICE_TYPES], ["Phone", "Tablet"]);
  assert.equal(isSyncable(stored({ deviceType: "Laptop" })), false);
  assert.equal(isSyncable(stored({ deviceType: "Desktop PC" })), false);
  assert.equal(isSyncable(stored({ deviceType: "Tablet" })), true);
});

test("a unit missing an option value is NOT listed rather than listed with an invented one", () => {
  // Shopify needs a value in every option slot. The choice is to make one up
  // — publishing a claim about a phone nobody at the shop made — or to leave
  // the unit off until somebody fills the field in. Same judgement the
  // showroom already makes about an unpriced device.
  assert.equal(isSyncable(stored({ storage: "" })), false);
  assert.equal(isSyncable(stored({ color: "   " })), false);
  assert.equal(isSyncable(stored({ condition: "" })), false);
  // And filling it in puts the unit on the site.
  assert.equal(isSyncable(stored({ color: "Blue" })), true);
});

/* ===================================================================== *
 * NOTHING PRIVATE LEAVES
 * ===================================================================== */

/** Every string anywhere in the payload, however deeply nested. */
const allStrings = (v: unknown, out: string[] = []): string[] => {
  if (typeof v === "string") out.push(v);
  else if (Array.isArray(v)) v.forEach(x => allStrings(x, out));
  else if (v && typeof v === "object") Object.values(v).forEach(x => allStrings(x, out));
  return out;
};
const allKeys = (v: unknown, out: string[] = []): string[] => {
  if (Array.isArray(v)) v.forEach(x => allKeys(x, out));
  else if (v && typeof v === "object") {
    for (const [k, val] of Object.entries(v)) { out.push(k); allKeys(val, out); }
  }
  return out;
};

test("THE PAYLOAD CARRIES NO FORBIDDEN FIELD, asserted on a fully populated item", () => {
  const payload = buildProductPayload([stored()]);
  assert.ok(payload);
  const keys = allKeys(payload);
  for (const forbidden of FORBIDDEN_ITEM_FIELDS) {
    assert.ok(!keys.includes(forbidden), `payload carries the forbidden key ${forbidden}`);
  }
  // NO CARVE-OUT. The stock count is the one figure of that shape a webshop
  // does publish, and it is called `onHand` precisely so this assertion can
  // stay absolute rather than growing an exception list.
  assert.ok((FORBIDDEN_ITEM_FIELDS as readonly string[]).includes("quantity"));
  assert.ok(keys.includes("onHand"));
});

test("…AND NONE OF THEIR VALUES EITHER, which is the check that actually bites", () => {
  // A key-name check alone passes a payload that puts the cost in a
  // description. The fixture's private values are distinctive on purpose.
  const payload = buildProductPayload([stored()]);
  const text = allStrings(payload).join(" | ");
  for (const secret of [
    "356789012345678", "C02X1234", "Kijiji", "Marketplace", "Dana Wu",
    "416-555-0100", "416-555-0199", "hairline crack", "owner@shop.test",
    "tok-1", "cus-1", "cus-9", "320", "PHN-000123",
  ]) {
    assert.ok(!text.includes(secret), `payload leaks ${secret}`);
  }
});

test("the variant SKU is derived, not the stored one", () => {
  // The stored SKU names ONE unit, and a variant is several — and the number
  // in it says how many devices the shop has ever taken in.
  const payload = buildProductPayload([stored()]);
  assert.equal(payload!.variants[0].sku, "FTT-APPLE-IPHONE-13-128GB-MIDNIGHT-GOOD");
  assert.equal(variantSku("apple|iphone 13|128gb|midnight|good"), payload!.variants[0].sku);
});

/* ===================================================================== *
 * PRICE AND DESCRIPTION
 * ===================================================================== */

test("PRICE IS THE HIGHEST IN THE GROUP, so a cheap tag never drags a better unit down", () => {
  const group = [stored({ targetSalePrice: 499 }), stored({ targetSalePrice: 549 }), stored({ targetSalePrice: 520 })];
  assert.equal(variantPrice(group), 549);
  const payload = buildProductPayload(group);
  assert.equal(payload!.variants[0].price, "549.00");
  assert.equal(payload!.variants[0].onHand, 3);
});

test("a missing or zero price is ignored rather than counted as free", () => {
  assert.equal(variantPrice([stored({ targetSalePrice: 0 }), stored({ targetSalePrice: 549 })]), 549);
  assert.equal(variantPrice([stored({ targetSalePrice: undefined })]), undefined);
  assert.equal(variantPrice([]), undefined);
});

test("the battery range spans the group", () => {
  assert.equal(
    batteryRange([stored({ batteryHealth: "86%" }), stored({ batteryHealth: "92" }), stored({ batteryHealth: "88%" })]),
    "Battery health 86–92%",
  );
});

test("a single unit quotes one figure, not a range of one", () => {
  assert.equal(batteryRange([stored({ batteryHealth: "91%" })]), "Battery health 91%");
  // Several that agree read the same way.
  assert.equal(batteryRange([stored({ batteryHealth: "91%" }), stored({ batteryHealth: "91" })]), "Battery health 91%");
});

test("NO READING MEANS NO CLAIM — silence beats a figure nobody measured", () => {
  assert.equal(batteryRange([stored({ batteryHealth: "" })]), undefined);
  assert.equal(batteryRange([stored({ batteryHealth: undefined })]), undefined);
  assert.equal(batteryRange([stored({ batteryHealth: "n/a" })]), undefined);
  assert.equal(batteryRange([]), undefined);
  // A partial group quotes only what was measured.
  assert.equal(
    batteryRange([stored({ batteryHealth: "" }), stored({ batteryHealth: "88%" })]),
    "Battery health 88%",
  );
  // And the description simply omits the line.
  const text = describeGroup([stored({ batteryHealth: "" })]);
  assert.ok(!text.includes("Battery"));
});

test("the description uses the GRADE's words and states the warranty", () => {
  const text = describeGroup([stored({ condition: "Good", batteryHealth: "90%" })]);
  assert.ok(text.includes("Good — light scratches"), text);
  assert.ok(text.includes("Battery health 90%"), text);
  assert.ok(text.includes("3-month"), text);
  // THE HONEST SENTENCE ABOUT GROUPING. One product, several handsets, one
  // photograph — a buyer who is not told that reasonably believes they are
  // buying the phone in the picture.
  assert.ok(text.includes("not the exact one pictured"), text);
});

test("a unit stored as 'Like New' describes itself as Excellent", () => {
  // Or the description would call it something the variant option does not,
  // which reads as two different phones on one page.
  const text = describeGroup([stored({ condition: "Like New" })]);
  assert.ok(text.includes("Excellent"), text);
  assert.ok(!text.includes("Like new"), text);
});

test("a real photo wins over a stock one, and a stock one is better than none", () => {
  assert.equal(groupImage([stored()])?.url, "https://x/real.jpg");
  const stockOnly = stored({ photos: [{ id: "p1", url: "https://x/stock.jpg", kind: "stock" }] });
  assert.equal(groupImage([stockOnly])?.url, "https://x/stock.jpg");
  // Any unit in the group can supply it.
  assert.equal(groupImage([stored({ photos: [] }), stored()])?.url, "https://x/real.jpg");
  assert.equal(groupImage([stored({ photos: [] })]), undefined);
});

test("A STOCK PHOTO CARRIES ITS CREDIT OUT OF THE BUILDING, and a real one does not", () => {
  // The Wikimedia photos are CC-BY / CC-BY-SA. Dropping the attribution on
  // the way to a public storefront is a licence breach, not a tidy-up — and
  // the first version of this function returned a bare URL, which is exactly
  // how it got dropped.
  const stockOnly = stored({
    photos: [{ id: "p1", url: "https://x/stock.jpg", kind: "stock", credit: "Alice · CC BY-SA 4.0" }],
  });
  assert.deepEqual(groupImage([stockOnly]), { url: "https://x/stock.jpg", credit: "Alice · CC BY-SA 4.0" });

  // The shop took this one. There is nobody to credit, and a credit line on
  // it would be a false claim about who owns it.
  assert.equal(groupImage([stored()])?.credit, undefined);
});

/* ===================================================================== *
 * THE PAYLOAD AS A WHOLE
 * ===================================================================== */

test("one product, one variant per group, counted", () => {
  const payload = buildProductPayload([
    stored({ id: "a" }), stored({ id: "b" }),                       // same variant
    stored({ id: "c", storage: "256GB" }),                          // another
    stored({ id: "d", deviceStatus: "sold", soldDate: "2026-01-01" }), // not for sale
  ])!;
  assert.equal(payload.handle, "ftt-apple-iphone-13");
  assert.equal(payload.title, "Apple iPhone 13");
  assert.equal(payload.variants.length, 2);
  const by = Object.fromEntries(payload.variants.map(v => [v.groupKey, v.onHand]));
  assert.equal(by["apple|iphone 13|128gb|midnight|good"], 2);
  assert.equal(by["apple|iphone 13|256gb|midnight|good"], 1);
});

test("the three option slots are Storage / Color / Condition, with every value seen", () => {
  const payload = buildProductPayload([
    stored(), stored({ storage: "256GB" }), stored({ color: "Blue" }),
  ])!;
  assert.deepEqual(payload.productOptions.map(o => o.name), [...OPTION_NAMES]);
  // Order follows the sorted variants (Blue before Midnight), which is what
  // makes the payload — and so the hash — stable; the SET is what matters.
  const values = (i: number) => payload.productOptions[i].values.map(v => v.name).sort();
  assert.deepEqual(values(0), ["128GB", "256GB"]);
  assert.deepEqual(values(1), ["Blue", "Midnight"]);
  assert.deepEqual(values(2), ["Good"]);
  // Shopify allows three; we must never ask for a fourth.
  assert.ok(payload.productOptions.length <= 3);
});

test("a product with nothing for sale produces no payload at all", () => {
  assert.equal(buildProductPayload([]), undefined);
  assert.equal(buildProductPayload([stored({ deviceStatus: "sold" })]), undefined);
  assert.equal(buildProductPayload([stored({ deviceType: "Laptop" })]), undefined);
});

test("THE SAME SHELF ALWAYS PRODUCES THE SAME PAYLOAD, whatever order it is read in", () => {
  // This is what makes the hash mean "nothing changed" rather than "the
  // documents came back in a different order".
  const items = [stored({ id: "a" }), stored({ id: "b", storage: "256GB" }), stored({ id: "c", color: "Blue" })];
  const forward = buildProductPayload(items)!;
  const backward = buildProductPayload([...items].reverse())!;
  assert.equal(payloadHash(forward), payloadHash(backward));
});

test("a model name with markup in it is escaped, not rendered", () => {
  const payload = buildProductPayload([stored({ model: 'iPhone <b>13</b>' })])!;
  assert.ok(!payload.descriptionHtml.includes("<b>"), payload.descriptionHtml);
  assert.ok(payload.descriptionHtml.includes("&lt;b&gt;"), payload.descriptionHtml);
});

/* ===================================================================== *
 * WHAT A WRITE MAKES US RECOMPUTE
 * ===================================================================== */

test("A MODEL EDIT PRODUCES BOTH THE OLD AND THE NEW KEY", () => {
  // Syncing only the new one leaves the old product claiming a phone it no
  // longer has — the oversell, arrived at from the other direction.
  const before = stored({ model: "iPhone 13" });
  const after = stored({ model: "iPhone 13 Pro" });
  assert.deepEqual(keysToRecompute(before, after), [
    "apple|iphone 13|128gb|midnight|good",
    "apple|iphone 13 pro|128gb|midnight|good",
  ]);
  assert.deepEqual(productKeysToRecompute(before, after), ["apple|iphone 13", "apple|iphone 13 pro"]);
});

test("a colour edit moves a unit between variants of the SAME product", () => {
  const keys = keysToRecompute(stored({ color: "Midnight" }), stored({ color: "Blue" }));
  assert.equal(keys.length, 2);
  assert.deepEqual(productKeysToRecompute(stored({ color: "Midnight" }), stored({ color: "Blue" })),
    ["apple|iphone 13"]);
});

test("an unchanged write yields one key, not two", () => {
  assert.deepEqual(keysToRecompute(stored(), stored()), ["apple|iphone 13|128gb|midnight|good"]);
});

test("becoming ineligible still recomputes the group it left", () => {
  // Selling a phone is the whole point: the key is still returned so the
  // count goes down.
  const keys = productKeysToRecompute(stored(), stored({ deviceStatus: "sold", soldDate: "2026-12-01" }));
  assert.deepEqual(keys, ["apple|iphone 13"]);
  // A delete — no `after` at all — likewise.
  assert.deepEqual(productKeysToRecompute(stored(), undefined), ["apple|iphone 13"]);
  // And a create.
  assert.deepEqual(productKeysToRecompute(undefined, stored()), ["apple|iphone 13"]);
});

test("a write that can never produce a listing recomputes nothing", () => {
  assert.deepEqual(productKeysToRecompute(stored({ deviceType: "Laptop" }), stored({ deviceType: "Laptop" })), []);
  assert.deepEqual(productKeysToRecompute(undefined, undefined), []);
});

/* ===================================================================== *
 * A COUNT OF ZERO
 * ===================================================================== */

test("A SOLD-OUT GROUP IS QUANTITY 0, AND THERE IS NO DELETE", () => {
  // Deleting the product would break the URL and whatever ranking the page
  // earned, and the shop will have another iPhone 13 next week.
  const rows = inventoryQuantitiesInput([{ inventoryItemId: "gid://shopify/InventoryItem/1", quantity: 0 }], "gid://shopify/Location/9");
  assert.deepEqual(rows, [{
    inventoryItemId: "gid://shopify/InventoryItem/1",
    locationId: "gid://shopify/Location/9",
    quantity: 0,
    changeFromQuantity: null,
  }]);
});

test("quantities are absolute and never negative", () => {
  const rows = inventoryQuantitiesInput(
    [{ inventoryItemId: "a", quantity: -3 }, { inventoryItemId: "b", quantity: 2.6 }],
    "loc",
  );
  assert.equal(rows[0].quantity, 0);
  assert.equal(rows[1].quantity, 3);
});

test("changeFromQuantity IS PRESENT AND NULL — required since API 2026-04", () => {
  // Omitting it is an error, not a default; `null` is the documented opt-out
  // of the compare-and-swap check, which is right because this side is the
  // source of truth for stock.
  for (const row of inventoryQuantitiesInput([{ inventoryItemId: "a", quantity: 1 }], "loc")) {
    assert.ok("changeFromQuantity" in row, "changeFromQuantity must be sent explicitly");
    assert.equal(row.changeFromQuantity, null);
  }
});

/* ===================================================================== *
 * THE DEBOUNCE
 * ===================================================================== */

test("an identical payload moments later is skipped", () => {
  const payload = buildProductPayload([stored()])!;
  const hash = payloadHash(payload);
  assert.equal(shouldSkipSync({ syncedAt: 1_000, hash }, hash, 1_000 + DEBOUNCE_MS - 1), true);
});

test("BUT A REAL CHANGE GOES STRAIGHT THROUGH, however soon it arrives", () => {
  // Skipping on time alone would leave the shelf and the site disagreeing
  // until somebody happened to touch a record again.
  const one = payloadHash(buildProductPayload([stored()])!);
  const two = payloadHash(buildProductPayload([stored(), stored({ id: "b" })])!);
  assert.notEqual(one, two);
  assert.equal(shouldSkipSync({ syncedAt: 1_000, hash: one }, two, 1_001), false);
});

test("and a retry after the window re-sends the same payload", () => {
  // The hash alone is not enough either, or a failure would never be retried.
  const hash = payloadHash(buildProductPayload([stored()])!);
  assert.equal(shouldSkipSync({ syncedAt: 1_000, hash }, hash, 1_000 + DEBOUNCE_MS), false);
  assert.equal(shouldSkipSync(undefined, hash, 5_000), false);
  assert.equal(shouldSkipSync({ hash }, hash, 5_000), false);
});

test("a write that changes only a cost or a note sends nothing", () => {
  // The thing the debounce exists for: thirty bulk edits, one listing.
  const a = payloadHash(buildProductPayload([stored()])!);
  const b = payloadHash(buildProductPayload([stored({ purchaseCost: 999, notes: "different" })])!);
  assert.equal(a, b);
});

/* ===================================================================== *
 * THE KILL SWITCH
 * ===================================================================== */

test("THE KILL SWITCH IS OFF UNLESS IT SAYS EXACTLY ON", () => {
  assert.equal(syncEnabled("on"), true);
  assert.equal(syncEnabled("ON"), true);
  assert.equal(syncEnabled(" on "), true);
  for (const v of ["off", "", undefined, null, "true", "1", "yes", "onn", "enabled"]) {
    assert.equal(syncEnabled(v), false, `syncEnabled(${JSON.stringify(v)})`);
  }
});

/* ===================================================================== *
 * RATE LIMITS
 * ===================================================================== */

test("no wait when the bucket has the points", () => {
  assert.equal(backoffMs({ currentlyAvailable: 1954, restoreRate: 100 }, 46), 0);
});

test("otherwise wait for exactly the points the next call needs", () => {
  // 10 left, 100 wanted, 50/s restored → 90 points → 1800 ms.
  assert.equal(backoffMs({ currentlyAvailable: 10, restoreRate: 50 }, 100), 1800);
});

test("a missing throttle status does not stall the sync", () => {
  assert.equal(backoffMs(undefined, 100), 0);
  assert.equal(backoffMs({}, 100), 0);
  // …but a reported empty bucket with no rate still falls back to a sane one.
  assert.ok(backoffMs({ currentlyAvailable: 0 }, 50) > 0);
});

/* ===================================================================== *
 * A SHAPE A CALLER CANNOT GET WRONG
 * ===================================================================== */

test("the payload is only ever the fields this module builds", () => {
  const payload: ShopifyProductPayload = buildProductPayload([stored()])!;
  assert.deepEqual(Object.keys(payload).sort(), [
    "descriptionHtml", "handle", "image", "productOptions", "productType", "title", "variants", "vendor",
  ]);
  assert.deepEqual(Object.keys(payload.variants[0]).sort(), [
    // `image` is the colour's own picture, added so a storefront can swap the
    // photo when a customer picks a colour. It is a URL and an attribution
    // line and nothing else — see GroupImage.
    "description", "groupKey", "image", "onHand", "optionValues", "price", "sku",
  ]);
});

/* ===================================================================== *
 * A HANDLE NEVER MOVES
 * ===================================================================== */

test("THE HANDLES A RENAMED MODEL USED TO HAVE", () => {
  // "iPhone 14+" slugged to ftt-apple-iphone-14, because "+" is punctuation
  // and was dropped. Nineteen drafts are on the store under spellings like it.
  assert.deepEqual(legacyHandles("ftt-apple-iphone-14-plus"), ["ftt-apple-iphone-14"]);
  assert.deepEqual(legacyHandles("ftt-samsung-galaxy-s24-ultra"), ["ftt-samsung-s24-ultra"]);
  assert.deepEqual(legacyHandles("ftt-samsung-galaxy-s23-plus"),
    ["ftt-samsung-galaxy-s23", "ftt-samsung-s23-plus", "ftt-samsung-s23"]);
});

test("a handle that never changed has no previous name", () => {
  assert.deepEqual(legacyHandles("ftt-apple-iphone-13"), []);
  assert.deepEqual(legacyHandles("ftt-google-pixel-8-pro"), []);
});

test("it never offers the handle itself, which would be a wasted read", () => {
  for (const h of ["ftt-apple-iphone-14-plus", "ftt-samsung-galaxy-s24-ultra", "ftt-apple-iphone-13"]) {
    assert.ok(!legacyHandles(h).includes(h), h);
  }
});

test("THE RENAMES ARE THE ONLY THING IT UNDOES", () => {
  // A guess here is harmless — a legacy handle is only used when a product is
  // actually found at it — but it costs a Shopify read per sync, so it is
  // kept to the two renames that happened.
  assert.deepEqual(legacyHandles("ftt-apple-iphone-13-pro-max"), []);
  assert.deepEqual(legacyHandles("ftt-samsung-galaxy-z-flip-5"),
    ["ftt-samsung-z-flip-5"]);
});

/* ===================================================================== *
 * HOW IT READS ON THE WEBSITE
 * ===================================================================== */

test("STORAGE CARRIES ITS UNIT — \"128\" read like a model number", () => {
  const table: [string, string][] = [
    ["128", "128GB"], ["256", "256GB"], ["512", "512GB"], ["64", "64GB"],
    ["1", "1TB"], ["2", "2TB"],
    ["128GB", "128GB"], ["128gb", "128GB"], ["256 GB", "256GB"], ["1tb", "1TB"],
  ];
  for (const [input, want] of table) {
    assert.equal(displayStorage(input), want, input);
  }
});

test("and something that is not a plain size is left exactly as typed", () => {
  for (const odd of ["128GB (upgraded)", "dual 256", "unknown"]) {
    assert.equal(displayStorage(odd), odd, odd);
  }
  assert.equal(displayStorage(""), "");
  assert.equal(displayStorage(undefined), "");
});

test("ONE SPELLING PER COLOUR — three Blacks were three option values", () => {
  for (const shouting of ["BLACK", "black", "Black", " black ", "bLaCk"]) {
    assert.equal(displayColour(shouting), "Black", shouting);
  }
  assert.equal(displayColour("natural titanium"), "Natural Titanium");
  assert.equal(displayColour("TEAL"), "Teal");
  assert.equal(displayColour("sierra  blue"), "Sierra Blue");
  assert.equal(displayColour("(PRODUCT)RED"), "(Product)Red");
});

test("THE VARIANT VALUE AND THE OPTION LIST AGREE, or Shopify makes two", () => {
  // The bug on the live store: `groupKey` normalised the colour so the units
  // were one variant, but the VALUE sent came raw off whichever unit was
  // first. One spelling in both places is the fix.
  const shelf = [
    stored({ id: "a", color: "BLACK", storage: "128" }),
    stored({ id: "b", color: "black", storage: "256" }),
    stored({ id: "c", color: "Black", storage: "256" }),
  ];
  const payload = buildProductPayload(shelf)!;
  const colours = payload.productOptions.find(o => o.name === "Color")!.values;
  assert.deepEqual(colours, [{ name: "Black" }]);
  for (const v of payload.variants) {
    assert.equal(v.optionValues.find(o => o.optionName === "Color")!.name, "Black");
  }
  const storages = payload.productOptions.find(o => o.name === "Storage")!.values.map(v => v.name);
  assert.deepEqual(storages.sort(), ["128GB", "256GB"]);
});

test("EACH COLOUR CARRIES ITS OWN PICTURE", () => {
  const payload = buildProductPayload([
    stored({ id: "a", color: "Blue", photos: [{ kind: "stock", url: "blue.jpg", credit: "press" }] }),
    stored({ id: "b", color: "Gold", photos: [{ kind: "stock", url: "gold.jpg", credit: "press" }] }),
    stored({ id: "c", color: "Gold", storage: "256", photos: [] }),
  ])!;
  const byColour = new Map(payload.variants.map(v =>
    [v.optionValues.find(o => o.optionName === "Color")!.name, v.image?.url]));
  assert.equal(byColour.get("Blue"), "blue.jpg");
  assert.equal(byColour.get("Gold"), "gold.jpg");
});

test("a colour's picture reaches every variant of that colour", () => {
  // One Gold unit has the photo; the other storage size is the same colour
  // and the same photograph.
  const payload = buildProductPayload([
    stored({ id: "a", color: "Gold", storage: "128", photos: [{ kind: "stock", url: "gold.jpg" }] }),
    stored({ id: "b", color: "Gold", storage: "256", photos: [] }),
  ])!;
  assert.equal(payload.variants.length, 2);
  for (const v of payload.variants) assert.equal(v.image?.url, "gold.jpg");
});

test("a colour with no photo carries none, rather than another colour's", () => {
  const payload = buildProductPayload([
    stored({ id: "a", color: "Blue", photos: [{ kind: "stock", url: "blue.jpg" }] }),
    stored({ id: "b", color: "Gold", photos: [] }),
  ])!;
  const gold = payload.variants.find(v =>
    v.optionValues.find(o => o.optionName === "Color")!.name === "Gold")!;
  assert.equal(gold.image, undefined);
});

test("A REAL PHOTO IS STILL THE ONE THAT WINS, per colour too", () => {
  const payload = buildProductPayload([
    stored({ id: "a", color: "Blue", photos: [{ kind: "stock", url: "press.jpg", credit: "press" }] }),
    stored({ id: "b", color: "Blue", storage: "256", photos: [{ kind: "real", url: "shelf.jpg" }] }),
  ])!;
  assert.equal(payload.variants[0].image?.url, "shelf.jpg");
  assert.equal(payload.variants[0].image?.credit, undefined);
});

/* ===================================================================== *
 * SALE GRADES
 * ===================================================================== */

test("THE MIRROR AGREES WITH domain/deviceSpecs.ts, list and aliases", () => {
  // `functions/` is its own TypeScript project and cannot import from
  // `domain/`, so the grades exist twice. A copy is a liability; this is the
  // one thing that makes it a safe one. Change either file and this fails.
  const src = fs.readFileSync(
    path.join(__dirname, "..", "..", "domain", "deviceSpecs.ts"), "utf8",
  );

  const list = /export const SALE_GRADES = \[([^\]]+)\]/.exec(src);
  assert.ok(list, "could not find SALE_GRADES in domain/deviceSpecs.ts — has it moved?");
  const domainGrades = list![1].split(",").map(s => s.trim().replace(/^['"]|['"]$/g, "")).filter(Boolean);
  assert.deepEqual(domainGrades, [...SALE_GRADES]);

  const aliases = /const GRADE_ALIASES: Record<string, SaleGrade> = \{([\s\S]*?)\}/.exec(src);
  assert.ok(aliases, "could not find GRADE_ALIASES in domain/deviceSpecs.ts");
  assert.match(aliases![1], /'like new':\s*'Excellent'/);
  // And the copy here behaves the same way, which is what actually matters.
  assert.equal(saleGrade("Like New"), "Excellent");
});

test("the grades are the five the shop sells on, and 'Like New' is not one", () => {
  assert.deepEqual([...SALE_GRADES], ["New", "Excellent", "Good", "Fair", "For Parts"]);
  for (const g of SALE_GRADES) assert.equal(saleGrade(g), g);
  assert.equal(saleGrade("like new"), "Excellent");
  for (const v of ["", "   ", "Mint", undefined, null, 7]) assert.equal(saleGrade(v), null);
});

/* ===================================================================== *
 * WHAT THE GRADE DECIDES
 * ===================================================================== */

test("AN UNGRADED UNIT IS NEVER LISTED", () => {
  // The item form used to seed "Good" on an untouched record, so a stored
  // grade was not evidence anybody looked at the phone. A listing that says
  // "Good" because a form field defaulted is not a description, it is a
  // guess with a price on it.
  assert.equal(isSyncable(stored({ condition: "" })), false);
  assert.equal(isSyncable(stored({ condition: "   " })), false);
  assert.equal(isSyncable(stored({ condition: "Mint" })), false);
});

test("AND NEITHER IS A 'For Parts' UNIT", () => {
  // Not fully working, sold as-is: that is a conversation about what exactly
  // is wrong with it, not something to post to a storefront where the whole
  // transaction happens without anybody speaking.
  assert.equal(isSyncable(stored({ condition: "For Parts" })), false);
});

test("every grade that CAN be sold online is", () => {
  for (const g of ["New", "Excellent", "Good", "Fair", "Like New"]) {
    assert.equal(isSyncable(stored({ condition: g })), true, g);
  }
});

test("'Like New' and 'Excellent' are ONE variant, not two", () => {
  // Two names for one phone meant two Shopify variants of the same model at
  // two prices — the shop apparently selling two things it cannot tell
  // apart.
  assert.equal(groupKey(stored({ condition: "Like New" })), groupKey(stored({ condition: "Excellent" })));
  assert.notEqual(groupKey(stored({ condition: "Good" })), groupKey(stored({ condition: "Excellent" })));
  // And an ungraded or For Parts unit has no group at all.
  assert.equal(groupKey(stored({ condition: "" })), undefined);
  assert.equal(groupKey(stored({ condition: "For Parts" })), undefined);
});

test("the Condition option a customer picks reads 'Excellent', never 'Like New'", () => {
  const payload = buildProductPayload([stored({ condition: "Like New" })])!;
  const option = payload.productOptions.find(o => o.name === "Condition")!;
  assert.deepEqual(option.values, [{ name: "Excellent" }]);
  assert.equal(
    payload.variants[0].optionValues.find(o => o.optionName === "Condition")!.name,
    "Excellent",
  );
});

test("two units, one 'Like New' and one 'Excellent', are a quantity of 2", () => {
  const payload = buildProductPayload([
    stored({ id: "a", condition: "Like New" }),
    stored({ id: "b", condition: "Excellent" }),
  ])!;
  assert.equal(payload.variants.length, 1);
  assert.equal(payload.variants[0].onHand, 2);
});

test("an ungraded unit is simply absent from the payload, not listed as blank", () => {
  const payload = buildProductPayload([
    stored({ id: "a", condition: "Good" }),
    stored({ id: "b", condition: "" }),
    stored({ id: "c", condition: "For Parts" }),
  ])!;
  assert.equal(payload.variants.length, 1);
  assert.equal(payload.variants[0].onHand, 1);
});

test("a product with nothing but ungraded units is no product at all", () => {
  assert.equal(buildProductPayload([stored({ condition: "" }), stored({ condition: "Mint" })]), undefined);
});

/* ===================================================================== *
 * THE PHOTO CREDIT, ON THE PAGE
 * ===================================================================== */

test("a stock photo's credit goes into the product description", () => {
  const payload = buildProductPayload([stored({
    photos: [{ id: "p1", url: "https://x/stock.jpg", kind: "stock", credit: "Alice · CC BY-SA 4.0" }],
  })])!;
  assert.ok(payload.descriptionHtml.includes("Photo credit: Alice"), payload.descriptionHtml);
  assert.deepEqual(payload.image, { url: "https://x/stock.jpg", credit: "Alice · CC BY-SA 4.0" });
});

test("a real photo gets NO credit line — there is nobody to credit", () => {
  const payload = buildProductPayload([stored()])!;
  assert.ok(!payload.descriptionHtml.includes("Photo credit"), payload.descriptionHtml);
  assert.equal(payload.image?.credit, undefined);
});

test("the grouping promise is on the product page, not only the variant", () => {
  const payload = buildProductPayload([stored()])!;
  assert.ok(payload.descriptionHtml.includes("not the exact one pictured"), payload.descriptionHtml);
});

/* ===================================================================== *
 * THE IDEMPOTENCY KEY
 * ===================================================================== */

const intent = (over: Partial<Parameters<typeof inventoryIdempotencyKey>[0]> = {}) =>
  inventoryIdempotencyKey({
    storeDomain: "flipthattech.myshopify.com",
    locationId: "gid://shopify/Location/83827884256",
    rows: [
      { inventoryItemId: "gid://shopify/InventoryItem/1", quantity: 2 },
      { inventoryItemId: "gid://shopify/InventoryItem/2", quantity: 1 },
    ],
    ...over,
  });

test("THE SAME INTENT GIVES THE SAME KEY, so a retry is safe", () => {
  // Shopify returns the ORIGINAL result for a key it has seen. A retried
  // timeout must therefore carry the key of the thing it is retrying, or the
  // directive protects nothing.
  assert.equal(intent(), intent());
});

test("ROW ORDER DOES NOT CHANGE THE KEY", () => {
  // The rows come out of a Map, and a different iteration order is not a
  // different intention.
  assert.equal(intent(), intent({
    rows: [
      { inventoryItemId: "gid://shopify/InventoryItem/2", quantity: 1 },
      { inventoryItemId: "gid://shopify/InventoryItem/1", quantity: 2 },
    ],
  }));
});

test("ONE CHANGED QUANTITY GIVES A DIFFERENT KEY", () => {
  // Otherwise Shopify replies with the remembered result and the real change
  // is silently dropped — the "too stable" failure.
  assert.notEqual(intent(), intent({
    rows: [
      { inventoryItemId: "gid://shopify/InventoryItem/1", quantity: 3 },
      { inventoryItemId: "gid://shopify/InventoryItem/2", quantity: 1 },
    ],
  }));
});

test("a different item, location or store is a different key", () => {
  assert.notEqual(intent(), intent({ locationId: "gid://shopify/Location/99" }));
  assert.notEqual(intent(), intent({ storeDomain: "other.myshopify.com" }));
  assert.notEqual(intent(), intent({
    rows: [{ inventoryItemId: "gid://shopify/InventoryItem/9", quantity: 2 }],
  }));
});

test("THE EPOCH MAKES A RETURN TO A PREVIOUS QUANTITY A NEW KEY", () => {
  // The failure a digest of the quantities alone cannot see. A shop sells
  // and restocks constantly: 2 in stock, one sells (1), one comes in (2).
  // That third write has the SAME intent as the first, so it would reuse its
  // key, and Shopify — still remembering it — would reply with the old
  // result and write nothing. The site keeps saying 1 with two on the shelf.
  assert.notEqual(intent({ epoch: 0 }), intent({ epoch: 1 }));
  // And a retry, where no success was recorded, keeps the epoch and the key.
  assert.equal(intent({ epoch: 3 }), intent({ epoch: 3 }));
});

test("the key fits Shopify's 255-character limit with room to spare", () => {
  const key = intent();
  assert.ok(key.length <= 255, `${key.length} characters`);
  assert.match(key, /^ftt-inv-[0-9a-f]{64}$/);
});

test("a huge product's key is still one short string", () => {
  // Forty variants is a lot of rows and must not become a 2KB key.
  const rows = Array.from({ length: 40 }, (_, n) => ({
    inventoryItemId: `gid://shopify/InventoryItem/${n}`, quantity: n,
  }));
  assert.ok(intent({ rows }).length <= 255);
});

test("quantities are normalised the same way the mutation input is", () => {
  // -1 and 0 are both sent as 0, so they are the same intent and must not be
  // two keys for one outcome.
  assert.equal(
    intent({ rows: [{ inventoryItemId: "a", quantity: 0 }] }),
    intent({ rows: [{ inventoryItemId: "a", quantity: -1 }] }),
  );
});
