import { Role, Permission } from '../types';

// Pure role/permission logic — no Firebase imports, so it's cheap and testable.
const ALL: Permission[] = [
  'inventory.add', 'inventory.edit', 'inventory.delete',
  'sales.complete', 'sales.void', 'sales.return', 'dropoffs.manage', 'repairs.manage', 'repairs.tech', 'repairs.performance',
  'builds.manage',
  'cash.log', 'cash.reconcile',
  'reports.view', 'reports.profit.summary', 'reports.profit.detailed',
  'users.manage', 'users.tech', 'users.pin', 'security.manage', 'timeclock.use', 'payroll.manage', 'payroll.editShifts', 'closeout.view',
  'audit.view', 'backup.export', 'settings.manage', 'staffNotes.manage',
  'expenses.add', 'expenses.viewAll',
];

export const ROLE_PERMISSIONS: Record<Role, Permission[]> = {
  owner: ALL,
  manager: [
    // DELETE IS THE OWNER'S EXPLICIT DECISION. A manager runs the shop floor:
    // they already add and edit stock, and the thing they could not do was
    // remove a row typed in twice or a device that never existed. The
    // oversight is the audit entry — inventory.delete writes the whole item
    // (SKU, cost, price) into auditLogs before the row goes, and auditLogs is
    // append-only (firestore.rules), so a deleted device stays traceable.
    'inventory.add', 'inventory.edit', 'inventory.delete',
    'sales.complete', 'sales.void', 'sales.return', 'dropoffs.manage', 'repairs.manage', 'repairs.tech', 'repairs.performance',
    'builds.manage',
    'cash.log', 'cash.reconcile',
    'reports.view', 'audit.view', 'users.tech', 'users.pin', 'security.manage',
    /**
     * PAYROLL IS THE OWNER'S, ENTIRELY. 'payroll.manage' and
     * 'payroll.editShifts' are both absent, which costs a manager: everyone's
     * hourly rate, gross pay, the pay-period summary, approving a period,
     * marking one paid, staff bonuses, and the missed-clock-out fixer.
     *
     * THE OWNER'S DECISION, in their words: managers shouldn't see hours or
     * pay; the owner does all payroll management and only the owner fixes
     * time clocks. It matters more with a second store, because payroll is
     * per PERSON across both shops and is not store-scoped — a Mississauga
     * manager would otherwise be reading Brampton staff's wages.
     *
     * No middle tier and no per-user toggle: a manager runs the floor, the
     * owner runs the clock and the money. They keep 'timeclock.use' — their
     * own punches, and the floor roster of who is in and who is on break,
     * which carries no pay figure.
     *
     * THIS FILE IS NOT THE BOUNDARY. firestore.rules gates on the ROLE, not
     * on these strings, and functions/src/index.ts keeps its own copy of the
     * payroll tier; all three move together or the app hides figures the
     * database still hands out. services/rbac.payrollOwnerOnly.test.ts
     * asserts they agree.
     */
    'timeclock.use', 'closeout.view',
    // A manager may ENTER an expense but not browse the ledger: 'expenses.add'
    // without 'expenses.viewAll'. Their Expenses tab shows only rows they
    // entered themselves (filtered on the server-stamped `enteredBy`), with no
    // workspace totals, no category breakdown and no recurring-template
    // configuration — those are owner-only.
    'expenses.add',
    // NOTE: the profit permissions are handled specially in can() below, not
    // listed here. Managers get 'reports.profit.summary' by default (daily/weekly
    // totals), but 'reports.profit.detailed' (full history + per-record cost/
    // profit) only when an owner enables the per-user allowProfit override.
  ],
  // Employees run the shop end-to-end. The owner's explicit decision is that
  // the operational actions below are NOT gated behind a manager — oversight
  // comes from attribution + the audit log (every void/return/reconcile/
  // settlement stamps the acting user on the record AND writes an
  // auditLogs entry), not from blocking the action at the counter.
  //
  // What deliberately stays manager/owner-only: inventory.delete, all of
  // users.*, security.manage, settings.manage, backup.export,
  // BOTH payroll permissions — payroll.manage and payroll.editShifts are
  // owner-only, so not even a manager has them,
  // staffNotes.manage, audit.view, closeout.view, repairs.performance, BOTH
  // expense permissions (an employee has no expense access at all — no entry,
  // no tab, no read; expense amounts are cost/profit-sensitive), and
  // BOTH profit tiers (see can() below — employees still see no cost, margin
  // or profit figure anywhere without the per-user allowProfit override).
  employee: [
    'inventory.add', 'inventory.edit',
    'sales.complete', 'sales.void', 'sales.return', 'dropoffs.manage',
    'repairs.manage', 'repairs.tech', 'reports.view',
    'builds.manage',
    'cash.log',        // log a cash in/out / withdrawal at the register
    'cash.reconcile',  // count and close the drawer at end of shift
    'timeclock.use',
  ],
  // Technicians get a repair-only, profit-free experience — but still clock in.
  //
  // AND PC BUILDS, in full. 'builds.manage' is the one general-shop permission
  // a technician holds, because a technician is usually the person actually
  // building the machine. The feature was first shipped gated on
  // 'inventory.add', which a technician does not hold — so the staff it exists
  // for could not open it. Note this is 'builds.manage' and NOT 'inventory.add':
  // a technician still has no general inventory access, and finishing a build
  // authorises exactly one device — the one that build became (firestore.rules).
  //
  // Still profit-free: they may ENTER a part cost and see "Recorded"
  // afterwards, like any non-financial role, but reading costs and margins
  // remains reports.profit.detailed, per person.
  technician: [
    'repairs.tech', 'timeclock.use',
    'builds.manage',
  ],
  // A KIOSK IS A DEVICE, NOT A PERSON. The shared iPad by the door holds NO
  // permissions at all — deliberately empty, not "employee minus a few".
  //
  // In particular it does NOT hold 'timeclock.use': that permission means
  // "clock MYSELF in", and a kiosk has no shifts. It punches on behalf of the
  // staff member who just entered their PIN, which is authorised by that PIN
  // and by firestore.rules' kiosk branch on timeEntries, never by a
  // permission on the device account. Granting it here would be the silent
  // fall-through this role exists to avoid.
  //
  // App.tsx renders the punch screen for this role by an early return, so no
  // permission is consulted to reach it and no other view is ever mounted.
  kiosk: [],
};

