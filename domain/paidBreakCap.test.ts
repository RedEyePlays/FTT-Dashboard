import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';
import { TimeEntry, TimeBreak, BreakReason } from '../types';
import {
  paidBreakPolicyOf, paidBreakReasonsOf, paidBreakCapOf, PaidBreakPolicy,
  breakSplit, breakPayLabel, paidBreakMs, unpaidBreakMs, totalBreakMs,
  workedHours, workedMs, shiftHours, totalShiftHours, shiftHoursLabel,
  isPaidBreak, capLabel, paidBreakRuleNote, periodPayFor, payPeriodFor,
  hoursInRange, isLongShift, msToHours, round2, MINUTE_MS,
} from './timeclock';
import { periodPayByStore } from './shiftLocation';
import { scopePayPeriods } from './storeScope';

/**
 * A CAP ON PAID BREAK TIME PER SHIFT.
 *
 * `paidBreakMs` summed every break whose reason was paid, with no limit — so
 * with lunch marked paid, a 90-minute lunch was 90 paid minutes and two
 * lunches in one shift were both paid in full. Nobody had to do anything wrong
 * for that; it was what the setting meant.
 *
 * The cap goes in the helpers, which is why it lands on every screen, the
 * kiosk, the pay stub and the per-store wage split at once. These tests pin
 * the two properties that make it safe, and the one that makes it explainable.
 */

const DAY = Date.UTC(2026, 11, 7); // Mon 7 Dec 2026
const at = (h: number, m = 0) => DAY + h * 3_600_000 + m * 60_000;
const NOW = at(23);

const brk = (p: Partial<TimeBreak> & { id: string }): TimeBreak =>
  ({ start: at(13), end: at(13, 30), reason: 'lunch', ...p });

/** 9:00 → 17:00, eight gross hours, with whatever breaks are given. */
const shift = (breaks: TimeBreak[] = [], over: Partial<TimeEntry> = {}): TimeEntry => ({
  id: 's1', userId: 'u1', clockIn: at(9), clockOut: at(17), breaks, ...over,
});

const LUNCH_PAID: PaidBreakPolicy = { reasons: ['lunch'] };
const CAP30: PaidBreakPolicy = { reasons: ['lunch'], capMinutes: 30 };
const mins = (ms: number) => Math.round(ms / MINUTE_MS);

/* ======================================================================== *
 * THE POLICY, AND WHAT A BARE LIST MEANS
 * ======================================================================== */

describe('a bare reason list means NO CAP, exactly as it always did', () => {
  it('normalizes either form', () => {
    expect(paidBreakPolicyOf(undefined)).toEqual({ reasons: [], capMinutes: 0 });
    expect(paidBreakPolicyOf([])).toEqual({ reasons: [], capMinutes: 0 });
    expect(paidBreakPolicyOf(['lunch'])).toEqual({ reasons: ['lunch'], capMinutes: 0 });
    expect(paidBreakPolicyOf({ reasons: ['lunch'] })).toEqual({ reasons: ['lunch'], capMinutes: 0 });
    expect(paidBreakPolicyOf({ reasons: ['lunch'], capMinutes: 30 })).toEqual({ reasons: ['lunch'], capMinutes: 30 });
    // A negative or nonsense cap reads as none rather than as a cap that
    // would make every paid break unpaid.
    expect(paidBreakCapOf({ reasons: ['lunch'], capMinutes: -5 })).toBe(0);
    expect(paidBreakReasonsOf({ reasons: ['lunch'], capMinutes: 30 })).toEqual(['lunch']);
  });

  it('CAP UNSET IS BYTE-FOR-BYTE TODAY, across break lengths', () => {
    for (const minutes of [0, 5, 20, 30, 31, 45, 90, 240]) {
      const e = shift(minutes === 0 ? [] : [brk({ id: 'b1', start: at(12), end: at(12, minutes) })]);
      // A paid lunch of ANY length still comes off nothing.
      expect({ minutes, h: round2(workedHours(e, NOW, LUNCH_PAID)) }).toEqual({ minutes, h: 8 });
      expect({ minutes, h: round2(workedHours(e, NOW, ['lunch'])) }).toEqual({ minutes, h: 8 });
      // And with no paid reasons at all, every minute still comes off.
      expect(round2(workedHours(e, NOW, []))).toBe(round2(8 - minutes / 60));
      expect(round2(workedHours(e, NOW, { reasons: [], capMinutes: 30 }))).toBe(round2(8 - minutes / 60));
    }
  });
});

