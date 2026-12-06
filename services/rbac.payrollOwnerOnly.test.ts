import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';
import { Role, Permission } from '../types';
import { can, ROLE_PERMISSIONS } from './rbac';
import { canSubscribeTo, deferredCollectionsFor } from '../domain/subscriptionAccess';

/**
 * PAYROLL IS OWNER-ONLY IN ALL THREE PLACES, OR IT IS NOT OWNER-ONLY.
 *
 * `services/rbac.ts` decides what the app OFFERS. `firestore.rules` decides
 * what the database will actually HAND OVER, and it gates on the role string,
 * not on a permission — so changing rbac.ts alone leaves the rules wide open
 * and the two silently disagreeing. `functions/src/index.ts` keeps a THIRD
 * copy for the AI assistant, and says in a comment that it mirrors rbac.ts.
 *
 * A copy that is no longer a copy is the bug this kind of change creates, and
 * functions/ is a separate TypeScript project that cannot import rbac.ts. So
 * the agreement is asserted here rather than eyeballed.
 */

const read = (p: string) => readFileSync(join(__dirname, '..', p), 'utf8');
const RULES = read('firestore.rules');
const FUNCTIONS_INDEX = read('functions/src/index.ts');
const ROLES: Role[] = ['owner', 'manager', 'employee', 'technician', 'kiosk'];

/** Comments stripped, so prose about a rule never passes or fails for it. */
const code = (src: string) => src
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/^\s*\/\/.*$/gm, '');

/** The body of one `match /x/{id} { … }` block in firestore.rules. */
const matchBlock = (collection: string): string => {
  const src = code(RULES);
  const start = src.indexOf(`match /${collection}/{`);
  expect(start, `no match block for ${collection}`).toBeGreaterThan(-1);
  const open = src.indexOf('{', src.indexOf('\n', start) - 1);
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') { depth--; if (depth === 0) return src.slice(open, i + 1); }
  }
  throw new Error(`unbalanced match block for ${collection}`);
};

/* ======================================================================== *
 * 1. WHAT THE APP OFFERS
 * ======================================================================== */

describe('the app offers payroll to the owner alone', () => {
  it('only the owner holds either payroll permission', () => {
    for (const perm of ['payroll.manage', 'payroll.editShifts'] as Permission[]) {
      expect(ROLES.filter(r => can(r, perm))).toEqual(['owner']);
    }
  });

  it('ROLE_PERMISSIONS names it for exactly one role', () => {
    const holders = (Object.keys(ROLE_PERMISSIONS) as Role[])
      .filter(r => ROLE_PERMISSIONS[r].includes('payroll.manage'));
    expect(holders).toEqual(['owner']);
  });

  it('and the allowProfit override cannot grant it to anybody', () => {
    for (const r of ROLES) {
      if (r === 'owner') continue;
      expect(can(r, 'payroll.manage', { allowProfit: true })).toBe(false);
      expect(can(r, 'payroll.editShifts', { allowProfit: true })).toBe(false);
    }
  });

  it('a manager keeps everything that is not pay', () => {
    const kept: Permission[] = [
      'timeclock.use', 'closeout.view', 'users.tech', 'users.pin', 'security.manage',
      'audit.view', 'repairs.manage', 'cash.reconcile', 'inventory.delete', 'expenses.add',
    ];
    expect(kept.filter(p => !can('manager', p))).toEqual([]);
  });
});

/* ======================================================================== *
 * 2. WHAT THE DATABASE HANDS OVER
 * ======================================================================== */

describe('firestore.rules agrees — it is the real boundary', () => {
  it('EVERY PAY COLLECTION IS WRITTEN BY THE OWNER AND NOBODY ELSE', () => {
    for (const coll of ['payPeriods', 'payPeriodApprovals', 'staffBonuses']) {
      const block = matchBlock(coll);
      // No manager-tier helper anywhere in the block…
      expect({ coll, managerUp: block.includes('isManagerUp') }).toEqual({ coll, managerUp: false });
      // Every clause that grants a WRITE of any shape — `write`, or `create`
      // / `update` / `delete` on their own — is the owner's, flat, with no
      // second branch bolted on by an `||`.
      const writeClauses = [...block.matchAll(/allow ([a-z, ]+): if ([^;]+);/g)]
        .filter(m => /write|create|update|delete/.test(m[1]))
        .map(m => m[2].trim().replace(/\s+/g, ' '));
      expect({ coll, writeClauses }).toEqual({ coll, writeClauses: ['isOwnerOf(ws)'] });
    }
  });

  it('…AND READ BY THE OWNER, bar a staffBonuses row that is your own', () => {
    // payPeriods and payPeriodApprovals both USED to be activeMemberOf, which
    // let any colleague list everyone's hours, gross and rate. Closed here.
    for (const coll of ['payPeriods', 'payPeriodApprovals']) {
      const block = matchBlock(coll);
      expect({ coll, member: block.includes('activeMemberOf') }).toEqual({ coll, member: false });
      expect(block).toContain('isOwnerOf(ws)');
    }
    // staffBonuses keeps one member clause, and it is scoped to the reader's
    // own uid — a technician seeing their own bonus, not anyone else's.
    const bonuses = matchBlock('staffBonuses');
    for (const clause of bonuses.split(';')) {
      if (!clause.includes('activeMemberOf')) continue;
      expect(clause).toContain('resource.data.userId == request.auth.uid');
    }
    expect(bonuses).toContain('activeMemberOf');
  });

  it('a timeEntry that is not your own is OWNER ONLY to write', () => {
    const block = matchBlock('timeEntries');
    // The any-entry create/update branches are the owner's.
    expect(block).toMatch(/allow create: if isOwnerOf\(ws\)/);
    expect(block).toMatch(/allow update: if isOwnerOf\(ws\)/);
    // And the manager branch that the correction flow needed is gone.
    expect(block).not.toContain('isManagerUp');
    expect(code(RULES)).not.toContain('managerEntryUpdateOk');
  });

  it('a manager is on the SELF-SERVICE tier now, so they still punch', () => {
    // The helper used to exclude manager+; it excludes only the owner, who has
    // the broader branch anyway.
    expect(code(RULES)).toContain("function isSelfServiceStaffOf(ws) { return activeMemberOf(ws) && myRole() != 'owner'; }");
    const block = matchBlock('timeEntries');
    expect(block).toContain('isSelfServiceStaffOf(ws)');
  });

  it('the kiosk roster stays manager-readable — it carries no pay figure', () => {
    expect(matchBlock('kioskStaff')).toContain('isManagerUp(ws)');
  });

  it('TIMEENTRY READS ARE DELIBERATELY NOT NARROWED, and the file says so', () => {
    // Hours are derivable from a clock-in and a clock-out, and the floor
    // roster a manager keeps is built on exactly that. The honest limit, not
    // an oversight — asserted here so it cannot quietly become one.
    const block = matchBlock('timeEntries');
    expect(block).toMatch(/allow get: if activeMemberOf\(ws\)/);
    expect(block).toMatch(/allow list: if activeMemberOf\(ws\)/);
    expect(RULES).toContain('HOURS ARE DERIVABLE FROM A CLOCK-IN AND A CLOCK-OUT');
  });

  it('THE USERS READ IS DELIBERATELY NOT NARROWED, and the file says so', () => {
    // hourlyRate lives on the user doc and a manager may still read it.
    // Firestore read rules are per document, not per field, and the read
    // cannot go — it is how every attribution line on their screens renders.
    const block = matchBlock('users');
    expect(block).toMatch(/myRole\(\) == 'manager'/);
    expect(RULES).toContain('THE HONEST LIMIT OF "PAYROLL IS OWNER-ONLY"');
  });
});

