import { readFileSync } from 'fs';
import { join } from 'path';
import { describe, it, expect } from 'vitest';

/**
 * THE PAY-GROUP HANDLERS' WIRING, PINNED AGAINST THE SOURCE.
 *
 * The behaviour lives in domain/payGroupMove.test.ts (the maths and the rules)
 * and components/UsersView.payGroups.test.tsx (what is on screen). What
 * neither can reach is App.tsx: whether a FAILED WRITE is reported, and
 * whether a refusal is reported. Both were silent, and the first one mattered
 * most here because the dropdown reverting on success meant a real failure
 * was indistinguishable from the working case.
 *
 * Asserted structurally, the same way services/inventoryDelete.test.ts and
 * components/PcBuildsView.costScope.test.tsx pin App.tsx's wiring.
 */

const APP = readFileSync(join(__dirname, 'App.tsx'), 'utf8');

/** One handler's body, from its signature to the closing brace. */
const handler = (name: string): string => {
  const start = APP.indexOf(`const ${name} = `);
  expect(start, `${name} not found in App.tsx`).toBeGreaterThan(-1);
  const end = APP.indexOf('\n  };', start);
  expect(end).toBeGreaterThan(start);
  return APP.slice(start, end);
};

describe('no write that changes somebody\'s pay fails in silence', () => {
  // Comments are stripped so a `.catch(() => {})` quoted in prose cannot pass
  // or fail this by accident.
  const stripped = APP
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');

  /**
   * THE WRITES THAT CHANGE WHAT SOMEBODY IS PAID must report a failure. The
   * pay-group move is what this change is about; the rate change next door had
   * the identical silent catch and is fixed with it.
   *
   * AN ALLOW-LIST, NOT A FILTERED CLAIM. Four other `updateUserDoc` calls are
   * still silent (listed below, and declared in the PR rather than quietly
   * fixed or quietly ignored). They are a milder case: none of them has the
   * property that made this one dangerous — a pay-group move reverts the
   * dropdown on SUCCESS, so a failure looked identical to the working case.
   * The list can only shrink: a NEW silent write to a user document fails
   * this test.
   */
  const KNOWN_SILENT = [
    'notifSeenTs',          // housekeeping: the owner has no stake in it
    '{ role }',             // reverts visibly on failure, so nothing is claimed
    '{ disabled }',
    '{ allowProfit }',
    '{ disabled: true }',
  ];

  it('EVERY updateUserDoc call either reports its failure or is a known exception', () => {
    const calls = [...stripped.matchAll(/updateUserDoc\([^;]*?;/gs)].map(m => m[0]);
    expect(calls.length).toBeGreaterThanOrEqual(6);
    const silent = calls.filter(c => /\.catch\(\s*\(\s*\)\s*=>\s*\{\s*\}\s*\)/.test(c));
    expect(silent.filter(c => !KNOWN_SILENT.some(k => c.includes(k)))).toEqual([]);
    // And the list is not stale: every entry on it still describes a real call.
    expect(KNOWN_SILENT.filter(k => !silent.some(c => c.includes(k)))).toEqual([]);
  });

  it('the two writes that change PAY both report', () => {
    const calls = [...stripped.matchAll(/updateUserDoc\([^;]*?;/gs)].map(m => m[0]);
    const payWrites = calls.filter(c => /writeFailed/.test(c));
    expect(payWrites.length).toBeGreaterThanOrEqual(4); // move, cancel, catch-up, rate
    expect(payWrites.some(c => c.includes('pay group move'))).toBe(true);
    expect(payWrites.some(c => c.includes('pay rate change'))).toBe(true);
  });

  it('the move handler says what is still true when the write fails', () => {
    const body = handler('handleSetPayGroup');
    expect(body).toContain('writeFailed');
    // The consequence names the group they are STILL in — the thing the owner
    // needs to know, given the screen cannot show the move.
    expect(body).toMatch(/still in \$\{PAY_GROUP_LABEL/);
    expect(body).toContain('no move is recorded');
  });

  it('cancelling and changing the catch-up choice report failures too', () => {
    expect(handler('handleCancelPayGroupMove')).toContain('writeFailed');
    expect(handler('handleSetPayGroupCatchUp')).toContain('writeFailed');
  });
});

describe('no refusal is a silent dead end', () => {
  it('the move handler reports EVERY refusal, through the exhaustive message', () => {
    const body = handler('handleSetPayGroup');
    // It used to alert for one reason by name and return in silence for the
    // rest. The message now comes from the domain, which cannot compile with
    // a reason it has no wording for.
    expect(body).toContain('moveRefusalMessage(verdict)');
    expect(body).not.toMatch(/reason === 'inside_paid_period'/);
  });

  it('the paid-period guard itself is untouched', () => {
    const body = handler('handleSetPayGroup');
    expect(body).toContain('moveAllowed(target, group, effectiveFrom, payPeriods, targetUid)');
  });

  it('the fold guard refuses against approvals AND payments', () => {
    const body = handler('handleSetPayGroupCatchUp');
    expect(body).toContain('foldAllowed(');
    expect(body).toContain('signedOffPeriods');
    expect(body).toContain('FOLD_SIGNED_OFF_MESSAGE');
    // Combined from both collections, not just the paid one.
    expect(APP).toMatch(/signedOffPeriods[\s\S]{0,400}?\[\.\.\.payPeriods, \.\.\.payPeriodApprovals\]/);
  });

  it('cancelling only ever touches a FUTURE date', () => {
    expect(handler('handleCancelPayGroupMove')).toContain('effectiveFrom <= todayISO()');
  });
});

describe('the move itself is unchanged', () => {
  it('still takes effect at the boundary the control passes, never immediately', () => {
    const body = handler('handleSetPayGroup');
    expect(body).toContain('applyGroupChange(');
    expect(body).toContain('effectiveFrom');
    // No second date is computed here: the boundary comes from the caller.
    expect(body).not.toContain('nextMoveDate');
    expect(body).not.toContain('Date.now() + ');
  });

  it('the screen is handed the workspace anchor and today, not its own clock', () => {
    expect(APP).toContain('payAnchorISO={settings.payroll.anchorISO}');
    expect(APP).toContain('todayISO={todayISO()}');
  });
});
