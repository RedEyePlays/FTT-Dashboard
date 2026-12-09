// @vitest-environment happy-dom
import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { createRoot } from 'react-dom/client';
import { act } from 'react';
import { TimeClockView } from './TimeClockView';
import { recentPayPeriods } from '../domain/timeclock';
import { isoDateInZone, fromZonedInput } from '../domain/shopTime';
import { AppUser, TimeEntry } from '../types';

/**
 * WHAT THE SCREEN LOOKS LIKE TO A MANAGER NOW.
 *
 * `payroll.manage` left the manager role, so this screen has to DEGRADE, not
 * error: a manager who opens the time clock keeps the floor — their own
 * punches, who is in, who is on break, whose shift is still open — and gets
 * no rate, no gross, no pay-period review, no approve or mark-paid, and no
 * correction tool.
 *
 * The owner's view is asserted alongside each absence, because "the string is
 * not in the DOM" proves nothing if it was never rendered for anybody.
 */

/**
 * PINNED INSIDE THE WINDOW THAT USED TO BREAK THIS FILE.
 *
 * Thirty minutes after the DEVICE's own midnight, derived from the runner's
 * zone rather than written as a UTC time — this screen filters on the
 * device's date, so a hardcoded 00:30 UTC would land in the window for a CI
 * runner and nowhere near it for anybody working in Toronto. Only `Date` is
 * faked, so React's scheduler keeps real timers; set at module scope because
 * the constants below are evaluated at import. See `openShiftToday`.
 */
const PINNED_MS = (() => {
  const base = Date.parse('2026-12-09T12:00:00Z');
  const dayStart = fromZonedInput(`${isoDateInZone(base, undefined)}T00:00`, undefined);
  return dayStart + 30 * 60_000;
})();
vi.useFakeTimers({ toFake: ['Date'] });
vi.setSystemTime(new Date(PINNED_MS));

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

function mount(ui: React.ReactElement) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  act(() => { root.render(ui); });
  return {
    text: () => host.textContent || '',
    host,
    unmount: () => { act(() => root.unmount()); host.remove(); },
  };
}

const ANCHOR = '2024-01-01';
const PERIODS = recentPayPeriods(Date.now(), 6, 7, ANCHOR);
// A shift inside the last COMPLETE period: wholly in the past whatever hour
// the suite runs at (the trap TimeClockView.shiftEdit.test.tsx documents).
const CLOCK_IN = PERIODS[1].start + 10 * 3_600_000;
const CLOCK_OUT = PERIODS[1].start + 16 * 3_600_000;

const owner: AppUser = { id: 'o1', email: 'owner@shop.test', role: 'owner', workspaceId: 'ws' };
const manager: AppUser = { id: 'm1', email: 'manager@shop.test', role: 'manager', workspaceId: 'ws', hourlyRate: 24 };
const staff: AppUser = { id: 'u3', email: 'sanchit@shop.test', role: 'employee', workspaceId: 'ws', hourlyRate: 17 };

/**
 * AN OPEN SHIFT THAT IS GENUINELY ON TODAY, so the Daily-hours roster shows
 * it — which is what the "they keep the floor" test reads.
 *
 * THE SAME BUG AS TimeClockView.shiftEdit.test.tsx HAD, in the device's zone
 * instead of a shop's. This file sets no `shopTimeZone`, so Daily Hours
 * filters on the DEVICE's date, and `Date.now() - 2h` is not on the device's
 * today for the two hours after its midnight — 00:00–02:00 UTC on a UTC
 * runner, which is 7pm to 9pm Toronto. Two of these eight tests failed there,
 * found by pinning the clock while fixing the sibling rather than by waiting
 * for CI to go red in the evening.
 *
 * Clamped to the start of the day the screen will filter on, exactly as the
 * sibling's `openShiftToday` is clamped to the shop's. `undefined` is the
 * zone here on purpose: it is the device's, which is what this screen uses.
 */
