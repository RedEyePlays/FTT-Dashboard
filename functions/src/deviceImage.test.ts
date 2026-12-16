import { test } from "node:test";
import assert from "node:assert/strict";
import { photoIdentity, photoQueries, photoSearchChanged, planPhotoBackfill } from "./deviceImage";

// THE BUG THESE TESTS EXIST FOR: the automatic photo fetch read the stored
// `brand` and `model` fields, which on a shop's records are almost always
// blank — everything is in the item name. So the search never ran, the units
// had no photos, and the Shopify drafts went up with no image.
//
// Nothing here touches Firestore or Cloud Storage: these cover the DECISIONS
// the trigger makes around them — who to search for, when to search again,
// what to search for, and which units a backfill would touch.

const phone = (over: Record<string, unknown> = {}) => ({
  id: "FTT-1", item: "iPhone 15 Pro", deviceType: "Phone", condition: "Good",
  status: "ready", ...over,
});

// --- Who are we searching for? ----------------------------------------------

test("a blank brand/model with the model in the item name still has an identity", () => {
  const id = photoIdentity(phone({ brand: "", model: "" }));
  assert.deepEqual(id, { brand: "Apple", model: "iPhone 15 Pro" });
});

test("the search phrase built from that identity names the brand AND the model", () => {
  // What actually goes to Commons for FTT-000828 and its kind.
  const id = photoIdentity(phone({ brand: "", model: "" }))!;
  assert.deepEqual(photoQueries(id.brand, id.model, "Blue")[0], "iPhone 15 Pro Blue back");
});

test("stored fields still win over the item name when they are there", () => {
  const id = photoIdentity(phone({ brand: "Samsung", model: "Galaxy S23", item: "iPhone 15 Pro" }));
  assert.deepEqual(id, { brand: "Samsung", model: "Galaxy S23" });
});

// --- When do we search again? -----------------------------------------------

test("a new unit searches", () => {
  assert.equal(photoSearchChanged(undefined, phone()), true);
});

test("RENAMING THE ITEM RE-FIRES, though the stored brand stayed blank", () => {
  // The old check compared before.brand to after.brand — both "" — and
  // concluded nothing had changed. This is the regression.
  const before = phone({ item: "iPhone 13", brand: "", model: "" });
  const after = phone({ item: "iPhone 15 Pro", brand: "", model: "" });
  assert.equal(photoSearchChanged(before, after), true);
});

test("changing the colour re-fires, because the colour is part of the query", () => {
  assert.equal(photoSearchChanged(phone({ color: "Blue" }), phone({ color: "Black" })), true);
});

test("AN UNRELATED EDIT DOES NOT re-fire", () => {
  for (const edit of [
    { targetPrice: 650 }, { condition: "Fair" }, { notes: "screen swapped" },
    { status: "sold" }, { storage: "256GB" },
  ]) {
    assert.equal(photoSearchChanged(phone(), phone(edit)), false, JSON.stringify(edit));
  }
});

test("a cosmetic rename that means the same phone does not re-fire", () => {
  // "iPhone 15 Pro 128GB Unlocked" infers to the same brand and model.
  const before = phone({ item: "iPhone 15 Pro" });
  const after = phone({ item: "iPhone 15 Pro 128GB Unlocked" });
  assert.equal(photoSearchChanged(before, after), false);
});

// --- What do we search for? --------------------------------------------------

test("REAR VIEW FIRST, THEN COLOUR, THEN THE PLAIN MODEL", () => {
  assert.deepEqual(photoQueries("Apple", "iPhone 15 Pro", "Blue"), [
    "iPhone 15 Pro Blue back",
    "iPhone 15 Pro Blue",
    "iPhone 15 Pro back",
    "iPhone 15 Pro",
  ]);
});

test("each step drops exactly one constraint, and the last is the bare model", () => {
  const queries = photoQueries("Apple", "iPhone 15 Pro", "Blue");
  assert.equal(queries.at(-1), "iPhone 15 Pro");
  for (const q of queries) assert.ok(q.includes("iPhone 15 Pro"), q);
});

test("with no colour, the rear query still comes before the plain one", () => {
  assert.deepEqual(photoQueries("Apple", "iPhone 15 Pro"), ["iPhone 15 Pro back", "iPhone 15 Pro"]);
  assert.deepEqual(photoQueries("Apple", "iPhone 15 Pro", "   "), ["iPhone 15 Pro back", "iPhone 15 Pro"]);
});

// --- Which units would a backfill touch? -------------------------------------

test("ONE LOOKUP PER PRODUCT KEY, not per unit", () => {
  const plan = planPhotoBackfill([
    phone({ id: "A", item: "iPhone 15 Pro" }),
    phone({ id: "B", item: "iPhone 15 Pro 256GB" }),
    phone({ id: "C", item: "iPhone 15 Pro Unlocked" }),
  ]);
  assert.equal(plan.length, 1);
  assert.deepEqual(plan[0].itemIds.sort(), ["A", "B", "C"]);
});

test("a product where ANY unit already has a photo is left alone", () => {
  // groupImage has something to send already; a second lookup buys nothing.
  const plan = planPhotoBackfill([
    phone({ id: "A", photos: [{ kind: "real", url: "u" }] }),
    phone({ id: "B" }),
  ]);
  assert.deepEqual(plan, []);
});

test("A UNIT WITH ITS OWN PHOTO IS NEVER IN THE LIST TO OVERWRITE", () => {
  const plan = planPhotoBackfill([
    phone({ id: "A", item: "iPhone 15 Pro", photos: [{ kind: "stock", url: "u" }] }),
    phone({ id: "B", item: "iPhone 14" }),
    phone({ id: "C", item: "iPhone 14" }),
  ]);
  assert.deepEqual(plan.map(g => g.itemIds), [["B", "C"]]);
});

test("the group carries the commonest colour, for the colour-first query", () => {
  const plan = planPhotoBackfill([
    phone({ id: "A", color: "Blue" }),
    phone({ id: "B", color: "Blue" }),
    phone({ id: "C", color: "Black" }),
  ]);
  assert.equal(plan[0].colour, "Blue");
});

test("the key is the sync's own product key, so the right products get re-pushed", () => {
  const plan = planPhotoBackfill([phone()]);
  assert.equal(plan[0].key, "apple|iphone 15 pro");
});

test("something we cannot search for is not planned", () => {
  const plan = planPhotoBackfill([
    phone({ id: "A", item: "Phone" }),            // one token, nothing to search
    phone({ id: "B", item: "", brand: "", model: "" }),
    phone({ id: "C", item: "iPhone 15 Pro", deviceType: "Accessory" }),  // not syncable
  ]);
  assert.deepEqual(plan, []);
});

test("the biggest group comes first — the most listings fixed per lookup", () => {
  const plan = planPhotoBackfill([
    phone({ id: "A", item: "iPhone 13" }),
    phone({ id: "B", item: "iPhone 15 Pro" }),
    phone({ id: "C", item: "iPhone 15 Pro" }),
    phone({ id: "D", item: "iPhone 15 Pro" }),
  ]);
  assert.deepEqual(plan.map(g => g.itemIds.length), [3, 1]);
});
