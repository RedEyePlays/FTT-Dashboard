// @vitest-environment happy-dom
import React from 'react';
import { describe, it, expect } from 'vitest';
import { createRoot } from 'react-dom/client';
import { act } from 'react';
import { TimeClockView } from './TimeClockView';
import { recentPayPeriods, workedHours, round2, ShiftEdit } from '../domain/timeclock';
import { toZonedInput, fromZonedInput } from '../domain/shopTime';
import { AppUser, TimeEntry } from '../types';

/**
 * THE PENCIL, AND WHO GETS IT.
 *
 * The arithmetic is domain/shiftEdit.test.ts; the server boundary is
 * rules-tests/timeEntries.rules.test.ts. This file is the screen: that the
 * control is where the mistake is noticed, that only an OWNER sees it, that
 * the boxes mean SHOP time with the device in another zone, and that a reason
 * is required before anything can be saved.
 *
 * THE PERIOD IS CHOSEN, NOT ASSUMED. A fixture anchored to "6 hours ago"
 * lands in the PREVIOUS pay period during the first hours of a period's first
 * day, which is how TimeClockView.store.test.tsx came to be red on main. So
 * the shift is placed inside the LAST COMPLETE period — always wholly in the
 * past — and the period picker is pointed at it.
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

const DEVICE_ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone;
/** A shop zone that definitely disagrees with whatever the runner is using. */
const SHOP_ZONE = DEVICE_ZONE === 'Asia/Dubai' ? 'America/Toronto' : 'Asia/Dubai';

const ANCHOR = '2024-01-01';
const WEEK = 7;
// Index 1 of the weekly list: the period that ended, so every instant in it is
// in the past whatever time the suite happens to run at.
const PERIODS = recentPayPeriods(Date.now(), 6, WEEK, ANCHOR);
const LAST = PERIODS[1];
const PERIOD_INDEX = 1;

const CLOCK_IN = LAST.start + 10 * 3_600_000;
const CLOCK_OUT = LAST.start + 16 * 3_600_000;

const owner: AppUser = { id: 'o1', email: 'owner@shop.test', role: 'owner', workspaceId: 'ws' };
const manager: AppUser = { id: 'm1', email: 'manager@shop.test', role: 'manager', workspaceId: 'ws' };
const staff: AppUser = { id: 'u3', email: 'sanchit@shop.test', role: 'employee', workspaceId: 'ws', hourlyRate: 17 };

const shift = (over: Partial<TimeEntry> = {}): TimeEntry => ({
  id: 's1', userId: 'u3', userEmail: staff.email, clockIn: CLOCK_IN, clockOut: CLOCK_OUT, breaks: [], ...over,
});

const noop = () => {};
const view = (entries: TimeEntry[], extra: Record<string, unknown> = {}) => (
  <TimeClockView
    me={owner} users={[owner, manager, staff]} entries={entries}
    payPeriods={[]} payPeriodApprovals={[]}
    payCycle="weekly" payAnchorISO={ANCHOR}
    canManagePayroll canMarkPaid
    onClockIn={noop} onClockOut={noop} onStartBreak={noop} onEndBreak={noop}
    onApprovePeriod={noop} onApproveAllPeriod={noop} onMarkPaid={noop} onUnmarkPaid={noop}
    onCorrectClockOut={noop}
    shopTimeZone={SHOP_ZONE}
    {...extra}
  />
);

/** React needs the native setter to see a programmatic input change. */
const setValue = (el: HTMLInputElement | HTMLSelectElement, v: string) => {
  const proto = el instanceof HTMLSelectElement ? window.HTMLSelectElement.prototype : window.HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')!.set!;
  act(() => {
    setter.call(el, v);
    el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
  });
};

const click = (el: Element) => act(() => { el.dispatchEvent(new MouseEvent('click', { bubbles: true })); });

/** Point the payroll picker at the fixture's period and expand Sanchit's row. */
function openSanchitsShifts(host: HTMLElement): void {
  const picker = host.querySelector('select') as HTMLSelectElement;
  setValue(picker, String(PERIOD_INDEX));
  const toggle = host.querySelector('button[aria-label="Show sanchit\'s shifts"]') as HTMLButtonElement;
  expect(toggle).toBeTruthy();
  click(toggle);
}

const pencils = (host: HTMLElement) => host.querySelectorAll('button[aria-label="Edit this shift"]');

/* ======================================================================== *
 * WHERE THE CONTROL IS, AND WHO HAS IT
 * ======================================================================== */

