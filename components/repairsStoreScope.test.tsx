// @vitest-environment happy-dom
import React from 'react';
import { describe, it, expect } from 'vitest';
import { createRoot } from 'react-dom/client';
import { act } from 'react';
import { RepairsView } from './RepairsView';
import { Repair, RepairBatch, Location, AppUser } from '../types';

/**
 * THE REPAIRS SCREEN FOLLOWS THE ACTIVE STORE (multi-store stage 8).
 *
 * Tickets carry a `locationId` since stage 7. Batches do not, and that is the
 * whole difficulty: a wholesale client can drop forty units and the work can
 * be split across both shops, so a batch is a CLIENT'S JOB rather than a
 * shop's. Guess its store and you hide half a client's job from whoever is
 * working on it.
 *
 * So the decision these pin is: TICKETS SCOPE, BATCHES DO NOT, and the split
 * inside a batch is labelled — because a half shown without saying so is
 * indistinguishable from units lost, which is the one outcome the brief
 * forbids outright.
 */

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const MISS = 'loc-miss';
const BRAM = 'loc-bram';
const locations: Location[] = [
  { id: BRAM, name: 'Brampton', active: true, isDefault: true, createdAt: 1 },
  { id: MISS, name: 'Mississauga', active: true, createdAt: 2 },
];
const oneStore: Location[] = [locations[0]];

const owner: AppUser = { id: 'o1', email: 'owner@shop.test', role: 'owner', workspaceId: 'ws' };

const DAY = 86_400_000;
const T0 = 1_790_000_000_000;

const repair = (p: Partial<Repair> = {}): Repair => ({
  id: `r${Math.random()}`, repairNumber: 'RPR-0001', type: 'retail',
  createdAt: T0, date: '2026-11-01', issue: 'Screen', repairPrice: 100,
  status: 'received', warrantyDays: 90, deposit: 0, ...p,
});

/* Two retail tickets at Mississauga, one at Brampton, one from before stage 7
   with no store at all — which must read as the DEFAULT store (Brampton). */
const missA = repair({ id: 'm-a', repairNumber: 'RPR-M1', brand: 'Apple', model: 'iPhone 12', locationId: MISS });
const missB = repair({ id: 'm-b', repairNumber: 'RPR-M2', brand: 'Google', model: 'Pixel 7', locationId: MISS, status: 'ready_pickup' });
const bramA = repair({ id: 'b-a', repairNumber: 'RPR-B1', brand: 'Samsung', model: 'Galaxy S22', locationId: BRAM });
const legacy = repair({ id: 'old', repairNumber: 'RPR-OLD', brand: 'Nokia', model: '3310' });

/* A CLIENT BATCH SPLIT ACROSS BOTH SHOPS: 3 units, 1 here, 2 there. */
const batch: RepairBatch = {
  id: 'bat1', batchNumber: 'WB-001', createdAt: T0, dateReceived: '2026-11-01',
  companyName: 'Acme Wholesale', status: 'active', amountPaid: 0,
};
const wholesale = (n: number, store: string, extra: Partial<Repair> = {}) => repair({
  id: `w${n}`, repairNumber: `WB-001-${n}`, type: 'wholesale', batchId: batch.id,
  brand: 'Apple', model: `Unit ${n}`, repairPrice: 50, createdAt: T0 + n * DAY,
  locationId: store, ...extra,
});
const unit1 = wholesale(1, MISS);
const unit2 = wholesale(2, BRAM);
const unit3 = wholesale(3, BRAM);

/* The shop's own permanent workbench — a PRIVATE batch, no customer, no money. */
const privateBatch: RepairBatch = {
  id: 'bat2', batchNumber: 'WB-PRIV', createdAt: T0, dateReceived: '2026-11-01',
  companyName: 'FTT Personal', status: 'active', amountPaid: 0, private: true,
};

