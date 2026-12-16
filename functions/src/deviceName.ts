/**
 * BRAND AND MODEL, READ OUT OF THE NAME SOMEBODY TYPED.
 *
 * THE PROBLEM THIS SOLVES. `InventoryItem` has `brand` and `model` fields
 * (types.ts) and almost nothing fills them in: a device is added by typing
 * "iPhone 15 Pro 128GB Blue" into `item` and moving on, which is the right
 * amount of work for somebody standing at a counter. The Shopify sync then
 * refused to list anything at all, because it requires brand AND model and
 * the shelf has neither. Zero products, no error, nothing to look at.
 *
 * So the name is treated as what it is: the shop's own record of what the
 * thing is, in the shop's own words. This reads a brand and a model out of
 * it, and NEVER WRITES EITHER BACK. An inferred value is a guess the code
 * makes at read time, and a guess that gets saved becomes indistinguishable
 * from something a person typed — exactly the mistake the old `condition:
 * 'Good'` default made, and one is enough.
 *
 * STRIPPING IS WHAT MAKES GROUPING WORK. "iPhone 15 Pro" and "iPhone 15 Pro
 * 128GB Blue" are one product with two variants, not two products — the
 * storage and the colour live in their own fields and become Shopify options.
 * Left in the model they would split a shelf of identical handsets into a
 * product each, which is the ungrouped listing the owner decided against.
 *
 * A MIRROR OF domain/deviceName.ts, because `functions/` is its own
 * TypeScript project and cannot import from there. THIS copy is the one that
 * decides what actually reaches Shopify; the domain copy exists so the UI can
 * explain that decision without a round trip. Both are checked against one
 * shared fixture file (../../domain/deviceName.fixtures.json) by tests on
 * both sides, so they cannot drift.
 */

/* ---------------- What is thrown away ---------------- */

/**
 * Storage, in every spelling seen on the shelf: "128GB", "256 GB", "1TB".
 *
 * It is a VARIANT OPTION, not part of the model. A 128GB and a 256GB iPhone
 * 15 Pro are the same product at two prices, which is the whole point of
 * grouping them.
 */
const STORAGE = /\b\d+\s?(?:gb|tb|mb)\b/gi;

/**
 * Colours, longest first so "space grey" is gone before "grey" can match
 * half of it and leave "space" behind in the model.
 *
 * A LIST RATHER THAN A PATTERN, because "blue" is a colour and "pro" is not,
 * and nothing about the word itself says which. It is openly incomplete: a
 * colour missing from here stays in the model, which splits that unit into
 * its own product — visible, fixable, and far better than a pattern loose
 * enough to eat part of a model name.
 */
const COLOUR_WORDS = [
  'space grey', 'space gray', 'rose gold', 'phantom black', 'phantom silver',
  'sierra blue', 'alpine green', 'pacific blue', 'natural titanium',
  'blue titanium', 'white titanium', 'black titanium', 'desert titanium',
  'midnight green', 'deep purple', 'sky blue', 'jet black', 'matte black',
  'starlight', 'midnight', 'graphite', 'titanium', 'lavender', 'burgundy',
  'turquoise', 'charcoal', 'platinum', 'champagne', 'obsidian', 'porcelain',
  'black', 'white', 'silver', 'gold', 'grey', 'gray', 'blue', 'red', 'green',
  'yellow', 'purple', 'pink', 'orange', 'coral', 'bronze', 'copper', 'cream',
  'teal', 'violet', 'beige', 'ivory', 'sand', 'mint',
];

/**
 * Grade words, for a name like "iPhone 13 Good" where somebody typed the
 * condition into the title. The grade has its own field
 * (domain/deviceSpecs.ts) and is a Shopify option like storage and colour,
 * so it is stripped for the same reason.
 */
const GRADE_WORDS = [
  'for parts', 'like new', 'open box', 'brand new',
  'excellent', 'refurbished', 'refurb', 'pristine', 'flawless',
  'good', 'fair', 'used', 'new',
];

