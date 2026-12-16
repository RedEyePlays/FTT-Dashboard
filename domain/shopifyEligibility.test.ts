import { describe, it, expect } from 'vitest';
import { InventoryItem } from '../types';
import {
  SKIP_FIX, SKIP_LABEL, SKIP_ORDER, SkipReason,
  PRESS_IMAGE_CREDIT, describeSkips, isShopifyListable, productsWithWeakPhoto,
  productsWithoutImage, shopifySkipBreakdown, shopifySkipReason,
} from './shopifyEligibility';
import fixtures from './deviceName.fixtures.json';

/**
 * WHY A UNIT IS NOT ON THE WEBSITE.
 *
 * The sync listed nothing and said nothing. "0 products" does not say
 * whether the shelf is empty, the rules are wrong, or four hundred phones
 * each failed a different check — so the owner's only move was to guess.
 *
 * The item fixtures live in deviceName.fixtures.json because the functions
 * copy of these rules is tested against the same ones.
 */

interface ItemCase { why: string; item: Record<string, unknown>; expect: SkipReason | null }
const items = (fixtures as { items: ItemCase[] }).items;
const asItem = (o: Record<string, unknown>) => o as unknown as InventoryItem;

describe('shopifySkipReason', () => {
  it.each(items.map(c => [c.why, c.item, c.expect] as const))(
    '%s → %j',
    (_why, item, want) => {
      expect(shopifySkipReason(asItem(item))).toBe(want);
    },
  );

  it('and the fixtures exercise every reason there is', () => {
    // Otherwise a reason could be added, never tested, and quietly wrong.
    const seen = new Set(items.map(c => c.expect).filter(Boolean));
    expect(seen).toEqual(new Set(SKIP_ORDER));
  });
});

describe('THE REPORTED UNIT — FTT-000828', () => {
  // iPhone 15 Pro, Good, 128GB, Blue, $650. No deviceType, no brand, no
  // model: the shape most of the shelf is in, and the one that used to be
  // silently skipped.
  const ftt828 = asItem({
    id: 'i828', sku: 'FTT-000828', kind: 'device', item: 'iPhone 15 Pro',
    storage: '128GB', color: 'Blue', condition: 'Good', targetSalePrice: 650,
    deviceStatus: 'ready', soldDate: '',
  });

  it('is listable', () => {
    expect(shopifySkipReason(ftt828)).toBeNull();
    expect(isShopifyListable(ftt828)).toBe(true);
  });

  it('because a blank deviceType is a Phone, as it is everywhere else', () => {
    // This single read is most of "0 products": the type picker is optional
    // on the add form, so much of the shelf has no deviceType at all, and
    // the sync was the one place reading the raw field.
    expect(shopifySkipReason(asItem({ ...ftt828, deviceType: '' }))).toBeNull();
    expect(shopifySkipReason(asItem({ ...ftt828, deviceType: undefined }))).toBeNull();
  });
});

describe('one unit, one reason', () => {
  it('is counted under the FIRST thing it fails, not all of them', () => {
    // A unit missing four fields counted four times makes the breakdown add
    // up to more than the shelf, and sends somebody chasing one phone twice.
    const broken = asItem({
      kind: 'device', item: 'iPhone 13', deviceStatus: 'pending_repair',
      targetSalePrice: 0, storage: '', color: '', condition: '',
    });
    expect(shopifySkipReason(broken)).toBe('not_ready');
  });

  it('and fixing that one reveals the next, which is the honest order', () => {
    const base = { kind: 'device', item: 'iPhone 13', deviceStatus: 'pending_repair', targetSalePrice: 0, storage: '', color: '', condition: '' };
    expect(shopifySkipReason(asItem({ ...base, deviceStatus: 'ready' }))).toBe('no_price');
    expect(shopifySkipReason(asItem({ ...base, deviceStatus: 'ready', targetSalePrice: 650 }))).toBe('no_storage');
    expect(shopifySkipReason(asItem({ ...base, deviceStatus: 'ready', targetSalePrice: 650, storage: '128GB' }))).toBe('no_colour');
    expect(shopifySkipReason(asItem({ ...base, deviceStatus: 'ready', targetSalePrice: 650, storage: '128GB', color: 'Blue' }))).toBe('ungraded');
    expect(shopifySkipReason(asItem({ ...base, deviceStatus: 'ready', targetSalePrice: 650, storage: '128GB', color: 'Blue', condition: 'Good' }))).toBeNull();
  });
});

