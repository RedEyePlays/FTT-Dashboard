import React, { useEffect, useRef, useState } from 'react';

/**
 * THE INLINE GRID CELLS, ALL DRAFT-THEN-COMMIT.
 *
 * WHY THEY HOLD A DRAFT. A plainly controlled cell — `value={stored}`,
 * `onChange={e => save(e.target.value)}` — writes on EVERY KEYSTROKE. In this
 * app a write is `handleUpdateItem`: an audit entry plus the whole item
 * document to Firestore. Typing "iPhone 13 Pro Max" into the Item cell was
 * seventeen document writes and seventeen audit entries for one edit, and the
 * snapshot came back seventeen times, rebuilding the inventory array with new
 * object identities each time. That is also why PR #242's `React.memo` on the
 * row could not help: the row's props were genuinely new every time.
 *
 * So the cost of typing was a NETWORK WRITE PER CHARACTER, not reconciliation.
 *
 * There is a second, older reason for numbers specifically: a controlled
 * number input rewrites and canonicalises the value under the caret on every
 * keystroke ("1" → "12" → "125" as three saved values; a trailing "0" or a
 * leading "." rewritten as you type), which moves the cursor to the end.
 *
 * ONE HOOK, TWO CELLS. `useDraftCell` owns the draft, the commit rule and the
 * unmount flush; `NumberCell` and `TextCell` differ only in what they parse
 * and render. A third hand-rolled input is how two cells end up behaving
 * differently.
 */

/* ======================================================================== *
 * THE SHARED DRAFT
 * ======================================================================== */

interface DraftOptions<T> {
  /** The stored value, as it should appear in the field. */
  text: string;
  /** Parse the draft into whatever the caller stores. */
  parse: (draft: string) => T;
  /** True when the parsed draft is the same as what is stored. */
  unchanged: (parsed: T) => boolean;
  /** Write it. May return a promise; a rejection is swallowed on unmount. */
  onCommit: (value: T) => void | Promise<unknown>;
  /** A last chance to refuse the write, rolling the draft back. */
  confirm?: (value: T) => boolean;
  /** Anything besides `text` that should re-sync the draft. */
  resetOn?: unknown;
}

