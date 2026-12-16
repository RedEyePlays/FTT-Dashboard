import { test } from "node:test";
import assert from "node:assert/strict";
import {
  BASE_COLOURS, INDEX_PATHS, LibraryIndex, PHONE_IMAGES_REF, _resetIndexMemo,
  baseColour, libraryImageUrl, loadIndex, matchLibraryImage, parseNameList,
} from "./phoneImageLibrary";
import * as fs from "fs";
import * as path from "path";

// Read, not imported: this project does not enable resolveJsonModule, and
// deviceName.test.ts reads its fixture the same way.
const fixtures = JSON.parse(
  // ".." then "src": correct both from src/ under tsx and from lib/ after a
  // build, which is how `npm test` runs these.
  fs.readFileSync(path.join(__dirname, "..", "src", "phoneImages.fixtures.json"), "utf8"),
) as { ios: string[]; android: string[] };

/**
 * THE ONE THING THAT MUST NOT HAPPEN: a buyer shown a different phone.
 *
 * "iPhone 13" and "iPhone 13 Pro" are two products at two prices, and the
 * repo files them as adjacent names. A prefix match would sell the cheap one
 * with a picture of the expensive one. Half the tests below exist for that
 * single failure, and the fixture is the REAL file list from the pinned
 * commit — the Galaxy S23 / S23 FE / S23 Plus / S23 Ultra set, the BMW
 * edition, the "US Version Pro-Grade Camera 8K Video" noise and all.
 */

const index: LibraryIndex = {
  ios: fixtures.ios,
  android: fixtures.android,
  ref: PHONE_IMAGES_REF,
  fetchedAt: Date.now(),
};

const match = (brand: string, model: string, colour?: string, allowOtherColour = false) =>
  matchLibraryImage(index, brand, model, colour, { allowOtherColour });

// --- Colours -----------------------------------------------------------------

test("every marketing name the brief lists reduces to the right base colour", () => {
  const table: [string, string][] = [
    ["Sierra Blue", "Blue"], ["Pacific Blue", "Blue"], ["Blue Titanium", "Blue"],
    ["Alpine Green", "Green"], ["Teal", "Green"], ["Sage", "Green"],
    ["Graphite", "Black"], ["Midnight", "Black"], ["Space Black", "Black"],
    ["Black Titanium", "Black"], ["Phantom Black", "Black"], ["Jet Black", "Black"],
    ["Starlight", "White"], ["White Titanium", "White"], ["Cream", "White"],
    ["Natural Titanium", "Gray"], ["Space Gray", "Gray"], ["Titanium Gray", "Gray"],
    ["Rose Gold", "Pink"], ["(PRODUCT)RED", "Red"], ["Product Red", "Red"],
    ["Deep Purple", "Purple"], ["Lavender", "Purple"], ["Violet", "Purple"],
    ["Coral", "Orange"], ["Cosmic Orange", "Orange"], ["Desert Titanium", "Gold"],
  ];
  for (const [input, want] of table) {
    assert.equal(baseColour(input), want, input);
  }
});

test("a base colour passes straight through, in any casing", () => {
  for (const base of BASE_COLOURS) {
    assert.equal(baseColour(base), base);
    assert.equal(baseColour(base.toUpperCase()), base);
    assert.equal(baseColour(` ${base.toLowerCase()} `), base);
  }
});

test("THE LONGEST NAME DECIDES, so a titanium finish is not filed by the word titanium", () => {
  // "Black Titanium" must be Black and "Blue Titanium" Blue. Whichever alias
  // a loop reached first used to decide it, and "titanium" says nothing.
  assert.equal(baseColour("Black Titanium"), "Black");
  assert.equal(baseColour("Blue Titanium"), "Blue");
  assert.equal(baseColour("Natural Titanium"), "Gray");
  assert.equal(baseColour("White Titanium"), "White");
});

test("matches whole words — a Redmi is not Red and Goldilocks is not Gold", () => {
  assert.equal(baseColour("Redmi"), "");
  assert.equal(baseColour("Goldilocks"), "");
  assert.equal(baseColour("greenish"), "");
});

