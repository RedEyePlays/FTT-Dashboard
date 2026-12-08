import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { InventoryItem } from '../types';
import { stampStore } from './attribution';
import { recordStore } from './storeScope';
import { applySend, applyReceive, applyCancel } from './transfers';

/**
 * EVERY CREATION PATH STAMPS THE STORE — ASSERTED PER PATH.
 *
 * `Repair`, `DropOff` and `InventoryItem` have carried a `locationId` since
 * stage 1 and nothing wrote it, so everything read as the default store. The
 * stamp itself is six lines (domain/attribution.ts) and is unit-tested in
 * attribution.test.ts. The hard part is COVERAGE: this is a list where one
 * missed entry point looks exactly like success, because the other eight
 * paths work and the ninth quietly keeps producing unattributed records.
 *
 * The compiler cannot see a missing `stampStore(` — nothing is required — so
 * this file reads App.tsx and checks each write site, the same way
 * domain/locations.test.ts pins who may read a record's store. A NEW creation
 * path fails the inventory test below until somebody decides about it.
 */

const APP = readFileSync(join(__dirname, '..', 'App.tsx'), 'utf8');

/** One handler's body, from its declaration to the next top-level `const`. */
const handler = (name: string): string => {
  const start = APP.indexOf(`const ${name} = `);
  expect(start, `no handler named ${name}`).toBeGreaterThan(-1);
  const next = APP.indexOf('\n  const ', start + 10);
  return APP.slice(start, next === -1 ? APP.length : next);
};

