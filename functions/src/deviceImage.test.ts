import { test } from "node:test";
import assert from "node:assert/strict";
import {
  FoundPhoto, PRESS_IMAGE_CREDIT, findStockPhoto, libraryCacheKey, mayReplace, photoIdentity,
  photoQueries, photoSearchChanged, planPhotoBackfill,
} from "./deviceImage";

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

test("A UNIT WITH ITS OWN PHOTO IS NEVER IN THE LIST TO FILL", () => {
  // A's Commons stock photo makes it a REPLACE candidate, never something
  // the fill path writes over: `itemIds` is only ever units with nothing.
  const plan = planPhotoBackfill([
    phone({ id: "A", item: "iPhone 15 Pro", photos: [{ kind: "stock", url: "u" }] }),
    phone({ id: "B", item: "iPhone 14" }),
    phone({ id: "C", item: "iPhone 14" }),
  ]);
  const pro = plan.find(g => g.key === "apple|iphone 15 pro")!;
  assert.deepEqual(pro.itemIds, []);
  assert.deepEqual(pro.replaceIds, ["A"]);
  assert.deepEqual(plan.find(g => g.key === "apple|iphone 14")!.itemIds, ["B", "C"]);
});

// --- Per colour --------------------------------------------------------------

test("ONE GROUP PER COLOUR — the library is filed per colour", () => {
  // The whole point of the feature. Grouped by product alone, as before, a
  // Gold unit was handed whichever colour was looked up first.
  const plan = planPhotoBackfill([
    phone({ id: "A", color: "Blue" }),
    phone({ id: "B", color: "Blue" }),
    phone({ id: "C", color: "Gold" }),
  ]);
  assert.equal(plan.length, 2);
  assert.deepEqual(plan.map(g => [g.colour, g.itemIds]), [["Blue", ["A", "B"]], ["Gold", ["C"]]]);
});

test("mixed casing is one colour and one lookup", () => {
  const plan = planPhotoBackfill([
    phone({ id: "A", color: "BLACK" }),
    phone({ id: "B", color: "black" }),
    phone({ id: "C", color: "Black" }),
  ]);
  assert.equal(plan.length, 1);
  assert.deepEqual(plan[0].itemIds, ["A", "B", "C"]);
});

test("A COVERED COLOUR DOES NOT BLOCK THE OTHERS", () => {
  // The Blue units have their picture; the Gold ones still need one.
  const plan = planPhotoBackfill([
    phone({ id: "A", color: "Blue", photos: [{ kind: "real", url: "u" }] }),
    phone({ id: "B", color: "Gold" }),
  ]);
  assert.deepEqual(plan.map(g => [g.colour, g.itemIds]), [["Gold", ["B"]]]);
});

test("a colour that already has its press render is done", () => {
  const plan = planPhotoBackfill([
    phone({ id: "A", color: "Blue", photos: [{ kind: "stock", url: "u", credit: PRESS_IMAGE_CREDIT }] }),
  ]);
  assert.deepEqual(plan, []);
});

test("THE WRONG-COLOUR GATE IS SET FROM THE SHELF, not guessed", () => {
  const one = planPhotoBackfill([phone({ id: "A", color: "Blue" })]);
  assert.equal(one[0].soleColour, true);

  const two = planPhotoBackfill([
    phone({ id: "A", color: "Blue" }),
    phone({ id: "B", color: "Gold" }),
  ]);
  for (const g of two) assert.equal(g.soleColour, false, g.colour);
});

test("a unit already covered still counts towards the product's colours", () => {
  // Blue is covered and not planned, but it is still ON THE SHELF, so the
  // Gold group may not use a wrong-colour render: the two sit side by side.
  const plan = planPhotoBackfill([
    phone({ id: "A", color: "Blue", photos: [{ kind: "real", url: "u" }] }),
    phone({ id: "B", color: "Gold" }),
  ]);
  assert.equal(plan[0].soleColour, false);
});

test("replace candidates are listed whether or not anyone asked", () => {
  // The callable decides; the plan only reports. Keeping that split is what
  // lets the same plan serve both presses of the button.
  const plan = planPhotoBackfill([
    phone({ id: "A", photos: [{ kind: "stock", url: "u", credit: "Someone / Wikimedia Commons" }] }),
  ]);
  assert.deepEqual(plan[0].replaceIds, ["A"]);
  assert.deepEqual(plan[0].itemIds, []);
});

// --- The library cache key ---------------------------------------------------

