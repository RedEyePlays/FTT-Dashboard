import { onCall, HttpsError, CallableRequest } from "firebase-functions/v2/https";
import { onDocumentWritten } from "firebase-functions/v2/firestore";
import * as admin from "firebase-admin";
import {
  Candidate, CommonsLicence, REAR_WORDS, canSearch, creditLine, modelCacheKey, pickBest,
  searchPhrase,
} from "./commonsPolicy";
import { brandModelOf } from "./deviceName";
import { productKey } from "./shopifyPolicy";
import { SHOPIFY_SECRETS, callShopify, shopifyLocationId, syncProductKey } from "./shopifySync";
import { LibraryMatch, loadIndex, matchLibraryImage } from "./phoneImageLibrary";

if (!admin.apps.length) admin.initializeApp();

// --- Automatic stock photos from Wikimedia Commons ---------------------------
//
// Devices have no photos, and nobody has time to take one for every phone that
// comes through the door. So a device with a brand and a model gets a stock
// photo of that MODEL fetched for it, labelled as a stock photo everywhere it
// is shown publicly, and replaced the moment somebody takes a real one.
//
// WHY THE SERVER: the browser never touches Commons. This runs with Admin
// credentials, writes to a public Storage prefix no client may write to
// arbitrarily, and — more importantly — the licence check has to happen
// somewhere a client cannot skip it.
//
// EVERY DECISION IS IN commonsPolicy.ts, which is pure and tested: whether the
// licence permits commercial use, and whether the file is actually a picture of
// the model asked for. Both fail closed. A wrong photo is worse than no photo,
// and an unlicensed one is worse than both.
//
// FAILURE IS NORMAL AND QUIET. No photo found means no photo. Nothing is shown
// to staff, because "we couldn't find a picture of your phone" is not
// information anybody needs.

const COMMONS_API = "https://commons.wikimedia.org/w/api.php";
// Commons asks for a descriptive User-Agent identifying the caller.
const USER_AGENT = "FlipThatTech-Dashboard/1.0 (shop inventory photos; contact via shop)";

/** The two sizes stored. Commons resizes for us, so no image library is needed. */
const FULL_WIDTH = 1600;
const THUMB_WIDTH = 400;

interface CommonsPage {
  title?: string;
  imageinfo?: {
    url?: string;
    thumburl?: string;
    width?: number;
    descriptionurl?: string;
    extmetadata?: Record<string, { value?: string }>;
  }[];
}

const meta = (page: CommonsPage, key: string): string | undefined =>
  page.imageinfo?.[0]?.extmetadata?.[key]?.value;

async function commonsJson(params: Record<string, string>): Promise<any> {
  const url = `${COMMONS_API}?${new URLSearchParams({ format: "json", origin: "*", ...params })}`;
  const res = await fetch(url, { headers: { "User-Agent": USER_AGENT } });
  if (!res.ok) throw new Error(`Commons responded ${res.status}`);
  return res.json();
}

/**
 * Ask Commons for candidate files, with their licence metadata and a
 * pre-resized thumbnail URL at the width we intend to store.
 *
 * `generator=search` + `prop=imageinfo` in ONE call, so a lookup is one round
 * trip rather than a search followed by n metadata fetches.
 */
async function searchCommons(phrase: string, width: number): Promise<CommonsPage[]> {
  const data = await commonsJson({
    action: "query",
    generator: "search",
    gsrsearch: `filetype:bitmap ${phrase}`,
    gsrnamespace: "6",              // File:
    gsrlimit: "12",
    prop: "imageinfo",
    iiprop: "url|size|extmetadata",
    iiurlwidth: String(width),
  });
  const pages = data?.query?.pages;
  return pages ? (Object.values(pages) as CommonsPage[]) : [];
}