/** Does this handler stamp the store, and does it name the ACTIVE store? */
const stamps = (name: string): boolean => /stampStore\([^;]*activeLocationId/.test(handler(name));

/* ===================================================================== *
 * 1. PER PATH, BY NAME
 * ===================================================================== */

describe('each inventory creation path stamps the active store', () => {
  // The two save funnels. Both are also the EDIT path for their screens,
  // which is why each is checked for the isNew guard further down.
  it('the grid’s Add/Edit form (handleSaveInventoryItem)', () => {
    expect(stamps('handleSaveInventoryItem')).toBe(true);
  });

  it('the bulk entry form and PC Builds’ finish-to-stock (handleSaveItem)', () => {
    // DataEntryForm and both PcBuildsView call sites share this funnel.
    expect(stamps('handleSaveItem')).toBe(true);
  });

  it('Quick Purchase (handleQuickPurchase)', () => {
    expect(stamps('handleQuickPurchase')).toBe(true);
    // Always a new device, so it needs no isNew guard — assert the shape so
    // a later "tidy-up" that adds one is a deliberate change.
    expect(handler('handleQuickPurchase')).toMatch(/stampStore\(buildQuickPurchaseItem\(/);
  });

  it('the bulk entry modal’s straight-through import (handleBulkImport)', () => {
    // A SECOND funnel — the modal does not go through handleSaveItem, which
    // is precisely the kind of path that gets missed.
    expect(stamps('handleBulkImport')).toBe(true);
  });

  it('a custom sale line ticked “add to inventory” (handleSellCart)', () => {
    // Not in the brief's list and a real creation path all the same.
    expect(handler('handleSellCart')).toMatch(/stampStore\(withSku, activeLocationId\)/);
  });

  it('THE DEVICE A FINISHED PC BUILD BECOMES (handleFinishBuild)', () => {
    // A ninth path, named nowhere in the brief and funnelled through nothing
    // else: finishing a build mints its own device. It stamps the INVENTORY
    // ITEM; `PcBuild` still has no locationId and is not given one here.
    expect(stamps('handleFinishBuild')).toBe(true);
    expect(handler('handleFinishBuild')).toMatch(/const device: InventoryItem = stampStore\(/);
    expect(handler('handleFinishBuild')).not.toContain('locationId: activeLocationId');
  });

  it('the device auto-created from a repair ticket (the candidate)', () => {
    const body = handler('handleSaveRepair');
    expect(body).toMatch(/stampStore\(autoInventoryCandidate\(/);
  });
});

describe('repairs, drop-offs and settlements too', () => {
  it('a repair ticket', () => {
    expect(stamps('handleSaveRepair')).toBe(true);
    expect(handler('handleSaveRepair')).toMatch(/isNew \? stampStore\(\{ \.\.\.repair \}, activeLocationId\)/);
  });

  it('a drop-off', () => {
    expect(stamps('saveDropOffs')).toBe(true);
  });

  it('a settlement', () => {
    expect(stamps('handleSettleDeviceBuyer')).toBe(true);
  });
});

/* ===================================================================== *
 * 2. NO BACKFILL — the edit paths must not assert today's shop
 * ===================================================================== */

describe('an EDIT never writes a store onto a historical record', () => {
  /**
   * `stampStore` already refuses to overwrite an existing id, but every
   * record written before stage 7 has NO id — so on those, the stamp alone
   * would happily fill in today's shop the first time somebody opened an old
   * device to fix a typo. That is the backfill this change refuses: thousands
   * of writes asserting something nobody verified, and the end of the
   * distinction between known-Brampton and assumed-Brampton.
   *
   * So each edit-capable funnel gates the stamp on `isNew`.
   */
  for (const name of ['handleSaveItem', 'handleSaveInventoryItem', 'handleSaveRepair']) {
    it(`${name} gates the stamp on isNew`, () => {
      expect(handler(name)).toMatch(/isNew \? stampStore\(/);
    });
  }

  it('the drop-off list save stamps only rows absent from the previous list', () => {
    expect(handler('saveDropOffs')).toMatch(/before \? raw : stampStore\(raw, activeLocationId\)/);
  });

  it('AND NO RESTORE PATH IS STAMPED — a backup carries its own history', () => {
    // syncArray/mergeById writes replay documents as they were. Stamping
    // there would rewrite the past on every restore.
    const restores = APP.split('\n').filter(l => /syncArray\(uid, '(dropOffs|settlements|repairs|inventory)'/.test(l));
    expect(restores.length).toBeGreaterThan(4);
    expect(restores.filter(l => l.includes('stampStore'))).toEqual([]);
  });

  it('and the per-field inline edit is not stamped either', () => {
    expect(handler('handleUpdateItem')).not.toContain('stampStore');
    expect(handler('handleUpdateRow')).not.toContain('stampStore');
  });
});

/* ===================================================================== *
 * 3. THE WHOLE LIST OF WRITES, so a NEW path cannot slip in unreviewed
 * ===================================================================== */

describe('every write of these four collections has been accounted for', () => {
  /**
   * Each line that writes one of the four collections, with a one-word
   * verdict. A new creation path adds a line this list does not contain and
   * fails here — which is the only guard that catches a path nobody thought
   * to write a test for.
   */
  /**
   * Every `saveItem` / `saveItemSettled` call in App.tsx that writes one of
   * the four collections, read with a paren balancer so a nested
   * `collectionFor(x)` or an inline object does not cut the call short.
   */
  const writes = (): string[] => {
    const out: string[] = [];
    const re = /save(?:Item|ItemSettled)\(uid, /g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(APP))) {
      let depth = 0;
      let i = m.index + m[0].indexOf('(');
      for (; i < APP.length; i++) {
        if (APP[i] === '(') depth++;
        else if (APP[i] === ')') { depth--; if (depth === 0) break; }
      }
      const call = APP.slice(m.index, i + 1).replace(/\s+/g, ' ').trim();
      // The four collections this change is about. `collectionFor(x)` resolves
      // to 'inventory' or 'accessories' at run time, so it counts.
      if (/uid, ('inventory'|'repairs'|'dropOffs'|'settlements'|collectionFor)/.test(call)) out.push(call);
    }
    return [...new Set(out)];
  };

  /** Writes that CREATE, and therefore must carry the stamp. */
  const CREATES = [
    // The stamp landed on `item` / `device` / `next` a few lines above each
    // of these — pinned by name in section 1 and by the funnel test below.
    "saveItemSettled(uid, collectionFor(item), item)",
    "saveItemSettled(uid, 'inventory', item)",                     // Quick Purchase
    "saveItemSettled(uid, 'inventory', device)",                   // finished PC build
    "saveItem(uid, collectionFor(it), stampStore(it, activeLocationId))",
    "saveItem(uid, collectionFor(withSku), stampStore(withSku, activeLocationId))",
    "saveItem(uid, 'repairs', next)",                              // handleSaveRepair
  ];
  /** Writes that must NOT stamp: a patch, an edit, or a replay. */
  const NOT_CREATES = [
    "saveItem(uid, 'repairs', { ...r, ...stamp })",
    "saveItem(uid, 'repairs', done)",
    "saveItem(uid, 'repairs', { ...r, customerId: pid, customerPhone: plan.customer.phone, customerEmail: plan.customer.email })",
    "saveItem(uid, collectionFor(target), next)",
    "saveItem(uid, collectionFor(updatedItem), updatedItem)",
    "saveItem(uid, collectionFor(next), next)",
    "saveItem(uid, 'inventory', { ...item, ...itemPatch })",
    "saveItem(uid, 'inventory', { ...item, ...itemPatch, flaggedForReview: true })",
    "saveItem(uid, 'inventory', { ...invItem, ...techItemPatch })",
    "saveItem(uid, 'inventory', { ...invItem, deviceStatus: flag.deviceStatus })",
    "saveItem(uid, 'inventory', { ...linkedItem, ...itemPatch })",
    "saveItem(uid, 'inventory', { ...result.item, deviceStatus: flag.deviceStatus, sourceTicketId: next.id })",
    "saveItem(uid, 'inventory', { ...result.item, sourceTicketId: next.id })",
  ];

  it('the list is exhaustive — a NEW path fails this test', () => {
    const known = new Set([...CREATES, ...NOT_CREATES]);
    expect(writes().filter(c => !known.has(c))).toEqual([]);
  });

  it('every write on the list is really in App.tsx', () => {
    // A list with a stale entry would hide a path that had been renamed.
    const found = new Set(writes());
    expect([...CREATES, ...NOT_CREATES].filter(c => !found.has(c))).toEqual([]);
  });

  it('and the scan really does see these calls', () => {
    // A guard that matches nothing passes for the wrong reason.
    expect(writes().length).toBe(CREATES.length + NOT_CREATES.length);
  });

  it('EVERY CREATE WRITING A BARE IDENTIFIER HAS A STAMPED BINDING', () => {
    // Four of the creates pass a plain variable — `item`, `device`, `next` —
    // so the write itself says nothing about the stamp. This is the general
    // guard the per-path tests above specialise: wherever one of those names
    // is bound in App.tsx for a create, a `stampStore(` is on the right-hand
    // side. Without it, dropping a stamp leaves the write looking identical.
    const bindings = [
      /const item = isNew \? stampStore\(applyDirectSale\(raw\), activeLocationId\)/g,
      /const item = stampStore\(buildQuickPurchaseItem\(/g,
      /const device: InventoryItem = stampStore\(/g,
      /let next: Repair = isNew \? stampStore\(\{ \.\.\.repair \}, activeLocationId\)/g,
    ];
    const counts = bindings.map(re => (APP.match(re) || []).length);
    // Two funnels share the first shape; the other three appear once each.
    expect(counts).toEqual([2, 1, 1, 1]);
  });

  it('the two funnels’ own `item` is the stamped one', () => {
    // `saveItemSettled(uid, collectionFor(item), item)` is in the CREATES
    // list but says nothing on its own — `item` is where the stamp landed.
    for (const name of ['handleSaveItem', 'handleSaveInventoryItem']) {
      expect(handler(name)).toMatch(/const item = isNew \? stampStore\(applyDirectSale\(raw\), activeLocationId\)/);
    }
  });
});

/* ===================================================================== *
 * 4. SELECTION IS NOT CREATION
 * ===================================================================== */

describe('Scan adds and Paste list create nothing, so they stamp nothing', () => {
  /**
   * The brief lists both as paths needing a stamp. They do not create: each
   * resolves identifiers against existing inventory and adds the matching
   * IDS TO THE SELECTION. Asserted rather than claimed, because "we checked
   * and there was nothing to do" is exactly the sentence a missed path hides
   * behind.
   */
  const INV = readFileSync(join(__dirname, '..', 'components', 'InventoryView.tsx'), 'utf8');

  it('both go through resolveBatch into addToBatch, and no further', () => {
    expect(INV).toMatch(/const r = resolveBatch\(inventory, v\);\s*\n\s*addToBatch\(batchIds\(r\)\)/);
    expect(INV).toMatch(/setBatchResolved\(resolveBatch\(inventory, batchText\)\)/);
  });

  it('addToBatch only touches the selection', () => {
    const body = INV.slice(INV.indexOf('const addToBatch'), INV.indexOf('const addToBatch') + 600);
    expect(body).toContain('setSelected');
    expect(body).not.toContain('onSave');
    expect(body).not.toContain('saveItem');
  });

  it('and the grid itself writes no new record of its own', () => {
    // Everything it saves goes out through the `onSave` prop, which is the
    // stamped funnel in App.
    expect(INV).not.toContain('stampStore');
  });
});

/* ===================================================================== *
 * 5. TRANSFERS STILL WIN, AND HISTORY STILL READS AS THE DEFAULT
 * ===================================================================== */

describe('the stamp does not disturb a transfer', () => {
  const item = { id: 'd1', kind: 'device', locationId: 'loc-bram' } as InventoryItem;

  it('a received device keeps the DESTINATION’s id, not the one it was born with', () => {
    const sent = applySend(item, 'tr1');
    const received = applyReceive(sent, 'loc-miss');
    expect(received.locationId).toBe('loc-miss');
    // And a creation stamp run over it afterwards cannot drag it back.
    expect(stampStore(received, 'loc-bram').locationId).toBe('loc-miss');
  });

  it('a sent device is still the sender’s until the other end confirms', () => {
    expect(applySend(item, 'tr1').locationId).toBe('loc-bram');
    expect(applyCancel(applySend(item, 'tr1')).locationId).toBe('loc-bram');
  });
});

describe('records with no store still read as the default store', () => {
  it('recordStore is untouched and still does the falling back', () => {
    expect(recordStore({ } as InventoryItem, 'loc-bram')).toBe('loc-bram');
    expect(recordStore({ locationId: 'loc-miss' } as InventoryItem, 'loc-bram')).toBe('loc-miss');
  });

  it('so a pre-stage-7 record is unchanged by this PR, in the data and on screen', () => {
    const historical = { id: 'old', kind: 'device' } as InventoryItem;
    // Nothing writes to it…
    expect(stampStore(historical, '')).toBe(historical);
    // …and it reads exactly as it did before.
    expect(recordStore(historical, 'loc-bram')).toBe('loc-bram');
  });
});

/* ===================================================================== *
 * 6. THE AUDIT ENTRY NAMES THE STORE
 *
 * The clock-in path audits the store it filed against, so a wrong store is
 * traceable rather than arguable. These follow it. Without them a
 * misattribution is only recoverable by guessing who was standing where.
 * ===================================================================== */

describe('a created record’s audit entry carries the store', () => {
  it('a repair creation names the store it was filed against', () => {
    expect(handler('handleSaveRepair')).toMatch(
      /audit\('repair\.create'[\s\S]*?locationId: next\.locationId/,
    );
  });

  it('a settlement names the till that collected it', () => {
    expect(handler('handleSettleDeviceBuyer')).toMatch(
      /audit\('dropoff\.settle'[\s\S]*?locationId: attributed\.locationId/,
    );
  });

  it('the drop-off save names the stores the NEW rows were filed against', () => {
    const body = handler('saveDropOffs');
    expect(body).toMatch(/const createdStores = stamped/);
    expect(body).toMatch(/audit\('dropoff\.edit'[\s\S]*?createdStores/);
  });

  it('and an inventory add carries it because it audits the whole item', () => {
    // `audit('inventory.add', …, item)` passes the stamped record itself, so
    // the store rides along — asserted so a later narrowing of that payload
    // to a few fields does not silently drop it.
    for (const name of ['handleSaveItem', 'handleSaveInventoryItem', 'handleQuickPurchase']) {
      expect(handler(name)).toMatch(/audit\('inventory\.add',[^;]*, item\)/);
    }
  });

  it('the clock-in path this follows is unchanged', () => {
    expect(handler('handleClockIn')).toMatch(
      /audit\('timeclock\.clock_in'[\s\S]*?locationId, locationSource: 'self_selected'/,
    );
  });
});