function useDraftCell<T>(opts: DraftOptions<T>) {
  const { text } = opts;
  const [draft, setDraft] = useState(text);
  const focused = useRef(false);
  // Everything the unmount flush needs, read at flush time rather than
  // captured: the per-cell `onCommit` closure is rebuilt on every render.
  const latest = useRef(opts);
  latest.current = opts;
  const draftRef = useRef(draft);
  draftRef.current = draft;

  /**
   * RE-SYNC FROM THE STORED VALUE — BUT NEVER WHILE THE CELL IS FOCUSED.
   *
   * Another user's edit, or a row scrolling into this cell, should update what
   * is shown. A snapshot arriving mid-word must not: overwriting a draft
   * somebody is halfway through typing is the same lost-work bug in a
   * different hat.
   */
  useEffect(() => {
    if (!focused.current) setDraft(text);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text, opts.resetOn]);

  /**
   * The last value actually written. Without it a commit can fire TWICE for
   * one edit: blur writes, and if the row then unmounts in the same tick —
   * which is exactly what a blur caused by a filter change does — the flush
   * below still sees a draft that differs from the `text` PROP, because the
   * snapshot carrying the new value has not come back yet. One edit, two
   * identical document writes and two audit entries.
   */
  const committed = useRef<string | null>(null);

  const commit = () => {
    const { parse, unchanged, onCommit, confirm, text: current } = latest.current;
    const raw = draftRef.current;
    const value = parse(raw);
    if (unchanged(value) || committed.current === raw) return;
    if (confirm && !confirm(value)) { setDraft(current); return; }
    committed.current = raw;
    onCommit(value);
  };

  /**
   * COMMIT ON UNMOUNT, which is what makes committing on blur safe.
   *
   * A row can disappear while a cell is still focused — the search filter
   * narrows, the tab changes, the page turns, somebody else's edit reorders
   * the sort. React unmounts the input and NO BLUR EVENT FIRES, so a
   * blur-only rule would silently throw away a typed model name. Losing an
   * edit is worse than the lag this change removes, so the draft is flushed
   * from the cleanup.
   *
   * A rejection is swallowed deliberately: the one way this write fails is a
   * row that was deleted out from under the cell, where "the edit did not
   * land" is the correct outcome and not something to surface as an unhandled
   * promise.
   */
  useEffect(() => () => {
    const { parse, unchanged, onCommit } = latest.current;
    const raw = draftRef.current;
    const value = parse(raw);
    if (unchanged(value) || committed.current === raw) return;
    try {
      const r = onCommit(value);
      if (r && typeof (r as Promise<unknown>).catch === 'function') (r as Promise<unknown>).catch(() => {});
    } catch { /* see above */ }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return {
    draft,
    setDraft,
    onFocus: () => { focused.current = true; },
    onBlur: () => { focused.current = false; commit(); },
    /**
     * ENTER commits (by blurring, so focus behaves as it always did).
     * ESCAPE REVERTS — with a draft there is now something to discard, and
     * cancel-the-edit is what Escape means in every grid anybody has used.
     * It stops there rather than bubbling, so discarding a cell edit can
     * never also close whatever is behind the grid.
     */
    onKeyDown: (e: React.KeyboardEvent<HTMLInputElement>) => {
      if (e.key === 'Enter') { (e.target as HTMLInputElement).blur(); return; }
      if (e.key === 'Escape') {
        e.stopPropagation();
        setDraft(latest.current.text);
        focused.current = false;
        (e.target as HTMLInputElement).blur();
      }
    },
  };
}

/* ======================================================================== *
 * NUMBERS
 * ======================================================================== */

export interface NumberCellProps {
  /** The stored value. */
  value: number;
  onCommit: (n: number) => void | Promise<unknown>;
  className: string;
  placeholder?: string;
  ariaLabel?: string;
  /**
   * Asked just before a changed value is written. Return false to refuse it;
   * the draft is then reset to the stored value. Used for the one transition
   * that feels irreversible (a first Actual price marking a device sold).
   */
  confirm?: (n: number) => boolean;
  /**
   * Anything that should re-sync the draft from `value` besides `value`
   * itself — e.g. a sale being cleared elsewhere on the row.
   */
  resetOn?: unknown;
  disabled?: boolean;
  /**
   * How a stored 0 is SHOWN. 'blank' (the default) is what the Actual and
   * Target cells have always done: empty, with the placeholder visible.
   * 'zero' prints "0", which is what the inventory grid's cost columns showed
   * before they were routed through this component — passed explicitly so
   * that change is a write-path change only and nothing on screen moves.
   */
  zeroAs?: 'blank' | 'zero';
}

export const NumberCell: React.FC<NumberCellProps> = ({
  value, onCommit, className, placeholder, ariaLabel, confirm, resetOn, disabled, zeroAs = 'blank',
}) => {
  const stored = value || 0;
  const text = stored || zeroAs === 'zero' ? String(stored) : '';
  const cell = useDraftCell<number>({
    text,
    // CLEARING THE FIELD COMMITS 0, which is what every other numeric path in
    // the app does (`parseFloat('') || 0`) and therefore what "not set"
    // already means in the data. A blank committing `undefined` would be a
    // second way to say the same thing.
    parse: d => parseFloat(d) || 0,
    unchanged: n => n === stored,
    onCommit, confirm, resetOn,
  });

  return (
    <input type="number" inputMode="decimal" value={cell.draft}
      aria-label={ariaLabel}
      placeholder={!cell.draft ? placeholder : undefined}
      disabled={disabled}
      onChange={e => cell.setDraft(e.target.value)}
      onFocus={cell.onFocus}
      onBlur={cell.onBlur}
      onKeyDown={cell.onKeyDown}
      className={className} />
  );
};

/* ======================================================================== *
 * TEXT
 * ======================================================================== */

/**
 * COPYING A CELL WITHOUT SELECTING IT BY HAND.
 *
 * Clicking an IMEI cell and pressing Ctrl+C copied nothing: a click places a
 * caret and selects no text, so the copy had nothing to take. The grid looks
 * and behaves like a spreadsheet everywhere else, where click-then-copy is
 * simply how a value comes out — and the field the owner copies is the IMEI,
 * which is precisely the one nobody wants to retype.
 *
 * SELECT-ON-FOCUS WAS THE OBVIOUS FIX AND IS NOT THE ONE TAKEN. A cell whose
 * contents are selected the instant it is focused is a cell where the next
 * keystroke silently replaces the whole value — and in this grid people click
 * into an IMEI to correct one digit. That trades a mild annoyance for data
 * loss that leaves no trace.
 *
 * So the copy itself is handled instead: when the selection is EMPTY, the
 * copy takes the whole value. Click, Ctrl+C, done — the exact gesture that
 * failed — and because nothing is ever pre-selected, typing is completely
 * unaffected and there is nothing to protect against. A real selection still
 * copies exactly what was selected, so selecting half an IMEI still works.
 *
 * Applied to every text cell rather than only the identifier columns: it
 * costs nothing on a model name, and a rule about which columns are
 * copyable is a rule somebody has to remember.
 */
const copyWholeValueWhenNothingSelected = (
  e: React.ClipboardEvent<HTMLInputElement>,
  value: string,
) => {
  const el = e.currentTarget;
  const hasSelection = el.selectionStart !== el.selectionEnd;
  if (hasSelection || !value) return;
  e.clipboardData.setData('text/plain', value);
  e.preventDefault();
};

export interface TextCellProps {
  value: string;
  onCommit: (v: string) => void | Promise<unknown>;
  className: string;
  placeholder?: string;
  title?: string;
  ariaLabel?: string;
  resetOn?: unknown;
}

export const TextCell: React.FC<TextCellProps> = ({
  value, onCommit, className, placeholder, title, ariaLabel, resetOn,
}) => {
  const text = value ?? '';
  const cell = useDraftCell<string>({
    text,
    parse: d => d,
    unchanged: v => v === text,
    onCommit, resetOn,
  });

  return (
    <input type="text" value={cell.draft}
      aria-label={ariaLabel}
      title={title}
      placeholder={placeholder}
      onChange={e => cell.setDraft(e.target.value)}
      onFocus={cell.onFocus}
      onBlur={cell.onBlur}
      onKeyDown={cell.onKeyDown}
      onCopy={e => copyWholeValueWhenNothingSelected(e, cell.draft)}
      className={className} />
  );
};
