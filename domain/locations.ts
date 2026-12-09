import { COMPANY_LOCATION_ID, Location } from '../types';

/**
 * WHERE A RECORD BELONGS. STAGE 1 OF MULTI-STORE.
 *
 * FlipThatTech is opening a second store in Mississauga: same company (Roxen
 * International Canada Inc.), one set of books, filterable by store — not
 * separate entities.
 *
 * THIS STAGE CHANGES NOTHING ANYONE CAN SEE. Its only job is that every record
 * knows where it belongs, with existing data correctly assigned to Brampton.
 * Per-store drawers, kiosk stamping, transfers and a filterable P&L are later
 * stages; nothing here branches on a location, and a record with no
 * `locationId` behaves exactly as it does today. That is what makes stage 1
 * invisible and reversible.
 *
 * LOCATIONS ARE DATA, NOT A SETTINGS STRING. `settings.general.storeName` is
 * one string on receipts; records need something to POINT AT so a renamed
 * store does not orphan its history, and so stage 4's transfers have a
 * reference. The settings string is deliberately untouched and still drives
 * receipts.
 *
 * Pure: no Firestore, no DOM.
 */

export { COMPANY_LOCATION_ID };

/* ---------------- Seeding the first store ---------------- */

/**
 * Brampton, from what the shop has already typed.
 *
 * Built from `settings.general` so the name and address are not retyped and
 * receipts keep printing exactly what they print today. It is the DEFAULT
 * location, and the one the backfill assigns existing data to.
 */
export const seedLocationFrom = (
  general: { storeName?: string; address?: string },
  now: number,
  id: string,
  createdBy?: string,
): Location => ({
  id,
  // Falls back to the app default rather than an empty name: a location with
  // no name is unpickable, and an empty store name in settings is possible.
  name: (general.storeName || '').trim() || 'Main store',
  ...((general.address || '').trim() ? { address: general.address!.trim() } : {}),
  active: true,
  isDefault: true,
  createdAt: now,
  ...(createdBy ? { createdBy } : {}),
});

/** Has this workspace been set up for multiple stores yet? */
export const hasLocations = (locations: Location[]): boolean => (locations || []).length > 0;

/* ---------------- Reading the list ---------------- */

/** Pickable stores, named A→Z with the default first. */
export const activeLocations = (locations: Location[]): Location[] =>
  (locations || [])
    .filter(l => l.active)
    .sort((a, b) => (b.isDefault ? 1 : 0) - (a.isDefault ? 1 : 0) || a.name.localeCompare(b.name));

export const defaultLocation = (locations: Location[]): Location | undefined =>
  (locations || []).find(l => l.isDefault && l.active)
  || (locations || []).find(l => l.isDefault)
  || activeLocations(locations)[0];

/**
 * What to show for a stored id.
 *
 * Resolves a DEACTIVATED location too — history pointing at a closed store
 * must still read, which is the whole reason deactivating is not deleting.
 * An unknown id reads as unknown rather than blank, because a blank cell looks
 * like missing data when it is actually a dangling reference.
 */
export const locationName = (locations: Location[], id?: string): string => {
  if (!id) return '';
  if (id === COMPANY_LOCATION_ID) return 'Company (no store)';
  const found = (locations || []).find(l => l.id === id);
  if (!found) return 'Unknown location';
  return found.active ? found.name : `${found.name} (closed)`;
};

/* ---------------- Changing the list ---------------- */

export type LocationProblem = 'no-name' | 'duplicate-name' | 'reserved-id';

export const LOCATION_PROBLEM_MESSAGE: Record<LocationProblem, string> = {
  'no-name': 'Give the store a name.',
  'duplicate-name': 'There is already a store with that name.',
  // COMPANY_LOCATION_ID is a sentinel used on expenses, not a place.
  'reserved-id': 'That name is reserved.',
};

/**
 * May this be saved? Names must be distinct, since a picker showing two
 * "Mississauga" entries is unusable and the id is not what anybody reads.
 */
export const checkLocation = (
  draft: Pick<Location, 'id' | 'name'>,
  existing: Location[],
): LocationProblem | null => {
  const name = (draft.name || '').trim();
  if (!name) return 'no-name';
  if (draft.id === COMPANY_LOCATION_ID || name.toLowerCase() === 'company') return 'reserved-id';
  const clash = (existing || []).some(
    l => l.id !== draft.id && l.name.trim().toLowerCase() === name.toLowerCase(),
  );
  return clash ? 'duplicate-name' : null;
};

export const renameLocation = (l: Location, name: string, now: number): Location =>
  ({ ...l, name: name.trim(), updatedAt: now });