/** Fetch bytes and put them in the device-photos prefix. */
async function store(url: string, destination: string): Promise<string> {
  const res = await fetch(url, { headers: { "User-Agent": USER_AGENT } });
  if (!res.ok) throw new Error(`Image fetch responded ${res.status}`);
  const buffer = Buffer.from(await res.arrayBuffer());
  const file = admin.storage().bucket().file(destination);
  await file.save(buffer, {
    contentType: "image/jpeg",
    // These are shown on the kiosk and on Marketplace share links, which have
    // no login — see storage.rules for why that is deliberate.
    public: true,
    metadata: { cacheControl: "public, max-age=31536000, immutable" },
  });
  return file.publicUrl();
}

export interface FoundPhoto {
  url: string;
  thumbUrl: string;
  credit: string;
  sourceUrl: string;
  /**
   * The Commons file this came from, e.g. "File:IPhone 15 Pro Blue.jpg".
   *
   * STORED SO A WRONG MATCH IS TRACEABLE. Commons search on a loose name can
   * return the wrong handset — an iPhone 13 for "iPhone 13 mini" — and a
   * wrong stock photo is still better than an empty listing only if somebody
   * can see which file it is and replace it. The credit line names the
   * author; this names the picture.
   */
  sourceTitle: string;
}

/**
 * The model → photo cache.
 *
 * KEYED ON THE MODEL, NOT THE DEVICE. Two iPhone 13 Pros cost one Commons
 * lookup and one stored copy: the second device references the same URLs. The
 * cache also remembers a MISS, so a model Commons has never heard of is not
 * re-searched every time one comes through the door.
 *
 * user_data/{ws}/deviceImageCache/{modelKey}
 */
interface CacheEntry {
  photo?: FoundPhoto;
  missedAt?: number;
  at: number;
}

/** How long a miss is remembered before trying again. */
const MISS_TTL_MS = 30 * 24 * 60 * 60 * 1000;

async function cached(ws: string, key: string): Promise<CacheEntry | null> {
  const snap = await admin.firestore().doc(`user_data/${ws}/deviceImageCache/${key}`).get();
  return snap.exists ? (snap.data() as CacheEntry) : null;
}

/**
 * THE BRAND AND MODEL TO SEARCH ON, stored if recorded and read out of the
 * item name if not.
 *
 * The same fix as #259 and #260, applied to the one feature that still had
 * the old bug: this file read `after.brand` and `after.model` directly, and
 * almost no record has them, so the automatic photo fetch skipped nearly
 * every phone that came through the door. Eighteen Shopify drafts with no
 * image is the visible end of it — `groupImage` had nothing to send because
 * the units had no photos because the search never ran.
 */
export const photoIdentity = (item: Record<string, unknown>): { brand: string; model: string } | null =>
  brandModelOf(item);

/**
 * Has anything this search depends on changed?
 *
 * FIRED ON A CHANGE TO WHAT WE ACTUALLY SEARCH ON, which since this change
 * is usually the ITEM NAME rather than the brand field. The old comparison
 * read the stored brand and model, both blank on most records — so editing
 * "iPhone 13" to "iPhone 15 Pro" changed nothing it was watching and no new
 * photo was ever fetched.
 *
 * The colour counts too, because it is part of the query now. Everything
 * else — a price, a note, a grade — is not, and must not re-fire a lookup
 * Commons has already answered.
 *
 * Exported for its tests: the trigger around it needs firebase-admin.
 */
export function photoSearchChanged(
  before: Record<string, unknown> | undefined,
  after: Record<string, unknown>,
): boolean {
  if (!before) return true;                               // a create
  const was = photoIdentity(before);
  const now = photoIdentity(after);
  if (was?.brand !== now?.brand || was?.model !== now?.model) return true;
  return String(before.color ?? "").trim() !== String(after.color ?? "").trim();
}

/**
 * The Commons queries to try, in order: with the colour, then without.
 *
 * "Apple iPhone 15 Pro Blue back" is a better picture than "Apple iPhone 15
 * Pro", and the plain query still finds the right handset in the wrong
 * colour and from the front — which beats the nothing the listings had
 * before this. Each step drops ONE constraint, most specific first.
 *
 * Exported so the ORDER is pinned: the other way round would match the plain
 * query first and neither the colour nor the rear view would ever be used.
 */
