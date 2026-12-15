import { DeviceType, InventoryItem, ItemKind, StorageType } from '../types';
import { isInTransit } from './transfers';

/**
 * WHICH FIELDS A DEVICE ACTUALLY HAS, AND WHICH TAB IT LIVES IN.
 *
 * THE PROBLEM. The device record is phone-shaped. A laptop had nowhere to put
 * its CPU, RAM, storage type, screen size or GPU, so all of it went into the
 * `item` name as one string — while the form offered that same laptop a
 * Carrier field and a Battery Health field, which mean nothing on it.
 *
 * `DeviceType` has existed from the start and the form has always had the
 * dropdown. The real failure was never the missing field: it was that the
 * dropdown DEFAULTS to 'Phone' and the shop stopped choosing, so in practice
 * everything in the workspace is typed as a phone — the laptops included. The
 * fix is therefore the tabs: adding from the Laptops tab makes a laptop, with
 * no dropdown to forget.
 *
 * `deviceType` STAYS THE UNDERLYING FIELD. The tabs filter on it, Analytics
 * already categorises by it, and the SKU path already takes it. There is
 * deliberately no second notion of type.
 *
 * Pure: no Firestore, no DOM, no clock.
 */

/* ---------------- The tabs ---------------- */

export type InvTab = 'phones' | 'laptops' | 'accessories' | 'other' | 'intransit' | 'sold' | 'lowstock';

/**
 * The device types the "Other" tab covers: everything that is a device but not
 * a phone or a laptop. Named rather than derived by subtraction, so adding a
 * DeviceType later lands in a decision rather than silently in Other.
 */
export const OTHER_DEVICE_TYPES: DeviceType[] = ['Tablet', 'Watch', 'Console', 'Desktop PC', 'Other'];

/**
 * The type of a stored row, for bucketing.
 *
 * AN UNTYPED DEVICE IS TREATED AS A PHONE. Not a guess about the hardware — a
 * statement about this data: the form has defaulted to 'Phone' since the
 * beginning, and the one path that writes no type at all is Quick Purchase
 * (domain/quickPurchase.ts), which collects storage, colour and BATTERY HEALTH
 * — a phone intake. The alternative, dropping untyped rows into "Other", would
 * put the shop's quick-purchased iPhones somewhere nobody looks for them.
 *
 * It is never used to WRITE a type onto an existing record: nothing in this
 * change migrates anybody's data (see the PR — "MacBook" is easy to guess from
 * a name and a Dell model number is not, and a wrong guess puts the wrong
 * fields on a record).
 */
export const effectiveDeviceType = (item: Pick<InventoryItem, 'deviceType'>): DeviceType =>
  item.deviceType || 'Phone';

/** Has this device been sold? The same rule the inventory list has always used. */
export const isSoldDevice = (item: Pick<InventoryItem, 'kind' | 'soldDate' | 'deviceStatus'>): boolean =>
  (item.kind ?? 'device') === 'device' && (!!item.soldDate || item.deviceStatus === 'sold');

/**
 * THE ONE TAB A ROW BELONGS IN — exactly one, for every row, always.
 *
 * SOLD AND IN TRANSIT CROSS THE TYPE TABS. A sold laptop is in Sold and not in
 * Laptops; a laptop in a car is in In Transit and not in Laptops. Both are the
 * kind of thing somebody could lose a device over, so the type tabs say so on
 * screen rather than leaving them to wonder.
 *
 * WHY IN TRANSIT IS ITS OWN TAB (multi-store stage 4). A device in transit is
 * on neither store's shelf. Left in Phones with a marker beside it, it would
 * sit in the list a staff member scans to answer "what can I sell" — markers
 * get missed, and the failure is somebody promising a customer a phone that is
 * in a car on the 410. It cannot simply disappear either: a device findable
 * only through the transfers screen is a device nobody looks at. So the type
 * tabs mean SELLABLE STOCK HERE, and transit is a state of its own, visible to
 * both stores and the owner.
 *
 * SOLD IS CHECKED FIRST. A device with a sale recorded against it belongs in
 * Sold even if a transfer was never received — the money is real, and the
 * unreceived transfer is surfaced by the stale-transfer flag rather than by
 * hiding the sale.
 *
 * `lowstock` is not returned here: it is a VIEW of the accessories tab (the
 * ones at or below their threshold), not a home of its own, so an accessory
 * that is low appears in both.
 */