/**
 * DEACTIVATE, NEVER DELETE.
 *
 * A deleted location orphans every device, sale, repair and shift pointing at
 * it, with no way left to say where any of it happened. Deactivating hides it
 * from pickers and leaves all of that intact and readable.
 *
 * THE DEFAULT CANNOT BE CLOSED while it is the default: the backfill and every
 * later stage resolve "where does this belong by default" through it, and a
 * workspace with no default has nowhere to put a new record. Make another
 * store the default first.
 */
export const canDeactivate = (l: Location, locations: Location[]): boolean => {
  if (!l.active) return false;
  if (!l.isDefault) return true;
  // Another active store must be available to take over as default.
  return activeLocations(locations).some(x => x.id !== l.id);
};

export const deactivateLocation = (l: Location, now: number): Location =>
  ({ ...l, active: false, isDefault: false, updatedAt: now });

export const reactivateLocation = (l: Location, now: number): Location =>
  ({ ...l, active: true, updatedAt: now });

/**
 * Move the default flag, which exactly one location carries.
 *
 * Returns every location that CHANGED, so the caller writes two documents
 * rather than rewriting the whole list — and so a half-applied move leaves at
 * most one default rather than none.
 */
export const setDefaultLocation = (
  locations: Location[],
  id: string,
  now: number,
): Location[] => {
  const target = (locations || []).find(l => l.id === id);
  if (!target || !target.active) return [];
  const changed: Location[] = [];
  for (const l of locations) {
    const shouldBeDefault = l.id === id;
    if (!!l.isDefault === shouldBeDefault) continue;
    changed.push({ ...l, isDefault: shouldBeDefault, updatedAt: now });
  }
  return changed;
};

/* ---------------- What a store does, not who may do it ---------------- */

/**
 * DOES THIS STORE BUILD PCs?
 *
 * The owner's ask: "PC building happens at Brampton. Mississauga should not
 * see the tab at all." So it is a property of the SHOP — which is why
 * `PcBuild` carries no `locationId` and needs none.
 *
 * TRUE UNLESS A STORE SAID OTHERWISE — ONE RULE, not a list of special
 * cases. Every "nothing has changed here" situation falls out of the same
 * fallback rather than earning a branch of its own:
 *
 *   • no store list at all, and no active store — a single-shop workspace,
 *     where there is nothing to turn off and this must be invisible;
 *   • a store whose `pcBuildsEnabled` was never set, which is every store
 *     that exists today. No migration, no backfill;
 *   • an id with no matching document — a stale remembered store, or one
 *     since removed from the list. A missing document is not an instruction
 *     to hide a feature.
 *
 * Written as one expression on purpose: an earlier draft guarded the first
 * two cases up front, and mutation testing showed those lines could be
 * deleted with no test failing anywhere — because the fallback already
 * answered them. Code that cannot be wrong is code that should not be there.
 *
 * NOT A PERMISSION. This answers "does the work happen here", and the caller
 * must still ask `allow('builds.manage')` separately — a technician without
 * the permission sees no builds at either shop. The two conditions are
 * independent and both have to hold.
 */
export const pcBuildsAt = (locations: Location[], activeLocationId: string | undefined): boolean =>
  (locations || []).find(l => l.id === activeLocationId)?.pcBuildsEnabled !== false;

/** Turn PC builds on or off at one store. Writes nothing else. */
export const setPcBuilds = (l: Location, on: boolean, now: number): Location =>
  ({ ...l, pcBuildsEnabled: on, updatedAt: now });

/**
 * Locations are never hard-deleted — asserted as a function so the rule is
 * testable and so there is one place that says so, rather than the absence of
 * a delete button being the only thing enforcing it.
 */
export const canDeleteLocation = (): false => false;

/* ---------------- Who may work at which store ---------------- */

/** What `users.locationIds` is for, in the words the Users screen shows. */
export const LOCATION_ACCESS_NOT_PAYROLL =
  'This decides which store\'s cash drawer and records someone works with in the app. '
  + 'It does NOT affect pay: hours come from the kiosk they punch in at, and a pay '
  + 'period still spans both stores.';

/** The shape this module needs off a user — role, and the stores they hold. */
export type LocationMember = { role?: string; locationIds?: string[] };

/**
 * THE STORES THIS PERSON MAY WORK AT.
 *
 * `users.locationIds` is a LIST, not a single store: staff cover both shops,
 * and a model that let someone belong to one of them would be wrong the first
 * week somebody filled in a shift across town.
 *
 * AN EMPTY (or absent) LIST IS NOT A LOCKOUT. It means "the default store" —
 * which is what every account holds today, because nobody has set one. A
 * person with no list keeps working exactly as they do now; the owner opts
 * into restricting someone, never out of it.
 *
 * THE OWNER HOLDS EVERY STORE, always, whatever their list says. One set of
 * books, one person answerable for it, and no way to lock themselves out of
 * their own second till.
 *
 * Ids in the list that no longer exist are dropped, and a CLOSED store is
 * dropped too — you cannot be rostered to a shop that isn't open. If that
 * leaves nothing, the default store stands in rather than nothing at all.
 */
