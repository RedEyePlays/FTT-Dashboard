import { PRINT_PREVIEW_BAR_STYLE, PRINT_PREVIEW_BAR_HTML } from './printPreview';

// Reuses the app's print pattern (see services/repairPrint.ts): open a
// window, write inline-styled HTML, print. Regular-paper document, not
// thermal — a payroll summary is a management/back-office record, not a
// register receipt.
const money = (n?: number) => `$${(n || 0).toFixed(2)}`;
const esc = (s?: string) => (s || '').replace(/[<>&]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[c] as string));
const shopName = (storeName?: string) => esc(storeName || 'FlipThatTech');

const openPrint = (title: string, width: number, body: string) => {
  const win = window.open('', '_blank', 'width=420,height=640');
  if (!win) return;
  win.document.write(`<html><head><title>${esc(title)}</title>
    <style>
      body{font-family:'Inter',system-ui,Arial,sans-serif;width:${width}px;margin:0 auto;padding:14px;color:#000;}
      h2{text-align:center;margin:0;} .sub{text-align:center;color:#555;font-size:11px;margin:2px 0 10px;}
      h3{font-size:13px;margin:12px 0 4px;border-bottom:1px solid #000;padding-bottom:2px;}
      .row{display:flex;justify-content:space-between;font-size:12px;padding:1px 0;}
      .k{color:#555;} .b{font-weight:800;}
      table{width:100%;border-collapse:collapse;font-size:11px;margin-top:4px;}
      th,td{text-align:left;padding:3px 4px;border-bottom:1px solid #ddd;} th{border-bottom:1px solid #000;}
      td.r,th.r{text-align:right;}
      .tot{border-top:1px dashed #999;margin-top:6px;padding-top:4px;}
      .foot{text-align:center;font-size:11px;color:#555;margin-top:12px;}
      ${PRINT_PREVIEW_BAR_STYLE}
    </style></head><body>${PRINT_PREVIEW_BAR_HTML}${body}
    </body></html>`);
  win.document.close();
};

export interface PayrollPrintRow {
  name: string;
  hours: number;
  rate: number;
  gross: number;
  // Bonuses attached to this pay period (domain/bonuses.ts). Optional, so a
  // period with none prints exactly as it always did — no empty column, no
  // $0.00 line implying a bonus was considered and declined.
  bonus?: number;
}

// Summary sheet — every employee, hours, rate, gross, period dates, totals.
export const printPayrollSummary = (
  rows: PayrollPrintRow[],
  period: { label: string },
  opts: { storeName?: string } = {},
) => {
  const totalHours = rows.reduce((s, r) => s + r.hours, 0);
  const totalGross = rows.reduce((s, r) => s + r.gross, 0);
  const totalBonus = rows.reduce((s, r) => s + (r.bonus || 0), 0);
  // The bonus columns appear only when there is a bonus in the period, so an
  // ordinary payroll sheet is unchanged.
  const anyBonus = totalBonus > 0.005;
  const body = `
    <h2>${shopName(opts.storeName)}</h2><div class="sub">Payroll Summary<br/>${esc(period.label)}</div>
    <table><thead><tr><th>Employee</th><th class="r">Hours</th><th class="r">Rate</th><th class="r">Hours pay</th>${anyBonus ? '<th class="r">Bonus</th><th class="r">Total</th>' : ''}</tr></thead><tbody>
      ${rows.map(r => `<tr><td>${esc(r.name)}</td><td class="r">${r.hours.toFixed(2)}</td><td class="r">${money(r.rate)}</td><td class="r">${money(r.gross)}</td>${anyBonus ? `<td class="r">${r.bonus ? money(r.bonus) : '—'}</td><td class="r">${money(r.gross + (r.bonus || 0))}</td>` : ''}</tr>`).join('')}
    </tbody></table>
    <div class="tot"></div>
    <div class="row b"><span>Total Hours</span><span>${totalHours.toFixed(2)}</span></div>
    <div class="row b"><span>Total Hours Pay</span><span>${money(totalGross)}</span></div>
    ${anyBonus ? `<div class="row b"><span>Total Bonuses</span><span>${money(totalBonus)}</span></div><div class="row b"><span>Total Payout</span><span>${money(totalGross + totalBonus)}</span></div>` : ''}
    <p class="foot">${shopName(opts.storeName)} — for internal payroll records only.</p>`;
  openPrint(`Payroll Summary ${period.label}`, 640, body);
};

// Per-employee pay stub for one period.
/**
 * A STUB THAT RECONCILES ON ITS OWN FACE.
 *
 * It printed date / in / out / hours and nothing else, so a shift punched
 * 11:09 AM to 7:18 PM showed 6.92 hours with nothing on the page accounting
 * for the missing 1.23. That was tolerable while the rule was "every break
 * comes off" — everyone knows their own lunch. Once the rule is "the first 30
 * minutes of lunch are paid and the rest are not", a stub nobody can
 * reconstruct is a payday argument the employee is right to start.
 *
 * SO THE DEDUCTED BREAK IS A COLUMN: `out − in − break = hours`, exactly, on
 * every line. The PAID break is a period-level line rather than a sixth
 * column — it is already inside `hours`, so putting it in the arithmetic row
 * would invite subtracting it twice, and the stub is 380px wide.
 *
 * Every figure comes from domain/timeclock.ts's `shiftHours` /
 * `totalShiftHours`, never recomputed here: that function exists so the
 * explanation can never disagree with the number, which is the whole point of
 * printing it.
 */
