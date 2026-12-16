import { InventoryItem } from '../types';
import { effectiveDeviceType, saleGrade } from './deviceSpecs';
import { brandModelOf } from './deviceName';

/**
 * WHY A UNIT IS NOT ON THE WEBSITE — one answer, in one place.
 *
 * The sync listed nothing and said nothing. "0 products" is true and
 * useless: it does not say whether the shelf is empty, the rules are wrong,
 * or four hundred phones each failed a different check. The owner's only
 * move was to guess.
 *
 * So the rule is no longer a boolean. `shopifySkipReason` answers WHICH
 * condition a unit failed, the Settings panel counts those reasons across
 * the shelf, and the Inventory row menu asks it about one device. All three
 * read the same function, so the number in Settings and the sentence on the
 * row can never disagree.
 *
 * MIRRORED INTO functions/src/shopifyPolicy.ts, which is the authority — the
 * server decides what actually gets listed and cannot take a client's word
 * for it. This copy exists so the UI can explain that decision without a
 * round trip, and a shared fixture file holds the two to the same answers.
 */

export type SkipReason =
  | 'accessory'
  | 'wrong_type'
  | 'sold'
  | 'not_ready'
  | 'no_price'
  | 'no_storage'
  | 'no_colour'
  | 'unknown_brand'
  | 'ungraded'
  | 'for_parts';

/**
 * THE ORDER IS THE ANSWER, and it is fixed.
 *
 * A unit is usually missing several things at once — a phone with no colour
 * often has no grade either. Counting it under both would make the
 * breakdown add up to more than the shelf and send somebody chasing the
 * same device twice. It is counted ONCE, under the first condition it
 * fails, and this array is that order.
 *
 * Sorted by what has to be true first: it has to be a phone we could sell,
 * then for sale, then priced, then described. Fixing a reason simply
 * reveals the next one, which is the honest way round — a unit with no
 * storage AND no grade genuinely needs both.
 */
export const SKIP_ORDER: SkipReason[] = [
  'accessory', 'wrong_type', 'sold', 'not_ready', 'no_price',
  'no_storage', 'no_colour', 'unknown_brand', 'ungraded', 'for_parts',
];

/** What the owner is shown. Plain, and in the words the shelf uses. */
export const SKIP_LABEL: Record<SkipReason, string> = {
  accessory: 'accessories',
  wrong_type: 'not a phone or tablet',
  sold: 'sold',
  not_ready: 'not ready',
  no_price: 'no price',
  no_storage: 'no storage',
  no_colour: 'no colour',
  unknown_brand: 'unknown brand',
  ungraded: 'ungraded',
  for_parts: 'For Parts',
};

/** What to do about it, for the one-device answer in the row menu. */
export const SKIP_FIX: Record<SkipReason, string> = {
  accessory: 'Only devices are listed on the website.',
  sold: 'This one is sold. Sold stock is never listed, and it is not counted among the units waiting to go up.',
  wrong_type: 'Only phones and tablets are synced — a laptop or PC has specs that Shopify’s three option slots cannot hold.',
  not_ready: 'Set its status to Ready for Sale once it is on the shelf.',
  no_price: 'Give it a target sale price. A price of 0 on a public page is a mistake somebody will try to hold you to.',
  no_storage: 'Fill in the storage. It is a variant option on the listing, so it cannot be blank.',
  no_colour: 'Fill in the colour. It is a variant option on the listing, so it cannot be blank.',
  unknown_brand: 'Fill in the Brand and Model fields. The name could not be read as an Apple, Samsung or Google device.',
  ungraded: 'Give it a grade. A grade nobody chose is not a description, and the website will not claim one.',
  for_parts: 'For Parts units are deliberately never listed — that is a conversation, not a web page.',
};

const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const positive = (v: unknown): boolean => typeof v === 'number' && Number.isFinite(v) && v > 0;

/** The device types the sync can group. Mirrors SYNCABLE_DEVICE_TYPES. */
const SYNCABLE_TYPES = ['Phone', 'Tablet'];

/**
 * Why this unit is not on the website, or `null` if it is listable.
 *
 * THE DEVICE TYPE IS READ THROUGH `effectiveDeviceType`, which is the fix
 * for most of "0 products". A blank `deviceType` means Phone everywhere on
 * the client — the tabs, the form, the filters all agree on it — and the
 * sync was the one place reading the raw field, so every device added
 * without the type picker being touched failed the very first check and
 * nothing said so.
 */
export function shopifySkipReason(item: InventoryItem): SkipReason | null {
  if ((item.kind ?? 'device') === 'accessory') return 'accessory';
  if (!SYNCABLE_TYPES.includes(effectiveDeviceType(item))) return 'wrong_type';

  /*
   * SOLD IS ITS OWN ANSWER, not a kind of "not ready".
   *
   * Filed under `not_ready` the panel read "33 of 829 phones and tablets
   * would be listed", with the other 796 reported as not ready — almost all
   * of them handsets sold months ago. An owner seeing their sold SKUs
   * described as "not ready" reasonably reads it as a bug, and the one
   * number they could act on was buried under one that only ever grows.
   */
  const status = str(item.deviceStatus);
  if (status === 'sold' || str(item.soldDate)) return 'sold';
  if (status && status !== 'ready') return 'not_ready';
  if (!positive(item.targetSalePrice)) return 'no_price';
  if (!str(item.storage)) return 'no_storage';
  if (!str(item.color)) return 'no_colour';
  if (!brandModelOf(item)) return 'unknown_brand';

  const grade = saleGrade(item.condition);
  if (!grade) return 'ungraded';
  if (grade === 'For Parts') return 'for_parts';
  return null;
}

