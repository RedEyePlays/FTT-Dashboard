import {
  TimeEntry, TimeBreak, BreakReason, TimeEntryCorrection, TimeEntryFieldChange,
  AppUser, PayPeriodPaid, PayPeriodApproval,
} from '../types';

// --- Time clock: pure hours & pay math --------------------------------------
//
// All the shift/break → worked-hours → gross-pay calculation lives here as pure
// functions (no Firebase, no React), mirroring domain/pos.ts and domain/repairs.ts.
// Firestore I/O is in services/firestoreDb.ts; RBAC gating in services/rbac.ts.
//
// Timestamps are epoch ms throughout. `now` is always passed in (never read from
// Date.now() inside these helpers) so the logic is deterministic and testable.

export const MINUTE_MS = 60_000;

/**
 * Hours past which a single shift is flagged for a human to look at.
 *
 * 14: past any plausible rostered shift including a long Saturday with setup
 * and close, comfortably under the ~20 h a forgotten overnight clock-out
 * produces, and clear of a legitimate 12-hour day so the flag does not cry
 * wolf on a shop that runs those. Owner-adjustable
 * (settings.operations.longShiftHours); 0 or less turns it off.
 *
 * It lives here rather than in domain/settings.ts because settings.ts already
 * imports from this module and the reverse would make a cycle.
 */
export const DEFAULT_LONG_SHIFT_HOURS = 14;
/** Below this an ordinary day trips the flag; above it, an overnight miss hides behind it. */
export const MIN_LONG_SHIFT_HOURS = 6;
export const MAX_LONG_SHIFT_HOURS = 24;
export const HOUR_MS = 3_600_000;
export const DAY_MS = 86_400_000;

// Pay periods: a contiguous, fixed-length window measured from an anchor
// date, so periods never overlap and each shift belongs to exactly one
// (bucketed by its clock-in — see hoursInRange). These were the hardcoded
// defaults; owner-configurable cycle/anchor now live in
// domain/settings.ts's AppSettings.payroll and are threaded through as
// explicit params below (defaulting to these same values, so nothing
// changes for a workspace until the owner actually edits the setting).
export const PAY_PERIOD_DAYS = 14;
export const PAY_PERIOD_ANCHOR = '2024-01-01'; // a Monday

// Weekly and bi-weekly both fall out cleanly from the same fixed-day-count
// anchor math below — just a different day count. Semi-monthly (1st–15th /
// 16th–end) and monthly do NOT: they're variable-length (28–31 day months,
// a 13–16 day second half), which this fixed-interval model can't represent
// without real calendar-month arithmetic — a materially different
// implementation, not a parameter change. Only weekly/bi-weekly ship here;
// semi-monthly/monthly were evaluated and explicitly deferred rather than
// bolted on incorrectly.
export type PayCycle = 'weekly' | 'biweekly';
export const PAY_CYCLE_DAYS: Record<PayCycle, number> = { weekly: 7, biweekly: 14 };
export const PAY_CYCLE_LABEL: Record<PayCycle, string> = { weekly: 'Weekly', biweekly: 'Bi-weekly' };

// Quick-tap break reasons for the kiosk UI — big buttons, no typing. Only 'other'
// offers an optional note field.
export const BREAK_REASONS: { id: BreakReason; label: string }[] = [
  { id: 'lunch', label: 'Lunch' },
  { id: 'personal', label: 'Personal' },
  { id: 'bank', label: 'Bank run' },
  { id: 'other', label: 'Other' },
];

export const breakReasonLabel = (r: BreakReason): string =>
  BREAK_REASONS.find(b => b.id === r)?.label ?? 'Break';

// Coerce a possibly-missing numeric field to a finite number.
const nn = (n: number | undefined | null): number =>
  typeof n === 'number' && isFinite(n) ? n : 0;

export const round2 = (n: number): number => Math.round(n * 100) / 100;
export const msToHours = (ms: number): number => ms / HOUR_MS;

// --- Shift / break state ----------------------------------------------------

export const isClockedIn = (e: TimeEntry): boolean => e.clockOut == null;

export const isOnBreak = (e: TimeEntry): boolean =>
  isClockedIn(e) && (e.breaks || []).some(b => b.end == null);

/** The user's currently-open shift (no clock-out), if any. At most one. */
export const openEntryFor = (entries: TimeEntry[], userId: string): TimeEntry | undefined =>
  entries.find(e => e.userId === userId && isClockedIn(e));

/**
 * Effective end of a shift: the real clock-out, or `now` if the user is still
 * clocked in. An entry left open because someone forgot to clock out therefore
 * accrues time up to the moment of calculation rather than silently vanishing.
 */
export const shiftEnd = (e: TimeEntry, now: number): number => e.clockOut ?? now;

/**
 * One break's duration in ms, clamped so it can never extend past the end of its
 * shift. This is what handles "started a break and forgot to end it before
 * clocking out": the break end falls back to the shift end, so the stretch from
 * break-start to clock-out is treated as break (excluded from pay) rather than
 * as an unbounded, still-running break.
 */
export const breakMs = (b: TimeBreak, shiftEndMs: number): number => {
  const start = nn(b.start);
  const end = Math.min(b.end != null ? nn(b.end) : shiftEndMs, shiftEndMs);
  return Math.max(0, end - start);
};