export const permittedLocations = (
  user: LocationMember | undefined,
  locations: Location[],
): Location[] => {
  const active = activeLocations(locations);
  if (!active.length) return [];
  if (user?.role === 'owner') return active;
  const wanted = (user?.locationIds || []).filter(Boolean);
  const held = active.filter(l => wanted.includes(l.id));
  if (held.length) return held;
  const fallback = defaultLocation(locations);
  return fallback && fallback.active ? [fallback] : active.slice(0, 1);
};

/** May this person work this store's till? */
export const canUseLocation = (
  user: LocationMember | undefined,
  locations: Location[],
  id: string,
): boolean => !!id && permittedLocations(user, locations).some(l => l.id === id);

/**
 * The store this session acts as, given what the terminal last chose.
 *
 * A remembered choice is honoured only while the person may still work there
 * — a store they have been taken off, or one that has since closed, falls
 * back to the first they do hold rather than silently leaving them pointed at
 * a till they cannot write to.
 */
export const resolveActiveLocation = (
  user: LocationMember | undefined,
  locations: Location[],
  preferredId?: string,
): Location | undefined => {
  const allowed = permittedLocations(user, locations);
  return allowed.find(l => l.id === preferredId) || allowed[0];
};

/* ---------------- Which collections carry a location ---------------- */

/**
 * The records where a location is MEANINGFUL, and the deliberate omissions.
 *
 * Named here rather than inferred, because the omissions are decisions:
 *
 *   customers     — a customer belongs to the BUSINESS, not to a store. The
 *                   same person buys in Brampton and gets a repair in
 *                   Mississauga; stamping them with one store would be wrong
 *                   the first time they walked into the other.
 *   pcBuilds      — NOT TAGGED, deliberately. A build does happen somewhere,
 *                   but the owner has not raised it and guessing wrong costs a
 *                   migration. It also mostly answers itself: finishing a
 *                   build creates an inventory DEVICE, which does carry a
 *                   location, so the question "where is this machine" is
 *                   already answerable at the point it starts to matter.
 *                   Revisit when the owner says builds happen at both.
 *   payPeriods,
 *   staffBonuses  — pay is per PERSON across both stores. A shift carries the
 *                   location (from its kiosk); the pay period that aggregates
 *                   shifts spans them by design.
 *   users         — staff work both stores; that is the premise.
 *   activityLog,
 *   auditLogs     — a feed and a trail of what PEOPLE did, workspace-wide.
 *   settings      — one set of books, one configuration.
 */
export const LOCATION_TAGGED_COLLECTIONS = [
  'inventory', 'accessories', 'salesTransactions', 'repairs',
  'dropOffs', 'settlements', 'timeEntries', 'expenses', 'cashReconciliations',
] as const;

export type LocationTaggedCollection = typeof LOCATION_TAGGED_COLLECTIONS[number];

/**
 * The collections the backfill assigns Brampton to BY DEFAULT: all of them.
 *
 * `expenses` USED TO BE EXCLUDED HERE, and stage 5 deliberately reversed that.
 * The original reasoning was sound on its own terms — nothing in a stored
 * expense says whether a parts order was a store cost or a company one, so
 * assigning them all to Brampton makes Brampton bear company costs. What
 * changed is the alternative. Stage 5 resolves an UNTAGGED expense to the
 * default store anyway (domain/storeScope.ts: an untagged record must land in
 * exactly one store and can never vanish), so leaving them untagged no longer
 * keeps them out of Brampton's P&L — it only keeps them INVISIBLE, which is
 * strictly worse: the figure is the same and nobody can see why or fix it.
 *
 * So the owner's decision stands, and stage 5 serves it the other way round:
 * every expense is tagged to Brampton where the owner can SEE it, and the
 * Expenses ledger lists anything untagged with a one-tap retag to Company
 * (which takes it out of both stores and leaves it in the combined figures).
 * The backfill UI still offers an explicit opt-out for an owner who would
 * rather not write the field at all.
 */
export const DEFAULT_BACKFILL_COLLECTIONS: LocationTaggedCollection[] =
  [...LOCATION_TAGGED_COLLECTIONS];

/** The same list without `expenses`, for the backfill's opt-out. */
export const BACKFILL_COLLECTIONS_WITHOUT_EXPENSES: LocationTaggedCollection[] =
  LOCATION_TAGGED_COLLECTIONS.filter(c => c !== 'expenses');

/** Does this collection carry a location at all? */
export const isLocationTagged = (name: string): name is LocationTaggedCollection =>
  (LOCATION_TAGGED_COLLECTIONS as readonly string[]).includes(name);