export function photoQueries(brand: string, model: string, colour?: string): string[] {
  const tint = (colour ?? "").trim();
  const rear = REAR_WORDS[0];                             // "back"
  return tint
    ? [`${model} ${tint} ${rear}`, `${model} ${tint}`, `${model} ${rear}`, model]
    : [`${model} ${rear}`, model];
}

/**
 * Find and store a stock photo for a model. Returns null when there is nothing
 * confidently matching and usable — which is a normal outcome, not an error.
 *
 * COLOUR FIRST, THEN WITHOUT IT. "Apple iPhone 15 Pro Blue" is a better
 * picture than "Apple iPhone 15 Pro" when Commons has one, and when it does
 * not the plain query still finds the right handset in the wrong colour —
 * which is what the listing had before this, except it had nothing at all.
 * Two lookups per model at worst, each cached under its own key so a colour
 * result is never served for a different colour.
 */
export async function findStockPhoto(
  workspaceId: string,
  brand: string,
  model: string,
  colour?: string,
  options: StockPhotoOptions = {},
): Promise<FoundPhoto | null> {
  // THE LIBRARY FIRST. A press render of the exact model in the exact colour
  // beats anything a Commons keyword search can do, and it is the thing the
  // owner asked for; Commons is now what happens when the library has never
  // heard of the phone.
  const library = options.library ?? findLibraryPhoto;
  const commons = options.commons ?? findStockPhotoFor;

  const fromLibrary = await library(workspaceId, brand, model, colour, options);
  if (fromLibrary) return fromLibrary;

  for (const query of photoQueries(brand, model, colour)) {
    const photo = await commons(workspaceId, brand, query);
    if (photo) return photo;
  }
  return null;
}

export interface StockPhotoOptions {
  /**
   * May a render in another colour be used? See MatchOptions in
   * phoneImageLibrary.ts: true only for a product with one colour on the
   * shelf, where there is no right-colour picture beside it to contradict it.
   */
  allowOtherColour?: boolean;
  /**
   * The two places a picture can come from, injected in tests.
   *
   * Here so that the ORDER can be tested without a Firestore, a Cloud Storage
   * bucket and a live jsDelivr: "the library is asked first, and Commons is
   * not asked at all when it answers" is the whole point of this function and
   * was previously only assertable by reading it.
   */
  library?: (
    ws: string, brand: string, model: string, colour?: string, options?: StockPhotoOptions,
  ) => Promise<FoundPhoto | null>;
  commons?: (ws: string, brand: string, model: string) => Promise<FoundPhoto | null>;
}

/**
 * The credit on a press render.
 *
 * NOT A LICENCE AND NOT A PERSON. Commons photos are CC-BY or CC-BY-SA and
 * name their photographer, because that is what those licences require; these
 * are the manufacturer's own press images, re-hosted, and the honest thing to
 * say about them is what they are. The owner has taken the decision to use
 * them; this line is what the page then says.
 */
export const PRESS_IMAGE_CREDIT = "Product image: manufacturer press image";

/**
 * A press render for one phone IN ONE COLOUR, stored in our own bucket.
 *
 * STORED, NOT HOT-LINKED, and that is the point of the round trip: a listing
 * whose picture is a jsDelivr URL goes blank the day jsDelivr blocks the repo
 * for traffic, the repo is renamed, or its owner deletes it. The URL on the
 * unit is always ours.
 *
 * Keyed per colour, because the library IS per colour: a Blue unit and a Gold
 * unit of the same model are two different pictures, and a cache key without
 * the colour in it would serve whichever was looked up first to both.
 */