const ALL = [missA, missB, bramA, legacy, unit1, unit2, unit3];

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
    headers: () => Array.from(host.querySelectorAll('th')).map(t => (t.textContent || '').trim()),
    /** The summary card values, keyed by their label. */
    card: (label: string) => {
      const el = Array.from(host.querySelectorAll('p')).find(p => (p.textContent || '').trim() === label);
      return (el?.parentElement?.textContent || '').replace(label, '').trim();
    },
    /**
     * A clickable ROW, which is a div with cursor-pointer here and not a
     * button — the trap that made the first draft of this file fail with
     * "no such element" on every batch it tried to open.
     */
    row: (label: string) => Array.from(host.querySelectorAll('div[class*="cursor-pointer"]'))
      .find(d => (d.textContent || '').includes(label)),
    unmount: () => { act(() => root.unmount()); host.remove(); },
  };
}
const click = (el: Element | undefined) => {
  if (!el) throw new Error('no such element');
  act(() => { el.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
};

const view = (props: Partial<React.ComponentProps<typeof RepairsView>> = {}) => (
  <RepairsView
    repairs={ALL} batches={[batch, privateBatch]} customers={[]} auditLogs={[]} canDelete
    onSaveRepair={async () => undefined} onDeleteRepair={() => {}}
    onSaveBatch={() => {}} onDeleteBatch={() => {}} onRecordPayment={() => {}}
    onPrintAudit={() => {}} onGenerateRepairNumber={async () => 'RPR-9999'}
    onGenerateBatchNumber={async () => 'WB-999'}
    users={[owner]} locations={locations} activeLocationId={MISS}
    {...props}
  />
);

/* ===================================================================== *
 * 1. TICKETS SCOPE, AND SO DO THE COUNTS
 * ===================================================================== */

describe('a Mississauga user sees Mississauga tickets', () => {
  it('the list holds this store’s tickets and not the other’s', () => {
    const v = mount(view());
    expect(v.text()).toContain('RPR-M1');
    expect(v.text()).toContain('RPR-M2');
    expect(v.text()).not.toContain('RPR-B1');
    v.unmount();
  });

  it('A TICKET FROM BEFORE STAGE 7 READS AS THE DEFAULT STORE', () => {
    // No locationId at all. `recordStore` falls it back to Brampton, which is
    // correct — everything older than Mississauga genuinely was Brampton —
    // and no document is written to in order to make that true.
    const v = mount(view());
    expect(v.text()).not.toContain('RPR-OLD');
    v.unmount();
    const b = mount(view({ activeLocationId: BRAM }));
    expect(b.text()).toContain('RPR-OLD');
    b.unmount();
  });

  it('THE SUMMARY CARDS AGREE WITH THE ROWS', () => {
    // Mississauga: 2 active retail + 1 wholesale unit = 3; one is ready.
    const v = mount(view());
    expect(v.card('Active Repairs')).toBe('3');
    expect(v.card('Ready for Pickup')).toBe('1');
    v.unmount();
    // Combined: 4 retail + 3 units = 7.
    const all = mount(view());
    click(all.button('All stores (combined)'));
    expect(all.card('Active Repairs')).toBe('7');
    all.unmount();
  });

  it('switching the active store switches the list', () => {
    const v = mount(view({ activeLocationId: BRAM }));
    expect(v.text()).toContain('RPR-B1');
    expect(v.text()).not.toContain('RPR-M1');
    v.unmount();
  });

  it('the control is the same one the money screens use, and says which shop', () => {
    const v = mount(view());
    expect(v.buttons()).toContain('Mississauga only');
    expect(v.buttons()).toContain('All stores (combined)');
    expect(v.text()).toContain('Tickets taken in at Mississauga');
    v.unmount();
  });

  it('All stores is visibly distinct, and names the shop on each row', () => {
    const v = mount(view());
    expect(v.text()).not.toContain('RPR-B1');
    click(v.button('All stores (combined)'));
    expect(v.text()).toContain('RPR-B1');
    expect(v.text()).toContain('Every store’s work together');
    // The Store column's equivalent on a card list: the shop on the meta line.
    expect(v.text()).toContain('· Brampton');
    expect(v.text()).toContain('· Mississauga');
    v.unmount();
  });

  it('THE OWNER REACHES EVERY STORE — this moves the default, not the reach', () => {
    const v = mount(view({ activeLocationId: MISS }));
    click(v.button('All stores (combined)'));
    for (const n of ['RPR-M1', 'RPR-M2', 'RPR-B1', 'RPR-OLD']) expect(v.text()).toContain(n);
    v.unmount();
  });
});

/* ===================================================================== *
 * 2. BATCHES STAY COMPANY-WIDE, AND NOTHING LOOKS LOST
 * ===================================================================== */

describe('a client batch split across both shops', () => {
  const batches = (v: ReturnType<typeof mount>) => { click(v.button('Wholesale Batches')); };

  it('THE BATCH IS STILL LISTED AT BOTH SHOPS — it is the client’s job', () => {
    for (const store of [MISS, BRAM]) {
      const v = mount(view({ activeLocationId: store }));
      batches(v);
      expect(v.text(), `batch missing at ${store}`).toContain('Acme Wholesale');
      v.unmount();
    }
  });

  it('…INCLUDING A BATCH WITH NO UNITS AT THIS SHOP AT ALL', () => {
    // The case that separates "batches are company-wide" from the tempting
    // middle option, "show a batch when any of its tickets are in scope".
    // Under that rule this batch vanishes from Mississauga — and the next
    // forty units the client drops there have no job to be filed under.
    const v = mount(view({ repairs: [unit2, unit3], activeLocationId: MISS }));
    batches(v);
    expect(v.text()).toContain('Acme Wholesale');
    expect(v.text()).toContain('2 devices (0 here)');
    v.unmount();
  });

  it('its card shows THE WHOLE COUNT, and how many are here', () => {
    // "3 devices (1 here)" — the whole job first, so the card can never
    // under-report a client's units.
    const v = mount(view());
    batches(v);
    expect(v.text()).toContain('3 devices (1 here)');
    v.unmount();
  });

  it('…and in the combined view there is nothing to qualify', () => {
    const v = mount(view());
    click(v.button('All stores (combined)'));
    batches(v);
    expect(v.text()).toContain('3 devices');
    expect(v.text()).not.toContain('here)');
    v.unmount();
  });

  it('the batch money figure does NOT move with the store filter', () => {
    // $150 for three units at $50. A balance owing that changed with which
    // shop you are standing in would be a billing error, not a view.
    const v = mount(view());
    batches(v);
    expect(v.text()).toContain('$150.00');
    click(v.button('All stores (combined)'));
    batches(v);
    expect(v.text()).toContain('$150.00');
    v.unmount();
  });

  it('Active Batches is counted the way the batch list is filled', () => {
    const v = mount(view());
    expect(v.card('Active Batches')).toBe('2');
    click(v.button('All stores (combined)'));
    expect(v.card('Active Batches')).toBe('2');
    v.unmount();
  });
});

describe('inside a split batch, nothing can read as units lost', () => {
  const open = (store: string) => {
    const v = mount(view({ activeLocationId: store }));
    click(v.button('Wholesale Batches'));
    click(v.row('Acme Wholesale'));
    return v;
  };

  it('IT NAMES THE SPLIT: how many here, how many elsewhere, and the total', () => {
    const v = open(MISS);
    expect(v.text()).toContain('Showing the 1 unit at Mississauga');
    expect(v.text()).toContain('2 more are at the other store');
    expect(v.text()).toContain('switch to All stores');
    expect(v.text()).toContain('The totals below cover all 3');
    v.unmount();
  });

  it('the device list is this store’s half', () => {
    const v = open(MISS);
    expect(v.text()).toContain('Unit 1');
    expect(v.text()).not.toContain('Unit 2');
    v.unmount();
  });

  it('but TOTAL DEVICES and the money are the whole batch', () => {
    const v = open(MISS);
    // The totals strip: three devices, $150, whatever the filter says.
    expect(v.text()).toContain('Total Devices');
    expect(v.text()).toContain('$150.00');
    const totals = v.text().slice(v.text().indexOf('Total Devices'));
    expect(totals.startsWith('Total Devices3')).toBe(true);
    v.unmount();
  });

  it('A UNIT KEEPS ITS BATCH LINE NUMBER, so the screen matches its sticker', () => {
    // Unit 3 is the third unit of the batch. Scoped to Brampton it is the
    // second row on screen, and it must still read 3 — `openLabel` prints
    // that number on the physical label.
    const v = open(BRAM);
    const cells = Array.from(v.host.querySelectorAll('td')).map(t => (t.textContent || '').trim());
    const row3 = cells.findIndex(c => c.includes('Unit 3'));
    expect(row3).toBeGreaterThan(-1);
    expect(cells[row3 - 1]).toBe('3');
    v.unmount();
  });

  it('and no split line at all when nothing is elsewhere', () => {
    const v = mount(view({ repairs: [unit1], activeLocationId: MISS }));
    click(v.button('Wholesale Batches'));
    click(v.row('Acme Wholesale'));
    expect(v.text()).not.toContain('at the other store');
    v.unmount();
  });

  it('the combined view shows every unit, with a Store column', () => {
    const v = mount(view());
    click(v.button('All stores (combined)'));
    click(v.button('Wholesale Batches'));
    click(v.row('Acme Wholesale'));
    expect(v.headers()).toContain('Store');
    for (const n of ['Unit 1', 'Unit 2', 'Unit 3']) expect(v.text()).toContain(n);
    expect(v.text()).not.toContain('at the other store');
    v.unmount();
  });
});

describe('the shop’s own private workbench', () => {
  /**
   * A private batch is the shop's own stock, with no customer and no money
   * owed — so the "an amount owed must not move" argument does not even
   * apply to it. Its units scope like any other ticket, which is exactly
   * right for a per-shop refurb bench, and the batch row itself stays
   * listed at both shops because it has no store either.
   */
  const priv = (n: number, store: string) => wholesale(n, store, { batchId: privateBatch.id, repairPrice: 0 });

  it('is listed at both shops, and its units follow the filter', () => {
    const rows = [priv(8, MISS), priv(9, BRAM)];
    const v = mount(view({ repairs: rows, activeLocationId: MISS }));
    click(v.button('Wholesale Batches'));
    expect(v.text()).toContain('FTT Personal');
    click(v.row('FTT Personal'));
    expect(v.text()).toContain('Unit 8');
    expect(v.text()).not.toContain('Unit 9');
    v.unmount();
  });

  it('and shows no customer money either way', () => {
    const v = mount(view({ repairs: [priv(8, MISS)], activeLocationId: MISS }));
    click(v.button('Wholesale Batches'));
    click(v.row('FTT Personal'));
    expect(v.text()).toContain('Total Parts Cost');
    expect(v.text()).not.toContain('Remaining Balance');
    v.unmount();
  });
});

/* ===================================================================== *
 * 3. THE PERFORMANCE TAB
 * ===================================================================== */

describe('the Performance tab follows the filter, and says so', () => {
  /**
   * The decision: it scopes. Every other count on this screen does, and a
   * tab that quietly ignored the picker directly above it is what makes
   * people stop trusting the picker. The cost is real — a technician who
   * works both shops has half their output on screen — so the tab says that
   * in as many words, and All stores is one click away.
   */
  const done = (store: string, n: number) => repair({
    id: `p${n}${store}`, repairNumber: `RPR-P${n}`, status: 'completed',
    completedAt: T0, completedBy: owner.id, createdAt: T0 - DAY, locationId: store,
  });
  const perf = (store: string) => {
    const v = mount(view({
      repairs: [done(MISS, 1), done(MISS, 2), done(BRAM, 3)],
      canViewPerformance: true, activeLocationId: store,
      booksStartDate: '2020-01-01',
    }));
    click(v.button('Performance'));
    // The default window is the last 30 days; the fixture is dated well
    // inside it only if "today" is near T0, so widen it explicitly.
    const from = v.host.querySelector('input[type="date"]') as HTMLInputElement;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(from, '2020-01-01');
      from.dispatchEvent(new Event('change', { bubbles: true }));
    });
    return v;
  };

  /** The "Completed" figure for the one technician in the table. */
  const completed = (v: ReturnType<typeof mount>) => {
    const cells = Array.from(v.host.querySelectorAll('td')).map(t => (t.textContent || '').trim());
    const i = cells.findIndex(c => c === 'owner');
    expect(i, 'no technician row in the performance table').toBeGreaterThan(-1);
    return cells[i + 1];
  };

  it('THE FIGURES THEMSELVES FOLLOW IT — 2 here, 3 across both shops', () => {
    const v = perf(MISS);
    expect(completed(v)).toBe('2');
    click(v.button('All stores (combined)'));
    expect(completed(v)).toBe('3');
    v.unmount();
  });

  it('it warns that a scoped figure is not a technician’s full output', () => {
    const v = perf(MISS);
    expect(v.text()).toContain('Only repairs taken in at Mississauga');
    expect(v.text()).toContain('not their full figures');
    v.unmount();
  });

  it('and All stores says it is the whole picture', () => {
    const v = perf(MISS);
    click(v.button('All stores (combined)'));
    expect(v.text()).toContain('each technician’s full output');
    v.unmount();
  });
});

