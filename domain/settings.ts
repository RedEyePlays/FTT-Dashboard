import { ViewState, RepairStatus, RecurringFrequency, BreakReason } from '../types';
import { REPAIR_STATUSES } from './repairs';
import {
  PayCycle, PAY_PERIOD_ANCHOR,
  // The long-shift threshold lives with the time-clock math it is compared
  // against, and is re-exported here so Settings has one import for the
  // bounds it renders. Same direction as PAY_PERIOD_ANCHOR — settings reads
  // from timeclock, never the other way, or the two modules form a cycle.
  DEFAULT_LONG_SHIFT_HOURS, MIN_LONG_SHIFT_HOURS, MAX_LONG_SHIFT_HOURS,
} from './timeclock';

export { DEFAULT_LONG_SHIFT_HOURS, MIN_LONG_SHIFT_HOURS, MAX_LONG_SHIFT_HOURS };
import { ExpenseCategory, DEFAULT_EXPENSE_CATEGORIES } from './expenses';
import { GpuPerformanceRow } from './gpuPerformance';
import { SEED_MODEL_ALIASES } from './modelAliases';

/**
 * The default daily AI cap, mirrored from functions/src/ai/usagePolicy.ts —
 * the server's copy is the one that is enforced, and it clamps whatever is
 * stored here into a range regardless of what the client writes.
 */
export const DEFAULT_DAILY_AI_CALLS = 200;
export const MIN_DAILY_AI_CALLS = 10;
export const MAX_DAILY_AI_CALLS = 5_000;


// Central, owner-configurable business settings. Persisted in Firestore (the
// workspace meta doc) so the shop can be configured without code changes.
// `mergeSettings` layers a stored partial over the defaults, so new fields are
// forward-compatible and older docs keep working.

export type ThemeMode = 'light' | 'dark' | 'system';
export type PaymentMethodKey = 'cash' | 'card' | 'mixed' | 'etransfer' | 'storeCredit';

export interface RepairStatusConfig { key: RepairStatus; label: string; color: string }

// A label-stock size, shared by the browser/HTML print path (labelLayout.ts's
// LabelMedia) and the Zebra ZPL path (zpl.ts's LabelDims) — same shape so a size
// defined once works for both printers. Geometry is in INCHES (landscape content
// orientation); `dymo` marks DYMO address stock (portrait-fed, content rotated
// 90°). `custom` marks a user-added size (removable) vs a built-in preset.
export interface LabelSize {
  id: string;
  label: string;
  w: number;       // inches
  h: number;       // inches
  dymo?: boolean;
  custom?: boolean;
}

const mmToIn = (v: number) => v / 25.4;

// The five built-in presets. These must keep working exactly as before — the ids
// match the previous fixed union (dymo-36x89 / 2x1 / 2x2 / 2x3 / 4x6).
export const BUILT_IN_LABEL_SIZES: LabelSize[] = [
  { id: 'dymo-36x89', label: 'DYMO 36 × 89 mm', w: mmToIn(89), h: mmToIn(36), dymo: true },
  { id: '2x1', label: '2 × 1"', w: 2, h: 1 },
  { id: '2x2', label: '2 × 2"', w: 2, h: 2 },
  { id: '2x3', label: '2 × 3"', w: 2, h: 3 },
  { id: '4x6', label: '4 × 6"', w: 4, h: 6 },
];

// Merge the built-in presets with the user's custom sizes into one open list.
// Built-ins always come first and can't be overridden or removed; invalid or
// built-in-clashing custom entries are dropped, and the rest are tagged custom.
export function mergeLabelSizes(custom?: LabelSize[] | null): LabelSize[] {
  const builtIns = BUILT_IN_LABEL_SIZES.map(s => ({ ...s, custom: false }));
  const seen = new Set(builtIns.map(s => s.id));
  const extra: LabelSize[] = [];
  for (const c of Array.isArray(custom) ? custom : []) {
    if (!c || typeof c.id !== 'string' || !c.id.trim()) continue;
    if (seen.has(c.id)) continue; // no overriding a built-in, no duplicates
    if (!(typeof c.w === 'number' && c.w > 0 && typeof c.h === 'number' && c.h > 0)) continue;
    seen.add(c.id);
    extra.push({ id: c.id, label: (c.label || c.id).trim() || c.id, w: c.w, h: c.h, dymo: !!c.dymo, custom: true });
  }
  return [...builtIns, ...extra];
}