/** Total break ms for a shift (each break clamped to the shift end). */
export const totalBreakMs = (e: TimeEntry, now: number): number => {
  const end = shiftEnd(e, now);
  return (e.breaks || []).reduce((sum, b) => sum + breakMs(b, end), 0);
};

/**
 * Which break reasons the shop PAYS through. Empty (the default) reproduces
 * the original behaviour exactly: every break is unpaid.
 *
 * THE BUG THIS FIXES: workedMs used to subtract ALL break time unconditionally.
 * This shop pays through lunch, so every staff member who honestly punched a
 * lunch break was underpaid for it — the app quietly penalised the honest
 * punch. Paid-ness is decided PER BREAK, by that break's own reason, so the
 * realistic setup (lunch paid, personal and bank unpaid) works on a single
 * shift containing both.
 */
export type PaidBreakReasons = readonly BreakReason[];

/**
 * Is this ONE break paid?
 *
 * A break with NO reason recorded is UNPAID — deliberately the safe default,
 * and exactly today's behaviour. Treating an unlabelled break as paid would
 * silently start paying for time the shop never agreed to pay for, and
 * historical entries (written before reasons were captured) carry no reason
 * at all.
 */
export const isPaidBreak = (b: TimeBreak, paidReasons: PaidBreakReasons = []): boolean =>
  !!b.reason && paidReasons.includes(b.reason);

/** Break ms that DOES count toward pay (the shop pays through these). */
export const paidBreakMs = (e: TimeEntry, now: number, paidReasons: PaidBreakReasons = []): number => {
  const end = shiftEnd(e, now);
  return (e.breaks || []).reduce((sum, b) => sum + (isPaidBreak(b, paidReasons) ? breakMs(b, end) : 0), 0);
};

/** Break ms deducted from pay — everything not covered by `paidReasons`. */
export const unpaidBreakMs = (e: TimeEntry, now: number, paidReasons: PaidBreakReasons = []): number => {
  const end = shiftEnd(e, now);
  return (e.breaks || []).reduce((sum, b) => sum + (isPaidBreak(b, paidReasons) ? 0 : breakMs(b, end)), 0);
};

/**
 * Paid worked ms for a shift = (end − clock-in) − UNPAID breaks, never
 * negative. A paid break stays inside the paid total; an unpaid one is
 * deducted exactly as it always was.
 *
 * `paidReasons` defaults to empty, so every existing call site and every
 * workspace that hasn't set the option behaves precisely as before — this is
 * the one switch, in the one helper, rather than a rule re-derived at a dozen
 * call sites.
 */
export const workedMs = (e: TimeEntry, now: number, paidReasons: PaidBreakReasons = []): number => {
  const gross = Math.max(0, shiftEnd(e, now) - nn(e.clockIn));
  return Math.max(0, gross - unpaidBreakMs(e, now, paidReasons));
};

export const workedHours = (e: TimeEntry, now: number, paidReasons: PaidBreakReasons = []): number =>
  msToHours(workedMs(e, now, paidReasons));

export interface ShiftHours {
  /** Hours actually paid — includes any paid break time. */
  worked: number;
  /** Break hours inside `worked` because the shop pays through them. */
  paidBreak: number;
  /** Break hours deducted from pay. */
  unpaidBreak: number;
}

/**
 * The breakdown behind a shift's paid hours, so the figure is explainable to
 * the person being paid: "8.00 hrs (incl. 0.50 hrs paid lunch, 0.75 hrs
 * unpaid)". Derived from the same helpers as the pay itself, so the
 * explanation can never disagree with the number.
 */
export const shiftHours = (e: TimeEntry, now: number, paidReasons: PaidBreakReasons = []): ShiftHours => ({
  worked: msToHours(workedMs(e, now, paidReasons)),
  paidBreak: msToHours(paidBreakMs(e, now, paidReasons)),
  unpaidBreak: msToHours(unpaidBreakMs(e, now, paidReasons)),
});

/** Sum the same breakdown over many shifts — the pay-summary line. */
export const totalShiftHours = (
  entries: TimeEntry[], now: number, paidReasons: PaidBreakReasons = [],
): ShiftHours => entries.reduce<ShiftHours>((acc, e) => {
  const h = shiftHours(e, now, paidReasons);
  return {
    worked: acc.worked + h.worked,
    paidBreak: acc.paidBreak + h.paidBreak,
    unpaidBreak: acc.unpaidBreak + h.unpaidBreak,
  };
}, { worked: 0, paidBreak: 0, unpaidBreak: 0 });

/**
 * "8.00 hrs (incl. 0.50 hrs paid lunch, 0.75 hrs unpaid)" — one wording,
 * used by the payroll screen and the printed summary alike. Says nothing
 * extra when there are no breaks, so an ordinary shift reads as it always did.
 */
export const shiftHoursLabel = (h: ShiftHours, paidReasons: PaidBreakReasons = []): string => {
  const base = `${round2(h.worked).toFixed(2)} hrs`;
  const parts: string[] = [];
  if (h.paidBreak >= 0.005) {
    const names = paidReasons.map(r => breakReasonLabel(r).toLowerCase()).join(' / ');
    parts.push(`incl. ${round2(h.paidBreak).toFixed(2)} hrs paid${names ? ` ${names}` : ''}`);
  }
  if (h.unpaidBreak >= 0.005) parts.push(`${round2(h.unpaidBreak).toFixed(2)} hrs unpaid`);
  return parts.length ? `${base} (${parts.join(', ')})` : base;
};

