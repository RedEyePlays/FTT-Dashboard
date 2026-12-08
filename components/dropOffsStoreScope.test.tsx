// @vitest-environment happy-dom
import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { createRoot } from 'react-dom/client';
import { act } from 'react';
import { DropOffView } from './DropOffView';
import { DeviceBuyer, DropOff, Location, Settlement } from '../types';
import { scopeDropOffs, scopeSettlements, recordStore } from '../domain/storeScope';
import { settlementInvoiceHtml } from '../services/settlementInvoice';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * THE DROP-OFFS SCREEN FOLLOWS THE ACTIVE STORE (multi-store stage 8).
 *
 * Two of its four tabs scope and two deliberately do not, and the reasons are
 * different enough that each is pinned here rather than left to the comments:
 *
 *   • DROP-OFFS and HISTORY answer "what did we take in", so they scope.
 *   • DEVICE BUYERS is a balance owed to THE COMPANY. A scoped balance is a
 *     figure you would chase somebody for and be wrong about.
 *   • SATURDAY SETTLEMENT groups a week that may cover both shops by design
 *     (stage 7 stamps a settlement with the till that collected it for
 *     exactly that reason), so scoping it would make a mixed week
 *     unsettleable.
 *
 * AND THE WRITES. `onDropOffsChange` lands in `syncArray`, which reconciles
 * the collection to EXACTLY the array it is handed — so a scoped array would
 * DELETE the other store's drop-offs, silently and with no undo. That is the
 * most dangerous thing in this change and it has its own section below.
 */

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const MISS = 'loc-miss';
const BRAM = 'loc-bram';
const locations: Location[] = [
  { id: BRAM, name: 'Brampton', active: true, isDefault: true, createdAt: 1 },
  { id: MISS, name: 'Mississauga', active: true, createdAt: 2 },
];
const oneStore: Location[] = [locations[0]];

const buyers: DeviceBuyer[] = [{ id: 'b1', name: 'Rashid', phone: '', notes: '' }];

const drop = (p: Partial<DropOff> = {}): DropOff => ({
  id: `d${Math.random()}`, buyerId: 'b1', item: 'iPhone 11', imei: '',
  dateDropped: '2026-11-20', purchasePrice: 200, dropOffFee: 20,
  paidBy: 'store', status: 'accepted', notes: '', sellerName: '', sellerContact: '', ...p,
});

const missA = drop({ id: 'm-a', item: 'Miss Phone A', locationId: MISS });
const missB = drop({ id: 'm-b', item: 'Miss Phone B', locationId: MISS, status: 'pending' });
const bramA = drop({ id: 'b-a', item: 'Bram Phone A', locationId: BRAM });
/** Taken in before stage 7 — no store, so it reads as the DEFAULT (Brampton). */
const legacy = drop({ id: 'old', item: 'Legacy Phone' });
/** Closed, so it lives in History rather than the working list. */
const missClosed = drop({ id: 'm-c', item: 'Miss Rejected', locationId: MISS, status: 'rejected' });
const bramClosed = drop({ id: 'b-c', item: 'Bram Rejected', locationId: BRAM, status: 'rejected' });

const ALL = [missA, missB, bramA, legacy, missClosed, bramClosed];

const settlements: Settlement[] = [
  { id: 's-miss', buyerId: 'b1', date: '2026-11-21', dropOffIds: [], model: 'financing',
    principalStoreFunded: 0, principalPersonalFunded: 0, principalOwed: 0,
    totalFees: 0, amountOwed: 0, storeCashIn: 0, notes: '', locationId: MISS },
  { id: 's-bram', buyerId: 'b1', date: '2026-11-21', dropOffIds: [], model: 'financing',
    principalStoreFunded: 0, principalPersonalFunded: 0, principalOwed: 0,
    totalFees: 0, amountOwed: 0, storeCashIn: 0, notes: '', locationId: BRAM },
];

