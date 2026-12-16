/**
 * PRODUCT PHOTOS FROM orcastor/phone_images.
 *
 * Wikimedia Commons is hit or miss: amateur shots, the wrong colour, the
 * wrong angle, sometimes a phone in somebody's hand on a kitchen table. This
 * repo is the thing the owner actually wants — manufacturers' press renders,
 * back and front on white, 612×760, one per colour — and it is free, MIT, and
 * needs no key.
 *
 * The images are manufacturers' press images re-hosted by the repo. That is
 * the owner's decision and the owner has taken it; this module only says
 * which file matches which phone.
 *
 * WHAT IS NOT HERE, AND WHY: the brief's `loadIndex()` was to read jsDelivr's
 * flat file list. jsDelivr refuses this package —
 *
 *   GET https://data.jsdelivr.com/v1/packages/gh/orcastor/phone_images@<sha>
 *   → 403 {"message": "Package size exceeded the configured limit of 50 MB."}
 *
 * — at any ref, because the repo is 31,315 files of JPEG. Individual files on
 * the CDN are served normally, so the repo's OWN name lists (`ios/ios` and
 * `android/android`, which its README publishes for exactly this purpose) are
 * the index instead: two text files, 4 KB and 915 KB, fetched over the same
 * pinned CDN URL as the images.
 */

import * as admin from "firebase-admin";
import * as zlib from "zlib";
import { promisify } from "util";

const gzip = promisify(zlib.gzip);
const gunzip = promisify(zlib.gunzip);

/**
 * THE REF IS PINNED TO A COMMIT, not to `master`.
 *
 * A moving ref means the picture on a live listing can change under us, and
 * worse, that a renamed file turns a correct match into a 404 weeks after the
 * code that chose it was reviewed. jsDelivr caches a commit ref permanently
 * and a branch ref for twelve hours, so pinning is also the faster of the two.
 *
 * To move it: check out the repo, take the SHA, run the tests. The fixtures
 * in phoneImageLibrary.test.ts come from this commit.
 */
export const PHONE_IMAGES_REF = "9950a65fbc3f19461974dbda8afe9491caf8d5a5";

const CDN = "https://cdn.jsdelivr.net/gh/orcastor/phone_images";

/** Where a file lives on the CDN, at the pinned commit. */
export function libraryImageUrl(path: string): string {
  return `${CDN}@${PHONE_IMAGES_REF}/${path.split("/").map(encodeURIComponent).join("/")}`;
}

/** The two name lists the repo publishes, which stand in for an index. */
export const INDEX_PATHS = ["ios/ios", "android/android"] as const;

/* ---------------- Colours ---------------- */

/**
 * The repo's own colour reduction, copied from its color.py.
 *
 * TWELVE BASE COLOURS, and they are the repo's twelve, not ours: this map
 * exists to spell a filename, so the only opinion that counts is the one that
 * named the files. Marketing names that are not in the repo's table but turn
 * up on our shelf are mapped to the base colour they plainly are.
 *
 * Note what this is NOT for: the colour a customer sees. "Sierra Blue" is the
 * colour of the phone and stays that on the listing; "Blue" is only how the
 * picture of it is filed.
 */
export const BASE_COLOURS = [
  "Black", "White", "Gold", "Silver", "Pink", "Gray",
  "Blue", "Red", "Green", "Yellow", "Purple", "Orange",
] as const;

export type BaseColour = typeof BASE_COLOURS[number];