export const ROLE_LABEL: Record<Role, string> = {
  owner: 'Owner', manager: 'Manager', employee: 'Employee', technician: 'Technician',
  kiosk: 'Kiosk device',
};

// can(role, permission, { allowProfit }) — profit visibility is split into two
// tiers:
//   • reports.profit.summary  — period revenue/profit totals (Dashboard cards).
//     Owner + manager by default; employees only via the allowProfit override.
//   • reports.profit.detailed — full historical breakdowns and per-record cost/
//     profit (Owner Analytics, checkout cost panel, customer/inventory figures).
//     Owner by default; manager/employee only via the allowProfit override.
// Technicians never see either. The per-user allowProfit override grants a
// manager/employee the tier(s) they lack by default.
export const can = (
  role: Role | undefined,
  perm: Permission,
  opts?: { allowProfit?: boolean },
): boolean => {
  if (!role) return false;
  // Checked BEFORE the profit branches below, which have their own
  // role-by-role logic and would otherwise need a kiosk case in each. A kiosk
  // can do nothing, full stop — one place to read it, nothing to forget.
  if (role === 'kiosk') return false;
  if (perm === 'reports.profit.summary') {
    if (role === 'owner' || role === 'manager') return true;
    if (role === 'employee') return !!opts?.allowProfit;
    return false; // technician (kiosk already returned false above)
  }
  if (perm === 'reports.profit.detailed') {
    if (role === 'owner') return true;
    if (role === 'manager' || role === 'employee') return !!opts?.allowProfit;
    return false; // technician (kiosk already returned false above)
  }
  return ROLE_PERMISSIONS[role].includes(perm);
};

/**
 * Who may print a drop-off device label. Those labels carry the device's
 * purchase price and the store's service fee — profit-sensitive figures — so
 * printing is gated to the same permission that already exposes drop-off
 * financials on screen.
 *
 * It lives HERE, and not next to the label itself in services/dropOffLabel.ts,
 * for a concrete reason: App.tsx needs the gate to decide whether to offer the
 * action, and dropOffLabel.ts pulls in the `qrcode` library. Importing the gate
 * from there would drag QR generation into the main bundle, when it currently
 * only ever loads inside the lazy label/drop-off chunks (measured: +37 kB raw
 * / +14 kB gzip on the main chunk before this was moved).
 */
export const canPrintDropOffLabel = (role: Role | undefined): boolean => can(role, 'dropoffs.manage');