/** Is this unit on the website right now? The client's read of the same rule. */
export const isShopifyListable = (item: InventoryItem): boolean =>
  shopifySkipReason(item) === null;

/**
 * The shelf, broken down by why each unit is not listed.
 *
 * ACCESSORIES AND NON-PHONES ARE LEFT OUT ENTIRELY rather than counted.
 * "412 not a phone or tablet" next to "3 ungraded" buries the number that
 * can be acted on under one that never changes — the shop sells laptops and
 * always will. What is counted is the set somebody could plausibly get onto
 * the website.
 */
export interface SkipBreakdown {
  /** UNSOLD phones and tablets considered — the denominator. */
  candidates: number;
  listed: number;
  /**
   * Sold handsets, excluded from `candidates` and from every reason count.
   *
   * REPORTED RATHER THAN SILENTLY DROPPED. Taking 796 units out of a total
   * the owner has seen before, with no explanation, is its own small
   * mystery — so the number is still shown, as the thing it actually is.
   */
  sold: number;
  counts: Partial<Record<SkipReason, number>>;
}

/**
 * ACCESSORIES, NON-PHONES AND SOLD STOCK ARE LEFT OUT OF THE DENOMINATOR.
 *
 * "412 not a phone or tablet" beside "3 ungraded" buries the number that can
 * be acted on under one that never changes, and sold stock is worse: it only
 * grows, for ever. What is counted is the set somebody could plausibly get
 * onto the website today.
 */
export function shopifySkipBreakdown(inventory: InventoryItem[]): SkipBreakdown {
  const counts: Partial<Record<SkipReason, number>> = {};
  let candidates = 0;
  let listed = 0;
  let sold = 0;
  for (const item of inventory) {
    const reason = shopifySkipReason(item);
    if (reason === 'accessory' || reason === 'wrong_type') continue;
    if (reason === 'sold') { sold++; continue; }
    candidates++;
    if (!reason) { listed++; continue; }
    counts[reason] = (counts[reason] ?? 0) + 1;
  }
  return { candidates, listed, sold, counts };
}

/** "3 not ready · 2 no colour · 1 ungraded", in SKIP_ORDER, zeroes omitted. */
export function describeSkips(breakdown: SkipBreakdown): string {
  return SKIP_ORDER
    .filter(r => (breakdown.counts[r] ?? 0) > 0)
    .map(r => `${breakdown.counts[r]} ${SKIP_LABEL[r]}`)
    .join(' · ');
}

/**
 * HOW MANY PRODUCTS WOULD GO UP WITHOUT A PICTURE.
 *
 * All eighteen Shopify drafts had no image, and nothing in the app said so:
 * the automatic Wikimedia fetch had the same blank-brand bug the sync did,
 * so it skipped nearly every phone, so the units had no photos, so
 * `groupImage` had nothing to send. A product with no picture is a product
 * nobody clicks.
 *
 * COUNTED PER PRODUCT, not per unit, because that is what a shopper sees —
 * and because one real photo on one unit of a model is a picture for the
 * whole product. A group with any photo at all is not missing an image.
 */
export const PRESS_IMAGE_CREDIT = 'Product image: manufacturer press image';

/**
 * HOW MANY PRODUCTS ARE SHOWING A WIKIMEDIA PHOTO THE LIBRARY COULD BETTER.
 *
 * Not "missing an image" — these have one, and that is why the other count
 * does not see them. It is an amateur photograph found by keyword search,
 * often the wrong angle and sometimes the wrong finish, where the
 * manufacturer's own render of that exact phone in that exact colour is now
 * available. Replacing it is a separate, opt-in press of the button, because
 * it is the only thing in this feature that touches a unit that already has
 * a picture.
 *
 * A real photo is never counted. The shop took it; it is the best picture
 * there is and nothing replaces it.
 */
export const productsWithWeakPhoto = (inventory: InventoryItem[]): number => {
  const weak = new Set<string>();
  for (const item of inventory) {
    if (shopifySkipReason(item) !== null) continue;
    const id = brandModelOf(item);
    if (!id) continue;
    const photos = item.photos ?? [];
    if (!photos.length) continue;                          // the other count
    if (photos.some(p => p.kind === 'real')) continue;     // nothing beats it
    if (photos.some(p => p.credit === PRESS_IMAGE_CREDIT)) continue;  // done
    weak.add(`${id.brand}|${id.model}`.toLowerCase());
  }
  return weak.size;
};

export const productsWithoutImage = (inventory: InventoryItem[]): number => {
  const groups = new Map<string, boolean>();
  for (const item of inventory) {
    if (shopifySkipReason(item) !== null) continue;        // not listed anyway
    const id = brandModelOf(item);
    if (!id) continue;
    const key = `${id.brand}|${id.model}`.toLowerCase();
    const has = (item.photos?.length ?? 0) > 0;
    groups.set(key, (groups.get(key) ?? false) || has);
  }
  let missing = 0;
  for (const has of groups.values()) if (!has) missing++;
  return missing;
};