test("an unmappable or missing colour is empty, not a guess", () => {
  for (const c of ["", "   ", undefined, null, "Awesome Iceberg"]) {
    assert.equal(baseColour(c), "");
  }
});

// --- Never a different model -------------------------------------------------

test("iPhone 13 DOES NOT MATCH iPhone 13 Pro, Pro Max or mini", () => {
  const hit = match("Apple", "iPhone 13", "Blue");
  assert.equal(hit?.path, "ios/iPhone 13 Blue.jpg");
});

test("each member of the iPhone 13 family gets its own file", () => {
  const table: [string, string][] = [
    ["iPhone 13", "ios/iPhone 13 Blue.jpg"],
    ["iPhone 13 Pro", "ios/iPhone 13 Pro Blue.jpg"],
    ["iPhone 13 Pro Max", "ios/iPhone 13 Pro Max Blue.jpg"],
    ["iPhone 13 mini", "ios/iPhone 13 mini Blue.jpg"],
  ];
  for (const [model, path] of table) {
    assert.equal(match("Apple", model, "Blue")?.path, path, model);
  }
});

test("a model with no file of its own finds nothing rather than its sibling's", () => {
  // The repo has no iPhone 13 Pro in Pink; it has an iPhone 13 Pink. A match
  // here would be the wrong handset.
  assert.equal(match("Apple", "iPhone 13 Pro", "Pink"), null);
});

test("GALAXY S23 DOES NOT MATCH S23 FE, S23 Plus OR S23 Ultra", () => {
  assert.equal(match("Samsung", "Galaxy S23", "Cream")?.path,
    "android/Samsung Galaxy S23 Cream.jpg");
  // Mint is only an S23 FE colour. Reducing it to Green finds the S23's own
  // Green file — the right handset in the colour the repo files it under —
  // and never the FE's picture.
  assert.equal(match("Samsung", "Galaxy S23", "Mint")?.path,
    "android/Samsung Galaxy S23 Green.jpg");
  assert.equal(match("Samsung", "Galaxy S23", "Graphite")?.path,
    "android/Samsung Galaxy S23 Graphite.jpg");
});

test("and the variants find their own files", () => {
  assert.equal(match("Samsung", "Galaxy S23 FE", "Mint")?.path,
    "android/Samsung Galaxy S23 FE Mint.jpg");
  assert.equal(match("Samsung", "Galaxy S23 Plus", "Cream")?.path,
    "android/Samsung Galaxy S23 Plus Cream.jpg");
});

test("iPhone 14 does not take the Plus's picture", () => {
  assert.equal(match("Apple", "iPhone 14", "Purple")?.path, "ios/iPhone 14 Purple.jpg");
  assert.equal(match("Apple", "iPhone 14 Plus", "Purple")?.path,
    "ios/iPhone 14 Plus Purple.jpg");
});

// --- Colour spellings --------------------------------------------------------

test("Sierra Blue on an iPhone finds the Blue file", () => {
  assert.equal(match("Apple", "iPhone 13 Pro", "Sierra Blue")?.path,
    "ios/iPhone 13 Pro Blue.jpg");
  assert.equal(match("Apple", "iPhone 13 Pro", "Sierra Blue")?.colourFallback, false);
});

test("ANDROID COLOURS ARE NOT REDUCED, so the shop's own word is tried first", () => {
  // Only the iOS set is reduced to twelve; Android files carry the full
  // marketing name. "Cream" is a file; baseColour("Cream") is White, and
  // there is no White file, so reducing first would have lost it.
  assert.equal(match("Samsung", "Galaxy S23", "Cream")?.path,
    "android/Samsung Galaxy S23 Cream.jpg");
  assert.equal(match("Samsung", "Galaxy S23", "Lavender")?.path,
    "android/Samsung Galaxy S23 Lavender.jpg");
});

