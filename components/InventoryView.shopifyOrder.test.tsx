// @vitest-environment happy-dom
import React from 'react';
import { describe, it, expect } from 'vitest';
import { createRoot } from 'react-dom/client';
import { act } from 'react';
import { InventoryView } from './InventoryView';
import { InventoryItem } from '../types';

/**
 * WHICH PHYSICAL PHONE DOES THIS WEBSITE ORDER WANT?
 *
 * A Shopify order reserves one SPECIFIC handset (functions/src/shopifyOrders.ts),
 * and the whole point of doing it that way is that somebody can walk to the
 * shelf and pick that one. If the shelf does not say which, the allocation is
 * correct and useless.
 *
 * THE PLACEMENT IS THE DECISION HERE. The obvious home is the Status cell,
 * beside "Reserved" — and it would be invisible, because the Status column is
 * HIDDEN BY DEFAULT (see DEVICE_COLS). So the chip rides on the Item cell,
 * which is always shown, next to the listed-elsewhere icon that is there for
 * the same reason.
 *
 * And unlike that icon, it carries TEXT: "Best Buy" is a site nobody has to
 * type, but "#1042" is what gets written on the box, and a tooltip is no use
 * on the phone somebody is holding while they pack.
 */

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const device = (p: Partial<InventoryItem> = {}): InventoryItem => ({
  id: 'dev-1', kind: 'device', sku: 'PHN-000001', date: '2026-08-01', item: 'iPhone 13',
  imei: '', boughtFrom: '', purchaseCost: 0, repairCost: 0,
  soldDate: '', soldTo: '', salePrice: 0, notes: '', deviceStatus: 'ready', ...p,
});

function mount(ui: React.ReactElement) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  act(() => { root.render(ui); });
  return { host, unmount: () => { act(() => root.unmount()); host.remove(); } };
}

const view = (props: Partial<React.ComponentProps<typeof InventoryView>> = {}) => (
  <InventoryView
    inventory={[device()]} deviceBuyers={[]} activity={[]} section="phones"
    onSelectSection={() => {}} onSave={() => {}} onUpdate={() => {}} onDelete={() => {}}
    onGenerateSku={async () => 'PHN-000002'} {...props}
  />
);

const orderChip = (host: HTMLElement) =>
  Array.from(host.querySelectorAll('span')).find(s => s.title?.startsWith('Online order'));

const reserved = device({
  deviceStatus: 'reserved', shopifyOrderId: '5550001', shopifyOrderName: '#1042',
});

describe('InventoryView — Shopify order chip', () => {
  it('shows the order number on a unit a website order has claimed', () => {
    const { host, unmount } = mount(view({ inventory: [reserved] }));

    const chip = orderChip(host);
    expect(chip).toBeTruthy();
    // THE NUMBER IS IN THE CELL, not only in a tooltip: it is what somebody
    // copies onto the shipping label, and on a phone there is no hover.
    expect(chip!.textContent).toBe('#1042');
    expect(chip!.title).toBe('Online order #1042');
    expect(chip!.getAttribute('aria-label')).toBe('Online order #1042');
    unmount();
  });

  it('lives on the ALWAYS-VISIBLE Item cell, not the hidden Status column', () => {
    const { host, unmount } = mount(view({ inventory: [reserved] }));
    const cell = orderChip(host)!.closest('td')!;
    // The Item cell is the one holding the editable item name.
    expect((cell.querySelector('input') as HTMLInputElement).value).toBe('iPhone 13');
    unmount();
  });

  it('is green — distinct from the blue "listed elsewhere" flag', () => {
    // Blue says where a device COULD go; green says where it IS going.
    const { host, unmount } = mount(view({ inventory: [reserved] }));
    const chip = orderChip(host)!;
    expect(chip.className).toContain('bg-emerald-100');
    expect(chip.className).not.toContain('bg-blue-100');
    unmount();
  });

  it('shows nothing at all on an ordinary unit', () => {
    const { host, unmount } = mount(view({ inventory: [device()] }));
    expect(orderChip(host)).toBeFalsy();
    unmount();
  });

  it('coexists with the listed-elsewhere icon rather than replacing it', () => {
    // A unit can be mid-delist: the order has claimed it and a hand-ticked
    // eBay listing is still live. Both flags have to show.
    const { host, unmount } = mount(view({
      inventory: [device({ ...reserved, listedPlatforms: ['ebay'] })],
    }));
    expect(orderChip(host)).toBeTruthy();
    expect(Array.from(host.querySelectorAll('span'))
      .some(s => s.title?.includes('Also listed elsewhere'))).toBe(true);
    unmount();
  });
});