// --- Date / pay-period math -------------------------------------------------

// Local midnight for a timestamp.
const startOfDay = (ms: number): number => {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
};

// Add calendar days via Date (DST-safe, unlike adding n * DAY_MS).
const addDays = (ms: number, days: number): number => {
  const d = new Date(ms);
  d.setDate(d.getDate() + days);
  return d.getTime();
};

// Whole calendar days between two timestamps (rounded to absorb 23h/25h DST days).
const dayDiff = (a: number, b: number): number =>
  Math.round((startOfDay(a) - startOfDay(b)) / DAY_MS);

const anchorMs = (anchorISO: string): number => startOfDay(new Date(`${anchorISO}T00:00:00`).getTime());

/** YYYY-MM-DD (local) for a timestamp. */
export const toISODate = (ms: number): string => {
  const d = new Date(ms);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
};

/**
 * The calendar day of an instant — in `zone` when one is given, otherwise
 * device-local exactly as toISODate has always done.
 *
 * Deliberately the ONLY place in this module that knows about zones, and it is
 * used solely by the missed-clock-out check. Hours, pay and pay-period
 * boundaries are untouched and keep using toISODate: changing what day a shift
 * is PAID in is a different and much larger decision than changing what day it
 * is DISPLAYED under.
 */
export const dayKey = (ms: number, zone?: string): string => {
  if (!zone) return toISODate(ms);
  try {
    // en-CA formats as YYYY-MM-DD, which is the shape the rest of this uses.
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit',
    }).format(new Date(ms));
  } catch {
    return toISODate(ms);   // an unusable stored zone must not break the screen
  }
};

export interface PayPeriod {
  index: number;   // integer offset from the anchor period
  start: number;   // epoch ms at local midnight, inclusive
  end: number;     // epoch ms at local midnight, EXCLUSIVE (== next period's start)
}

/**
 * The pay period containing `ms`, for a given cycle length. Periods are
 * contiguous and non-overlapping: `end` is exclusive and equals the next
 * period's `start`, so a timestamp exactly on a boundary belongs to the
 * later period. A shift is always assigned to a single period by its
 * clock-in (see hoursInRange). `days`/`anchorISO` default to the original
 * hardcoded bi-weekly schedule so every existing call site (and every
 * workspace that hasn't touched the new Settings field) behaves exactly as
 * before.
 */
export const payPeriodFor = (ms: number, days: number = PAY_PERIOD_DAYS, anchorISO: string = PAY_PERIOD_ANCHOR): PayPeriod => {
  const anchor = anchorMs(anchorISO);
  const index = Math.floor(dayDiff(ms, anchor) / days);
  const start = addDays(anchor, index * days);
  const end = addDays(start, days);
  return { index, start, end };
};

/** The N most recent pay periods (newest first), for the summary period picker. */
export const recentPayPeriods = (now: number, count: number, days: number = PAY_PERIOD_DAYS, anchorISO: string = PAY_PERIOD_ANCHOR): PayPeriod[] => {
  const current = payPeriodFor(now, days, anchorISO);
  const out: PayPeriod[] = [];
  for (let i = 0; i < count; i++) {
    const start = addDays(current.start, -i * days);
    out.push({ index: current.index - i, start, end: addDays(start, days) });
  }
  return out;
};

/** The inclusive last calendar day of a period (its `end` is exclusive). */
export const periodEndInclusive = (p: PayPeriod): number => addDays(p.end, -1);

// --- Range aggregation ------------------------------------------------------

/** [start, end) window for the local day containing `now`. */
export const dayRange = (now: number): { start: number; end: number } => {
  const start = startOfDay(now);
  return { start, end: addDays(start, 1) };
};

/** [start, end) window for the local week containing `now` (weeks start Monday). */
export const weekRange = (now: number): { start: number; end: number } => {
  const today = startOfDay(now);
  const dow = new Date(today).getDay();        // 0=Sun … 6=Sat
  const backToMonday = (dow + 6) % 7;          // days since Monday
  const start = addDays(today, -backToMonday);
  return { start, end: addDays(start, 7) };
};

/**
 * Total worked hours for a user across every shift whose CLOCK-IN falls in
 * [startMs, endMs). Bucketing by clock-in means a shift that crosses midnight is
 * counted whole against its start day/period (never split), and — because
 * periods are contiguous — every shift lands in exactly one pay period.
 */
export const hoursInRange = (
  entries: TimeEntry[],
  userId: string,
  startMs: number,
  endMs: number,
  now: number,
  paidReasons: PaidBreakReasons = [],
): number => {
  const ms = entries
    .filter(e => e.userId === userId && nn(e.clockIn) >= startMs && nn(e.clockIn) < endMs)
    .reduce((sum, e) => sum + workedMs(e, now, paidReasons), 0);
  return msToHours(ms);
};

/** The same window's shifts, for the paid/unpaid-break breakdown. */
export const entriesInRange = (
  entries: TimeEntry[], userId: string, startMs: number, endMs: number,
): TimeEntry[] =>
  entries.filter(e => e.userId === userId && nn(e.clockIn) >= startMs && nn(e.clockIn) < endMs);

