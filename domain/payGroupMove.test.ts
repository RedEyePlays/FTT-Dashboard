import { describe, it, expect } from 'vitest';
import { AppUser, PayGroupChange, TimeEntry } from '../types';
import {
  applyGroupChange, payGroupOf, groupOnDate, groupTimeline, payPeriodsForUser,
  catchUpPeriod, foldedPeriod, foldedPeriodsFor, moveAllowed, moveRefusalMessage,
  MOVE_IN_PAID_PERIOD_MESSAGE, MOVE_SAME_GROUP_MESSAGE,
  pendingMoveFor, cancelPendingMove, setCatchUpTreatment, catchUpOf, DEFAULT_CATCH_UP,
  foldAllowed, signedOffCovering, periodRecordKey, userPeriodKey, userPeriodLabel,
  staffOnPeriod, periodKindNote, periodKindSuffix, payGroupHistoryForDisplay,
  periodForDate, FOLDED_NOTE, CATCHUP_NOTE, PAY_GROUP_LABEL,
} from './payGroups';
import { effectiveFromLabel } from './payRates';
import { bonusPeriodLabel, resolveBonusPeriod } from './bonuses';
import { toISODate, periodPayFor } from './timeclock';

/**
 * A PAY-GROUP MOVE: THE PENDING STATE, AND THE CHOICE ABOUT THE GAP.
 *
 * The original behaviour is pinned by domain/payGroups.test.ts, which this
 * file deliberately does not touch — "unfolded is identical to today" is
 * asserted here by comparing the two shapes directly, so the claim is a test
 * rather than a hope.
 *
 * ANCHOR is a Monday, so the dates below are checkable by hand:
 *   group A boundaries … 2026-02-16, 2026-03-02, 2026-03-16, 2026-03-30
 *   group B boundaries … 2026-02-23, 2026-03-09, 2026-03-23
 * A move from A to B on 2026-03-02 therefore opens a 7-day gap,
 * 2026-03-02 → 2026-03-09, and the first group-B period after it runs
 * 2026-03-09 → 2026-03-23.
 */

const ANCHOR = '2026-01-05';
const CYCLE = 'biweekly' as const;
const MOVE = '2026-03-02';
const at = (dateISO: string, hour = 12): number => new Date(`${dateISO}T${String(hour).padStart(2, '0')}:00:00`).getTime();
const DAY = 86_400_000;

const user = (p: Partial<AppUser> = {}): AppUser => ({
  id: 'u1', email: 'sam@shop.test', role: 'employee', workspaceId: 'w1', ...p,
});

const change = (p: Partial<PayGroupChange> = {}): PayGroupChange =>
  ({ group: 'B', effectiveFrom: MOVE, setBy: 'owner', setAt: 1, ...p });

/** The person as they stand after a recorded move. */
const moved = (p: Partial<PayGroupChange> = {}, todayISO = '2026-02-20'): AppUser =>
  user(applyGroupChange(user({ payGroup: 'A' }), change(p), todayISO));

/* ======================================================================== *
 * PART ONE — THE MOVE THAT LOOKED LIKE IT FAILED
 * ======================================================================== */