export const inventoryTabOf = (item: Pick<InventoryItem, 'kind' | 'deviceType' | 'soldDate' | 'deviceStatus' | 'inTransferId'>): InvTab => {
  if ((item.kind ?? 'device') === 'accessory') return 'accessories';
  if (isSoldDevice(item)) return 'sold';
  if (isInTransit(item)) return 'intransit';
  const t = effectiveDeviceType(item);
  if (t === 'Laptop') return 'laptops';
  if (t === 'Phone') return 'phones';
  return 'other';
};

/** Does this row belong in the given tab? `lowstock` is handled by the caller. */
export const inTab = (
  item: Pick<InventoryItem, 'kind' | 'deviceType' | 'soldDate' | 'deviceStatus' | 'inTransferId'>,
  tab: InvTab,
): boolean => (tab === 'lowstock' ? (item.kind ?? 'device') === 'accessory' : inventoryTabOf(item) === tab);

/** What kind of record a tab holds, for the column set and the Add button. */
export const tabKind = (tab: InvTab): ItemKind =>
  (tab === 'accessories' || tab === 'lowstock' ? 'accessory' : 'device');

/**
 * The device type an Add from this tab produces.
 *
 * THIS IS THE FIX. Add from the Laptops tab and it is a laptop; there is no
 * dropdown to leave on its default. Undefined for Sold (nothing is added
 * there) and for Other, which covers four kinds and therefore still asks.
 */
export const tabAddsType = (tab: InvTab): DeviceType | undefined => {
  if (tab === 'phones') return 'Phone';
  if (tab === 'laptops') return 'Laptop';
  return undefined;
};

/**
 * Tabs that hold SELLABLE STOCK AT A STORE — the ones an Add belongs on, and
 * the ones whose counts answer "what can we sell". Sold and In Transit are
 * states, not shelves: nothing is added to either.
 */
export const isStockTab = (tab: InvTab): boolean =>
  tab === 'phones' || tab === 'laptops' || tab === 'other';

/** Does an Add from this tab still need to ask which kind of device it is? */
export const tabNeedsTypePicker = (tab: InvTab): boolean => tab === 'other';

/* ---------------- Which fields a type has ---------------- */

/**
 * A LAPTOP IS NOT A PHONE WITH EXTRA FIELDS, and a phone is not a laptop with
 * missing ones. Each predicate is stated once, here, so the form, the grid and
 * the tests cannot disagree about it.
 */

/** Carrier and battery health: a phone and a tablet have them, a laptop does not. */
export const hasPhoneFields = (t: DeviceType): boolean => t === 'Phone' || t === 'Tablet' || t === 'Watch';

export const hasLaptopFields = (t: DeviceType): boolean => t === 'Laptop';

/**
 * Brand and Model are dropped for a laptop by the owner's decision — the whole
 * name goes in `item` ("Dell XPS 15"). Not required, not validated for, and
 * nothing downstream needs them: every display path is item-first
 * (domain/inventory.ts's getDeviceDisplayName), and the AI count key falls
 * back to `item` when `model` is empty (domain/modelKey.ts).
 */
export const hasBrandModel = (t: DeviceType): boolean => t !== 'Laptop';

/**
 * The Condition dropdown is explicitly NOT on a laptop, also by the owner's
 * decision. It is not an oversight to be corrected because the phone form has
 * one.
 */
export const hasCondition = (t: DeviceType): boolean => t !== 'Laptop';

/**
 * The cosmetic grades the Condition dropdown offers.
 *
 * Here because `hasCondition` is here: the rule about which devices have a
 * condition and the list of conditions they can have are one decision. It was
 * copied verbatim in `components/ItemFormModal.tsx` and
 * `components/InventoryView.tsx`, and a third copy for the repair intake form
 * would have been the point at which two of them started to drift.
 */
export const DEVICE_CONDITIONS: string[] = ['New', 'Like New', 'Excellent', 'Good', 'Fair', 'For Parts'];

/* ---------------- Sale grades ---------------- */