describe('the breakdown the owner sees', () => {
  const dev = (p: Record<string, unknown>) => asItem({
    kind: 'device', item: 'iPhone 13', storage: '128GB', color: 'Blue',
    condition: 'Good', targetSalePrice: 650, deviceStatus: 'ready', ...p,
  });

  const shelf = [
    dev({ id: 'ok1' }), dev({ id: 'ok2' }),
    dev({ id: 'a', deviceStatus: 'pending_repair' }),
    dev({ id: 'b', deviceStatus: 'pending_repair' }),
    dev({ id: 'c', targetSalePrice: 0 }),
    dev({ id: 'd', color: '' }),
    dev({ id: 'e', condition: '' }),
    dev({ id: 'f', condition: 'For Parts' }),
    dev({ id: 'g', item: 'Moto G' }),
    dev({ id: 'h', storage: '' }),
    // Neither of these is a candidate at all.
    dev({ id: 'lap', deviceType: 'Laptop' }),
    asItem({ id: 'acc', kind: 'accessory', item: 'Cable' }),
  ];

  it('counts each reason once and adds up to the candidates', () => {
    const b = shopifySkipBreakdown(shelf);
    expect(b.candidates).toBe(10);          // the laptop and the cable are out
    expect(b.listed).toBe(2);
    expect(b.counts).toEqual({
      not_ready: 2, no_price: 1, no_storage: 1, no_colour: 1,
      unknown_brand: 1, ungraded: 1, for_parts: 1,
    });
    const skipped = Object.values(b.counts).reduce((s, n) => s + (n ?? 0), 0);
    expect(b.listed + skipped).toBe(b.candidates);
  });

  it('LEAVES LAPTOPS AND ACCESSORIES OUT rather than counting them', () => {
    // "412 not a phone or tablet" next to "3 ungraded" buries the number
    // that can be acted on under one that never changes.
    const b = shopifySkipBreakdown(shelf);
    expect(b.counts.wrong_type).toBeUndefined();
    expect(b.counts.accessory).toBeUndefined();
  });

  it('reads in a fixed order with the zeroes left out', () => {
    expect(describeSkips(shopifySkipBreakdown([
      dev({ id: 'x', condition: '' }),
      dev({ id: 'y', deviceStatus: 'pending_repair' }),
    ]))).toBe('1 not ready · 1 ungraded');
  });

  it('says nothing at all when nothing is skipped', () => {
    expect(describeSkips(shopifySkipBreakdown([dev({ id: 'x' })]))).toBe('');
  });

  it('an empty shelf is not a crash', () => {
    const b = shopifySkipBreakdown([]);
    expect(b).toEqual({ candidates: 0, listed: 0, sold: 0, counts: {} });
  });
});

describe('every reason can be shown and acted on', () => {
  it('has a label and a fix', () => {
    // A count with no sentence telling somebody what to do about it is a
    // number, not help.
    for (const r of SKIP_ORDER) {
      expect(SKIP_LABEL[r]).toBeTruthy();
      expect(SKIP_FIX[r].length).toBeGreaterThan(20);
    }
  });
});


