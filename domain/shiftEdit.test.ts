import { describe, it, expect } from 'vitest';
import {
  ShiftEdit, validateShiftEdit, isValidShiftEdit, shiftEditChanges, shiftEditPreview,
  applyShiftEdit, correctionLines, correctionHistoryLines, periodLockFor, PERIOD_LOCK_WARNING,
  workedHours, periodPayFor, payPeriodFor, toISODate, isCorrectedEntry, round2,
  PAY_CYCLE_DAYS,
} from './timeclock';
import { TimeEntry, TimeBreak, PayPeriodPaid, PayPeriodApproval } from '../types';

/**
 * EDITING A SHIFT THAT IS WRONG.
 *
 * The screen tests live in components/TimeClockView.shiftEdit.test.tsx; the
 * server-side boundary in rules-tests/timeEntries.rules.test.ts. This file is
 * the arithmetic and the rules of what may be saved — the part that must not
 * be re-derived anywhere else, because hours are money.
 *
 * Times are built from a fixed UTC day so the numbers in the assertions are
 * the numbers somebody can check by hand.
 */

const DAY = Date.UTC(2026, 10, 2); // Mon 2 Nov 2026, 00:00 UTC
const at = (h: number, m = 0) => DAY + h * 3_600_000 + m * 60_000;
const NOW = at(23, 0);

const ANCHOR = '2024-01-01';
const CYCLE_DAYS = PAY_CYCLE_DAYS.biweekly;

/** Sanchit's shift: clocked in at 10:53, out at 17:00, no breaks. */
const shift = (over: Partial<TimeEntry> = {}): TimeEntry => ({
  id: 's1', userId: 'u3', userEmail: 'sanchit@shop.test',
  clockIn: at(10, 53), clockOut: at(17, 0), breaks: [],
  ...over,
});

const edit = (e: TimeEntry, over: Partial<ShiftEdit> = {}): ShiftEdit => ({
  clockIn: e.clockIn, clockOut: e.clockOut, breaks: e.breaks || [], ...over,
});

const brk = (over: Partial<TimeBreak> = {}): TimeBreak => ({
  id: 'b1', start: at(13, 0), end: at(13, 30), reason: 'lunch', ...over,
});

const EDITOR = { note: 'kiosk clock-in was early', correctedByEmail: 'owner@shop.test' };

/* ======================================================================== *
 * THE HOURS
 * ======================================================================== */

describe('moving a clock-in changes the hours, the period total and the gross', () => {
  it('10:53 → 11:00 drops the shift by 0.12 h', () => {
    const e = shift();
    const next = applyShiftEdit(e, edit(e, { clockIn: at(11, 0) }), 'o1', NOW, EDITOR);
    const before = workedHours(e, NOW);
    const after = workedHours(next, NOW);
    expect(round2(before)).toBe(6.12);
    expect(round2(after)).toBe(6.0);
    expect(round2(before - after)).toBe(0.12);
  });

  it('the PERIOD TOTAL and GROSS PAY move with it — nothing stores the hours', () => {
    const e = shift();
    const period = payPeriodFor(e.clockIn, CYCLE_DAYS, ANCHOR);
    const rate = 17;

    const before = periodPayFor([e], 'u3', rate, period, NOW);
    expect(before.hours).toBe(6.12);
    expect(before.gross).toBe(round2(6.12 * 17)); // 104.04

    const next = applyShiftEdit(e, edit(e, { clockIn: at(11, 0) }), 'o1', NOW, EDITOR);
    const after = periodPayFor([next], 'u3', rate, period, NOW);
    expect(after.hours).toBe(6.0);
    expect(after.gross).toBe(102);
    // Derived, not stored: the edited entry carries no hours or pay field.
    expect(Object.keys(next)).not.toContain('hours');
    expect(Object.keys(next)).not.toContain('gross');
  });
});

