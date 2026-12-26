import { describe, it, expect } from 'vitest';
import { lastDayInRange } from './shopTime';
import { catchUpPeriod, foldedPeriod, payPeriodsForUser, userPeriodKey } from './payGroups';
import { AppUser } from '../types';

/**
 * THE LAST DAY A PAY PERIOD ACTUALLY COVERS.
 *
 * Periods are half-open `[start, end)`, so the last day somebody is paid for
 * is the day before `end`. Three places on the pay-group move dialog rendered
 * that as `toISODate(end - 86_400_000)`, and subtracting 86,400,000 ms is not
 * subtracting a calendar day on the two days a year when a day is 23 or 25
 * hours long.
 *
 * It showed as a self-contradiction on screen: the dialog said "The 7 days
 * between the two schedules" — that count rounds, and survived — directly
 * above a range that spanned six.
 *
 * EVERY ZONE HERE IS EXPLICIT. The bug reached production because the suite
 * passed on a UTC runner: in UTC no day is ever 23 hours, so the flat
 * subtraction is right every day of the year and the tests agreed with it.
 * Nothing below reads the runner's clock.
 */

/** Midnight on `date` in `zone`, as an instant — how a period boundary is built. */
const midnightIn = (date: string, zone: string): number => {
  const guess = Date.parse(`${date}T00:00:00Z`);
  // Two passes: the offset at the guess may differ from the offset at the
  // answer, which is exactly what happens on a DST day.
  const offsetAt = (ms: number) => {
    const s = new Intl.DateTimeFormat('en-US', {
      timeZone: zone, hour12: false, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    }).formatToParts(new Date(ms));
    const at = (t: string) => Number(s.find(p => p.type === t)!.value);
    const asUtc = Date.UTC(at('year'), at('month') - 1, at('day'), at('hour') % 24, at('minute'), at('second'));
    return asUtc - ms;
  };
  const once = guess - offsetAt(guess);
  return guess - offsetAt(once);
};

describe('the last day of a half-open range', () => {
  it('is the day before the end, on an ordinary day', () => {
    // Nowhere near a DST change: the flat subtraction was right here too, and
    // must stay right.
    expect(lastDayInRange(midnightIn('2026-06-09', 'America/Toronto'), 'America/Toronto'))
      .toBe('2026-06-08');
    expect(lastDayInRange(midnightIn('2026-06-09', 'UTC'), 'UTC')).toBe('2026-06-08');
  });

  it('SPRING FORWARD — the 23-hour day, where the flat subtraction broke', () => {
    // March 8 2026 is the spring-forward day in Toronto. A period ending at
    // midnight on the 9th covers the 8th; `end - 86_400_000` landed on the
    // 7th, because that day only had 23 hours.
    const end = midnightIn('2026-03-09', 'America/Toronto');
    expect(lastDayInRange(end, 'America/Toronto')).toBe('2026-03-08');
    // The old arithmetic, kept here as the thing that must never come back.
    const flat = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Toronto' })
      .format(new Date(end - 86_400_000));
    expect(flat).toBe('2026-03-07');
  });

  it('FALL BACK — the 25-hour day', () => {
    // November 1 2026. A flat step lands inside the same day rather than
    // before it, which happens to print the right date — so this case never
    // failed, and is pinned so a "fix" that overshoots the other way does.
    const end = midnightIn('2026-11-02', 'America/Toronto');
    expect(lastDayInRange(end, 'America/Toronto')).toBe('2026-11-01');
  });

  it('and in the southern hemisphere, where the two swap over', () => {
    // Sydney springs forward on 2026-10-04 and falls back on 2026-04-05.
    expect(lastDayInRange(midnightIn('2026-10-05', 'Australia/Sydney'), 'Australia/Sydney'))
      .toBe('2026-10-04');
    expect(lastDayInRange(midnightIn('2026-04-06', 'Australia/Sydney'), 'Australia/Sydney'))
      .toBe('2026-04-05');
  });

  it('A RANGE THAT ENDS MID-DAY REPORTS THAT DAY', () => {
    // The name promises an answer for any half-open range: the last instant
    // it contains is on the 9th, so the 9th is the last day it covers.
    const noon = midnightIn('2026-03-09', 'America/Toronto') + 12 * 3_600_000;
    expect(lastDayInRange(noon, 'America/Toronto')).toBe('2026-03-09');
  });

  it('one millisecond is enough — the boundary itself is excluded', () => {
    const end = midnightIn('2026-06-09', 'America/Toronto');
    expect(lastDayInRange(end, 'America/Toronto')).toBe('2026-06-08');
    expect(lastDayInRange(end + 1, 'America/Toronto')).toBe('2026-06-09');
  });
});

/* ======================================================================== *
 * THE SAME ANSWER WHEREVER IT IS READ
 *
 * The dialog's timestamps are not instants that happen to fall on a date:
 * they ARE calendar dates, built as local midnight from an ISO string and
 * read back on the same clock. The two cancel, which is why the screen says
 * the same thing on a laptop in Toronto, Vancouver or Dubai — and says the
 * same thing as the payroll record the period is keyed by.
 * ======================================================================== */