/**
 * Shifts whose CLOCK-IN falls on the given local date (YYYY-MM-DD) — the same
 * clock-in bucketing used by hoursInRange, so a shift that crosses midnight is
 * counted whole against its start day. Sorted earliest clock-in first.
 */
export const entriesOnDate = (entries: TimeEntry[], dateISO: string): TimeEntry[] =>
  entries
    .filter(e => e.clockIn != null && toISODate(e.clockIn) === dateISO)
    .sort((a, b) => a.clockIn - b.clockIn);

// --- Missed clock-out flag + correction --------------------------------------
//
// An entry is "missed" when it's still open (no clockOut) but its clock-in was
// on an earlier calendar day than `now` — i.e. someone forgot to clock out
// before leaving, rather than simply still being on shift today.

/**
 * `zone` names the SHOP's timezone, so "an earlier calendar day" means an
 * earlier day in the shop rather than wherever the reader happens to be.
 *
 * Optional, and omitting it keeps the previous device-local behaviour exactly,
 * so no existing caller changes. It matters because the owner read this screen
 * from Dubai: a shift clocked in at 1 PM Toronto and still legitimately running
 * is "yesterday" on a Dubai clock, and every one of those shifts was reported
 * as a missed clock-out to the one person able to act on it.
 */
export const isMissedClockOut = (e: TimeEntry, now: number, zone?: string): boolean =>
  isClockedIn(e) && dayKey(e.clockIn, zone) !== dayKey(now, zone);

/** Every open shift left over from a previous day, oldest clock-in first. */
export const missedClockOuts = (entries: TimeEntry[], now: number, zone?: string): TimeEntry[] =>
  entries.filter(e => isMissedClockOut(e, now, zone)).sort((a, b) => a.clockIn - b.clockIn);

/** A corrected clock-out must land after the clock-in and not be in the future. */
export const isValidClockOutCorrection = (entry: TimeEntry, newClockOut: number, now: number): boolean =>
  isFinite(newClockOut) && newClockOut > entry.clockIn && newClockOut <= now;

/**
 * Apply a manual clock-out correction, appending to the entry's correction
 * history rather than silently replacing the old value — the original stays
 * visible (via `fromClockOut`) alongside who made the change and when. Pure:
 * returns the next entry, does not touch Firestore.
 */
export const correctClockOut = (
  entry: TimeEntry,
  newClockOut: number,
  correctedBy: string,
  now: number,
  opts?: { correctedByEmail?: string; note?: string },
): TimeEntry => {
  const correction: TimeEntryCorrection = {
    correctedBy,
    correctedByEmail: opts?.correctedByEmail,
    correctedAt: now,
    fromClockOut: entry.clockOut,
    toClockOut: newClockOut,
    note: opts?.note,
  };
  return { ...entry, clockOut: newClockOut, corrections: [...(entry.corrections || []), correction] };
};

// --- Editing a whole shift (owner only — 'payroll.editShifts') ---------------
//
// THE GAP THIS FILLS. `correctClockOut` above can only move a clock-out, and
// only from Daily Hours. A shift whose CLOCK-IN is wrong, or that is missing a
// lunch, or that carries a break somebody punched by mistake, could not be
// fixed from the app at all — and payroll is where the mistake is noticed.
//
// Everything below is pure. The validation is deliberately separate from the
// apply, so the screen can show exactly why a save is refused while it is
// being typed, and so neither can be skipped by a future second editor.

/** The editable shape of a shift: the three things an edit may change. */
export interface ShiftEdit {
  clockIn: number;
  /** Absent leaves an open shift open. A CLOSED shift may not be reopened. */
  clockOut?: number;
  breaks: TimeBreak[];
}

export type ShiftEditProblemCode =
  | 'clock-in-missing'
  | 'clock-out-before-in'
  | 'future'
  | 'reopen'
  | 'break-backwards'
  | 'break-outside-shift'
  | 'breaks-overlap'
  | 'shift-overlap';

export interface ShiftEditProblem {
  code: ShiftEditProblemCode;
  /** Shown to the person editing, as-is. */
  message: string;
}

/** The shift as `edit` would leave it — what the preview and the apply share. */
export const shiftEditPreview = (entry: TimeEntry, edit: ShiftEdit): TimeEntry => ({
  // Spread FIRST so everything not editable here survives untouched — in
  // particular `locationId` / `locationSource`. A shift belongs to where it
  // started (see the TimeEntry comment in types.ts): moving the clock-in time
  // does not move the shop, and this editor never writes either field.
  ...entry,
  clockIn: edit.clockIn,
  clockOut: edit.clockOut,
  breaks: edit.breaks,
});

/** A break's effective end for validation: its own end, or the shift's. */
const breakEndFor = (b: TimeBreak, shiftEndMs: number): number =>
  b.end != null && isFinite(b.end) ? b.end : shiftEndMs;

/** Do two closed [start, end) ranges overlap at all? Touching is not overlap. */
const overlaps = (aStart: number, aEnd: number, bStart: number, bEnd: number): boolean =>
  aStart < bEnd && bStart < aEnd;

/**
 * EVERY REASON THIS EDIT WOULD BE WRONG, not just the first.
 *
 * `others` is every OTHER time entry that could collide — the caller passes
 * the same person's entries; entries for anybody else, and this entry itself,
 * are filtered out here so a caller cannot get that filter wrong.
 *
 * An OPEN shift stays valid: its end for every check is `now`, which is also
 * what `shiftEnd` uses for pay, so a break on an open shift is bounded by the
 * same instant that is being paid up to.
 */