/* ======================================================================== *
 * THE ARITHMETIC THE OWNER ASKED FOR
 * ======================================================================== */

describe('the cap, on one paid break', () => {
  it('a 20-minute lunch under a 30-minute cap is paid in full', () => {
    const e = shift([brk({ id: 'b1', start: at(12), end: at(12, 20) })]);
    expect(mins(paidBreakMs(e, NOW, CAP30))).toBe(20);
    expect(mins(unpaidBreakMs(e, NOW, CAP30))).toBe(0);
    expect(round2(workedHours(e, NOW, CAP30))).toBe(8);
  });

  it('A 90-MINUTE LUNCH UNDER A 30-MINUTE CAP: 30 paid, 60 unpaid, an hour off', () => {
    const e = shift([brk({ id: 'b1', start: at(12), end: at(13, 30) })]);
    expect(mins(paidBreakMs(e, NOW, CAP30))).toBe(30);
    expect(mins(unpaidBreakMs(e, NOW, CAP30))).toBe(60);
    expect(round2(workedHours(e, NOW, CAP30))).toBe(7);
    // Exactly one hour less than with no cap.
    expect(round2(workedHours(e, NOW, LUNCH_PAID) - workedHours(e, NOW, CAP30))).toBe(1);
  });

  it('a lunch exactly at the cap is paid in full and is not marked capped', () => {
    const e = shift([brk({ id: 'b1', start: at(12), end: at(12, 30) })]);
    const [s] = breakSplit(e, NOW, CAP30);
    expect(mins(s.paidMs)).toBe(30);
    expect(s.unpaidMs).toBe(0);
    expect(s.capped).toBe(false);
  });

  it('TWO LUNCHES IN ONE SHIFT no longer get paid twice', () => {
    const e = shift([
      brk({ id: 'b1', start: at(11), end: at(11, 30) }),
      brk({ id: 'b2', start: at(15), end: at(15, 30) }),
    ]);
    // Without a cap: a full hour of paid break, which is the bug.
    expect(mins(paidBreakMs(e, NOW, LUNCH_PAID))).toBe(60);
    // With one: 30 paid, 30 unpaid.
    expect(mins(paidBreakMs(e, NOW, CAP30))).toBe(30);
    expect(mins(unpaidBreakMs(e, NOW, CAP30))).toBe(30);
  });
});

describe('WHICH 30 minutes: chronological, earliest first', () => {
  it('the first break is paid in full and the second is split', () => {
    const e = shift([
      brk({ id: 'early', start: at(11), end: at(11, 20) }),
      brk({ id: 'late', start: at(15), end: at(15, 20) }),
    ]);
    const split = breakSplit(e, NOW, CAP30);
    const by = (id: string) => split.find(s => s.id === id)!;
    expect(mins(by('early').paidMs)).toBe(20);
    expect(by('early').unpaidMs).toBe(0);
    expect(mins(by('late').paidMs)).toBe(10);
    expect(mins(by('late').unpaidMs)).toBe(10);
    expect(by('late').capped).toBe(true);
  });

  it('the fill order is by TIME, not by the order the breaks are stored in', () => {
    // Same two breaks, reversed in the array. The 11:00 one is still paid
    // first — otherwise the same punches would give two different answers.
    const e = shift([
      brk({ id: 'late', start: at(15), end: at(15, 20) }),
      brk({ id: 'early', start: at(11), end: at(11, 20) }),
    ]);
    const split = breakSplit(e, NOW, CAP30);
    expect(mins(split.find(s => s.id === 'early')!.paidMs)).toBe(20);
    expect(mins(split.find(s => s.id === 'late')!.paidMs)).toBe(10);
    // And the returned list keeps the entry's own order, for rendering.
    expect(split.map(s => s.id)).toEqual(['late', 'early']);
  });

  it('a third break past the cap is wholly unpaid', () => {
    const e = shift([
      brk({ id: 'b1', start: at(10), end: at(10, 20) }),
      brk({ id: 'b2', start: at(12), end: at(12, 20) }),
      brk({ id: 'b3', start: at(14), end: at(14, 20) }),
    ]);
    const split = breakSplit(e, NOW, CAP30);
    expect(split.map(s => mins(s.paidMs))).toEqual([20, 10, 0]);
    expect(split.map(s => mins(s.unpaidMs))).toEqual([0, 10, 20]);
    expect(split[2].capped).toBe(true);
  });
});

