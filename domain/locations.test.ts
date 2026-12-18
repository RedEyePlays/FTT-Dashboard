import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { execSync } from 'child_process';
import { COMPANY_LOCATION_ID, Location } from '../types';
import {
  BACKFILL_COLLECTIONS_WITHOUT_EXPENSES,
  DEFAULT_BACKFILL_COLLECTIONS, LOCATION_TAGGED_COLLECTIONS, activeLocations,
  canDeactivate, canDeleteLocation, checkLocation, deactivateLocation,
  defaultLocation, hasLocations, isLocationTagged, locationName,
  reactivateLocation, renameLocation, seedLocationFrom, setDefaultLocation,
} from './locations';

/**
 * MULTI-STORE, STAGE 1: LOCATIONS EXIST AND EVERY RECORD CARRIES ONE.
 *
 * Same company, one set of books, filterable by store. This stage changes
 * nothing anybody can see — its only job is that every record knows where it
 * belongs, with existing data assigned to Brampton.
 *
 * The two properties worth pinning hardest are that a record with NO location
 * behaves exactly as before (which is what makes the stage reversible), and
 * that a location can never be hard-deleted (which is what stops history
 * being orphaned).
 */

const NOW = 1_790_000_000_000;

const loc = (p: Partial<Location> & { id: string; name: string }): Location => ({
  active: true, createdAt: NOW, ...p,
});

describe('seeding the first store from what the shop already typed', () => {
  it('takes the name and address from settings.general', () => {
    const seeded = seedLocationFrom(
      { storeName: 'FlipThatTech', address: '12 Main St, Brampton' }, NOW, 'l1', 'owner-uid',
    );
    expect(seeded.name).toBe('FlipThatTech');
    expect(seeded.address).toBe('12 Main St, Brampton');
    expect(seeded.active).toBe(true);
    // It is the default, and the one the backfill assigns existing data to.
    expect(seeded.isDefault).toBe(true);
    expect(seeded.createdBy).toBe('owner-uid');
  });

  it('never produces a nameless store, which would be unpickable', () => {
    expect(seedLocationFrom({ storeName: '   ' }, NOW, 'l1').name).toBe('Main store');
    expect(seedLocationFrom({}, NOW, 'l1').name).toBe('Main store');
  });

  it('omits an empty address rather than storing a blank', () => {
    expect('address' in seedLocationFrom({ storeName: 'X', address: '  ' }, NOW, 'l1')).toBe(false);
  });

  it('hasLocations is how the UI knows whether to offer seeding', () => {
    expect(hasLocations([])).toBe(false);
    expect(hasLocations([loc({ id: 'l1', name: 'Brampton' })])).toBe(true);
  });
});

describe('reading the list', () => {
  const brampton = loc({ id: 'l1', name: 'Brampton', isDefault: true });
  const mississauga = loc({ id: 'l2', name: 'Mississauga' });
  const closed = loc({ id: 'l3', name: 'Old Shop', active: false });
  const all = [mississauga, closed, brampton];

  it('offers only active stores, default first', () => {
    expect(activeLocations(all).map(l => l.id)).toEqual(['l1', 'l2']);
  });

  it('finds the default, and falls back sensibly when there is none', () => {
    expect(defaultLocation(all)?.id).toBe('l1');
    expect(defaultLocation([mississauga, closed])?.id).toBe('l2');
    expect(defaultLocation([])).toBeUndefined();
  });

  it('RESOLVES A CLOSED STORE — history must still read', () => {
    // The whole reason closing is not deleting.
    expect(locationName(all, 'l3')).toBe('Old Shop (closed)');
    expect(locationName(all, 'l1')).toBe('Brampton');
  });

  it('names a dangling id rather than rendering a blank', () => {
    // A blank cell looks like missing data; this is a dangling reference.
    expect(locationName(all, 'gone')).toBe('Unknown location');
    // And no id at all is genuinely nothing to show — the stage-1 default.
    expect(locationName(all, undefined)).toBe('');
    expect(locationName(all, '')).toBe('');
  });

  it('names the COMPANY sentinel, which is not a place', () => {
    expect(locationName(all, COMPANY_LOCATION_ID)).toBe('Company (no store)');
  });
});

