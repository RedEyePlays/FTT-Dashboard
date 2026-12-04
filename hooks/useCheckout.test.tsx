// @vitest-environment happy-dom
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createRoot } from 'react-dom/client';
import { act } from 'react';
import { useCheckout } from './useCheckout';
import { InventoryItem } from '../types';

// The bug this guards against: handleCheckout writes the whole sale
// (transaction, device sold-marking, accessory stock decrement, cash-drawer
// effect via App.tsx's onComplete) with no re-entrancy guard, so a second
// call while the first is still in flight — an awaited custom-device SKU
// generation is the deterministic case, a laggy double-tap is the everyday
// one — runs the entire sale twice. onComplete firing exactly once is the
// hook's actual contract: App.tsx's handleSellCart (the real DB write, cash
// movement, and stock decrement) runs once per onComplete call, so "onComplete
// called once" is equivalent to "exactly one transaction, one cash movement,
// one stock decrement."

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const device: InventoryItem = {
  id: 'dev-1', kind: 'device', sku: 'FTT-0001', date: '2026-01-01', item: 'iPhone 13',
  imei: '123456789012345', boughtFrom: '', purchaseCost: 100, repairCost: 0,
  deviceType: 'Phone', condition: 'Good', targetSalePrice: 300,
  soldDate: '', soldTo: '', salePrice: 0, notes: '',
};

function Harness({ inventory, onComplete, onGenerateSku, persist, onReady }: {
  inventory: InventoryItem[];
  onComplete: (p: any) => void;
  onGenerateSku?: (t?: any) => Promise<string>;
  persist?: { workspaceId: string; userId: string } | null;
  onReady: (cx: ReturnType<typeof useCheckout>) => void;
}) {
  const cx = useCheckout({ inventory, onComplete, onGenerateSku, persist });
  onReady(cx);
  return null;
}

function mount(props: {
  inventory?: InventoryItem[];
  onComplete: (p: any) => void;
  onGenerateSku?: (t?: any) => Promise<string>;
  persist?: { workspaceId: string; userId: string } | null;
}) {
  let cx!: ReturnType<typeof useCheckout>;
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  act(() => {
    root.render(<Harness inventory={props.inventory ?? [device]} onComplete={props.onComplete} onGenerateSku={props.onGenerateSku} persist={props.persist} onReady={c => { cx = c; }} />);
  });
  return { get cx() { return cx; }, unmount: () => { act(() => root.unmount()); host.remove(); } };
}

describe('useCheckout Quick Sale search', () => {
  it('finds the same device typing either the short (prefix-stripped label) or full SKU form', () => {
    // device.sku is 'FTT-0001'; the printed shelf label shows just '0001'
    // (services/labelLayout.ts's shortLabelSku, display-only) — staff need to
    // be able to type either off the shelf and land on the same device.
    const onComplete = vi.fn();
    const h = mount({ onComplete });

    act(() => { h.cx.setSearch('0001'); });
    expect(h.cx.availableDevices.map(d => d.id)).toEqual(['dev-1']);

    act(() => { h.cx.setSearch('FTT-0001'); });
    expect(h.cx.availableDevices.map(d => d.id)).toEqual(['dev-1']);

    h.unmount();
  });
});