describe('breaks the shop does not pay for are outside the cap entirely', () => {
  it('an unpaid reason never consumes the allowance', () => {
    const e = shift([
      brk({ id: 'personal', start: at(10), end: at(10, 45), reason: 'personal' }),
      brk({ id: 'lunch', start: at(12), end: at(12, 30) }),
    ]);
    const split = breakSplit(e, NOW, CAP30);
    // The 45-minute personal break is unpaid and leaves the full 30 for lunch.
    expect(mins(split.find(s => s.id === 'personal')!.unpaidMs)).toBe(45);
    expect(mins(split.find(s => s.id === 'lunch')!.paidMs)).toBe(30);
    expect(mins(paidBreakMs(e, NOW, CAP30))).toBe(30);
  });

  it('AN UNLABELLED BREAK IS STILL UNPAID, and still outside the cap', () => {
    const e = shift([
      { id: 'nameless', start: at(10), end: at(10, 40) } as TimeBreak,
      brk({ id: 'lunch', start: at(12), end: at(12, 30) }),
    ]);
    expect(isPaidBreak({ id: 'nameless', start: 0 } as TimeBreak, CAP30)).toBe(false);
    expect(mins(paidBreakMs(e, NOW, CAP30))).toBe(30);
    expect(mins(unpaidBreakMs(e, NOW, CAP30))).toBe(40);
  });
});

/* ======================================================================== *
 * THE TWO PROPERTIES THAT MAKE IT SAFE
 * ======================================================================== */

describe('PROPERTY 1: paid + unpaid === total break time, always', () => {
  const cases: { name: string; breaks: TimeBreak[] }[] = [
    { name: 'no breaks', breaks: [] },
    { name: 'one short paid', breaks: [brk({ id: 'b1', start: at(12), end: at(12, 20) })] },
    { name: 'one long paid', breaks: [brk({ id: 'b1', start: at(12), end: at(13, 30) })] },
    { name: 'two paid', breaks: [brk({ id: 'b1', start: at(11), end: at(11, 20) }), brk({ id: 'b2', start: at(15), end: at(15, 20) })] },
    {
      name: 'a MIXED shift — paid lunch, unpaid personal, unlabelled',
      breaks: [
        brk({ id: 'lunch', start: at(11), end: at(11, 50) }),
        brk({ id: 'personal', start: at(13), end: at(13, 15), reason: 'personal' }),
        { id: 'nameless', start: at(15), end: at(15, 10) } as TimeBreak,
      ],
    },
  ];

  for (const rule of [[], ['lunch'] as BreakReason[], LUNCH_PAID, CAP30, { reasons: ['lunch'] as BreakReason[], capMinutes: 5 }]) {
    for (const c of cases) {
      it(`${c.name} — ${JSON.stringify(rule)}`, () => {
        const e = shift(c.breaks);
        const total = totalBreakMs(e, NOW);
        expect(paidBreakMs(e, NOW, rule) + unpaidBreakMs(e, NOW, rule)).toBe(total);
        // And the three-way breakdown a pay stub prints adds up too: worked
        // is gross minus exactly the unpaid figure reported beside it.
        const h = shiftHours(e, NOW, rule);
        expect(round2(h.worked)).toBe(round2(8 - h.unpaidBreak));
        expect(round2(h.paidBreak + h.unpaidBreak)).toBe(round2(msToHours(total)));
      });
    }
  }
});