describe('breaks change the hours exactly as the shop pays them', () => {
  it('adding a 30-minute UNPAID lunch takes 0.5 h off', () => {
    const e = shift();
    const next = applyShiftEdit(e, edit(e, { breaks: [brk()] }), 'o1', NOW, EDITOR);
    // No paid-break reasons configured: every break is deducted.
    expect(round2(workedHours(e, NOW, []))).toBe(6.12);
    expect(round2(workedHours(next, NOW, []))).toBe(5.62);
  });

  it('the same 30-minute lunch takes NOTHING off where lunch is paid', () => {
    const e = shift();
    const next = applyShiftEdit(e, edit(e, { breaks: [brk()] }), 'o1', NOW, EDITOR);
    expect(round2(workedHours(next, NOW, ['lunch']))).toBe(6.12);
    // And the same break under a different reason is still deducted, so it is
    // the REASON doing the work rather than the edit path.
    const personal = applyShiftEdit(e, edit(e, { breaks: [brk({ reason: 'personal' })] }), 'o1', NOW, EDITOR);
    expect(round2(workedHours(personal, NOW, ['lunch']))).toBe(5.62);
  });

  it('removing a break restores the hours', () => {
    const withLunch = shift({ breaks: [brk()] });
    expect(round2(workedHours(withLunch, NOW, []))).toBe(5.62);
    const next = applyShiftEdit(withLunch, edit(withLunch, { breaks: [] }), 'o1', NOW, EDITOR);
    expect(round2(workedHours(next, NOW, []))).toBe(6.12);
  });
});

/* ======================================================================== *
 * WHAT MAY NOT BE SAVED
 * ======================================================================== */

describe('an edit that cannot be true is refused', () => {
  const e = shift();

  it('accepts the straightforward edit', () => {
    expect(validateShiftEdit(e, edit(e, { clockIn: at(11, 0) }), NOW)).toEqual([]);
    expect(isValidShiftEdit(e, edit(e, { clockIn: at(11, 0) }), NOW)).toBe(true);
  });

  it('clock-out before clock-in', () => {
    const p = validateShiftEdit(e, edit(e, { clockOut: at(9, 0) }), NOW);
    expect(p.map(x => x.code)).toContain('clock-out-before-in');
  });

  it('a clock-in in the future', () => {
    const p = validateShiftEdit(e, edit(e, { clockIn: NOW + 60_000, clockOut: NOW + 120_000 }), NOW);
    expect(p.map(x => x.code)).toContain('future');
  });

  it('a clock-out in the future', () => {
    const p = validateShiftEdit(e, edit(e, { clockOut: NOW + 60_000 }), NOW);
    expect(p.map(x => x.code)).toContain('future');
  });

  it('a break in the future', () => {
    const open = shift({ clockOut: undefined });
    const p = validateShiftEdit(open, edit(open, { breaks: [brk({ start: NOW + 60_000, end: NOW + 120_000 })] }), NOW);
    expect(p.map(x => x.code)).toContain('future');
  });

  it('a break that starts before the shift', () => {
    const p = validateShiftEdit(e, edit(e, { breaks: [brk({ start: at(10, 0), end: at(10, 30) })] }), NOW);
    expect(p.map(x => x.code)).toContain('break-outside-shift');
  });

  it('a break that runs past the clock-out', () => {
    const p = validateShiftEdit(e, edit(e, { breaks: [brk({ start: at(16, 45), end: at(17, 30) })] }), NOW);
    expect(p.map(x => x.code)).toContain('break-outside-shift');
  });

  it('MOVING THE CLOCK-IN PAST AN EXISTING BREAK is caught', () => {
    // The case the clamp in `breakMs` would otherwise swallow in silence.
    const withLunch = shift({ breaks: [brk({ start: at(11, 0), end: at(11, 30) })] });
    const p = validateShiftEdit(withLunch, edit(withLunch, { clockIn: at(12, 0) }), NOW);
    expect(p.map(x => x.code)).toContain('break-outside-shift');
  });

  it('a break that ends before it starts', () => {
    const p = validateShiftEdit(e, edit(e, { breaks: [brk({ start: at(14, 0), end: at(13, 0) })] }), NOW);
    expect(p.map(x => x.code)).toContain('break-backwards');
  });

  it('two breaks that overlap', () => {
    const p = validateShiftEdit(e, edit(e, {
      breaks: [brk({ id: 'b1', start: at(13, 0), end: at(13, 45) }), brk({ id: 'b2', start: at(13, 30), end: at(14, 0) })],
    }), NOW);
    expect(p.map(x => x.code)).toContain('breaks-overlap');
  });

  it('two breaks that merely touch do NOT overlap', () => {
    expect(validateShiftEdit(e, edit(e, {
      breaks: [brk({ id: 'b1', start: at(13, 0), end: at(13, 30) }), brk({ id: 'b2', start: at(13, 30), end: at(14, 0) })],
    }), NOW)).toEqual([]);
  });

  it('a break order that puts the later one first still catches the overlap', () => {
    const p = validateShiftEdit(e, edit(e, {
      breaks: [brk({ id: 'b2', start: at(13, 30), end: at(14, 0) }), brk({ id: 'b1', start: at(13, 0), end: at(13, 45) })],
    }), NOW);
    expect(p.map(x => x.code)).toContain('breaks-overlap');
  });

  it('a shift that would overlap another shift for the SAME person', () => {
    const other = shift({ id: 's2', clockIn: at(18, 0), clockOut: at(21, 0) });
    const p = validateShiftEdit(e, edit(e, { clockOut: at(19, 0) }), NOW, [other]);
    expect(p.map(x => x.code)).toContain('shift-overlap');
  });

  it('the same clash on SOMEBODY ELSE\'s shift is not a clash', () => {
    const theirs = shift({ id: 's2', userId: 'u4', clockIn: at(18, 0), clockOut: at(21, 0) });
    expect(validateShiftEdit(e, edit(e, { clockOut: at(19, 0) }), NOW, [theirs])).toEqual([]);
  });

  it('the entry being edited is not an overlap with itself', () => {
    expect(validateShiftEdit(e, edit(e, { clockIn: at(11, 0) }), NOW, [e])).toEqual([]);
  });

  it('shifts that merely touch end-to-start are allowed', () => {
    const other = shift({ id: 's2', clockIn: at(17, 0), clockOut: at(21, 0) });
    expect(validateShiftEdit(e, edit(e, {}), NOW, [other])).toEqual([]);
  });

  it('an OPEN shift collides by its running end, not by its clock-in alone', () => {
    const open = shift({ id: 's2', clockIn: at(20, 0), clockOut: undefined });
    const p = validateShiftEdit(e, edit(e, { clockOut: at(21, 0) }), NOW, [open]);
    expect(p.map(x => x.code)).toContain('shift-overlap');
  });

  it('a missing clock-in is one problem, not a cascade', () => {
    const p = validateShiftEdit(e, edit(e, { clockIn: NaN }), NOW);
    expect(p.map(x => x.code)).toEqual(['clock-in-missing']);
  });
});