/**
 * THE GRADES THE SHOP ACTUALLY SELLS ON.
 *
 * `DEVICE_CONDITIONS` above is kept, unchanged, because repair intake uses it
 * (components/RepairsView.tsx) to describe a customer's own device arriving
 * on the bench — a different question with a different answer, and one where
 * "Like New" is a reasonable thing for a customer to say.
 *
 * THIS list is what a unit is SOLD as, and it is deliberately shorter by one.
 * "Like New" and "Excellent" were two names for the same phone, so two
 * members of staff grading the same handset produced two different listings —
 * and on Shopify, where the grade is a variant option, two different
 * VARIANTS of the same model. One name, one variant, one price.
 *
 * NEW MEANS SEALED. Not "looks new", not "unused": a phone out of its box has
 * been activated and is not new, whatever it looks like.
 */
export const SALE_GRADES = ['New', 'Excellent', 'Good', 'Fair', 'For Parts'] as const;
export type SaleGrade = typeof SALE_GRADES[number];

/**
 * ONE LINE PER GRADE, in the words somebody can check against the handset in
 * their hand.
 *
 * "Excellent" is an opinion; "no visible marks at arm's length" is a test two
 * people can apply and agree on. That is the whole point of writing these
 * down: the grade was unreliable because nobody had said what it meant, not
 * because staff were careless.
 */
export const GRADE_GUIDE: Record<SaleGrade, string> = {
  New: 'Sealed, never activated',
  Excellent: 'No visible marks at arm’s length',
  Good: 'Light scratches, no dents or cracks',
  Fair: 'Visible wear, small dents or deep scratches, fully working',
  'For Parts': 'Not fully working, sold as-is',
};

/**
 * Old spellings that mean one of the grades above.
 *
 * ONLY A READ-TIME MAP. Nothing rewrites a stored `condition`: a record says
 * what somebody typed, and quietly editing thousands of rows to match a list
 * drawn up afterwards would destroy the only evidence of what was actually
 * assessed. So "Like New" keeps being "Like New" on the record and is READ as
 * Excellent everywhere a grade is used.
 */
const GRADE_ALIASES: Record<string, SaleGrade> = {
  'like new': 'Excellent',
};

/**
 * The sale grade of a stored condition, or `null` for UNGRADED.
 *
 * Null is a real answer and not a failure: until this change the form seeded
 * "Good" on an untouched record, so a large part of the shelf carries a grade
 * nobody ever looked at the phone to decide. Ungraded says exactly that, and
 * it is why nothing here guesses — an unknown word is ungraded, not a
 * best-effort match to the nearest grade.
 *
 * Case- and space-insensitive, because an imported spreadsheet says "good"
 * and a dropdown says "Good" and they are the same phone.
 */
export const saleGrade = (condition: unknown): SaleGrade | null => {
  const raw = typeof condition === 'string' ? condition.trim().toLowerCase() : '';
  if (!raw) return null;
  if (GRADE_ALIASES[raw]) return GRADE_ALIASES[raw];
  return SALE_GRADES.find(g => g.toLowerCase() === raw) ?? null;
};

/**
 * Which devices must be graded before they can be offered for sale.
 *
 * Phones and tablets, matching exactly what the Shopify sync will list
 * (`SYNCABLE_DEVICE_TYPES`) — a grade is a promise to a buyer, and the only
 * devices this shop makes that promise about in a listing are these two. A
 * laptop has no condition field at all (`hasCondition`), and a console or a
 * watch is sold across a counter where the customer is holding it.
 */
export const gradeRequiredForSale = (t: DeviceType): boolean => t === 'Phone' || t === 'Tablet';

/**
 * A device that needs a grade and has not got one.
 *
 * HERE RATHER THAN IN components/InventoryView.tsx, where the filter that
 * uses it lives, because the Settings panel counts these too — and that view
 * is lazy-loaded, so importing the predicate from it would drag the whole
 * inventory grid into the main bundle to answer one number.
 */
export const isUngradedForSale = (
  item: Pick<InventoryItem, 'kind' | 'deviceType' | 'condition'>,
): boolean =>
  item.kind !== 'accessory'
  && gradeRequiredForSale(effectiveDeviceType(item))
  && saleGrade(item.condition) == null;

/**
 * A unit somebody actually has to go and grade.
 *
 * UNGRADED **AND STILL ON THE SHELF**. `isUngradedForSale` alone counts
 * every phone the shop has ever owned, so the Settings panel reported
 * hundreds of units to review — almost all of them sold months ago, where
 * the grade can no longer be checked and would change nothing if it could.
 * A number nobody can act on is one people learn to ignore.
 *
 * Sold and returned are out; reserved and in-repair stay in, because the
 * shop still owns those and will sell them.
 */
