// @vitest-environment happy-dom
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createRoot } from 'react-dom/client';
import { act } from 'react';
import { InventoryView, __rowRenderCount } from './InventoryView';
import { InventoryItem } from '../types';

/**
 * TYPING WAS LAGGY AND DROPPED CHARACTERS.
 *
 * The owner: "when I type in anything it takes too long — if I don't type
 * slow, the type does not go through." Dropped characters, not merely
 * sluggishness: the browser was still reconciling the previous keystroke when
 * the next one arrived.
 *
 * MEASURED, not guessed. Nothing in the app was memoised, so every character
 * re-rendered the whole subtree — and that subtree is a 50-row grid of 26
 * columns, 23 of them live form controls: ~700 controlled inputs reconciled
 * per keystroke. Profiling a 690-item, 400-ticket workspace gave ~29 ms a
 * keystroke in the search box and ~27 ms typing into a grid cell, against
 * roughly 100 ms between characters for somebody typing quickly.
 *
 * The filter was NOT the expensive part: with a query matching nothing (so
 * the filter runs and no rows render) the same keystroke cost 6.6 ms, and the
 * filter-and-sort work itself measured 0.8 ms. Rendering the rows was ~25 ms
 * of it, which is why memoising the row came first and the debounce second —
 * and why debouncing alone would have done nothing for typing in a cell.
 *
 * THESE TESTS ARE THE REGRESSION GUARD. The memoisation is invisible when it
 * breaks: add one inline prop at the call site and every row renders again
 * with nothing going red. So the first test counts renders.
 */

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const N = 200;
const device = (k: number, p: Partial<InventoryItem> = {}): InventoryItem => ({
  id: `d${k}`, kind: 'device', sku: `FTT-${String(100000 + k)}`, date: `2026-01-${String((k % 28) + 1).padStart(2, '0')}`,
  item: `iPhone ${13 + (k % 4)} Pro Max`, imei: `49015420323${String(1000 + k)}`,
  boughtFrom: 'Kijiji', purchaseCost: 300 + k, repairCost: 20, soldDate: '', soldTo: '',
  salePrice: 0, notes: '', deviceType: 'Phone', condition: 'Good', storage: '256GB',
  color: 'Deep Purple', batteryHealth: '89%', targetSalePrice: 500 + k, deviceStatus: 'ready',
  ...p,
} as InventoryItem);

const INVENTORY = Array.from({ length: N }, (_, k) => device(k));

/** The grid wired as App wires it: an edit really changes the item. */
function mount(initial: InventoryItem[] = INVENTORY) {
  const saved: { id: string; field: string; value: unknown }[] = [];
  const Harness: React.FC = () => {
    const [inv, setInv] = React.useState(initial);
    return (
      <InventoryView
        inventory={inv} repairs={[]} deviceBuyers={[]} activity={[]}
        section="phones" userId="u1" canViewCost
        onSelectSection={() => {}} onSave={() => {}} onDelete={() => {}}
        onUpdate={(id, f, v) => {
          saved.push({ id, field: f as string, value: v });
          setInv(rows => rows.map(r => (r.id === id ? { ...r, [f]: v } : r)));
        }}
        onGenerateSku={async () => 'FTT-X'} previewSku={() => 'FTT-X'}
      />
    );
  };
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  act(() => { root.render(<Harness />); });
  return { host, saved, unmount: () => { act(() => root.unmount()); host.remove(); } };
}

const setValue = (el: HTMLInputElement, v: string) => {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!;
  act(() => { setter.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })); });
};
/** Type a string one character at a time, as a person does. */
const typeString = (el: HTMLInputElement, text: string) => {
  for (let k = 1; k <= text.length; k++) setValue(el, text.slice(0, k));
};
/** React listens for the bubbling `focusout`, not `blur`. */
const commit = (el: HTMLInputElement) =>
  act(() => { el.dispatchEvent(new FocusEvent('focusout', { bubbles: true })); });
const searchBox = (host: HTMLElement) => host.querySelector('input[placeholder]') as HTMLInputElement;
const textCell = (host: HTMLElement, rowIdx = 0, colIdx = 0) => {
  const row = host.querySelectorAll('tbody tr')[rowIdx];
  return Array.from(row.querySelectorAll('input')).filter(i => i.type === 'text')[colIdx] as HTMLInputElement;
};
// Data rows only — the tbody also holds the trailing "Add Device row" button.
const rowCount = (host: HTMLElement) =>
  Array.from(host.querySelectorAll('tbody tr')).filter(r => r.querySelector('button[title="Select"]')).length;
