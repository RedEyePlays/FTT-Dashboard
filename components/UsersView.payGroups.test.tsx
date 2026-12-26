// @vitest-environment happy-dom
import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { createRoot } from 'react-dom/client';
import { act } from 'react';
import { UsersView } from './UsersView';
import { AppUser, Role, PayGroupChange, CatchUpTreatment } from '../types';
import { applyGroupChange, payGroupOf, PAY_GROUP_LABEL } from '../domain/payGroups';

/**
 * THE PAY-GROUP CONTROL, AS THE OWNER SEES IT.
 *
 * The bug this file exists for: a move always takes effect at the next period
 * boundary, so `payGroup` ("the group they are in TODAY") is still the old one
 * on the day the move is made. The dropdown read that field and snapped
 * straight back, with nothing anywhere saying a move had been recorded — a
 * confirmed move that looked exactly like a failed one.
 *
 * So these tests assert on WHAT IS RENDERED, because that is the whole bug.
 *
 * ANCHOR is a Monday. Group A boundaries include 2026-03-02, group B's include
 * 2026-03-09, so a move from A to B on 2026-03-02 opens a 7-day gap and the
 * folded period would run 2026-03-02 → 2026-03-22 inclusive.
 */

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const ANCHOR = '2026-01-05';
const BOUNDARY = '2026-03-02';
const TODAY = '2026-02-20';

const mkUser = (id: string, role: Role, extra: Partial<AppUser> = {}): AppUser =>
  ({ id, email: `${id}@shop.test`, role, workspaceId: 'owner-uid', ...extra } as AppUser);

const owner = mkUser('owner-uid', 'owner');
const sam = mkUser('sam', 'employee', { hourlyRate: 20 });

/** Sam as the screen sees them AFTER a move is recorded — group A, pending B. */
const samPending = (catchUp?: CatchUpTreatment): AppUser => {
  const change: PayGroupChange = { group: 'B', effectiveFrom: BOUNDARY, setBy: 'owner-uid', setAt: 1, ...(catchUp ? { catchUp } : {}) };
  return mkUser('sam', 'employee', { hourlyRate: 20, ...applyGroupChange(sam, change, TODAY) });
};

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

interface Opts {
  users?: AppUser[];
  /** Override the move's effective date, to land a gap on a DST boundary. */
  nextBoundaryISO?: string;
  payCycle?: 'weekly' | 'biweekly';
  todayISO?: string;
  onSetPayGroup?: (uid: string, g: 'A' | 'B', from: string, catchUp: CatchUpTreatment) => void;
  onCancelPayGroupMove?: (uid: string, from: string) => void;
  onSetPayGroupCatchUp?: (uid: string, from: string, catchUp: CatchUpTreatment) => void;
}

function mount(opts: Opts = {}) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => {
    root.render(
      <UsersView
        me={owner}
        users={opts.users || [owner, sam]}
        invites={[]}
        canManageAll
        onSetRole={vi.fn()} onSetDisabled={vi.fn()} onSetAllowProfit={vi.fn()}
        onInvite={vi.fn()} onDeleteInvite={vi.fn()}
        onChangeRate={vi.fn()}
        onSetPayGroup={opts.onSetPayGroup || vi.fn()}
        onCancelPayGroupMove={opts.onCancelPayGroupMove || vi.fn()}
        onSetPayGroupCatchUp={opts.onSetPayGroupCatchUp || vi.fn()}
        payCycle={opts.payCycle || 'biweekly'}
        nextBoundaryISO={opts.nextBoundaryISO || BOUNDARY}
        payAnchorISO={ANCHOR}
        todayISO={opts.todayISO || TODAY}
      />,
    );
  });
  return {
    text: () => host.textContent || '',
    host,
    /** Sam's pay-group dropdown (the owner's own row has one too). */
    samSelect: () => host.querySelector('select[aria-label="Pay group for sam@shop.test"]') as HTMLSelectElement,
    chips: () => [...host.querySelectorAll('[data-testid="pending-move"]')] as HTMLElement[],
    button: (label: string) => host.querySelector(`button[aria-label="${label}"]`) as HTMLButtonElement | null,
    radios: () => [...host.querySelectorAll('input[type="radio"]')] as HTMLInputElement[],
  };
}

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