describe('a location can never be hard-deleted', () => {
  it('canDeleteLocation is false, permanently', () => {
    // Stated as a function so the rule is testable and lives somewhere, rather
    // than the absence of a delete button being the only thing enforcing it.
    expect(canDeleteLocation()).toBe(false);
  });

  it('closing one keeps everything about it, so records still resolve', () => {
    const open = loc({ id: 'l1', name: 'Brampton' });
    const shut = deactivateLocation(open, NOW + 1);
    expect(shut.active).toBe(false);
    expect(shut.id).toBe(open.id);
    expect(shut.name).toBe(open.name);
    expect(shut.createdAt).toBe(open.createdAt);
    expect(shut.updatedAt).toBe(NOW + 1);
    // A record pointing at it still reads.
    expect(locationName([shut], 'l1')).toBe('Brampton (closed)');
  });

  it('closing drops the default flag, so there is never a closed default', () => {
    const shut = deactivateLocation(loc({ id: 'l1', name: 'Brampton', isDefault: true }), NOW);
    expect(shut.isDefault).toBe(false);
  });

  it('reopening restores it', () => {
    const shut = deactivateLocation(loc({ id: 'l1', name: 'Brampton' }), NOW);
    expect(reactivateLocation(shut, NOW + 1).active).toBe(true);
  });

  it('refuses to close the only store, or the default with no successor', () => {
    const only = loc({ id: 'l1', name: 'Brampton', isDefault: true });
    expect(canDeactivate(only, [only])).toBe(false);

    const second = loc({ id: 'l2', name: 'Mississauga' });
    expect(canDeactivate(only, [only, second])).toBe(true);
    // A non-default store closes freely.
    expect(canDeactivate(second, [only, second])).toBe(true);
    // An already-closed one is not closable again.
    expect(canDeactivate(deactivateLocation(second, NOW), [only, second])).toBe(false);
  });
});

describe('naming and renaming', () => {
  const existing = [loc({ id: 'l1', name: 'Brampton' }), loc({ id: 'l2', name: 'Mississauga' })];

  it('requires a name', () => {
    expect(checkLocation({ id: 'new', name: '' }, existing)).toBe('no-name');
    expect(checkLocation({ id: 'new', name: '   ' }, existing)).toBe('no-name');
  });

  it('refuses a duplicate name, case- and space-insensitively', () => {
    // Two "Mississauga" entries in a picker is unusable, and the id is not
    // what anybody reads.
    expect(checkLocation({ id: 'new', name: 'Mississauga' }, existing)).toBe('duplicate-name');
    expect(checkLocation({ id: 'new', name: '  mississauga  ' }, existing)).toBe('duplicate-name');
    // Renaming a store to its own name is fine.
    expect(checkLocation({ id: 'l2', name: 'Mississauga' }, existing)).toBeNull();
  });

  it('refuses to collide with the COMPANY sentinel', () => {
    expect(checkLocation({ id: COMPANY_LOCATION_ID, name: 'Anything' }, existing)).toBe('reserved-id');
    expect(checkLocation({ id: 'new', name: 'Company' }, existing)).toBe('reserved-id');
  });

  it('a rename keeps the id, so records never orphan', () => {
    // The entire reason locations are data and not a settings string.
    const renamed = renameLocation(existing[0], '  Brampton North  ', NOW);
    expect(renamed.id).toBe('l1');
    expect(renamed.name).toBe('Brampton North');
    expect(locationName([renamed], 'l1')).toBe('Brampton North');
  });
});

describe('exactly one store is the default', () => {
  const a = loc({ id: 'l1', name: 'Brampton', isDefault: true });
  const b = loc({ id: 'l2', name: 'Mississauga' });

  it('moving it returns only what CHANGED, so a half-applied move leaves one default at most', () => {
    const changed = setDefaultLocation([a, b], 'l2', NOW);
    expect(changed.map(l => ({ id: l.id, isDefault: !!l.isDefault })))
      .toEqual([{ id: 'l1', isDefault: false }, { id: 'l2', isDefault: true }]);
  });

  it('is a no-op when it is already the default', () => {
    expect(setDefaultLocation([a, b], 'l1', NOW)).toEqual([]);
  });

  it('refuses to make a closed or unknown store the default', () => {
    const shut = deactivateLocation(b, NOW);
    expect(setDefaultLocation([a, shut], 'l2', NOW)).toEqual([]);
    expect(setDefaultLocation([a, b], 'nope', NOW)).toEqual([]);
  });
});

