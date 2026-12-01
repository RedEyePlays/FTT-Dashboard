// @vitest-environment happy-dom
import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { createRoot } from 'react-dom/client';
import { act } from 'react';
import { InventoryView } from './InventoryView';
import { NumberCell, TextCell } from './gridCells';
import { InventoryItem } from '../types';

/**
 * EVERY CHARACTER TYPED INTO A GRID CELL WROTE TO FIRESTORE.
 *
 * `onChange={e => onUpdate(i.id, 'item', e.target.value)}` ran
 * `handleUpdateItem` per keystroke, and that writes an audit entry AND the
 * whole item document. "iPhone 13 Pro Max" was seventeen document writes and
 * seventeen audit entries for one edit — and seventeen snapshots coming back,
 * rebuilding the inventory array with fresh object identities, which is why
 * PR #242's row memo could not help: the row's props really were new every
 * time.
 *
 * The first test below is the bug. It counts writes.
 */

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const device = (k: number, p: Partial<InventoryItem> = {}): InventoryItem => ({
  id: `d${k}`, kind: 'device', sku: `FTT-${String(100000 + k)}`, date: '2026-01-01',
  item: `iPhone ${13 + (k % 4)} Pro Max`, imei: `49015420323${String(1000 + k)}`,
  boughtFrom: 'Kijiji', purchaseCost: 300, repairCost: 20, soldDate: '', soldTo: '',
  salePrice: 0, notes: '', deviceType: 'Phone', condition: 'Good', storage: '256GB',
  targetSalePrice: 500, deviceStatus: 'ready', ...p,
} as InventoryItem);

/**
 * The grid wired as App wires it, counting what reaches `handleUpdateItem` —
 * which is one audit entry plus one `saveItem` per call, so the call count IS
 * the write count.
 */
/**
 * `echo` is whether the write comes straight back as a new prop.
 *
 * Firestore does NOT work that way: `saveItem` is a network round trip and
 * the snapshot arrives later. A harness that echoes synchronously hides every
 * bug that depends on the stored prop still being stale — so the
 * double-write test below turns it off and behaves like an in-flight write.
 */
function mount(
  inventory = Array.from({ length: 12 }, (_, k) => device(k)),
  { echo = true }: { echo?: boolean } = {},
) {
  const writes: { id: string; field: string; value: unknown }[] = [];
  const Harness: React.FC = () => {
    const [inv, setInv] = React.useState(inventory);
    return (
      <InventoryView
        inventory={inv} repairs={[]} deviceBuyers={[]} activity={[]}
        section="phones" userId="u1" canViewCost
        onSelectSection={() => {}} onSave={() => {}} onDelete={() => {}}
        onUpdate={(id, f, v) => {
          writes.push({ id, field: f as string, value: v });
          if (echo) setInv(rows => rows.map(r => (r.id === id ? { ...r, [f]: v } : r)));
        }}
        onGenerateSku={async () => 'FTT-X'} previewSku={() => 'FTT-X'}
      />
    );
  };
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  act(() => { root.render(<Harness />); });
  return { host, writes, unmount: () => { act(() => root.unmount()); host.remove(); } };
}

const setValue = (el: HTMLInputElement, v: string) => {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!;
  act(() => { setter.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })); });
};
const typeString = (el: HTMLInputElement, text: string) => {
  for (let k = 1; k <= text.length; k++) setValue(el, text.slice(0, k));
};
/** React attaches onBlur to the bubbling `focusout`, not to `blur`. */
const commit = (el: HTMLInputElement) =>
  act(() => { el.dispatchEvent(new FocusEvent('focusout', { bubbles: true })); });
const press = (el: HTMLInputElement, key: string) =>
  act(() => { el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })); });

const cells = (host: HTMLElement, rowIdx: number) =>
  Array.from(host.querySelectorAll('tbody tr')[rowIdx].querySelectorAll('input'));
const textCell = (host: HTMLElement, rowIdx = 0, colIdx = 0) =>
  cells(host, rowIdx).filter(i => i.type === 'text')[colIdx] as HTMLInputElement;
const numberCell = (host: HTMLElement, rowIdx = 0, colIdx = 0) =>
  cells(host, rowIdx).filter(i => i.type === 'number')[colIdx] as HTMLInputElement;