test("the plain file is preferred over the same colour behind a model code", () => {
  // The repo has "Samsung Galaxy S24 Ultra Titanium Blue" AND a dozen
  // regional ones (SC-52E, SCG26, SM-S9280 …). The brief expected SC-52E,
  // from a partial view of the file list; the plain file is the right answer
  // and rule 1 reaches it without needing the padding rules at all.
  const hit = match("Samsung", "Galaxy S24 Ultra", "Titanium Blue");
  assert.equal(hit?.path, "android/Samsung Galaxy S24 Ultra Titanium Blue.jpg");
  assert.equal(hit?.colour, "titanium blue");
  assert.equal(hit?.colourFallback, false);
});

test("A MODEL CODE BETWEEN THE MODEL AND THE COLOUR IS NOISE", () => {
  // Where there is no plain file, the regional one is used: the S22's
  // Graphite exists only as "Samsung Galaxy S22 SC-51C Graphite".
  const hit = match("Samsung", "Galaxy S22", "Graphite");
  assert.equal(hit?.path, "android/Samsung Galaxy S22 SC-51C Graphite.jpg");
  assert.equal(hit?.colourFallback, false);
});

test("so is a pile of marketing copy, but the plain file still wins", () => {
  // The repo has BOTH "Samsung Galaxy S21 Ultra Phantom Black" and
  // "SAMSUNG Galaxy S21 Ultra  US Version  Pro-Grade Camera 8K Video 108MP
  // High Res Phantom Black". The plain one is the product shot.
  assert.equal(match("Samsung", "Galaxy S21 Ultra", "Phantom Black")?.path,
    "android/Samsung Galaxy S21 Ultra Phantom Black.jpg");
});

test("THE LEAST-PADDED FILE WINS, WHICH IS WHAT KEEPS AN EDITION OUT", () => {
  // A unit typed in as plain "Black" on a Galaxy S22: there is no exact
  // "Galaxy S22 Black", so every candidate ends in "black" with a different
  // amount of padding in front. By name alone "Samsung Galaxy S22 Enterprise
  // Edition Phantom Black" sorts first — e before p — and the listing for an
  // ordinary S22 would have shown the Enterprise Edition.
  assert.equal(match("Samsung", "Galaxy S22", "Black")?.path,
    "android/Samsung Galaxy S22 Phantom Black.jpg");
  // Same shape, regional model numbers instead of an edition name.
  assert.equal(match("Samsung", "Galaxy S24 Ultra", "Black")?.path,
    "android/Samsung Galaxy S24 Ultra Titanium Black.jpg");
});

test("A COLLECTOR'S EDITION IS NOT THE PRODUCT SHOT", () => {
  // "Samsung Galaxy S22 Enterprise Edition Phantom Black" and "Samsung
  // Galaxy S22 Ultra BMW M Edition" are real phones, but an edition name is
  // always extra words beside the plain file for the same model — so the
  // exact match, and failing that the least-padded one, is the plain file.
  assert.equal(match("Samsung", "Galaxy S22", "Phantom Black")?.path,
    "android/Samsung Galaxy S22 Phantom Black.jpg");
  assert.equal(match("Samsung", "Galaxy S22 Ultra", "Phantom Black")?.path,
    "android/Samsung Galaxy S22 Ultra Phantom Black.jpg");
});

test("double spaces in a filename do not stop a match", () => {
  // "Galaxy S21 Ultra  US Version" — two spaces, in the repo as shipped.
  assert.ok(match("Samsung", "Galaxy S21 Ultra", "Phantom Silver"));
});

test("brand casing in the filename does not matter (SAMSUNG vs Samsung)", () => {
  assert.ok(match("samsung", "galaxy s21 ultra", "phantom black"));
  assert.ok(match("SAMSUNG", "GALAXY S21 ULTRA", "PHANTOM BLACK"));
});

// --- Choosing between several files ------------------------------------------



test("the same shelf always picks the same picture", () => {
  const once = match("Samsung", "Galaxy S24 Ultra", "Titanium Green")?.path;
  for (let i = 0; i < 5; i++) {
    assert.equal(match("Samsung", "Galaxy S24 Ultra", "Titanium Green")?.path, once);
  }
});