async function findLibraryPhoto(
  workspaceId: string,
  brand: string,
  model: string,
  colour?: string,
  options: StockPhotoOptions = {},
): Promise<FoundPhoto | null> {
  const key = libraryCacheKey(brand, model, colour, options.allowOtherColour);
  const hit = await cached(workspaceId, key);
  if (hit?.photo) return hit.photo;
  if (hit?.missedAt && Date.now() - hit.missedAt < MISS_TTL_MS) return null;

  const index = await loadIndex();
  if (!index) return null;                      // jsDelivr down: try Commons

  let match: LibraryMatch | null = null;
  try {
    match = matchLibraryImage(index, brand, model, colour, {
      allowOtherColour: options.allowOtherColour,
    });
  } catch {
    return null;
  }
  if (!match) {
    await admin.firestore().doc(`user_data/${workspaceId}/deviceImageCache/${key}`)
      .set({ missedAt: Date.now(), at: Date.now() } as CacheEntry);
    return null;
  }

  try {
    // ONE STORED COPY PER CACHE KEY, so a model's colour is fetched once for
    // the whole shelf however many units of it come through.
    const base = `deviceImages/${workspaceId}/_stock/${key}`;
    const url = await store(match.url, `${base}.jpg`);
    const photo: FoundPhoto = {
      url,
      // The render is 612×760 and about 20-50 KB: small enough to BE its own
      // thumbnail. Commons needs a separate resize because its originals are
      // multi-megabyte camera files.
      thumbUrl: url,
      credit: PRESS_IMAGE_CREDIT,
      sourceUrl: match.url,
      sourceTitle: match.path,
    };
    await admin.firestore().doc(`user_data/${workspaceId}/deviceImageCache/${key}`)
      .set({ photo, at: Date.now() } as CacheEntry);
    return photo;
  } catch {
    return null;
  }
}

/**
 * The cache key for a library lookup.
 *
 * The colour is in it because the picture is per colour, and
 * `allowOtherColour` is in it because the SAME question asked with the gate
 * open has a different right answer — a single-colour product may use a
 * wrong-colour render and a multi-colour one may not, and caching one as the
 * other would leak the wrong picture into the product that is not allowed it.
 */
export function libraryCacheKey(
  brand: string,
  model: string,
  colour?: string,
  allowOtherColour?: boolean,
): string {
  const parts = ["lib", brand, model, colour ?? "", allowOtherColour ? "any" : "exact"];
  return parts
    .join(" ")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 140);
}

async function findStockPhotoFor(
  workspaceId: string,
  brand: string,
  model: string,
): Promise<FoundPhoto | null> {
  if (!canSearch(brand, model)) return null;

  const key = modelCacheKey(brand, model);
  const hit = await cached(workspaceId, key);
  if (hit?.photo) return hit.photo;
  if (hit?.missedAt && Date.now() - hit.missedAt < MISS_TTL_MS) return null;

  const phrase = searchPhrase(brand, model);
  let pages: CommonsPage[];
  try {
    pages = await searchCommons(phrase, FULL_WIDTH);
  } catch {
    return null;                                    // Commons down: quietly none
  }

  const candidates: Candidate[] = pages
    .filter(p => p.title && p.imageinfo?.[0])
    .map(p => ({
      title: p.title!,
      width: p.imageinfo![0].width,
      licence: {
        shortName: meta(p, "LicenseShortName"),
        usageTerms: meta(p, "UsageTerms"),
        artist: meta(p, "Artist"),
        attributionRequired: meta(p, "AttributionRequired"),
      } as CommonsLicence,
    }));

  const best = pickBest(phrase, candidates);
  if (!best) {
    await admin.firestore().doc(`user_data/${workspaceId}/deviceImageCache/${key}`)
      .set({ missedAt: Date.now(), at: Date.now() } as CacheEntry);
    return null;
  }

  const page = pages.find(p => p.title === best.title)!;
  const info = page.imageinfo![0];
  const fullSource = info.thumburl || info.url;
  if (!fullSource) return null;

  let thumbSource = fullSource;
  try {
    const small = await searchCommons(phrase, THUMB_WIDTH);
    thumbSource = small.find(p => p.title === best.title)?.imageinfo?.[0]?.thumburl || fullSource;
  } catch {
    // A missing thumbnail is cosmetic; the full image still works.
  }

  try {
    // Stored under the CACHE key, not a device id — one copy per model.
    const base = `deviceImages/${workspaceId}/_stock/${key}`;
    const [url, thumbUrl] = await Promise.all([
      store(fullSource, `${base}.jpg`),
      store(thumbSource, `${base}_thumb.jpg`),
    ]);
    const photo: FoundPhoto = {
      url,
      thumbUrl,
      credit: creditLine(best.licence, best.title),
      sourceUrl: info.descriptionurl || `https://commons.wikimedia.org/wiki/${encodeURIComponent(best.title)}`,
      sourceTitle: best.title,
    };
    await admin.firestore().doc(`user_data/${workspaceId}/deviceImageCache/${key}`)
      .set({ photo, at: Date.now() } as CacheEntry);
    return photo;
  } catch {
    return null;
  }
}

