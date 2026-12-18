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
      paidBreak: h.paidBreak >= 0.005 ? h.paidBreak.toFixed(2) : '',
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

  it('AND THE COLUMN SAYS A BREAK WAS TAKEN, which it used to deny', () => {
    // The bug: nothing was docked, so the cell printed "—" and the stub read
    // as though the employee had worked eight hours straight. On a real stub
    // a 12-minute and a 29-minute lunch both printed that dash.
    const html = stubFor(realShift([brk({ id: 'b1', start: at(13), end: at(13, 20) })]), CAP30);
    expect(html).toContain('<td class="r">0.33</td>');
    expect(html).not.toContain('<td class="r">—</td>');
    // Nothing was deducted, so there is nothing in brackets to deduct.
    expect(html).not.toContain('unpaid)');
  });

  it('a short lunch is a figure, not a dash', () => {
    for (const [minutes, shown] of [[12, '0.20'], [29, '0.48']] as const) {
      written = '';
      const html = stubFor(realShift([brk({ id: 'b1', start: at(13), end: at(13, minutes) })]), CAP30);
      expect(html).toContain(`<td class="r">${shown}</td>`);
      expect(html).toContain('<td class="r">8.15</td>');   // and nothing came off
    }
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
    expect(html).toContain('<td class="r">1.50 (1.00 unpaid)</td>');
    expect(html).toContain('<td class="r">7.15</td>');     // hours
    expect(html).toContain('In − Out − unpaid break = Hours');
  });

  it('THE TOTAL COMES FIRST AND THE DEDUCTION IS BESIDE IT', () => {
    // 90 minutes taken, 30 of them paid: the stub is a record of the break
    // TAKEN, and payroll still needs the part that came off.
    const html = stubFor(e, CAP30);
    expect(html).toMatch(/<td class="r">1\.50 \(1\.00 unpaid\)<\/td>/);
    // Not the other way round, and not the deduction alone.
    expect(html).not.toContain('1.00 (1.50');
    expect(html).not.toContain('<td class="r">1.00</td>');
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
    // TOTAL EQUALS UNPAID, so there is no bracket: "1.50 (1.50 unpaid)"
    // says the same thing twice on a stub 380px wide.
    expect(html).not.toContain('unpaid)');
  });

  it('a break on an unpaid REASON is the same — all of it, said once', () => {
    const errand = realShift([brk({ id: 'b1', reason: 'personal', start: at(13), end: at(13, 45) })]);
    const html = stubFor(errand, CAP30);          // only 'lunch' is paid
    expect(html).toContain('<td class="r">0.75</td>');
    expect(html).not.toContain('unpaid)');
  });
});

describe('a small paid break alongside an unpaid one', () => {
  it('BOTH FIGURES SHOW, however small the paid part', () => {
    // A 12-minute lunch inside the cap and a 15-minute personal break that
    // is not. Nothing about "small" makes the paid part not worth printing:
    // the employee took 27 minutes and 15 of them came off.
    printPayStub('sanchit', { name: 'sanchit', hours: 7.90, rate: 17, gross: 134.30 },
      { label: 'Dec 7 – Dec 20' },
      [{ date: '2026-12-07', in: '11:09 AM', out: '7:18 PM', hours: '7.90', paidBreak: '0.20', unpaidBreak: '0.25' }],
      { breaks: { paidHours: 0.20, unpaidHours: 0.25 } });
    expect(written).toContain('<td class="r">0.45 (0.25 unpaid)</td>');
  });
});

describe('a figure the stub cannot read', () => {
  it('NEVER PRINTS NaN OR Infinity ON A PAY STUB', () => {
    // `PayStubShift` is a public interface and these are free text. A stub
    // that says "NaN" where the break should be is worse than one that says
    // nothing, and "Infinity" hours of lunch is not a figure to hand an
    // employee either.
    for (const bad of ['', '  ', 'n/a', 'NaN', 'Infinity', '-Infinity']) {
      written = '';
      printPayStub('sanchit', { name: 'sanchit', hours: 8.15, rate: 17, gross: 138.55 },
        { label: 'Dec 7 – Dec 20' },
        [{ date: '2026-12-07', in: '11:09 AM', out: '7:18 PM', hours: '8.15', paidBreak: bad, unpaidBreak: '1.00' }]);
      expect(written).not.toContain('NaN');
      expect(written).not.toContain('Infinity');
      // The figure it CAN read still prints, on its own.
      expect(written).toContain('<td class="r">1.00</td>');
    }
  });
});