describe('which collections carry a location — and the omissions', () => {
  it('tags exactly the nine records where a location is meaningful', () => {
    expect([...LOCATION_TAGGED_COLLECTIONS]).toEqual([
      'inventory', 'accessories', 'salesTransactions', 'repairs',
      'dropOffs', 'settlements', 'timeEntries', 'expenses', 'cashReconciliations',
    ]);
  });

  it('and tags NONE of the deliberate omissions', () => {
    // Each of these is a decision, not an oversight — see domain/locations.ts.
    // pcBuilds in particular: a build happens somewhere, but the owner has not
    // raised it, finishing one creates a located inventory device anyway, and
    // guessing wrong costs a migration.
    for (const c of [
      'customers', 'pcBuilds', 'payPeriods', 'payPeriodApprovals', 'staffBonuses',
      'users', 'activityLog', 'auditLogs', 'meta', 'receipts', 'recurringExpenses',
    ]) {
      expect({ c, tagged: isLocationTagged(c) }).toEqual({ c, tagged: false });
    }
  });

  it('EXPENSES ARE BACKFILLED TOO — stage 5 reversed stage 1 on this, deliberately', () => {
    // STAGE 1 EXCLUDED THEM, and the reasoning was sound on its own terms:
    // parts orders, the app's own costs and the owner's pay are company costs,
    // nothing in a stored expense says which is which, and tagging them all
    // Brampton makes Brampton bear company costs.
    //
    // WHAT CHANGED IS THE ALTERNATIVE. Stage 5 resolves an UNTAGGED record to
    // the default store (domain/storeScope.ts — a record must land in exactly
    // one store and can never vanish), so leaving an expense untagged no
    // longer keeps it out of Brampton's P&L. It only keeps it INVISIBLE: same
    // figure, nobody able to see it or fix it. So they are tagged where the
    // owner can see them, and the ledger offers a one-tap Company retag.
    expect(isLocationTagged('expenses')).toBe(true);
    expect(DEFAULT_BACKFILL_COLLECTIONS).toContain('expenses');
    expect(DEFAULT_BACKFILL_COLLECTIONS.length).toBe(LOCATION_TAGGED_COLLECTIONS.length);
    // The opt-out still exists for an owner who would rather not write it.
    expect(BACKFILL_COLLECTIONS_WITHOUT_EXPENSES).not.toContain('expenses');
    // And the retag path the reversal depends on is real, not a plan.
    const scope = readFileSync(join(__dirname, 'storeScope.ts'), 'utf8');
    expect(scope).toMatch(/export const untaggedExpenses/);
    expect(scope).toMatch(/export const expenseNeedsStore/);
  });
});

/* ---------------- The stage's own guarantee ---------------- */