describe('the payroll breakdown offers an edit on every shift row', () => {
  it('renders a pencil on the shift row, for an owner with the permission', () => {
    const m = mount(view([shift()], { canEditShifts: true, onEditShift: noop }));
    try {
      // Before the row is expanded the breakdown is not on screen at all.
      expect(pencils(m.host).length).toBe(0);
      openSanchitsShifts(m.host);
      expect(pencils(m.host).length).toBeGreaterThanOrEqual(1);
    } finally { m.unmount(); }
  });

  it('WITHOUT the permission the column is not there at all — a manager\'s screen does not move', () => {
    const m = mount(view([shift()], { me: manager, canEditShifts: false }));
    try {
      openSanchitsShifts(m.host);
      expect(pencils(m.host).length).toBe(0);
    } finally { m.unmount(); }
  });

  it('the handler alone is not enough, and the flag alone is not enough', () => {
    const flagOnly = mount(view([shift()], { canEditShifts: true }));
    try {
      openSanchitsShifts(flagOnly.host);
      expect(pencils(flagOnly.host).length).toBe(0);
    } finally { flagOnly.unmount(); }

    const handlerOnly = mount(view([shift()], { onEditShift: noop }));
    try {
      openSanchitsShifts(handlerOnly.host);
      expect(pencils(handlerOnly.host).length).toBe(0);
    } finally { handlerOnly.unmount(); }
  });

  it('a staff member sees no payroll breakdown and no pencil', () => {
    // What App.tsx passes for an employee: no payroll.manage, so no
    // payroll.editShifts either, and nothing to edit on screen.
    const m = mount(view([shift()], {
      me: staff, users: [staff], canManagePayroll: false, canMarkPaid: false,
      canEditShifts: false, onEditShift: undefined,
    }));
    try {
      expect(pencils(m.host).length).toBe(0);
      expect(m.text()).not.toContain('Pay period summary');
    } finally { m.unmount(); }
  });
});

describe('Daily Hours keeps the manager\'s wrench and adds the owner\'s pencil', () => {
  // Daily Hours shows the shop's TODAY, so these use an open shift that
  // started two hours ago rather than the past-period fixture above.
  const openToday = (): TimeEntry => ({ id: 'open', userId: 'u3', userEmail: staff.email, clockIn: Date.now() - 2 * 3_600_000, breaks: [] });

  it('a manager gets the wrench and NOT the pencil — their screen is unchanged', () => {
    const m = mount(view([openToday()], { me: manager, canEditShifts: false }));
    try {
      expect(m.host.querySelectorAll('button[title="Fix clock-out"]').length).toBe(1);
      expect(pencils(m.host).length).toBe(0);
    } finally { m.unmount(); }
  });

  it('an owner gets both — the wrench is the one-field fast path', () => {
    const m = mount(view([openToday()], { canEditShifts: true, onEditShift: noop }));
    try {
      expect(m.host.querySelectorAll('button[title="Fix clock-out"]').length).toBe(1);
      expect(pencils(m.host).length).toBe(1);
    } finally { m.unmount(); }
  });

  it('the owner\'s pencil opens the FULL editor, with breaks and a required reason', () => {
    const m = mount(view([openToday()], { canEditShifts: true, onEditShift: noop }));
    try {
      click(pencils(m.host)[0]);
      expect(input(m.host, 'Clock in')).toBeTruthy();
      expect(input(m.host, 'Why this change')).toBeTruthy();
      expect(m.text()).toContain('+ Add a break');
      // An open shift may be edited and left open.
      expect(m.text()).toContain('Still on the clock');
      expect(input(m.host, 'Clock out').value).toBe('');
    } finally { m.unmount(); }
  });

  it('the manager\'s wrench still opens the clock-out-only fixer, unchanged', () => {
    const m = mount(view([openToday()], { me: manager, canEditShifts: false }));
    try {
      click(m.host.querySelector('button[title="Fix clock-out"]')!);
      expect(m.host.querySelectorAll('input[type="datetime-local"]').length).toBe(1);
      expect(m.text()).not.toContain('+ Add a break');
      expect(m.host.querySelector('input[aria-label="Why this change"]')).toBeNull();
    } finally { m.unmount(); }
  });
});

/* ======================================================================== *
 * THE EDITOR ITSELF
 * ======================================================================== */

function openEditor(entries: TimeEntry[], extra: Record<string, unknown> = {}) {
  const m = mount(view(entries, { canEditShifts: true, onEditShift: noop, ...extra }));
  openSanchitsShifts(m.host);
  click(pencils(m.host)[0]);
  return m;
}

const input = (host: HTMLElement, label: string) =>
  host.querySelector(`input[aria-label="${label}"]`) as HTMLInputElement;