/** Attach a found photo to a device, unless it already has one. */
async function attach(
  ws: string,
  collection: string,
  itemId: string,
  photo: FoundPhoto,
  options: { replaceStock?: boolean } = {},
): Promise<void> {
  const ref = admin.firestore().doc(`user_data/${ws}/${collection}/${itemId}`);
  await admin.firestore().runTransaction(async tx => {
    const snap = await tx.get(ref);
    if (!snap.exists) return;
    const photos = (snap.data()?.photos as Record<string, unknown>[]) || [];

    // REPLACING A WEAK STOCK PHOTO. Only ever when asked, and only ever a
    // picture `mayReplace` allows — inside the same transaction as the read,
    // so a real photo taken a second ago still wins.
    if (options.replaceStock && photos.length > 0) {
      if (!mayReplace(photos)) return;
      tx.update(ref, { photos: [newStockPhoto(photo)] });
      return;
    }
    // Somebody may have taken a real photo while Commons was answering. Theirs
    // wins; this one is not added at all.
    if (photos.length > 0) return;
    tx.update(ref, { photos: [newStockPhoto(photo)] });
  });
}

/**
 * May these photos be replaced by a press render?
 *
 * THE ONE RULE THAT PROTECTS A PHOTOGRAPH SOMEBODY TOOK. The replace mode is
 * the only path in this module that writes over a picture that already
 * exists, so what it refuses is the whole safety property: a real photo,
 * ever, and a press render that is already the good one.
 *
 * Exported for its tests — the transaction around it needs firebase-admin,
 * and this is not a rule to leave untested on that account.
 */
export function mayReplace(photos: Record<string, unknown>[]): boolean {
  if (photos.some(p => String(p.kind ?? "") === "real")) return false;
  if (photos.some(p => isPressPhoto(p))) return false;
  return true;
}

/** The stored shape of a stock photo. One place, so a replace matches an add. */
export function newStockPhoto(photo: FoundPhoto): Record<string, unknown> {
  return {
    id: `stock-${Date.now().toString(36)}`,
    url: photo.url,
    thumbUrl: photo.thumbUrl,
    kind: "stock",
    credit: photo.credit,
    sourceUrl: photo.sourceUrl,
    sourceTitle: photo.sourceTitle,
    addedBy: "auto",
    addedAt: Date.now(),
  };
}

/**
 * DEBOUNCE. Renaming a device letter by letter must not fire a Commons search
 * per keystroke. A model is only looked up once every DEBOUNCE_MS per
 * instance; the trigger also skips any device that already has a photo, which
 * catches most of it.
 */
const DEBOUNCE_MS = 60_000;
const RECENT = new Map<string, number>();
function recentlyTried(key: string): boolean {
  const now = Date.now();
  const last = RECENT.get(key);
  if (last && now - last < DEBOUNCE_MS) return true;
  RECENT.set(key, now);
  if (RECENT.size > 5000) RECENT.clear();
  return false;
}

/**
 * On create, or when brand/model changes on a device with no photo.
 *
 * Deliberately does nothing when the device already has a photo — including a
 * stock one, so an edit to an unrelated field never replaces a real photo
 * somebody took.
 */