export const validateShiftEdit = (
  entry: TimeEntry,
  edit: ShiftEdit,
  now: number,
  others: TimeEntry[] = [],
): ShiftEditProblem[] => {
  const problems: ShiftEditProblem[] = [];
  const add = (code: ShiftEditProblemCode, message: string) => problems.push({ code, message });

  if (!isFinite(edit.clockIn)) {
    add('clock-in-missing', 'A shift needs a clock-in time.');
    return problems; // nothing else can be judged without it
  }

  const closed = edit.clockOut != null && isFinite(edit.clockOut);
  if (!closed && entry.clockOut != null) {
    // Blanking the clock-out would make a finished shift start accruing hours
    // up to `now` again (see `shiftEnd`). That is never the intent, and the
    // damage grows silently for as long as nobody notices.
    add('reopen', 'A shift that has been clocked out cannot be reopened. Set the right clock-out time instead.');
  }
  if (closed && (edit.clockOut as number) <= edit.clockIn) {
    add('clock-out-before-in', 'Clock-out must be after clock-in.');
  }
  if (edit.clockIn > now) add('future', 'Clock-in is in the future.');
  if (closed && (edit.clockOut as number) > now) add('future', 'Clock-out is in the future.');

  const end = closed ? (edit.clockOut as number) : now;
  const breaks = edit.breaks || [];

  breaks.forEach(b => {
    const start = b.start;
    const bEnd = breakEndFor(b, end);
    if (!isFinite(start)) {
      add('break-backwards', 'Every break needs a start time.');
      return;
    }
    if (b.end != null && isFinite(b.end) && b.end < start) {
      add('break-backwards', 'A break cannot end before it starts.');
    }
    if (start > now || (b.end != null && isFinite(b.end) && b.end > now)) {
      add('future', 'A break is in the future.');
    }
    // Both ends must sit inside the shift. `start < clockIn` is the one that
    // matters most in practice: moving a clock-in forward past a break leaves
    // break time outside the shift, which `breakMs` would then clamp into
    // silence rather than report.
    if (start < edit.clockIn || bEnd > end) {
      add('break-outside-shift', 'Every break must be inside the shift.');
    }
  });

  // Overlap is checked on the breaks SORTED BY START, so the message does not
  // depend on the order the rows happen to be in on screen.
  const sorted = breaks
    .filter(b => isFinite(b.start))
    .map(b => ({ start: b.start, end: breakEndFor(b, end) }))
    .sort((a, b) => a.start - b.start);
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i].start < sorted[i - 1].end) {
      add('breaks-overlap', 'Two breaks overlap.');
      break;
    }
  }

  const clash = others.find(o =>
    o.id !== entry.id
    && o.userId === entry.userId
    && isFinite(o.clockIn)
    && overlaps(edit.clockIn, end, o.clockIn, shiftEnd(o, now)));
  if (clash) {
    add('shift-overlap', 'This would overlap another shift for the same person.');
  }

  return problems;
};

/** Convenience for a Save button: nothing wrong with this edit. */
export const isValidShiftEdit = (
  entry: TimeEntry, edit: ShiftEdit, now: number, others: TimeEntry[] = [],
): boolean => validateShiftEdit(entry, edit, now, others).length === 0;

/** True when two breaks differ in any stored field (not merely in identity). */
const breakDiffers = (a: TimeBreak, b: TimeBreak): boolean =>
  a.start !== b.start || a.end !== b.end || a.reason !== b.reason || (a.note || '') !== (b.note || '');

/**
 * WHAT THIS EDIT ACTUALLY CHANGED, field by field, before and after.
 *
 * Breaks are matched BY ID, so a break whose time was moved reads as one
 * 'edited' change rather than a removal plus an addition — the history is
 * meant to answer "what happened to that lunch", and an id is the only thing
 * that survives a change to every other field.
 */
export const shiftEditChanges = (entry: TimeEntry, edit: ShiftEdit): TimeEntryFieldChange[] => {
  const changes: TimeEntryFieldChange[] = [];
  if (entry.clockIn !== edit.clockIn) {
    changes.push({ field: 'clockIn', from: entry.clockIn, to: edit.clockIn });
  }
  if ((entry.clockOut ?? undefined) !== (edit.clockOut ?? undefined)) {
    changes.push({ field: 'clockOut', ...(entry.clockOut != null ? { from: entry.clockOut } : {}), ...(edit.clockOut != null ? { to: edit.clockOut } : {}) });
  }
  const before = entry.breaks || [];
  const after = edit.breaks || [];
  const byId = new Map(before.map(b => [b.id, b]));
  after.forEach(b => {
    const was = byId.get(b.id);
    if (!was) changes.push({ field: 'break', breakId: b.id, change: 'added', toBreak: b });
    else if (breakDiffers(was, b)) changes.push({ field: 'break', breakId: b.id, change: 'edited', fromBreak: was, toBreak: b });
  });
  const keptIds = new Set(after.map(b => b.id));
  before.forEach(b => {
    if (!keptIds.has(b.id)) changes.push({ field: 'break', breakId: b.id, change: 'removed', fromBreak: b });
  });
  return changes;
};