const setValue = (el: HTMLSelectElement, v: string) => {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value')!.set!;
  act(() => { setter.call(el, v); el.dispatchEvent(new Event('change', { bubbles: true })); });
};
const click = (el: Element) => act(() => { el.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
/**
 * React wires a radio's onChange to the CLICK event, and only a real
 * activation click runs that path — a hand-built MouseEvent does not.
 */
const pickRadio = (el: HTMLInputElement) => act(() => { el.click(); });

/* ======================================================================== *
 * THE PENDING MOVE IS ON SCREEN
 * ======================================================================== */

describe('a recorded move that has not landed yet SAYS SO', () => {
  it('shows the group being moved to and the date it takes effect', () => {
    const v = mount({ users: [owner, samPending()] });
    expect(v.chips()).toHaveLength(1);
    const chip = v.chips()[0].textContent || '';
    expect(chip).toContain(PAY_GROUP_LABEL.B);
    expect(chip).toContain(BOUNDARY);
  });

  it('THE DROPDOWN STILL SHOWS TODAY\'S GROUP, which is what the field means', () => {
    const pending = samPending();
    expect(payGroupOf(pending)).toBe('A');
    const v = mount({ users: [owner, pending] });
    // Sam's select, not the owner's: the owner has never moved.
    const sel = v.samSelect();
    expect(sel.value).toBe('A');
    // …and the chip is what stops that reading as a failed move.
    expect(v.chips()).toHaveLength(1);
  });

  it('says which way the catch-up week is being paid', () => {
    expect(mount({ users: [owner, samPending()] }).chips()[0].textContent).toContain('separate catch-up');
    act(() => root.unmount()); host.remove();
    expect(mount({ users: [owner, samPending('folded')] }).chips()[0].textContent).toContain('catch-up folded in');
  });

  it('ON THE EFFECTIVE DATE the chip is gone and the dropdown has moved', () => {
    const landed = mkUser('sam', 'employee', { ...applyGroupChange(sam, { group: 'B', effectiveFrom: BOUNDARY, setBy: 'o', setAt: 1 }, BOUNDARY) });
    const v = mount({ users: [owner, landed], todayISO: BOUNDARY });
    expect(v.chips()).toHaveLength(0);
    const sel = v.samSelect();
    expect(sel.value).toBe('B');
  });

  it('somebody who has never moved has no chip at all', () => {
    expect(mount().chips()).toHaveLength(0);
  });

  it('nothing pay-group related renders on a weekly cycle', () => {
    const v = mount({ users: [owner, samPending()], payCycle: 'weekly' });
    expect(v.chips()).toHaveLength(0);
    expect(v.text()).toContain('No pay groups on a weekly cycle');
  });
});

describe('a pending move can be called off from the row', () => {
  it('the × asks first, then cancels', () => {
    const onCancel = vi.fn();
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    const v = mount({ users: [owner, samPending()], onCancelPayGroupMove: onCancel });
    click(v.button('Call off this pay group move')!);
    expect(onCancel).toHaveBeenCalledWith('sam', BOUNDARY);
  });

  it('declining the confirm changes nothing', () => {
    const onCancel = vi.fn();
    vi.spyOn(window, 'confirm').mockReturnValue(false);
    const v = mount({ users: [owner, samPending()], onCancelPayGroupMove: onCancel });
    click(v.button('Call off this pay group move')!);
    expect(onCancel).not.toHaveBeenCalled();
  });

  it('RE-PICKING TODAY\'S GROUP means "call it off", not a no-op move', () => {
    // There are only two groups, so this is the only way the owner can say it
    // — and `moveAllowed` would otherwise refuse it as same_group.
    const onCancel = vi.fn();
    const onSet = vi.fn();
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    const v = mount({ users: [owner, samPending()], onCancelPayGroupMove: onCancel, onSetPayGroup: onSet });
    const sel = v.samSelect();
    setValue(sel, 'A');
    expect(onCancel).toHaveBeenCalledWith('sam', BOUNDARY);
    expect(onSet).not.toHaveBeenCalled();
  });

  it('picking today\'s group with NOTHING pending does nothing at all', () => {
    const onCancel = vi.fn();
    const confirm = vi.spyOn(window, 'confirm');
    const v = mount({ onCancelPayGroupMove: onCancel });
    const sel = v.samSelect();
    setValue(sel, 'A');
    expect(onCancel).not.toHaveBeenCalled();
    expect(confirm).not.toHaveBeenCalled();
  });

  it('the catch-up choice can be flipped from the chip', () => {
    const onSetCatchUp = vi.fn();
    const v = mount({ users: [owner, samPending()], onSetPayGroupCatchUp: onSetCatchUp });
    click(v.button('Change how the catch-up week is paid')!);
    expect(onSetCatchUp).toHaveBeenCalledWith('sam', BOUNDARY, 'folded');
    act(() => root.unmount()); host.remove();

    const back = vi.fn();
    const w = mount({ users: [owner, samPending('folded')], onSetPayGroupCatchUp: back });
    click(w.button('Change how the catch-up week is paid')!);
    expect(back).toHaveBeenCalledWith('sam', BOUNDARY, 'separate');
  });
});

/* ======================================================================== *
 * THE DIALOG, AND THE CHOICE
 * ======================================================================== */

function openDialog(opts: Opts = {}) {
  const v = mount(opts);
  const sel = v.samSelect();
  setValue(sel, 'B');
  return v;
}

describe('moving somebody offers the choice about the gap', () => {
  it('states when the move takes effect, and the dates the gap covers', () => {
    const v = openDialog();
    const text = v.text();
    expect(text).toContain(BOUNDARY);
    expect(text).toContain('7 days between the two schedules');
    // 2026-03-08 is the last day the gap covers — the period ends at the
    // first instant of 2026-03-09 — and March 8 2026 is
    // the spring-forward day, so a flat 24-hour step printed 2026-03-07 here
    // and contradicted the "7 days" sentence directly above it.
    expect(text).toContain('2026-03-02 → 2026-03-08');
  });

  it('offers BOTH options, with separate as the default', () => {
    const v = openDialog();
    const radios = v.radios();
    expect(radios).toHaveLength(2);
    expect(radios[0].value).toBe('separate');
    expect(radios[0].checked).toBe(true);
    expect(v.text()).toContain('(default)');
    expect(v.text()).toContain('Pay it as a short catch-up period');
    expect(v.text()).toContain(`Fold it into their first ${PAY_GROUP_LABEL.B} period`);
  });

  it('names the folded period\'s real length and span, so 21 days is not a surprise', () => {
    const v = openDialog();
    expect(v.text()).toContain('One period of 21 days');
    expect(v.text()).toContain('2026-03-02 → 2026-03-22');
  });

  /* ---------------- The two days a year a day is not 24 hours ---------------- */

  it('SPRING FORWARD — the sentence and the range underneath it agree', () => {
    // March 8 2026 is the spring-forward day in Toronto, and the gap's last
    // day. `fmt(end - 86_400_000)` printed 2026-03-07 here, so the dialog
    // said "The 7 days between the two schedules" directly above a range
    // that spanned six. The count rounds and was always right; the range was
    // the half that was wrong.
    const v = openDialog();
    const text = v.text();
    expect(text).toContain('7 days between the two schedules');
    expect(text).toContain('2026-03-02 → 2026-03-08');
    expect(text).not.toContain('2026-03-07');
  });

  it('FALL BACK — the 25-hour day, same agreement', () => {
    // 2026-10-26 is a group A boundary; the gap runs to the first instant of
    // 2026-11-02, so it covers up to and including November 1 — the day the
    // clocks go back.
    const v = openDialog({ nextBoundaryISO: '2026-10-26' });
    const text = v.text();
    expect(text).toContain('7 days between the two schedules');
    expect(text).toContain('2026-10-26 → 2026-11-01');
  });

  it('AND THE FOLDED OPTION GETS BOTH — it had the identical flaw', () => {
    // Easy to fix in one place and miss in the other: all three ranges go
    // through one helper now.
    expect(openDialog().text()).toContain('2026-03-02 → 2026-03-22');
    const fall = openDialog({ nextBoundaryISO: '2026-10-26' });
    expect(fall.text()).toContain('One period of 21 days');
    expect(fall.text()).toContain('2026-10-26 → 2026-11-15');
  });

  it('THE FOLDED RANGE ENDING ON THE SPRING-FORWARD DAY', () => {
    // The decisive case for the folded option, and the one a careless fix
    // misses: its range must END on a 23-hour day, not merely contain one.
    // Moving on 2026-02-16 folds into a period that ends at the first instant
    // of 2026-03-09, so its last day is March 8 — the day the clocks move.
    // The flat step printed 2026-03-07.
    const v = openDialog({ nextBoundaryISO: '2026-02-16' });
    expect(v.text()).toContain('One period of 21 days');
    expect(v.text()).toContain('2026-02-16 → 2026-03-08');
    expect(v.text()).not.toContain('2026-03-07');
  });

  it('and the folded range ending on the fall-back day', () => {
    const v = openDialog({ nextBoundaryISO: '2026-10-12' });
    expect(v.text()).toContain('2026-10-12 → 2026-11-01');
  });

  it('a gap nowhere near a DST change is unchanged', () => {
    // 2026-06-08 is a group A boundary in a month with no clock change: this
    // is what the old arithmetic got right, and must still get right.
    const v = openDialog({ nextBoundaryISO: '2026-06-08' });
    expect(v.text()).toContain('7 days between the two schedules');
    expect(v.text()).toContain('2026-06-08 → 2026-06-14');
    expect(v.text()).toContain('2026-06-08 → 2026-06-28');
  });

  it('NO DOLLAR FIGURE — those hours have not been worked yet', () => {
    const v = openDialog();
    // The gap is in the future, so any total here would be an invention.
    expect(v.text()).not.toContain('$');
    expect(v.text()).toContain('nobody has worked them');
  });

  it('shows the pay group history, in the same wording as the rate history', () => {
    const v = openDialog({ users: [owner, samPending()] });
    expect(v.text()).toContain('Pay group history');
    expect(v.text()).toContain(`from ${BOUNDARY}`);
    expect(v.text()).toContain('from the start');
  });

  it('saves the move with the chosen treatment', () => {
    const onSet = vi.fn();
    const v = openDialog({ onSetPayGroup: onSet });
    pickRadio(v.radios()[1]); // fold
    click(v.button('Record this pay group move')!);
    expect(onSet).toHaveBeenCalledWith('sam', 'B', BOUNDARY, 'folded');
  });

  it('saves the default treatment when the owner changes nothing', () => {
    const onSet = vi.fn();
    const v = openDialog({ onSetPayGroup: onSet });
    click(v.button('Record this pay group move')!);
    expect(onSet).toHaveBeenCalledWith('sam', 'B', BOUNDARY, 'separate');
  });

  it('Cancel records nothing', () => {
    const onSet = vi.fn();
    const v = openDialog({ onSetPayGroup: onSet });
    const cancel = [...v.host.querySelectorAll('button')].find(b => b.textContent === 'Cancel')!;
    click(cancel);
    expect(onSet).not.toHaveBeenCalled();
    expect(v.radios()).toHaveLength(0); // dialog closed
  });

  it('re-opens on the treatment already recorded for a pending move', () => {
    const v = openDialog({ users: [owner, samPending('folded')] });
    expect(v.radios()[1].checked).toBe(true);
  });
});