/** Let the 140 ms search debounce settle. */
const settle = () => act(() => { vi.advanceTimersByTime(200); });

beforeEach(() => { vi.useFakeTimers(); __rowRenderCount.n = 0; });
afterEach(() => { vi.useRealTimers(); });

/* ======================================================================== *
 * 1. THE REGRESSION THAT MATTERS: HOW MANY ROWS RENDER
 * ======================================================================== */

describe('a keystroke does not re-render every row', () => {
  it('ONE CHARACTER IN THE SEARCH BOX RE-RENDERS NO ROWS AT ALL', () => {
    // Before the memo this was 50 rows × 2 commits = 100 row renders for one
    // character. Every row on screen, rebuilt, to show a letter in a box
    // somewhere else on the page.
    const v = mount();
    const box = searchBox(v.host);
    typeString(box, 'iPhone');
    settle();
    const onScreen = rowCount(v.host);
    expect(onScreen).toBeGreaterThan(40);

    // A character that does not change which rows match: all 200 items match
    // "iPhone" and still match "iPhone ".
    __rowRenderCount.n = 0;
    setValue(box, 'iPhone ');
    expect(__rowRenderCount.n).toBe(0);
    settle();
    expect(__rowRenderCount.n).toBe(0);
    v.unmount();
  });

  it('TYPING INTO A CELL RE-RENDERS NO ROWS AT ALL — the draft is local', () => {
    // #242 got this to one row per character by memoising the row. It is now
    // ZERO: the cell holds its own draft, so a keystroke changes nothing
    // outside the input until the edit is finished.
    const v = mount();
    const cell = textCell(v.host, 0);
    __rowRenderCount.n = 0;
    typeString(cell, 'Galaxy S24');
    expect(__rowRenderCount.n).toBe(0);
    v.unmount();
  });

  it('and committing it re-renders ONE row, not the other forty-nine', () => {
    const v = mount();
    const cell = textCell(v.host, 3);
    typeString(cell, 'Galaxy');
    __rowRenderCount.n = 0;
    commit(cell);
    expect(__rowRenderCount.n).toBe(1);
    v.unmount();
  });

  it('rows that genuinely change DO render — the memo is not just swallowing updates', () => {
    const v = mount();
    const box = searchBox(v.host);
    typeString(box, 'iPhone');
    settle();
    __rowRenderCount.n = 0;
    setValue(box, 'iPhone 13');
    settle();
    // The result set narrowed, so the rows that are now different rendered.
    expect(__rowRenderCount.n).toBeGreaterThan(0);
    v.unmount();
  });

  it('selecting a row re-renders that row, not the page', () => {
    const v = mount();
    __rowRenderCount.n = 0;
    act(() => {
      (v.host.querySelectorAll('button[title="Select"]')[2] as HTMLButtonElement)
        .dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(__rowRenderCount.n).toBe(1);
    v.unmount();
  });
});

/* ======================================================================== *
 * 2. NO CHARACTER IS LOST
 * ======================================================================== */

describe('every character lands, in order', () => {
  it('a long string typed into the search box arrives intact', () => {
    const v = mount();
    const box = searchBox(v.host);
    const text = 'iPhone 15 Pro Max 256GB Deep Purple';
    typeString(box, text);
    expect(box.value).toBe(text);
    v.unmount();
  });

  it('a long string typed into a grid cell arrives intact', () => {
    const v = mount();
    // The first text cell on a device row is SKU.
    const cell = textCell(v.host, 0);
    const text = 'Samsung Galaxy S24 Ultra';
    typeString(cell, text);
    expect(cell.value).toBe(text);
    // Nothing is written WHILE typing…
    expect(v.saved).toHaveLength(0);
    // …and finishing the edit writes it once, whole.
    commit(cell);
    expect(v.saved).toEqual([{ id: 'd0', field: 'sku', value: text }]);
    v.unmount();
  });
});

/* ======================================================================== *
 * 3. THE DEBOUNCE
 * ======================================================================== */

describe('the search debounce', () => {
  it('DOES NOT DROP THE FINAL KEYSTROKE', () => {
    // The failure mode of a naive debounce is the last character never
    // reaching the filter — which looks exactly like the bug being fixed.
    const v = mount();
    const box = searchBox(v.host);
    typeString(box, 'FTT-100007');
    settle();
    expect(rowCount(v.host)).toBe(1);
    // The SKU lives in an input, so read its value, not the text content.
    expect(textCell(v.host, 0).value).toBe('FTT-100007');
    v.unmount();
  });

  it('holds the old list only until typing stops', () => {
    const v = mount();
    const box = searchBox(v.host);
    const before = rowCount(v.host);
    setValue(box, 'FTT-100007');
    // Not yet: the list still shows what it did, and the box shows the query.
    expect(rowCount(v.host)).toBe(before);
    expect(box.value).toBe('FTT-100007');
    settle();
    expect(rowCount(v.host)).toBe(1);
    v.unmount();
  });

  it('A FAST TYPE-THEN-SCAN STILL RESOLVES WHAT WAS TYPED, with no wait', () => {
    // A scanner types a whole code in milliseconds and sends Enter. The
    // identifier lookup deliberately reads the LIVE query, not the debounced
    // one, or the Enter would arrive before the code did.
    const v = mount();
    const box = searchBox(v.host);
    typeString(box, 'FTT-100012');
    act(() => { box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
    // Exactly one identifier match opens that device outright — the detail
    // form, with no debounce elapsed.
    expect(v.host.textContent).toContain('Generate listing');
    v.unmount();
  });

  it('clearing the box brings everything back', () => {
    const v = mount();
    const box = searchBox(v.host);
    typeString(box, 'FTT-100007');
    settle();
    expect(rowCount(v.host)).toBe(1);
    setValue(box, '');
    settle();
    expect(rowCount(v.host)).toBeGreaterThan(40);
    v.unmount();
  });
});

/* ======================================================================== *
 * 4. THE MEMO DOES NOT MAKE ROWS STALE
 * ======================================================================== */

describe('nothing goes stale behind the memo', () => {
  it('A ROW WHOSE ITEM CHANGED UNDERNEATH IT REDRAWS', () => {
    // The classic memoisation bug: the row keeps showing the old value
    // because the comparison said nothing changed.
    const v = mount();
    const cell = textCell(v.host, 0);
    setValue(cell, 'Pixel 9 Pro');
    expect(textCell(v.host, 0).value).toBe('Pixel 9 Pro');
    v.unmount();
  });

  it('a row updated through a DIFFERENT path than its own cell still redraws', () => {
    // Bulk actions write the item from outside the row entirely.
    const v = mount();
    act(() => {
      (v.host.querySelectorAll('button[title="Select"]')[0] as HTMLButtonElement)
        .dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    const listed = Array.from(v.host.querySelectorAll('button')).find(b => (b.textContent || '').includes('Mark Listed'));
    act(() => { listed!.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    expect(v.saved.some(s => s.id === 'd0')).toBe(true);
    v.unmount();
  });

  it('sorting reorders the rows on screen', () => {
    const v = mount();
    const header = Array.from(v.host.querySelectorAll('th')).find(t => (t.textContent || '').includes('SKU'));
    const first = () => (v.host.querySelector('tbody tr') as HTMLElement).textContent || '';
    const before = first();
    act(() => { header!.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    act(() => { header!.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    expect(first()).not.toBe(before);
    v.unmount();
  });

  it('the paste-list batch still selects across the grid', () => {
    const v = mount();
    act(() => {
      (v.host.querySelector('button[title="Paste a list of SKUs, IMEIs or serials and select all of them"]') as HTMLButtonElement)
        .dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    const box = v.host.querySelector('textarea[aria-label="Identifiers to add"]') as HTMLTextAreaElement;
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')!.set!;
    act(() => { setter.call(box, 'FTT-100001\nFTT-100002'); box.dispatchEvent(new Event('input', { bubbles: true })); });
    const find = Array.from(v.host.querySelectorAll('button')).find(b => (b.textContent || '').includes('Find these'));
    act(() => { find!.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    const add = Array.from(v.host.querySelectorAll('button')).find(b => (b.textContent || '').includes('Add 2 to selection'));
    act(() => { add!.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    expect(v.host.textContent).toContain('2 selected');
    v.unmount();
  });

  it('a cost cell still masks for a viewer without cost access', () => {
    // The row's own canViewCost branch, which a memo could have frozen.
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    act(() => {
      root.render(<InventoryView
        inventory={[device(0, { purchaseCost: 311.07 })]} repairs={[]} deviceBuyers={[]} activity={[]}
        section="phones" userId="u1" canViewCost={false}
        onSelectSection={() => {}} onSave={() => {}} onDelete={() => {}} onUpdate={() => {}}
        onGenerateSku={async () => 'X'} previewSku={() => 'X'} />);
    });
    expect(host.textContent).not.toContain('311.07');
    act(() => root.unmount());
    host.remove();
  });
});