describe('the editor speaks SHOP time, with the device in another zone', () => {
  it('names the shop\'s city and pre-fills shop wall-clock values', () => {
    const m = openEditor([shift()]);
    try {
      expect(m.text()).toMatch(/\(shop\) time/);
      expect(input(m.host, 'Clock in').value).toBe(toZonedInput(CLOCK_IN, SHOP_ZONE));
      expect(input(m.host, 'Clock out').value).toBe(toZonedInput(CLOCK_OUT, SHOP_ZONE));
      // And that is NOT the device's reading of the same instant.
      expect(input(m.host, 'Clock in').value).not.toBe(toZonedInput(CLOCK_IN, DEVICE_ZONE));
    } finally { m.unmount(); }
  });

  it('says what the typed clock-in is on THIS device, since the two differ', () => {
    const m = openEditor([shift()]);
    try {
      setValue(input(m.host, 'Clock in'), toZonedInput(CLOCK_IN + 7 * 60_000, SHOP_ZONE));
      expect(m.text()).toContain('on this device');
    } finally { m.unmount(); }
  });

  it('a typed clock-in is read back as the SHOP instant, not the device\'s', () => {
    let saved: { edit: ShiftEdit; note: string } | null = null;
    const m = openEditor([shift()], { onEditShift: (_id: string, edit: ShiftEdit, note: string) => { saved = { edit, note }; } });
    try {
      const typed = toZonedInput(CLOCK_IN + 7 * 60_000, SHOP_ZONE);
      setValue(input(m.host, 'Clock in'), typed);
      setValue(input(m.host, 'Why this change'), 'kiosk was early');
      click(m.host.querySelector('button[aria-label="Save shift changes"]')!);
      expect(saved!.edit.clockIn).toBe(fromZonedInput(typed, SHOP_ZONE));
      expect(saved!.edit.clockIn).not.toBe(fromZonedInput(typed, DEVICE_ZONE));
      expect(saved!.note).toBe('kiosk was early');
    } finally { m.unmount(); }
  });
});

describe('the editor previews the new hours beside the old', () => {
  it('shows both figures when the clock-in moves', () => {
    const m = openEditor([shift()]);
    try {
      const before = round2(workedHours(shift(), Date.now())).toFixed(2);
      expect(m.text()).toContain(before);
      setValue(input(m.host, 'Clock in'), toZonedInput(CLOCK_IN + 7 * 60_000, SHOP_ZONE));
      const after = round2(workedHours(shift({ clockIn: CLOCK_IN + 7 * 60_000 }), Date.now())).toFixed(2);
      expect(m.text()).toContain(`${before} → ${after}`);
    } finally { m.unmount(); }
  });

  it('a 30-minute unpaid lunch previews 0.50 h less; a PAID one previews no change', () => {
    const withLunch = shift({ breaks: [{ id: 'b1', start: CLOCK_IN + 3_600_000, end: CLOCK_IN + 5_400_000, reason: 'lunch' }] });
    const plain = round2(workedHours(shift(), Date.now()));

    const unpaid = mount(view([withLunch], { canEditShifts: true, onEditShift: noop }));
    try {
      openSanchitsShifts(unpaid.host);
      click(pencils(unpaid.host)[0]);
      // No paid-break reasons configured — the lunch is deducted.
      expect(unpaid.text()).toContain((plain - 0.5).toFixed(2));
    } finally { unpaid.unmount(); }

    const paid = mount(view([withLunch], { canEditShifts: true, onEditShift: noop, paidBreakRule: { reasons: ['lunch'] } }));
    try {
      openSanchitsShifts(paid.host);
      click(pencils(paid.host)[0]);
      expect(paid.text()).toContain(plain.toFixed(2));
      // The lunch row in the editor says it is paid, so the figure is explicable.
      expect(paid.text()).toContain('Lunch (paid)');
    } finally { paid.unmount(); }
  });
});