describe('an open shift', () => {
  const open = shift({ clockOut: undefined });

  it('can have its clock-in and breaks edited and STAY OPEN', () => {
    expect(validateShiftEdit(open, { clockIn: at(11, 0), breaks: [brk()] }, NOW)).toEqual([]);
    const next = applyShiftEdit(open, { clockIn: at(11, 0), breaks: [brk()] }, 'o1', NOW, EDITOR);
    expect(next.clockOut).toBeUndefined();
  });

  it('can be CLOSED by entering a clock-out', () => {
    const next = applyShiftEdit(open, { clockIn: open.clockIn, clockOut: at(17, 0), breaks: [] }, 'o1', NOW, EDITOR);
    expect(next.clockOut).toBe(at(17, 0));
    expect(round2(workedHours(next, NOW))).toBe(6.12);
  });

  it('a CLOSED shift cannot be reopened by blanking the clock-out', () => {
    const closed = shift();
    const p = validateShiftEdit(closed, { clockIn: closed.clockIn, breaks: [] }, NOW);
    expect(p.map(x => x.code)).toContain('reopen');
  });
});

/* ======================================================================== *
 * WHERE THE SHIFT WAS WORKED — NEVER TOUCHED
 * ======================================================================== */

describe('location is fixed for the life of the shift', () => {
  it('survives an edit that moves the clock-in', () => {
    const e = shift({ locationId: 'brampton', locationSource: 'kiosk' });
    const next = applyShiftEdit(e, edit(e, { clockIn: at(11, 0) }), 'o1', NOW, EDITOR);
    expect(next.locationId).toBe('brampton');
    expect(next.locationSource).toBe('kiosk');
  });

  it('the editable shape has no location field to set at all', () => {
    const e = shift({ locationId: 'brampton' });
    // A ShiftEdit carries exactly three keys; nothing in it can name a store.
    expect(Object.keys(edit(e)).sort()).toEqual(['breaks', 'clockIn', 'clockOut']);
    expect(shiftEditPreview(e, edit(e, { clockIn: at(11, 0) })).locationId).toBe('brampton');
  });
});

/* ======================================================================== *
 * HISTORY AND AUDIT
 * ======================================================================== */

