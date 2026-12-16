import * as crypto from "crypto";
import { SaleGrade, conditionWords, effectiveDeviceType, saleGrade } from "./showroomPolicy";
import { InferredDevice, brandModelOf } from "./deviceName";

/**
 * WHAT GOES TO SHOPIFY, AND IN WHAT SHAPE.
 *
 * Pure: no network, no firebase-admin, no Firestore. Every decision this
 * integration makes lives here so it can be tested without a store and
 * without a deploy — shopifySync.ts is the thin part that talks to Shopify.
 *
 * SHOPIFY IS PUBLIC, so the same rule as the showroom tablet applies and for
 * the same reason: the payload is an ALLOW-LIST built field by field, never
 * the stored item with private keys deleted. A deletion list is a list
 * somebody forgets to add to; an allow-list fails closed when a new field
 * appears on the record. `FORBIDDEN_ITEM_FIELDS` is asserted against the
 * finished payload in the tests, which is the second lock on the same door.
 *
 * ONE UNIT IS NOT ONE LISTING. The owner's decision: same-model units are
 * grouped, so "iPhone 13" is one Shopify product whose variants are
 * Storage / Color / Condition and whose variant inventory is how many of
 * that exact combination are on the shelf. A stable handle means the page
 * and its SEO survive individual units selling.
 */

/* ---------------- Pinned API version ---------------- */

/**
 * ONE CONSTANT, and the only place a version string appears.
 *
 * Shopify versions the Admin API quarterly and removes a version a year
 * after release, so an unpinned integration breaks on somebody else's
 * schedule. 2026-10 is current as of this PR.
 *
 * It is also load-bearing rather than cosmetic: `inventorySetQuantities`
 * changed in 2026-04 (see `inventoryQuantitiesInput` below), so moving this
 * number is a code change, not a config change.
 */
export const SHOPIFY_API_VERSION = "2026-10";

/* ---------------- What is syncable ---------------- */

/**
 * PHONES AND TABLETS ONLY.
 *
 * Laptops and desktop PCs are deliberately out of scope: their specs vary on
 * axes Shopify's three option slots cannot hold (CPU, RAM, GPU, drive type
 * AND capacity), so grouping them would either collapse genuinely different
 * machines into one variant or produce a variant per unit — which is the
 * ungrouped model the owner decided against. They need their own shape, in
 * their own change.
 */
export const SYNCABLE_DEVICE_TYPES = ["Phone", "Tablet"] as const;

/** The three Shopify option slots, in the order they are shown. */
export const OPTION_NAMES = ["Storage", "Color", "Condition"] as const;

const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
const num = (v: unknown): number | undefined =>
  typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.round(v * 100) / 100 : undefined;

/** Case- and whitespace-insensitive, so "iphone 13 " and "iPhone 13" are one group. */
export const normalize = (v: unknown): string => str(v).toLowerCase().replace(/\s+/g, " ");

/**
 * Is this unit listed on Shopify right now?
 *
 * REUSES `isShowroomEligible` rather than restating it, so the kiosk in the
 * shop and the website can never disagree about what is for sale. That
 * function already answers: not an accessory, a status of ready-or-empty,
 * not sold, and priced.
 *
 * TWO CONDITIONS ON TOP OF IT:
 *
 *   • the device type is one we can group (above);
 *   • all three option values are filled in.
 *
 * The second is the same judgement `isShowroomEligible` already makes about
 * price. Shopify needs a value in every option slot, and the choices are to
 * invent one ("Standard", "Unspecified") or to leave the unit off until
 * somebody fills it in. Inventing it would publish a claim about a phone
 * that nobody at the shop made. So: a unit with no colour recorded is not
 * listed, exactly as an unpriced one is not, and filling the field in puts
 * it on the site at the next write.
 */
export function isSyncable(item: Record<string, unknown>): boolean {
  return syncSkipReason(item) === null;
}

/**
 * WHY THIS UNIT IS NOT ON THE WEBSITE — the whole rule, as one answer.
 *
 * It used to be a boolean, and "0 products" was the only thing the owner
 * ever saw. That is true and useless: it does not say whether the shelf is
 * empty, the rules are wrong, or four hundred phones each failed a different
 * check. Returning WHICH condition failed is what lets Settings count them
 * and the Inventory row menu explain one device.
 *
 * THE ORDER IS FIXED AND IT MATTERS: a unit is counted once, under the first
 * thing it fails, or a shelf where most phones are missing two fields adds
 * up to more than the shelf. Mirrored in domain/shopifyEligibility.ts, held
 * to the same fixtures by the tests on both sides.
 *
 * `isShowroomEligible` IS NO LONGER DELEGATED TO, and that is deliberate
 * rather than drift. It answers a near-identical question for the counter
 * kiosk, but it reads `deviceType` RAW — and a blank deviceType means Phone
 * everywhere on the client (domain/deviceSpecs.ts's effectiveDeviceType), so
 * every device added without touching the type picker failed its very first
 * check and the sync listed nothing. Restating the conditions here, with
 * each one named, is what makes the failure reportable at all.
 */