const COLOUR_MAP: Record<BaseColour, string[]> = {
  // Straight from color.py, plus the names this shop writes on its own tickets.
  Black: ["black", "midnight", "graphite", "jet black", "matte black", "blackslate",
    "black titanium", "space black", "phantom black", "onyx", "obsidian", "carbon"],
  White: ["white", "starlight", "whitesilver", "white titanium", "cloud white",
    "cream", "ceramic white", "porcelain"],
  Gold: ["gold", "desert titanium", "light gold", "champagne"],
  Silver: ["silver", "platinum"],
  Pink: ["pink", "rose gold", "soft pink", "rose", "peach"],
  Gray: ["gray", "grey", "space gray", "space grey", "natural titanium",
    "titanium gray", "titanium grey", "graphite gray", "slate"],
  Blue: ["blue", "sierra blue", "pacific blue", "blue titanium", "ultramarine",
    "mist blue", "sky blue", "deep blue", "navy", "indigo", "ice blue"],
  Red: ["red", "product red", "(product)red", "crimson", "scarlet"],
  Green: ["green", "alpine green", "teal", "sage", "mint", "emerald", "lime"],
  Yellow: ["yellow", "lemon"],
  Purple: ["purple", "deep purple", "lavender", "violet", "lilac"],
  Orange: ["coral", "cosmic orange", "orange", "tangerine", "amber"],
};

const norm = (s: unknown): string =>
  String(s ?? "").toLowerCase().replace(/\s+/g, " ").trim();

/**
 * Our colour word reduced to one of the repo's twelve, or "".
 *
 * LONGEST NAME FIRST, so "Blue Titanium" is Blue rather than being decided by
 * whichever of "blue" and "titanium" the loop happened to reach — and so
 * "Black Titanium" is Black rather than Gray. The word "titanium" alone says
 * nothing about colour; every titanium name in the table carries the colour
 * next to it.
 */