export const needsGrading = (
  item: Pick<InventoryItem, 'kind' | 'deviceType' | 'condition' | 'soldDate' | 'deviceStatus'>,
): boolean =>
  isUngradedForSale(item)
  && !isSoldDevice(item)
  && item.deviceStatus !== 'returned';

/** The Inventory status-filter value that shows exactly those. */
export const UNGRADED_FILTER = 'flag:ungraded';

/**
 * With no brand or model, `item` is the ONLY identity a laptop has — so it is
 * the one thing the form insists on. A phone can still be saved on an IMEI
 * alone, exactly as before.
 */
export const requiresItemName = (t: DeviceType): boolean => t === 'Laptop';

export const STORAGE_TYPES: StorageType[] = ['SSD', 'HDD'];

/** The spec fields, in the order the form and the summary line use. */
export const LAPTOP_SPEC_FIELDS: { key: keyof InventoryItem; label: string; placeholder: string }[] = [
  { key: 'cpu', label: 'CPU', placeholder: 'i7-1165G7' },
  { key: 'ram', label: 'RAM', placeholder: '16GB' },
  { key: 'storage', label: 'Storage', placeholder: '512GB' },
  { key: 'screenSize', label: 'Screen Size', placeholder: '15.6"' },
  { key: 'gpu', label: 'GPU', placeholder: 'RTX 3060' },
];

/**
 * "i7-1165G7 · 16GB · 512GB SSD · 15.6" · RTX 3060" — the specs on one line,
 * for a list row or a picker, so they are readable without opening the record.
 *
 * Says nothing at all when nothing is filled in: a blank line of separators
 * reads as missing data, where an absent line reads as "not a laptop".
 */
export const laptopSpecLine = (item: Pick<InventoryItem, 'cpu' | 'ram' | 'storage' | 'storageType' | 'screenSize' | 'gpu'>): string => {
  const drive = [item.storage, item.storageType].map(v => (v || '').trim()).filter(Boolean).join(' ');
  return [item.cpu, item.ram, drive, item.screenSize, item.gpu]
    .map(v => (v || '').toString().trim())
    .filter(Boolean)
    .join(' · ');
};

/**
 * A LAPTOP'S SPECS, SPLIT FOR PRINT.
 *
 * `laptopSpecLine` above puts all five on one line, which is right for a list
 * row on a screen that can scroll sideways and wrong for a printed label,
 * where the width is fixed in millimetres and anything too long is silently
 * ellipsised. Measured on the real 89 × 36 mm Dymo stock (see the PR
 * description for the numbers): CPU · RAM · Storage uses about 50 of the shelf
 * tag's 65 mm of text column, and adding the GPU to that line needs 94 mm. It
 * cannot share a line at any legible size, so it does not.
 *
 * So the print surfaces get the specs as THREE SLOTS and place each where
 * their own geometry allows:
 *
 *   main   — CPU · storage/RAM. The identity of the machine, and what
 *            somebody comparing two otherwise-identical laptops reads first.
 *   gpu    — its own line, and ONLY when one is recorded. Most laptops are
 *            integrated graphics and the field is blank; an empty slot or a
 *            dash reads as missing data, where an absent line reads as "no
 *            discrete GPU".
 *   screen — a corner badge, not part of the spec line. It is the one spec
 *            that is a single short token, so it fits where nothing else
 *            would, and it is the lowest-priority of the four: the format
 *            that has no corner drops it rather than squeezing it in.
 *
 * ONE function for both printouts, so the shelf tag and the device label can
 * never disagree about what a laptop's printed specs are.
 *
 * ─────────────────────────────────────────────────────────────────────────
 * STORAGE AND RAM SHARE ONE SLOT: "256/16", STORAGE FIRST.
 *
 * The owner's own convention, and it is the OPPOSITE of how most spec sheets
 * write it (those put RAM first). It is written down here, and tested, so
 * nobody "corrects" it later: the FIRST number is the drive, the SECOND is
 * the memory.
 *
 * WHATEVER UNIT THEY TYPED IS WHAT PRINTS. Both fields are free text
 * (components/ItemFormModal.tsx), and the real records in this workspace
 * carry units — "256GB", "512GB", "1TB". So the line normally reads
 * "256GB/16GB" rather than the bare "256/16"; nothing is stripped and nothing
 * is appended.
 *
 * Stripping would not merely be a liberty, it would be WRONG: "1TB" is a real
 * stored value, and a unit-stripped "1" beside a RAM of "16" reads as 1 GB of
 * disk and 16 GB of memory — a laptop with a tenth of the storage it has.
 * There is no safe way to drop a unit without parsing and re-deriving it,
 * which is a much bigger decision than a label format.
 *
 * ONE OF THE TWO ALONE IS LABELLED, because a bare "256" could be either.
 * The slash is what makes the pair readable, and it only works as a pair, so
 * a lone value gets the word instead — "Storage 256GB", "RAM 16GB", using the
 * same two words the entry form itself uses. Never "256/" or "/16": half a
 * pair reads as a rendering fault, which is the thing this most needs to
 * avoid, since most laptops in the workspace predate these fields and have
 * only the storage filled in.
 *
 * `storageType` (SSD/HDD) IS NO LONGER PRINTED, on either surface. The new
 * format is deliberately compact — two numbers and a slash, no words — and
 * there is no slot for it that does not either break that convention or make
 * the line appear inconsistently (present on a laptop with one spec, absent
 * on a laptop with two, which reads as a bug). It is still on the record, in
 * the inventory list's `laptopSpecLine` and in listings; only print drops it.
 * If the owner wants it back on paper it needs its own place, which is their
 * call, not a silent reinstatement here.
 */