export function syncSkipReason(item: Record<string, unknown>): SkipReason | null {
  if (str(item.kind) === "accessory") return "accessory";
  if (!(SYNCABLE_DEVICE_TYPES as readonly string[]).includes(deviceTypeOf(item))) return "wrong_type";

  // SOLD IS ITS OWN ANSWER, not a kind of "not ready" — mirrors
  // domain/shopifyEligibility.ts, where the distinction is what stopped the
  // Settings panel reporting hundreds of long-sold handsets as "not ready".
  const status = str(item.deviceStatus);
  if (status === "sold" || str(item.soldDate)) return "sold";
  if (status && status !== "ready") return "not_ready";
  if (num(item.targetSalePrice) == null) return "no_price";
  if (!str(item.storage)) return "no_storage";
  if (!str(item.color)) return "no_colour";
  if (!brandModelOf(item)) return "unknown_brand";

  const grade = saleGrade(item.condition);
  if (!grade) return "ungraded";
  if (grade === "For Parts") return "for_parts";
  return null;
}

export type SkipReason =
  | "accessory" | "wrong_type" | "sold" | "not_ready" | "no_price"
  | "no_storage" | "no_colour" | "unknown_brand" | "ungraded" | "for_parts";

/**
 * A BLANK deviceType IS A PHONE, exactly as the client has always read it
 * (domain/deviceSpecs.ts's effectiveDeviceType). This one line is most of
 * why the sync listed nothing: the type picker is optional on the add form,
 * so a large part of the shelf has no deviceType at all.
 */
export const deviceTypeOf = effectiveDeviceType;

/**
 * The brand and model to list this unit under — stored if recorded, else
 * read out of the name (deviceName.ts). Undefined when neither works.
 */
export function deviceIdentity(item: Record<string, unknown>): InferredDevice | undefined {
  return brandModelOf(item) ?? undefined;
}

export function listableGrade(condition: unknown): SaleGrade | null {
  const grade = saleGrade(condition);
  return grade && grade !== "For Parts" ? grade : null;
}

/* ---------------- Grouping ---------------- */

/**
 * The key that decides which Shopify VARIANT a unit is one of.
 *
 * brand|model|storage|color|condition, normalized. Two identical handsets on
 * the shelf share a key and become a quantity of 2; a 128GB and a 256GB do
 * not.
 *
 * Returns undefined for a unit that cannot be grouped, which is the same set
 * `isSyncable` rejects — so a caller that forgets to check still cannot
 * produce a half-formed key.
 */
export function groupKey(item: Record<string, unknown>): string | undefined {
  // THE GRADE, NOT THE RAW CONDITION. "Like New" and "Excellent" are two
  // names for the same phone, so keying on the stored text put them in two
  // Shopify variants at two prices — the shop apparently selling two
  // different things it cannot tell apart. An ungraded or For Parts unit has
  // no listable grade and therefore no group at all.
  const grade = listableGrade(item.condition);
  if (!grade) return undefined;
  // THE INFERRED identity, not the raw fields — most records carry neither
  // brand nor model, only a name (see deviceName.ts). Reading them the same
  // way everywhere is what puts "iPhone 15 Pro" and "iPhone 15 Pro 128GB
  // Blue" in one product instead of two.
  const id = deviceIdentity(item);
  if (!id) return undefined;
  const parts = [id.brand, id.model, item.storage, item.color, grade].map(normalize);
  if (parts.some(p => !p)) return undefined;
  if (!(SYNCABLE_DEVICE_TYPES as readonly string[]).includes(deviceTypeOf(item))) return undefined;
  return parts.join("|");
}

/** brand|model — which PRODUCT a key belongs to. Variants share it. */
export function productKey(item: Record<string, unknown>): string | undefined {
  const id = deviceIdentity(item);
  if (!id) return undefined;
  const brand = normalize(id.brand);
  const model = normalize(id.model);
  if (!brand || !model) return undefined;
  if (!(SYNCABLE_DEVICE_TYPES as readonly string[]).includes(deviceTypeOf(item))) return undefined;
  return `${brand}|${model}`;
}