describe('a recorded move that has not taken effect yet is visible', () => {
  it('THE FACT THE SCREEN WAS LYING ABOUT: payGroup is still the OLD group', () => {
    const u = moved();
    // The move is recorded…
    expect(u.payGroupHistory!.map(g => [g.group, g.effectiveFrom])).toEqual([['A', ''], ['B', MOVE]]);
    // …and `payGroup` — "which group are they in TODAY" — is correctly still A.
    expect(payGroupOf(u)).toBe('A');
    // Which is why a dropdown reading payGroupOf() snapped back, and why the
    // pending move has to be reported separately.
    expect(pendingMoveFor(u, '2026-02-20')).toEqual({ from: 'A', group: 'B', effectiveFrom: MOVE, catchUp: 'separate' });
  });

  it('reports the treatment the move carries', () => {
    expect(pendingMoveFor(moved({ catchUp: 'folded' }), '2026-02-20')!.catchUp).toBe('folded');
  });

  it('ON THE EFFECTIVE DATE the move has landed and nothing is pending', () => {
    const u = user(applyGroupChange(user({ payGroup: 'A' }), change(), MOVE));
    expect(payGroupOf(u)).toBe('B');
    expect(groupOnDate(u, MOVE)).toBe('B');
    expect(pendingMoveFor(u, MOVE)).toBeNull();
  });

  it('a day before the effective date it is still pending', () => {
    expect(pendingMoveFor(moved(), '2026-03-01')).not.toBeNull();
  });

  it('an entry that changes nobody\'s group is NOT pending', () => {
    // What a cancel-by-re-picking would leave behind: group A, from an A
    // boundary, for somebody already in A. Nothing happens on that date.
    const u = user(applyGroupChange(user({ payGroup: 'A' }), change({ group: 'A' }), '2026-02-20'));
    expect(pendingMoveFor(u, '2026-02-20')).toBeNull();
  });

  it('a person who has never moved has nothing pending', () => {
    expect(pendingMoveFor(user(), '2026-02-20')).toBeNull();
    expect(pendingMoveFor(user({ payGroup: 'B' }), '2026-02-20')).toBeNull();
  });
});

describe('a pending move can be called off, and re-picking leaves ONE entry', () => {
  it('cancelling removes the entry rather than countering it', () => {
    const u = moved();
    const next = cancelPendingMove(u, MOVE, '2026-02-20');
    expect(next.payGroup).toBe('A');
    expect(next.payGroupHistory.filter(g => g.effectiveFrom === MOVE)).toEqual([]);
    expect(pendingMoveFor(user(next), '2026-02-20')).toBeNull();
  });

  it('cancelling does NOT touch a move that has already taken effect', () => {
    const u = user(applyGroupChange(user({ payGroup: 'A' }), change(), MOVE));
    const next = cancelPendingMove(u, MOVE, MOVE);
    expect(next.payGroup).toBe('B');
    expect(next.payGroupHistory.some(g => g.effectiveFrom === MOVE)).toBe(true);
  });

  it('PICKING A, THEN B, THEN A AGAIN on the same boundary leaves one entry, not two', () => {
    // Through applyGroupChange, which replaces any entry on the same date —
    // the behaviour the data has always had, asserted so the UI can rely on it.
    const once = applyGroupChange(user({ payGroup: 'A' }), change({ group: 'B', setAt: 1 }), '2026-02-20');
    const twice = applyGroupChange(user(once), change({ group: 'A', setAt: 2 }), '2026-02-20');
    expect(twice.payGroupHistory.filter(g => g.effectiveFrom === MOVE)).toHaveLength(1);
    expect(twice.payGroupHistory.find(g => g.effectiveFrom === MOVE)!.group).toBe('A');
    expect(pendingMoveFor(user(twice), '2026-02-20')).toBeNull();

    // And through the cancel path, which leaves none at all.
    const cancelled = cancelPendingMove(user(once), MOVE, '2026-02-20');
    expect(cancelled.payGroupHistory.filter(g => g.effectiveFrom === MOVE)).toHaveLength(0);
  });

  it('re-saving the same boundary with a different treatment replaces, not duplicates', () => {
    const once = applyGroupChange(user({ payGroup: 'A' }), change({ catchUp: 'separate', setAt: 1 }), '2026-02-20');
    const twice = applyGroupChange(user(once), change({ catchUp: 'folded', setAt: 2 }), '2026-02-20');
    const entries = twice.payGroupHistory.filter(g => g.effectiveFrom === MOVE);
    expect(entries).toHaveLength(1);
    expect(catchUpOf(entries[0])).toBe('folded');
  });

  it('setCatchUpTreatment changes that one entry and nothing else about it', () => {
    const u = moved();
    const next = setCatchUpTreatment(u, MOVE, 'folded', '2026-02-20');
    const entry = next.payGroupHistory.find(g => g.effectiveFrom === MOVE)!;
    expect(catchUpOf(entry)).toBe('folded');
    expect(entry.group).toBe('B');
    expect(entry.setBy).toBe('owner');
    expect(next.payGroupHistory).toHaveLength(u.payGroupHistory!.length);
    expect(next.payGroup).toBe('A'); // the move itself did not move
  });
});