describe('a caller that passes shifts but no period totals', () => {
  it('STILL GETS THE COLUMN when the only break was a paid one', () => {
    // `anyBreak` asks the shifts themselves as well as the period totals.
    // Without the per-shift half, a stub built from rows alone would hide
    // the column precisely when every break was paid — the case this whole
    // change is about.
    printPayStub('sanchit', { name: 'sanchit', hours: 8.15, rate: 17, gross: 138.55 },
      { label: 'Dec 7 – Dec 20' },
      [{ date: '2026-12-07', in: '11:09 AM', out: '7:18 PM', hours: '8.15', paidBreak: '0.33' }]);
    expect(written).toContain('<th class="r">Break</th>');
    expect(written).toContain('<td class="r">0.33</td>');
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

describe('a real ten-shift period, mixed', () => {
  /** The rows TimeClockView builds, for a fortnight that has one of everything. */
  const shifts = [
    { date: '2026-12-07', in: '11:09 AM', out: '7:18 PM', hours: '7.15', paidBreak: '0.50', unpaidBreak: '1.00' },
    { date: '2026-12-08', in: '10:00 AM', out: '6:30 PM', hours: '8.50', paidBreak: '0.20', unpaidBreak: '' },
    { date: '2026-12-09', in: '12:15 PM', out: '10:45 PM', hours: '9.77', paidBreak: '0.50', unpaidBreak: '0.73' },
    { date: '2026-12-10', in: '11:30 AM', out: '8:00 PM', hours: '8.50', paidBreak: '', unpaidBreak: '' },
    { date: '2026-12-11', in: '10:45 AM', out: '7:15 PM', hours: '7.75', paidBreak: '', unpaidBreak: '0.75' },
    { date: '2026-12-12', in: '11:00 AM', out: '11:30 PM', hours: '11.50', paidBreak: '0.50', unpaidBreak: '1.00' },
    { date: '2026-12-14', in: '12:00 PM', out: '10:12 PM', hours: '9.70', paidBreak: '0.50', unpaidBreak: '0.52' },
    { date: '2026-12-15', in: '11:09 AM', out: '7:18 PM', hours: '8.15', paidBreak: '0.29', unpaidBreak: '' },
    { date: '2026-12-16', in: '10:30 AM', out: '9:45 PM', hours: '10.25', paidBreak: '0.50', unpaidBreak: '1.00' },
    { date: '2026-12-17', in: '11:15 AM', out: '8:30 PM', hours: '8.75', paidBreak: '0.50', unpaidBreak: '0.50' },
  ];
  const period = () => {
    // Reset first: `written` accumulates, and a test that prints twice would
    // otherwise read every row of the period twice over.
    written = '';
    printPayStub('sanchit', { name: 'sanchit', hours: 90.02, rate: 17, gross: 1530.34 },
      { label: 'Dec 7 – Dec 20' }, shifts,
      { storeName: 'FlipThatTech', breaks: { paidHours: 3.99, unpaidHours: 5.50 } });
    return written;
  };
  const cells = (html: string) =>
    [...html.matchAll(/<td class="r">([^<]*)<\/td>/g)].map(m => m[1]).filter((_, i) => i % 2 === 0);

  it('EVERY ROW SAYS WHAT WAS TAKEN', () => {
    expect(cells(period())).toEqual([
      '1.50 (1.00 unpaid)',   // 90 min, 30 paid
      '0.20',                 // 12 min, all paid — used to be a dash
      '1.23 (0.73 unpaid)',   // the 74-minute lunch from the real stub
      '—',                    // no break punched at all
      '0.75',                 // all unpaid, said once
      '1.50 (1.00 unpaid)',
      '1.02 (0.52 unpaid)',
      '0.29',                 // 29 min, inside the cap — used to be a dash
      '1.50 (1.00 unpaid)',
      '1.00 (0.50 unpaid)',
    ]);
  });

  it('A SHIFT WITH NO BREAK IS STILL A DASH', () => {
    // Shown only where it is true. A dash on a shift that HAD a break is the
    // bug; a dash on one that did not is the fact.
    expect(period()).toContain('<td class="r">—</td>');
    expect(cells(period()).filter(c => c === '—')).toHaveLength(1);
  });

  it('THE CELL STAYS INSIDE THE 380px COLUMN', () => {
    // Measured, not guessed: a ten-shift period of the widest rows the
    // format can produce wants 327px of the 380 available in Chromium and
    // does not wrap until 326. This is the guard on that measurement — a
    // longer suffix, or a third figure in the cell, breaks the table.
    for (const c of cells(period())) expect(c.length).toBeLessThanOrEqual(20);
  });

  it('THE FOOTER NO LONGER CLAIMS In − Out − Break = Hours', () => {
    // It stopped being true the moment Break became the total.
    const html = period();
    expect(html).toContain('Break = total break taken; only the unpaid part is deducted.');
    expect(html).toContain('In − Out − unpaid break = Hours.');
    expect(html).not.toContain('In − Out − Break = Hours');
    expect(html).not.toContain('Break = unpaid break hours deducted');
  });

  it('AND THE MONEY IS UNTOUCHED', () => {
    // Presentation only. The hours column, the period totals and the pay are
    // the same strings they were before the Break column changed.
    const html = period();
    expect(html).toContain('<td class="r">7.15</td>');
    expect(html).toContain('<td class="r">11.50</td>');
    expect(html).toContain('>Total Hours</span><span>90.02<');
    expect(html).toContain('>Gross Pay</span><span>$1530.34<');
    expect(html).toContain('>Unpaid break deducted</span><span>5.50<');
    expect(html).toContain('>Paid break (included above)</span><span>3.99<');
  });
});