/**
 * THE HANDLE IS THE IDENTITY, and it must never move.
 *
 * `productSet` upserts on it, so a handle that changed with the data would
 * create a second product rather than update the first — and the first would
 * sit there, live, with a stale count. It is derived from brand and model
 * only: the things that stop being true (price, condition, how many are
 * left) are not in it.
 *
 * The `ftt-` prefix keeps these out of the way of anything the owner lists
 * by hand on the same store.
 */
export function productHandle(item: Record<string, unknown>): string | undefined {
  const key = productKey(item);
  if (!key) return undefined;
  const slug = key
    .replace(/\|/g, " ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug ? `ftt-${slug}` : undefined;
}

/**
 * THE HANDLES THIS PRODUCT USED TO HAVE.
 *
 * Reading the model better changes the handle, and `productSet` upserts on
 * the handle — so "iPhone 14+" becoming "iPhone 14 Plus" would leave the live
 * `ftt-apple-iphone-14` draft sitting there with a stale count while a second
 * product appeared beside it. Nineteen drafts are already on the store under
 * the old spellings.
 *
 * So before creating anything, the sync asks whether a product exists at one
 * of these, and if it does it keeps writing to THAT handle. The handle is
 * invisible to a customer; a duplicate product is not.
 *
 * Both entries are mechanical consequences of the two renames:
 *   - "iPhone 14+" slugged to `ftt-apple-iphone-14`, because "+" is
 *     punctuation and was dropped; the Plus is now a word.
 *   - "S24 Ultra" slugged to `ftt-samsung-s24-ultra`; the Galaxy is now
 *     spelled out.
 *
 * A legacy handle is only ever USED when a product is actually found at it,
 * so a wrong guess here cannot create or overwrite anything.
 */
export function legacyHandles(handle: string): string[] {
  const out = new Set<string>();
  const add = (h: string) => { if (h && h !== handle) out.add(h); };

  const noPlus = handle.replace(/-plus$/, "");
  add(noPlus);
  const noGalaxy = handle.replace(/^ftt-samsung-galaxy-/, "ftt-samsung-");
  add(noGalaxy);
  add(noGalaxy.replace(/-plus$/, ""));
  return [...out];
}

/** "iPhone 13" — the product title, in the shop's own words for the model. */
export function productTitle(item: Record<string, unknown>): string {
  const id = deviceIdentity(item);
  // "Apple iPhone 15 Pro". The brand leads because a customer searching a
  // marketplace types it, and the model is already canonically spelled
  // (deviceName.ts) so one model is one title.
  return id ? `${id.brand} ${id.model}` : str(item.item);
}

/**
 * EVERY GROUP KEY A WRITE COULD HAVE MOVED A UNIT BETWEEN.
 *
 * A model, colour or storage edit takes a unit OUT of one group and puts it
 * INTO another, and both counts are now wrong. Syncing only the new one
 * leaves the old group claiming a phone it no longer has — the oversell this
 * whole integration exists to prevent, arrived at from the other direction.
 *
 * So both sides of the write are returned, de-duplicated, including the case
 * where a unit became ineligible (after has no key) or newly eligible
 * (before had none).
 */
export function keysToRecompute(
  before: Record<string, unknown> | undefined,
  after: Record<string, unknown> | undefined,
): string[] {
  const keys = new Set<string>();
  for (const item of [before, after]) {
    if (!item) continue;
    const key = groupKey(item);
    if (key) keys.add(key);
  }
  return [...keys];
}

/** The product keys those group keys belong to — what actually gets upserted. */
export function productKeysToRecompute(
  before: Record<string, unknown> | undefined,
  after: Record<string, unknown> | undefined,
): string[] {
  const keys = new Set<string>();
  for (const item of [before, after]) {
    if (!item) continue;
    const key = productKey(item);
    if (key) keys.add(key);
  }
  return [...keys];
}

/* ---------------- What a variant says ---------------- */

/**
 * THE HIGHEST PRICE IN THE GROUP, not the lowest and not an average.
 *
 * Two identical phones can carry different target prices — one was tagged
 * when stock was short, one in a quieter week. Taking the lower would drag
 * the better unit's price down and sell it for less than the shop meant to;
 * taking the higher means the worst case is a unit sells for more than its
 * own tag, which is a conversation rather than a loss.
 *
 * ONE FUNCTION so the owner can change this rule in one place later — it is
 * a pricing decision, not an implementation detail.
 */
export function variantPrice(group: Record<string, unknown>[]): number | undefined {
  const prices = group.map(i => num(i.targetSalePrice)).filter((n): n is number => n != null);
  return prices.length ? Math.max(...prices) : undefined;
}

const batteryPercent = (v: unknown): number | undefined => {
  const m = /(\d{1,3})\s*%?/.exec(str(v));
  if (!m) return undefined;
  const n = Number(m[1]);
  return Number.isFinite(n) && n > 0 && n <= 100 ? n : undefined;
};

/**
 * "Battery health 86–92%", or "Battery health 91%" when they agree.
 *
 * A RANGE, because the group is several physical phones and quoting one
 * number would be true of one of them and a promise about the others.
 * Undefined when nothing in the group has a reading — silence is better than
 * a figure nobody measured.
 */
export function batteryRange(group: Record<string, unknown>[]): string | undefined {
  const values = group.map(i => batteryPercent(i.batteryHealth)).filter((n): n is number => n != null);
  if (!values.length) return undefined;
  const lo = Math.min(...values);
  const hi = Math.max(...values);
  return lo === hi ? `Battery health ${lo}%` : `Battery health ${lo}–${hi}%`;
}

/** What the shop gives on what it sells. Stated on the listing, not assumed. */
export const WARRANTY_LINE = "Covered by our 3-month shop warranty.";

/**
 * The variant description: condition in plain English, the battery range,
 * and the warranty. Built from `conditionWords` so the website and the
 * showroom tablet describe a grade with the same sentence.
 */
export function describeGroup(group: Record<string, unknown>[]): string {
  const lines: string[] = [];
  // THE GRADE'S WORDS, read through `listableGrade` rather than off the
  // record, so a unit stored as "Like New" describes itself as Excellent —
  // the same name the variant is sold under. A description that called it
  // something the option did not would read as two different phones.
  const words = conditionWords(listableGrade(group[0]?.condition) ?? "");
  if (words) lines.push(words);
  const battery = batteryRange(group);
  if (battery) lines.push(battery);
  lines.push(WARRANTY_LINE);
  lines.push(GRADE_PROMISE);
  return lines.join(" · ");
}

/**
 * THE HONEST SENTENCE ABOUT GROUPING.
 *
 * One Shopify product holds several physical handsets, and the photograph is
 * of one of them. A buyer who is not told that reasonably believes they are
 * buying the phone in the picture, down to the scratch in the corner — and
 * the first time they are not, the shop has a return and a review about it.
 *
 * It is a cost of grouping rather than a problem with it: the grade is the
 * promise, and the promise is kept. Saying so up front is what makes the
 * grade mean something.
 */
export const GRADE_PROMISE =
  "You receive a unit in the grade you select, not the exact one pictured.";

/**
 * The image for the group: a REAL photo of any unit in it, falling back to a
 * stock one — mirroring domain/devicePhotos.ts's mainPhoto, so the website
 * shows what the shop's own screens show.
 *
 * A photo of one unit standing for several is the honest cost of grouping,
 * and it is why a real photo wins: a picture of the actual shelf beats a
 * manufacturer render even when it is of the sibling handset.
 */
export interface GroupImage {
  url: string;
  /**
   * The attribution the photo's licence requires, when it is a stock one.
   *
   * ABSENT ON A REAL PHOTO, and that absence is load-bearing rather than an
   * omission: the shop took the picture, so there is nobody to credit, and a
   * credit line on it would be a false claim about who owns it.
   */
  credit?: string;
}

/**
 * The image for the group: a REAL photo of any unit in it, falling back to a
 * stock one — mirroring domain/devicePhotos.ts's mainPhoto, so the website
 * shows what the shop's own screens show.
 *
 * THE CREDIT TRAVELS WITH THE URL, and that is the point of returning an
 * object rather than a string. The stock photos come from Wikimedia Commons
 * under CC-BY and CC-BY-SA, which require attribution; domain/devicePhotos.ts
 * stores it on the photo for exactly that reason, and the first version of
 * this function dropped it on the floor on the way out of the building. A
 * licence breach is not a cosmetic bug.
 */
export function groupImage(group: Record<string, unknown>[]): GroupImage | undefined {
  const photosOf = (i: Record<string, unknown>) =>
    (Array.isArray(i.photos) ? (i.photos as Record<string, unknown>[]) : []);
  for (const item of group) {
    for (const p of photosOf(item)) {
      // A real photo of the actual shelf beats a manufacturer render even
      // when it is of the sibling handset — and carries no credit, because
      // the shop took it.
      if (str(p.kind) === "real" && str(p.url)) return { url: str(p.url) };
    }
  }
  for (const item of group) {
    for (const p of photosOf(item)) {
      if (!str(p.url)) continue;
      const credit = str(p.credit);
      return credit ? { url: str(p.url), credit } : { url: str(p.url) };
    }
  }
  return undefined;
}

/* ---------------- How it reads on the website ---------------- */

/**
 * "128" becomes "128GB".
 *
 * THE DASHBOARD STORES WHAT SOMEBODY TYPED, which at a counter is the number
 * and nothing else. On the shop's own screens that is fine — the column is
 * headed Storage. On a product page the variant dropdown just said "128",
 * which reads like a model number or a price.
 *
 * A bare 1 or 2 is terabytes: nobody has sold a 1GB phone this century, and
 * the shop does sell 1TB handsets. Anything else is gigabytes. A number that
 * already carries its unit keeps it, in capitals.
 */
export function displayStorage(value: unknown): string {
  const raw = str(value).trim();
  if (!raw) return "";
  const withUnit = raw.match(/^(\d+)\s*(gb|tb|mb)$/i);
  if (withUnit) return `${withUnit[1]}${withUnit[2].toUpperCase()}`;
  const bare = raw.match(/^(\d+)$/);
  if (!bare) return raw;                      // "128GB (upgraded)" — leave it
  const n = Number(bare[1]);
  return n <= 2 ? `${n}TB` : `${n}GB`;
}

/**
 * "BLACK", "black" and "Black" become one "Black".
 *
 * THE VARIANT SPLIT THIS FIXES was visible on the live drafts: the same
 * colour typed three ways became three option values on one product, so a
 * customer picking Black saw three Blacks at three prices. `groupKey` has
 * always normalised the colour, so they were one variant internally — it was
 * the VALUE sent to Shopify that was raw, taken from whichever unit happened
 * to be first in the group.
 *
 * So this is the single spelling, and it is used both for a variant's value
 * and for the product's option list. The two must agree exactly or Shopify
 * creates a value for each.
 */
export function displayColour(value: unknown): string {
  return str(value)
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase()
    // Capitalise each run of letters, so "(product)red" reads "(Product)Red"
    // rather than being left shouting or left lower case.
    .replace(/[a-z]+/g, w => w.charAt(0).toUpperCase() + w.slice(1));
}

/* ---------------- The payload ---------------- */

export interface ShopifyVariantPayload {
  /** The group key this variant is, carried for the caller's bookkeeping. */
  groupKey: string;
  optionValues: { optionName: string; name: string }[];
  price: string;
  /**
   * How many are on the shelf. Absolute, never a delta.
   *
   * NAMED `onHand` RATHER THAN `quantity` ON PURPOSE. `quantity` is on the
   * showroom's FORBIDDEN_ITEM_FIELDS list — it is an accessory's stock count
   * there, and public screens do not carry one. A webshop's whole job is to
   * say how many are left, so this is the one figure of that shape we DO
   * publish; giving it a different name keeps the forbidden-key assertion in
   * the tests absolute instead of needing a carve-out that the next field
   * would quietly widen.
   */
  onHand: number;
  description: string;
  sku: string;
  /**
   * The picture of THIS COLOUR, where there is one.
   *
   * The press-image library is filed per colour, so a product with a Blue
   * and a Gold variant has two correct pictures and no reason to show one of
   * them twice. Shopify takes a file per variant (`ProductVariantSetInput`),
   * which is how a storefront swaps the image when a customer picks a colour.
   *
   * Absent when the colour has no photo of its own; the product-level image
   * then stands for it, as it did before.
   */
  image?: GroupImage;
}

export interface ShopifyProductPayload {
  handle: string;
  title: string;
  descriptionHtml: string;
  productType: string;
  vendor: string;
  productOptions: { name: string; values: { name: string }[] }[];
  variants: ShopifyVariantPayload[];
  /**
   * The product image and, for a stock photo, the attribution its licence
   * requires. An OBJECT rather than a bare URL so the credit cannot be
   * separated from the picture it belongs to on the way to Shopify.
   */
  image?: GroupImage;
}

/**
 * A SKU Shopify can show that is not one of ours.
 *
 * The real SKU identifies ONE unit (PHN-000123) and a variant is several, so
 * putting it here would be false the moment the group holds two. This is
 * derived from the group key instead — stable, meaningless to a customer,
 * and it carries no cost, no IMEI and nothing about where the phone came
 * from. Sending the stored `sku` would also leak how many devices the shop
 * has ever taken in, which is a number the shop has not chosen to publish.
 */
export function variantSku(key: string): string {
  return `FTT-${key.replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").toUpperCase()}`;
}

/**
 * EVERY FIELD THAT LEAVES THE BUILDING, chosen one at a time.
 *
 * `items` is every unit of one PRODUCT (one brand+model), eligible or not —
 * this function does the filtering, so a caller cannot forget to.
 *
 * Returns undefined when the product has nothing syncable at all and has
 * never been pushed; the caller then has nothing to do. A product that HAS
 * been pushed and has run dry is a different case and does not come through
 * here — see shopifySync.ts, which sets its variants to 0 rather than
 * deleting the page.
 */
export function buildProductPayload(
  items: Record<string, unknown>[],
): ShopifyProductPayload | undefined {
  const eligible = items.filter(isSyncable);
  if (!eligible.length) return undefined;

  const handle = productHandle(eligible[0]);
  if (!handle) return undefined;

  const byKey = new Map<string, Record<string, unknown>[]>();
  for (const item of eligible) {
    const key = groupKey(item);
    if (!key) continue;
    const list = byKey.get(key);
    if (list) list.push(item); else byKey.set(key, [item]);
  }

  // THE PICTURE OF EACH COLOUR, gathered across the whole product: a Gold
  // unit in the 256GB variant and one in the 128GB variant are the same
  // colour and the same photograph, so a colour that has a picture anywhere
  // has it everywhere.
  // It runs groupImage over ALL the units of a colour rather than the first
  // of them, so a real photo of one Blue handset beats a press render on
  // another — the same rule the product-level image follows, applied one
  // colour at a time.
  const unitsByColour = new Map<string, Record<string, unknown>[]>();
  for (const item of eligible) {
    const colour = normalize(item.color);
    if (!colour) continue;
    const list = unitsByColour.get(colour);
    if (list) list.push(item); else unitsByColour.set(colour, [item]);
  }
  const imageByColour = new Map<string, GroupImage>();
  for (const [colour, units] of unitsByColour) {
    const found = groupImage(units);
    if (found) imageByColour.set(colour, found);
  }

  const variants: ShopifyVariantPayload[] = [];
  for (const [key, group] of byKey) {
    const price = variantPrice(group);
    if (price == null) continue;              // isSyncable already guarantees one
    const variantImage = imageByColour.get(normalize(group[0].color));
    variants.push({
      groupKey: key,
      optionValues: [
        { optionName: "Storage", name: displayStorage(group[0].storage) },
        { optionName: "Color", name: displayColour(group[0].color) },
        // THE GRADE, not the stored text — see `groupKey`. A unit saved as
        // "Like New" shows as Excellent, in the same variant as every other
        // Excellent one.
        { optionName: "Condition", name: String(listableGrade(group[0].condition) ?? "") },
      ],
      price: price.toFixed(2),
      onHand: group.length,
      description: describeGroup(group),
      sku: variantSku(key),
      ...(variantImage ? { image: variantImage } : {}),
    });
  }
  if (!variants.length) return undefined;

  // Sorted, so the same shelf always produces the same payload — which is
  // what lets the hash below mean "nothing changed".
  variants.sort((a, b) => a.groupKey.localeCompare(b.groupKey));

  const valuesFor = (optionName: string) => {
    const seen = new Map<string, string>();
    for (const v of variants) {
      const value = v.optionValues.find(o => o.optionName === optionName)?.name || "";
      if (value && !seen.has(value.toLowerCase())) seen.set(value.toLowerCase(), value);
    }
    return [...seen.values()].map(name => ({ name }));
  };

  const title = productTitle(eligible[0]);
  const image = groupImage(eligible);
  const parts = [
    `${title} — refurbished and tested at FlipThatTech.`,
    WARRANTY_LINE,
    GRADE_PROMISE,
    // THE CREDIT, ON THE PAGE AND NOT ONLY IN THE ALT TEXT. Alt text is for
    // screen readers and is routinely stripped; the licences on these photos
    // ask for attribution where the image is used, which is the page.
    ...(image?.credit ? [`Photo credit: ${image.credit}`] : []),
  ];
  const payload: ShopifyProductPayload = {
    handle,
    title,
    descriptionHtml: parts.map(p => `<p>${escapeHtml(p)}</p>`).join(""),
    productType: deviceTypeOf(eligible[0]),
    vendor: deviceIdentity(eligible[0])?.brand ?? str(eligible[0].brand),
    productOptions: OPTION_NAMES.map(name => ({ name, values: valuesFor(name) })),
    variants,
  };
  if (image) payload.image = image;
  return payload;
}

/** Nothing here is attacker-controlled, but a stray `<` in a model name is. */
function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, c =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c] as string));
}