describe('every refusal has a message', () => {
  it('both of today\'s reasons', () => {
    expect(moveRefusalMessage({ ok: false, reason: 'inside_paid_period', periodStart: '2026-02-16' }))
      .toBe(MOVE_IN_PAID_PERIOD_MESSAGE);
    expect(moveRefusalMessage({ ok: false, reason: 'same_group' })).toBe(MOVE_SAME_GROUP_MESSAGE);
  });

  it('a no-op move is refused with words rather than in silence', () => {
    const verdict = moveAllowed(user({ payGroup: 'A' }), 'A', MOVE, [], 'u1');
    expect(verdict.ok).toBe(false);
    expect(moveRefusalMessage(verdict as Extract<typeof verdict, { ok: false }>)).toBeTruthy();
  });

  it('THE PAID-PERIOD GUARD IS UNCHANGED', () => {
    const paid = [{ userId: 'u1', periodStart: '2026-02-16', periodEnd: '2026-03-01' }];
    expect(moveAllowed(user({ payGroup: 'A' }), 'B', '2026-02-20', paid, 'u1'))
      .toEqual({ ok: false, reason: 'inside_paid_period', periodStart: '2026-02-16' });
    expect(moveAllowed(user({ payGroup: 'A' }), 'B', MOVE, paid, 'u1')).toEqual({ ok: true, effectiveFrom: MOVE });
    // And it is the same predicate the fold guard uses.
    expect(signedOffCovering(paid, 'u1', '2026-02-20')).toBe(paid[0]);
    expect(signedOffCovering(paid, 'u2', '2026-02-20')).toBeUndefined();
  });
});

describe('the group history reads like the rate history beside it', () => {
  it('newest first, with the same "from <date>" wording', () => {
    const history = payGroupHistoryForDisplay(moved());
    expect(history.map(g => g.group)).toEqual(['B', 'A']);
    expect(effectiveFromLabel(history[0])).toBe(`from ${MOVE}`);
    expect(effectiveFromLabel(history[1])).toBe('from the start');
  });
});

/* ======================================================================== *
 * PART TWO — FOLDING THE CATCH-UP WEEK
 * ======================================================================== */

const periodsFor = (u: AppUser, nowISO = '2026-03-27') => payPeriodsForUser(u, at(nowISO), CYCLE, ANCHOR, 10);
const span = (p: { start: number; end: number }) => [toISODate(p.start), toISODate(p.end)];

describe('the default is unchanged, and it is the default', () => {
  it('absent catchUp means separate', () => {
    expect(DEFAULT_CATCH_UP).toBe('separate');
    expect(catchUpOf({})).toBe('separate');
    expect(catchUpOf({ catchUp: 'folded' })).toBe('folded');
  });

  it('UNFOLDED IS IDENTICAL TO TODAY, period for period', () => {
    // The same move with no treatment recorded (every move written before this
    // existed) and with 'separate' recorded explicitly must be the same list.
    const legacy = periodsFor(moved({}));
    const explicit = periodsFor(moved({ catchUp: 'separate' }));
    expect(explicit).toEqual(legacy);
    // And it still produces exactly one catch-up period.
    expect(legacy.filter(p => p.kind === 'catchup')).toHaveLength(1);
    expect(legacy.filter(p => p.kind === 'folded')).toHaveLength(0);
  });
});