describe('corrections are appended, with before and after', () => {
  it('records every field one save touched', () => {
    const e = shift({ breaks: [brk({ id: 'keep' }), brk({ id: 'gone', start: at(15, 0), end: at(15, 15), reason: 'bank' })] });
    const next = applyShiftEdit(e, {
      clockIn: at(11, 0),
      clockOut: at(17, 30),
      breaks: [brk({ id: 'keep', end: at(13, 45) }), brk({ id: 'new', start: at(16, 0), end: at(16, 10), reason: 'personal' })],
    }, 'o1', NOW, EDITOR);

    expect(next.corrections).toHaveLength(1);
    const c = next.corrections![0];
    expect(c.correctedBy).toBe('o1');
    expect(c.correctedByEmail).toBe('owner@shop.test');
    expect(c.correctedAt).toBe(NOW);
    expect(c.note).toBe('kiosk clock-in was early');

    const changes = c.changes!;
    expect(changes.find(x => x.field === 'clockIn')).toEqual({ field: 'clockIn', from: at(10, 53), to: at(11, 0) });
    expect(changes.find(x => x.field === 'clockOut')).toEqual({ field: 'clockOut', from: at(17, 0), to: at(17, 30) });
    const kept = changes.find(x => x.breakId === 'keep')!;
    expect(kept.change).toBe('edited');
    expect(kept.fromBreak!.end).toBe(at(13, 30));
    expect(kept.toBreak!.end).toBe(at(13, 45));
    expect(changes.find(x => x.breakId === 'new')!.change).toBe('added');
    expect(changes.find(x => x.breakId === 'gone')!.change).toBe('removed');
  });

  it('APPENDS — the original punch stays visible however many edits follow', () => {
    const e = shift();
    const once = applyShiftEdit(e, edit(e, { clockIn: at(11, 0) }), 'o1', NOW, EDITOR);
    const twice = applyShiftEdit(once, edit(once, { clockIn: at(11, 15) }), 'o1', NOW + 1000, { note: 'again' });
    expect(twice.corrections).toHaveLength(2);
    // The first correction still carries the ORIGINAL 10:53.
    expect(twice.corrections![0].changes![0].from).toBe(at(10, 53));
    expect(twice.corrections![1].changes![0].from).toBe(at(11, 0));
    expect(isCorrectedEntry(twice)).toBe(true);
  });

  it('BREAKS ARE MATCHED BY ID, not by position', () => {
    // The history has to answer "what happened to that lunch", so a break
    // whose time moved must read as ONE 'edited' change — even when the rows
    // arrive in a different order than they were stored in.
    const e = shift({
      breaks: [
        brk({ id: 'lunch', start: at(13, 0), end: at(13, 30), reason: 'lunch' }),
        brk({ id: 'run', start: at(15, 0), end: at(15, 15), reason: 'bank' }),
      ],
    });
    const changes = shiftEditChanges(e, edit(e, {
      breaks: [
        brk({ id: 'run', start: at(15, 0), end: at(15, 15), reason: 'bank' }),
        brk({ id: 'lunch', start: at(13, 0), end: at(14, 0), reason: 'lunch' }),
      ],
    }));
    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatchObject({ breakId: 'lunch', change: 'edited' });
    expect(changes[0].fromBreak!.end).toBe(at(13, 30));
    expect(changes[0].toBreak!.end).toBe(at(14, 0));
  });

  it('records nothing for a field that did not change', () => {
    const e = shift({ breaks: [brk()] });
    expect(shiftEditChanges(e, edit(e))).toEqual([]);
  });

  it('closing an open shift records a clock-out change with no "from"', () => {
    const open = shift({ clockOut: undefined });
    const [change] = shiftEditChanges(open, { clockIn: open.clockIn, clockOut: at(17, 0), breaks: [] });
    expect(change).toEqual({ field: 'clockOut', to: at(17, 0) });
    expect('from' in change).toBe(false); // Firestore stores no undefined
  });

  it('a break note is dropped when the reason moves away from "other"', () => {
    const e = shift({ breaks: [brk({ reason: 'other', note: 'dentist' })] });
    const [change] = shiftEditChanges(e, edit(e, { breaks: [brk({ reason: 'lunch' })] }));
    expect(change.change).toBe('edited');
    expect(change.fromBreak!.note).toBe('dentist');
    expect(change.toBreak!.note).toBeUndefined();
  });
});