/* ---------------- The debounce ---------------- */

/**
 * A STABLE FINGERPRINT OF WHAT WE WOULD SEND.
 *
 * Not a hash of the inventory documents: two writes that change a cost and a
 * note produce the same listing, and the point is to skip THAT. Sorted keys,
 * so object order never makes an identical payload look different.
 */
export function payloadHash(payload: ShopifyProductPayload): string {
  const json = stableJson(payload);
  let h = 5381;
  for (let i = 0; i < json.length; i++) h = ((h * 33) ^ json.charCodeAt(i)) >>> 0;
  return `${h.toString(36)}:${json.length}`;
}

/**
 * Key-sorted JSON, all the way down.
 *
 * NOT `JSON.stringify(x, Object.keys(x).sort())`, which is the trap this
 * function exists to have been caught by: the ARRAY form of the replacer is
 * an allow-list of key names applied at EVERY depth, so every nested object
 * serialises as `{}`. The first draft used it, and the hash was blind to
 * price, quantity and description — a debounce that skipped real changes and
 * left the site claiming phones the shelf no longer had. The test that
 * caught it is "a real change goes straight through".
 */
function stableJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableJson(v)}`).join(",")}}`;
}

/** How long a group stays quiet after a sync, when nothing it would send changed. */
export const DEBOUNCE_MS = 10_000;

