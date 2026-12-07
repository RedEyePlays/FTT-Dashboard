// @vitest-environment happy-dom
import React from 'react';
import { describe, it, expect } from 'vitest';
import { createRoot } from 'react-dom/client';
import { act } from 'react';
import { CartSaleView } from './CartSaleView';
import { InventoryItem, Location } from '../types';

/**
 * SELLING A DEVICE THAT IS AT THE OTHER SHOP (multi-store stage 6).
 *
 * The Inventory GRID is now scoped to one store. Quick Sale's picker is
 * deliberately not: Mississauga selling a phone that is sitting in Brampton is
 * a real transaction — it is mid-transfer, or the customer is collecting there
 * — and a refusal at the counter turns a sale into a lost sale.
 *
 * So it is the fourth acknowledge-don't-block gate, beside $0 price,
 * listed-elsewhere and open-repair. What these pin is the pair a "just block
 * it" change would break: THE DEVICE IS STILL ADDABLE AND STILL SELLABLE, and
 * the warning NAMES THE SHOP rather than saying "another store".
 */

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const MISS = 'loc-miss';
const BRAM = 'loc-bram';
const locations: Location[] = [
  { id: MISS, name: 'Mississauga', active: true, isDefault: true, createdAt: 1 },
  { id: BRAM, name: 'Brampton', active: true, createdAt: 2 },
];

const dev = (p: Partial<InventoryItem> = {}): InventoryItem => ({
  id: 'd1', kind: 'device', sku: 'FTT-000101', date: '2026-01-01', item: 'iPhone 14',
  imei: '', boughtFrom: '', purchaseCost: 100, repairCost: 0, soldDate: '', soldTo: '',
  salePrice: 0, notes: '', deviceType: 'Phone', targetSalePrice: 300, deviceStatus: 'ready', ...p,
});

const here = dev({ id: 'h1', sku: 'FTT-000101', item: 'iPhone 14 Here', locationId: MISS });
const there = dev({ id: 't1', sku: 'FTT-000202', item: 'iPhone 15 There', locationId: BRAM });

function mount(ui: React.ReactElement) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  act(() => { root.render(ui); });
  return {
    host,
    text: () => host.textContent || '',
    button: (label: string) => Array.from(host.querySelectorAll('button')).find(b => (b.textContent || '').includes(label)),
    unmount: () => { act(() => root.unmount()); host.remove(); },
  };
}

const setNative = (el: HTMLInputElement, v: string) => act(() => {
  Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(el, v);
  el.dispatchEvent(new Event('input', { bubbles: true }));
});

/** Mount the till and put one device in the cart by searching its SKU. */
const withLine = (sku: string, name: string, props: Record<string, unknown> = {}) => {
  const m = mount(
    <CartSaleView
      inventory={[here, there]} onComplete={() => {}}
      locations={locations} activeLocationId={MISS} {...props}
    />,
  );
  const scan = m.host.querySelector('input[placeholder*="Scan"], input[placeholder*="scan"]') as HTMLInputElement;
  setNative(scan, sku);
  const add = m.button(name);
  expect(add, `"${name}" was not offered in the picker`).toBeTruthy();
  act(() => { (add as HTMLButtonElement).click(); });
  return m;
};

/** The acknowledgement box, and the label it sits in. */
const ackBox = (host: HTMLElement) => {
  const label = Array.from(host.querySelectorAll('label')).find(l => (l.textContent || '').includes('Sell anyway'));
  return { label, box: label?.querySelector('input[type="checkbox"]') as HTMLInputElement | undefined };
};
const completeBtn = (host: HTMLElement) =>
  Array.from(host.querySelectorAll('button')).find(b => (b.textContent || '').includes('Complete Sale')) as HTMLButtonElement;

describe('the other store’s device is still sellable', () => {
  it('IT IS STILL IN THE PICKER — the search is not scoped', () => {
    // If this ever becomes a wall, the sale is simply lost: the person at the
    // counter cannot find a phone the company owns.
    const m = withLine('FTT-000202', 'iPhone 15 There');
    expect(m.text()).toContain('iPhone 15 There');
    m.unmount();
  });

  it('and the warning NAMES BRAMPTON, not “another store”', () => {
    const m = withLine('FTT-000202', 'iPhone 15 There');
    expect(m.text()).toContain('At another store');
    expect(m.text()).toContain('is at Brampton, not at this one');
    m.unmount();
  });

  it('checkout waits for the tick, then goes through', () => {
    const m = withLine('FTT-000202', 'iPhone 15 There');
    expect(completeBtn(m.host).disabled).toBe(true);
    const { box } = ackBox(m.host);
    expect(box).toBeTruthy();
    act(() => { box!.click(); });
    // NOT a refusal: ticked, and the sale completes like any other.
    expect(completeBtn(m.host).disabled).toBe(false);
    m.unmount();
  });
});

describe('it stays quiet when it should', () => {
  it('this store’s own device raises nothing', () => {
    const m = withLine('FTT-000101', 'iPhone 14 Here');
    expect(m.text()).not.toContain('At another store');
    expect(completeBtn(m.host).disabled).toBe(false);
    m.unmount();
  });

  it('A SINGLE-STORE WORKSPACE NEVER SEES IT — not even for a tagged row', () => {
    // `there` carries a locationId from before the second shop closed, or
    // from a backfill. With one store there is no other store to be at.
    const m = withLine('FTT-000202', 'iPhone 15 There', {
      locations: [locations[0]], activeLocationId: MISS,
    });
    expect(m.text()).not.toContain('At another store');
    expect(completeBtn(m.host).disabled).toBe(false);
    m.unmount();
  });

  it('and neither does a workspace with no store list at all', () => {
    const m = withLine('FTT-000202', 'iPhone 15 There', { locations: [], activeLocationId: '' });
    expect(m.text()).not.toContain('At another store');
    expect(completeBtn(m.host).disabled).toBe(false);
    m.unmount();
  });

  it('an UNTAGGED device belongs to the default store, so standing there is quiet', () => {
    const m = withLine('FTT-000303', 'Untagged Phone', {
      inventory: [dev({ id: 'u1', sku: 'FTT-000303', item: 'Untagged Phone' })],
    });
    expect(m.text()).not.toContain('At another store');
    m.unmount();
  });

  it('…and standing at the OTHER shop, the same untagged device warns', () => {
    const m = withLine('FTT-000303', 'Untagged Phone', {
      inventory: [dev({ id: 'u1', sku: 'FTT-000303', item: 'Untagged Phone' })],
      activeLocationId: BRAM,
    });
    expect(m.text()).toContain('is at Mississauga, not at this one');
    m.unmount();
  });
});