describe('PROPERTY 2: capping NEVER increases anyone\'s pay', () => {
  it('holds over a spread of generated entries', () => {
    // Deterministic pseudo-random shifts: a mix of break counts, lengths and
    // reasons, each checked under five policies.
    let seed = 20261207;
    const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
    const reasons: BreakReason[] = ['lunch', 'personal', 'bank', 'other'];
    for (let n = 0; n < 300; n++) {
      const count = Math.floor(rnd() * 4);
      const breaks: TimeBreak[] = [];
      let cursor = 10;
      for (let i = 0; i < count; i++) {
        const len = 5 + Math.floor(rnd() * 80);
        const start = at(cursor, Math.floor(rnd() * 30));
        breaks.push({ id: `b${i}`, start, end: start + len * MINUTE_MS, reason: reasons[Math.floor(rnd() * 4)] });
        cursor += 2;
      }
      const e = shift(breaks);
      const uncapped = workedHours(e, NOW, LUNCH_PAID);
      for (const cap of [5, 15, 30, 60, 120]) {
        const capped = workedHours(e, NOW, { reasons: ['lunch'], capMinutes: cap });
        expect({ n, cap, ok: capped <= uncapped + 1e-9 }).toEqual({ n, cap, ok: true });
      }
      // And a bigger cap is never worse than a smaller one.
      const small = workedHours(e, NOW, { reasons: ['lunch'], capMinutes: 15 });
      const large = workedHours(e, NOW, { reasons: ['lunch'], capMinutes: 60 });
      expect({ n, ok: large >= small - 1e-9 }).toEqual({ n, ok: true });
    }
  });

  it('a cap can never make worked hours exceed gross hours either', () => {
    const e = shift([brk({ id: 'b1', start: at(12), end: at(13, 30) })]);
    expect(workedMs(e, NOW, CAP30)).toBeLessThanOrEqual(at(17) - at(9));
  });
});

/* ======================================================================== *
 * A RUNNING BREAK
 * ======================================================================== */

describe('an open shift with a break in progress', () => {
  /** Clocked in at 9, still on the clock, lunch started at 12 and running. */
  const open = shift([{ id: 'b1', start: at(12), reason: 'lunch' }], { clockOut: undefined });

  it('the paid portion climbs to the cap and then STOPS', () => {
    expect(mins(paidBreakMs(open, at(12, 10), CAP30))).toBe(10);
    expect(mins(paidBreakMs(open, at(12, 30), CAP30))).toBe(30);
    expect(mins(paidBreakMs(open, at(13), CAP30))).toBe(30);
    expect(mins(paidBreakMs(open, at(15), CAP30))).toBe(30);
  });

  it('and the unpaid portion starts the moment it does — no jump at clock-out', () => {
    expect(mins(unpaidBreakMs(open, at(12, 20), CAP30))).toBe(0);
    expect(mins(unpaidBreakMs(open, at(12, 45), CAP30))).toBe(15);
    expect(mins(unpaidBreakMs(open, at(13, 30), CAP30))).toBe(60);
    // Ending the break at 13:30 gives the same figures as reading it live at
    // 13:30 — which is what "no jump" means.
    const ended = shift([{ id: 'b1', start: at(12), end: at(13, 30), reason: 'lunch' }], { clockOut: undefined });
    expect(unpaidBreakMs(ended, at(13, 30), CAP30)).toBe(unpaidBreakMs(open, at(13, 30), CAP30));
    expect(paidBreakMs(ended, at(13, 30), CAP30)).toBe(paidBreakMs(open, at(13, 30), CAP30));
  });

  it('worked hours on the open shift stop growing only by the unpaid part', () => {
    // 9:00 → 13:30 is 4.5 gross; one hour of it is unpaid break.
    expect(round2(workedHours(open, at(13, 30), CAP30))).toBe(3.5);
    expect(round2(workedHours(open, at(13, 30), LUNCH_PAID))).toBe(4.5);
  });
});