/**
 * SKIP ONLY WHEN BOTH ARE TRUE: it synced moments ago AND the payload is
 * identical.
 *
 * A bulk edit — the owner retagging thirty phones — fires the trigger thirty
 * times for one product, and twenty-nine of those would send the same bytes.
 * The time alone is not enough to skip on: a real change arriving two
 * seconds after another real change must still go, or the shelf and the site
 * disagree until somebody touches a record again. The hash alone is not
 * enough either, or a retry after a failure would never re-send.
 */
export function shouldSkipSync(
  last: { syncedAt?: unknown; hash?: unknown } | undefined,
  hash: string,
  now: number,
): boolean {
  if (!last) return false;
  const syncedAt = typeof last.syncedAt === "number" ? last.syncedAt : 0;
  if (!syncedAt || now - syncedAt >= DEBOUNCE_MS) return false;
  return last.hash === hash;
}

/* ---------------- The kill switch ---------------- */

/**
 * OFF UNTIL SOMEBODY TURNS IT ON, and off for anything that is not exactly
 * "on".
 *
 * A typo in config must not push products to a live store, so this is an
 * allow-list of one value rather than a check for "off". The whole
 * integration is one-way until the order-import PR lands, so the ability to
 * stop it from config without a deploy is the safety net that matters most.
 */