describe('folded: one longer period instead of a short one plus a normal one', () => {
  const gap = catchUpPeriod(MOVE, 'A', 'B', CYCLE, ANCHOR)!;

  it('the folded period is exactly the gap plus the first new-group period', () => {
    const f = foldedPeriod(gap, CYCLE, ANCHOR);
    expect(span(gap)).toEqual(['2026-03-02', '2026-03-09']);
    expect(span(f)).toEqual(['2026-03-02', '2026-03-23']);
    expect(Math.round((f.end - f.start) / DAY)).toBe(21);
    expect(f.kind).toBe('folded');
    expect(f.group).toBe('B');
  });

  it('no separate catch-up period appears, and the first group-B period covers the gap', () => {
    const periods = periodsFor(moved({ catchUp: 'folded' }));
    expect(periods.filter(p => p.kind === 'catchup')).toHaveLength(0);
    const fold = periods.filter(p => p.kind === 'folded');
    expect(fold).toHaveLength(1);
    expect(span(fold[0])).toEqual(['2026-03-02', '2026-03-23']);
    // The regular group-B period that would have started on 2026-03-09 is
    // absorbed, so it is not also in the list.
    expect(periods.some(p => p.kind === 'regular' && toISODate(p.start) === '2026-03-09')).toBe(false);
  });

  it('later group-B periods carry on as normal', () => {
    const periods = periodsFor(moved({ catchUp: 'folded' }), '2026-04-10');
    const after = periods.filter(p => p.start >= at('2026-03-23', 0));
    expect(after.every(p => p.kind === 'regular' && p.group === 'B')).toBe(true);
    expect(after.map(p => toISODate(p.start))).toContain('2026-03-23');
  });

  it('the earlier group-A periods are untouched', () => {
    // Compared inside a fixed window, because folding frees one slot in the
    // `count` the caller asked for, so the folded list simply reaches one
    // period further back. That is the cap doing its job, not a difference in
    // the schedule.
    const inWindow = (u: AppUser) => periodsFor(u)
      .filter(p => p.start >= at('2026-01-19', 0) && p.end <= at('2026-03-02', 0));
    expect(inWindow(moved({ catchUp: 'folded' }))).toEqual(inWindow(moved({})));
  });

  it('becomes visible the same day the separate catch-up would', () => {
    // Both start on the move date, so neither shows the day before it.
    expect(periodsFor(moved({ catchUp: 'folded' }), '2026-03-01').some(p => p.kind === 'folded')).toBe(false);
    expect(periodsFor(moved({ catchUp: 'folded' }), '2026-03-02').some(p => p.kind === 'folded')).toBe(true);
    expect(periodsFor(moved({}), '2026-03-02').some(p => p.kind === 'catchup')).toBe(true);
  });
});

describe('THE INVARIANT: every day is in exactly one period, either way', () => {
  const days = (u: AppUser, fromISO: string, toISO: string) => {
    const periods = periodsFor(u, toISO);
    const out: { day: string; hits: number }[] = [];
    for (let ms = at(fromISO); ms <= at(toISO); ms += DAY) {
      out.push({ day: toISODate(ms), hits: periods.filter(p => ms >= p.start && ms < p.end).length });
    }
    return out;
  };

  it('folded: no day in two periods, no day in none', () => {
    expect(days(moved({ catchUp: 'folded' }), '2026-01-19', '2026-03-27').filter(d => d.hits !== 1)).toEqual([]);
  });

  it('unfolded: no day in two periods, no day in none', () => {
    expect(days(moved({}), '2026-01-19', '2026-03-27').filter(d => d.hits !== 1)).toEqual([]);
  });

  it('FOLDED AND UNFOLDED COVER EXACTLY THE SAME CALENDAR DAYS', () => {
    // The whole safety claim of the fold, asserted directly: it moves which
    // period a day belongs to and nothing else. Bounded to a window both
    // lists reach, since folding frees a slot in `count` and the folded list
    // therefore extends one period further into the past.
    const FROM = at('2026-01-19');
    const coverage = (u: AppUser) => {
      const set = new Set<string>();
      for (const p of periodsFor(u)) {
        for (let ms = Math.max(p.start, FROM); ms < p.end; ms += DAY) set.add(toISODate(ms));
      }
      return [...set].sort();
    };
    const folded = coverage(moved({ catchUp: 'folded' }));
    expect(folded).toEqual(coverage(moved({})));
    // A real window, not an empty set accidentally equal to another.
    expect(folded).toContain('2026-03-04'); // a day in the gap
    expect(folded.length).toBeGreaterThan(60);
  });

  it('the two shapes differ ONLY in how the gap\'s days are grouped', () => {
    const FROM = at('2026-01-19', 0);
    const fold = periodsFor(moved({ catchUp: 'folded' })).filter(p => p.start >= FROM);
    const flat = periodsFor(moved({})).filter(p => p.start >= FROM);
    // One fewer period, ending at the same instant.
    expect(fold).toHaveLength(flat.length - 1);
    const newest = (ps: typeof fold) => ps.reduce((a, b) => (b.end > a.end ? b : a));
    expect(newest(fold).end).toBe(newest(flat).end);
    // The periods either side of the gap are the same ones.
    expect(fold.filter(p => p.end <= at('2026-03-02', 0))).toEqual(flat.filter(p => p.end <= at('2026-03-02', 0)));
  });
});