describe('the correction history reads back, in BOTH shapes', () => {
  const fmt = (ms: number) => new Date(ms).toISOString().slice(11, 16);
  const when = (ms: number) => new Date(ms).toISOString().slice(0, 16);

  it('an OLD clock-out-only correction still displays, with no migration', () => {
    // Exactly the shape every correction written before shift editing has.
    const legacy: TimeEntry = shift({
      corrections: [{ correctedBy: 'm1', correctedByEmail: 'manager@shop.test', correctedAt: NOW, fromClockOut: undefined, toClockOut: at(17, 0) }],
    });
    const lines = correctionHistoryLines(legacy, fmt, when);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('Clock-out open → 17:00');
    expect(lines[0]).toContain('manager@shop.test');
  });

  it('a legacy correction that moved an existing clock-out', () => {
    const lines = correctionLines({ correctedBy: 'm1', correctedAt: NOW, fromClockOut: at(5, 56), toClockOut: at(17, 0) }, fmt);
    expect(lines).toEqual(['Clock-out 05:56 → 17:00']);
  });

  it('a shift edit reads as one line per field changed', () => {
    const e = shift({ breaks: [brk({ id: 'gone' })] });
    const next = applyShiftEdit(e, { clockIn: at(11, 0), clockOut: at(17, 0), breaks: [] }, 'o1', NOW, EDITOR);
    const lines = correctionLines(next.corrections![0], fmt);
    expect(lines).toEqual([
      'Clock-in 10:53 → 11:00',
      'Break removed: Lunch 13:00–13:30',
    ]);
  });

  it('the note is on every line of the edit it explains', () => {
    const e = shift();
    const next = applyShiftEdit(e, edit(e, { clockIn: at(11, 0) }), 'o1', NOW, EDITOR);
    expect(correctionHistoryLines(next, fmt, when)[0]).toContain('— kiosk clock-in was early');
  });
});

/* ======================================================================== *
 * APPROVED AND PAID PERIODS
 * ======================================================================== */

describe('a shift in a signed-off period is flagged before it is edited', () => {
  const e = shift();
  const startISO = toISODate(payPeriodFor(e.clockIn, CYCLE_DAYS, ANCHOR).start);
  const ctx = (payPeriods: PayPeriodPaid[], approvals: PayPeriodApproval[]) =>
    ({ payPeriods, approvals, cycleDays: CYCLE_DAYS, anchorISO: ANCHOR });
  const paidRec = { userId: 'u3', periodStart: startISO } as PayPeriodPaid;
  const approvalRec = { userId: 'u3', periodStart: startISO } as PayPeriodApproval;

  it('open when neither record exists', () => {
    expect(periodLockFor(e, ctx([], []))).toBe('open');
  });

  it('approved but not paid', () => {
    expect(periodLockFor(e, ctx([], [approvalRec]))).toBe('approved');
    expect(PERIOD_LOCK_WARNING.approved).toContain('re-approve after saving');
  });

  it('PAID WINS over approved — the money has already moved', () => {
    expect(periodLockFor(e, ctx([paidRec], [approvalRec]))).toBe('paid');
    expect(PERIOD_LOCK_WARNING.paid).toContain('will not change the amount already paid');
  });

  it('somebody ELSE\'s approval does not lock this shift', () => {
    expect(periodLockFor(e, ctx([], [{ ...approvalRec, userId: 'u4' }]))).toBe('open');
  });

  it('an approval for ANOTHER period does not lock this shift', () => {
    expect(periodLockFor(e, ctx([], [{ ...approvalRec, periodStart: '2020-01-06' }]))).toBe('open');
  });

  it('EDITING NEVER REWRITES EITHER RECORD — they are frozen snapshots', () => {
    const paid: PayPeriodPaid[] = [{ ...paidRec, hours: 6.12, gross: 104.04 } as PayPeriodPaid];
    const approvals: PayPeriodApproval[] = [{ ...approvalRec, hours: 6.12, gross: 104.04 } as PayPeriodApproval];
    const paidSnapshot = JSON.stringify(paid);
    const approvalSnapshot = JSON.stringify(approvals);
    applyShiftEdit(e, edit(e, { clockIn: at(11, 0) }), 'o1', NOW, EDITOR);
    expect(JSON.stringify(paid)).toBe(paidSnapshot);
    expect(JSON.stringify(approvals)).toBe(approvalSnapshot);
  });
});
