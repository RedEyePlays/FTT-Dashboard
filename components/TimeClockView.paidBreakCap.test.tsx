// @vitest-environment happy-dom
import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { createRoot } from 'react-dom/client';
import { act } from 'react';
import { TimeClockView } from './TimeClockView';
import { AppUser, TimeEntry, TimeBreak } from '../types';
import { recentPayPeriods, PaidBreakPolicy } from '../domain/timeclock';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * WHAT THE SCREENS SAY ONCE PAID BREAK TIME IS CAPPED.
 *
 * The arithmetic is domain/paidBreakCap.test.ts. This is the half the brief
 * singles out: a 90-minute lunch tagged plainly "(paid)" when 60 minutes of it
 * was deducted is the screen that starts an argument on payday, and the
 * employee is right to start it — the label would be contradicting the hours
 * printed beside it.
 */

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const ANCHOR = '2024-01-01';
const WEEK = 7;
/** The last COMPLETE weekly period, so every instant in it is in the past. */
const LAST = recentPayPeriods(Date.now(), 6, WEEK, ANCHOR)[1];
const PERIOD_INDEX = 1;
const at = (h: number, m = 0) => LAST.start + h * 3_600_000 + m * 60_000;

const owner: AppUser = { id: 'o1', email: 'owner@shop.test', role: 'owner', workspaceId: 'ws' };
const sam: AppUser = { id: 'u3', email: 'sanchit@shop.test', role: 'employee', workspaceId: 'ws', hourlyRate: 17 };

const brk = (p: Partial<TimeBreak> & { id: string }): TimeBreak =>
  ({ start: at(13), end: at(13, 30), reason: 'lunch', ...p });

/** 9:00 → 17:00 inside the chosen period. */
const shift = (breaks: TimeBreak[] = []): TimeEntry =>
  ({ id: 's1', userId: 'u3', userEmail: sam.email, clockIn: at(9), clockOut: at(17), breaks });

const CAP30: PaidBreakPolicy = { reasons: ['lunch'], capMinutes: 30 };
const LUNCH_PAID: PaidBreakPolicy = { reasons: ['lunch'] };

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

const noop = () => {};

function mount(entries: TimeEntry[], extra: Record<string, unknown> = {}) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => {
    root.render(
      <TimeClockView
        me={owner} users={[owner, sam]} entries={entries}
        payPeriods={[]} payPeriodApprovals={[]}
        payCycle="weekly" payAnchorISO={ANCHOR}
        canManagePayroll canMarkPaid
        onClockIn={noop} onClockOut={noop} onStartBreak={noop} onEndBreak={noop}
        onApprovePeriod={noop} onApproveAllPeriod={noop} onMarkPaid={noop} onUnmarkPaid={noop}
        onCorrectClockOut={noop}
        {...extra}
      />,
    );
  });
  return { host, text: () => host.textContent || '' };
}

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