/* ======================================================================== *
 * WHAT THE SCREEN CALLS A CAPPED BREAK
 * ======================================================================== */

describe('a capped break does not read as simply "paid"', () => {
  const e = shift([
    brk({ id: 'full', start: at(10), end: at(10, 20) }),
    brk({ id: 'part', start: at(12), end: at(12, 40) }),
    brk({ id: 'none', start: at(14), end: at(14, 20) }),
    brk({ id: 'personal', start: at(16), end: at(16, 10), reason: 'personal' }),
  ]);
  const split = breakSplit(e, NOW, CAP30);
  const label = (id: string) => breakPayLabel(split.find(s => s.id === id)!, CAP30);

  it('fully paid says "(paid)" with nothing to explain', () => {
    expect(label('full')).toEqual({ suffix: ' (paid)', title: '', tone: 'paid' });
  });

  it('PARTLY paid says how many minutes were, and why', () => {
    const l = label('part');
    expect(l.tone).toBe('part');
    expect(l.suffix).toBe(' (10m paid)');
    expect(l.title).toContain('10 of 40 minutes are paid');
    expect(l.title).toContain('30 minutes');
  });

  it('a break after the cap is spent says it is not paid, and why', () => {
    const l = label('none');
    expect(l.tone).toBe('unpaid');
    expect(l.suffix).toBe(' (not paid — cap)');
    expect(l.title).toContain('already used');
  });

  it('an ordinary unpaid reason reads as it always did — no suffix at all', () => {
    expect(label('personal')).toEqual({ suffix: '', title: '', tone: 'unpaid' });
  });

  it('with NO cap, a paid break reads exactly as before', () => {
    const plain = breakSplit(e, NOW, LUNCH_PAID);
    expect(breakPayLabel(plain.find(s => s.id === 'part')!, LUNCH_PAID))
      .toEqual({ suffix: ' (paid)', title: '', tone: 'paid' });
  });

  it('isPaidBreak is untouched — it still answers about the REASON', () => {
    expect(isPaidBreak(brk({ id: 'x' }), CAP30)).toBe(true);
    expect(isPaidBreak(brk({ id: 'x', reason: 'personal' }), CAP30)).toBe(false);
    expect(isPaidBreak({ id: 'x', start: 0 } as TimeBreak, CAP30)).toBe(false);
  });
});

describe('the rule in words', () => {
  it('names the cap once one is set', () => {
    expect(paidBreakRuleNote([])).toBe('Every break is deducted from paid hours.');
    expect(paidBreakRuleNote(LUNCH_PAID)).toBe('Paid through lunch, with no limit per shift.');
    expect(paidBreakRuleNote(CAP30)).toBe('Paid through lunch, up to 30 minutes per shift — break time beyond that is unpaid.');
    expect(paidBreakRuleNote({ reasons: ['lunch', 'bank'], capMinutes: 90 }))
      .toContain('1 h 30 m');
  });

  it('capLabel reads like a person would say it', () => {
    expect(capLabel(0)).toBe('no cap');
    expect(capLabel(1)).toBe('1 minute');
    expect(capLabel(30)).toBe('30 minutes');
    expect(capLabel(60)).toBe('1 hour');
    expect(capLabel(120)).toBe('2 hours');
    expect(capLabel(95)).toBe('1 h 35 m');
  });

  it('the hours breakdown still explains itself, with the cap applied', () => {
    const e = shift([brk({ id: 'b1', start: at(12), end: at(13, 30) })]);
    const label = shiftHoursLabel(shiftHours(e, NOW, CAP30), CAP30);
    expect(label).toContain('7.00 hrs');
    expect(label).toContain('0.50 hrs paid lunch');
    expect(label).toContain('1.00 hrs unpaid');
  });
});