describe('nothing is saved without a reason, and nothing invalid is saved at all', () => {
  const saveButton = (host: HTMLElement) => host.querySelector('button[aria-label="Save shift changes"]') as HTMLButtonElement;

  it('Save is disabled until a reason is typed', () => {
    const m = openEditor([shift()]);
    try {
      setValue(input(m.host, 'Clock in'), toZonedInput(CLOCK_IN + 7 * 60_000, SHOP_ZONE));
      expect(saveButton(m.host).disabled).toBe(true);
      expect(m.text()).toContain('A reason is required.');
      setValue(input(m.host, 'Why this change'), 'kiosk was early');
      expect(saveButton(m.host).disabled).toBe(false);
    } finally { m.unmount(); }
  });

  it('Save is disabled when nothing changed, reason or not', () => {
    const m = openEditor([shift()]);
    try {
      setValue(input(m.host, 'Why this change'), 'just looking');
      expect(saveButton(m.host).disabled).toBe(true);
      expect(m.text()).toContain('Nothing changed yet.');
    } finally { m.unmount(); }
  });

  it('a clock-out before the clock-in is refused on screen, with the reason', () => {
    const m = openEditor([shift()]);
    try {
      setValue(input(m.host, 'Clock out'), toZonedInput(CLOCK_IN - 3_600_000, SHOP_ZONE));
      setValue(input(m.host, 'Why this change'), 'typo');
      expect(m.text()).toContain('Clock-out must be after clock-in.');
      expect(saveButton(m.host).disabled).toBe(true);
    } finally { m.unmount(); }
  });

  it('an overlap with the same person\'s other shift is refused', () => {
    const other = shift({ id: 's2', clockIn: CLOCK_OUT + 3_600_000, clockOut: CLOCK_OUT + 7_200_000 });
    const m = openEditor([shift(), other]);
    try {
      setValue(input(m.host, 'Clock out'), toZonedInput(CLOCK_OUT + 5_400_000, SHOP_ZONE));
      setValue(input(m.host, 'Why this change'), 'extend');
      expect(m.text()).toContain('overlap another shift');
      expect(saveButton(m.host).disabled).toBe(true);
    } finally { m.unmount(); }
  });

  it('a break can be added and removed', () => {
    let saved: ShiftEdit | null = null;
    const m = openEditor([shift()], { onEditShift: (_id: string, edit: ShiftEdit) => { saved = edit; } });
    try {
      const addButtons = [...m.host.querySelectorAll('button')].filter(b => b.textContent === '+ Add a break');
      expect(addButtons.length).toBe(1);
      click(addButtons[0]);
      // Pre-filled at the clock-in, so the new row is inside the shift.
      expect(input(m.host, 'Break start').value).toBe(toZonedInput(CLOCK_IN, SHOP_ZONE));
      setValue(input(m.host, 'Break end'), toZonedInput(CLOCK_IN + 1_800_000, SHOP_ZONE));
      setValue(input(m.host, 'Why this change'), 'forgot to punch lunch');
      click(m.host.querySelector('button[aria-label="Save shift changes"]')!);
      expect(saved!.breaks).toHaveLength(1);
      expect(saved!.breaks[0].end).toBe(fromZonedInput(toZonedInput(CLOCK_IN + 1_800_000, SHOP_ZONE), SHOP_ZONE));
    } finally { m.unmount(); }
  });

  it('removing the only break leaves none', () => {
    let saved: ShiftEdit | null = null;
    const withLunch = shift({ breaks: [{ id: 'b1', start: CLOCK_IN + 3_600_000, end: CLOCK_IN + 5_400_000, reason: 'lunch' }] });
    const m = openEditor([withLunch], { onEditShift: (_id: string, edit: ShiftEdit) => { saved = edit; } });
    try {
      click(m.host.querySelector('button[aria-label="Remove this break"]')!);
      setValue(input(m.host, 'Why this change'), 'punched by mistake');
      click(m.host.querySelector('button[aria-label="Save shift changes"]')!);
      expect(saved!.breaks).toEqual([]);
    } finally { m.unmount(); }
  });
});

/* ======================================================================== *
 * THE CORRECTED MARKER
 * ======================================================================== */

describe('an edited shift says so in the payroll breakdown', () => {
  it('shows the corrected marker, listing every correction in its tooltip', () => {
    const edited = shift({
      corrections: [
        // A legacy clock-out-only correction, kept readable with no migration.
        { correctedBy: 'm1', correctedByEmail: 'manager@shop.test', correctedAt: CLOCK_OUT, toClockOut: CLOCK_OUT },
        // And a shift edit.
        {
          correctedBy: 'o1', correctedByEmail: 'owner@shop.test', correctedAt: CLOCK_OUT, note: 'kiosk was early',
          changes: [{ field: 'clockIn', from: CLOCK_IN - 7 * 60_000, to: CLOCK_IN }],
        },
      ],
    });
    const m = mount(view([edited], { canEditShifts: true, onEditShift: noop }));
    try {
      openSanchitsShifts(m.host);
      const marker = [...m.host.querySelectorAll('span')].find(s => s.textContent === 'corrected' || s.textContent?.trim() === 'corrected');
      expect(marker).toBeTruthy();
      const tip = marker!.getAttribute('title') || '';
      expect(tip).toContain('Clock-out');
      expect(tip).toContain('Clock-in');
      expect(tip).toContain('manager@shop.test');
      expect(tip).toContain('kiosk was early');
    } finally { m.unmount(); }
  });

  it('an unedited shift shows no marker', () => {
    const m = mount(view([shift()], { canEditShifts: true, onEditShift: noop }));
    try {
      openSanchitsShifts(m.host);
      expect(m.text()).not.toContain('corrected');
    } finally { m.unmount(); }
  });
});