/**
 * Apply a shift edit, APPENDING to the correction history rather than
 * replacing it. Pure: returns the next entry, touches no Firestore.
 *
 * The note is REQUIRED. Someone reading this shift next month needs to know
 * why its numbers are not the numbers that were punched, and the one moment
 * anybody knows that is the moment of the edit.
 *
 * NO HOURS FIELD IS WRITTEN. Hours and pay stay derived from clockIn/clockOut/
 * breaks by `workedHours` and `periodPayFor`, so the period total, the Approve
 * flow and the pay stub all recompute from the edited entry with no second
 * copy of the answer to go stale.
 */
export const applyShiftEdit = (
  entry: TimeEntry,
  edit: ShiftEdit,
  correctedBy: string,
  now: number,
  opts: { note: string; correctedByEmail?: string },
): TimeEntry => {
  const correction: TimeEntryCorrection = {
    correctedBy,
    correctedByEmail: opts.correctedByEmail,
    correctedAt: now,
    note: opts.note,
    changes: shiftEditChanges(entry, edit),
  };
  return {
    ...shiftEditPreview(entry, edit),
    corrections: [...(entry.corrections || []), correction],
  };
};

/**
 * ONE CORRECTION, AS LINES OF TEXT — and the only place that knows a
 * correction comes in two shapes (see TimeEntryCorrection in types.ts).
 *
 * `fmt` formats an epoch ms; the caller supplies one that renders SHOP time,
 * so this stays free of timezone concerns and of React.
 */
export const correctionLines = (c: TimeEntryCorrection, fmt: (ms: number) => string): string[] => {
  const changes = c.changes || [];
  if (changes.length === 0) {
    // LEGACY: a clock-out-only correction, rendered exactly as it always was.
    if (c.toClockOut == null) return [];
    return [`Clock-out ${c.fromClockOut != null ? fmt(c.fromClockOut) : 'open'} → ${fmt(c.toClockOut)}`];
  }
  const breakLabel = (b: TimeBreak): string =>
    `${breakReasonLabel(b.reason)} ${fmt(b.start)}–${b.end != null ? fmt(b.end) : 'open'}`;
  return changes.map(ch => {
    if (ch.field === 'clockIn' || ch.field === 'clockOut') {
      const name = ch.field === 'clockIn' ? 'Clock-in' : 'Clock-out';
      return `${name} ${ch.from != null ? fmt(ch.from) : 'open'} → ${ch.to != null ? fmt(ch.to) : 'open'}`;
    }
    if (ch.change === 'added') return `Break added: ${ch.toBreak ? breakLabel(ch.toBreak) : '—'}`;
    if (ch.change === 'removed') return `Break removed: ${ch.fromBreak ? breakLabel(ch.fromBreak) : '—'}`;
    return `Break changed: ${ch.fromBreak ? breakLabel(ch.fromBreak) : '—'} → ${ch.toBreak ? breakLabel(ch.toBreak) : '—'}`;
  });
};

/** Every correction on a shift, oldest first, as display lines with who/when. */
export const correctionHistoryLines = (
  e: TimeEntry,
  fmt: (ms: number) => string,
  fmtWhen: (ms: number) => string,
): string[] =>
  (e.corrections || []).flatMap(c => {
    const who = `${c.correctedByEmail || c.correctedBy} on ${fmtWhen(c.correctedAt)}`;
    const suffix = `by ${who}${c.note ? ` — ${c.note}` : ''}`;
    const lines = correctionLines(c, fmt);
    return lines.length ? lines.map(l => `${l} ${suffix}`) : [`Corrected ${suffix}`];
  });

// --- Is this shift's pay period already signed off? -------------------------
//
// ONE FUNCTION, SO NO EDITOR CAN SKIP THE CHECK. The clock-out fixer grew this
// warning first; the shift editor needs exactly the same one, and a third
// editor later will too. Approvals and paid records are FROZEN SNAPSHOTS and
// are never rewritten by an edit — the point of the warning is that the
// underlying hours will no longer agree with what was reviewed or paid.

export type PeriodLock = 'open' | 'approved' | 'paid';

export interface PeriodLockContext {
  payPeriods: PayPeriodPaid[];
  approvals: PayPeriodApproval[];
  cycleDays: number;
  anchorISO: string;
}

/** 'paid' wins over 'approved': the money has already moved. */
export const periodLockFor = (entry: TimeEntry, ctx: PeriodLockContext): PeriodLock => {
  const period = payPeriodFor(entry.clockIn, ctx.cycleDays, ctx.anchorISO);
  const startISO = toISODate(period.start);
  if (ctx.payPeriods.some(p => p.userId === entry.userId && p.periodStart === startISO)) return 'paid';
  if (ctx.approvals.some(a => a.userId === entry.userId && a.periodStart === startISO)) return 'approved';
  return 'open';
};

/**
 * The exact wording the clock-out fixer has always used, kept verbatim so a
 * manager sees no change, and reused by the shift editor.
 */
export const PERIOD_LOCK_WARNING: Record<'approved' | 'paid', string> = {
  paid: 'This shift was already paid out as part of a closed pay period. Editing it will not change the amount already paid. Continue anyway?',
  approved: 'This shift is in a pay period that was already approved but not yet paid. The approved hours will no longer match once this is corrected — re-approve after saving. Continue anyway?',
};

