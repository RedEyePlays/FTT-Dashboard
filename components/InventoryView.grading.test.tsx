// @vitest-environment happy-dom
import React from 'react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { createRoot } from 'react-dom/client';
import { act } from 'react';
import { InventoryView } from './InventoryView';
import { InventoryItem } from '../types';
import { UNGRADED_FILTER } from '../domain/deviceSpecs';

/**
 * THE GRADE IS BACK IN FRONT OF SOMEBODY.
 *
 * The Condition column was hidden by default on every tab, and the item form
 * seeded "Good" on an untouched record. Together those meant a grade was
 * written by nobody and read by nobody — which is how a shelf fills up with
 * phones carrying a grade that was never assessed.
 *
 * THE COLUMN-VISIBILITY TRAP is why the change is made in the per-tab lists
 * and not in `DEFAULT_HIDDEN`: that constant is also the yardstick for
 * "has this owner customised their columns", and moving it flips every
 * untouched browser onto a different branch. InventoryView.columns.test.tsx
 * guards that and must keep passing untouched.
 */

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const device = (p: Partial<InventoryItem> = {}): InventoryItem => ({
  id: `d${Math.random()}`, kind: 'device', sku: 'PHN-000001', date: '2026-08-01',
  item: 'iPhone 13', imei: '', boughtFrom: '', purchaseCost: 0, repairCost: 0,
  soldDate: '', soldTo: '', salePrice: 0, notes: '', deviceType: 'Phone',
  deviceStatus: 'ready', condition: 'Good', ...p,
});

function mount(ui: React.ReactElement) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  act(() => { root.render(ui); });
  return {
    host,
    headers: () => Array.from(host.querySelectorAll('th')).map(t => (t.textContent || '').trim()),
    // The Item cell is an editable input, so a row's name is read off its
    // VALUE, not its text content — and a row has several inputs (date, SKU,
    // IMEI…), so all of them are collected and matched against.
    rowValues: () => Array.from(host.querySelectorAll('tbody tr')).map(tr =>
      Array.from(tr.querySelectorAll('input')).map(i => (i as HTMLInputElement).value)),
    rowNames: function () {
      return (this as any).rowValues().flat() as string[];
    },
    button: (label: string) => Array.from(host.querySelectorAll('button'))
      .find(b => (b.textContent || '').includes(label)) as HTMLButtonElement | undefined,
    text: () => host.textContent || '',
    unmount: () => { act(() => root.unmount()); host.remove(); },
  };
}

const view = (props: Partial<React.ComponentProps<typeof InventoryView>> = {}) => (
  <InventoryView
    inventory={[device()]} deviceBuyers={[]} activity={[]} section="phones"
    onSelectSection={() => {}} onSave={() => {}} onUpdate={() => {}} onDelete={() => {}}
    onGenerateSku={async () => 'PHN-000002'} {...props}
  />
);

beforeEach(() => { localStorage.clear(); });

describe('the Condition column is visible by default again', () => {
  for (const section of ['phones', 'other', 'sold', 'intransit'] as const) {
    it(`shows it on ${section} with no saved layout`, () => {
      const rows = section === 'sold'
        ? [device({ soldDate: '2026-09-01', deviceStatus: 'sold' })]
        : section === 'intransit'
          ? [device({ inTransferId: 't1' })]
          : [device({ deviceType: section === 'other' ? 'Tablet' : 'Phone' })];
      const v = mount(view({ inventory: rows, section }));
      expect(v.headers()).toContain('Condition');
      v.unmount();
    });
  }

  it('but NOT on Laptops — a laptop has no condition at all', () => {
    const v = mount(view({ inventory: [device({ deviceType: 'Laptop' })], section: 'laptops' }));
    expect(v.headers()).not.toContain('Condition');
    v.unmount();
  });

  it('A GENUINELY CUSTOMISED LEGACY LAYOUT STILL WINS and keeps it hidden', () => {
    // Somebody who trimmed the old single Devices tab made that choice. A
    // reason to show the column by default is not a reason to override them.
    localStorage.setItem('inv_hidden_cols_v2',
      JSON.stringify({ device: ['condition', 'color'], accessory: [] }));
    const v = mount(view({ inventory: [device()], section: 'phones' }));
    expect(v.headers()).not.toContain('Condition');
    v.unmount();
  });
});

describe('ungraded units are visible as a state, not as a blank cell', () => {
  it('a unit with no grade reads Ungraded', () => {
    const v = mount(view({ inventory: [device({ condition: '' })], section: 'phones' }));
    const grades = Array.from(v.host.querySelectorAll('tbody select'))
      .map(s => (s as HTMLSelectElement).value);
    expect(grades).toContain('');
    expect(v.text()).toContain('Ungraded');
    v.unmount();
  });

  it('a unit stored as "Like New" reads as Excellent, and the record is untouched', () => {
    const onUpdate = vi.fn();
    const v = mount(view({ inventory: [device({ condition: 'Like New' })], section: 'phones', onUpdate }));
    const grade = Array.from(v.host.querySelectorAll('tbody select'))
      .map(s => s as HTMLSelectElement)
      .find(s => Array.from(s.options).some(o => o.value === 'For Parts'))!;
    expect(grade.value).toBe('Excellent');
    // RENDERING IT IS NOT REWRITING IT. Nothing is written unless somebody
    // chooses a grade.
    expect(onUpdate).not.toHaveBeenCalled();
    v.unmount();
  });

  it('the grade dropdown offers the five sale grades, not "Like New"', () => {
    const v = mount(view({ inventory: [device()], section: 'phones' }));
    const grade = Array.from(v.host.querySelectorAll('tbody select'))
      .map(s => s as HTMLSelectElement)
      .find(s => Array.from(s.options).some(o => o.value === 'For Parts'))!;
    expect(Array.from(grade.options).map(o => o.value))
      .toEqual(['', 'New', 'Excellent', 'Good', 'Fair', 'For Parts']);
    v.unmount();
  });
});

