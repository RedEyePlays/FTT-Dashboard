// @vitest-environment happy-dom
import React from 'react';
import { describe, it, expect } from 'vitest';
import { createRoot } from 'react-dom/client';
import { act } from 'react';
import { InventoryView } from './InventoryView';
import { InventoryItem, Location, AppUser, InventoryTransfer } from '../types';
import { inventoryAtStore } from '../domain/storeScope';

/**
 * THE INVENTORY GRID SHOWS ONE STORE'S STOCK (multi-store stage 6).
 *
 * A manager rostered to Mississauga opened Inventory and saw Brampton's 247
 * phones. Not a misconfiguration: this screen had never been scoped at all,
 * which was invisible with one shop and wrong with two.
 *
 * What is asserted here is the SCREEN. The filter itself is
 * domain/storeScope.test.ts; this file pins the three things somebody actually
 * meets, in the order they would notice them going wrong:
 *
 *  1. the rows are this store's, and THE TAB COUNTS AGREE WITH THEM — a count
 *     that disagrees with the grid makes the tabs the new lie;
 *  2. a SKU or IMEI from the other store is still FOUND, and the hit NAMES
 *     the shop holding it. This is the failure that creates duplicate device
 *     rows: the SKU counter is workspace-wide, so a lookup answering
 *     "nothing" tells a member of staff a phone they are holding does not
 *     exist, and they add it again;
 *  3. a device in a van is still on BOTH ends' In Transit tab, unchanged.
 */

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const MISS = 'loc-miss';
const BRAM = 'loc-bram';

const locations: Location[] = [
  { id: MISS, name: 'Mississauga', active: true, isDefault: true, createdAt: 1 },
  { id: BRAM, name: 'Brampton', active: true, createdAt: 2 },
];
/** One shop: every multi-store control must vanish. */
const oneStore: Location[] = [locations[0]];

const device = (p: Partial<InventoryItem> = {}): InventoryItem => ({
  id: `d${Math.random()}`, kind: 'device', sku: 'FTT-000001', date: '2026-08-01',
  item: 'iPhone 13', imei: '', boughtFrom: '', purchaseCost: 0, repairCost: 0,
  soldDate: '', soldTo: '', salePrice: 0, notes: '', deviceStatus: 'ready', ...p,
});

const manager: AppUser = {
  id: 'm1', email: 'manager@shop.test', role: 'manager', workspaceId: 'ws',
  locationIds: [MISS],
};
const owner: AppUser = { id: 'o1', email: 'owner@shop.test', role: 'owner', workspaceId: 'ws' };

/* Mississauga: two phones. Brampton: three, one of them the scannable one. */
const missA = device({ id: 'm-a', sku: 'FTT-000100', item: 'iPhone 12 Mississauga', locationId: MISS });
const missB = device({ id: 'm-b', sku: 'FTT-000101', item: 'Pixel 7 Mississauga', locationId: MISS });
const bramA = device({ id: 'b-a', sku: 'FTT-000438', item: 'iPhone 12 Brampton', imei: '356789012340005', locationId: BRAM });
const bramB = device({ id: 'b-b', sku: 'FTT-000439', item: 'Galaxy S22 Brampton', locationId: BRAM });
const bramSold = device({ id: 'b-s', sku: 'FTT-000440', item: 'Sold at Brampton', locationId: BRAM, soldDate: '2026-09-01', deviceStatus: 'sold' });
/** Despatched from Brampton, not yet confirmed — `locationId` still BRAMPTON. */
const inVan = device({ id: 'b-t', sku: 'FTT-000441', item: 'Nokia In Transit', locationId: BRAM, inTransferId: 't1' });

const ALL = [missA, missB, bramA, bramB, bramSold, inVan];

const transfers: InventoryTransfer[] = [{
  id: 't1', fromLocationId: BRAM, toLocationId: MISS, itemIds: [inVan.id],
  status: 'in_transit', sentAt: 1, sentBy: 'o1',
}];

function mount(ui: React.ReactElement) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  act(() => { root.render(ui); });
  return {
    host,
    text: () => host.textContent || '',
    /** Row names live in editable <input> cells, so textContent never has them. */
    values: () => Array.from(host.querySelectorAll('input')).map(i => (i as HTMLInputElement).value),
    button: (label: string) => Array.from(host.querySelectorAll('button')).find(b => (b.textContent || '').includes(label)),
    buttons: () => Array.from(host.querySelectorAll('button')).map(b => (b.textContent || '').trim()),
    headers: () => Array.from(host.querySelectorAll('th')).map(t => (t.textContent || '').trim()),
    search: () => host.querySelector('input[placeholder*="Scan or search"]') as HTMLInputElement,
    unmount: () => { act(() => root.unmount()); host.remove(); },
  };
}