/* ======================================================================== *
 * 1. THE BUG: ONE EDIT, ONE WRITE
 * ======================================================================== */

describe('an edit is written once, not once per character', () => {
  it('TYPING A MODEL NAME PRODUCES ONE WRITE AND ONE AUDIT ENTRY', () => {
    // 17 characters. Before: 17 document writes and 17 audit entries.
    const v = mount();
    const cell = textCell(v.host, 0, 2);     // sku, imei, item
    typeString(cell, 'Galaxy S24 Ultra 1TB');  // 20 characters
    expect(v.writes).toHaveLength(0);
    commit(cell);
    expect(v.writes).toEqual([{ id: 'd0', field: 'item', value: 'Galaxy S24 Ultra 1TB' }]);
    v.unmount();
  });

  it('and a number cell does too — Purchase, Repair, Target and the rest', () => {
    // These were NOT already safe: only the Actual column went through
    // NumberCell; every other number column wrote a whole document per digit.
    const v = mount();
    const cell = numberCell(v.host, 0, 0);
    typeString(cell, '1250');
    expect(v.writes).toHaveLength(0);
    commit(cell);
    expect(v.writes).toHaveLength(1);
    expect(v.writes[0].value).toBe(1250);
    v.unmount();
  });

  it('Enter finishes the edit too', () => {
    const v = mount();
    const cell = textCell(v.host, 0, 2);
    act(() => { cell.focus(); });
    typeString(cell, 'Pixel 9');
    press(cell, 'Enter');
    expect(v.writes).toEqual([{ id: 'd0', field: 'item', value: 'Pixel 9' }]);
    v.unmount();
  });

  it('finishing an edit that changed nothing writes nothing', () => {
    const v = mount();
    const cell = textCell(v.host, 0, 2);
    commit(cell);
    typeString(cell, 'iPhone 13 Pro Max');   // back to what it already was
    commit(cell);
    expect(v.writes).toHaveLength(0);
    v.unmount();
  });

  it('two separate edits are two writes', () => {
    const v = mount();
    const a = textCell(v.host, 0, 2);
    typeString(a, 'Pixel 9');
    commit(a);
    const b = textCell(v.host, 1, 2);
    typeString(b, 'Galaxy S24');
    commit(b);
    expect(v.writes.map(w => w.id)).toEqual(['d0', 'd1']);
    v.unmount();
  });
});

/* ======================================================================== *
 * 2. NO EDIT IS LOST
 * ======================================================================== */

describe('an unfinished edit is not thrown away', () => {
  it('EVERY CHARACTER LANDS, IN ORDER', () => {
    const v = mount();
    const cell = textCell(v.host, 0, 2);
    const text = 'Samsung Galaxy S24 Ultra 512GB';
    typeString(cell, text);
    expect(cell.value).toBe(text);
    commit(cell);
    expect(v.writes[0].value).toBe(text);
    v.unmount();
  });

  it('A ROW THAT UNMOUNTS MID-TYPE STILL SAVES — the risk of committing on blur', () => {
    // The filter narrows, the tab changes, the page turns: React unmounts the
    // input and no blur ever fires. Losing a typed model name silently is
    // worse than the lag this change removes. Unmounting the tree outright is
    // the same thing those all do to the row.
    const v = mount();
    const cell = textCell(v.host, 0, 2);
    typeString(cell, 'Pixel 9 Pro Fold');
    expect(v.writes).toHaveLength(0);
    // Narrow the search so that row leaves the table entirely.
    v.unmount();
    expect(v.writes).toEqual([{ id: 'd0', field: 'item', value: 'Pixel 9 Pro Fold' }]);
  });

  it('…and an untouched cell writes nothing when it unmounts', () => {
    const v = mount();
    const cell = textCell(v.host, 0, 2);
    act(() => { cell.focus(); });
    v.unmount();
    expect(v.writes).toHaveLength(0);
  });

  it('ESCAPE REVERTS the edit and writes nothing', () => {
    const v = mount();
    const cell = textCell(v.host, 0, 2);
    typeString(cell, 'a mistake');
    press(cell, 'Escape');
    expect(cell.value).toBe('iPhone 13 Pro Max');
    commit(cell);
    expect(v.writes).toHaveLength(0);
    v.unmount();
  });
});