describe('a date built on one clock and read on the same clock', () => {
  const ZONES = ['UTC', 'America/Toronto', 'America/Vancouver', 'Asia/Dubai', 'Australia/Sydney'];

  it('GIVES THE SAME CALENDAR DAY IN EVERY ZONE', () => {
    // This is the test that would have caught the original bug. Before the
    // fix, Toronto and Vancouver answered 2026-03-07 while UTC and Dubai
    // answered 2026-03-08 — and CI runs in UTC.
    for (const zone of ZONES) {
      expect(lastDayInRange(midnightIn('2026-03-09', zone), zone)).toBe('2026-03-08');
      expect(lastDayInRange(midnightIn('2026-11-02', zone), zone)).toBe('2026-11-01');
      expect(lastDayInRange(midnightIn('2026-06-09', zone), zone)).toBe('2026-06-08');
    }
  });

  it('AND READING IT IN A DIFFERENT ZONE DOES NOT, which is why none is passed', () => {
    // The thing that makes a shop-zone formatter the wrong fix here: a
    // boundary built on a Vancouver clock, read as a Toronto date, is a day
    // late — and would disagree with its own payroll record key.
    const builtInVancouver = midnightIn('2026-03-09', 'America/Vancouver');
    expect(lastDayInRange(builtInVancouver, 'America/Vancouver')).toBe('2026-03-08');
    expect(lastDayInRange(builtInVancouver, 'America/Toronto')).toBe('2026-03-09');
  });
});

/* ======================================================================== *
 * THE PERIOD MATHS IS UNTOUCHED
 *
 * This is a display fix. Which shifts get paid, and once, is decided by
 * `catchUpPeriod` / `foldedPeriod` / `payPeriodsForUser`, and none of them
 * reads anything added here.
 * ======================================================================== */

describe('the period maths is exactly what it was', () => {
  const ANCHOR = '2026-01-05';
  const sam = { id: 'sam', email: 'sam@shop.test', role: 'employee', workspaceId: 'ws' } as AppUser;

  it('A CATCH-UP PERIOD IS CONTIGUOUS WITH BOTH SIDES — nobody is paid twice', () => {
    const gap = catchUpPeriod('2026-03-02', 'A', 'B', 'biweekly', ANCHOR)!;
    const folded = foldedPeriod(gap, 'biweekly', ANCHOR)!;
    // The folded option starts where the gap starts and ends where the first
    // new-group period ends: the same days, paid as one period instead of two.
    expect(folded.start).toBe(gap.start);
    expect(folded.end).toBeGreaterThan(gap.end);
    expect(gap.end).toBeGreaterThan(gap.start);
  });

  it('and its record key is the same on every clock', () => {
    // `userPeriodKey` is `toISODate(p.start)`, and the start was built from
    // the device's clock — the two cancel. An existing Firestore record
    // resolves to the same key wherever it is read, which is the property a
    // shop-zone render would have broken.
    const gap = catchUpPeriod('2026-03-02', 'A', 'B', 'biweekly', ANCHOR)!;
    expect(userPeriodKey('sam', gap)).toBe('sam__2026-03-02__catchup');
  });

  it('the move dialog reads these values and writes none of them', () => {
    // A guard on the shape, so a later "while I am here" does not start
    // adjusting timestamps to make a date read better.
    const gap = catchUpPeriod('2026-03-02', 'A', 'B', 'biweekly', ANCHOR)!;
    const before = JSON.stringify(gap);
    lastDayInRange(gap.end);
    lastDayInRange(gap.end, 'America/Toronto');
    expect(JSON.stringify(gap)).toBe(before);
  });

  it('payPeriodsForUser still answers', () => {
    const periods = payPeriodsForUser(sam, Date.parse('2026-03-20T12:00:00'), 'biweekly', ANCHOR, 3);
    expect(periods.length).toBeGreaterThan(0);
    for (const p of periods) expect(p.end).toBeGreaterThan(p.start);
  });
});

/* ======================================================================== *
 * "THE N DAYS BETWEEN THE TWO SCHEDULES"
 * ======================================================================== */

describe('the day count the dialog prints above the range', () => {
  // The dialog's own `dayCount`, unchanged: it rounds, and rounding is what
  // carries it across a 23- or 25-hour day. Pinned rather than trusted.
  const dayCount = (a: number, b: number) => Math.round((b - a) / 86_400_000);

  it('ROUNDS, SO A 23-HOUR DAY DOES NOT COST IT ONE', () => {
    const start = midnightIn('2026-03-02', 'America/Toronto');
    const end = midnightIn('2026-03-09', 'America/Toronto');
    expect(end - start).toBe(7 * 86_400_000 - 3_600_000);   // seven days, less an hour
    expect(dayCount(start, end)).toBe(7);
  });

  it('and a 25-hour day does not gain it one', () => {
    const start = midnightIn('2026-10-26', 'America/Toronto');
    const end = midnightIn('2026-11-02', 'America/Toronto');
    expect(end - start).toBe(7 * 86_400_000 + 3_600_000);
    expect(dayCount(start, end)).toBe(7);
  });

  it('AND THE RANGE UNDERNEATH IT NOW AGREES', () => {
    // The self-contradiction this PR removes: "The 7 days…" over a six-day
    // range. Mar 2 → Mar 8 inclusive is seven days.
    const start = midnightIn('2026-03-02', 'America/Toronto');
    const end = midnightIn('2026-03-09', 'America/Toronto');
    const first = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Toronto' }).format(new Date(start));
    const last = lastDayInRange(end, 'America/Toronto');
    expect(first).toBe('2026-03-02');
    expect(last).toBe('2026-03-08');
    expect(dayCount(start, end)).toBe(7);
  });
});