export interface LaptopPrintSpecs {
  /** "i7-12700H · 256GB/16GB" — '' when none of the three is filled in. */
  main: string;
  /** "RTX 3050 Ti" — '' when no discrete GPU is recorded. */
  gpu: string;
  /** '15.6"' — '' when not recorded. */
  screen: string;
}

/**
 * The fields this needs, as PLAIN STRINGS rather than Pick<InventoryItem>.
 * An `InventoryItem` satisfies it (its `storageType` union widens to string),
 * and so does the label renderer's own content shape — which is what lets
 * services/labelLayout.ts share this one definition without taking on a
 * dependency on ../types that it has deliberately never had.
 */
export interface LaptopSpecFields {
  cpu?: string; ram?: string; storage?: string;
  /** Accepted and deliberately NOT printed — see the note above. */
  storageType?: string;
  screenSize?: string; gpu?: string;
}

/**
 * ONE CLEAN FORM FOR A SCREEN SIZE: 15.6"
 *
 * The field is free text with a `15.6"` placeholder, so what gets typed varies
 * — `15.6`, `15.6"`, `15.6 inch`, `15.6in`, a smart quote. Nothing anywhere
 * appended a unit, so those printed as four different things on four labels,
 * and a bare `15.6` printed with no unit at all.
 *
 * So the value is normalised at the point it is PRINTED rather than rewritten
 * in the record: the owner keeps whatever they typed, and every label reads
 * the same. Any trailing unit is stripped and exactly one `"` is put back, so
 * a size that already carries one is never doubled into `15.6""`.
 *
 * Anything that is not a number followed by an optional unit is passed through
 * untouched rather than mangled — a value this does not understand is still
 * the owner's, and printing it as typed is better than printing it wrong.
 */