describe('useCheckout re-entrancy guard', () => {
  it('two overlapping handleCheckout calls (racing an awaited SKU generation) complete the sale only once', async () => {
    // A custom device flagged addToInventory is the one deterministic async
    // gap inside handleCheckout itself (await onGenerateSku) — the exact
    // window a second call could slip through before the ref guard existed.
    const onComplete = vi.fn();
    let resolveSku!: (v: string) => void;
    const onGenerateSku = vi.fn(() => new Promise<string>(res => { resolveSku = res; }));
    const h = mount({ onComplete, onGenerateSku });

    act(() => {
      h.cx.setCustom({ ...h.cx.custom, name: 'Custom iPhone', category: 'device', unitPrice: '250', addToInventory: true });
    });
    act(() => { h.cx.addCustomItem(); });

    let p1!: Promise<void>;
    let p2!: Promise<void>;
    await act(async () => {
      p1 = h.cx.handleCheckout();
      // Fired while p1 is still awaiting onGenerateSku — exactly the race.
      p2 = h.cx.handleCheckout();
      resolveSku('SKU-DUP-1');
      await Promise.all([p1, p2]);
    });

    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(onGenerateSku).toHaveBeenCalledTimes(1);
    h.unmount();
  });

  it('a rapid double-invocation with no internal await also completes the sale only once', async () => {
    const onComplete = vi.fn();
    const h = mount({ onComplete });

    act(() => { h.cx.addDevice(device); });

    await act(async () => {
      const p1 = h.cx.handleCheckout();
      const p2 = h.cx.handleCheckout();
      await Promise.all([p1, p2]);
    });

    expect(onComplete).toHaveBeenCalledTimes(1);
    h.unmount();
  });

  it('the guard releases after a completed checkout, so a genuinely separate later sale still works', async () => {
    const onComplete = vi.fn();
    const h = mount({ onComplete });

    act(() => { h.cx.addDevice(device); });
    await act(async () => { await h.cx.handleCheckout(); });
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(h.cx.isSubmitting).toBe(false);

    // A second, distinct device — simulating the next real sale of the day.
    const device2 = { ...device, id: 'dev-2', sku: 'FTT-0002' };
    act(() => { h.cx.addDevice(device2); });
    await act(async () => { await h.cx.handleCheckout(); });

    expect(onComplete).toHaveBeenCalledTimes(2);
    h.unmount();
  });

  it('exposes isSubmitting so the UI can disable the button and show a processing state', async () => {
    const onComplete = vi.fn();
    let resolveSku!: (v: string) => void;
    const onGenerateSku = vi.fn(() => new Promise<string>(res => { resolveSku = res; }));
    const h = mount({ onComplete, onGenerateSku });

    act(() => {
      h.cx.setCustom({ ...h.cx.custom, name: 'Custom iPhone', category: 'device', unitPrice: '250', addToInventory: true });
    });
    act(() => { h.cx.addCustomItem(); });

    expect(h.cx.isSubmitting).toBe(false);
    let checkoutPromise!: Promise<void>;
    act(() => { checkoutPromise = h.cx.handleCheckout(); });
    expect(h.cx.isSubmitting).toBe(true);

    await act(async () => { resolveSku('SKU-1'); await checkoutPromise; });
    expect(h.cx.isSubmitting).toBe(false);
    h.unmount();
  });
});