/* ======================================================================== *
 * 3. THE FUNCTIONS' MIRRORED COPY
 * ======================================================================== */

describe('the Cloud Functions copy has not gone stale', () => {
  /**
   * `canSeePayroll` in functions/src/index.ts is a hand-written mirror of
   * rbac.ts's payroll tier. The literal is read out of the source and checked
   * against `can()` for every role, so the two cannot drift.
   */
  /** Every assignment of the flag in the file, in source order. */
  const payrollExprs = (src: string): string[] =>
    [...code(src).matchAll(/canSeePayroll:\s*([^,\n}]+)/g)].map(m => m[1].trim());
  /** The roles a role-comparison expression admits. */
  const rolesNamedBy = (expr: string) => ROLES.filter(r => expr.includes(`"${r}"`));

  it('the mirror names exactly the roles rbac.ts grants payroll to', () => {
    const exprs = payrollExprs(FUNCTIONS_INDEX);
    expect(exprs.length, 'canSeePayroll not assigned in functions/src/index.ts')
      .toBeGreaterThan(0);
    const byRbac = ROLES.filter(r => can(r, 'payroll.manage'));
    expect(byRbac).toEqual(['owner']);
    for (const expr of exprs) {
      // The unauthenticated fallback hands out nothing; every other
      // assignment is a role comparison and must match rbac.ts exactly.
      if (expr === 'false') continue;
      expect({ expr, roles: rolesNamedBy(expr) }).toEqual({ expr, roles: byRbac });
      expect(expr).not.toContain('allowProfit');
    }
    // And one of them really is the role comparison, not all of them `false`.
    expect(exprs.filter(e => e !== 'false')).toHaveLength(1);
  });

  it('…and the scan would notice if it drifted', () => {
    // A guard that cannot fail is not a guard: feed it the stale form this
    // change had to remove and confirm the scan reads a second role out of it.
    const stale = '      canSeePayroll: data.role === "owner" || data.role === "manager",';
    expect(rolesNamedBy(payrollExprs(stale)[0])).toEqual(['owner', 'manager']);
    // …and the live form reads as the owner alone.
    expect(rolesNamedBy(payrollExprs('  canSeePayroll: data.role === "owner",')[0]))
      .toEqual(['owner']);
  });

  it('the assistant gates wages on that one flag, nowhere else', () => {
    const policy = code(read('functions/src/ai/retrievalPolicy.ts'));
    expect(policy).toContain('canSeePayroll');
    // No second role test that could disagree with the flag.
    expect(policy).not.toMatch(/role\s*===\s*"manager"/);
  });
});

/* ======================================================================== *
 * 4. THE SUBSCRIPTIONS FOLLOW THE RULES
 * ======================================================================== */

describe('the app does not attach a listener the rules will refuse', () => {
  it('a manager subscribes to no pay collection', () => {
    for (const coll of ['payPeriods', 'payPeriodApprovals', 'staffBonuses'] as const) {
      expect({ coll, ok: canSubscribeTo('manager', coll) }).toEqual({ coll, ok: false });
    }
  });

  it('…but still to the kiosk roster and the time entries they run the floor on', () => {
    expect(canSubscribeTo('manager', 'kioskStaff')).toBe(true);
    expect(canSubscribeTo('manager', 'timeEntries')).toBe(true);
    expect(deferredCollectionsFor('manager')).toEqual(['dropOffs', 'settlements', 'timeEntries', 'kioskStaff']);
  });

  it('the owner is unaffected', () => {
    expect(deferredCollectionsFor('owner')).toHaveLength(7);
  });
});