/* ======================================================================== *
 * 3. COPYING A CELL
 * ======================================================================== */

describe('copying a value out of a cell', () => {
  /** A copy event with a recording clipboard, as the browser fires one. */
  const copyFrom = (el: HTMLInputElement) => {
    const data: Record<string, string> = {};
    let prevented = false;
    const e = new Event('copy', { bubbles: true, cancelable: true }) as unknown as ClipboardEvent;
    Object.defineProperty(e, 'clipboardData', {
      value: { setData: (t: string, v: string) => { data[t] = v; } },
    });
    const origPrevent = e.preventDefault.bind(e);
    e.preventDefault = () => { prevented = true; origPrevent(); };
    act(() => { el.dispatchEvent(e); });
    return { copied: data['text/plain'], prevented };
  };

  it('CLICKING A CELL AND COPYING TAKES THE WHOLE VALUE — the reported bug', () => {
    // A click places a caret and selects nothing, so the copy had nothing to
    // take and the IMEI came out empty.
    const v = mount();
    const imei = textCell(v.host, 0, 1);
    act(() => { imei.focus(); imei.setSelectionRange(0, 0); });
    const { copied, prevented } = copyFrom(imei);
    expect(copied).toBe('490154203231000');
    expect(prevented).toBe(true);
    v.unmount();
  });

  it('but a REAL selection still copies exactly what was selected', () => {
    const v = mount();
    const imei = textCell(v.host, 0, 1);
    act(() => { imei.focus(); imei.setSelectionRange(0, 4); });
    const { copied, prevented } = copyFrom(imei);
    expect(copied).toBeUndefined();   // the browser's own copy is left alone
    expect(prevented).toBe(false);
    v.unmount();
  });

  it('NOTHING IS PRE-SELECTED, so the next keystroke cannot wipe the value', () => {
    // Select-on-focus would have made this one line, and would have turned
    // "click into an IMEI to fix a digit" into "replace the whole IMEI".
    const v = mount();
    const imei = textCell(v.host, 0, 1);
    act(() => { imei.focus(); });
    expect(imei.selectionStart).toBe(imei.selectionEnd);
    v.unmount();
  });

  it('an empty cell copies nothing rather than hijacking the event', () => {
    const v = mount([device(0, { notes: '' })]);
    const cell = textCell(v.host, 0, 2);
    act(() => { cell.focus(); });
    setValue(cell, '');
    const { copied, prevented } = copyFrom(cell);
    expect(copied).toBeUndefined();
    expect(prevented).toBe(false);
    v.unmount();
  });
});

/* ======================================================================== *
 * 4. THE CELLS THEMSELVES
 * ======================================================================== */

describe('the shared cells', () => {
  const mountCell = (ui: React.ReactElement) => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    act(() => { root.render(ui); });
    return {
      input: () => host.querySelector('input') as HTMLInputElement,
      rerender: (next: React.ReactElement) => act(() => { root.render(next); }),
      unmount: () => { act(() => root.unmount()); host.remove(); },
    };
  };

  it('NumberCell still blanks a stored 0 by default — unchanged for Actual and Target', () => {
    const v = mountCell(<NumberCell value={0} onCommit={() => {}} className="" placeholder="—" />);
    expect(v.input().value).toBe('');
    v.unmount();
  });

  it('…and prints it when the grid asks for that, so no cost column changed on screen', () => {
    const v = mountCell(<NumberCell value={0} zeroAs="zero" onCommit={() => {}} className="" />);
    expect(v.input().value).toBe('0');
    v.unmount();
  });

  it('NumberCell still refuses a commit its `confirm` rejects, and rolls back', () => {
    const onCommit = vi.fn();
    const v = mountCell(<NumberCell value={100} onCommit={onCommit} confirm={() => false} className="" />);
    setValue(v.input(), '250');
    commit(v.input());
    expect(onCommit).not.toHaveBeenCalled();
    expect(v.input().value).toBe('100');
    v.unmount();
  });

  it('a value changed elsewhere redraws the cell when it is NOT focused', () => {
    const v = mountCell(<TextCell value="iPhone 13" onCommit={() => {}} className="" />);
    v.rerender(<TextCell value="iPhone 14" onCommit={() => {}} className="" />);
    expect(v.input().value).toBe('iPhone 14');
    v.unmount();
  });

  it('BUT A SNAPSHOT ARRIVING MID-WORD DOES NOT OVERWRITE WHAT IS BEING TYPED', () => {
    const v = mountCell(<TextCell value="iPhone 13" onCommit={() => {}} className="" />);
    act(() => { v.input().focus(); });
    setValue(v.input(), 'Pixel 9 Pr');
    v.rerender(<TextCell value="something else entirely" onCommit={() => {}} className="" />);
    expect(v.input().value).toBe('Pixel 9 Pr');
    v.unmount();
  });

  it('a commit that rejects on unmount does not become an unhandled rejection', () => {
    const v = mountCell(
      <TextCell value="a" className="" onCommit={() => Promise.reject(new Error('row deleted'))} />);
    setValue(v.input(), 'b');
    expect(() => v.unmount()).not.toThrow();
  });
});