export const autoDevicePhoto = onDocumentWritten(
  { document: "user_data/{ws}/inventory/{itemId}", region: "us-central1" },
  async (event) => {
    const after = event.data?.after?.data() as Record<string, unknown> | undefined;
    if (!after) return;
    const before = event.data?.before?.data() as Record<string, unknown> | undefined;

    const photos = (after.photos as unknown[]) || [];
    if (photos.length > 0) return;                        // already has one
    if (after.kind === "accessory") return;

    const id = photoIdentity(after);
    if (!id || !canSearch(id.brand, id.model)) return;

    /*
     * FIRED ON A CHANGE TO WHAT WE ACTUALLY SEARCH ON, which since this
     * change is usually the ITEM NAME rather than the brand field.
     *
     * The old comparison read the stored brand and model, both blank on most
     * records — so editing "iPhone 13" to "iPhone 15 Pro" changed nothing it
     * was watching and no new photo was ever fetched. Comparing the EFFECTIVE
     * identity means a name edit re-fires, and an edit to a price or a note
     * still does not.
     */
    if (!photoSearchChanged(before, after)) return;

    const ws = event.params.ws as string;
    if (recentlyTried(`${ws}|${modelCacheKey(id.brand, id.model)}`)) return;

    const photo = await findStockPhoto(ws, id.brand, id.model, String(after.color ?? ""));
    if (photo) await attach(ws, "inventory", event.params.itemId as string, photo);
  }
);

/**
 * "Find a photo" — the same thing, asked for explicitly.
 *
 * Staff-only, and it says whether it found one, because somebody who PRESSED a
 * button is owed an answer. (The automatic path stays silent; nobody asked it.)
 */
export const findDevicePhoto = onCall(
  { region: "us-central1" },
  async (request: CallableRequest<{ itemId?: unknown; brand?: unknown; model?: unknown }>) => {
    const uid = request.auth?.uid;
    if (!uid) throw new HttpsError("unauthenticated", "Sign in first.");

    const userSnap = await admin.firestore().doc(`users/${uid}`).get();
    const user = userSnap.data() as Record<string, unknown> | undefined;
    const ws = String(user?.workspaceId ?? "");
    if (!ws || user?.disabled === true || user?.role === "kiosk") {
      throw new HttpsError("permission-denied", "You don't have access to that.");
    }

    const itemId = String(request.data?.itemId ?? "").trim();
    if (!itemId) return { found: false as const };

    /*
     * THE CALLER'S BRAND AND MODEL IF THEY SENT ONE, otherwise the record's.
     *
     * The button had the same blank-field problem as the trigger: the client
     * sends `item.brand` and `item.model` straight through, so for most of
     * the shelf it asked for a search on two empty strings and got "not
     * found" with nothing to explain it. Reading the record here means the
     * name is available to infer from.
     */
    const snap = await admin.firestore().doc(`user_data/${ws}/inventory/${itemId}`).get();
    const stored = (snap.data() ?? {}) as Record<string, unknown>;
    const asked = {
      brand: String(request.data?.brand ?? "").trim(),
      model: String(request.data?.model ?? "").trim(),
    };
    const id = (asked.brand && asked.model) ? asked : photoIdentity(stored);
    if (!id || !canSearch(id.brand, id.model)) return { found: false as const };

    const photo = await findStockPhoto(ws, id.brand, id.model, String(stored.color ?? ""));
    if (!photo) return { found: false as const };
    await attach(ws, "inventory", itemId, photo);
    return { found: true as const };
  }
);

/* ---------------- The one-time backfill ---------------- */

/**
 * "Find stock photos for the products that have none."
 *
 * WHY A BACKFILL IS NEEDED AT ALL. The trigger only ever fired on a create
 * or on a change to what it searches on, and until now it searched on fields
 * that are blank on most records — so it has never run for the stock already
 * on the shelf. Fixing the trigger fixes tomorrow's devices. This is the only
 * thing that fixes today's.
 *
 * ONCE PER PRODUCT, NOT ONCE PER UNIT. Eight hundred handsets are about a
 * hundred and fifty models, and Commons does not want eight hundred searches
 * for a hundred and fifty answers. Units are grouped by `productKey` — the
 * same grouping the Shopify sync uses — one lookup is made per group, and
 * the result is attached to every eligible unit in it.
 *
 * IT NEVER OVERWRITES A PHOTO. `attach` refuses when a unit already has one,
 * inside a transaction, so a real photo somebody took while Commons was
 * answering wins — and a group that already has pictures is not looked up at
 * all.
 *
 * Owner-only, like every other privileged callable here: the role is read
 * from Firestore by uid, never taken from the request.
 */
