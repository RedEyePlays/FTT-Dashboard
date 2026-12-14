// @vitest-environment happy-dom
import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { createRoot } from 'react-dom/client';
import { act } from 'react';
import { ItemFormModal } from './ItemFormModal';
import { InventoryItem } from '../types';

/**
 * THE FORM STOPS INVENTING A GRADE.
 *
 * It used to seed `condition: 'Good'`, so an untouched form saved "Good" —
 * and nothing afterwards could tell a grade somebody assessed from one a
 * default typed in. That is why this change cannot convert existing stock:
 * the damage is already done to it, and only a person with the handset can
 * undo it. What this file pins is that it stops getting worse.
 *
 * THE RULE IS NARROW ON PURPOSE. A phone or tablet cannot be marked READY
 * FOR SALE without a grade, because `ready` is what puts it on the shop
 * floor, the kiosk and the website. Taking one in, bench-testing it, waiting
 * on a part — all real work on a device nobody has graded — still saves,
 * because a form that refused to record those would simply be worked around.
 */

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

function mount(ui: React.ReactElement) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  act(() => { root.render(ui); });
  const selects = () => Array.from(host.querySelectorAll('select')) as HTMLSelectElement[];
  return {
    host,
    selects,
    text: () => host.textContent || '',
    grade: () => selects().find(s => Array.from(s.options).some(o => o.value === 'For Parts')),
    status: () => selects().find(s => Array.from(s.options).some(o => o.value === 'pending_repair')),
    button: (label: string) => Array.from(host.querySelectorAll('button'))
      .find(b => (b.textContent || '').trim() === label) as HTMLButtonElement | undefined,
    unmount: () => { act(() => root.unmount()); host.remove(); },
  };
}

const pick = (sel: HTMLSelectElement | undefined, value: string) => {
  if (!sel) throw new Error('no such select');
  act(() => {
    sel.value = value;
    sel.dispatchEvent(new Event('change', { bubbles: true }));
  });
};

const setValue = (el: HTMLInputElement, v: string) => {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  act(() => { setter.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })); });
};

const form = (props: Partial<React.ComponentProps<typeof ItemFormModal>> = {}) => (
  <ItemFormModal initialKind="device" initialDeviceType="Phone" deviceBuyers={[]}
    onSave={vi.fn()} onGenerateSku={async () => 'PHN-000002'} onClose={() => {}} {...props} />
);

describe('a new phone starts ungraded', () => {
  it('the grade select is blank, not pre-filled with Good', () => {
    const v = mount(form());
    expect(v.grade()!.value).toBe('');
    v.unmount();
  });

  it('and offers an explicit "Select grade…" rather than defaulting to the first option', () => {
    // Without it, the first grade in the list is what a blank record shows,
    // and the form is back to answering a question nobody asked it.
    const v = mount(form());
    expect(Array.from(v.grade()!.options).map(o => o.value)[0]).toBe('');
    expect(v.text()).toContain('Select grade…');
    v.unmount();
  });

  it('offers the five SALE grades and not "Like New"', () => {
    const v = mount(form());
    const values = Array.from(v.grade()!.options).map(o => o.value).filter(Boolean);
    expect(values).toEqual(['New', 'Excellent', 'Good', 'Fair', 'For Parts']);
    v.unmount();
  });
});

describe('saving an ungraded unit', () => {
  const withImei = (v: ReturnType<typeof mount>) =>
    setValue(v.host.querySelector('input[placeholder="Scan or type IMEI"]') as HTMLInputElement, '351234567890123');

  it('is BLOCKED while the status is Ready for Sale', async () => {
    const onSave = vi.fn();
    const v = mount(form({ onSave }));
    withImei(v);
    expect(v.button('Save')!.disabled).toBe(true);
    await act(async () => { v.button('Save')!.click(); });
    expect(onSave).not.toHaveBeenCalled();
    v.unmount();
  });

  it('and SAYS WHY, naming the way out rather than just refusing', async () => {
    const v = mount(form());
    withImei(v);
    expect(v.text()).toMatch(/Pick a grade to mark this ready for sale/i);
    expect(v.text()).toMatch(/Save it as Pending/i);
    v.unmount();
  });

  it('is ALLOWED when the status is Pending Repair — that is real work on an ungraded device', async () => {
    const onSave = vi.fn();
    const v = mount(form({ onSave }));
    withImei(v);
    pick(v.status(), 'pending_repair');
    expect(v.button('Save')!.disabled).toBe(false);
    await act(async () => { v.button('Save')!.click(); });
    expect(onSave).toHaveBeenCalledTimes(1);
    expect((onSave.mock.calls[0][0] as InventoryItem).condition).toBe('');
    v.unmount();
  });

  it('is allowed again the moment a grade is picked', async () => {
    const onSave = vi.fn();
    const v = mount(form({ onSave }));
    withImei(v);
    expect(v.button('Save')!.disabled).toBe(true);
    pick(v.grade(), 'Fair');
    expect(v.button('Save')!.disabled).toBe(false);
    await act(async () => { v.button('Save')!.click(); });
    expect((onSave.mock.calls[0][0] as InventoryItem).condition).toBe('Fair');
    v.unmount();
  });

  it('a LAPTOP is unaffected — it has no Condition field at all', async () => {
    const onSave = vi.fn();
    const v = mount(form({ initialDeviceType: 'Laptop', onSave }));
    expect(v.grade()).toBeUndefined();
    const label = Array.from(v.host.querySelectorAll('label'))
      .find(l => (l.textContent || '').trim() === 'Item Name')!;
    setValue(label.parentElement!.querySelector('input') as HTMLInputElement, 'Dell XPS 15');
    await act(async () => { v.button('Save')!.click(); });
    expect(onSave).toHaveBeenCalledTimes(1);
    v.unmount();
  });
});

describe('the grade guide', () => {
  it('says what the chosen grade means, under the dropdown', () => {
    // "Excellent" is an opinion; "no visible marks at arm's length" is a test
    // two people can apply to the handset and agree on.
    const v = mount(form());
    pick(v.grade(), 'Excellent');
    expect(v.text()).toContain('No visible marks at arm’s length');
    pick(v.grade(), 'Fair');
    expect(v.text()).toContain('Visible wear');
    v.unmount();
  });

  it('shows nothing while nothing is chosen', () => {
    const v = mount(form());
    expect(v.text()).not.toContain('No visible marks');
    v.unmount();
  });

  it('an existing record stored as "Like New" reads as Excellent', () => {
    // The record is NOT rewritten — it says what somebody assessed — but the
    // form shows the grade it is actually sold under.
    const v = mount(form({
      initial: {
        id: 'd1', kind: 'device', deviceType: 'Phone', item: 'iPhone 13', imei: '1',
        condition: 'Like New', date: '', boughtFrom: '', purchaseCost: 0, repairCost: 0,
        soldDate: '', soldTo: '', salePrice: 0, deviceStatus: 'ready',
      } as InventoryItem,
    }));
    expect(v.grade()!.value).toBe('Excellent');
    expect(v.button('Save')!.disabled).toBe(false);
    v.unmount();
  });
});