/* ======================================================================== *
 * 5. THE NOTE EDITOR — the same bug, the longest text
 * ======================================================================== */

describe('the note drawer writes once, not once per character', () => {
  // The Notes cell is a button showing the note (or "Add note…"), not an input.
  const openNotes = (v: ReturnType<typeof mount>) => {
    const btn = Array.from(v.host.querySelectorAll('tbody tr button'))
      .find(b => (b.textContent || '').includes('Add note'));
    expect(btn, 'notes cell').toBeTruthy();
    act(() => { (btn as HTMLButtonElement).dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    return v.host.querySelector('textarea') as HTMLTextAreaElement;
  };
  const typeArea = (el: HTMLTextAreaElement, text: string) => {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')!.set!;
    for (let k = 1; k <= text.length; k++) {
      act(() => { setter.call(el, text.slice(0, k)); el.dispatchEvent(new Event('input', { bubbles: true })); });
    }
  };

  it('A PARAGRAPH IS ONE WRITE, not one per character', () => {
    // A note is the field people write paragraphs into; this was the worst
    // instance of the bug by a distance.
    const v = mount();
    const area = openNotes(v);
    expect(area).toBeTruthy();
    const note = 'Rear glass replaced March 2026. Battery at 89%. Charges fine.';
    typeArea(area, note);
    expect(v.writes).toHaveLength(0);
    const done = Array.from(v.host.querySelectorAll('button')).find(b => b.textContent === 'Done');
    act(() => { done!.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    expect(v.writes).toEqual([{ id: 'd0', field: 'notes', value: note }]);
    v.unmount();
  });

  it('and a note left unsaved when the drawer disappears is still written', () => {
    const v = mount();
    const area = openNotes(v);
    typeArea(area, 'half a thought');
    v.unmount();
    expect(v.writes).toEqual([{ id: 'd0', field: 'notes', value: 'half a thought' }]);
  });
});

/* ======================================================================== *
 * 6. ONE EDIT IS ONE WRITE EVEN WHEN BOTH RULES FIRE
 * ======================================================================== */

describe('committing twice for one edit', () => {
  it('BLUR FOLLOWED BY UNMOUNT IN THE SAME TICK IS STILL ONE WRITE', () => {
    // A blur caused by the row disappearing fires both the blur commit and
    // the unmount flush, and the stored prop has not caught up in between.
    // `echo: false` — the write is in flight, so the stored prop is still the
    // old value when the unmount flush runs. That is the real sequence; a
    // harness that echoed synchronously would never reach this.
    const v = mount(undefined, { echo: false });
    const cell = textCell(v.host, 0, 2);
    typeString(cell, 'Pixel 9 Pro');
    commit(cell);
    v.unmount();
    expect(v.writes).toEqual([{ id: 'd0', field: 'item', value: 'Pixel 9 Pro' }]);
  });

  it('…and typing again after a commit writes again', () => {
    // The guard must not swallow a genuine second edit.
    const v = mount();
    const cell = textCell(v.host, 0, 2);
    typeString(cell, 'Pixel 9');
    commit(cell);
    typeString(textCell(v.host, 0, 2), 'Pixel 9 Pro');
    commit(textCell(v.host, 0, 2));
    expect(v.writes.map(w => w.value)).toEqual(['Pixel 9', 'Pixel 9 Pro']);
    v.unmount();
  });
});