export function syncEnabled(flag: unknown): boolean {
  return String(flag ?? "").trim().toLowerCase() === "on";
}

/* ---------------- Rate limits ---------------- */

export interface ThrottleStatus {
  maximumAvailable?: number;
  currentlyAvailable?: number;
  restoreRate?: number;
}

/**
 * HOW LONG TO WAIT BEFORE THE NEXT CALL.
 *
 * Shopify's GraphQL Admin API is a leaky bucket: every response carries
 * `extensions.cost.throttleStatus` saying how many points are left and how
 * fast they come back. Waiting for the points the NEXT call will cost is the
 * difference between a backfill that finishes and one that spends its
 * second half being throttled.
 *
 * Zero when there is already enough in the bucket — the common case, and no
 * reason to sleep.
 */
export function backoffMs(throttle: ThrottleStatus | undefined, nextCost: number): number {
  const available = typeof throttle?.currentlyAvailable === "number" ? throttle.currentlyAvailable : Infinity;
  const restore = typeof throttle?.restoreRate === "number" && throttle.restoreRate > 0
    ? throttle.restoreRate : 50;
  if (available >= nextCost) return 0;
  return Math.ceil(((nextCost - available) / restore) * 1000);
}

/* ---------------- The inventory mutation's input ---------------- */