const openShiftToday = (atMs: number = Date.now()): TimeEntry => {
  const dayStart = fromZonedInput(`${isoDateInZone(atMs, undefined)}T00:00`, undefined);
  return {
    id: 'open1', userId: staff.id, userEmail: staff.email,
    clockIn: Math.max(atMs - 2 * 3_600_000, dayStart),
    breaks: [],
  };
};
const todayShift: TimeEntry = openShiftToday();
const oldShift: TimeEntry = {
  id: 's1', userId: staff.id, userEmail: staff.email,
  clockIn: CLOCK_IN, clockOut: CLOCK_OUT, breaks: [],
};

const noop = () => {};

/**
 * The manager's props, EXACTLY as App.tsx builds them: canManagePayroll from
 * `allow('payroll.manage')` (false), canViewShiftRoster from the role (true),
 * and onCorrectClockOut / onEditShift simply NOT PASSED — the absent handler
 * is what hides the control, which is the degrade-don't-error shape.
 */
const asManager = (extra: Record<string, unknown> = {}) => (
  <TimeClockView
    me={manager} users={[owner, manager, staff]} entries={[todayShift, oldShift]}
    payPeriods={[]} payPeriodApprovals={[]}
    payCycle="weekly" payAnchorISO={ANCHOR}
    canManagePayroll={false} canViewShiftRoster canMarkPaid={false}
    onClockIn={noop} onClockOut={noop} onStartBreak={noop} onEndBreak={noop}
    onApprovePeriod={noop} onApproveAllPeriod={noop} onMarkPaid={noop} onUnmarkPaid={noop}
    {...extra}
  />
);

const asOwner = (extra: Record<string, unknown> = {}) => (
  <TimeClockView
    me={owner} users={[owner, manager, staff]} entries={[todayShift, oldShift]}
    payPeriods={[]} payPeriodApprovals={[]}
    payCycle="weekly" payAnchorISO={ANCHOR}
    canManagePayroll canViewShiftRoster canMarkPaid
    onClockIn={noop} onClockOut={noop} onStartBreak={noop} onEndBreak={noop}
    onApprovePeriod={noop} onApproveAllPeriod={noop} onMarkPaid={noop} onUnmarkPaid={noop}
    onCorrectClockOut={noop}
    {...extra}
  />
);

const titles = (host: HTMLElement) =>
  [...host.querySelectorAll('[title]')].map(el => el.getAttribute('title') || '');

describe('a manager opens the time clock and nothing breaks', () => {
  it('it RENDERS — no throw, no blank screen', () => {
    const v = mount(asManager());
    expect(v.text().length).toBeGreaterThan(0);
    expect(v.text()).toContain('Daily hours');
    v.unmount();
  });

  it('they still punch their own shift', () => {
    const v = mount(asManager());
    // The personal card: the clock-in control and their own totals.
    expect(v.text()).toContain('Clock In');
    expect(v.text()).toContain('Today');
    expect(v.text()).toContain('This week');
    v.unmount();
  });

  it('AND THEY KEEP THE FLOOR — who is in right now', () => {
    const v = mount(asManager());
    // The roster names the person whose shift is open, which is the whole of
    // what a manager runs the shop on.
    expect(v.text()).toContain('sanchit');
    v.unmount();
  });
});