/**
 * Carriers and lock state.
 *
 * "iPhone 13 Unlocked" and "iPhone 13" are the same phone on the same shelf,
 * and left in the model they are two Shopify products — the split this whole
 * module exists to prevent. The lock state is a real fact about the handset,
 * but it is not part of what the thing IS, and the shop records it in
 * `carrier` where it belongs.
 *
 * "Unlocked" IS LISTED SEPARATELY FROM "locked" on purpose. A `\blocked\b`
 * alternative does not match the tail of "unlocked" — the `l` is preceded by
 * a word character, so there is no boundary there — which is correct, but it
 * is the kind of correct that looks like a bug six months from now. Both
 * spellings, written out.
 */
const CARRIER_WORDS = [
  'unlocked', 'locked',
  'rogers', 'bell', 'telus', 'freedom', 'fido', 'koodo', 'virgin',
];

const phrase = (words: string[]): RegExp =>
  new RegExp(`\\b(?:${[...words].sort((a, b) => b.length - a.length).join('|')})\\b`, 'gi');

const COLOURS = phrase(COLOUR_WORDS);
const GRADES = phrase(GRADE_WORDS);
const CARRIERS = phrase(CARRIER_WORDS);

/* ---------------- Who made it ---------------- */

/**
 * THE THREE BRANDS THIS SHOP ACTUALLY SELLS, and nothing else.
 *
 * An unknown brand is `null`, not a best guess. "Moto G" is a real phone and
 * the shop may well have one, but inventing "Motorola" from a name nobody
 * checked would put a product on a public website under a manufacturer's
 * name on the strength of a regex. A unit this cannot read stays off the
 * site and is REPORTED as unknown-brand, which is a thing somebody can fix
 * in ten seconds by filling the brand field in.
 *
 * Apple is tested first: an iPad is an Apple before any other rule gets a
 * chance to disagree.
 */
const BRAND_RULES: { brand: string; test: RegExp }[] = [
  { brand: 'Apple', test: /\b(?:iphone|ipad|ipod|macbook|imac|apple)\b/ },
  // `galaxy`, `fold`, `flip` and `note` are Samsung's own product lines, and
  // a bare "S24" or "A54" is how the shelf writes one.
  { brand: 'Samsung', test: /\b(?:samsung|galaxy|fold|flip|note)\b|\b[sa]\d{1,2}\b/ },
  { brand: 'Google', test: /\b(?:pixel|google)\b/ },
];

/**
 * The brand words themselves, dropped from the model when they lead it.
 *
 * `\b\s*` rather than `\s+`: a name that is ONLY the brand word must strip
 * to nothing and be rejected, because "Samsung" names a manufacturer and no
 * product. With `\s+` it failed to match and the model became "Samsung" — a
 * listing for a phone nobody could identify.
 */
const BRAND_PREFIX = /^(?:apple|samsung|google)\b\s*/i;

/* ---------------- How it is spelled ---------------- */

/**
 * "iphone 15 pro" and "IPHONE 15 PRO" are the same phone, and neither is how
 * it is written. One spelling per model, or Shopify gets a product for each
 * way somebody has typed it.
 */
const CANON: Record<string, string> = {
  iphone: 'iPhone', ipad: 'iPad', ipod: 'iPod', macbook: 'MacBook', imac: 'iMac',
  galaxy: 'Galaxy', pixel: 'Pixel', note: 'Note', tab: 'Tab',
  pro: 'Pro', max: 'Max', plus: 'Plus', mini: 'Mini', ultra: 'Ultra',
  air: 'Air', lite: 'Lite', fold: 'Fold', flip: 'Flip',
  se: 'SE', xr: 'XR', xs: 'XS', fe: 'FE',
};

const canonToken = (token: string): string => {
  const low = token.toLowerCase();
  if (CANON[low]) return CANON[low];
  // "7a", "11", "20" — a number, or a number with a suffix. Left alone: the
  // "a" in a Pixel 7a is lower case and capitalising it names no phone.
  if (/^\d/.test(low)) return low;
  // "s24", "a54", "z4" — one letter then digits, so the letter goes up.
  if (/^[a-z]\d/.test(low)) return low.charAt(0).toUpperCase() + low.slice(1);
  return low.charAt(0).toUpperCase() + low.slice(1);
};