export const backfillStockPhotos = onCall(
  { region: "us-central1", timeoutSeconds: 540, secrets: SHOPIFY_SECRETS },
  async (request: CallableRequest<{ limit?: unknown; replaceStock?: unknown }>) => {
    const uid = request.auth?.uid;
    if (!uid) throw new HttpsError("unauthenticated", "Sign in first.");
    const userSnap = await admin.firestore().doc(`users/${uid}`).get();
    const user = userSnap.data() as Record<string, unknown> | undefined;
    const ws = String(user?.workspaceId ?? "");
    if (!ws || user?.disabled === true) throw new HttpsError("permission-denied", "Not allowed.");
    if (user?.role !== "owner") {
      throw new HttpsError("permission-denied", "Only the owner can backfill stock photos.");
    }

    const snap = await admin.firestore().collection(`user_data/${ws}/inventory`).get();
    const items = snap.docs.map(d => ({ id: d.id, ...d.data() } as Record<string, unknown>));
    const plan = planPhotoBackfill(items);

    // A CEILING ON ONE PRESS. 150 Commons lookups inside one callable is
    // minutes of someone else's bandwidth; the button can be pressed again.
    const cap = Math.max(1, Math.min(200, Number(request.data?.limit ?? 60) || 60));

    // SWAPPING A COMMONS PHOTO FOR A PRESS RENDER is opt-in, because it is
    // the one mode that touches a unit that already has a picture. Without
    // it the backfill only ever fills an empty one.
    const replaceStock = request.data?.replaceStock === true;
    const wanted = replaceStock ? plan : plan.filter(g => g.itemIds.length > 0);
    const groups = wanted.slice(0, cap);

    let found = 0;
    let attached = 0;
    const failed: string[] = [];
    const filled: string[] = [];

    let replaced = 0;
    for (const group of groups) {
      // The SAME throttle the trigger uses, so a backfill cannot stampede
      // jsDelivr or Commons past what one instance would already allow. Keyed
      // per colour now, because the lookups are.
      if (recentlyTried(`${ws}|${libraryCacheKey(group.brand, group.model, group.colour)}`)) {
        continue;
      }
      let photo: FoundPhoto | null = null;
      try {
        photo = await findStockPhoto(ws, group.brand, group.model, group.colour, {
          // A render in another colour only where this is the product's one
          // colour — see planPhotoBackfill.
          allowOtherColour: group.soleColour,
        });
      } catch {
        failed.push(group.key);
        continue;
      }
      if (!photo) continue;
      found++;
      for (const itemId of group.itemIds) {
        await attach(ws, "inventory", itemId, photo);
        attached++;
      }
      if (replaceStock) {
        for (const itemId of group.replaceIds) {
          await attach(ws, "inventory", itemId, photo, { replaceStock: true });
          replaced++;
        }
      }
      filled.push(group.key);
    }

    // AND PUT THEM ON THE WEBSITE. A photo nobody can see is half a fix: the
    // Shopify product was created without an image and only a re-sync
    // attaches one. Skipped silently when the sync is off — this button is
    // about photos, and refusing to find them because the storefront is
    // disabled would be the wrong lever.
    let resynced = 0;
    for (const key of [...new Set(filled)]) {
      try {
        const outcome = await syncProductKey(ws, key, callShopify, shopifyLocationId());
        if (outcome !== "skipped") resynced++;
      } catch {
        // The photos are attached either way; a sync failure is already
        // recorded by the sync's own error path.
      }
    }

    return {
      products: wanted.length,
      considered: groups.length,
      found,
      attached,
      replaced,
      resynced,
      failed: failed.length,
    };
  }
);