const click = (el: Element) => act(() => { el.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
const setValue = (el: HTMLSelectElement, v: string) => {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value')!.set!;
  act(() => { setter.call(el, v); el.dispatchEvent(new Event('change', { bubbles: true })); });
};

/** Point the payroll picker at the fixture's period and expand Sanchit's row. */
function openShifts(h: HTMLElement) {
  setValue(h.querySelector('select') as HTMLSelectElement, String(PERIOD_INDEX));
  const toggle = h.querySelector('button[aria-label="Show sanchit\'s shifts"]') as HTMLButtonElement;
  expect(toggle).toBeTruthy();
  click(toggle);
}

/** The break cell's spans for the one shift row. */
const breakSpans = (h: HTMLElement) => [...h.querySelectorAll('td span')]
  .filter(s => /Lunch|Personal|Bank|Other|Break/.test(s.textContent || ''))
  .map(s => ({ text: (s.textContent || '').trim(), title: s.getAttribute('title') }));

describe('a capped break is not labelled simply "paid"', () => {
  it('A 90-MINUTE LUNCH UNDER A 30-MINUTE CAP says how much was paid', () => {
    const v = mount([shift([brk({ id: 'b1', start: at(12), end: at(13, 30) })])], { paidBreakRule: CAP30 });
    openShifts(v.host);
    const spans = breakSpans(v.host);
    expect(spans.some(s => s.text === 'Lunch (30m paid)')).toBe(true);
    // Never the bare claim.
    expect(spans.some(s => s.text === 'Lunch (paid)')).toBe(false);
    // And the tooltip does the arithmetic for the person asking.
    const capped = spans.find(s => s.text === 'Lunch (30m paid)')!;
    expect(capped.title).toContain('30 of 90 minutes are paid');
    expect(capped.title).toContain('30 minutes');
    // The hours cell shows the capped figure.
    expect(v.text()).toContain('7.00');
  });

  it('a short lunch inside the cap still reads "(paid)"', () => {
    const v = mount([shift([brk({ id: 'b1', start: at(12), end: at(12, 20) })])], { paidBreakRule: CAP30 });
    openShifts(v.host);
    expect(breakSpans(v.host).some(s => s.text === 'Lunch (paid)')).toBe(true);
    expect(v.text()).toContain('8.00');
  });

  it('a second break past the cap says it is not paid, and why', () => {
    const v = mount([shift([
      brk({ id: 'b1', start: at(11), end: at(11, 30) }),
      brk({ id: 'b2', start: at(15), end: at(15, 20) }),
    ])], { paidBreakRule: CAP30 });
    openShifts(v.host);
    const spans = breakSpans(v.host);
    expect(spans.map(s => s.text)).toEqual(['Lunch (paid)', 'Lunch (not paid — cap)']);
    expect(spans[1].title).toContain('already used');
  });

  it('WITHOUT A CAP the labels are exactly what they were', () => {
    const v = mount([shift([brk({ id: 'b1', start: at(12), end: at(13, 30) })])], { paidBreakRule: LUNCH_PAID });
    openShifts(v.host);
    expect(breakSpans(v.host).map(s => s.text)).toEqual(['Lunch (paid)']);
    expect(v.text()).toContain('8.00');
  });

  it('an unpaid reason reads as it always did — no suffix', () => {
    const v = mount([shift([brk({ id: 'b1', start: at(12), end: at(12, 30), reason: 'personal' })])], { paidBreakRule: CAP30 });
    openShifts(v.host);
    expect(breakSpans(v.host).map(s => s.text)).toEqual(['Personal']);
  });
});

describe('the owner-facing explainer mentions the cap', () => {
  it('names the limit when one is set', () => {
    const v = mount([shift([brk({ id: 'b1', start: at(12), end: at(13, 30) })])], { paidBreakRule: CAP30 });
    setValue(v.host.querySelector('select') as HTMLSelectElement, String(PERIOD_INDEX));
    expect(v.text()).toContain('up to 30 minutes per shift');
    expect(v.text()).toContain('beyond that is unpaid');
  });

  it('says there is no limit when there is none', () => {
    const v = mount([shift([brk({ id: 'b1', start: at(12), end: at(13, 30) })])], { paidBreakRule: LUNCH_PAID });
    setValue(v.host.querySelector('select') as HTMLSelectElement, String(PERIOD_INDEX));
    expect(v.text()).toContain('no limit per shift');
  });
});

describe('a shift edit previews the CAPPED hours', () => {
  it('the before/after figures both honour the cap', () => {
    // Otherwise the preview lies about what the edit is worth: without the cap
    // this shift reads 8.00 either side of a change that is really 7.00.
    const v = mount([shift([brk({ id: 'b1', start: at(12), end: at(13, 30) })])], {
      paidBreakRule: CAP30, canEditShifts: true, onEditShift: noop,
    });
    openShifts(v.host);
    click(v.host.querySelector('button[aria-label="Edit this shift"]')!);
    expect(v.text()).toContain('Hours: 7.00');
    expect(v.text()).not.toContain('Hours: 8.00');
  });

  it('and the preview moves with an edit, still capped', () => {
    const v = mount([shift([brk({ id: 'b1', start: at(12), end: at(13, 30) })])], {
      paidBreakRule: CAP30, canEditShifts: true, onEditShift: noop,
    });
    openShifts(v.host);
    click(v.host.querySelector('button[aria-label="Edit this shift"]')!);
    const clockIn = v.host.querySelector('input[aria-label="Clock in"]') as HTMLInputElement;
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!;
    // Move the clock-in an hour later: 7.00 → 6.00, cap still applied.
    act(() => {
      setter.call(clockIn, clockIn.value.replace(/T\d\d:/, (m: string) => `T${String(Number(m.slice(1, 3)) + 1).padStart(2, '0')}:`));
      clockIn.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(v.text()).toContain('7.00 → 6.00');
  });
});

describe('the payroll CSV carries the same break figures as the stub', () => {
  it('paid and unpaid break hours per employee', () => {
    const captured: { name: string; text: string }[] = [];
    const blobs = new Map<string, string>();
    const realBlob = globalThis.Blob;
    (globalThis as any).Blob = class extends realBlob {
      __text: string;
      constructor(parts: any[], opts?: BlobPropertyBag) { super(parts, opts); this.__text = parts.join(''); }
    };
    vi.spyOn(URL, 'createObjectURL').mockImplementation((b: Blob) => {
      const u = `blob:${blobs.size}`; blobs.set(u, (b as any).__text); return u;
    });
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      captured.push({ name: this.download, text: blobs.get(this.href) || '' });
    });

    const v = mount([shift([brk({ id: 'b1', start: at(12), end: at(13, 30) })])], { paidBreakRule: CAP30 });
    setValue(v.host.querySelector('select') as HTMLSelectElement, String(PERIOD_INDEX));
    click(v.host.querySelector('button[title="Export CSV"]')!);

    expect(captured).toHaveLength(1);
    const [header, ...rows] = captured[0].text.split('\n').filter(Boolean);
    expect(header).toContain('paidBreakHours');
    expect(header).toContain('unpaidBreakHours');
    const sanchit = rows.find(r => r.includes('sanchit'))!;
    // 7.00 hours, 0.50 paid break inside it, 1.00 deducted — the same three
    // figures the stub prints, so the export answers the same question.
    expect(sanchit).toContain('7.00');
    expect(sanchit).toContain('0.50');
    expect(sanchit).toContain('1.00');
    (globalThis as any).Blob = realBlob;
  });
});

describe('the printed stub says what break was TAKEN', () => {
  /** Click the printer button for sanchit and give back the stub's HTML. */
  const printStub = (entries: TimeEntry[], rule: PaidBreakPolicy | [] = CAP30) => {
    let written = '';
    vi.spyOn(window, 'open').mockReturnValue({
      document: { write: (x: string) => { written += x; }, close: () => {} },
      focus: () => {}, print: () => {}, close: () => {},
    } as unknown as Window);
    const v = mount(entries, { paidBreakRule: rule });
    setValue(v.host.querySelector('select') as HTMLSelectElement, String(PERIOD_INDEX));
    click(v.host.querySelector('button[title="Print pay stub"]')!);
    return written;
  };

  it('A FULLY PAID LUNCH IS A FIGURE, NOT A DASH', () => {
    // The bug, end to end from the button the owner actually presses:
    // nothing was docked, so the stub printed "—" and read as though no
    // break had been taken at all.
    const html = printStub([shift([brk({ id: 'b1', start: at(12), end: at(12, 20) })])]);
    expect(html).toContain('<td class="r">0.33</td>');
    expect(html).not.toContain('<td class="r">—</td>');
    expect(html).toContain('<td class="r">8.00</td>');     // nothing came off
  });

  it('and a capped one shows the total with the deduction beside it', () => {
    // 90 minutes taken, 30 paid: 1.50 total, 1.00 off, 7.00 left of 8.
    const html = printStub([shift([brk({ id: 'b1', start: at(12), end: at(13, 30) })])]);
    expect(html).toContain('<td class="r">1.50 (1.00 unpaid)</td>');
    expect(html).toContain('<td class="r">7.00</td>');
    expect(html).toContain('In − Out − unpaid break = Hours.');
  });

  it('A SHIFT WITH NO BREAK PRINTS NO BREAK COLUMN AT ALL', () => {
    // Both figures are empty strings, not "0.00" — the threshold is what
    // keeps them empty, and `anyBreak` reads them as text. A zero written
    // out would put an all-dashes column on every stub in a shop that never
    // punches breaks.
    const html = printStub([shift()], LUNCH_PAID);
    expect(html).toContain('8.00');
    expect(html).not.toContain('<th class="r">Break</th>');
    expect(html).not.toContain('unpaid)');
  });
});

/* ======================================================================== *
 * THE KIOSK
 * ======================================================================== */

/**
 * THE KIOSK'S "paid" LABEL.
 *
 * The break picker sits behind a real PIN check (a hash comparison), so it is
 * not reachable from a test without the PIN. What is worth pinning is that the
 * label is BUILT FROM the domain helpers rather than from the reason list
 * alone — the same structural check MobileCheckout's taxable box carries, and
 * for the same reason: the wording itself is asserted in
 * domain/paidBreakCap.test.ts.
 */
describe('the kiosk does not promise more than the shop pays', () => {
  const src = readFileSync(join(__dirname, 'KioskPunchView.tsx'), 'utf8');

  it('reads the cap, and says how much of a break is paid when one is set', () => {
    expect(src).toContain('paidBreakCapOf(paidBreakRule) > 0');
    expect(src).toContain('capLabel(paidBreakCapOf(paidBreakRule))');
    expect(src).toContain('paid · first');
  });

  it('decides paid-ness from the REASONS, not from the whole policy object', () => {
    // `paidBreakRule.includes(...)` would be a type error now, but the shape
    // this must keep is the explicit one.
    expect(src).toContain('paidBreakReasonsOf(paidBreakRule).includes(r.id)');
  });

  it('no bare "paid" label is left that ignores the cap', () => {
    const stripped = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    expect(stripped).not.toMatch(/>paid<\/span>/);
  });
});