// --- Colourless files (how Pixels are filed) ---------------------------------

test("a Pixel matches its colourless file — for Google that IS the product shot", () => {
  const hit = match("Google", "Pixel 8 Pro", "Obsidian");
  assert.equal(hit?.path, "android/Google Pixel 8 Pro.jpg");
  assert.equal(hit?.colour, "");
  assert.equal(hit?.colourFallback, true);
});

test("Pixel 7 does not take the 7 Pro's file", () => {
  assert.equal(match("Google", "Pixel 7", "Snow")?.path, "android/Google Pixel 7.jpg");
  assert.equal(match("Google", "Pixel 7 Pro", "Snow")?.path, "android/Google Pixel 7 Pro.jpg");
});

// --- The wrong-colour gate ---------------------------------------------------

test("A WRONG COLOUR IS REFUSED unless the product has only one", () => {
  // The repo files the Galaxy S23 per colour and has no Iceberg. On a product
  // with several colours on the shelf, any other render sits next to a
  // right-colour one and the mismatch is obvious — including the colourless
  // file, which is itself a render in some particular finish.
  assert.equal(match("Samsung", "Galaxy S23", "Awesome Iceberg"), null);

  const allowed = match("Samsung", "Galaxy S23", "Awesome Iceberg", true);
  assert.ok(allowed);
  assert.equal(allowed!.colourFallback, true);
});

test("BUT A COLOURLESS FILE IS NOT A WRONG COLOUR WHEN IT IS ALL THE REPO HAS", () => {
  // Google files no Pixel by colour, so its one file is the product shot and
  // needs no gate. This is the difference between "the repo has a better
  // file and we are not using it" and "this is the file".
  assert.equal(match("Google", "Pixel 8 Pro", "Obsidian")?.path,
    "android/Google Pixel 8 Pro.jpg");
  assert.equal(match("Samsung", "Galaxy S23", "Awesome Iceberg"), null);
});

test("A BARE \"GALAXY\" IS NOT AN S22", () => {
  // `inferBrandModel("Samsung Galaxy")` gives the model "Galaxy", and "s22"
  // is not a variant word — so this matched "Samsung Galaxy S22 Phantom
  // Black" and would have shown an S22 on the listing of whatever it was.
  for (const colour of ["Phantom Black", "Cream", "Silver", "Graphite", undefined]) {
    assert.equal(match("Samsung", "Galaxy", colour), null, String(colour));
    assert.equal(match("Samsung", "Galaxy", colour, true), null, String(colour));
  }
});

test("nor is a bare line name another generation of it", () => {
  assert.equal(match("Apple", "iPhone", "Blue"), null);
  assert.equal(match("Samsung", "Galaxy Note", "Black"), null);
  assert.equal(match("Google", "Pixel", "Obsidian"), null);
});

test("BUT A REGIONAL MODEL NUMBER IS STILL NOISE", () => {
  // The guard must not be so wide that it throws away the model codes rule 2
  // exists for: "SM-S9280", "SCG26", "G990A" are longer, hyphenated or carry
  // a trailing letter, and none of them names a line.
  assert.ok(match("Samsung", "Galaxy S21 FE", "Graphite"));
  assert.equal(match("Samsung", "Galaxy S22", "Graphite")?.path,
    "android/Samsung Galaxy S22 SC-51C Graphite.jpg");
});

test("the line guard's boundary, file by file", () => {
  // A hand-made index, because the question is exactly where the guard's
  // edge falls and the real list does not isolate it: every one of these
  // codes also exists alongside a plain file that would mask the answer.
  const only = (name: string): LibraryIndex =>
    ({ ios: [], android: [name], ref: PHONE_IMAGES_REF, fetchedAt: 0 });
  const ask = (name: string, model: string) =>
    matchLibraryImage(only(name), "Samsung", model, "Cream");

  // Regional model numbers are noise, whatever shape they come in.
  for (const code of ["SCG26", "G990A", "SM-S9280", "SC-52E", "S916"]) {
    assert.ok(ask(`Samsung Galaxy S24 ${code} Cream`, "Galaxy S24"), code);
  }
  // A line name is a different phone, however short.
  for (const line of ["S24", "A54", "Z4", "20", "5"]) {
    assert.equal(ask(`Samsung Galaxy ${line} Cream`, "Galaxy"), null, line);
  }
});