// --- Pay --------------------------------------------------------------------

/** Gross pay = hours × rate, rounded to cents, never negative. */
export const grossPay = (hours: number, rate: number | undefined): number =>
  round2(Math.max(0, hours) * Math.max(0, nn(rate)));

export interface PeriodPay {
  userId: string;
  hours: number;   // rounded to 2 decimals
  rate: number;
  gross: number;   // hours (rounded) × rate, in cents — so it matches what's shown
  // Hours split by the rate each was earned at, when a raise fell inside this
  // period (domain/payRates.ts). A single entry when one rate applied
  // throughout, which is the ordinary case.
  segments?: { rate: number; hours: number; gross: number }[];
  /** True when more than one rate applied — the screen shows two lines. */
  rateSplit?: boolean;
  // The break breakdown behind `hours`, so the payroll screen and the printed
  // summary can explain the figure to the person being paid rather than just
  // asserting it. Both are 0 when the shop pays through nothing (the default).
  paidBreakHours: number;
  unpaidBreakHours: number;
}

/**
 * THE ONE PLACE A SHIFT IS PRICED: the rate in force on its CLOCK-IN local
 * date.
 *
 * Not the day it ended (a shift crossing midnight is one shift at one rate),
 * not the period's rate (a period may straddle a raise), and toISODate is local
 * — toISOString would move a late-evening shift onto the next day for anyone
 * west of UTC and pay it at the new rate a day early.
 *
 * `rateAt` is a callback rather than a user object so this module stays free of
 * AppUser's rate-history shape; domain/payRates.ts's `rateAtFor` builds it.
 */
export type RateAt = (clockInMs: number) => number | undefined;

export interface RateSegment { rate: number; hours: number; gross: number }

/**
 * Hours grouped by the rate each was earned at.
 *
 * Each SEGMENT's hours are rounded before multiplying and the gross is the sum
 * of the segment grosses, so the two lines on screen add up to the total beside
 * them. Computing the total from unrounded hours instead leaves a cent the
 * employee can see and nobody can explain.
 */
export const segmentShifts = (
  shifts: { clockIn: number; hours: number }[],
  rateAt: RateAt,
): RateSegment[] => {
  const byRate = new Map<number, number>();
  for (const s of shifts) {
    const r = nn(rateAt(s.clockIn));
    byRate.set(r, (byRate.get(r) || 0) + s.hours);
  }
  return [...byRate.entries()]
    .map(([rate, raw]) => {
      const hours = round2(raw);
      return { rate, hours, gross: grossPay(hours, rate) };
    })
    .filter(s => s.hours > 0)
    .sort((a, b) => a.rate - b.rate);
};

/**
 * Hours + gross pay for one user in one pay period. Hours are rounded to two
 * decimals and gross is computed from that rounded figure, so the displayed
 * "hours × rate = gross" always reconciles exactly for the reviewing owner.
 *
 * `rateAt` prices each shift at the rate in force on the day it was clocked in.
 * Omitting it falls back to the flat `rate` for every hour — exactly the old
 * behaviour, which is what every call site that has no rate history wants.
 */
export const periodPayFor = (
  entries: TimeEntry[],
  userId: string,
  rate: number | undefined,
  period: PayPeriod,
  now: number,
  paidReasons: PaidBreakReasons = [],
  rateAt?: RateAt,
): PeriodPay => {
  const inPeriod = entriesInRange(entries, userId, period.start, period.end);
  const hours = round2(hoursInRange(entries, userId, period.start, period.end, now, paidReasons));
  const breakdown = totalShiftHours(inPeriod, now, paidReasons);
  const base = {
    userId, hours,
    paidBreakHours: round2(breakdown.paidBreak),
    unpaidBreakHours: round2(breakdown.unpaidBreak),
  };
  if (!rateAt) return { ...base, rate: nn(rate), gross: grossPay(hours, rate) };

  const segments = segmentShifts(
    inPeriod.map(e => ({ clockIn: e.clockIn, hours: workedHours(e, now, paidReasons) })),
    rateAt,
  );
  return {
    ...base,
    // `rate` stays the single figure for a period paid at one rate; a split
    // period reports its HIGHEST rate here, because every existing reader of
    // this field renders it as "the rate" and the segments carry the truth.
    rate: segments.length ? segments[segments.length - 1].rate : nn(rate),
    // Hours are the SUM OF THE SEGMENTS, not the separately-rounded total, so
    // the lines on screen add up to the figure beside them to the cent.
    hours: segments.length ? round2(segments.reduce((n, s) => n + s.hours, 0)) : hours,
    gross: round2(segments.reduce((n, s) => n + s.gross, 0)),
    segments,
    rateSplit: segments.length > 1,
  };
};

/** Deterministic id for a per-user, per-period paid record (idempotent). */
export const paidKey = (userId: string, periodStartISO: string): string =>
  `${userId}__${periodStartISO}`;

/** Whether a shift was ever touched by a manager clock-out correction. */
export const isCorrectedEntry = (e: TimeEntry): boolean => (e.corrections?.length ?? 0) > 0;

// --- Payroll review flags ----------------------------------------------------