/* ---------------- The answer ---------------- */

export interface InferredDevice {
  brand: string;
  model: string;
}

/**
 * The brand and model a device name implies, or `null` when it implies none.
 *
 * Null for an unreadable name, an empty one, and one that is nothing but
 * storage and colour — all of which mean the same thing to the caller: this
 * unit cannot be listed from its name alone, and somebody has to fill the
 * fields in.
 */
export function inferBrandModel(name: unknown): InferredDevice | null {
  const raw = typeof name === 'string' ? name : '';
  const cleaned = raw
    // "iPhone 14+" IS "iPhone 14 Plus", and it reached Shopify as "iPhone 14"
    // because the next line but four treats "+" as punctuation and drops it —
    // so the Plus and the plain 14 became one product at one price. Done
    // first, before anything can strip the character.
    .replace(/\+/g, ' Plus')
    .replace(STORAGE, ' ')
    .replace(COLOURS, ' ')
    .replace(GRADES, ' ')
    .replace(CARRIERS, ' ')
    // Punctuation between words is noise: "iPhone 13 - Blue" and
    // "iPhone 13, Blue" are the same phone. A hyphen INSIDE a token is kept
    // where it carries meaning, which is why this only takes separators.
    .replace(/[,/|()\[\]]+/g, ' ')
    .replace(/\s+-\s+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned) return null;

  const lower = cleaned.toLowerCase();
  const brand = BRAND_RULES.find(r => r.test.test(lower))?.brand;
  if (!brand) return null;

  const model = cleaned
    .replace(BRAND_PREFIX, '')
    .split(' ')
    .filter(Boolean)
    .map(canonToken)
    .join(' ')
    .trim();

  // "Samsung" on its own names a manufacturer, not a product. Nothing to
  // list, and nothing to group it with.
  if (!model) return null;

  return { brand, model: galaxify(brand, model) };
}

/**
 * "S24 Ultra" is a Galaxy S24 Ultra.
 *
 * SAMSUNG'S PHONE LINES ARE ALL GALAXY — S, A, Z, Note and Tab — and the shop
 * writes the Galaxy off because everyone knows it. Shopify customers do not:
 * the listing read "Samsung S24 Ultra", which is not what the box says and
 * not what anyone searches for.
 *
 * It also makes the press-image library work at all, since every file there
 * is named "Samsung Galaxy S24 Ultra …". A model the library cannot name is
 * a listing with no picture.
 *
 * Narrow on purpose: only those five lines, and only when the Galaxy is not
 * already there. A Samsung TV or a Samsung SSD is not a Galaxy anything, and
 * a bare "Fold 4" is left alone — the phone is a Galaxy Z Fold 4, so the Z is
 * reached through the Z rule and guessing the rest would name no phone.
 */
const GALAXY_LINES = /^(?:[saz]\d|note\b|tab\b|z\b)/i;

function galaxify(brand: string, model: string): string {
  if (brand !== 'Samsung') return model;
  // No "is it already a Galaxy?" check: the pattern anchors on the LINE
  // token, so "Galaxy S24 Ultra" cannot match it and cannot be prefixed
  // twice. A second guard saying so was here and could not be tested,
  // because nothing it rejected ever reached it.
  return GALAXY_LINES.test(model) ? `Galaxy ${model}` : model;
}

/**
 * The brand and model to USE for a unit: what is recorded if it is recorded,
 * otherwise what the name implies.
 *
 * THE STORED FIELDS ALWAYS WIN. Somebody who typed a brand in meant it, and
 * an inference that overrode them would be the code telling a member of
 * staff they were wrong about a phone they were holding.
 *
 * A HALF-FILLED RECORD still falls through to inference: a brand with no
 * model is no more listable than neither, and taking one stored field and
 * one guessed one produces pairs that match nothing.
 */
export function brandModelOf(
  item: { item?: unknown; brand?: unknown; model?: unknown },
): InferredDevice | null {
  const brand = typeof item.brand === 'string' ? item.brand.trim() : '';
  const model = typeof item.model === 'string' ? item.model.trim() : '';
  if (brand && model) return { brand, model };
  return inferBrandModel(item.item);
}