describe('the Ungraded quick filter', () => {
  const rows = [
    device({ id: 'blank', item: 'Ungraded phone', condition: '' }),
    device({ id: 'unknown', item: 'Mint phone', condition: 'Mint' }),
    device({ id: 'legacy', item: 'Like New phone', condition: 'Like New' }),
    device({ id: 'graded', item: 'Good phone', condition: 'Good' }),
    device({ id: 'laptop', item: 'Dell XPS', deviceType: 'Laptop', condition: '' }),
  ];

  it('collects exactly the units somebody has to look at', () => {
    const v = mount(view({ inventory: rows, section: 'phones', openWithStatusFilter: UNGRADED_FILTER }));
    const names = v.rowNames();
    expect(names).toContain('Ungraded phone');
    // A word that is no longer a grade is ungraded — nothing guesses at the
    // nearest one.
    expect(names).toContain('Mint phone');
    expect(names).not.toContain('Good phone');
    // 'Like New' IS graded; it reads as Excellent.
    expect(names).not.toContain('Like New phone');
    v.unmount();
  });

  it('is a FILTER, not a wall — everything is still there without it', () => {
    const v = mount(view({ inventory: rows, section: 'phones' }));
    const names = v.rowNames();
    expect(names).toContain('Good phone');
    expect(names).toContain('Ungraded phone');
    v.unmount();
  });

  it('is offered in the Filters menu', () => {
    const v = mount(view({ inventory: rows, section: 'phones' }));
    const filters = v.button('Filters');
    if (filters) act(() => { filters.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    const options = Array.from(v.host.querySelectorAll('option')).map(o => (o as HTMLOptionElement).value);
    expect(options).toContain(UNGRADED_FILTER);
    v.unmount();
  });
});

/**
 * "WHY ISN'T THIS ON SHOPIFY?" — the one-device answer.
 *
 * The Settings panel counts the shelf; this is for the phone somebody is
 * holding while a customer asks why they cannot find it on the website.
 */
describe('why a device is not on Shopify', () => {
  const openMenuFor = (host: HTMLElement) => {
    const btn = Array.from(host.querySelectorAll('button'))
      .find(b => b.title === 'More actions')!;
    act(() => { btn.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
  };
  const clickWhy = (host: HTMLElement) => {
    const entry = Array.from(host.querySelectorAll('button'))
      .find(b => (b.textContent || '').includes('Why not on Shopify?'));
    expect(entry).toBeTruthy();
    act(() => { entry!.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
  };

  const listable = device({
    item: 'iPhone 15 Pro', storage: '128GB', color: 'Blue',
    condition: 'Good', targetSalePrice: 650, deviceStatus: 'ready',
  });

  it('is offered on a device row', () => {
    const v = mount(view({ inventory: [listable], section: 'phones' }));
    openMenuFor(v.host);
    expect(v.text()).toContain('Why not on Shopify?');
    v.unmount();
  });

  it('names the reason and what to do about it', () => {
    const v = mount(view({ inventory: [device({ ...listable, color: '' })], section: 'phones' }));
    openMenuFor(v.host);
    clickWhy(v.host);
    expect(v.text()).toContain('Not listed — no colour');
    expect(v.text()).toMatch(/Fill in the colour/);
    v.unmount();
  });

  it('and says so when the device IS listed', () => {
    // FTT-000828's shape: no deviceType, no brand, no model.
    const v = mount(view({ inventory: [listable], section: 'phones' }));
    openMenuFor(v.host);
    clickWhy(v.host);
    expect(v.text()).toContain('This one is listed');
    v.unmount();
  });

  it('reports only the FIRST failure, matching the Settings count', () => {
    // Counted once there, explained once here — or the number and the
    // sentence disagree, which is the whole problem this PR is about.
    const v = mount(view({
      inventory: [device({ ...listable, deviceStatus: 'pending_repair', color: '', condition: '' })],
      section: 'phones',
    }));
    openMenuFor(v.host);
    clickWhy(v.host);
    expect(v.text()).toContain('Not listed — not ready');
    expect(v.text()).not.toContain('no colour');
    v.unmount();
  });
});

describe('a sold device answers "sold"', () => {
  it('rather than being described as not ready', () => {
    // The panel reported hundreds of long-sold handsets as "not ready",
    // which reads as a bug to anybody who knows the stock.
    const v = mount(view({
      inventory: [device({
        item: 'iPhone 15 Pro', storage: '128GB', color: 'Blue', condition: 'Good',
        targetSalePrice: 650, deviceStatus: 'sold', soldDate: '2026-01-01',
      })],
      section: 'sold',
    }));
    const btn = Array.from(v.host.querySelectorAll('button')).find(b => b.title === 'More actions')!;
    act(() => { btn.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    const entry = Array.from(v.host.querySelectorAll('button'))
      .find(b => (b.textContent || '').includes('Why not on Shopify?'))!;
    act(() => { entry.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    expect(v.text()).toContain('Not listed — sold');
    expect(v.text()).not.toContain('not ready');
    v.unmount();
  });
});