export interface PayrollFlags {
  missedClockOuts: TimeEntry[];   // still-open shifts within the period (bucketed by clock-in)
  correctedEntries: TimeEntry[];  // shifts with at least one manager correction
  noRateUsers: AppUser[];         // active users with hours in this period but no hourlyRate set
  /**
   * Shifts whose PAID hours exceed the shop's long-shift threshold.
   *
   * The gap this closes: a shift that is CLOSED, with a clock-out present, and
   * simply wrong. The shop's internet dropped overnight, a clock-out never
   * reached Firebase, and the shift was later closed at 20.94 h against a real
   * 6.5 h. It is not open, not corrected, and the user has a rate — so it trips
   * none of the three flags above and reaches payout looking ordinary.
   *
   * Measured with workedHours and the shop's paid-break reasons, exactly like
   * every other figure here, so a long shift with unpaid breaks is judged on
   * the hours actually being PAID rather than on wall-clock elapsed time.
   *
   * INFORMATIONAL. Nothing downstream may block on it.
   */
  longShifts: TimeEntry[];
}

/**
 * Is one shift long enough to be worth a human look?
 *
 * A threshold of 0 or less disables the flag entirely, which is how a shop
 * that genuinely runs very long shifts turns it off rather than learning to
 * ignore it.
 */
export const isLongShift = (
  e: TimeEntry,
  now: number,
  thresholdHours: number,
  paidReasons: PaidBreakReasons = [],
): boolean =>
  thresholdHours > 0 && workedHours(e, now, paidReasons) > thresholdHours;

/**
 * Everything the payroll review screen needs to flag BEFORE payout: missed
 * clock-outs, manager-corrected entries, and anyone who worked hours with no
 * hourly rate configured (would otherwise silently compute $0 gross rather
 * than visibly warn the reviewer).
 */
export const payrollFlagsFor = (
  entries: TimeEntry[],
  users: AppUser[],
  period: PayPeriod,
  now: number,
  // Both optional and both defaulting to today's behaviour, so every existing
  // caller keeps working unchanged: no paid-break reasons, and the standard
  // long-shift threshold.
  paidReasons: PaidBreakReasons = [],
  longShiftHours: number = DEFAULT_LONG_SHIFT_HOURS,
): PayrollFlags => {
  const inPeriod = entries.filter(e => e.clockIn != null && e.clockIn >= period.start && e.clockIn < period.end);
  const userById = new Map(users.map(u => [u.id, u]));
  const noRateUserIds = new Set<string>();
  for (const e of inPeriod) {
    const u = userById.get(e.userId);
    if (u && !u.hourlyRate && workedHours(e, now) > 0) noRateUserIds.add(u.id);
  }
  return {
    missedClockOuts: inPeriod.filter(e => isMissedClockOut(e, now)),
    correctedEntries: inPeriod.filter(isCorrectedEntry),
    noRateUsers: users.filter(u => noRateUserIds.has(u.id)),
    longShifts: inPeriod.filter(e => isLongShift(e, now, longShiftHours, paidReasons)),
  };
};

/**
 * The most recently ENDED pay period that has at least one active user with
 * hours but no matching PayPeriodPaid record for them — i.e. payroll that's
 * due. Used for the Dashboard nudge. Only looks at the period immediately
 * before the current (in-progress) one — a period that hasn't ended yet is
 * never "due". Returns null when nothing is outstanding (every active
 * worked user in that period is already marked paid, or nobody worked).
 */
export interface PayrollDue {
  period: PayPeriod;
  employeeCount: number;
  totalGross: number;
}
/**
 * Does this account appear in payroll at all?
 *
 * Excludes the KIOSK device account explicitly. A kiosk is a shared iPad, not
 * a person: it has no shifts, no hourly rate and nothing to pay. Every
 * payroll list filtered only on `!u.disabled` would otherwise have shown it
 * as an employee with 0 hours — the silent fall-through this role is designed
 * to make impossible. One predicate, used by every payroll list.
 */
export const isPayrollStaff = (u: Pick<AppUser, 'role' | 'disabled'>): boolean =>
  !u.disabled && u.role !== 'kiosk';

export const payrollDue = (
  entries: TimeEntry[],
  users: AppUser[],
  payPeriods: PayPeriodPaid[],
  now: number,
  days: number = PAY_PERIOD_DAYS,
  anchorISO: string = PAY_PERIOD_ANCHOR,
  paidReasons: PaidBreakReasons = [],
  // Prices each shift at the rate in force on its clock-in date. Supplied by
  // the caller (domain/payRates.ts's rateAtFor) rather than derived here, so
  // this module stays free of AppUser's rate-history shape.
  rateAtOf?: (u: AppUser) => RateAt,
): PayrollDue | null => {
  const current = payPeriodFor(now, days, anchorISO);
  const lastEnded: PayPeriod = { index: current.index - 1, start: addDays(current.start, -days), end: current.start };
  const paidIds = new Set(payPeriods.map(p => p.id));
  const active = users.filter(isPayrollStaff);

  let employeeCount = 0;
  let totalGross = 0;
  for (const u of active) {
    const pay = periodPayFor(entries, u.id, u.hourlyRate, lastEnded, now, paidReasons, rateAtOf?.(u));
    if (pay.hours <= 0) continue;
    if (paidIds.has(paidKey(u.id, toISODate(lastEnded.start)))) continue;
    employeeCount++;
    totalGross += pay.gross;
  }
  return employeeCount > 0 ? { period: lastEnded, employeeCount, totalGross: round2(totalGross) } : null;
};