describe('SOLD STOCK IS NOT A UNIT WAITING TO GO UP', () => {
  const dev = (p: Record<string, unknown>) => ({
    kind: 'device', item: 'iPhone 13', storage: '128GB', color: 'Blue',
    condition: 'Good', targetSalePrice: 650, deviceStatus: 'ready', ...p,
  } as unknown as InventoryItem);

  it('answers "sold", not "not ready"', () => {
    // The panel read "33 of 829 phones and tablets would be listed", with
    // the other 796 reported as not ready — almost all of them handsets
    // sold months ago. An owner seeing their sold SKUs described that way
    // reasonably reads it as a bug.
    expect(shopifySkipReason(dev({ deviceStatus: 'sold', soldDate: '2026-01-01' }))).toBe('sold');
    expect(shopifySkipReason(dev({ soldDate: '2026-01-01' }))).toBe('sold');
    expect(shopifySkipReason(dev({ deviceStatus: 'sold' }))).toBe('sold');
  });

  it('and an UNSOLD unit on the bench or on layaway is still "not ready"', () => {
    for (const status of ['pending_repair', 'pending_purchase', 'reserved', 'returned']) {
      expect(shopifySkipReason(dev({ deviceStatus: status, soldDate: '' }))).toBe('not_ready');
    }
  });

  it('is out of candidates and out of every reason count', () => {
    const b = shopifySkipBreakdown([
      dev({ id: 'live' }),
      dev({ id: 'bench', deviceStatus: 'pending_repair' }),
      dev({ id: 's1', deviceStatus: 'sold', soldDate: '2026-01-01' }),
      dev({ id: 's2', soldDate: '2026-02-02' }),
      // A sold unit that is ALSO missing a colour must not reappear under
      // `no_colour` — sold is checked first, and it is checked once.
      dev({ id: 's3', soldDate: '2026-03-03', color: '', condition: '' }),
    ]);
    expect(b.candidates).toBe(2);
    expect(b.listed).toBe(1);
    expect(b.sold).toBe(3);
    expect(b.counts).toEqual({ not_ready: 1 });
    expect(b.counts.sold).toBeUndefined();
  });

  it('is still REPORTED, so hundreds of units do not just vanish', () => {
    // Taking 796 out of a total the owner has seen before, with no
    // explanation, is its own small mystery.
    const b = shopifySkipBreakdown([dev({ id: 's', soldDate: '2026-01-01' })]);
    expect(b.sold).toBe(1);
  });

  it('and the one-device answer says so plainly', () => {
    expect(SKIP_LABEL.sold).toBe('sold');
    expect(SKIP_FIX.sold).toMatch(/sold/i);
  });

  it('the numbers still add up to the candidates', () => {
    const shelf = [
      dev({ id: 'a' }), dev({ id: 'b', condition: '' }),
      dev({ id: 'c', soldDate: '2026-01-01' }),
      dev({ id: 'lap', deviceType: 'Laptop' }),
    ];
    const b = shopifySkipBreakdown(shelf);
    const skipped = Object.values(b.counts).reduce((s, n) => s + (n ?? 0), 0);
    expect(b.listed + skipped).toBe(b.candidates);
  });
});