test("THE CACHE KEY CARRIES THE COLOUR", () => {
  // Without it, the first colour looked up is served to every other.
  assert.notEqual(
    libraryCacheKey("Apple", "iPhone 15 Pro", "Blue"),
    libraryCacheKey("Apple", "iPhone 15 Pro", "Gold"),
  );
});

test("and whether a wrong colour was allowed, which changes the right answer", () => {
  assert.notEqual(
    libraryCacheKey("Apple", "iPhone 15 Pro", "Mauve", false),
    libraryCacheKey("Apple", "iPhone 15 Pro", "Mauve", true),
  );
});

test("the same question gives the same key, whatever the spacing or case", () => {
  assert.equal(
    libraryCacheKey("Apple", "iPhone 15 Pro", "Blue"),
    libraryCacheKey("APPLE", "iphone  15   pro", "BLUE"),
  );
});

test("the key is a legal Firestore document id, however long the model", () => {
  const key = libraryCacheKey("Samsung", "Galaxy ".repeat(40), "Titanium Blue");
  assert.ok(key.length <= 140, String(key.length));
  assert.ok(!key.includes("/"));
  assert.match(key, /^[a-z0-9-]+$/);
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

// --- Where a picture comes from, and in what order ---------------------------

const press = (url: string): FoundPhoto => ({
  url, thumbUrl: url, credit: PRESS_IMAGE_CREDIT,
  sourceUrl: "https://cdn.jsdelivr.net/x.jpg", sourceTitle: "android/x.jpg",
});
const commonsPhoto = (url: string): FoundPhoto => ({
  url, thumbUrl: url, credit: "Someone / Wikimedia Commons / CC BY 4.0",
  sourceUrl: "https://commons.wikimedia.org/x", sourceTitle: "File:X.jpg",
});

test("THE LIBRARY IS ASKED FIRST, AND COMMONS NOT AT ALL WHEN IT ANSWERS", async () => {
  const asked: string[] = [];
  const photo = await findStockPhoto("ws1", "Apple", "iPhone 15 Pro", "Blue", {
    library: async () => { asked.push("library"); return press("https://ftt/press.jpg"); },
    commons: async () => { asked.push("commons"); return commonsPhoto("https://ftt/commons.jpg"); },
  });
  assert.equal(photo?.url, "https://ftt/press.jpg");
  assert.deepEqual(asked, ["library"]);
});

test("and Commons is what happens when the library has never heard of it", async () => {
  const asked: string[] = [];
  const photo = await findStockPhoto("ws1", "Nokia", "3310", "Blue", {
    library: async () => { asked.push("library"); return null; },
    commons: async () => { asked.push("commons"); return commonsPhoto("https://ftt/commons.jpg"); },
  });
  assert.equal(photo?.url, "https://ftt/commons.jpg");
  assert.deepEqual(asked, ["library", "commons"]);
});

test("the colour and the gate both reach the library", async () => {
  let seen: unknown[] = [];
  await findStockPhoto("ws1", "Samsung", "Galaxy S23", "Cream", {
    allowOtherColour: true,
    library: async (_ws, _b, _m, colour, options) => {
      seen = [colour, options?.allowOtherColour];
      return null;
    },
    commons: async () => null,
  });
  assert.deepEqual(seen, ["Cream", true]);
});

test("neither source answering is null, not a throw", async () => {
  const photo = await findStockPhoto("ws1", "Apple", "iPhone 15 Pro", "Blue", {
    library: async () => null,
    commons: async () => null,
  });
  assert.equal(photo, null);
});

// --- What a replace may overwrite --------------------------------------------

test("A REAL PHOTO IS NEVER REPLACED", () => {
  // The only path in this module that writes over a picture that already
  // exists. What it refuses IS the safety property.
  assert.equal(mayReplace([{ kind: "real", url: "u" }]), false);
  assert.equal(mayReplace([
    { kind: "stock", url: "u", credit: "Someone / Wikimedia Commons" },
    { kind: "real", url: "v" },
  ]), false);
});

test("nor is a press render that is already the good one", () => {
  assert.equal(mayReplace([{ kind: "stock", url: "u", credit: PRESS_IMAGE_CREDIT }]), false);
});

test("a Wikimedia photo may be replaced — that is the whole point", () => {
  assert.equal(mayReplace([
    { kind: "stock", url: "u", credit: "Someone / Wikimedia Commons / CC BY 4.0" },
  ]), true);
  // And one with no credit recorded at all, which some older rows have.
  assert.equal(mayReplace([{ kind: "stock", url: "u" }]), true);
});