export interface PhotoBackfillGroup {
  /** The product key (brand|model), so the Shopify sync can be re-run for it. */
  key: string;
  brand: string;
  model: string;
  /** The commonest colour in the group, for the colour-first query. */
  colour: string;
  /** Eligible units in this group with NO photo at all. */
  itemIds: string[];
  /**
   * Units whose only picture is a WEAK one — a Commons stock photo, which
   * the library can now do better than. Filled whether or not the caller
   * asked to replace; the caller decides whether to use it.
   */
  replaceIds: string[];
  /**
   * Is this the ONLY colour of this product on the shelf?
   *
   * Decides whether a render in another colour may stand in. With two
   * colours listed, a wrong one sits next to a right one on the same product
   * page and the mismatch is plain; with one, there is nothing to compare.
   */
  soleColour: boolean;
}

/** A photo this module put there from the press-image library. */
const isPressPhoto = (p: Record<string, unknown>): boolean =>
  String(p.kind ?? "") === "stock" && String(p.credit ?? "") === PRESS_IMAGE_CREDIT;

/**
 * Which products need a picture, and which units would get it.
 *
 * Pure, and exported, because the grouping is the part worth pinning.
 *
 * ONE GROUP PER PRODUCT AND COLOUR, which is a change from the first version
 * of this function and the reason the whole feature exists: the library is
 * filed per colour, so a Blue unit and a Gold unit of one model are two
 * lookups and two pictures. Grouping them together, as before, gave the
 * whole product whichever colour happened to be looked up first.
 *
 * A COLOUR IS SKIPPED WHEN IT IS ALREADY COVERED — any unit of it with a real
 * photo, or with a press render already attached. A Commons stock photo
 * counts as covered too, unless the caller asked to replace those: that is
 * the one case where a unit that HAS a photo is touched, and it is never a
 * real one.
 */
export function planPhotoBackfill(items: Record<string, unknown>[]): PhotoBackfillGroup[] {
  interface Bucket {
    key: string; brand: string; model: string; colour: string;
    need: string[]; weak: string[]; covered: boolean;
  }
  const buckets = new Map<string, Bucket>();
  const coloursOf = new Map<string, Set<string>>();

  for (const item of items) {
    const key = productKey(item);
    if (!key) continue;                       // not a syncable phone or tablet
    const id = photoIdentity(item);
    if (!id || !canSearch(id.brand, id.model)) continue;

    const colour = String(item.color ?? "").trim();
    // Normalised, so "BLACK" and "Black" are one colour and one lookup —
    // the same conflation shopifyPolicy.ts now makes for the variant itself.
    const slot = colour.toLowerCase().replace(/\s+/g, " ");
    const id2 = `${key}|${slot}`;
    const colours = coloursOf.get(key) ?? new Set<string>();
    colours.add(slot);
    coloursOf.set(key, colours);

    const b = buckets.get(id2)
      ?? { key, brand: id.brand, model: id.model, colour, need: [], weak: [], covered: false };
    const photos = Array.isArray(item.photos) ? (item.photos as Record<string, unknown>[]) : [];
    if (!photos.length) {
      b.need.push(String(item.id ?? ""));
    } else if (photos.some(p => String(p.kind ?? "") === "real" || isPressPhoto(p))) {
      b.covered = true;
    } else {
      b.weak.push(String(item.id ?? ""));
    }
    buckets.set(id2, b);
  }

  const out: PhotoBackfillGroup[] = [];
  for (const b of buckets.values()) {
    if (b.covered) continue;
    if (!b.need.length && !b.weak.length) continue;
    out.push({
      key: b.key,
      brand: b.brand,
      model: b.model,
      colour: b.colour,
      itemIds: b.need.filter(Boolean),
      replaceIds: b.weak.filter(Boolean),
      soleColour: (coloursOf.get(b.key)?.size ?? 1) === 1,
    });
  }
  // Most listings fixed per lookup first.
  return out.sort((a, b) =>
    (b.itemIds.length + b.replaceIds.length) - (a.itemIds.length + a.replaceIds.length)
    || a.key.localeCompare(b.key)
    || a.colour.localeCompare(b.colour));
}

/** The colour most units in the group are, so one lookup suits the most of them. */