describe('…but the pay side of the screen is simply not there', () => {
  it('no pay-period review, and the owner has one', () => {
    const m = mount(asManager());
    // The review table's own columns and its standing caveat line.
    expect(m.text()).not.toContain('Gross pay is hours × rate');
    expect(m.text()).not.toContain('Approve all');
    m.unmount();

    const o = mount(asOwner());
    expect(o.text()).toContain('Gross pay is hours × rate');
    o.unmount();
  });

  it('no rate and no gross figure anywhere on it', () => {
    const m = mount(asManager());
    // 17/hr × anything, and the rate itself: neither reaches the DOM. $ is
    // checked bluntly on purpose — this screen shows no money to a manager.
    expect(m.text()).not.toContain('$');
    expect(m.text()).not.toContain('17.00');
    expect(m.text()).not.toContain('24.00');
    m.unmount();

    const o = mount(asOwner());
    expect(o.text()).toContain('$');
    o.unmount();
  });

  it('NO CORRECTION TOOL — the wrench is gone with its handler', () => {
    const m = mount(asManager());
    expect(titles(m.host)).not.toContain('Fix clock-out');
    expect(titles(m.host)).not.toContain('Correct this clock-out');
    m.unmount();

    // The owner, same screen, same fixture: the control exists and it is the
    // handler's presence that decides.
    const o = mount(asOwner());
    expect(titles(o.host).some(t => t === 'Fix clock-out' || t === 'Correct this clock-out')).toBe(true);
    o.unmount();
  });

  it('and no shift pencil either — payroll.editShifts was never theirs', () => {
    const m = mount(asManager());
    expect(titles(m.host)).not.toContain('Edit this shift');
    m.unmount();

    const o = mount(asOwner({ canEditShifts: true, onEditShift: noop }));
    expect(titles(o.host)).toContain('Edit this shift');
    o.unmount();
  });

  it('a manager is not even offered the controls when the handlers DO arrive', () => {
    // Belt and braces: if a future call site passes the handlers to a
    // manager by mistake, the pay review still does not render, because its
    // gate is canManagePayroll and not the props.
    const m = mount(asManager({ onCorrectClockOut: noop, canEditShifts: true, onEditShift: noop }));
    expect(m.text()).not.toContain('Gross pay is hours × rate');
    expect(m.text()).not.toContain('Approve all');
    m.unmount();
  });
});

/* ======================================================================== *
 * THE ROSTER FIXTURE MEANS "TODAY" AT EVERY HOUR
 *
 * The file already runs pinned inside the window that used to break it. This
 * block proves the fixture itself is hour-independent, so a reintroduction
 * fails on every run rather than for two hours a day — the same guard the
 * sibling TimeClockView.shiftEdit.test.tsx carries, for the same reason.
 * ======================================================================== */

describe('the roster fixture lands on today at any hour', () => {
  const dayStartOf = (ms: number) => fromZonedInput(`${isoDateInZone(ms, undefined)}T00:00`, undefined);
  const midnight = dayStartOf(PINNED_MS);
  const INSTANTS: [string, number][] = [
    ['the device’s midnight exactly', midnight],
    ['a minute past midnight', midnight + 60_000],
    ['30 minutes past — the pinned instant', midnight + 30 * 60_000],
    ['1h59 past — the last minute that used to fail', midnight + 119 * 60_000],
    ['2h01 past — the first that used to pass', midnight + 121 * 60_000],
    ['midday', midnight + 12 * 3_600_000],
    ['a minute before the next midnight', midnight + 24 * 3_600_000 - 60_000],
  ];

  for (const [label, ms] of INSTANTS) {
    it(`a manager still sees who is in at ${label}`, () => {
      vi.setSystemTime(new Date(ms));
      try {
        const entry = openShiftToday(ms);
        // The fixture's own claim first, so a failure says which half is wrong.
        expect(isoDateInZone(entry.clockIn, undefined)).toBe(isoDateInZone(ms, undefined));
        expect(entry.clockIn).toBeLessThanOrEqual(ms);
        const v = mount(asManager({ entries: [entry, oldShift] }));
        try {
          expect(v.text()).toContain('Daily hours');
          // THE FLOOR: the person whose shift is open is named.
          expect(v.text()).toContain('sanchit');
        } finally { v.unmount(); }
      } finally { vi.setSystemTime(new Date(PINNED_MS)); }
    });
  }

  it('AND THE OLD FIXTURE WOULD HAVE MISSED THE DAY — the bug, pinned', () => {
    const old = (ms: number) => ms - 2 * 3_600_000;
    expect(isoDateInZone(old(midnight + 30 * 60_000), undefined))
      .not.toBe(isoDateInZone(midnight + 30 * 60_000, undefined));
    expect(isoDateInZone(old(midnight + 12 * 3_600_000), undefined))
      .toBe(isoDateInZone(midnight + 12 * 3_600_000, undefined));
  });
});
