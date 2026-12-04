// @vitest-environment happy-dom
import React from 'react';
import { describe, it, expect } from 'vitest';
import { createRoot } from 'react-dom/client';
import { act } from 'react';
import { CartSaleView } from './CartSaleView';
import { InventoryItem } from '../types';

// Item 8 of the layaway-completion batch: the deposit field must be off by
// default, and Quick Sale must gain no other new field from this batch.

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

function mount(ui: React.ReactElement) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  act(() => { root.render(ui); });
  return { host, unmount: () => { act(() => root.unmount()); host.remove(); } };
}

describe('CartSaleView layaway toggle', () => {
  it('hides the deposit field by default, and reveals it only once the toggle is switched on', () => {
    const { host, unmount } = mount(<CartSaleView inventory={[]} onComplete={() => {}} />);

    expect(host.textContent).not.toContain('Deposit / partial payment');
    expect(host.textContent).toContain('Layaway / partial payment');

    const toggle = Array.from(host.querySelectorAll('button')).find(b => b.textContent?.includes('Layaway / partial payment')) as HTMLButtonElement;
    expect(toggle).toBeTruthy();
    act(() => { toggle.click(); });

    expect(host.textContent).toContain('Deposit / partial payment');
    unmount();
  });
});

/* ======================================================================== *
 * THE TAXABLE CHECKBOX THAT LOOKED ACTIVE AND DID NOTHING
 * ======================================================================== */

/**
 * The decision these pin: on an untaxed sale the control stays ENABLED and is
 * MARKED, rather than being disabled or hidden.
 *
 * Disabling it would block something legitimate — a cashier ticks lines on a
 * cash sale and then switches to card, and the flags have to be settable while
 * the sale is still cash. Hiding it would make a control the owner needs in a
 * second vanish and reappear as the payment method changes under them. So the
 * assertions below are deliberately about the box being clickable AND labelled,
 * which is the pair a "just disable it" change would break.
 */
const dev = (p: Partial<InventoryItem> = {}): InventoryItem => ({
  id: 'd1', kind: 'device', sku: 'FTT-000101', date: '2026-01-01', item: 'iPhone 14',
  imei: '', boughtFrom: '', purchaseCost: 100, repairCost: 0, soldDate: '', soldTo: '',
  salePrice: 0, notes: '', deviceType: 'Phone', targetSalePrice: 300, deviceStatus: 'ready', ...p,
});

describe('the Taxable control on an untaxed sale', () => {
  /** Mount Quick Sale and put one device in the cart. */
  const withLine = () => {
    const m = mount(<CartSaleView inventory={[dev()]} onComplete={() => {}} />);
    const scan = m.host.querySelector('input[placeholder*="Scan"], input[placeholder*="scan"]') as HTMLInputElement;
    const setNative = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!;
    act(() => { setNative.call(scan, 'FTT-000101'); scan.dispatchEvent(new Event('input', { bubbles: true })); });
    const add = Array.from(m.host.querySelectorAll('button')).find(b => (b.textContent || '').includes('iPhone 14'));
    act(() => { (add as HTMLButtonElement).click(); });
    return m;
  };

  /** The per-line Taxable checkbox, and the label it sits in. */
  const taxBox = (host: HTMLElement) => {
    const label = Array.from(host.querySelectorAll('label')).find(l => (l.textContent || '').includes('Taxable'));
    return { label, box: label?.querySelector('input[type="checkbox"]') as HTMLInputElement | undefined };
  };

  it('says it is not applying to this sale, and why', () => {
    const m = withLine();
    const { label } = taxBox(m.host);
    expect(label).toBeTruthy();
    expect(label!.textContent).toContain('no tax on this cash sale');
    expect(label!.getAttribute('title')).toContain('still saved');
    m.unmount();
  });

  it('IS STILL CLICKABLE, AND STILL RECORDS THE FLAG — not disabled', () => {
    const m = withLine();
    const { box } = taxBox(m.host);
    expect(box).toBeTruthy();
    // The thing a "just disable it" change would break.
    expect(box!.disabled).toBe(false);
    expect(box!.checked).toBe(true);
    act(() => { box!.click(); });
    expect(taxBox(m.host).box!.checked).toBe(false);
    act(() => { taxBox(m.host).box!.click(); });
    expect(taxBox(m.host).box!.checked).toBe(true);
    m.unmount();
  });

  it('the summary says WHY tax is zero, not just that it is', () => {
    const m = withLine();
    expect(m.host.textContent).toContain('Tax (none — no tax on this cash sale)');
    m.unmount();
  });

  it('switching to card un-marks the control and charges tax', () => {
    const m = withLine();
    // The payment method is a row of buttons, not a select.
    const card = Array.from(m.host.querySelectorAll('button')).find(b => (b.textContent || '').trim() === 'Card');
    expect(card).toBeTruthy();
    act(() => { (card as HTMLButtonElement).click(); });

    const { label, box } = taxBox(m.host);
    expect(label!.textContent).not.toContain('no tax on this');
    expect(label!.getAttribute('title')).toBeNull();
    expect(box!.disabled).toBe(false);
    expect(m.host.textContent).toContain('Tax (13%)');
    m.unmount();
  });
});