/* ======================================================================== *
 * IT REACHES THE MONEY, AND THE SAME MONEY EVERYWHERE
 * ======================================================================== */

describe('the cap lands on every figure derived from the helpers', () => {
  const e = shift([brk({ id: 'b1', start: at(12), end: at(13, 30) })]);
  const period = payPeriodFor(e.clockIn, 14, '2024-01-01');

  it('the period total and gross move with it', () => {
    const uncapped = periodPayFor([e], 'u1', 20, period, NOW, LUNCH_PAID);
    const capped = periodPayFor([e], 'u1', 20, period, NOW, CAP30);
    expect(uncapped.hours).toBe(8);
    expect(uncapped.gross).toBe(160);
    expect(capped.hours).toBe(7);
    expect(capped.gross).toBe(140);
    // The breakdown on the approval is the capped one too.
    expect(capped.paidBreakHours).toBe(0.5);
    expect(capped.unpaidBreakHours).toBe(1);
  });

  it('the week/day totals and the long-shift flag move with it', () => {
    expect(round2(hoursInRange([e], 'u1', at(0), at(23), NOW, CAP30))).toBe(7);
    expect(round2(hoursInRange([e], 'u1', at(0), at(23), NOW, LUNCH_PAID))).toBe(8);
    // A 7.5-hour threshold: uncapped the shift is long, capped it is not.
    expect(isLongShift(e, NOW, 7.5, LUNCH_PAID)).toBe(true);
    expect(isLongShift(e, NOW, 7.5, CAP30)).toBe(false);
  });

  it('totalShiftHours sums the capped split, not the raw one', () => {
    const t = totalShiftHours([e, e], NOW, CAP30);
    expect(round2(t.worked)).toBe(14);
    expect(round2(t.paidBreak)).toBe(1);
    expect(round2(t.unpaidBreak)).toBe(2);
  });

  it('THE PER-STORE WAGE SPLIT AGREES WITH PAYROLL TO THE CENT', () => {
    // Two shifts at different stores, both with a capped lunch. If the split
    // read a different rule from payroll, the two would differ by exactly the
    // capped minutes — which is the failure this asserts away.
    const a = shift([brk({ id: 'b1', start: at(12), end: at(13, 30) })], { id: 'a', locationId: 'bram' });
    const b = shift([brk({ id: 'b2', start: at(12), end: at(13, 30) })], {
      id: 'b', locationId: 'miss', clockIn: at(9) + 86_400_000, clockOut: at(17) + 86_400_000,
      breaks: [{ id: 'b2', start: at(12) + 86_400_000, end: at(13, 30) + 86_400_000, reason: 'lunch' }],
    });
    const entries = [a, b];
    const user = { id: 'u1', email: 'u@shop.test', role: 'employee' as const, workspaceId: 'w', hourlyRate: 20 };
    const pay = periodPayFor(entries, 'u1', 20, period, NOW, CAP30);
    const byStore = periodPayByStore(entries, user, period, NOW, {
      stores: ['bram', 'miss'], defaultLocationId: 'bram', paidBreakRule: CAP30,
    });
    const splitHours = byStore.reduce((s, r) => s + r.pay.hours, 0);
    const splitGross = byStore.reduce((s, r) => s + r.pay.gross, 0);
    expect(round2(splitHours)).toBe(pay.hours);
    expect(round2(splitGross)).toBe(pay.gross);
    expect(pay.hours).toBe(14); // 7 + 7, the capped figure
  });

  it('the store apportionment of a PAID period reads the capped hours too', () => {
    // Two shifts, one per store, each with a capped 90-minute lunch: 7 paid
    // hours apiece, so the paid period splits exactly in half. Uncapped they
    // would be 8 apiece — still half — so the figure that proves the cap
    // reached here is the lopsided case below.
    const bram = shift([brk({ id: 'b1', start: at(12), end: at(13, 30) })], { id: 'a', locationId: 'bram' });
    const miss = shift([], { id: 'b', locationId: 'miss', clockIn: at(9), clockOut: at(16) });
    const rec = {
      id: 'u1__2026-12-07', userId: 'u1', periodStart: '2026-12-07', periodEnd: '2026-12-20',
      markedBy: 'o', markedAt: 1, hours: 14, gross: 280, rate: 20,
    };
    const ctx = { locations: [], timeEntries: [bram, miss], now: NOW, paidBreakRule: CAP30 };
    // Capped: Brampton is 7 of 14 hours → half the gross.
    const capped = scopePayPeriods([rec] as never, 'bram', ctx as never);
    expect(capped[0].gross).toBe(140);
    // Uncapped: Brampton is 8 of 15 → a different share, which is how we know
    // the cap is what this read.
    const uncapped = scopePayPeriods([rec] as never, 'bram', { ...ctx, paidBreakRule: LUNCH_PAID } as never);
    expect(uncapped[0].gross).toBe(149.33);
  });
});