/**
 * ONE LINE OF THE REPAIR PRICE LIST.
 *
 * `fromPrice` marks a STARTING price, shown as "from $189". An unusual job —
 * a phone that has been opened before, a screen that takes the frame with it —
 * costs more, and a flat number on a public screen becomes a promise the shop
 * did not mean to make.
 */
export interface RepairPrice {
  id: string;
  deviceModel: string;
  /** "Screen", "Battery", "Back glass", "Charging port". Free text. */
  repairType: string;
  price: number;
  fromPrice?: boolean;
  /** "Same day", "2–3 days". Free text, because every shop says it differently. */
  turnaround?: string;
  active: boolean;
}

/**
 * WHAT THE SHOP PAYS FOR A DEVICE, AS A RANGE.
 *
 * A range, never a number: battery health, a swollen battery and a past repair
 * all move it, and none of them can be seen from a tablet. The kiosk says so
 * unmissably — the screen must not be quotable against the shop.
 */
export interface TradeInRange {
  id: string;
  deviceModel: string;
  /** Plain words, matching the kiosk's condition wording. */
  condition: string;
  lowPrice: number;
  highPrice: number;
  active: boolean;
}

export interface AppSettings {
  general: {
    storeName: string;
    logoUrl: string;
    address: string;
    phone: string;
    email: string;
    website: string;
    businessNumber: string;
    currency: string;      // ISO code, e.g. CAD
    timeZone: string;      // IANA tz
    dateFormat: 'YYYY-MM-DD' | 'MM/DD/YYYY' | 'DD/MM/YYYY';
  };
  repairStatuses: RepairStatusConfig[];
  checkout: {
    defaultPaymentMethod: 'cash' | 'card' | 'mixed';
    requireCustomer: boolean;
    allowWalkIn: boolean;
    receiptPrinter: string;
  };
  payments: Record<PaymentMethodKey, boolean>;
  tax: {
    name: string;
    percent: number;
    inclusive: boolean;
    taxableCategories: string[];
  };
  labels: {
    defaultSize: string;         // id of a built-in preset or a custom size
    customSizes: LabelSize[];    // user-added sizes, merged with the built-ins
    barcodeFormat: 'CODE128' | 'EAN13';
    qrContent: 'sku' | 'id' | 'url' | 'imei';
    marginMm: number;
    density: number;       // Zebra ^MD darkness (-30..30)
    // Content padding + push-down offset for the non-Dymo (inch/ZP 450) HTML
    // label templates — self-serve tuning knobs since getting these right has
    // taken several rounds of physical print calibration. Undefined/omitted
    // means "use the built-in default" (labelLayout.ts / shelf/PDF paths each
    // fall back sensibly); Dymo labels keep their own separately-tuned constants.
    paddingMm?: number;
    // Shifts the whole text block (org/code/device/sub/serial) down from the
    // top, via plain `padding-top` in labelBody (justify-content:flex-start,
    // not centered). Two earlier mechanisms — a CSS `transform`, then a
    // margin-top/negative-margin-bottom cancellation trick — each passed
    // every automated check but were confirmed by physical prints to have
    // ZERO visible effect on the real ZP 450 output; label-printer drivers
    // commonly flatten HTML through a simplified box-model-only renderer
    // that doesn't implement the layout interactions either of those relied
    // on. padding-top is a fundamental box-model property with no such
    // dependency. Clamped to [0, 2.5]; overshooting just visually clips the
    // last line instead of shrinking the whole label.
    contentPushDownMm?: number;
    // Gap between content lines (org/code/device/sub/serial) on the non-Dymo
    // templates. Physically-confirmed known-good default is 1.1mm (undefined
    // here). Clamped to [0, 1.5] — 0 is a valid "tightly packed" choice;
    // values above ~1.5-1.6 have been confirmed to overcrowd the 2×1" label
    // and can re-trigger the browser's print auto-shrink-to-fit. Clamped both
    // at the Settings input and defensively in labelBody itself.
    lineSpacingMm?: number;
  };
  customers: {
    requirePhone: boolean;
    requireEmail: boolean;
    duplicateDetection: boolean;
    defaultTags: string[];
  };
  dashboard: {
    widgets: Record<string, boolean>;
    landingView: ViewState;
    analyticsRange: 'today' | 'yesterday' | 'last7' | 'month' | 'year';
  };
  appearance: {
    theme: ThemeMode;
  };
  backups: {
    enabled: boolean;                  // opt-in: run the scheduled Cloud Function for this workspace
    frequency: 'daily' | 'weekly';     // how often the automated snapshot is taken
    retention: number;                 // how many past automated backups to keep (older ones auto-deleted)
  };
  operations: {
    /**
     * THE COUNTER KIOSK's link. An unguessable token (domain/buildShare.ts's
     * generator) that identifies the workspace to the showroom callable. The
     * tablet has no account signed into it and holds no credential — the token
     * is the whole of it, which is why it is long and revocable.
     */
    kioskToken?: string;
    kioskTokenCreatedAt?: number;
    /**
     * THE REPAIR PRICE LIST. There was none: repairs were priced per ticket,
     * so the kiosk had nothing to show and staff quoting somebody had nothing
     * to read off. Owner-editable.
     */
    repairPrices?: RepairPrice[];
    /** What the shop warrants its repair work for, shown beside the list. */
    repairWarrantyDays?: number;
    /** TRADE-IN RANGES — what the shop pays. Never a firm number. */
    tradeInRanges?: TradeInRange[];
    /**
     * EXPECTED GAME PERFORMANCE, PER GPU (domain/gpuPerformance.ts).
     *
     * One table for the whole shop, filled a card at a time and confirmed by a
     * human, so every build with the same card quotes the same figures. The AI
     * only proposes; nothing reaches this list without the owner pressing save.
     */
    gpuPerformance?: GpuPerformanceRow[];
    /**
     * HOW MANY AI REQUESTS THE WORKSPACE MAY MAKE IN A DAY.
     *
     * Enforced server-side (functions/src/ai/usage.ts) — a client-side cap is
     * a suggestion. This is the thing that stops a runaway loop costing the
     * shop money overnight, so it is never off: the callable clamps whatever
     * is stored here into a sane range rather than trusting it.
     */
    aiDailyCallCap?: number;
    openingFloatDefault: number;       // default opening cash float pre-filled on the reconciliation screen
    voidWindowDays: number;            // how many days after a sale it can still be voided (0 = same day only)
    returnRestockingFeePercent: number;// default restocking fee % pre-filled when processing a return (0 = none)
    agingInventoryDays: number;        // unsold-device age (days) that triggers the aging-inventory alert
    staleLayawayDays: number;          // open-layaway age (days) that flags it as stale/needing follow-up
    autoLockMinutes: number;           // idle minutes before the auto-lock screen appears; 0 = never (must be chosen explicitly)
    // The day the shop's books start (YYYY-MM-DD). Reports, profit, expense
    // totals and alerts ignore anything dated before it — the partial data
    // from before the system was in full use would otherwise make every
    // total look wrong.
    //
    // NOTHING IS DELETED, and nothing is hidden: inventory, customers,
    // repairs and each individual sale/expense record stay fully visible and
    // searchable. This clamps TOTALS only (domain/dates.ts's
    // clampToBooksStart).
    //
    // UNSET (the default) means no clamp at all — every existing workspace
    // behaves exactly as it does today until an owner sets this.
    booksStartDate?: string;
    // Break reasons the shop PAYS through — those breaks still count as paid
    // hours (domain/timeclock.ts's workedMs). Empty (the default) is exactly
    // today's behaviour: every break is deducted from pay.
    //
    // The bug this exists for: this owner pays through lunch, so deducting
    // all break time underpaid every staff member who honestly punched one.
    // Staff still punch EVERY break either way, so the record is kept — only
    // the pay treatment differs, and it is decided per break by its reason.
    paidBreakReasons?: BreakReason[];
    /**
     * A CEILING ON PAID BREAK TIME PER SHIFT, in minutes, across every paid
     * reason (domain/timeclock.ts's PaidBreakPolicy).
     *
     * THE GAP IT CLOSES: `paidBreakMs` had no limit, so with lunch marked paid
     * a 90-minute lunch was 90 paid minutes and two lunches in one shift were
     * both paid in full. Nobody had to do anything wrong for that — it was
     * what the setting above meant on its own.
     *
     * 0 OR UNSET MEANS NO CAP, which is today's behaviour exactly: every
     * existing workspace is unchanged until an owner sets the number. It is
     * NOT seeded in DEFAULT_SETTINGS — the figure is the owner's, and 30 lives
     * in the Settings UI as the obvious value rather than in the maths.
     *
     * PER SHIFT, not per calendar day. A cap is a policy about one sitting,
     * and somebody who clocks out and back in has genuinely worked two.
     */
    paidBreakCapMinutes?: number;
    // When the paid-break setting last changed — the reason list OR the cap.
    // Only used to date the "figures recalculated" note on a pay period; the
    // setting itself is the list plus the cap. One date for one setting, so
    // the note reads the same whichever half of it moved.
    paidBreakReasonsUpdatedAt?: number;
    /**
     * SHOP SHORTHAND FOR MODEL NAMES — "15pm" meaning "iPhone 15 Pro Max".
     *
     * Here rather than in code because these are the OWNER'S words and they
     * change with every phone generation; hardcoding them would mean a code
     * change each September. Seeded with a handful of obvious ones
     * (SEED_MODEL_ALIASES) so it works the day it ships, and the point is that
     * he adds his own.
     *
     * Used by the AI assistant's question parser
     * (functions/src/ai/countPolicy.ts's expandAliases). The expansion is
     * ADDITIVE: it gives a question a second way to match, and never rewrites
     * the words, so an alias cannot change the meaning of a question that
     * already worked.
     */
    modelAliases?: { alias: string; model: string }[];
    // A SHIFT LONGER THAN THIS IS FLAGGED FOR A HUMAN TO LOOK AT, in hours.
    //
    // The incident: the shop's internet dropped overnight, clock-outs never
    // reached Firebase, and one shift ended up CLOSED with a wrong clock-out
    // at 20.94 h against a real 6.5 h. It tripped none of the existing
    // payroll flags — those catch open shifts, corrected shifts and missing
    // rates — so a ~14 h overstatement, roughly $245, reached payout looking
    // completely ordinary.
    //
    // 14 hours by default: past any plausible rostered shift including a long
    // Saturday with setup and close, comfortably under the ~20 h that a
    // forgotten overnight clock-out produces, and clear of a legitimate
    // 12-hour day so the flag does not cry wolf on shops that run those.
    //
    // INFORMATIONAL ONLY. It never blocks approval and never edits anything:
    // somebody may genuinely have worked a long day, and a flag that stops
    // payroll would be worked around within a week.
    longShiftHours?: number;
    // FLOOR PRICE (domain/priceFloor.ts). A device must sell for at least
    // cost + percent AND cost + dollars — whichever is higher, since each
    // guards a different worry. Both unset = no floor, which is exactly
    // today's behaviour.
    minMarginPercent?: number;
    minMarginDollars?: number;
    // WARRANTY ON WHAT THE SHOP SELLS (domain/warranty.ts). The shop gives 90
    // days on devices and nothing on accessories; both are owner-editable and
    // both are overridable per line in the cart. Stamped at checkout, never
    // recomputed afterwards — see the module.
    deviceWarrantyDays?: number;
    accessoryWarrantyDays?: number;
    // What an hour of PC-build labour is costed at (domain/pcBuild.ts). The
    // rate is SNAPSHOTTED onto each labour entry when logged, so changing this
    // never reprices a build that was already costed.
    buildLabourRate?: number;
  };
  // Owner-configurable pay-period schedule (domain/timeclock.ts's payPeriodFor/
  // recentPayPeriods read these instead of the old hardcoded constants).
  // Defaults match the previous hardcoded values exactly, so nothing changes
  // for a workspace until the owner actually edits this.
  payroll: {
    cycle: PayCycle;      // 'weekly' | 'biweekly' — see domain/timeclock.ts's PAY_CYCLE_DAYS
    anchorISO: string;    // YYYY-MM-DD — the start date of a period under the CURRENT cycle
  };
  // Owner-editable expense categories (domain/expenses.ts's ExpenseCategory) —
  // the seeded defaults cover a typical repair shop; owner can add/rename/
  // archive from here. `excludeFromPL` (Wages by default) keeps a category
  // out of net profit without deleting it, since it's already accounted for
  // elsewhere (payroll).
  expenses: {
    categories: ExpenseCategory[];
  };
  // Google review requests (domain/reviews.ts). Hidden entirely in the UI
  // until reviewLink is set — never send a broken/placeholder link.
  reviews: {
    reviewLink: string;               // the shop's Google review URL; '' = feature hidden
    template: string;                 // supports {shopName}, {name} and {link} placeholders
    autoPromptOnComplete: boolean;    // prompt automatically at pickup/checkout — default OFF
    repeatWindowDays: number;         // never re-request the same customer within this many days
  };
}