describe('the hours in the gap are paid ONCE, at the right rate, either way', () => {
  // A shift in the gap week, and one in the week after it — so a fold that
  // double-counted or dropped either would show up in the totals.
  const shifts: TimeEntry[] = [
    { id: 's1', userId: 'u1', clockIn: at('2026-03-04', 9), clockOut: at('2026-03-04', 17), breaks: [] },
    { id: 's2', userId: 'u1', clockIn: at('2026-03-12', 9), clockOut: at('2026-03-12', 15), breaks: [] },
  ];
  const RATE = 20;
  const total = (u: AppUser) => {
    const periods = periodsFor(u);
    const pay = periods.map(p => periodPayFor(shifts, 'u1', RATE, p, at('2026-03-27'), []));
    return { hours: pay.reduce((s, p) => s + p.hours, 0), gross: pay.reduce((s, p) => s + p.gross, 0) };
  };

  it('8 h + 6 h = 14 h at $20, under BOTH options', () => {
    expect(total(moved({}))).toEqual({ hours: 14, gross: 280 });
    expect(total(moved({ catchUp: 'folded' }))).toEqual({ hours: 14, gross: 280 });
  });

  it('unfolded puts them in two periods; folded puts them in one', () => {
    const inPeriods = (u: AppUser) => periodsFor(u)
      .map(p => shifts.filter(s => s.clockIn >= p.start && s.clockIn < p.end).map(s => s.id))
      .filter(ids => ids.length > 0);
    expect(inPeriods(moved({}))).toEqual([['s2'], ['s1']]);
    expect(inPeriods(moved({ catchUp: 'folded' }))).toEqual([['s1', 's2']]);
  });
});

describe('approval keys cannot collide between a folded and an unfolded period', () => {
  const gap = catchUpPeriod(MOVE, 'A', 'B', CYCLE, ANCHOR)!;
  const fold = foldedPeriod(gap, CYCLE, ANCHOR);

  it('a folded period is keyed as itself, not as a catch-up', () => {
    expect(userPeriodKey('u1', gap)).toBe('u1__2026-03-02__catchup');
    expect(userPeriodKey('u1', fold)).toBe('u1__2026-03-02__folded');
    expect(userPeriodKey('u1', gap)).not.toBe(userPeriodKey('u1', fold));
  });

  it('nor as the regular period it absorbs, nor as the group-A period starting the same day', () => {
    expect(userPeriodKey('u1', fold)).not.toBe(periodRecordKey('u1', '2026-03-09', 'B', 'regular'));
    expect(userPeriodKey('u1', fold)).not.toBe(periodRecordKey('u1', '2026-03-02'));
  });

  it('group A regulars still keep the LEGACY key verbatim', () => {
    expect(periodRecordKey('u1', '2026-03-02')).toBe('u1__2026-03-02');
  });
});