/* ======================================================================== *
 * NO SITE MAY DROP THE CAP ON THE FLOOR
 * ======================================================================== */

describe('app code never passes a bare reason list where the cap would be lost', () => {
  /**
   * THE FAILURE THIS GUARDS. A bare list is accepted everywhere and means "no
   * cap", which keeps every test readable and every legacy caller correct —
   * but it also means a forgotten call site silently pays uncapped break time,
   * and nothing would fail. The compiler cannot see it, so the source does.
   *
   * The settings key is read in exactly ONE place, which derives the policy;
   * everything else takes that policy.
   */
  const read = (p: string) => readFileSync(join(__dirname, '..', p), 'utf8');

  it('settings.operations.paidBreakReasons is read only where the policy is built', () => {
    const files = ['App.tsx', 'components/TimeClockView.tsx', 'components/ReportsView.tsx',
      'components/KioskPunchView.tsx', 'domain/storeScope.ts', 'domain/shiftLocation.ts'];
    const hits: string[] = [];
    for (const f of files) {
      const src = read(f).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
      for (const line of src.split('\n')) {
        // Word-bounded: `paidBreakReasonsUpdatedAt` is the DATE of the
        // change, not the setting, and reading it is fine.
        if (/operations\.paidBreakReasons\b|operations\.paidBreakCapMinutes\b/.test(line)) {
          hits.push(`${f}: ${line.trim()}`);
        }
      }
    }
    // No OTHER module reaches the raw setting at all…
    expect(hits.every(h => h.startsWith('App.tsx'))).toBe(true);
    // …and inside App.tsx it is only ever read to BUILD a policy object,
    // never handed to anything that computes hours or pay. That is the real
    // claim: a computation reached with a bare list is a computation that
    // silently pays uncapped break time.
    const COMPUTES = ['periodPayFor', 'workedHours', 'workedMs', 'totalShiftHours', 'payrollDue', 'hoursInRange', 'isLongShift', 'paidBreakRule={'];
    expect(hits.filter(h => COMPUTES.some(fn => h.includes(fn)))).toEqual([]);
    // The two constructions: the live policy, and the one built from an
    // incoming settings draft in the save handler.
    expect(hits.filter(h => h.includes('reasons:'))).toHaveLength(2);
    expect(hits.filter(h => h.includes('capMinutes:'))).toHaveLength(2);
  });

  it('every screen that computes hours receives the POLICY, not a list', () => {
    const app = read('App.tsx');
    // One derived value, handed to each consumer.
    expect(app).toMatch(/const paidBreakRule = useMemo<PaidBreakPolicy>/);
    expect((app.match(/paidBreakRule=\{paidBreakRule\}/g) || []).length).toBeGreaterThanOrEqual(3);
    // And the payroll handlers use it rather than the raw setting.
    expect(app).not.toMatch(/periodPayFor\([^)]*operations\.paidBreakReasons/);
  });

  /**
   * NO COMPUTATION IS EVER HANDED THE REASONS ALONE.
   *
   * This is the failure that actually happened while this change was being
   * written: `payrollDue(...)` was passed the bare reason list, which compiles
   * (a list is a valid rule) and silently pays uncapped break time on the
   * dashboard's payroll nudge. The first version of this scan only looked for
   * the raw settings key and sailed straight past it.
   *
   * So the rule is about the ARGUMENT, not the source: the reasons exist for
   * LABELLING (which break is called paid) and for STORING (the approval's
   * snapshot). Handing them to anything that turns time into money is the bug.
   */
  it('REASONS ARE NEVER PASSED TO A FUNCTION THAT COMPUTES PAY', () => {
    const COMPUTES = [
      'workedMs', 'workedHours', 'shiftHours', 'totalShiftHours', 'paidBreakMs',
      'unpaidBreakMs', 'breakSplit', 'hoursInRange', 'periodPayFor', 'isLongShift',
      'payrollDue', 'payrollFlagsFor', 'punchState',
    ];
    const files = [
      'App.tsx', 'components/TimeClockView.tsx', 'components/ReportsView.tsx',
      'components/KioskPunchView.tsx', 'domain/storeScope.ts', 'domain/shiftLocation.ts',
      'domain/kiosk.ts', 'domain/paidBreakChange.ts',
    ];
    const bad: string[] = [];
    for (const f of files) {
      const src = read(f).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
      // Calls can wrap across lines, so collapse whitespace first.
      const flat = src.replace(/\s+/g, ' ');
      for (const fn of COMPUTES) {
        // From the call's opening paren to the end of the STATEMENT, not to
        // the first ')': an inner `Date.now()` closes that one, which is
        // exactly how the first version of this scan missed the real bug.
        const re = new RegExp(`\\b${fn}\\(([^;]{0,400})`, 'g');
        for (const m of flat.matchAll(re)) {
          const args = m[1];
          if (/\.reasons\b/.test(args) || /paidBreakReasonsOf\s*\(/.test(args)) {
            bad.push(`${f}: ${fn}(${args.slice(0, 140)}`);
          }
        }
      }
    }
    expect(bad).toEqual([]);
  });

  it('…and the scan can actually see such a call', () => {
    // A guard that cannot fail is not a guard. This proves the matcher above
    // catches the exact shape of the bug it exists for.
    const sample = 'const x = payrollDue(a, b, c, Date.now(), 14, anchor, paidBreakRule.reasons, rateAtFor);';
    const re = /\bpayrollDue\(([^;]{0,400})/g;
    const hit = [...sample.matchAll(re)].some(m => /\.reasons\b/.test(m[1]));
    expect(hit).toBe(true);
    // And it does NOT fire on the correct form.
    const good = 'const x = payrollDue(a, b, c, Date.now(), 14, anchor, paidBreakRule, rateAtFor);';
    expect([...good.matchAll(re)].some(m => /\.reasons\b/.test(m[1]))).toBe(false);
  });

  it('the approval snapshot carries BOTH halves of the setting', () => {
    const app = read('App.tsx');
    expect(app).toContain('paidBreakReasons: [...paidBreakRule.reasons]');
    expect(app).toContain('paidBreakCapMinutes: paidBreakRule.capMinutes');
  });

  it('no module re-derives a cap of its own', () => {
    // 30 belongs in the Settings UI as the obvious value, never in the maths.
    const src = read('domain/timeclock.ts');
    expect(src).not.toMatch(/capMinutes\s*[|?]{2}\s*30/);
    expect(src).not.toMatch(/=\s*30\s*\*\s*MINUTE_MS/);
    // And DEFAULT_SETTINGS does not seed one.
    expect(read('domain/settings.ts')).not.toMatch(/paidBreakCapMinutes:\s*[1-9]/);
  });
});