export const DASHBOARD_WIDGETS = ['periods', 'inventory', 'repairs', 'recentSales', 'lowStock', 'topPlatforms'] as const;
export const CURRENCIES = ['CAD', 'USD', 'EUR', 'GBP', 'AUD'];
export const TIME_ZONES = ['America/Toronto', 'America/New_York', 'America/Chicago', 'America/Denver', 'America/Los_Angeles', 'America/Vancouver', 'UTC', 'Europe/London'];

const STATUS_COLORS = ['slate', 'indigo', 'amber', 'orange', 'blue', 'purple', 'emerald', 'teal', 'rose'];
export const STATUS_COLOR_OPTIONS = STATUS_COLORS;
const defaultStatusColor: Record<string, string> = {
  received: 'slate', diagnosing: 'indigo', waiting_approval: 'amber', waiting_parts: 'orange',
  in_repair: 'blue', testing: 'purple', ready_pickup: 'emerald', completed: 'emerald', picked_up: 'teal', cancelled: 'rose',
};

export const DEFAULT_SETTINGS: AppSettings = {
  general: {
    storeName: 'FlipThatTech', logoUrl: '', address: '', phone: '', email: '', website: '',
    businessNumber: '', currency: 'CAD', timeZone: 'America/Toronto', dateFormat: 'YYYY-MM-DD',
  },
  repairStatuses: REPAIR_STATUSES.map(s => ({ key: s.value, label: s.label, color: defaultStatusColor[s.value] || 'slate' })),
  checkout: { defaultPaymentMethod: 'cash', requireCustomer: true, allowWalkIn: true, receiptPrinter: '' },
  payments: { cash: true, card: true, mixed: true, etransfer: true, storeCredit: false },
  tax: { name: 'HST', percent: 13, inclusive: false, taxableCategories: ['device', 'accessory'] },
  labels: { defaultSize: 'dymo-36x89', customSizes: [], barcodeFormat: 'CODE128', qrContent: 'sku', marginMm: 1, density: 0 },
  customers: { requirePhone: false, requireEmail: false, duplicateDetection: true, defaultTags: ['VIP', 'Wholesale', 'Business'] },
  dashboard: { widgets: Object.fromEntries(DASHBOARD_WIDGETS.map(w => [w, true])), landingView: 'dashboard', analyticsRange: 'today' },
  appearance: { theme: 'system' },
  backups: { enabled: false, frequency: 'daily', retention: 14 },
  operations: { gpuPerformance: [], aiDailyCallCap: DEFAULT_DAILY_AI_CALLS, openingFloatDefault: 0, voidWindowDays: 0, returnRestockingFeePercent: 0, agingInventoryDays: 30, staleLayawayDays: 60, autoLockMinutes: 4, booksStartDate: '', paidBreakReasons: [], longShiftHours: DEFAULT_LONG_SHIFT_HOURS, modelAliases: SEED_MODEL_ALIASES, deviceWarrantyDays: 90, accessoryWarrantyDays: 0, buildLabourRate: 15, repairWarrantyDays: 30, repairPrices: [], tradeInRanges: [] },
  payroll: { cycle: 'biweekly', anchorISO: PAY_PERIOD_ANCHOR },
  expenses: { categories: DEFAULT_EXPENSE_CATEGORIES },
  reviews: {
    reviewLink: '',
    template: "Hi {name}, thanks for choosing {shopName}! If you have a minute, we'd really appreciate a quick Google review: {link}",
    autoPromptOnComplete: false,
    repeatWindowDays: 90,
  },
};