test("a blank model matches nothing, whatever the brand", () => {
  // Brand alone leaves ["samsung"], every Samsung file starts with it, and
  // "galaxy" is not a variant word — so this used to hand back a Galaxy S24.
  for (const model of ["", "   "]) {
    assert.equal(match("Samsung", model, "Blue"), null, JSON.stringify(model));
    assert.equal(match("Samsung", model, "Blue", true), null, JSON.stringify(model));
    assert.equal(match("Apple", model, "Blue"), null, JSON.stringify(model));
  }
});

test("and when it is allowed, Black is preferred", () => {
  assert.equal(match("Samsung", "Galaxy S23", "Awesome Iceberg", true)?.path,
    "android/Samsung Galaxy S23 Phantom Black.jpg");
});

test("a model the repo has never heard of is null either way", () => {
  assert.equal(match("Apple", "iPhone 42", "Blue"), null);
  assert.equal(match("Apple", "iPhone 42", "Blue", true), null);
  assert.equal(match("Nokia", "3310", "Blue"), null);
});

// --- The CDN and the index ---------------------------------------------------

test("THE REF IS A COMMIT, not a branch", () => {
  assert.match(PHONE_IMAGES_REF, /^[0-9a-f]{40}$/);
});

test("the URL is pinned to it and escapes the spaces in a filename", () => {
  assert.equal(libraryImageUrl("ios/iPhone 13 Pro Blue.jpg"),
    `https://cdn.jsdelivr.net/gh/orcastor/phone_images@${PHONE_IMAGES_REF}`
    + "/ios/iPhone%2013%20Pro%20Blue.jpg");
  assert.ok(!libraryImageUrl("ios/x.jpg").includes("@master"));
});

test("a match's url is that of its own path", () => {
  const hit = match("Apple", "iPhone 13 Pro", "Blue")!;
  assert.equal(hit.url, libraryImageUrl(hit.path));
});

test("the name list is parsed as the repo ships it", () => {
  const text = "Google Pixel 8 Pro\r\nSamsung Galaxy S23  Cream\n\nSamsung Galaxy S23 Cream\nXiaomi 13\n";
  const names = parseNameList(text, "android");
  // Double spaces collapsed, blank lines dropped, the duplicate that creates
  // removed, and a brand we cannot identify left out.
  assert.deepEqual(names, ["Google Pixel 8 Pro", "Samsung Galaxy S23 Cream"]);
});

test("iOS names are kept whatever they start with", () => {
  assert.deepEqual(parseNameList("iPhone 13 Blue\niPad\n", "ios"), ["iPhone 13 Blue", "iPad"]);
});

test("THE INDEX IS FETCHED FROM THE PINNED REF AND THEN CACHED", async () => {
  _resetIndexMemo();
  const asked: string[] = [];
  const fetchFn = (async (url: string) => {
    asked.push(String(url));
    return {
      ok: true,
      text: async () => String(url).includes("/ios/")
        ? "iPhone 13 Blue\n" : "Samsung Galaxy S23 Cream\n",
    };
  }) as unknown as typeof fetch;

  const writes: Record<string, unknown>[] = [];
  const db = {
    doc: () => ({
      get: async () => ({ data: () => undefined }),
      set: async (d: Record<string, unknown>) => { writes.push(d); },
    }),
  } as unknown as import("firebase-admin").firestore.Firestore;

  const first = await loadIndex({ fetchFn, db });
  assert.deepEqual(first?.ios, ["iPhone 13 Blue"]);
  assert.deepEqual(first?.android, ["Samsung Galaxy S23 Cream"]);
  assert.equal(asked.length, INDEX_PATHS.length);
  for (const url of asked) assert.ok(url.includes(PHONE_IMAGES_REF), url);

  // Cached in memory: a second call asks jsDelivr nothing.
  await loadIndex({ fetchFn, db });
  assert.equal(asked.length, INDEX_PATHS.length);

  // And written to Firestore, compressed, with the ref it came from.
  assert.equal(writes.length, 1);
  assert.equal(writes[0].ref, PHONE_IMAGES_REF);
  assert.equal(typeof writes[0].gz, "string");
});