export function baseColour(colour: unknown): BaseColour | "" {
  const want = norm(colour);
  if (!want) return "";

  let best: BaseColour | "" = "";
  let bestLen = 0;
  for (const base of BASE_COLOURS) {
    for (const alias of COLOUR_MAP[base]) {
      if (alias.length <= bestLen) continue;
      // Whole words: "redmi" is not Red, and "goldilocks" is not Gold.
      if (new RegExp(`(^|[^a-z])${escapeRe(alias)}([^a-z]|$)`).test(want)) {
        best = base;
        bestLen = alias.length;
      }
    }
  }
  return best;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/* ---------------- The index ---------------- */

export interface LibraryIndex {
  /** Every photo name, by platform, exactly as the repo files it. */
  ios: string[];
  android: string[];
  ref: string;
  fetchedAt: number;
}

/**
 * ONLY THE BRANDS WE CAN IDENTIFY ARE KEPT.
 *
 * The full list is 31,315 names and 1.29 MB of text — over Firestore's 1 MiB
 * document limit on its own, before a cache wrapper. We can only infer Apple,
 * Samsung and Google (deviceName.ts), so a Xiaomi name can never be looked
 * up and there is no reason to carry it. 10,068 names and 485 KB, gzipped to
 * 45 KB, is what actually gets stored.
 *
 * Widen this the day deviceName.ts learns a fourth brand, not before.
 */
export const INDEXED_BRANDS = ["samsung", "google"] as const;

const keepAndroid = (name: string): boolean => {
  const first = norm(name).split(" ")[0];
  return (INDEXED_BRANDS as readonly string[]).includes(first);
};

/** Parse a name list as the repo ships it: one photo name per line, no extension. */
export function parseNameList(text: string, platform: "ios" | "android"): string[] {
  const names = text.split(/\r?\n/)
    .map(l => l.replace(/\s+/g, " ").trim())
    .filter(l => l.length > 0 && !l.startsWith("#"));
  const kept = platform === "android" ? names.filter(keepAndroid) : names;
  return [...new Set(kept)];
}

const CACHE_DOC = "meta/phoneImageIndex";
const TTL_MS = 7 * 24 * 60 * 60 * 1000;          // a week

let memo: LibraryIndex | null = null;

/** For tests, and for the day the pinned ref moves. */
export function _resetIndexMemo(): void {
  memo = null;
}

export interface IndexDeps {
  fetchFn?: typeof fetch;
  db?: admin.firestore.Firestore;
  now?: () => number;
}

/**
 * The index, from memory, then Firestore, then the CDN.
 *
 * THREE LAYERS BECAUSE EACH SAVES A DIFFERENT COST. The memo saves a
 * Firestore read per lookup inside one warm instance; the Firestore copy
 * saves a 915 KB download per cold start, of which there are many; the
 * week-long TTL saves asking at all for a ref that cannot change, since it is
 * a commit. The TTL is there for the day somebody moves the ref — not
 * because the data behind it goes stale.
 *
 * Stored gzipped and base64'd: 485 KB of names becomes about 61 KB, which
 * leaves the 1 MiB document limit a long way off even as the repo grows.
 */
export async function loadIndex(deps: IndexDeps = {}): Promise<LibraryIndex | null> {
  const now = deps.now ?? Date.now;
  const db = deps.db ?? admin.firestore();

  if (memo && memo.ref === PHONE_IMAGES_REF && now() - memo.fetchedAt < TTL_MS) return memo;

  try {
    const snap = await db.doc(CACHE_DOC).get();
    const data = snap.data() as { ref?: string; fetchedAt?: number; gz?: string } | undefined;
    if (data?.gz && data.ref === PHONE_IMAGES_REF && now() - (data.fetchedAt ?? 0) < TTL_MS) {
      const text = (await gunzip(Buffer.from(data.gz, "base64"))).toString("utf8");
      const parsed = JSON.parse(text) as { ios: string[]; android: string[] };
      memo = { ...parsed, ref: PHONE_IMAGES_REF, fetchedAt: data.fetchedAt ?? now() };
      return memo;
    }
  } catch {
    // A missing or unreadable cache is not an error; fetch it again.
  }

  const fetchFn = deps.fetchFn ?? fetch;
  const lists: Record<string, string[]> = {};
  for (const path of INDEX_PATHS) {
    try {
      const res = await fetchFn(libraryImageUrl(path));
      if (!res.ok) return null;
      const platform = path.startsWith("ios") ? "ios" : "android";
      lists[platform] = parseNameList(await res.text(), platform);
    } catch {
      return null;                        // jsDelivr down: no library, use Commons
    }
  }
  if (!lists.ios?.length || !lists.android?.length) return null;

  const index: LibraryIndex = {
    ios: lists.ios,
    android: lists.android,
    ref: PHONE_IMAGES_REF,
    fetchedAt: now(),
  };
  memo = index;

  try {
    const gz = (await gzip(JSON.stringify({ ios: index.ios, android: index.android })))
      .toString("base64");
    await db.doc(CACHE_DOC).set({ ref: PHONE_IMAGES_REF, fetchedAt: index.fetchedAt, gz });
  } catch {
    // The memo is enough for this instance; the next cold start retries.
  }
  return index;
}

/* ---------------- Matching ---------------- */

/**
 * Words that make a DIFFERENT PHONE, and must never be swallowed as noise.
 *
 * THIS IS THE WHOLE SAFETY PROPERTY OF THIS MODULE. "Samsung Galaxy S23 FE
 * Cream" starts with "Samsung Galaxy S23" and ends with "Cream", so any rule
 * that allows arbitrary text in between matches it for a plain Galaxy S23 —
 * and a buyer is shown the wrong handset. Same for iPhone 13 against
 * "iPhone 13 Pro" and "iPhone 13 mini".
 *
 * A missing picture is the status quo and costs nothing. A picture of a
 * different phone is a customer complaint, so this list FAILS CLOSED: if the
 * token after the model could be a variant, there is no match. The cost of a
 * false positive here — "5G" on a file for the same phone — is that we fall
 * through to Commons, which is where we were before.
 */
export const VARIANT_WORDS = [
  "fe", "plus", "ultra", "pro", "max", "mini", "lite", "note", "neo", "edge",
  "fold", "flip", "active", "prime", "se", "5g", "4g", "e", "m", "xl", "air",
];

export interface LibraryMatch {
  /** The path under the repo root, e.g. "ios/iPhone 13 Pro Blue.jpg". */
  path: string;
  /** The CDN URL at the pinned commit. */
  url: string;
  /** The colour the file is actually of, or "" when the file names none. */
  colour: string;
  /** True when the colour asked for is NOT the colour of this picture. */
  colourFallback: boolean;
}

export interface MatchOptions {
  /**
   * May a file in a DIFFERENT colour be used?
   *
   * Only ever true for a product with one colour on the shelf. On a product
   * with several, a wrong-colour render is shown next to the right-colour
   * one and the mismatch is obvious and embarrassing; on a single-colour
   * product there is nothing to compare it with and a correct handset in the
   * wrong finish beats an empty listing. The brief asks for exactly this and
   * it is the second-biggest risk in the feature.
   */
  allowOtherColour?: boolean;
}

/** Tokens of a name, lowercased, double spaces collapsed. */
const words = (s: string): string[] => norm(s).split(" ").filter(Boolean);

/**
 * A token that NAMES A LINE rather than describing one: "s22", "a54", "z4",
 * or the bare number in "Note 20".
 *
 * Found by mutation testing, not by reading the code: a unit whose model is
 * just "Galaxy" — which `inferBrandModel("Samsung Galaxy")` produces — matched
 * "Samsung Galaxy S22 Phantom Black" and would have put an S22 on the
 * listing. "s22" is not in VARIANT_WORDS and never could be; there is one of
 * these per phone Samsung has ever made.
 *
 * Deliberately narrower than "looks like a code": one optional letter and at
 * most TWO digits. Samsung's lines are S22, A54, Z4, Note 20 — never three
 * digits — while its regional codes are "s916", "g990a", "scg26", "sm-s9280".
 * Three was the first guess and it swallowed "Samsung Galaxy S23 Plus S916",
 * which is a code, not a phone.
 */
const MODEL_LINE = /^[a-z]?\d{1,2}$/;

/**
 * Does `name` begin with exactly these model words — and not with a LONGER
 * model that merely starts the same way?
 *
 * Returns the remaining words, or null. The emptiness of the check is the
 * point: "iphone 13" against "iphone 13 pro black" leaves ["pro", "black"],
 * and "pro" is a variant word, so the caller rejects it.
 */
function afterModel(name: string, modelWords: string[]): string[] | null {
  const got = words(name);
  if (got.length < modelWords.length) return null;
  for (let i = 0; i < modelWords.length; i++) {
    if (got[i] !== modelWords[i]) return null;
  }
  return got.slice(modelWords.length);
}

/**
 * The best file for one phone, or null.
 *
 * The order is most-specific-first, and every step but the last two insists
 * on the right colour:
 *
 *   1. exact `<model> <colour>`
 *   2. `<model> … <colour>` with a model code or marketing noise between
 *   3. the same model in another colour — only with `allowOtherColour`
 *   4. the model with no colour in the name at all (how Pixels are filed)
 *
 * Within a step, the file with the least noise wins, and a plain file beats a
 * collector's edition. Ties break on the name, so the same shelf always picks
 * the same picture.
 */
export function matchLibraryImage(
  index: LibraryIndex,
  brand: string,
  model: string,
  colour?: string,
  options: MatchOptions = {},
): LibraryMatch | null {
  const b = norm(brand);
  const ios = b === "apple";
  const names = ios ? index.ios : index.android;
  if (!names?.length) return null;

  // iOS files carry no brand ("iPhone 13 Pro Blue"); Android files lead with
  // it ("Samsung Galaxy S23 Cream"). Our model string never has the brand in
  // it, so for Android we put it back on the front.
  // A BLANK MODEL MATCHES NOTHING. Without this, brand alone leaves
  // ["samsung"], every Samsung file starts with it, "galaxy" is not a variant
  // word, and a shelf unit with no model got handed a Galaxy S24 Ultra.
  if (!words(model).length) return null;
  const modelWords = ios ? words(model) : [...words(brand), ...words(model)];

  // Android filenames carry full marketing colours ("Phantom Black",
  // "Titanium Blue", "Cream"); only the iOS set is reduced to the repo's
  // twelve. So try what the shop actually wrote first, then the base colour.
  const base = baseColour(colour);
  const asked = norm(colour);
  const wanted = ios
    ? (base ? [norm(base)] : [])
    : [...new Set([asked, base ? norm(base) : ""].filter(Boolean))];

  /**
   * THE LEAST-PADDED FILE WINS, then the name for determinism.
   *
   * This is also what keeps a collector's edition out: "Samsung Galaxy S22
   * Enterprise Edition Phantom Black" and "Samsung Galaxy S22 Ultra BMW M
   * Edition" are real phones whose pictures beat nothing, but an edition name
   * is always EXTRA WORDS next to the plain file for the same model, so
   * counting the words already prefers the plain one. A second rule listing
   * "bmw", "enterprise", "porsche" was here and was removed: with this repo's
   * naming it could not change a single answer, and a rule that cannot be
   * tested is a rule nobody can rely on.
   */
  interface Scored { name: string; rest: string[]; noise: number }
  const pick = (cands: Scored[]): Scored | null => {
    if (!cands.length) return null;
    return [...cands].sort((x, y) => x.noise - y.noise || x.name.localeCompare(y.name))[0];
  };

  // Every file that is THIS model and no other, with what follows the model.
  const mine: Scored[] = [];
  for (const name of names) {
    const rest = afterModel(name, modelWords);
    if (rest === null) continue;
    // A DIFFERENT PHONE. Either a named variant ("FE", "Plus") or a line the
    // query did not name at all ("Galaxy" against "Galaxy S22").
    if (rest.length && (VARIANT_WORDS.includes(rest[0]) || MODEL_LINE.test(rest[0]))) continue;
    mine.push({ name, rest, noise: rest.length });
  }
  if (!mine.length) return null;

  const hit = (s: Scored, colourWords: number, fallback: boolean): LibraryMatch => ({
    path: `${ios ? "ios" : "android"}/${s.name}.jpg`,
    url: libraryImageUrl(`${ios ? "ios" : "android"}/${s.name}.jpg`),
    colour: colourWords ? s.rest.slice(s.rest.length - colourWords).join(" ") : "",
    colourFallback: fallback,
  });

  for (const want of wanted) {
    const wantWords = want.split(" ");

    // 1. Exactly the model and the colour, nothing else.
    const exact = pick(mine.filter(s =>
      s.rest.length === wantWords.length && s.rest.join(" ") === want));
    if (exact) return hit(exact, wantWords.length, false);

    // 2. The colour at the end, a model code or marketing text in between.
    const suffix = pick(mine.filter(s =>
      s.rest.length > wantWords.length
      && s.rest.slice(s.rest.length - wantWords.length).join(" ") === want));
    if (suffix) return hit(suffix, wantWords.length, false);
  }

  // 3. The right phone in the wrong finish — only where nothing sits next to
  //    it to contradict it. Black first: it is the colour most phones are and
  //    the one a render shows most neutrally.
  if (options.allowOtherColour) {
    const coloured = mine.filter(s => s.rest.length > 0);
    const black = pick(coloured.filter(s => s.rest.at(-1) === "black"));
    const any = black ?? pick(coloured);
    if (any) return hit(any, 1, true);
  }

  // 4. The model on its own.
  //
  //    For a Pixel this is not a fallback at all: Google's files carry no
  //    colour, so the colourless file IS the product shot and is used freely.
  //    But where the repo DOES file this model per colour, a colourless
  //    render is a render in some other finish — the very mismatch step 3 is
  //    gated for — so it needs the same gate.
  const bare = pick(mine.filter(s => s.rest.length === 0));
  if (bare) {
    const filedByColour = mine.some(s => s.rest.length > 0);
    if (!asked || !filedByColour || options.allowOtherColour) {
      return hit(bare, 0, !!asked);
    }
  }

  return null;
}