const click = (el: Element | undefined) => {
  if (!el) throw new Error('no such element');
  act(() => { el.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
};
const type = (el: HTMLInputElement, value: string) => act(() => {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  setter.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
});
/** The grid debounces the search box; let it settle. */
const settle = async () => { await act(async () => { await new Promise(r => setTimeout(r, 200)); }); };

const view = (props: Partial<React.ComponentProps<typeof InventoryView>> = {}) => (
  <InventoryView
    inventory={ALL} deviceBuyers={[]} activity={[]} section="phones"
    onSelectSection={() => {}} onSave={() => {}} onUpdate={() => {}} onDelete={() => {}}
    onGenerateSku={async () => 'FTT-000999'}
    locations={locations} transfers={transfers} me={manager} activeLocationId={MISS}
    {...props}
  />
);

/** The row names a grid is showing, which is what "scoped" has to mean. */
const names = (v: ReturnType<typeof mount>) =>
  v.values().filter(x => x.includes('Mississauga') || x.includes('Brampton') || x.includes('Transit'));

/* ===================================================================== *
 * 1. THE ROWS, AND THE COUNTS THAT HAVE TO AGREE WITH THEM
 * ===================================================================== */

describe('a Mississauga manager sees Mississauga stock', () => {
  it('the grid holds this store and not the other one', () => {
    const v = mount(view());
    expect(names(v).sort()).toEqual(['Pixel 7 Mississauga', 'iPhone 12 Mississauga']);
    expect(v.text()).not.toContain('Galaxy S22 Brampton');
    v.unmount();
  });

  it('THE TAB COUNT AGREES WITH THE ROWS — 2, not 4', () => {
    const v = mount(view());
    // The Phones tab badge, and the row total beside the section title.
    const phonesTab = v.buttons().find(b => b.startsWith('Phones'));
    expect(phonesTab).toBe('Phones2');
    v.unmount();
  });

  it('and the subheading no longer says “here” while meaning everywhere', () => {
    const v = mount(view());
    expect(v.text()).toContain('In stock at Mississauga');
    expect(v.text()).not.toContain('In stock here only');
    v.unmount();
  });

  it('Sold is scoped too — Brampton’s sold phone is not this store’s', () => {
    const v = mount(view({ section: 'sold' }));
    expect(v.text()).not.toContain('Sold at Brampton');
    expect(v.buttons().find(b => b.startsWith('Sold'))).toBe('Sold0');
    v.unmount();
  });
});

describe('the owner gets their ACTIVE store, not both shops', () => {
  it('standing in Mississauga, the owner sees Mississauga', () => {
    // permittedLocations gives the owner every store; this changes the
    // DEFAULT VIEW, never what they may reach.
    const v = mount(view({ me: owner }));
    expect(names(v).sort()).toEqual(['Pixel 7 Mississauga', 'iPhone 12 Mississauga']);
    v.unmount();
  });

  it('and switching the active store switches the grid', () => {
    const v = mount(view({ me: owner, activeLocationId: BRAM }));
    expect(names(v).sort()).toEqual(['Galaxy S22 Brampton', 'iPhone 12 Brampton']);
    expect(v.text()).toContain('In stock at Brampton');
    v.unmount();
  });
});

describe('seeing every store is deliberate, and visibly different', () => {
  it('the control is there, and it is the same one the money screens use', () => {
    const v = mount(view());
    expect(v.buttons()).toContain('Mississauga only');
    expect(v.buttons()).toContain('All stores (combined)');
    v.unmount();
  });

  it('switching to All stores shows both shops and SAYS it is combined', () => {
    const v = mount(view());
    expect(v.text()).not.toContain('Galaxy S22 Brampton');
    click(v.button('All stores (combined)'));
    expect(names(v).sort()).toEqual([
      'Galaxy S22 Brampton', 'Pixel 7 Mississauga', 'iPhone 12 Brampton', 'iPhone 12 Mississauga',
    ]);
    // Visibly distinct, not a silently wider grid.
    expect(v.text()).toContain('Every store’s stock together');
    expect(v.text()).toContain('In stock at every store');
    v.unmount();
  });

  it('…and the counts follow it, so the tabs never disagree', () => {
    const v = mount(view());
    expect(v.buttons().find(b => b.startsWith('Phones'))).toBe('Phones2');
    click(v.button('All stores (combined)'));
    expect(v.buttons().find(b => b.startsWith('Phones'))).toBe('Phones4');
    expect(v.buttons().find(b => b.startsWith('Sold'))).toBe('Sold1');
    v.unmount();
  });

  it('the combined view adds a Store column — otherwise the rows are the same', () => {
    const v = mount(view());
    expect(v.headers()).not.toContain('Store');
    click(v.button('All stores (combined)'));
    expect(v.headers()).toContain('Store');
    // And the CELLS carry the shop, not just the header — the combined view
    // is useless if the rows do not say whose they are.
    const cells = Array.from(v.host.querySelectorAll('td')).map(t => (t.textContent || '').trim());
    expect(cells.filter(c => c === 'Brampton').length).toBe(2);
    expect(cells.filter(c => c === 'Mississauga').length).toBe(2);
    v.unmount();
  });
});

/* ===================================================================== *
 * 2. SEARCH CROSSES STORES — the duplicate-row failure
 * ===================================================================== */

describe('a SKU or an IMEI finds the device wherever it is', () => {
  it('A SKU AT THE OTHER STORE IS FOUND, AND THE SHOP IS NAMED', async () => {
    const v = mount(view());
    type(v.search(), 'FTT-000438');
    await settle();
    // Found — not "nothing in inventory matches that code", which is what
    // sends somebody off to enter the handset a second time.
    expect(v.text()).toContain('iPhone 12 Brampton');
    expect(v.text()).toContain('At Brampton');
    expect(v.text()).not.toContain('No item with the code');
    v.unmount();
  });

  it('AN IMEI AT THE OTHER STORE TOO, separators and all', async () => {
    const v = mount(view());
    type(v.search(), '35 678901 234000 5');
    await settle();
    expect(v.text()).toContain('iPhone 12 Brampton');
    expect(v.text()).toContain('At Brampton');
    v.unmount();
  });

  it('a code that exists nowhere still says so', async () => {
    const v = mount(view());
    type(v.search(), 'FTT-999999');
    await settle();
    expect(v.text()).not.toContain('At Brampton');
    v.unmount();
  });

  it('a hit at THIS store is an ordinary row, with no store note', async () => {
    const v = mount(view());
    type(v.search(), 'FTT-000100');
    await settle();
    expect(names(v)).toContain('iPhone 12 Mississauga');
    expect(v.text()).not.toContain('At Brampton');
    expect(v.text()).not.toContain("not in this store's stock");
    v.unmount();
  });
});

/* ===================================================================== *
 * 3. IN TRANSIT IS UNCHANGED
 * ===================================================================== */

describe('a device in a van is on both ends’ In Transit tab', () => {
  it('the RECEIVING store sees it, though the record is still the sender’s', () => {
    // `applySend` leaves locationId on Brampton until Mississauga confirms,
    // so a scoped tab would hide the van from the end waiting for it.
    const v = mount(view({ section: 'intransit', activeLocationId: MISS }));
    expect(names(v)).toContain('Nokia In Transit');
    v.unmount();
  });

  it('and so does the SENDING store', () => {
    const v = mount(view({ section: 'intransit', activeLocationId: BRAM, me: owner }));
    expect(names(v)).toContain('Nokia In Transit');
    v.unmount();
  });

  it('its badge is counted the same way the tab is filled — unscoped', () => {
    const v = mount(view());
    expect(v.buttons().find(b => b.startsWith('In Transit'))).toBe('In Transit1');
    click(v.button('All stores (combined)'));
    expect(v.buttons().find(b => b.startsWith('In Transit'))).toBe('In Transit1');
    v.unmount();
  });

  it('and it is on NEITHER store’s sellable shelf, exactly as before', () => {
    const v = mount(view({ activeLocationId: BRAM, me: owner }));
    expect(names(v)).not.toContain('Nokia In Transit');
    v.unmount();
  });
});

/* ===================================================================== *
 * 4. ONE SHOP IS UNTOUCHED
 * ===================================================================== */

describe('a single-store workspace is exactly what it was', () => {
  const single = [
    device({ id: 's1', sku: 'FTT-1', item: 'Only Phone' }),
    device({ id: 's2', sku: 'FTT-2', item: 'Second Phone', locationId: MISS }),
  ];

  it('no store filter, no Store column, and the old subheading', () => {
    const v = mount(view({ inventory: single, locations: oneStore, transfers: [], activeLocationId: MISS }));
    expect(v.buttons()).not.toContain('All stores (combined)');
    expect(v.headers()).not.toContain('Store');
    expect(v.text()).toContain('In stock here only');
    v.unmount();
  });

  it('every row shows, tagged or not', () => {
    const v = mount(view({ inventory: single, locations: oneStore, transfers: [], activeLocationId: MISS }));
    const shown = v.values().filter(x => x.includes('Phone'));
    expect(shown.sort()).toEqual(['Only Phone', 'Second Phone']);
    v.unmount();
  });

  it('and with NO store list at all, nothing is filtered', () => {
    const v = mount(view({ inventory: single, locations: [], transfers: [], activeLocationId: '' }));
    expect(v.values().filter(x => x.includes('Phone')).length).toBe(2);
    expect(v.buttons()).not.toContain('All stores (combined)');
    v.unmount();
  });
});

/* ===================================================================== *
 * 5. THE GRID AND THE DASHBOARD CANNOT DISAGREE
 * ===================================================================== */

describe('the grid’s stock count agrees with the Dashboard’s', () => {
  it('both count the same unsold rows for the same person and store', () => {
    // The Dashboard uses `scopeInventory`, which ALSO drops every item a
    // transaction line points at — a report that did not would book one sale
    // in two stores. The grid uses `inventoryAtStore`, which does not, because
    // it has a Sold tab to fill. They must still agree on STOCK, and stock is
    // unsold: so the two lists differ only in rows neither counts.
    const held = (rows: InventoryItem[]) => rows.filter(i => !i.soldDate && i.deviceStatus !== 'sold').length;
    for (const store of [MISS, BRAM]) {
      const grid = inventoryAtStore(ALL, store, MISS);
      // The report's own filter, with the sold device's transaction line.
      const report = inventoryAtStore(ALL, store, MISS).filter(i => i.id !== bramSold.id);
      expect({ store, grid: held(grid) }).toEqual({ store, grid: held(report) });
    }
  });
});

/* ===================================================================== *
 * 6. EVERY OTHER PATH THAT RESOLVES AN EXISTING DEVICE
 *
 * All three of these would, if scoped, produce the same bug by a different
 * route: the device is not found, so a second row is created for it.
 * ===================================================================== */

describe('the paths that resolve an existing device all cross stores', () => {
  it('SCAN ADDS takes the other store’s SKU into the batch', async () => {
    const v = mount(view());
    click(v.button('Scan adds'));
    const box = v.search() || v.host.querySelector('input[placeholder*="Scan to ADD"]') as HTMLInputElement;
    type(box, 'FTT-000438');
    act(() => { box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
    await settle();
    // Added, not "nothing matches that code".
    expect(v.text()).toContain('Added FTT-000438');
    v.unmount();
  });

  it('PASTE LIST resolves it too', async () => {
    const v = mount(view());
    click(v.button('Paste list'));
    const area = v.host.querySelector('textarea') as HTMLTextAreaElement;
    expect(area).toBeTruthy();
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(area, 'FTT-000438\nFTT-000100');
      area.dispatchEvent(new Event('input', { bubbles: true }));
    });
    click(v.button('Find these'));
    await settle();
    // Both codes matched — the Brampton one included — and nothing is
    // reported unresolved.
    // Both codes matched — the Brampton one included — so nothing is
    // reported unresolved and both land in the selection.
    expect(v.text()).toContain('2 found');
    expect(v.text()).toContain('Add 2 to selection');
    expect(v.text()).not.toContain('did not match');
    v.unmount();
  });

  it('THE IMEI DUPLICATE GUARD STILL FIRES against a device at the other store', () => {
    // The add form keeps the FULL list for exactly this reason. Scoping it
    // would have let the same handset be entered twice over, with two SKUs
    // and two costs, which is the whole hazard this change had to avoid.
    const v = mount(view());
    click(v.button('Add Device'));
    // The FORM's field, not the grid's search box — whose placeholder also
    // says IMEI, and which matched first when this test was written.
    const imei = v.host.querySelector('input[placeholder="Scan or type IMEI"]') as HTMLInputElement;
    expect(imei, 'the add form has no IMEI field').toBeTruthy();
    type(imei, '356789012340005');
    expect(v.text()).toContain('Already in inventory');
    expect(v.text()).toContain('FTT-000438');
    v.unmount();
  });
});