// "Keep the cart when navigating away and back": leaving Quick Sale (the view
// unmounting) used to lose the whole in-progress cart. These tests exercise
// the real unmount → sessionStorage save → fresh-hook-instance restore path
// end to end, the same way navigating to Inventory and back to Quick Sale
// actually unmounts/remounts this hook in the app.
describe('useCheckout cart persistence (survive navigating away and back)', () => {
  const persistScope = { workspaceId: 'ws1', userId: 'user1' };
  const device2: InventoryItem = { ...device, id: 'dev-2', sku: 'FTT-0002' };

  beforeEach(() => {
    vi.useFakeTimers();
    sessionStorage.clear();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  // Advances the fake clock and lets the debounced save effect's setTimeout
  // actually fire, wrapped in act() since it triggers no state change here
  // but keeps React's test utilities happy about updates happening outside act.
  const flushDebounce = () => act(() => { vi.advanceTimersByTime(450); });

  it('a cart survives unmounting Quick Sale and mounting it again (leaving and coming back)', () => {
    const onComplete = vi.fn();
    const h1 = mount({ onComplete, persist: persistScope });
    act(() => { h1.cx.addDevice(device); });
    act(() => { h1.cx.setCustomerName('Jane Doe'); });
    flushDebounce();
    h1.unmount(); // simulates navigating away from Quick Sale

    // A fresh hook instance — exactly what remounting Quick Sale produces.
    const h2 = mount({ onComplete, persist: persistScope });
    expect(h2.cx.cart.map(l => l.inventoryId)).toEqual(['dev-1']);
    expect(h2.cx.customerName).toBe('Jane Doe');
    h2.unmount();
  });

  it('is cleared after a completed sale — a sold cart is never restored', async () => {
    const onComplete = vi.fn();
    const h1 = mount({ onComplete, persist: persistScope });
    act(() => { h1.cx.addDevice(device); });
    flushDebounce();
    await act(async () => { await h1.cx.handleCheckout(); });
    h1.unmount();

    const h2 = mount({ onComplete, persist: persistScope });
    expect(h2.cx.cart).toEqual([]);
    h2.unmount();
  });

  it('an explicit reset()/"Clear cart" also clears the persisted save', () => {
    const onComplete = vi.fn();
    const h1 = mount({ onComplete, persist: persistScope });
    act(() => { h1.cx.addDevice(device); });
    flushDebounce();
    act(() => { h1.cx.reset(); });
    h1.unmount();

    const h2 = mount({ onComplete, persist: persistScope });
    expect(h2.cx.cart).toEqual([]);
    h2.unmount();
  });

  it('is never restored for a different user id on the same device (shared terminal)', () => {
    const onComplete = vi.fn();
    const h1 = mount({ onComplete, persist: { workspaceId: 'ws1', userId: 'employeeA' } });
    act(() => { h1.cx.addDevice(device); });
    flushDebounce();
    h1.unmount();

    const h2 = mount({ onComplete, persist: { workspaceId: 'ws1', userId: 'employeeB' } });
    expect(h2.cx.cart).toEqual([]);
    h2.unmount();
  });

  it('is never restored across a workspace mismatch', () => {
    const onComplete = vi.fn();
    const h1 = mount({ onComplete, persist: { workspaceId: 'ws1', userId: 'user1' } });
    act(() => { h1.cx.addDevice(device); });
    flushDebounce();
    h1.unmount();

    const h2 = mount({ onComplete, persist: { workspaceId: 'ws2', userId: 'user1' } });
    expect(h2.cx.cart).toEqual([]);
    h2.unmount();
  });

  it('is not restored when the saved cart has expired (older than the persistence window)', () => {
    const onComplete = vi.fn();
    vi.setSystemTime(1_700_000_000_000);
    const h1 = mount({ onComplete, persist: persistScope });
    act(() => { h1.cx.addDevice(device); });
    flushDebounce();
    h1.unmount();

    // Jump the clock forward past the persistence window before reopening.
    vi.setSystemTime(1_700_000_000_000 + 5 * 60 * 60 * 1000); // +5h > the 4h TTL
    const h2 = mount({ onComplete, persist: persistScope });
    expect(h2.cx.cart).toEqual([]);
    h2.unmount();
  });

  it('a cart within the persistence window (a couple hours later) IS restored', () => {
    const onComplete = vi.fn();
    vi.setSystemTime(1_700_000_000_000);
    const h1 = mount({ onComplete, persist: persistScope });
    act(() => { h1.cx.addDevice(device); });
    flushDebounce();
    h1.unmount();

    vi.setSystemTime(1_700_000_000_000 + 2 * 60 * 60 * 1000); // +2h, still under the 4h TTL
    const h2 = mount({ onComplete, persist: persistScope });
    expect(h2.cx.cart.map(l => l.inventoryId)).toEqual(['dev-1']);
    h2.unmount();
  });

  it('a line whose device was sold in the meantime is dropped on restore, with a clear notice', () => {
    const onComplete = vi.fn();
    const h1 = mount({ onComplete, inventory: [device, device2], persist: persistScope });
    act(() => { h1.cx.addDevice(device); h1.cx.addDevice(device2); });
    flushDebounce();
    h1.unmount();

    // Live data has since changed: `device` was sold elsewhere before this
    // tab reopened Quick Sale; `device2` is still available.
    const soldDevice = { ...device, soldDate: '2026-08-01', deviceStatus: 'sold' as const };
    const h2 = mount({ onComplete, inventory: [soldDevice, device2], persist: persistScope });
    expect(h2.cx.cart.map(l => l.inventoryId)).toEqual(['dev-2']);
    expect(h2.cx.restoreNotice).toBe('1 item is no longer available and was removed: iPhone 13.');
    h2.unmount();
  });

  it('soldDate resets to today on restore, never resurrecting a previously backdated date', () => {
    const onComplete = vi.fn();
    vi.setSystemTime(new Date('2026-08-20T12:00:00Z'));
    const h1 = mount({ onComplete, persist: persistScope });
    act(() => { h1.cx.addDevice(device); });
    act(() => { h1.cx.setSoldDate('2026-01-01'); }); // an intentionally backdated sale
    flushDebounce();
    h1.unmount();

    // Reopen a couple hours later — still well within the persistence window.
    vi.setSystemTime(new Date('2026-08-20T14:00:00Z'));
    const h2 = mount({ onComplete, persist: persistScope });
    expect(h2.cx.cart.map(l => l.inventoryId)).toEqual(['dev-1']); // cart itself still restored
    expect(h2.cx.soldDate).toBe('2026-08-20'); // but the date is today's, not the backdated 2026-01-01
    h2.unmount();
  });

  it('a restored cart still respects the $0-price checkout block', async () => {
    const onComplete = vi.fn();
    const zeroPriceDevice: InventoryItem = { ...device, id: 'dev-3', sku: 'FTT-0003', targetSalePrice: 0 };
    const h1 = mount({ onComplete, inventory: [zeroPriceDevice], persist: persistScope });
    act(() => { h1.cx.addDevice(zeroPriceDevice); });
    flushDebounce();
    h1.unmount();

    const h2 = mount({ onComplete, inventory: [zeroPriceDevice], persist: persistScope });
    expect(h2.cx.blockedByZeroPrice).toBe(true);
    await act(async () => { await h2.cx.handleCheckout(); });
    expect(onComplete).not.toHaveBeenCalled(); // blocked, exactly like an unrestored $0 cart would be
    h2.unmount();
  });

  it('the double-submit re-entrancy guard still applies to a restored cart', async () => {
    const onComplete = vi.fn();
    const h1 = mount({ onComplete, persist: persistScope });
    act(() => { h1.cx.addDevice(device); });
    flushDebounce();
    h1.unmount();

    const h2 = mount({ onComplete, persist: persistScope });
    await act(async () => {
      const p1 = h2.cx.handleCheckout();
      const p2 = h2.cx.handleCheckout();
      await Promise.all([p1, p2]);
    });
    expect(onComplete).toHaveBeenCalledTimes(1);
    h2.unmount();
  });

  it('an unauthenticated/preview session (persist omitted) never saves or restores anything', () => {
    const onComplete = vi.fn();
    const h1 = mount({ onComplete }); // no persist option at all
    act(() => { h1.cx.addDevice(device); });
    flushDebounce();
    h1.unmount();

    const h2 = mount({ onComplete });
    expect(h2.cx.cart).toEqual([]);
    h2.unmount();
  });
});

// --- Shipping cost -----------------------------------------------------------
// Online sales carry two distinct costs: the marketplace's commission and
// shipping. Shipping is a COST, never a price reduction — absorbing it by
// discounting the sale price would misstate revenue and sales tax, which is
// exactly what this field exists to avoid.

const device2: InventoryItem = {
  ...device, id: 'dev-2', sku: 'FTT-0002', item: 'Pixel 8',
  purchaseCost: 100, targetSalePrice: 100,
};

describe('useCheckout shipping cost', () => {
  it('reduces profit by EXACTLY the shipping amount, leaving subtotal/tax/total alone', () => {
    const onComplete = vi.fn();
    const h = mount({ onComplete });
    act(() => { h.cx.addDevice(device); });
    act(() => { h.cx.updateLine(h.cx.cart[0].key, { unitPrice: 500 }); });

    const before = {
      subtotal: h.cx.subtotal, tax: h.cx.tax, totalPaid: h.cx.totalPaid, netProfit: h.cx.netProfit,
    };

    act(() => { h.cx.setShippingCost('20'); });

    // The three customer-facing figures are untouched...
    expect(h.cx.subtotal).toBe(before.subtotal);
    expect(h.cx.tax).toBe(before.tax);
    expect(h.cx.totalPaid).toBe(before.totalPaid);
    // ...and profit is down by exactly 20.
    expect(before.netProfit - h.cx.netProfit).toBe(20);
    expect(h.cx.shippingAmount).toBe(20);
    h.unmount();
  });

  it('an in-store sale with no shipping behaves exactly as before', () => {
    const onComplete = vi.fn();
    const h = mount({ onComplete });
    act(() => { h.cx.addDevice(device); });
    act(() => { h.cx.updateLine(h.cx.cart[0].key, { unitPrice: 500 }); });

    expect(h.cx.shippingAmount).toBe(0);
    expect(h.cx.netProfit).toBe(500 - 100);   // subtotal − cost, nothing else
    h.unmount();
  });

  it('stores it on the transaction and gives the WHOLE amount to a single-device sale', async () => {
    const onComplete = vi.fn();
    const h = mount({ onComplete });
    act(() => { h.cx.addDevice(device); });
    act(() => { h.cx.updateLine(h.cx.cart[0].key, { unitPrice: 500 }); });
    act(() => { h.cx.setShippingCost('20'); });
    await act(async () => { await h.cx.handleCheckout(); });

    const { transaction, soldRows } = onComplete.mock.calls[0][0];
    expect(transaction.shippingCost).toBe(20);
    expect(transaction.subtotal).toBe(500);        // recorded sale price unchanged
    expect(transaction.netProfit).toBe(500 - 100 - 20);
    // Per-device margin reflects it: the one device carries all of it.
    expect(soldRows[0].shippingCost).toBe(20);
    h.unmount();
  });

  it('apportions across a multi-line cart the SAME way the platform fee is', async () => {
    const onComplete = vi.fn();
    const h = mount({ onComplete, inventory: [device, device2] });
    act(() => { h.cx.addDevice(device); h.cx.addDevice(device2); });
    // A $1000 cart: 750 + 250.
    act(() => {
      h.cx.updateLine(h.cx.cart[0].key, { unitPrice: 750 });
      h.cx.updateLine(h.cx.cart[1].key, { unitPrice: 250 });
    });
    act(() => { h.cx.setPlatformFeePercent('10'); h.cx.setShippingCost('20'); });
    await act(async () => { await h.cx.handleCheckout(); });

    const { soldRows } = onComplete.mock.calls[0][0];
    const byId = Object.fromEntries(soldRows.map((r: InventoryItem) => [r.id, r]));
    // 75/25 split, identical for both costs.
    expect(byId['dev-1'].shippingCost).toBeCloseTo(15, 6);
    expect(byId['dev-2'].shippingCost).toBeCloseTo(5, 6);
    expect(byId['dev-1'].platformFees).toBeCloseTo(75, 6);
    expect(byId['dev-2'].platformFees).toBeCloseTo(25, 6);
    // The same ratio drove both — one apportionment, not two schemes.
    expect(byId['dev-1'].shippingCost / 20).toBeCloseTo(byId['dev-1'].platformFees / 100, 10);
    // Nothing is lost in the split.
    expect(byId['dev-1'].shippingCost + byId['dev-2'].shippingCost).toBeCloseTo(20, 6);
    h.unmount();
  });

  it('omits shippingCost entirely from an in-store transaction', async () => {
    const onComplete = vi.fn();
    const h = mount({ onComplete });
    act(() => { h.cx.addDevice(device); });
    act(() => { h.cx.updateLine(h.cx.cart[0].key, { unitPrice: 500 }); });
    await act(async () => { await h.cx.handleCheckout(); });

    const { transaction } = onComplete.mock.calls[0][0];
    expect(transaction.shippingCost).toBeUndefined();
    expect(transaction.netProfit).toBe(400);
    h.unmount();
  });

  it('ignores a negative or junk entry rather than inflating profit', () => {
    const onComplete = vi.fn();
    const h = mount({ onComplete });
    act(() => { h.cx.addDevice(device); });
    act(() => { h.cx.updateLine(h.cx.cart[0].key, { unitPrice: 500 }); });

    act(() => { h.cx.setShippingCost('-50'); });
    expect(h.cx.shippingAmount).toBe(0);     // a negative "cost" is not income
    expect(h.cx.netProfit).toBe(400);

    act(() => { h.cx.setShippingCost('abc'); });
    expect(h.cx.shippingAmount).toBe(0);
    h.unmount();
  });
});

// --- Mixed sale: tax on the card portion, not on the cash ---------------------
// The reported bug. The shop takes part cash (untaxed) and part card (taxed);
// there was no way to say that, so the tax had to be hand-computed into a
// "Tax Collected" box — and a blank box silently meant $0 tax on the sale.

describe('useCheckout mixed sale tax', () => {
  const setup = () => {
    const onComplete = vi.fn();
    const h = mount({ onComplete });
    act(() => { h.cx.addDevice(device); });
    act(() => { h.cx.updateLine(h.cx.cart[0].key, { unitPrice: 1000 }); });
    act(() => { h.cx.setPaymentMethod('mixed'); });
    return { onComplete, h };
  };

  it('derives the tax from the NON-CASH portion — no hand arithmetic', () => {
    const { h } = setup();
    act(() => { h.cx.setCashAmount('500'); });
    // Default is "no tax on cash": $500 of goods left → 13% → $65.
    expect(h.cx.cashTaxStatus).toBe('none');
    expect(h.cx.derivedMixedTax).toBe(65);
    expect(h.cx.tax).toBe(65);
    expect(h.cx.totalPaid).toBe(1065);
    h.unmount();
  });

  it('the card side balances the sale, so checkout is not blocked', () => {
    const { h } = setup();
    act(() => { h.cx.setCashAmount('500'); });
    act(() => { h.cx.setCardAmount('565'); });
    // $500 cash + $565 card = the $1065 total. No mismatch warning.
    expect(h.cx.mixedPaymentTotal).toBe(1065);
    expect(h.cx.mixedPaymentMismatch).toBe(false);
    h.unmount();
  });

  it('taxes the whole sale when the shop DOES charge tax on cash', () => {
    const { h } = setup();
    act(() => { h.cx.setCashAmount('500'); });
    act(() => { h.cx.setCashTaxStatus('separate'); });
    expect(h.cx.tax).toBe(130);          // 13% of the full 1000
    expect(h.cx.totalPaid).toBe(1130);
    h.unmount();
  });

  it('a blank Tax Collected box no longer silently means $0 tax', () => {
    const { h } = setup();
    act(() => { h.cx.setCashAmount('500'); });
    expect(h.cx.taxCollected).toBe('');   // untouched
    expect(h.cx.mixedTaxOverride).toBe(false);
    expect(h.cx.tax).toBe(65);            // was 0 before the fix
    h.unmount();
  });

  it('a typed Tax Collected amount still wins, as an explicit override', () => {
    const { h } = setup();
    act(() => { h.cx.setCashAmount('500'); });
    act(() => { h.cx.setTaxCollected('40') ; });
    expect(h.cx.mixedTaxOverride).toBe(true);
    expect(h.cx.tax).toBe(40);
    expect(h.cx.totalPaid).toBe(1040);
    // Clearing it returns to the derived figure.
    act(() => { h.cx.setTaxCollected(''); });
    expect(h.cx.mixedTaxOverride).toBe(false);
    expect(h.cx.tax).toBe(65);
    h.unmount();
  });

  it('an explicit 0 override is honoured — it is not treated as blank', () => {
    const { h } = setup();
    act(() => { h.cx.setCashAmount('500'); });
    act(() => { h.cx.setTaxCollected('0'); });
    expect(h.cx.mixedTaxOverride).toBe(true);
    expect(h.cx.tax).toBe(0);
    h.unmount();
  });

  it('cash covering the whole sale leaves no tax to charge', () => {
    const { h } = setup();
    act(() => { h.cx.setCashAmount('1000'); });
    expect(h.cx.tax).toBe(0);
    expect(h.cx.totalPaid).toBe(1000);
    h.unmount();
  });

  it('records the cash-tax choice on the sale, so it can explain its own tax', async () => {
    const { onComplete, h } = setup();
    act(() => { h.cx.setCashAmount('500'); });
    act(() => { h.cx.setCardAmount('565'); });
    await act(async () => { await h.cx.handleCheckout(); });

    const { transaction, soldRows } = onComplete.mock.calls[0][0];
    expect(transaction.tax).toBe(65);
    expect(transaction.totalPaid).toBe(1065);
    expect(transaction.cashAmount).toBe(500);
    expect(transaction.cardAmount).toBe(565);
    // Previously dropped for mixed sales, leaving the record unable to say
    // why its tax was 65 rather than 130.
    expect(soldRows[0].cashTaxStatus).toBe('none');
    h.unmount();
  });

  it('leaves single-method sales completely unaffected', () => {
    const onComplete = vi.fn();
    const h = mount({ onComplete });
    act(() => { h.cx.addDevice(device); });
    act(() => { h.cx.updateLine(h.cx.cart[0].key, { unitPrice: 1000 }); });

    act(() => { h.cx.setPaymentMethod('card'); });
    expect(h.cx.tax).toBe(130);
    act(() => { h.cx.setPaymentMethod('cash'); });
    expect(h.cx.tax).toBe(0);            // cashTaxStatus defaults to 'none'
    act(() => { h.cx.setCashTaxStatus('separate'); });
    expect(h.cx.tax).toBe(130);
    h.unmount();
  });
});

/**
 * THE TAXABLE FLAGS SURVIVE A PAYMENT-METHOD SWITCH.
 *
 * The change that prompted these is presentation only — the Taxable control is
 * marked as inert on an untaxed sale rather than being disabled or hidden,
 * precisely so the flags stay settable and stay set. These pin the behaviour
 * that marking must not have altered: the same cart produces the same totals,
 * and tax lands on exactly the lines that were ticked whenever the sale is
 * switched to a method that charges it.
 */
describe('useCheckout taxable flags across a payment-method switch', () => {
  const accessory: InventoryItem = {
    id: 'acc-1', kind: 'accessory', sku: 'FTT-A001', date: '2026-01-01', item: 'Case',
    imei: '', boughtFrom: '', purchaseCost: 4, repairCost: 0, quantity: 10,
    soldDate: '', soldTo: '', salePrice: 0, notes: '',
  } as InventoryItem;

  /** Two lines at $100 each, cash sale with the shop's defaults. */
  const setup = () => {
    const onComplete = vi.fn();
    const h = mount({ inventory: [device, accessory], onComplete });
    act(() => { h.cx.addDevice(device); });
    act(() => { h.cx.addDevice(accessory); });
    act(() => { h.cx.updateLine(h.cx.cart[0].key, { unitPrice: 100 }); });
    act(() => { h.cx.updateLine(h.cx.cart[1].key, { unitPrice: 100 }); });
    return { onComplete, h };
  };

  it('A CASH SALE CHARGES NOTHING, whatever the lines say', () => {
    const { h } = setup();
    expect(h.cx.paymentMethod).toBe('cash');
    expect(h.cx.cashTaxStatus).toBe('none');
    // Both lines taxable by default — and still $0 tax. This is the whole
    // confusion: a ticked box on every line, and no tax.
    expect(h.cx.cart.every(l => l.taxable)).toBe(true);
    expect(h.cx.taxableBase).toBe(200);
    expect(h.cx.taxApplies).toBe(false);
    expect(h.cx.tax).toBe(0);
    expect(h.cx.totalPaid).toBe(200);
    // Which the control now says out loud.
    expect(h.cx.taxableControl.applies).toBe(false);
    expect(h.cx.taxSummary).toContain('no tax on this cash sale');
    h.unmount();
  });

  it('UNTICKING ONE LINE ON A CASH SALE, THEN SWITCHING TO CARD, taxes exactly the other', () => {
    const { h } = setup();
    act(() => { h.cx.updateLine(h.cx.cart[1].key, { taxable: false }); });
    // Still nothing while it is a cash sale.
    expect(h.cx.tax).toBe(0);
    act(() => { h.cx.setPaymentMethod('card'); });
    // The flags set on the cash sale took effect: $100 taxed, not $200.
    expect(h.cx.cart.map(l => l.taxable)).toEqual([true, false]);
    expect(h.cx.taxableBase).toBe(100);
    expect(h.cx.tax).toBeCloseTo(13, 10);
    expect(h.cx.taxableControl.applies).toBe(true);
    expect(h.cx.taxSummary).toBe('Tax (13%)');
    h.unmount();
  });

  it('CARD → CASH → CARD leaves the flags exactly as they were', () => {
    const { h } = setup();
    act(() => { h.cx.setPaymentMethod('card'); });
    act(() => { h.cx.updateLine(h.cx.cart[0].key, { taxable: false }); });
    const before = h.cx.cart.map(l => l.taxable);
    act(() => { h.cx.setPaymentMethod('cash'); });
    expect(h.cx.cart.map(l => l.taxable)).toEqual(before);
    expect(h.cx.tax).toBe(0);
    act(() => { h.cx.setPaymentMethod('card'); });
    expect(h.cx.cart.map(l => l.taxable)).toEqual(before);
    expect(h.cx.taxableBase).toBe(100);
    expect(h.cx.tax).toBeCloseTo(13, 10);
    h.unmount();
  });

  it('a cash sale stores the lines\' taxable flags UNCHANGED on the completed sale', async () => {
    const { onComplete, h } = setup();
    act(() => { h.cx.updateLine(h.cx.cart[1].key, { taxable: false }); });
    await act(async () => { await h.cx.handleCheckout(); });
    expect(onComplete).toHaveBeenCalledTimes(1);
    const { transaction, soldRows } = onComplete.mock.calls[0][0];
    /**
     * `taxable` IS A CART-ONLY FLAG — nothing persists it on the sale, and
     * nothing in this change starts to. What the sale records is its EFFECT:
     * the transaction's `tax` and each sold row's `taxCollected` share. Both
     * are zero here, exactly as before, which is the whole point: the figures
     * were always right and only the screen was misleading.
     */
    expect(transaction.tax).toBe(0);
    expect(transaction.subtotal).toBe(200);
    expect(transaction.totalPaid).toBe(200);
    expect(soldRows.map((r: any) => r.taxCollected)).toEqual([0, 0]);
    expect('taxable' in transaction.lines[0]).toBe(false);
    h.unmount();
  });

  it('on a MIXED sale the control agrees with the explainer: the flags matter', () => {
    const { h } = setup();
    act(() => { h.cx.setPaymentMethod('mixed'); });
    act(() => { h.cx.setCashAmount('100'); });
    expect(h.cx.taxableControl.applies).toBe(true);
    // Cash is a tax-free payment toward the goods; the remaining $100 is taxed.
    expect(h.cx.derivedMixedTax).toBeCloseTo(13, 10);
    // Untick a line and the base — and so the tax — moves with it.
    act(() => { h.cx.updateLine(h.cx.cart[1].key, { taxable: false }); });
    expect(h.cx.taxableBase).toBe(100);
    expect(h.cx.derivedMixedTax).toBe(0); // $100 cash covers the whole $100 base
    h.unmount();
  });

  it('a typed Tax Collected on a mixed sale makes the flags inert, and says so', () => {
    const { h } = setup();
    act(() => { h.cx.setPaymentMethod('mixed'); });
    act(() => { h.cx.setTaxCollected('7'); });
    expect(h.cx.mixedTaxOverride).toBe(true);
    expect(h.cx.tax).toBe(7);
    expect(h.cx.taxableControl.applies).toBe(false);
    expect(h.cx.taxableControl.suffix).toContain('typed in');
    h.unmount();
  });

  it('on a card sale with nothing taxable, the summary blames the cart, not the method', () => {
    const { h } = setup();
    act(() => { h.cx.setPaymentMethod('card'); });
    act(() => { h.cx.updateLine(h.cx.cart[0].key, { taxable: false }); });
    act(() => { h.cx.updateLine(h.cx.cart[1].key, { taxable: false }); });
    expect(h.cx.tax).toBe(0);
    expect(h.cx.taxSummary).toBe('Tax (none — nothing in the cart is taxable)');
    h.unmount();
  });
});
