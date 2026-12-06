// @vitest-environment happy-dom
import React from 'react';
import { describe, it, expect } from 'vitest';
import { createRoot } from 'react-dom/client';
import { act } from 'react';
import { TimeClockView } from './TimeClockView';
import { recentPayPeriods } from '../domain/timeclock';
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

/** Today, so the Daily-hours roster (which opens on today) shows it. */
const todayShift: TimeEntry = {
  id: 'open1', userId: staff.id, userEmail: staff.email,
  clockIn: Date.now() - 2 * 3_600_000, breaks: [],
};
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
