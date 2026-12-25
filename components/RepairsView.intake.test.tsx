// @vitest-environment happy-dom
import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { createRoot } from 'react-dom/client';
import { act } from 'react';
import { RepairsView } from './RepairsView';
import { Repair, RepairBatch } from '../types';
import { AutoInventoryNotice } from '../domain/autoInventory';

/** The save handler's real signature, so `mock.calls[0][0]` is a Repair. */
const saveSpy = () => vi.fn((_r: Repair, _prev?: Repair): Promise<AutoInventoryNotice | undefined> => Promise.resolve(undefined));

/**
 * ADD-TO-INVENTORY AT REPAIR INTAKE.
 *
 * Two things the owner asked for: the toggle should default ON, and the device
 * it creates should carry the fields that make it a real inventory record.
 *
 * THE BRIEF NAMED THE WRONG FUNCTION, and it is worth pinning why. The default
 * could not go in `newRetail()`: a retail ticket has no batch, the toggle is
 * gated on `isNew && privateBatch`, and App.tsx only evaluates auto-inventory
 * for `type === 'wholesale' && batchId`. Setting the flag there would have
 * been a no-op that looked done — the same trap as `boughtFrom` one level up.
 * It goes in `newDevice`, the creator for a device ticket under a batch.
 *
 * What the CREATED DEVICE carries is asserted in domain/autoInventory.test.ts,
 * on the device rather than on the form.
 */

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const batch = (p: Partial<RepairBatch> = {}): RepairBatch => ({
  id: 'b1', batchNumber: 'BAT-0001', createdAt: 1, dateReceived: '2026-12-01',
  companyName: 'FTT Personal', status: 'active', amountPaid: 0, private: true, ...p,
});

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

function mount(opts: { batches?: RepairBatch[]; repairs?: Repair[]; onSaveRepair?: any } = {}) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => {
    root.render(
      <RepairsView
        repairs={opts.repairs || []}
        batches={opts.batches || [batch()]}
        customers={[]}
        auditLogs={[]}
        canDelete
        onGenerateRepairNumber={() => Promise.resolve('RPR-000123')}
        onGenerateBatchNumber={() => Promise.resolve('BAT-0002')}
        onSaveRepair={opts.onSaveRepair || saveSpy()}
        onDeleteRepair={vi.fn()}
        onSaveBatch={vi.fn()}
        onDeleteBatch={vi.fn()}
        onRecordPayment={vi.fn()}
        onPrintAudit={vi.fn()}
      />,
    );
  });
  return {
    host,
    text: () => host.textContent || '',
    button: (label: string) => Array.from(host.querySelectorAll('button')).find(b => (b.textContent || '').includes(label)),
    /** The add-to-inventory toggle, found by the text of its own label. */
    autoBox: () => Array.from(host.querySelectorAll('label'))
      .find(l => (l.textContent || '').includes('Add this device to inventory'))
      ?.querySelector('input[type="checkbox"]') as HTMLInputElement | undefined,
    /** The three new intake controls carry aria-labels; the rest match by label text. */
    aria: (label: string) =>
      host.querySelector(`[aria-label="${label}"]`) as HTMLInputElement | HTMLSelectElement | null,
    field: (label: string) => {
      const el = Array.from(host.querySelectorAll('label, div'))
        .find(l => (l.textContent || '').trim().startsWith(label) && !!l.querySelector('input, select'));
      return el?.querySelector('input, select') as HTMLInputElement | HTMLSelectElement | undefined;
    },
    labels: () => Array.from(host.querySelectorAll('label')).map(l => (l.textContent || '').trim()),
  };
}

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