describe('products with no picture', () => {
  const dev = (p: Record<string, unknown>) => ({
    kind: 'device', item: 'iPhone 13', storage: '128GB', color: 'Blue',
    condition: 'Good', targetSalePrice: 650, deviceStatus: 'ready', ...p,
  } as unknown as InventoryItem);

  it('COUNTS PRODUCTS, NOT UNITS — a shopper sees one listing', () => {
    expect(productsWithoutImage([
      dev({ id: 'a' }), dev({ id: 'b' }), dev({ id: 'c' }),
    ])).toBe(1);
  });

  it('one photo on one unit is a picture for the whole product', () => {
    expect(productsWithoutImage([
      dev({ id: 'a', photos: [{ kind: 'stock', url: 'u' }] }),
      dev({ id: 'b' }),
    ])).toBe(0);
  });

  it('counts each model that has nothing', () => {
    expect(productsWithoutImage([
      dev({ id: 'a', item: 'iPhone 13' }),
      dev({ id: 'b', item: 'iPhone 15 Pro' }),
      dev({ id: 'c', item: 'Galaxy S23' }),
    ])).toBe(3);
  });

  it('DOES NOT COUNT WHAT IS NOT GOING UP ANYWAY', () => {
    // A picture for a device the sync skips fixes no listing.
    expect(productsWithoutImage([
      dev({ id: 'a', deviceStatus: 'pending_repair' }),
      dev({ id: 'b', condition: '' }),
      dev({ id: 'c', soldDate: '2026-01-01' }),
      dev({ id: 'd', targetSalePrice: 0 }),
    ])).toBe(0);
  });

  it('groups by the inferred identity, like the sync does', () => {
    // Blank brand/model, name variants: one product, counted once.
    expect(productsWithoutImage([
      dev({ id: 'a', item: 'iPhone 13' }),
      dev({ id: 'b', item: 'iPhone 13 Unlocked' }),
      dev({ id: 'c', item: 'Apple iPhone 13' }),
    ])).toBe(1);
  });

  it('an empty shelf is not a problem to report', () => {
    expect(productsWithoutImage([])).toBe(0);
  });
});

describe('products showing a weak Wikimedia photo', () => {
  const dev = (p: Record<string, unknown>) => ({
    kind: 'device', item: 'iPhone 13', storage: '128GB', color: 'Blue',
    condition: 'Good', targetSalePrice: 650, deviceStatus: 'ready', ...p,
  } as unknown as InventoryItem);

  const commons = [{ kind: 'stock', url: 'u', credit: 'Someone / Wikimedia Commons / CC BY 4.0' }];
  const press = [{ kind: 'stock', url: 'u', credit: PRESS_IMAGE_CREDIT }];

  it('COUNTS A KEYWORD-SEARCH PHOTO THE LIBRARY COULD BETTER', () => {
    expect(productsWithWeakPhoto([dev({ id: 'a', photos: commons })])).toBe(1);
  });

  it('A REAL PHOTO IS NEVER REPLACED, so it is never counted', () => {
    expect(productsWithWeakPhoto([
      dev({ id: 'a', photos: [{ kind: 'real', url: 'u' }] }),
    ])).toBe(0);
  });

  it('nor is one that already has its press render', () => {
    expect(productsWithWeakPhoto([dev({ id: 'a', photos: press })])).toBe(0);
  });

  it('A UNIT WITH NO PHOTO IS THE OTHER COUNT, not this one', () => {
    // The two numbers must not double-count the same product: one is
    // "nothing to show", the other is "showing the wrong thing".
    const shelf = [dev({ id: 'a' })];
    expect(productsWithWeakPhoto(shelf)).toBe(0);
    expect(productsWithoutImage(shelf)).toBe(1);
  });

  it('counts products, not units', () => {
    expect(productsWithWeakPhoto([
      dev({ id: 'a', photos: commons }),
      dev({ id: 'b', photos: commons }),
      dev({ id: 'c', item: 'iPhone 15 Pro', photos: commons }),
    ])).toBe(2);
  });

  it('DOES NOT COUNT WHAT IS NOT GOING UP ANYWAY', () => {
    expect(productsWithWeakPhoto([
      dev({ id: 'a', deviceStatus: 'pending_repair', photos: commons }),
      dev({ id: 'b', soldDate: '2026-01-01', photos: commons }),
      dev({ id: 'c', condition: '', photos: commons }),
    ])).toBe(0);
  });

  it('a real photo on one unit still clears only its own unit', () => {
    // Replacement is per unit — a real photo on unit a does not stop unit b's
    // Wikimedia photo being swapped — so the product is still counted.
    expect(productsWithWeakPhoto([
      dev({ id: 'a', photos: [{ kind: 'real', url: 'u' }] }),
      dev({ id: 'b', photos: commons }),
    ])).toBe(1);
  });

  it('an empty shelf is not a problem to report', () => {
    expect(productsWithWeakPhoto([])).toBe(0);
  });
});