/* ===================================================================== *
 * 4. ONE SHOP IS UNTOUCHED
 * ===================================================================== */

describe('a single-store workspace is identical to today', () => {
  it('no picker, no Store column, no batch qualifier, and every ticket shows', () => {
    const v = mount(view({ locations: oneStore, activeLocationId: BRAM }));
    expect(v.buttons()).not.toContain('All stores (combined)');
    expect(v.text()).not.toContain('Tickets taken in at');
    for (const n of ['RPR-M1', 'RPR-M2', 'RPR-B1', 'RPR-OLD']) expect(v.text()).toContain(n);
    click(v.button('Wholesale Batches'));
    expect(v.text()).toContain('3 devices');
    expect(v.text()).not.toContain('here)');
    v.unmount();
  });

  it('and with no store list at all, nothing is filtered', () => {
    const v = mount(view({ locations: [], activeLocationId: '' }));
    expect(v.buttons()).not.toContain('All stores (combined)');
    expect(v.card('Active Repairs')).toBe('7');
    v.unmount();
  });

  it('the performance tab shows no store note either', () => {
    const v = mount(view({ locations: oneStore, activeLocationId: BRAM, canViewPerformance: true }));
    click(v.button('Performance'));
    expect(v.text()).not.toContain('full figures');
    expect(v.text()).not.toContain('full output');
    v.unmount();
  });
});