describe('WHAT EACH STAGE DID, AND DID NOT, CHANGE', () => {
  const read = (p: string) => readFileSync(join(__dirname, '..', p), 'utf8');
  /** Source with comments stripped: the prose explains the field everywhere. */
  const code = (p: string) => read(p)
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');

  it('EVERY FILE THAT READS A RECORD\'S STORE IS ON THIS LIST', () => {
    // Stage 1's promise was that NOTHING read the field. Stage 2 ended that
    // for the cash drawer, stage 3 for a shift's store, stage 4 for moving
    // stock between stores, and stage 5 for the books and the dashboard.
    //
    // THE LIST IS STILL THE POINT. It is now an inventory of everywhere the
    // field is read rather than a claim that almost nowhere is, and a new file
    // reading it still trips this test — which is what forces the decision to
    // be argued in a review instead of appearing in a diff.
    //
    // NOTE WHAT IS STILL NOT HERE, and must not be: domain/reports.ts does
    // appear (the drawer's own arithmetic, from stage 2) but neither it nor
    // domain/analytics.ts contains a word about SCOPING. Stage 5 filters the
    // arrays those functions are given — it never taught them what a store
    // is, which is the whole reason the unfiltered figures cannot drift. The
    // assertion below pins that directly.
    const allowed = [
      // The field, the store list, and the two keys built on them.
      'types.ts', 'domain/locations.ts', 'domain/drawerKey.ts', 'domain/shiftLocation.ts',
      // The drawer's own arithmetic and its write path.
      'domain/reports.ts', 'services/firestoreDb.ts',
      // Stage 3: the kiosk knows which store it is, and the Time Clock
      // screen asks, filters and breaks hours down by store.
      'domain/kiosk.ts', 'components/TimeClockView.tsx',
      // The owner-only screens: the store list, who works where, and which
      // store each iPad is.
      'components/LocationsPanel.tsx', 'components/UsersView.tsx',
      // App.tsx resolves the active store, stamps it on a new sale, and
      // stamps a punch with the kiosk's store.
      'App.tsx',
      // Stage 4: stock moving between stores.
      'domain/transfers.ts', 'domain/transfers.test.ts',
      'components/TransferModal.tsx', 'components/InTransitPanel.tsx',
      'components/transfers.ui.test.tsx',
      'hooks/useWorkspaceData.ts', 'components/InventoryView.laptops.test.tsx',
      'rules-tests/transfers.rules.test.ts',
      // The device's own screen says where it is, and where it is going.
      'components/ItemFormModal.tsx',
      // Tests.
      'domain/locations.test.ts', 'domain/drawerKey.test.ts', 'domain/drawerPerStore.test.ts',
      'domain/shiftLocation.test.ts', 'domain/kioskStore.test.ts',
      'components/TimeClockView.store.test.tsx',
      'services/locationBackfill.test.ts',
      'rules-tests/locations.rules.test.ts', 'rules-tests/cashDrawerStore.rules.test.ts',
      'rules-tests/firestore.rules.test.ts', 'rules-tests/shiftLocation.rules.test.ts',
      'rules-tests/kiosk.rules.test.ts',
      // Stage 5: seeing one store's numbers. The filtering lives in ONE
      // module; the money screens read the scope and name it.
      'domain/storeScope.ts', 'domain/storeScope.test.ts',
      'components/StoreScopePicker.tsx', 'hooks/useReportScope.ts',
      'components/ReportsView.tsx', 'components/OwnerAnalytics.tsx',
      'components/Dashboard.tsx',
      // The paid-break cap test pins that the per-store wage split and company
      // payroll agree to the cent with a cap set, which means naming stores.
      'domain/paidBreakCap.test.ts',
      // The shift editor NAMES the two fields it must never touch (a shift
      // belongs to the store it started at, for its whole life) — it reads
      // neither, and `shiftEditPreview` spreads the entry so both survive.
      'domain/timeclock.ts', 'domain/shiftEdit.test.ts',
      // A recurring template carries the tag its generated expenses get.
      'domain/expenses.ts', 'domain/expenses.test.ts',
      'components/reportsStoreScope.test.tsx',
      // Stage 6: the Inventory grid shows ONE store's stock by default.
      //
      // It is on this list for its COMMENTS, which is worth saying out loud —
      // it reads no row's `locationId` itself. Every store question it asks
      // goes through `recordStore` / `inventoryAtStore`, and that is why
      // `hooks/useCheckout.ts` (the till's other-store warning) is NOT here
      // at all: it names no field either.
      // Stage 7: WRITING the field at creation. The stamp itself is one pure
      // function — this is the module whose job is already "assert the
      // authoritative fact onto a record, last, so a draft cannot override
      // it", and the store is that kind of fact. App.tsx (already on this
      // list) never assembles the field itself — it calls `stampStore` and
      // reads the result back only to put it in the audit entry, which is
      // what the per-path scan in domain/recordStore.stamp.test.ts checks.
      'domain/attribution.ts', 'domain/attribution.test.ts',
      'domain/recordStore.stamp.test.ts',
      // Stage 8: the Repairs and Drop-offs screens follow the active store.
      // Both go through `scopeRepairs` / `scopeDropOffs` and `recordStore`
      // for the Store column — neither assembles a `locationId` itself.
      // Stage 9: PC builds turned off at one store. The switch lives on the
      // Location, so the test that pins it names the field — `pcBuildsAt`
      // and `setPcBuilds` are the only readers, and `PcBuild` itself still
      // has no store, which that file also asserts.
      'domain/pcBuildsStore.test.ts',
      // A NAME COLLISION, NOT A READER. These say `locationId` about a
      // SHOPIFY location — the warehouse a stock count is filed against on
      // the website — which has nothing to do with which FTT store a record
      // belongs to. They are listed so this scan stays exhaustive; if one of
      // them ever starts reading an item's own store it must go through
      // `recordStore` like everything else on this list.
      'functions/src/shopifySync.ts', 'functions/src/shopifyPolicy.ts',
      'functions/src/shopifyPolicy.test.ts',
      'components/RepairsView.tsx', 'components/DropOffView.tsx',
      'components/repairsStoreScope.test.tsx', 'components/dropOffsStoreScope.test.tsx',
      'components/InventoryView.tsx', 'components/InventoryView.storeScope.test.tsx',
      'components/quickSaleOtherStore.test.tsx',
      // Stage 10: a drop-off fee is earned where the device was TAKEN IN, not
      // where the buyer settled up, and the cash a settlement moves between
      // the two tills is named rather than silently absorbed. Both read a
      // record's own store: `settlementFeeByStore` reads the DROP-OFF's, one
      // device at a time, and `settlementInterStoreMoves` compares it with
      // the settlement's. Neither writes one, and neither touches a drawer.
      'domain/dropoffs.ts', 'domain/interStore.ts', 'domain/interStore.test.ts',
    ];
    const hits = execSync(
      "grep -rln 'locationId' --include=*.ts --include=*.tsx . | grep -v node_modules || true",
      { cwd: join(__dirname, '..'), encoding: 'utf8' },
    ).trim().split('\n').filter(Boolean).map(f => f.replace(/^\.\//, ''));

    expect(hits.filter(f => !allowed.includes(f))).toEqual([]);
  });

  it('STAGE 5 FILTERS THE INPUTS — it never taught the reports what a store is', () => {
    // The load-bearing structural claim of the whole stage. `profitAndLoss`
    // and `computeAnalytics` take arrays and know nothing about locations;
    // stage 5 filters those arrays and calls them unchanged. That is what
    // makes "with no filter applied, every figure is identical" true by
    // construction rather than by a test that could go stale.
    //
    // If either of these ever needs a location, the per-store figures stop
    // being a view of the same books and start being a second computation —
    // so it has to be a deliberate, argued change, not a convenience.
    expect(code('domain/analytics.ts')).not.toMatch(/locationId/);
    // reports.ts reads a DRAWER's store (stage 2) and nothing else: no scope,
    // no company sentinel, no store filtering of revenue, payroll or expenses.
    const reports = code('domain/reports.ts');
    expect(reports).not.toMatch(/StoreScope|scopeProfitLossInput|COMPANY_LOCATION_ID/);
    // And the dependency runs one way: the filter imports nothing from them.
    expect(code('domain/storeScope.ts')).not.toMatch(/from '\.\/(reports|analytics)'/);
  });

  it('A RECORD WITH NO LOCATION STILL BEHAVES, everywhere that reads one', () => {
    // The backfill is run by the owner, after a backup, and may be part-done
    // for as long as they like. Nothing may require the field.
    const t = read('types.ts');
    expect(t).not.toMatch(/^\s*locationId:\s/m);
    // And the drawer's own resolution falls back rather than failing: a
    // bare-date record is the default store's (domain/drawerKey.ts).
    expect(code('domain/drawerKey.ts')).toMatch(/defaultLocationId \|\| ''/);
  });

  it('RECEIPTS STILL PRINT WHAT THEY PRINTED — settings.general drives them, unchanged', () => {
    // Deliberately not rewired in this stage.
    for (const f of ['services/salesReceipt.ts', 'services/repairPrint.ts']) {
      expect(code(f)).not.toMatch(/locationId|locationName|from '\.\.\/domain\/locations'/);
    }
    expect(code('services/salesReceipt.ts')).toMatch(/opts\.storeName \|\| 'FlipThatTech'/);
  });

  it('there is no deleteLocation, anywhere', () => {
    // The absence of a delete button is not the only thing enforcing it: there
    // is no function, and firestore.rules refuses it outright.
    expect(code('services/firestoreDb.ts')).not.toMatch(/deleteLocation/);
    const rules = read('firestore.rules');
    const block = /match \/locations\/\{id\} \{[\s\S]*?\n      \}/.exec(rules)?.[0] || '';
    expect(block).toBeTruthy();
    expect(block).toMatch(/allow delete: if false;/);
  });

  it('THE RULES GATE BY LOCATION FOR THE DRAWER, THE TIME CLOCK AND TRANSFERS, AND NOTHING ELSE', () => {
    // Stage 2 tightened the drawer, stage 3 a punch, stage 4 a transfer.
    // Tightening any OTHER collection by location mid-migration would lock
    // staff out of every record not yet backfilled — in particular the
    // `inventory` block is deliberately NOT gated by location, so the blocks
    // allowed to mention the field are checked rather than assumed.
    //
    // Comments are stripped first: the prose here quotes the very field name
    // being counted.
    const rules = readFileSync(join(__dirname, '..', 'firestore.rules'), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    const blocks = [...rules.matchAll(/match \/([A-Za-z_]+)\/\{[^}]*\} \{([\s\S]*?)\n      \}/g)];
    expect(blocks.length).toBeGreaterThan(10);
    // The drawer block names the field directly; the timeEntries block
    // delegates to two named helpers, so it is checked by its call sites
    // rather than by a substring.
    const gated = blocks.filter(b => /locationId/.test(b[2])).map(b => b[1]).sort();
    expect(gated).toEqual(['cashReconciliations']);
    // Stage 4's transfers block delegates to its own named helpers, like the
    // punch does — and the INVENTORY block is untouched, which is what keeps
    // a half-finished backfill from locking anybody out of their own stock.
    const transfersBlock = blocks.find(b => b[1] === 'transfers')!;
    expect(transfersBlock).toBeTruthy();
    expect(transfersBlock[2]).toMatch(/transferSendOk\(me\(\)\)/);
    expect(transfersBlock[2]).toMatch(/transferReceiveOk\(me\(\)\)/);
    // The inventory block is matched directly: the enclosing
    // `match /user_data/{ws}` swallows it in the block list above, so it has
    // to be pulled out by name rather than looked up there.
    const invBlock = /match \/inventory\/\{id\} \{([\s\S]*?)\n      \}/.exec(rules);
    expect(invBlock).toBeTruthy();
    expect(invBlock![1]).not.toMatch(/location/i);
    const punch = blocks.find(b => b[1] === 'timeEntries')!;
    expect(punch).toBeTruthy();
    expect(punch[2]).toMatch(/kioskPunchLocationOk\(me\(\)\)/);
    expect(punch[2]).toMatch(/selfPunchLocationOk\(me\(\)\)/);
    // And no other block delegates to them either.
    for (const b of blocks) {
      if (b[1] === 'timeEntries') continue;
      expect({ block: b[1], gated: /PunchLocationOk/.test(b[2]) }).toEqual({ block: b[1], gated: false });
    }
    // Outside those two blocks, the only mentions are their own helpers: the
    // drawer's key-agreement and till checks, and the punch's two location
    // checks. Strip those and the field does not appear in these rules at all.
    const outside = rules
      .replace(/match \/cashReconciliations\/\{[^}]*\} \{[\s\S]*?\n      \}/, '')
      .replace(/match \/timeEntries\/\{[^}]*\} \{[\s\S]*?\n      \}/, '')
      .replace(/function drawerKeyAgrees\(id\) \{[\s\S]*?\n      \}/, '')
      .replace(/function tillAllowed\(prof, loc\) \{[\s\S]*?\n      \}/, '')
      .replace(/function kioskStoreOf\(prof\) \{[^}]*\}/, '')
      .replace(/function kioskPunchLocationOk\(prof\) \{[\s\S]*?\n    \}/, '')
      .replace(/function selfPunchLocationOk\(prof\) \{[\s\S]*?\n    \}/, '')
      .replace(/function actsAtStore\(prof, loc\) \{[\s\S]*?\n      \}/, '')
      .replace(/function transferSendOk\(prof\) \{[\s\S]*?\n      \}/, '')
      .replace(/function transferReceiveOk\(prof\) \{[\s\S]*?\n      \}/, '')
      .replace(/function transferCancelOk\(prof\) \{[\s\S]*?\n      \}/, '')
      .replace(/function kioskEntryKeys\(\) \{[^}]*\}/, '')
      .replace(/function timeEntrySelfKeys\(\) \{[^}]*\}/, '')
      .match(/locationId/g) || [];
    expect(outside).toEqual([]);
  });

  it('locations read to every member and write to the owner only', () => {
    const rules = readFileSync(join(__dirname, '..', 'firestore.rules'), 'utf8');
    const block = /match \/locations\/\{id\} \{[\s\S]*?\n      \}/.exec(rules)![0];
    expect(block).toMatch(/allow read: if activeMemberOf\(ws\);/);
    expect(block).toMatch(/allow create, update: if isOwnerOf\(ws\);/);
  });
});