describe('a folded period is named so it reads as deliberate', () => {
  const fold = foldedPeriod(catchUpPeriod(MOVE, 'A', 'B', CYCLE, ANCHOR)!, CYCLE, ANCHOR);

  it('the label names the group AND the catch-up', () => {
    expect(userPeriodLabel(fold)).toContain(PAY_GROUP_LABEL.B);
    expect(userPeriodLabel(fold)).toContain('catch-up');
    // The same label is what a pay stub and the period dropdown print.
    expect(userPeriodLabel(fold, false)).toContain('catch-up');
    expect(userPeriodLabel(fold, false)).not.toContain('Group');
  });

  it('the payroll note explains the length, and is not the catch-up note', () => {
    expect(periodKindNote('folded')).toBe(FOLDED_NOTE);
    expect(periodKindNote('catchup')).toBe(CATCHUP_NOTE);
    expect(periodKindNote('regular')).toBe('');
    expect(FOLDED_NOTE).toMatch(/three weeks/);
  });

  it('a bonus attributed to a folded period reads sensibly', () => {
    expect(periodKindSuffix('folded')).toBe(' (includes the catch-up week)');
    expect(periodKindSuffix('catchup')).toBe(' (catch-up period)');
    expect(periodKindSuffix('regular')).toBe('');

    const u = moved({ catchUp: 'folded' });
    const resolved = resolveBonusPeriod(u, '2026-03-04', CYCLE, ANCHOR);
    expect(resolved.period!.kind).toBe('folded');
    const label = bonusPeriodLabel(resolved);
    expect(label).toContain('2026-03-02 → 2026-03-22');
    expect(label).toContain('includes the catch-up week');
    expect(label).not.toContain('catch-up period');
  });

  it('a date in the gap resolves to the folded period, not to nothing', () => {
    expect(periodForDate(moved({ catchUp: 'folded' }), '2026-03-04', CYCLE, ANCHOR)!.kind).toBe('folded');
    expect(periodForDate(moved({}), '2026-03-04', CYCLE, ANCHOR)!.kind).toBe('catchup');
  });
});

describe('who is listed on which period once somebody folds', () => {
  const other = user({ id: 'b1', payGroup: 'B' });
  const mover = user({ id: 'm1', ...applyGroupChange(user({ payGroup: 'A' }), change({ catchUp: 'folded' }), '2026-03-27') });
  const flatMover = user({ id: 'm1', ...applyGroupChange(user({ payGroup: 'A' }), change(), '2026-03-27') });

  it('the folded period belongs to exactly the person who moved', () => {
    const fold = foldedPeriod(catchUpPeriod(MOVE, 'A', 'B', CYCLE, ANCHOR)!, CYCLE, ANCHOR);
    expect(staffOnPeriod([other, mover], fold, CYCLE, ANCHOR).map(u => u.id)).toEqual(['m1']);
  });

  it('THE ABSORBED REGULAR PERIOD DOES NOT ALSO LIST THEM', () => {
    // Without this the same week's shifts would sit under two approvals: the
    // mover's folded period and group B's regular 2026-03-09 period, which
    // still exists for everyone else.
    const regularB = { ...periodsFor(other, '2026-03-27').find(p => toISODate(p.start) === '2026-03-09')! };
    expect(regularB.kind).toBe('regular');
    expect(staffOnPeriod([other, mover], regularB, CYCLE, ANCHOR).map(u => u.id)).toEqual(['b1']);
    // Unfolded, they ARE on it — which is today's behaviour, unchanged.
    expect(staffOnPeriod([other, flatMover], regularB, CYCLE, ANCHOR).map(u => u.id)).toEqual(['b1', 'm1']);
  });

  it('and they are still on their later group-B periods', () => {
    const laterB = { ...periodsFor(other, '2026-04-10').find(p => toISODate(p.start) === '2026-03-23')! };
    expect(staffOnPeriod([other, mover], laterB, CYCLE, ANCHOR).map(u => u.id)).toEqual(['b1', 'm1']);
  });
});