test("a cached copy is read back without touching the network", async () => {
  _resetIndexMemo();
  const zlib = await import("zlib");
  const gz = zlib.gzipSync(JSON.stringify({ ios: ["iPhone 13 Blue"], android: [] }))
    .toString("base64");
  let fetched = 0;
  const fetchFn = (async () => { fetched++; return { ok: true, text: async () => "" }; }) as unknown as typeof fetch;
  const db = {
    doc: () => ({
      get: async () => ({ data: () => ({ ref: PHONE_IMAGES_REF, fetchedAt: Date.now(), gz }) }),
      set: async () => undefined,
    }),
  } as unknown as import("firebase-admin").firestore.Firestore;

  const index = await loadIndex({ fetchFn, db });
  assert.deepEqual(index?.ios, ["iPhone 13 Blue"]);
  assert.equal(fetched, 0);
});

test("A CACHE FROM A DIFFERENT REF IS IGNORED", async () => {
  _resetIndexMemo();
  const zlib = await import("zlib");
  const gz = zlib.gzipSync(JSON.stringify({ ios: ["stale"], android: ["stale"] })).toString("base64");
  let fetched = 0;
  const fetchFn = (async (url: string) => {
    fetched++;
    return { ok: true, text: async () => String(url).includes("/ios/") ? "iPhone 13 Blue\n" : "Google Pixel 8 Pro\n" };
  }) as unknown as typeof fetch;
  const db = {
    doc: () => ({
      get: async () => ({ data: () => ({ ref: "0".repeat(40), fetchedAt: Date.now(), gz }) }),
      set: async () => undefined,
    }),
  } as unknown as import("firebase-admin").firestore.Firestore;

  const index = await loadIndex({ fetchFn, db });
  assert.deepEqual(index?.ios, ["iPhone 13 Blue"]);
  assert.equal(fetched, INDEX_PATHS.length);
});

test("a stale cache is refetched after the week is up", async () => {
  _resetIndexMemo();
  const zlib = await import("zlib");
  const gz = zlib.gzipSync(JSON.stringify({ ios: ["stale"], android: ["stale"] })).toString("base64");
  let fetched = 0;
  const fetchFn = (async (url: string) => {
    fetched++;
    return { ok: true, text: async () => String(url).includes("/ios/") ? "fresh\n" : "Google Pixel 8 Pro\n" };
  }) as unknown as typeof fetch;
  const eightDays = 8 * 24 * 60 * 60 * 1000;
  const db = {
    doc: () => ({
      get: async () => ({ data: () => ({ ref: PHONE_IMAGES_REF, fetchedAt: Date.now() - eightDays, gz }) }),
      set: async () => undefined,
    }),
  } as unknown as import("firebase-admin").firestore.Firestore;

  const index = await loadIndex({ fetchFn, db });
  assert.deepEqual(index?.ios, ["fresh"]);
  assert.equal(fetched, INDEX_PATHS.length);
});

test("JSDELIVR BEING DOWN IS NOT AN ERROR — there is simply no library", async () => {
  _resetIndexMemo();
  const db = {
    doc: () => ({ get: async () => ({ data: () => undefined }), set: async () => undefined }),
  } as unknown as import("firebase-admin").firestore.Firestore;

  for (const fetchFn of [
    (async () => { throw new Error("ENOTFOUND"); }) as unknown as typeof fetch,
    (async () => ({ ok: false, status: 503, text: async () => "" })) as unknown as typeof fetch,
  ]) {
    _resetIndexMemo();
    assert.equal(await loadIndex({ fetchFn, db }), null);
  }
});