// Deep-merge a stored partial over the defaults (one level per section is enough).
export function mergeSettings(partial?: DeepPartial<AppSettings>): AppSettings {
  const d = DEFAULT_SETTINGS;
  if (!partial) return d;
  return {
    general: { ...d.general, ...partial.general },
    repairStatuses: partial.repairStatuses && partial.repairStatuses.length ? partial.repairStatuses as RepairStatusConfig[] : d.repairStatuses,
    checkout: { ...d.checkout, ...partial.checkout },
    payments: { ...d.payments, ...partial.payments },
    tax: { ...d.tax, ...partial.tax, taxableCategories: partial.tax?.taxableCategories ?? d.tax.taxableCategories },
    labels: { ...d.labels, ...partial.labels, customSizes: (partial.labels?.customSizes as LabelSize[] | undefined) ?? d.labels.customSizes },
    customers: { ...d.customers, ...partial.customers, defaultTags: partial.customers?.defaultTags ?? d.customers.defaultTags },
    dashboard: { ...d.dashboard, ...partial.dashboard, widgets: { ...d.dashboard.widgets, ...partial.dashboard?.widgets } },
    appearance: { ...d.appearance, ...partial.appearance },
    backups: { ...d.backups, ...partial.backups },
    operations: {
      ...d.operations, ...partial.operations,
      // Lists are replaced wholesale, like every other list above: a
      // DeepPartial row is not a usable RepairPrice/TradeInRange.
      repairPrices: (partial.operations?.repairPrices as RepairPrice[] | undefined) ?? d.operations.repairPrices,
      tradeInRanges: (partial.operations?.tradeInRanges as TradeInRange[] | undefined) ?? d.operations.tradeInRanges,
      gpuPerformance: (partial.operations?.gpuPerformance as GpuPerformanceRow[] | undefined) ?? d.operations.gpuPerformance,
      // An array setting: a stored list REPLACES the seeds rather than merging
      // with them, so removing a seeded alias actually removes it.
      modelAliases: (partial.operations?.modelAliases as { alias: string; model: string }[] | undefined) ?? d.operations.modelAliases,
    },
    payroll: { ...d.payroll, ...partial.payroll },
    expenses: {
      ...d.expenses, ...partial.expenses,
      categories: (partial.expenses?.categories as ExpenseCategory[] | undefined)?.length ? partial.expenses!.categories as ExpenseCategory[] : d.expenses.categories,
    },
    reviews: { ...d.reviews, ...partial.reviews },
  };
}

type DeepPartial<T> = { [K in keyof T]?: T[K] extends object ? DeepPartial<T[K]> : T[K] };