describe('an already signed-off catch-up cannot be folded', () => {
  const u = moved({}, '2026-03-27');
  const ctx = (records: { userId: string; periodStart: string; periodEnd: string }[]) =>
    foldAllowed(u, MOVE, records, 'u1', CYCLE, ANCHOR);

  it('allowed while nothing covering the gap is approved or paid', () => {
    expect(ctx([])).toEqual({ ok: true });
    expect(ctx([{ userId: 'u1', periodStart: '2026-02-16', periodEnd: '2026-03-01' }])).toEqual({ ok: true });
  });

  it('refused once the catch-up period itself is signed off', () => {
    expect(ctx([{ userId: 'u1', periodStart: '2026-03-02', periodEnd: '2026-03-08' }]))
      .toEqual({ ok: false, reason: 'period_signed_off', periodStart: '2026-03-02' });
  });

  it('refused once the first new-group period — the one a fold absorbs — is signed off', () => {
    expect(ctx([{ userId: 'u1', periodStart: '2026-03-09', periodEnd: '2026-03-22' }]))
      .toEqual({ ok: false, reason: 'period_signed_off', periodStart: '2026-03-09' });
  });

  it('somebody else\'s signed-off period is not this person\'s', () => {
    expect(ctx([{ userId: 'u2', periodStart: '2026-03-02', periodEnd: '2026-03-08' }])).toEqual({ ok: true });
  });

  it('a date with no move recorded on it is refused outright', () => {
    expect(foldAllowed(u, '2026-03-16', [], 'u1', CYCLE, ANCHOR)).toEqual({ ok: false, reason: 'no_such_move' });
    expect(foldAllowed(user(), MOVE, [], 'u1', CYCLE, ANCHOR)).toEqual({ ok: false, reason: 'no_such_move' });
  });
});

describe('a fold that cannot be honoured safely degrades to the catch-up', () => {
  it('a second move landing INSIDE the folded span leaves the separate catch-up', () => {
    // A → B folded on 2026-03-02 would run to 2026-03-23; a second move on
    // 2026-03-09 lands inside it. Honouring the fold would overlap the next
    // segment, and an overlap is the one thing that could pay a shift twice.
    const first = applyGroupChange(user({ payGroup: 'A' }), change({ catchUp: 'folded', setAt: 1 }), '2026-03-27');
    const both = user({ ...first, payGroupHistory: [...first.payGroupHistory, { group: 'A', effectiveFrom: '2026-03-09', setBy: 'o', setAt: 2 }] });

    expect(foldedPeriodsFor(both, CYCLE, ANCHOR)).toEqual([]);
    const periods = periodsFor(both);
    expect(periods.some(p => p.kind === 'folded')).toBe(false);
    // And the invariant still holds through both moves.
    for (let ms = at('2026-01-19'); ms <= at('2026-03-27'); ms += DAY) {
      const hits = periods.filter(p => ms >= p.start && ms < p.end).length;
      expect({ day: toISODate(ms), hits }).toEqual({ day: toISODate(ms), hits: 1 });
    }
  });

  it('folds are ignored outright on a weekly cycle, where there is no gap', () => {
    expect(foldedPeriodsFor(moved({ catchUp: 'folded' }), 'weekly', ANCHOR)).toEqual([]);
    expect(payPeriodsForUser(moved({ catchUp: 'folded' }), at('2026-03-27'), 'weekly', ANCHOR, 6)
      .every(p => p.kind === 'regular')).toBe(true);
  });
});

describe('the timeline itself is never corrupted by any of this', () => {
  it('EXACTLY ONE ENTRY PER BOUNDARY, through move, re-pick, fold and cancel', () => {
    let u = user({ payGroup: 'A' });
    u = user(applyGroupChange(u, change({ setAt: 1 }), '2026-02-20'));
    u = user(setCatchUpTreatment(u, MOVE, 'folded', '2026-02-20'));
    u = user(applyGroupChange(u, change({ catchUp: 'separate', setAt: 3 }), '2026-02-20'));
    const dates = groupTimeline(u).map(g => g.effectiveFrom);
    expect(new Set(dates).size).toBe(dates.length);
    expect(dates.filter(d => d === MOVE)).toHaveLength(1);

    u = user(cancelPendingMove(u, MOVE, '2026-02-20'));
    expect(groupTimeline(u).filter(g => g.effectiveFrom === MOVE)).toHaveLength(0);
  });
});