const SCREEN_UNIT = /\s*(?:"|”|''|in|ins|inch|inches)\s*$/i;

export const normalizeScreenSize = (v?: string): string => {
  const raw = (v || '').toString().trim();
  if (!raw) return '';
  const bare = raw.replace(SCREEN_UNIT, '').trim();
  // Only re-attach the unit to something that reads as a measurement.
  if (!bare || !/^\d{1,2}(\.\d{1,2})?$/.test(bare)) return raw;
  return `${bare}"`;
};

/**
 * A SCREEN SIZE NOBODY WOULD BELIEVE.
 *
 * This exists because a real label went out reading 5.6" for a 15.6" laptop —
 * a dropped leading digit, typed into a free-text field that had nothing to
 * say about it. The record is not blocked: the owner may know something the
 * app does not, and a hard stop on a typo is how people learn to work around
 * a form. But a wrong number on a customer-facing label is worse than a blank
 * one, so the form says so, loudly, at the point of entry.
 *
 * 10–18 inches covers every laptop this shop would carry — the smallest
 * netbooks are around 10", the largest desktop-replacements around 18".
 * Returns null when there is nothing to say.
 */
export const LAPTOP_SCREEN_MIN_IN = 10;
export const LAPTOP_SCREEN_MAX_IN = 18;

export const screenSizeWarning = (v?: string): string | null => {
  const raw = (v || '').toString().trim();
  if (!raw) return null;
  const bare = raw.replace(SCREEN_UNIT, '').trim();
  const n = parseFloat(bare);
  // Unparseable is not "out of range" — say nothing rather than nag about a
  // value this does not understand.
  if (!Number.isFinite(n) || !/^\d{1,2}(\.\d{1,2})?$/.test(bare)) return null;
  if (n >= LAPTOP_SCREEN_MIN_IN && n <= LAPTOP_SCREEN_MAX_IN) return null;
  return `${normalizeScreenSize(raw)} is an unusual screen size for a laptop `
    + `(${LAPTOP_SCREEN_MIN_IN}"–${LAPTOP_SCREEN_MAX_IN}"). Check it before printing a label.`;
};

/** The two words the entry form uses, for a storage or RAM value printed alone. */
export const STORAGE_ALONE_LABEL = 'Storage';
export const RAM_ALONE_LABEL = 'RAM';

/**
 * "256GB/16GB", or a labelled single value, or ''. Storage first — see above.
 */
export const storageRamSlot = (storage?: string, ram?: string): string => {
  const s = (storage || '').toString().trim();
  const r = (ram || '').toString().trim();
  if (s && r) return `${s}/${r}`;
  if (s) return `${STORAGE_ALONE_LABEL} ${s}`;
  if (r) return `${RAM_ALONE_LABEL} ${r}`;
  return '';
};

export const laptopPrintSpecs = (item: LaptopSpecFields): LaptopPrintSpecs => {
  const t = (v?: string) => (v || '').toString().trim();
  return {
    main: [t(item.cpu), storageRamSlot(item.storage, item.ram)].filter(Boolean).join(' · '),
    gpu: t(item.gpu),
    // Normalised here, so BOTH printouts read the same whatever was typed.
    screen: normalizeScreenSize(item.screenSize),
  };
};

/**
 * Does this row print the LAPTOP layout?
 *
 * An accessory is excluded explicitly rather than left to `deviceType`: an
 * accessory has none, so `effectiveDeviceType` would read it as a phone, and
 * a future accessory row carrying a stray `deviceType` must not take a device
 * layout. Every other device type (Tablet, Watch, Desktop PC, …) still prints
 * the phone layout — see the PR description: that is a known gap, not a
 * forgotten one, and each of them needs its own answer.
 */
export const printsLaptopLayout = (
  // Plain strings rather than Pick<InventoryItem>, for the same reason
  // LaptopSpecFields is: services/labelLayout.ts shares this one predicate
  // without taking on a dependency on ../types.
  item: { kind?: string; deviceType?: string },
): boolean => (item.kind ?? 'device') === 'device'
  && effectiveDeviceType({ deviceType: item.deviceType as InventoryItem['deviceType'] }) === 'Laptop';

/**
 * The spec fields a row carries that its TYPE has no use for.
 *
 * Nothing clears them — a record keeps whatever was typed into it, and a
 * retyped phone that once had a battery-health reading has not lost it. This
 * exists so the form can SAY so where it matters, rather than hiding a value
 * somebody entered with no sign it is still there.
 */
export const strandedFields = (item: Pick<InventoryItem, 'deviceType' | 'carrier' | 'batteryHealth' | 'condition' | 'cpu' | 'ram' | 'storageType' | 'screenSize' | 'gpu'>): string[] => {
  const t = effectiveDeviceType(item);
  const out: string[] = [];
  if (!hasPhoneFields(t)) {
    if ((item.carrier || '').trim()) out.push('Carrier');
    if ((item.batteryHealth || '').trim()) out.push('Battery Health');
  }
  if (!hasCondition(t) && (item.condition || '').trim()) out.push('Condition');
  if (!hasLaptopFields(t)) {
    for (const [k, label] of [['cpu', 'CPU'], ['ram', 'RAM'], ['storageType', 'Storage type'], ['screenSize', 'Screen size'], ['gpu', 'GPU']] as const) {
      if (((item as Record<string, unknown>)[k] as string | undefined || '').trim()) out.push(label);
    }
  }
  return out;
};