export interface QuantityInput {
  inventoryItemId: string;
  locationId: string;
  quantity: number;
  changeFromQuantity: null;
}

/**
 * ABSOLUTE QUANTITIES, AND AN EXPLICIT OPT-OUT OF COMPARE-AND-SWAP.
 *
 * Two things the Shopify docs make load-bearing:
 *
 *   • `inventorySetQuantities` sets an absolute value, which is what a
 *     retry-safe sync needs — a delta applied twice drifts, and this cannot.
 *     The dashboard is the source of truth for stock, which is the condition
 *     Shopify attaches to using this mutation at all.
 *
 *   • SINCE API 2026-04 `changeFromQuantity` is REQUIRED on every entry.
 *     Omitting it is an error, not a default. Passing `null` is the
 *     documented way to opt out of the compare-and-swap check, and opting
 *     out is right here precisely because we are the source of truth: there
 *     is no "expected current value" to compare against that is more
 *     authoritative than the number we are sending.
 *
 * Written as a function so that requirement is in one place and tested,
 * rather than being a property of a string literal somewhere in a template.
 */
/* ---------------- The idempotency key ---------------- */

/**
 * THE KEY `inventorySetQuantities` NOW REQUIRES, AND WHY IT IS SHAPED LIKE
 * THIS.
 *
 * Since API 2026-04 the mutation refuses to run without an `@idempotent`
 * directive. We pinned 2026-10 and never sent one, so every stock write came
 * back "The @idempotent directive is required for this mutation but was not
 * provided" — the products were created by `productSet` and then sat at zero,
 * eighteen drafts advertising nothing.
 *
 * A KEY IS A NAME FOR AN INTENDED RESULT, NOT FOR AN ATTEMPT. Shopify
 * remembers a key and, on seeing it again, RETURNS THE ORIGINAL RESULT
 * INSTEAD OF ACTING. That cuts both ways and both ways are failures:
 *
 *   • a key that changes per attempt (Date.now(), a fresh UUID) makes a
 *     retried timeout apply twice. Harmless for an absolute set, and it
 *     defeats the entire point of the directive;
 *   • a key that is too stable — per product, say — means a real change is
 *     silently dropped and the website keeps the old count.
 *
 * So the key is a digest of exactly what the call is trying to achieve: the
 * store, the location, and every inventory item with its quantity, sorted so
 * the order rows arrive in cannot change it. The same intent retried reuses
 * the key and is safe; a different count is a different key.
 *
 * THE `epoch` IS THE PART THE OBVIOUS DESIGN MISSES. A digest of the
 * quantities alone is stable not just across retries but across TIME, and a
 * shop sells and restocks the same model constantly: 2 in stock, one sells
 * (1), one comes in (2). That third write has the same intent as the first,
 * so it reuses its key, and Shopify — still remembering it — replies with
 * the old result and writes nothing. The site stays at 1 with two on the
 * shelf. `epoch` advances on every successful push for the product, so
 * returning to a previous quantity is a new key, while a RETRY (where no
 * success was recorded) keeps the old one. Shopify's own guidance is the
 * same rule in words: reuse after a failure, regenerate after a success.
 *
 * It can never produce the same key with different parameters, which is what
 * IDEMPOTENCY_KEY_PARAMETER_MISMATCH rejects: the parameters ARE the key.
 *
 * SHA-256 rather than this file's `payloadHash` djb2: that one is a change
 * detector where a collision costs a skipped sync, and this is an identity
 * where a collision costs a dropped stock write. 72 characters, comfortably
 * inside Shopify's 255-character maximum.
 */
export interface InventoryWriteIntent {
  storeDomain: string;
  locationId: string;
  rows: { inventoryItemId: string; quantity: number }[];
  /** How many times this product has been pushed successfully before now. */
  epoch?: number;
}

export function inventoryIdempotencyKey(intent: InventoryWriteIntent): string {
  const rows = [...intent.rows]
    .map(r => `${r.inventoryItemId}=${Math.max(0, Math.round(r.quantity))}`)
    .sort()
    .join(",");
  const material = [
    intent.storeDomain.trim().toLowerCase(),
    intent.locationId.trim(),
    String(intent.epoch ?? 0),
    rows,
  ].join("|");
  return `ftt-inv-${crypto.createHash("sha256").update(material).digest("hex")}`;
}

export function inventoryQuantitiesInput(
  rows: { inventoryItemId: string; quantity: number }[],
  locationId: string,
): QuantityInput[] {
  return rows.map(r => ({
    inventoryItemId: r.inventoryItemId,
    locationId,
    quantity: Math.max(0, Math.round(r.quantity)),
    changeFromQuantity: null,
  }));
}