export interface PayStubShift {
  date: string;
  in: string;
  out: string;
  hours: string;
  /** Break hours DEDUCTED from this shift, as text. '' prints a dash. */
  unpaidBreak?: string;
  /**
   * Break hours TAKEN but paid through, as text. '' prints nothing.
   *
   * BOTH ARE CARRIED, and neither is derivable from the other. The column
   * shows the total so the stub is a record of break time taken; the
   * arithmetic row still needs the unpaid part on its own, because that is
   * the only piece that comes off the hours.
   */
  paidBreak?: string;
}

/** A break figure as text, as a number. '' and undefined are nothing. */
const num = (v?: string): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

/**
 * The Break cell: TOTAL BREAK TAKEN, with the deducted part beside it.
 *
 * THE COLUMN USED TO MEAN "DOCKED", which made a stub that denied the break
 * had happened: a 12-minute and a 29-minute lunch, both inside the paid cap,
 * each printed "—", and a 74-minute lunch printed 0.73 — the remainder — as
 * if 1.23 hours had not been taken. The shop wants a record of break time
 * taken; payroll needs the deduction. The cell now carries both.
 *
 * The parenthetical appears only when the two differ. "0.73 (0.73 unpaid)"
 * says nothing twice, and on a 380px stub the space it takes is not free.
 *
 * IT SAYS "unpaid" IN FULL rather than just "(0.73)", which both keeps the
 * footer short — the cell explains its own brackets — and was worth
 * measuring rather than assuming.
 * A real ten-shift fortnight of the widest rows the stub can produce —
 * two-digit PM times, double-digit hours — wants 327px of the 380 available
 * and does not wrap until 326. "(0.73 unp.)" and a bare "(0.73)" were the
 * fallbacks if it had not fitted; 53px of slack is enough that it does.
 *
 * The total is the sum of the two figures THE STUB ITSELF CARRIES, rounded as
 * they are rounded, so an employee adding up what is printed gets what is
 * printed.
 */
const breakCell = (s: PayStubShift): string => {
  const paid = num(s.paidBreak);
  const unpaid = num(s.unpaidBreak);
  const total = paid + unpaid;
  if (total < 0.005) return '—';
  return paid >= 0.005 && unpaid >= 0.005
    ? `${total.toFixed(2)} (${unpaid.toFixed(2)} unpaid)`
    : total.toFixed(2);
};

export const printPayStub = (
  employeeName: string,
  row: PayrollPrintRow,
  period: { label: string },
  shifts: PayStubShift[],
  opts: {
    storeName?: string;
    /** Period totals from `totalShiftHours`, and how breaks are paid. */
    breaks?: { paidHours: number; unpaidHours: number; note?: string };
  } = {},
) => {
  const anyBreak = shifts.some(s => !!s.unpaidBreak || !!s.paidBreak)
    || !!opts.breaks?.paidHours || !!opts.breaks?.unpaidHours;
  const shiftRows = shifts.map(s => `<tr><td>${esc(s.date)}</td><td>${esc(s.in)}</td><td>${esc(s.out)}</td>${anyBreak ? `<td class="r">${esc(breakCell(s))}</td>` : ''}<td class="r">${esc(s.hours)}</td></tr>`).join('');
  const b = opts.breaks;
  const breakLines = anyBreak && b
    ? `<div class="row"><span class="k">Unpaid break deducted</span><span>${b.unpaidHours.toFixed(2)}</span></div>`
      + (b.paidHours >= 0.005 ? `<div class="row"><span class="k">Paid break (included above)</span><span>${b.paidHours.toFixed(2)}</span></div>` : '')
    : '';
  const body = `
    <h2>${shopName(opts.storeName)}</h2><div class="sub">Pay Stub<br/>${esc(period.label)}</div>
    <h3>Employee</h3><div class="row"><span class="k">Name</span><span>${esc(employeeName)}</span></div>
    <h3>Shifts</h3>
    <table><thead><tr><th>Date</th><th>In</th><th>Out</th>${anyBreak ? '<th class="r">Break</th>' : ''}<th class="r">Hours</th></tr></thead><tbody>${shiftRows}</tbody></table>
    ${anyBreak ? '<p class="foot">Break = total break taken; only the unpaid part is deducted. In − Out − unpaid break = Hours.</p>' : ''}
    <div class="tot"></div>
    ${breakLines}
    <div class="row"><span class="k">Total Hours</span><span>${row.hours.toFixed(2)}</span></div>
    <div class="row"><span class="k">Rate</span><span>${money(row.rate)}</span></div>
    <div class="row${row.bonus ? '' : ' b'}"><span${row.bonus ? ' class="k"' : ''}>${row.bonus ? 'Hours Pay' : 'Gross Pay'}</span><span>${money(row.gross)}</span></div>
    ${row.bonus ? `<div class="row"><span class="k">Bonus</span><span>${money(row.bonus)}</span></div><div class="row b"><span>Total Pay</span><span>${money(row.gross + row.bonus)}</span></div>` : ''}
    ${b?.note ? `<p class="foot">${esc(b.note)}</p>` : ''}
    <p class="foot">${shopName(opts.storeName)} — for internal payroll records only.</p>`;
  openPrint(`Pay Stub ${esc(employeeName)} ${period.label}`, 380, body);
};