function mount(ui: React.ReactElement) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  act(() => { root.render(ui); });
  return {
    host,
    text: () => host.textContent || '',
    buttons: () => Array.from(host.querySelectorAll('button')).map(b => (b.textContent || '').trim()),
    button: (label: string) => Array.from(host.querySelectorAll('button')).find(b => (b.textContent || '').includes(label)),
    /** Exact text — "Accept" must not match the "Accepted" filter pill. */
    exact: (label: string) => Array.from(host.querySelectorAll('button')).find(b => (b.textContent || '').trim() === label),
    unmount: () => { act(() => root.unmount()); host.remove(); },
  };
}
const click = (el: Element | undefined) => {
  if (!el) throw new Error('no such element');
  act(() => { el.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
};
const setValue = (el: HTMLInputElement | HTMLSelectElement, v: string) => act(() => {
  const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, v);
  el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
});

const view = (props: Partial<React.ComponentProps<typeof DropOffView>> = {}) => (
  <DropOffView
    deviceBuyers={buyers} dropOffs={ALL} settlements={settlements}
    onDeviceBuyersChange={() => {}} onDropOffsChange={() => {}} onSettle={() => {}}
    canPrintLabels locations={locations} activeLocationId={MISS}
    {...props}
  />
);

/* ===================================================================== *
 * 1. THE WORKING LIST
 * ===================================================================== */

describe('a Mississauga user sees Mississauga drop-offs', () => {
  it('this store’s units, not the other’s', () => {
    const v = mount(view());
    expect(v.text()).toContain('Miss Phone A');
    expect(v.text()).toContain('Miss Phone B');
    expect(v.text()).not.toContain('Bram Phone A');
    v.unmount();
  });

  it('A DROP-OFF FROM BEFORE STAGE 7 READS AS THE DEFAULT STORE', () => {
    const v = mount(view());
    expect(v.text()).not.toContain('Legacy Phone');
    v.unmount();
    const b = mount(view({ activeLocationId: BRAM }));
    expect(b.text()).toContain('Legacy Phone');
    b.unmount();
  });

  it('THE CLOSED COUNT AGREES WITH THE HISTORY TAB', () => {
    // `closedCount` is the "n settled or rejected are in the History tab"
    // line. Pointing at a History tab that shows one while claiming two is
    // the disagreement that makes a reader stop believing both numbers.
    const v = mount(view({ dropOffs: [missClosed, bramClosed] }));
    expect(v.text()).toContain('1 settled or rejected drop-off is in the History tab');
    v.unmount();
  });

  it('and History shows this store’s closed units only', () => {
    const v = mount(view());
    click(v.button('History'));
    expect(v.text()).toContain('Miss Rejected');
    expect(v.text()).not.toContain('Bram Rejected');
    v.unmount();
  });

  it('switching the active store switches the list', () => {
    const v = mount(view({ activeLocationId: BRAM }));
    expect(v.text()).toContain('Bram Phone A');
    expect(v.text()).not.toContain('Miss Phone A');
    v.unmount();
  });

  it('the control is the same one every other scoped screen uses', () => {
    const v = mount(view());
    expect(v.buttons()).toContain('Mississauga only');
    expect(v.buttons()).toContain('All stores (combined)');
    expect(v.text()).toContain('Drop-offs taken in at Mississauga');
    v.unmount();
  });

  it('All stores is visibly distinct and names each row’s shop', () => {
    const v = mount(view());
    expect(v.text()).not.toContain('Bram Phone A');
    click(v.button('All stores (combined)'));
    expect(v.text()).toContain('Bram Phone A');
    expect(v.text()).toContain('Every store’s drop-offs together');
    expect(v.text()).toContain('· Brampton');
    expect(v.text()).toContain('· Mississauga');
    v.unmount();
  });

  it('THE OWNER REACHES EVERY STORE’S RECORDS', () => {
    const v = mount(view());
    click(v.button('All stores (combined)'));
    for (const n of ['Miss Phone A', 'Bram Phone A', 'Legacy Phone']) expect(v.text()).toContain(n);
    v.unmount();
  });
});

/* ===================================================================== *
 * 2. THE WRITE. This is the one that would lose real records.
 * ===================================================================== */

describe('a save NEVER hands up the scoped list', () => {
  /**
   * `saveDropOffs` → `syncArray` reconciles the collection to exactly the
   * array it receives: anything absent is DELETED. So every mutation on this
   * screen must be computed from the unscoped list, and these assert the
   * array that actually leaves the component.
   */
  it('deleting one Mississauga row keeps every Brampton row', () => {
    const onChange = vi.fn();
    const v = mount(view({ onDropOffsChange: onChange }));
    // The row's own bin icon — the first delete in the list.
    const bin = Array.from(v.host.querySelectorAll('button'))
      .find(b => b.querySelector('svg') && (b.className || '').includes('hover:text-rose-500'));
    click(bin);
    expect(onChange).toHaveBeenCalledTimes(1);
    const sent: DropOff[] = onChange.mock.calls[0][0];
    // Exactly one gone, and it is a Mississauga one.
    expect(sent).toHaveLength(ALL.length - 1);
    for (const keep of ['b-a', 'old', 'b-c', 'm-c']) {
      expect(sent.map(d => d.id), `${keep} was deleted by a scoped write`).toContain(keep);
    }
    v.unmount();
  });

  it('A STATUS CHANGE DOES NOT DROP THE OTHER STORE EITHER', () => {
    const onChange = vi.fn();
    const v = mount(view({ onDropOffsChange: onChange }));
    // Exact text: "Accept" is the row action, "Accepted" is a filter pill.
    const act0 = v.exact('Accept');
    expect(act0, 'no status action on the row').toBeTruthy();
    click(act0);
    const sent: DropOff[] = onChange.mock.calls[0][0];
    expect(sent).toHaveLength(ALL.length);
    expect(sent.map(d => d.id).sort()).toEqual(ALL.map(d => d.id).sort());
    v.unmount();
  });

  it('and a NEW drop-off is appended to the whole list, not to this store’s half', () => {
    const onChange = vi.fn();
    const v = mount(view({ onDropOffsChange: onChange }));
    click(v.button('New Drop-Off'));
    // The FORM's buyer select — picked by its options, since the rows above
    // carry selects of their own.
    const buyer = Array.from(v.host.querySelectorAll('select'))
      .find(sel => (sel.textContent || '').includes('Rashid')) as HTMLSelectElement;
    expect(buyer, 'no buyer picker on the form').toBeTruthy();
    setValue(buyer, 'b1');
    const item = Array.from(v.host.querySelectorAll('input'))
      .find(i => (i.getAttribute('placeholder') || '').toLowerCase().includes('iphone')) as HTMLInputElement;
    expect(item, 'no device field on the drop-off form').toBeTruthy();
    setValue(item, 'Brand New Phone');
    click(v.button('Save Drop-Off'));
    // The LAST call is the commit; filling the form can touch the list too.
    const calls = onChange.mock.calls;
    const sent: DropOff[] = calls[calls.length - 1][0];
    expect(sent).toHaveLength(ALL.length + 1);
    expect(sent.map(d => d.item)).toContain('Brand New Phone');
    // Every pre-existing record survives the append.
    for (const d of ALL) expect(sent.map(x => x.id)).toContain(d.id);
    v.unmount();
  });
});

/* ===================================================================== *
 * 3. THE TWO TABS THAT DO NOT SCOPE
 * ===================================================================== */

describe('Device Buyers stays company-wide — a buyer owes the company', () => {
  it('the outstanding balance counts both shops’ units', () => {
    // Three open units at $220 owed each (200 principal + 20 fee): a scoped
    // balance would under-bill by the other store's share.
    const v = mount(view({ dropOffs: [missA, bramA, legacy] }));
    click(v.button('Device Buyers'));
    expect(v.text()).toContain('$660.00');
    v.unmount();
  });

  it('…and it does not move when the store filter does', () => {
    const v = mount(view({ dropOffs: [missA, bramA, legacy] }));
    click(v.button('Device Buyers'));
    expect(v.text()).toContain('$660.00');
    click(v.button('All stores (combined)'));
    click(v.button('Device Buyers'));
    // The same figure, not the same page — the picker's own buttons change.
    expect(v.text()).toContain('$660.00');
    v.unmount();
  });
});

describe('Saturday Settlement stays company-wide', () => {
  it('a mixed-shop week is still settleable', () => {
    // Stage 7 stamps a settlement with the till that COLLECTED it precisely
    // because a week can cover both shops. Scoping the pending list would
    // make such a week impossible to settle at all.
    const v = mount(view({ dropOffs: [missA, bramA] }));
    click(v.button('Saturday Settlement'));
    expect(v.text()).toContain('Miss Phone A');
    expect(v.text()).toContain('Bram Phone A');
    v.unmount();
  });

  it('and the pending list is the same whichever store is selected', () => {
    for (const store of [MISS, BRAM]) {
      const v = mount(view({ dropOffs: [missA, bramA], activeLocationId: store }));
      click(v.button('Saturday Settlement'));
      expect(v.text(), `Mississauga's unit missing at ${store}`).toContain('Miss Phone A');
      expect(v.text(), `Brampton's unit missing at ${store}`).toContain('Bram Phone A');
      v.unmount();
    }
  });
});

/* ===================================================================== *
 * 4. THE SCREEN AND THE REPORTS ANSWER DIFFERENT QUESTIONS, ON PURPOSE
 * ===================================================================== */

describe('drop-offs and settlements are scoped by different facts', () => {
  /**
   * The screen filters a drop-off by THE SHOP THAT TOOK IT IN; the P&L
   * filters a settlement by THE TILL THAT COLLECTED IT (stage 7). For a
   * mixed batch those differ, and both are right — "which units did we take
   * in here" and "what did this shop make on drop-offs" are two questions.
   * Asserted rather than described, so nobody later "fixes" one to the other.
   */
  it('scopeDropOffs follows the drop-off’s own store', () => {
    expect(scopeDropOffs(ALL, MISS, BRAM).map(d => d.id)).toEqual(['m-a', 'm-b', 'm-c']);
    expect(scopeDropOffs(ALL, BRAM, BRAM).map(d => d.id)).toEqual(['b-a', 'old', 'b-c']);
  });

  it('scopeSettlements follows the SETTLEMENT’s store, which may differ', () => {
    expect(scopeSettlements(settlements, MISS, BRAM).map(s => s.id)).toEqual(['s-miss']);
    expect(scopeSettlements(settlements, BRAM, BRAM).map(s => s.id)).toEqual(['s-bram']);
  });

  it('a Mississauga-collected settlement of a Brampton unit lands in each', () => {
    // The unit is Brampton's intake; the money is Mississauga's till. Both
    // filters report it, under their own question, and neither is wrong.
    const unit = drop({ id: 'x1', item: 'Mixed', locationId: BRAM });
    const collected: Settlement = { ...settlements[0], id: 's-x', dropOffIds: ['x1'], locationId: MISS };
    expect(scopeDropOffs([unit], BRAM, BRAM).map(d => d.id)).toEqual(['x1']);
    expect(scopeDropOffs([unit], MISS, BRAM)).toEqual([]);
    expect(scopeSettlements([collected], MISS, BRAM).map(s => s.id)).toEqual(['s-x']);
    expect(scopeSettlements([collected], BRAM, BRAM)).toEqual([]);
  });

  it('and an untagged record of either kind falls to the default store', () => {
    expect(recordStore(legacy, BRAM)).toBe(BRAM);
    expect(scopeDropOffs([legacy], BRAM, BRAM)).toHaveLength(1);
  });
});

/* ===================================================================== *
 * 5. ONE SHOP IS UNTOUCHED
 * ===================================================================== */

describe('a single-store workspace is identical to today', () => {
  it('no picker, no store on the rows, and every drop-off shows', () => {
    const v = mount(view({ locations: oneStore, activeLocationId: BRAM }));
    expect(v.buttons()).not.toContain('All stores (combined)');
    expect(v.text()).not.toContain('Drop-offs taken in at');
    expect(v.text()).not.toContain('· Brampton');
    for (const n of ['Miss Phone A', 'Bram Phone A', 'Legacy Phone']) expect(v.text()).toContain(n);
    v.unmount();
  });

  it('and with no store list at all, nothing is filtered', () => {
    const v = mount(view({ locations: [], activeLocationId: '' }));
    expect(v.buttons()).not.toContain('All stores (combined)');
    expect(v.text()).toContain('Miss Phone A');
    expect(v.text()).toContain('Bram Phone A');
    v.unmount();
  });
});

/* ===================================================================== *
 * 6. A RE-PRINTED SLIP IS STILL THE SLIP THE BUYER SIGNED
 * ===================================================================== */

describe('the invoice re-print never gets the scoped list', () => {
  /**
   * `settlementInvoiceHtml` resolves `settlement.dropOffIds` against the list
   * it is handed — its own parameter is called `allDropOffs`. So a scoped
   * list prints a slip MISSING the other store's units, which undercounts
   * what the buyer owes on a document they are given. This is why HistoryTab
   * takes both lists.
   */
  const mixed: Settlement = {
    ...settlements[0], id: 's-mix', dropOffIds: ['m-a', 'b-a'],
    totalFees: 40, amountOwed: 440,
  };

  it('the WHOLE list prints both units', () => {
    const html = settlementInvoiceHtml(mixed, buyers[0], ALL);
    expect(html).toContain('Miss Phone A');
    expect(html).toContain('Bram Phone A');
  });

  it('…AND A SCOPED LIST WOULD LOSE ONE — the failure being prevented', () => {
    const html = settlementInvoiceHtml(mixed, buyers[0], scopeDropOffs(ALL, MISS, BRAM));
    expect(html).toContain('Miss Phone A');
    expect(html).not.toContain('Bram Phone A');
  });

  it('and the screen hands it the unscoped prop', () => {
    // The call site, read from source: the component passes `allDropOffs`,
    // never the list it renders. Nothing in the DOM can show this, because
    // printing opens a window.
    const src = readFileSync(join(__dirname, 'DropOffView.tsx'), 'utf8');
    const lines = src.split('\n');
    const hIdx = lines.findIndex(l => l.includes('const HistoryTab'));
    expect(hIdx).toBeGreaterThan(-1);
    const calls = lines
      .map((l, i) => ({ l, inHistory: i > hIdx }))
      .filter(x => x.l.includes('printSettlementInvoice('));
    // Two of them: the unscoped Settlement tab's, and History's.
    expect(calls).toHaveLength(2);
    const history = calls.filter(c => c.inHistory);
    expect(history).toHaveLength(1);
    // THE SCOPED TAB MUST PASS THE UNSCOPED LIST.
    expect(history[0].l).toContain('allDropOffs');
    // Its sibling in the Settlement tab keeps plain `dropOffs`, which is
    // already the whole list there — that tab does not scope.
    expect(calls.filter(c => !c.inHistory)[0].l).not.toContain('allDropOffs');
  });
});
