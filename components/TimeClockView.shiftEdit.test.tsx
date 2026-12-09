// @vitest-environment happy-dom
import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { createRoot } from 'react-dom/client';
import { act } from 'react';
import { TimeClockView } from './TimeClockView';
import { recentPayPeriods, workedHours, round2, ShiftEdit } from '../domain/timeclock';
import { toZonedInput, fromZonedInput, isoDateInZone, deviceDiffersFromShop } from '../domain/shopTime';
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
 *
 * THEN IT HAPPENED AGAIN, IN THE OTHER DIMENSION. `openToday()` was
 * `Date.now() - 2h`, and Daily Hours filters on the SHOP's date. With the
 * shop in Dubai (UTC+4, see SHOP_ZONE) the shop's date rolls over at 20:00
 * UTC, so between 20:00 and 22:00 UTC — 3pm to 5pm Toronto — the shop's
 * "today" was already tomorrow while a shift from two hours ago was still on
 * yesterday. No row rendered, so no wrench, so four tests failed and passed
 * again on a rerun. It broke two merges in two days and both were false
 * alarms. The last green run on main was 19:42 UTC and the next, 20:12, was
 * red; pinned reproduction confirms the window is exactly [20:00, 22:00).
 *
 * THE RULE BOTH BUGS BREAK, stated once so there need not be a third
 * variant: A FIXTURE MUST MEAN WHAT ITS NAME SAYS AT EVERY HOUR. "Today" is
 * a date in the zone the screen filters on, not an offset from the wall
 * clock; "this period" is a period boundary, not an offset either. Anything
 * built from `Date.now()` has to be derived from the thing it claims to be
 * inside, and clamped into it.
 *
 * SO THE CLOCK IS PINNED, deliberately inside that window. The whole file
 * runs at 20:30 UTC, which makes every run deterministic — it also closes a
 * narrower race where the module's import-time `Date.now()` and the
 * component's render-time one could straddle a pay-period boundary — and it
 * means a reintroduction of this bug fails on EVERY run rather than for two
 * hours a day. The hour-independence of the fixture itself is then proved
 * separately, at nine different instants, in the block at the end.
 *
 * THE REST OF THE FILE, SWEPT AGAINST BOTH QUESTIONS — does it still mean
 * what it says when the shop's date differs from the device's, and on a pay
 * period boundary? Checked and found sound, recorded here so the next person
 * does not have to re-derive it:
 *
 *   • `PERIODS` / `LAST` / `PERIOD_INDEX` — `payPeriodFor` indexes from the
 *     ANCHOR, so index 1 is the last COMPLETE period at any hour and in any
 *     zone. The import-vs-render race it did have is closed by the pin.
 *   • `CLOCK_IN` / `CLOCK_OUT` — fixed offsets into a period that has
 *     already ended. Past at every hour, in every zone.
 *   • The `toZonedInput(CLOCK_IN, SHOP_ZONE)` assertions — the same instant
 *     and the same zone on both sides, so they compare the screen with
 *     itself rather than with the runner's clock. Their `.not.toBe(...
 *     DEVICE_ZONE)` halves DID have a hole, fixed: see SHOP_ZONE.
 *   • `workedHours(shift(), Date.now())` in the preview tests — `shift()` is
 *     CLOSED, and `workedMs` reads `now` only through `shiftEnd`, which
 *     returns the clock-out when there is one. The `Date.now()` there is
 *     inert; it is passed because the signature asks for it.
 *   • The corrected-marker fixtures — `correctedAt: CLOCK_OUT`, a fixed
 *     instant, and the assertions are on text, not on dates.
 *
 * AND THE SIBLINGS. `TimeClockView.managerNoPayroll.test.tsx` had the SAME
 * bug in the device's zone (00:00–02:00 UTC on a UTC runner) and is fixed
 * and pinned the same way. `TimeClockView.store.test.tsx`'s `Date.now() - 1h`
 * open shift feeds only the personal card, which is not day-filtered, and its
 * payroll fixtures are already anchored to midday for exactly this reason.
 * `TimeClockView.bonusPeriod.test.tsx` and `.paidBreakCap.test.tsx` build
 * from period boundaries and `toISODate(Date.now())` compared against the
 * screen's own reading of the same instant. All three were re-run pinned
 * across the device-midnight and shop-midnight windows and in five device
 * zones; none moved.
 */

/**
 * INSIDE THE WINDOW THAT USED TO BREAK, on purpose. Only `Date` is faked, so
 * React's scheduler and the act() queue keep running on real timers. Set at
 * module scope because the constants below are evaluated at import.
 */
export const PINNED_UTC = '2026-12-09T20:30:00Z';
vi.useFakeTimers({ toFake: ['Date'] });
vi.setSystemTime(new Date(PINNED_UTC));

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

const ANCHOR = '2024-01-01';
const WEEK = 7;
// Index 1 of the weekly list: the period that ended, so every instant in it is
// in the past whatever time the suite happens to run at. SOUND AS WRITTEN —
// `payPeriodFor` indexes from the ANCHOR, so index 1 is the last COMPLETE
// period at any hour, and the clock is pinned, so this list and the one the
// component builds on render come from the same instant.
const PERIODS = recentPayPeriods(Date.now(), 6, WEEK, ANCHOR);
const LAST = PERIODS[1];
const PERIOD_INDEX = 1;

// Fixed offsets into a period that has already ended: 10:00 and 16:00 of its
// first day. Wholly in the past, in every zone, at every hour.
const CLOCK_IN = LAST.start + 10 * 3_600_000;
const CLOCK_OUT = LAST.start + 16 * 3_600_000;

/**
 * A SHOP ZONE THAT REALLY DISAGREES WITH THE RUNNER'S.
 *
 * That disagreement is the whole point of this file, so it is established by
 * READING THE TWO CLOCKS rather than by comparing zone NAMES. The old form
 * was `DEVICE_ZONE === 'Asia/Dubai' ? 'America/Toronto' : 'Asia/Dubai'`,
 * which silently flattens on a runner set to any other UTC+4 zone — Muscat,
 * Baku, Mauritius — and then the "NOT the device's reading" assertions below
 * compare a string with itself and pass for the wrong reason.
 *
 * Checked at BOTH instants the file uses, so a candidate that happens to
 * match today's offset but not the fixture's (a DST change in between) is
 * rejected too. The three candidates sit at +4, -5 and +14, so no device
 * zone can match all three.
 */
const SHOP_ZONE = ['Asia/Dubai', 'America/Toronto', 'Pacific/Kiritimati']
  .find(z => deviceDiffersFromShop(Date.now(), z) && deviceDiffersFromShop(CLOCK_IN, z))
  || 'Asia/Dubai';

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

/**
 * AN OPEN SHIFT THAT IS GENUINELY ON THE SHOP'S TODAY.
 *
 * Daily Hours filters on `isoDateInZone(clockIn, shopZone)` against
 * `isoDateInZone(now, shopZone)` (components/TimeClockView.tsx), so a fixture
 * means "today" only if its clock-in falls on the SHOP's current date. "Two
 * hours before now" does not: for the two hours after the shop's midnight,
 * two hours ago is still yesterday there. With the shop in Dubai that is
 * 20:00–22:00 UTC, and it is what made these four tests fail every afternoon.
 *
 * So: two hours ago, CLAMPED to the start of the shop's current day. The
 * clamp is the whole fix — `dayStart` is by construction on the shop's today
 * and never in the future, so the fixture lands inside the shop's today at
 * every hour, and still reads as "started two hours ago" for the 22 hours
 * where that was already true.
 *
 * Derived from the shop zone the file already has, so the two can never
 * drift apart.
 */
const openShiftToday = (atMs: number = Date.now()): TimeEntry => {
  const dayStart = fromZonedInput(`${isoDateInZone(atMs, SHOP_ZONE)}T00:00`, SHOP_ZONE);
  return {
    id: 'open', userId: 'u3', userEmail: staff.email,
    clockIn: Math.max(atMs - 2 * 3_600_000, dayStart),
    breaks: [],
  };
};

describe('Daily Hours keeps the manager\'s wrench and adds the owner\'s pencil', () => {
  const openToday = (): TimeEntry => openShiftToday();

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

/* ======================================================================== *
 * THE FIXTURE MEANS "TODAY" AT EVERY HOUR
 *
 * The four Daily Hours tests above already run at 20:30 UTC, inside the
 * window that used to break them. That proves the bug is fixed; it does not
 * prove the fixture is hour-independent, and a fix that merely passes at one
 * pinned hour is the same mistake one layer up.
 *
 * So the same four assertions run again at nine instants: both edges of the
 * old window, inside it, either side of it, the shop's own midnight and the
 * minute before it, and two ordinary hours. A future reintroduction fails on
 * every run instead of for two hours a day.
 * ======================================================================== */

describe('the open-shift fixture lands on the shop’s today at any hour', () => {
  /** The shop's midnight on the pinned day, and the minute before it. */
  const shopMidnight = fromZonedInput(`${isoDateInZone(Date.parse(PINNED_UTC), SHOP_ZONE)}T00:00`, SHOP_ZONE);

  const INSTANTS: [string, number][] = [
    ['19:59 UTC — the last minute that used to pass', Date.parse('2026-12-09T19:59:00Z')],
    ['20:00 UTC — the first minute that used to fail', Date.parse('2026-12-09T20:00:00Z')],
    ['20:30 UTC — the middle of the window', Date.parse('2026-12-09T20:30:00Z')],
    ['21:59 UTC — the last minute that used to fail', Date.parse('2026-12-09T21:59:00Z')],
    ['22:00 UTC — the first minute that used to pass again', Date.parse('2026-12-09T22:00:00Z')],
    ['10:00 UTC — an ordinary morning', Date.parse('2026-12-09T10:00:00Z')],
    ['23:00 UTC — an ordinary evening', Date.parse('2026-12-09T23:00:00Z')],
    ['the shop’s midnight exactly', shopMidnight],
    ['one minute before the shop’s midnight', shopMidnight - 60_000],
  ];

  /**
   * The clock moves for the whole render, not only for the fixture: the
   * screen's own "today" comes from its `Date.now()`, so pinning one and not
   * the other would test nothing.
   */
  const at = <T,>(ms: number, run: () => T): T => {
    vi.setSystemTime(new Date(ms));
    try { return run(); } finally { vi.setSystemTime(new Date(PINNED_UTC)); }
  };

  for (const [label, ms] of INSTANTS) {
    it(`a row, a wrench and an owner's pencil at ${label}`, () => {
      at(ms, () => {
        const entry = openShiftToday(ms);
        // The fixture's own claim, checked before the screen is involved —
        // so a failure says whether the fixture or the screen is wrong.
        expect(isoDateInZone(entry.clockIn, SHOP_ZONE)).toBe(isoDateInZone(ms, SHOP_ZONE));
        expect(entry.clockIn).toBeLessThanOrEqual(ms);

        const mgr = mount(view([entry], { me: manager, canEditShifts: false }));
        try {
          expect(mgr.host.querySelectorAll('button[title="Fix clock-out"]').length).toBe(1);
          expect(pencils(mgr.host).length).toBe(0);
          click(mgr.host.querySelector('button[title="Fix clock-out"]')!);
          expect(mgr.host.querySelectorAll('input[type="datetime-local"]').length).toBe(1);
        } finally { mgr.unmount(); }

        const own = mount(view([entry], { canEditShifts: true, onEditShift: noop }));
        try {
          expect(own.host.querySelectorAll('button[title="Fix clock-out"]').length).toBe(1);
          expect(pencils(own.host).length).toBe(1);
          click(pencils(own.host)[0]);
          expect(input(own.host, 'Why this change')).toBeTruthy();
          expect(own.text()).toContain('Still on the clock');
        } finally { own.unmount(); }
      });
    });
  }

  it('AND THE OLD FIXTURE WOULD HAVE MISSED THE DAY — the bug, pinned', () => {
    /*
     * A guard that cannot fail is not a guard. This is the exact expression
     * that was in the file, shown landing on the wrong shop date inside the
     * window and the right one outside it.
     *
     * The broken instant is DERIVED FROM THE SHOP ZONE — half an hour after
     * the shop's midnight — not written as 20:30 UTC. On the CI runner the
     * shop is Dubai and those are the same thing, which is why the real
     * failures were 20:00–22:00 UTC; on a runner already in Dubai the shop
     * becomes Toronto and the window moves with it. Hardcoding the UTC time
     * made this assertion pass for the wrong reason there — caught by
     * running the file under TZ=Asia/Dubai, which is the swap the file's
     * zone picker exists for.
     */
    const old = (ms: number) => ms - 2 * 3_600_000;
    const inside = shopMidnight + 30 * 60_000;
    expect(isoDateInZone(old(inside), SHOP_ZONE)).not.toBe(isoDateInZone(inside, SHOP_ZONE));
    const outside = shopMidnight + 12 * 3_600_000;
    expect(isoDateInZone(old(outside), SHOP_ZONE)).toBe(isoDateInZone(outside, SHOP_ZONE));
    // And the clamped form is right at both.
    for (const ms of [inside, outside]) {
      expect(isoDateInZone(openShiftToday(ms).clockIn, SHOP_ZONE)).toBe(isoDateInZone(ms, SHOP_ZONE));
      expect(openShiftToday(ms).clockIn).toBeLessThanOrEqual(ms);
    }
  });
});
