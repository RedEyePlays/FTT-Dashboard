// @vitest-environment happy-dom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { printPayStub } from './payrollPrint';
import { TimeEntry, TimeBreak } from '../types';
import { shiftHours, totalShiftHours, paidBreakRuleNote, PaidBreakPolicy } from '../domain/timeclock';

/**
 * A PAY STUB THAT RECONCILES ON ITS OWN FACE.
 *
 * It printed date / in / out / hours and nothing else, so a shift punched
 * 11:09 AM to 7:18 PM showed 6.92 hours with nothing accounting for the
 * missing 1.23. Tolerable while the rule was "every break comes off" —
 * everyone knows their own lunch. Once the rule is "the first 30 minutes of
 * lunch are paid and the rest are not", the number genuinely is not derivable
 * from what is printed, and the person asking is right to ask.
 *
 * These tests do the subtraction the employee would do.
 */

let written = '';

beforeEach(() => {
  written = '';
  vi.spyOn(window, 'open').mockReturnValue({
    document: { write: (s: string) => { written += s; }, close: () => {} },
    focus: () => {}, print: () => {}, close: () => {},
  } as unknown as Window);
});
afterEach(() => vi.restoreAllMocks());

const DAY = Date.UTC(2026, 11, 7);
const at = (h: number, m = 0) => DAY + h * 3_600_000 + m * 60_000;
const NOW = at(23);

const brk = (p: Partial<TimeBreak> & { id: string }): TimeBreak =>
  ({ start: at(13), end: at(13, 30), reason: 'lunch', ...p });

/** The owner's real case: 11:09 AM → 7:18 PM, 8.15 gross. */
const realShift = (breaks: TimeBreak[] = []): TimeEntry =>
  ({ id: 's1', userId: 'u1', clockIn: at(11, 9), clockOut: at(19, 18), breaks });

const CAP30: PaidBreakPolicy = { reasons: ['lunch'], capMinutes: 30 };
const LUNCH_PAID: PaidBreakPolicy = { reasons: ['lunch'] };

/** Print one shift the way TimeClockView does, and give back the HTML. */
const stubFor = (e: TimeEntry, rule: PaidBreakPolicy | [] = []) => {
  const h = shiftHours(e, NOW, rule);
  const totals = totalShiftHours([e], NOW, rule);
  printPayStub('sanchit',
    { name: 'sanchit', hours: totals.worked, rate: 17, gross: Math.round(totals.worked * 17 * 100) / 100 },
    { label: 'Dec 7 – Dec 20' },
    [{
      date: '2026-12-07', in: '11:09 AM', out: '7:18 PM',
      hours: h.worked.toFixed(2),
      unpaidBreak: h.unpaidBreak >= 0.005 ? h.unpaidBreak.toFixed(2) : '',
    }],
    { breaks: { paidHours: totals.paidBreak, unpaidHours: totals.unpaidBreak, note: paidBreakRuleNote(rule) } });
  return written;
};

describe('a shift with NO break', () => {
  it('prints no break column at all — nothing to explain', () => {
    const html = stubFor(realShift(), CAP30);
    expect(html).toContain('8.15');
    expect(html).not.toContain('<th class="r">Break</th>');
    expect(html).not.toContain('Unpaid break deducted');
  });
});

describe('a FULLY PAID break', () => {
  it('shows nothing deducted, and says the paid time is already included', () => {
    const e = realShift([brk({ id: 'b1', start: at(13), end: at(13, 20) })]);
    const html = stubFor(e, CAP30);
    // 8.15 gross, nothing deducted, so hours are the full 8.15.
    expect(html).toContain('8.15');
    expect(html).toContain('Paid break (included above)');
    expect(html).toContain('<span>0.33</span>');          // 20 minutes paid
    expect(html).toContain('>Unpaid break deducted<');
    expect(html).toContain('<span>0.00</span>');
  });
});

describe('a CAPPED break — the case the stub could not explain', () => {
  const e = realShift([brk({ id: 'b1', start: at(13), end: at(14, 30) })]);

  it('IN − OUT − BREAK = HOURS, on the page', () => {
    const html = stubFor(e, CAP30);
    // 11:09 → 19:18 is 8.15 gross. A 90-minute lunch, 30 paid, so 1.00 off.
    const h = shiftHours(e, NOW, CAP30);
    expect(h.unpaidBreak).toBe(1);
    expect(Math.round(h.worked * 100) / 100).toBe(7.15);
    // The row carries all three, and the subtraction works.
    expect(html).toContain('<td>11:09 AM</td>');
    expect(html).toContain('<td>7:18 PM</td>');
    expect(html).toContain('<td class="r">1.00</td>');     // break deducted
    expect(html).toContain('<td class="r">7.15</td>');     // hours
    expect(html).toContain('In − Out − Break = Hours');
  });

  it('the period lines carry both figures, and the rule in words', () => {
    const html = stubFor(e, CAP30);
    expect(html).toContain('>Unpaid break deducted<');
    expect(html).toContain('>Paid break (included above)<');
    expect(html).toContain('up to 30 minutes per shift');
  });

  it('WITHOUT a cap the same shift prints the uncapped figures', () => {
    const html = stubFor(e, LUNCH_PAID);
    expect(html).toContain('<td class="r">8.15</td>');
    expect(html).toContain('no limit per shift');
    // Nothing deducted, so the break column is a zero rather than a lie.
    expect(html).not.toContain('<td class="r">1.00</td>');
  });

  it('and with NO paid reasons the whole lunch comes off, as it always did', () => {
    const html = stubFor(e, []);
    const h = shiftHours(e, NOW, []);
    expect(h.unpaidBreak).toBe(1.5);
    expect(html).toContain('<td class="r">1.50</td>');
    expect(html).toContain('<td class="r">6.65</td>');
    expect(html).toContain('Every break is deducted');
  });
});

describe('the stub is unchanged for a workspace with no paid breaks and no breaks punched', () => {
  it('no break column, no break lines, no note about caps', () => {
    printPayStub('sanchit', { name: 'sanchit', hours: 8.15, rate: 17, gross: 138.55 },
      { label: 'Dec 7 – Dec 20' },
      [{ date: '2026-12-07', in: '11:09 AM', out: '7:18 PM', hours: '8.15' }]);
    expect(written).not.toContain('Break');
    expect(written).not.toContain('break');
    expect(written).toContain('8.15');
    expect(written).toContain('Total Hours');
  });
});