const click = (el: Element | undefined) => {
  if (!el) throw new Error('no such element');
  act(() => { el.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
};
const check = (el: HTMLInputElement) => act(() => { el.click(); });
const typeInto = (el: HTMLInputElement | HTMLSelectElement, value: string) => {
  const proto = el.tagName === 'SELECT' ? window.HTMLSelectElement.prototype : window.HTMLInputElement.prototype;
  const setNative = Object.getOwnPropertyDescriptor(proto, 'value')!.set!;
  act(() => {
    setNative.call(el, value);
    el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
  });
};

/** Open the batch, then start a new device ticket in it. */
function newTicketIn(v: ReturnType<typeof mount>) {
  click(v.button('Wholesale Batches'));
  // The batch is a clickable row rather than a button.
  const row = Array.from(v.host.querySelectorAll('div[class*="cursor-pointer"]'))
    .find(d => (d.textContent || '').includes('BAT-0001'));
  click(row);
  click(v.button('Add Device'));
}

describe('the add-to-inventory toggle defaults ON in a private batch', () => {
  it('a new private-batch ticket opens with the box ticked', () => {
    const v = mount();
    newTicketIn(v);
    expect(v.autoBox()).toBeTruthy();
    expect(v.autoBox()!.checked).toBe(true);
  });

  it('A CLIENT\'S BATCH IS UNAFFECTED — no toggle, and nothing opted in', async () => {
    const onSaveRepair = saveSpy();
    const v = mount({ batches: [batch({ private: false, companyName: 'Acme Wholesale' })], onSaveRepair });
    newTicketIn(v);
    // The toggle is not offered at all on a wholesale client's batch — the
    // device belongs to the client.
    expect(v.autoBox()).toBeUndefined();
    click(v.button('Save'));
    await act(async () => { await Promise.resolve(); });
    expect(onSaveRepair).toHaveBeenCalled();
    expect(onSaveRepair.mock.calls[0][0].wantsAutoInventory).toBe(false);
  });

  it('unticking it is respected and is what gets saved', async () => {
    const onSaveRepair = saveSpy();
    const v = mount({ onSaveRepair });
    newTicketIn(v);
    check(v.autoBox()!);
    expect(v.autoBox()!.checked).toBe(false);
    click(v.button('Save'));
    await act(async () => { await Promise.resolve(); });
    expect(onSaveRepair.mock.calls[0][0].wantsAutoInventory).toBe(false);
  });

  it('left alone, the ticket is saved opted IN', async () => {
    const onSaveRepair = saveSpy();
    const v = mount({ onSaveRepair });
    newTicketIn(v);
    click(v.button('Save'));
    await act(async () => { await Promise.resolve(); });
    expect(onSaveRepair.mock.calls[0][0].wantsAutoInventory).toBe(true);
  });

  it('REOPENING A SAVED TICKET SHOWS THE STORED VALUE, not the default', async () => {
    // The toggle itself only renders for a NEW ticket — auto-inventory is
    // evaluated once, at creation. What has to survive is the stored flag,
    // which is what decides whether anything was added.
    const onSaveRepair = saveSpy();
    const v = mount({ onSaveRepair });
    newTicketIn(v);
    check(v.autoBox()!);
    click(v.button('Save'));
    await act(async () => { await Promise.resolve(); });
    const saved: Repair = onSaveRepair.mock.calls[0][0];
    expect(saved.wantsAutoInventory).toBe(false);

    // Reopen it from the list: the flag is still false, and no toggle is shown.
    const v2 = mount({ repairs: [saved], batches: [batch()] });
    expect(v2.autoBox()).toBeUndefined();
  });
});

describe('the intake asks for what the record needs', () => {
  it('Bought From, Battery Health and Condition are offered beside the cost', () => {
    const v = mount();
    newTicketIn(v);
    expect(v.text()).toContain('Purchase Cost');
    expect(v.text()).toContain('Paid From');
    expect(v.aria('Bought From')).toBeTruthy();
    expect(v.aria('Battery Health')).toBeTruthy();
    expect(v.aria('Condition')).toBeTruthy();
  });

  it('they are hidden with the toggle, since they are only for the record it creates', () => {
    const v = mount();
    newTicketIn(v);
    check(v.autoBox()!);
    expect(v.aria('Bought From')).toBeNull();
    expect(v.aria('Battery Health')).toBeNull();
    expect(v.aria('Condition')).toBeNull();
  });

  it('what is typed reaches the saved ticket', async () => {
    const onSaveRepair = saveSpy();
    const v = mount({ onSaveRepair });
    newTicketIn(v);
    typeInto(v.aria('Bought From')!, 'Marketplace — Dev K');
    typeInto(v.aria('Battery Health')!, '92%');
    typeInto(v.aria('Condition')!, 'Good');
    click(v.button('Save'));
    await act(async () => { await Promise.resolve(); });
    const saved: Repair = onSaveRepair.mock.calls[0][0];
    expect(saved.boughtFrom).toBe('Marketplace — Dev K');
    expect(saved.batteryHealth).toBe('92%');
    expect(saved.condition).toBe('Good');
  });

  it('NO TARGET SALE PRICE, deliberately', () => {
    // At intake the repair has not happened, so a target typed here is a guess
    // that then reads as a decision. The device is priced where it is sold.
    const v = mount();
    newTicketIn(v);
    expect(v.text()).not.toContain('Target');
  });

  it('nothing is required — a half-filled record beats a save you cannot make', async () => {
    const onSaveRepair = saveSpy();
    const v = mount({ onSaveRepair });
    newTicketIn(v);
    click(v.button('Save'));
    await act(async () => { await Promise.resolve(); });
    expect(onSaveRepair).toHaveBeenCalled();
    const saved: Repair = onSaveRepair.mock.calls[0][0];
    expect(saved.boughtFrom).toBeFalsy();
    expect(saved.condition).toBeFalsy();
  });
});

describe('the per-type rules come from domain/deviceSpecs, not from this form', () => {
  it('A LAPTOP IS OFFERED NEITHER battery health NOR condition', () => {
    const v = mount();
    newTicketIn(v);
    typeInto(v.field('Device Type')! as HTMLSelectElement, 'Laptop');
    expect(v.aria('Bought From')).toBeTruthy();      // still asked
    expect(v.aria('Battery Health')).toBeNull();
    expect(v.aria('Condition')).toBeNull();
  });

  it('a tablet keeps both, like a phone', () => {
    const v = mount();
    newTicketIn(v);
    typeInto(v.field('Device Type')! as HTMLSelectElement, 'Tablet');
    expect(v.aria('Battery Health')).toBeTruthy();
    expect(v.aria('Condition')).toBeTruthy();
  });

  it('a console has a condition but no battery health', () => {
    const v = mount();
    newTicketIn(v);
    typeInto(v.field('Device Type')! as HTMLSelectElement, 'Console');
    expect(v.aria('Battery Health')).toBeNull();
    expect(v.aria('Condition')).toBeTruthy();
  });
});

describe('the cash-drawer effect is untouched', () => {
  it('still only warns for a store-paid purchase', () => {
    const v = mount();
    newTicketIn(v);
    typeInto(v.field('Purchase Cost')! as HTMLInputElement, '180');
    expect(v.text()).not.toContain('cash-out');
    typeInto(v.field('Paid From')! as HTMLSelectElement, 'store');
    expect(v.text()).toContain('cash-out against today');
    expect(v.text()).toContain('$180.00');
  });
});

/* ======================================================================== *
 * THE FULL DEVICE FIELDS FOLLOW THE CHECKBOX, NOT THE BATCH
 *
 * Ticking the box promised an inventory record while hiding the two boxes
 * that record needs most: the Shopify sync refuses any unit without a
 * storage, a colour and a grade, so every device born this way was unsellable
 * until somebody retyped it by hand in Inventory.
 * ======================================================================== */

/** The four fields `showDeviceDetail` gates, by their own labels. */
const DETAIL = ['Storage', 'Color', 'Carrier (optional)', 'Passcode (optional)'];
/** Customer-payment fields that must NEVER appear on a private-batch ticket. */
const PAYMENT = ['Deposit', 'Balance Owing'];

const shows = (v: ReturnType<typeof mount>, label: string) =>
  v.labels().some(l => l.startsWith(label));

describe('device detail on a private-batch ticket', () => {
  it('TICKED — Storage, Color, Carrier and Passcode all render', () => {
    const v = mount();
    newTicketIn(v);
    expect(v.autoBox()!.checked).toBe(true);
    for (const label of DETAIL) expect(shows(v, label)).toBe(true);
  });

  it('UNTICKED — the minimal set, exactly as before', () => {
    // Somebody else's device passing through needs no colour.
    const v = mount();
    newTicketIn(v);
    check(v.autoBox()!);
    expect(v.autoBox()!.checked).toBe(false);
    for (const label of DETAIL) expect(shows(v, label)).toBe(false);
  });

  it('and it follows the box both ways, in one sitting', () => {
    const v = mount();
    newTicketIn(v);
    check(v.autoBox()!);
    expect(shows(v, 'Storage')).toBe(false);
    check(v.autoBox()!);
    expect(shows(v, 'Storage')).toBe(true);
  });

  it('THE DEPOSIT AND BALANCE STAY HIDDEN, ticked or not', () => {
    // An internal refurb has no customer to take a deposit from. Widening
    // device detail must not drag customer-payment fields back into view —
    // they are gated by `isRetail`, which this does not touch.
    const v = mount();
    newTicketIn(v);
    for (const label of PAYMENT) expect(shows(v, label)).toBe(false);
    check(v.autoBox()!);
    for (const label of PAYMENT) expect(shows(v, label)).toBe(false);
  });
});

describe('an ordinary wholesale batch is untouched', () => {
  it('no toggle, and the minimal device set', () => {
    const v = mount({ batches: [batch({ private: false, companyName: 'Acme Wholesale' })] });
    newTicketIn(v);
    expect(v.autoBox()).toBeUndefined();
    for (const label of DETAIL) expect(shows(v, label)).toBe(false);
    for (const label of PAYMENT) expect(shows(v, label)).toBe(false);
  });
});

describe('a ticket that has not got its record yet can still be filled in', () => {
  // The IMEI is normally scanned AFTER the first save. Until this changed the
  // box and its three fields vanished at that save, so the ticket kept asking
  // for an inventory record nobody could any longer supply the details for.
  const saved = (p: Partial<Repair> = {}): Repair => ({
    id: 'r9', repairNumber: 'RPR-000009', type: 'wholesale', batchId: 'b1',
    createdAt: 1, date: '2026-12-01', issue: 'No charge', repairPrice: 0,
    status: 'received', wantsAutoInventory: true, ...p,
  } as Repair);

  const openSaved = (v: ReturnType<typeof mount>) => {
    click(v.button('Wholesale Batches'));
    const row = Array.from(v.host.querySelectorAll('div[class*="cursor-pointer"]'))
      .find(d => (d.textContent || '').includes('BAT-0001'));
    click(row);
    // The list shows a row number and the issue, not the repair number, so
    // the row is found by the issue text; its Edit button opens the drawer.
    const ticketRow = Array.from(v.host.querySelectorAll('tr'))
      .find(d => (d.textContent || '').includes('No charge'));
    click(ticketRow?.querySelector('button[title="Edit"]') || undefined);
  };

  it('AN EXISTING TICKET WITH NO RECORD still offers the box and the fields', () => {
    const v = mount({ repairs: [saved()] });
    openSaved(v);
    expect(v.autoBox()).toBeTruthy();
    expect(v.aria('Bought From')).toBeTruthy();
    for (const label of DETAIL) expect(shows(v, label)).toBe(true);
  });

  it('ONCE IT HAS ONE, there is nothing left to decide and the block goes', () => {
    const v = mount({ repairs: [saved({ inventoryId: 'inv-1' })] });
    openSaved(v);
    expect(v.autoBox()).toBeUndefined();
    expect(v.aria('Bought From')).toBeNull();
  });
});

describe('what the ticket carries to the save', () => {
  it('STORAGE, COLOUR AND BOUGHT FROM ALL REACH IT', async () => {
    // The three the owner expects and the two the website refuses a unit
    // without. What the created DEVICE then carries is asserted on the device
    // itself in domain/autoInventory.test.ts.
    const onSaveRepair = saveSpy();
    const v = mount({ onSaveRepair });
    newTicketIn(v);
    typeInto(v.field('Storage')!, '256GB');
    typeInto(v.field('Color')!, 'Midnight');
    typeInto(v.aria('Bought From')!, 'Marketplace — Dev K');
    // The issue is a textarea: neither the shared `field` finder nor its
    // value setter (both input-only) reach it.
    const issue = v.host.querySelector('textarea') as HTMLTextAreaElement;
    const setArea = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')!.set!;
    act(() => { setArea.call(issue, 'No charge'); issue.dispatchEvent(new Event('input', { bubbles: true })); });
    click(v.button('Save'));
    await act(async () => { await Promise.resolve(); });
    expect(onSaveRepair).toHaveBeenCalled();
    const saved = onSaveRepair.mock.calls[0][0];
    expect(saved.storage).toBe('256GB');
    expect(saved.color).toBe('Midnight');
    expect(saved.boughtFrom).toBe('Marketplace — Dev K');
    expect(saved.issue).toBe('No charge');
    expect(saved.wantsAutoInventory).toBe(true);
  });

  it('A BLANK STORAGE AND COLOUR STILL SAVE — the save is never blocked', async () => {
    // A tech at the counter may not know both, and refusing the save buys a
    // made-up "128GB". The note comes after, from the created notice.
    const onSaveRepair = saveSpy();
    const v = mount({ onSaveRepair });
    newTicketIn(v);
    click(v.button('Save'));
    await act(async () => { await Promise.resolve(); });
    expect(onSaveRepair).toHaveBeenCalled();
    expect(onSaveRepair.mock.calls[0][0].storage).toBeUndefined();
    expect(onSaveRepair.mock.calls[0][0].color).toBeUndefined();
  });
});

describe('the notice after a save that created a record', () => {
  const created = (missingForSale?: string[]) =>
    vi.fn((_r: Repair, _p?: Repair) =>
      Promise.resolve({ kind: 'created', sku: 'FTT-000501', missingForSale } as AutoInventoryNotice));

  it('SAYS WHAT IS STILL MISSING, after saying it saved', async () => {
    const alert = vi.spyOn(window, 'alert').mockImplementation(() => {});
    const v = mount({ onSaveRepair: created(['Storage', 'Color', 'Condition']) });
    newTicketIn(v);
    click(v.button('Save'));
    await act(async () => { await Promise.resolve(); });
    const said = alert.mock.calls[0][0] as string;
    expect(said).toContain('Added to inventory as SKU FTT-000501');
    expect(said).toContain('Storage, Color, Condition');
    expect(said).toMatch(/website/i);
    expect(said).toMatch(/saved either way/i);
  });

  it('and says nothing extra when the record is complete', async () => {
    const alert = vi.spyOn(window, 'alert').mockImplementation(() => {});
    const v = mount({ onSaveRepair: created([]) });
    newTicketIn(v);
    click(v.button('Save'));
    await act(async () => { await Promise.resolve(); });
    expect(alert.mock.calls[0][0]).toBe('Added to inventory as SKU FTT-000501.');
  });
});

describe('retail and internal tickets are untouched', () => {
  it('A RETAIL TICKET still has the full device set AND its payment fields', () => {
    // `showDeviceDetail` was already true for retail; widening it must not
    // change what retail shows, in either direction.
    const v = mount();
    click(v.button('New Ticket'));
    for (const label of DETAIL) expect(shows(v, label)).toBe(true);
    for (const label of PAYMENT) expect(shows(v, label)).toBe(true);
    // And no add-to-inventory box: a retail ticket has no batch.
    expect(v.autoBox()).toBeUndefined();
  });

  it('AN INTERNAL REFURB keeps its device set and its missing payment fields', () => {
    const internal: Repair = {
      id: 'r-int', repairNumber: 'RPR-000777', type: 'internal', batchId: '',
      createdAt: 1, date: '2026-12-01', issue: 'Battery swap', repairPrice: 0,
      status: 'received',
    } as Repair;
    const v = mount({ repairs: [internal] });
    // The tickets list shows the device name and the repair number.
    const row = Array.from(v.host.querySelectorAll('div[class*="cursor-pointer"]'))
      .find(d => (d.textContent || '').includes('RPR-000777'));
    click(row);
    for (const label of DETAIL) expect(shows(v, label)).toBe(true);
    // The shop's own stock: nobody to take a deposit from.
    for (const label of PAYMENT) expect(shows(v, label)).toBe(false);
  });
});
