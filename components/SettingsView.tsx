import React, { useEffect, useMemo, useState } from 'react';
import {
  Store, Building2, Wrench, ShoppingCart, Percent, Tag, Contact, LayoutDashboard,
  Palette, ShieldCheck, DatabaseBackup, Info, Save, RotateCcw, Check, Lock, Plus, Trash2,
  Download, RefreshCw, Loader2, CalendarClock, SlidersHorizontal, Copy, DollarSign, Archive, ArchiveRestore, Star,
  Monitor, ExternalLink, AlertTriangle, Gauge, Plug,
} from 'lucide-react';
import { Role, Permission, BreakReason } from '../types';
import {
  AppSettings, ThemeMode, PaymentMethodKey, CURRENCIES, TIME_ZONES,
  DASHBOARD_WIDGETS, STATUS_COLOR_OPTIONS, LabelSize, mergeLabelSizes, RepairPrice, TradeInRange,
  DEFAULT_DAILY_AI_CALLS, MIN_DAILY_AI_CALLS, MAX_DAILY_AI_CALLS,
  DEFAULT_LONG_SHIFT_HOURS, MIN_LONG_SHIFT_HOURS, MAX_LONG_SHIFT_HOURS,
} from '../domain/settings';
import { AiUsagePanel } from './AiUsagePanel';
import { ModelAliasesPanel } from './ModelAliasesPanel';
import { newShareToken } from '../domain/buildShare';
import { kioskUrl, TRADE_IN_CONDITIONS } from '../domain/showroom';
import { PayCycle, PAY_CYCLE_LABEL, BREAK_REASONS, PaidBreakPolicy, paidBreakRuleNote } from '../domain/timeclock';
import { ExpenseCategory } from '../domain/expenses';
import { newId } from '../domain/ids';
import { MAX_PUSH_DOWN_MM } from '../services/labelLayout';
import { ROLE_PERMISSIONS, ROLE_LABEL } from '../services/rbac';
import { REPAIR_STATUS_LABEL } from '../domain/repairs';
import { formatPhoneInput } from '../domain/phone';
import { STATUS_PAGE_ORIGIN } from '../domain/statusLink';
import { useIsMobile } from '../hooks/useMediaQuery';
import { SettingsSection, SettingsCard, SettingsToggle, SettingsSelect, SettingsTextField } from './settingsPrimitives';
import { selectOnFocus } from '../hooks/selectOnFocus';
import { GpuPerformanceSettings } from './GpuPerformanceSettings';
import { DeviceMode, REGISTER_IDLE_SECONDS, REGISTER_IDLE_MIN_SECONDS, REGISTER_IDLE_MAX_SECONDS } from '../domain/registerMode';
import { readDeviceMode, writeDeviceMode } from '../services/registerMode';
import { BackupFileMeta } from '../services/backupStorage';

// The centralized Settings module. Owners configure the whole business here —
// store profile, repairs, checkout/payments, taxes, labels, customers,
// dashboard, appearance, roles and backups — without touching code. Values are
// held in a local draft and persisted (to Firestore) only when Save is pressed.

type SectionId =
  | 'general' | 'store' | 'repairs' | 'checkout' | 'taxes' | 'labels'
  | 'customers' | 'operations' | 'kiosk' | 'builds' | 'payroll' | 'expenses' | 'reviews' | 'dashboard' | 'appearance' | 'roles' | 'integrations' | 'data' | 'about';

const SECTIONS: { id: SectionId; label: string; icon: React.ReactNode }[] = [
  { id: 'general', label: 'General', icon: <Store className="w-4 h-4" /> },
  { id: 'store', label: 'Store Profile', icon: <Building2 className="w-4 h-4" /> },
  { id: 'repairs', label: 'Repairs', icon: <Wrench className="w-4 h-4" /> },
  { id: 'checkout', label: 'Checkout & Payments', icon: <ShoppingCart className="w-4 h-4" /> },
  { id: 'taxes', label: 'Taxes', icon: <Percent className="w-4 h-4" /> },
  { id: 'labels', label: 'Labels & Printing', icon: <Tag className="w-4 h-4" /> },
  { id: 'customers', label: 'Customers', icon: <Contact className="w-4 h-4" /> },
  { id: 'operations', label: 'Operations', icon: <SlidersHorizontal className="w-4 h-4" /> },
  { id: 'kiosk', label: 'Counter Kiosk', icon: <Monitor className="w-4 h-4" /> },
  { id: 'builds', label: 'PC Builds', icon: <Gauge className="w-4 h-4" /> },
  { id: 'payroll', label: 'Payroll', icon: <DollarSign className="w-4 h-4" /> },
  { id: 'expenses', label: 'Expense Categories', icon: <Archive className="w-4 h-4" /> },
  { id: 'reviews', label: 'Google Reviews', icon: <Star className="w-4 h-4" /> },
  { id: 'dashboard', label: 'Dashboard', icon: <LayoutDashboard className="w-4 h-4" /> },
  { id: 'appearance', label: 'Appearance', icon: <Palette className="w-4 h-4" /> },
  { id: 'roles', label: 'Security & Roles', icon: <ShieldCheck className="w-4 h-4" /> },
  { id: 'integrations', label: 'Integrations', icon: <Plug className="w-4 h-4" /> },
  { id: 'data', label: 'Data & Backups', icon: <DatabaseBackup className="w-4 h-4" /> },
  { id: 'about', label: 'About', icon: <Info className="w-4 h-4" /> },
];

const WIDGET_LABELS: Record<string, string> = {
  periods: 'Period summary cards', inventory: 'Inventory snapshot', repairs: 'Repairs snapshot',
  recentSales: 'Recent sales', lowStock: 'Low-stock alerts', topPlatforms: 'Top platforms',
};

const LANDING_OPTIONS: { value: string; label: string }[] = [
  { value: 'dashboard', label: 'Dashboard' },
  { value: 'grid', label: 'Inventory' },
  { value: 'pos', label: 'Quick Sale' },
  { value: 'repairs', label: 'Repairs' },
  { value: 'customers', label: 'Customers' },
];

interface Props {
  settings: AppSettings;
  onSave: (next: AppSettings) => void | Promise<void>;
  canManage: boolean;
  role: Role;
  appVersion?: string;
  backupSlot?: React.ReactNode;
  // Automated-backup history (owner-only). Provided by App from Cloud Storage.
  loadBackupHistory?: () => Promise<BackupFileMeta[]>;
  onDownloadBackup?: (path: string) => void;
  // Asked before a paid-break reason is ticked or un-ticked. App supplies it
  // because only App has the shifts, approvals and paid periods needed to say
  // how many periods actually recalculate — Settings must not guess at a
  // number that changes what people are paid. Returning false leaves the
  // setting alone. Omitted (e.g. in tests) means no confirm.
  confirmPaidBreakChange?: (next: PaidBreakPolicy) => boolean;
  /** Needed to read this workspace's AI usage counters (owner-only). */
  workspaceId?: string;
  /**
   * The stores panel (components/LocationsPanel.tsx). Passed in as a slot like
   * backupSlot, so this file stays free of the Firestore writes and the
   * backfill runner it needs.
   */
  locationsSlot?: React.ReactNode;
  /**
   * The integrations panel (components/ShopifyPanel.tsx). A slot for the same
   * reason `locationsSlot` is one: it calls a Cloud Function and subscribes
   * to a Firestore document, and this file stays free of both.
   *
   * Absent for anyone but the owner, so the section is not merely empty for
   * other roles — it is not in the nav at all.
   */
  integrationsSlot?: React.ReactNode;
}

export const SettingsView: React.FC<Props> = ({ settings, onSave, canManage, role, appVersion = '1.0.0', backupSlot, loadBackupHistory, onDownloadBackup, confirmPaidBreakChange, workspaceId, locationsSlot, integrationsSlot }) => {
  const isMobile = useIsMobile();
  const [active, setActive] = useState<SectionId>('general');
  const [draft, setDraft] = useState<AppSettings>(settings);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);

  // Keep the draft in sync if the persisted settings change underneath us
  // (e.g. another device saved) — but only when there are no local edits.
  const dirty = useMemo(() => JSON.stringify(draft) !== JSON.stringify(settings), [draft, settings]);
  React.useEffect(() => { if (!dirty) setDraft(settings); /* eslint-disable-next-line */ }, [settings]);

  // Section-scoped updater: patch(section, partialFields)
  const patch = <K extends keyof AppSettings>(section: K, value: Partial<AppSettings[K]>) =>
    setDraft(d => ({ ...d, [section]: { ...(d[section] as object), ...value } }));

  const handleSave = async () => {
    if (!canManage) return;
    setBusy(true);
    try {
      await onSave(draft);
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
    } finally { setBusy(false); }
  };

  const readOnly = !canManage;

  return (
    <div className="max-w-6xl mx-auto px-3 sm:px-6 py-4 sm:py-6">
      <div className="flex items-start justify-between gap-3 mb-5">
        <div>
          <h1 className="text-2xl font-bold text-slate-800 dark:text-slate-100">Settings</h1>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-0.5">Configure your business without touching code.</p>
        </div>
        {!readOnly && (
          <div className="flex items-center gap-2 shrink-0">
            {dirty && (
              <button onClick={() => setDraft(settings)}
                className="hidden sm:flex items-center gap-1.5 px-3 py-2 text-sm text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg">
                <RotateCcw className="w-4 h-4" /> Reset
              </button>
            )}
            <button onClick={handleSave} disabled={!dirty || busy}
              className="flex items-center gap-2 px-4 py-2 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-40 disabled:cursor-not-allowed text-white rounded-lg text-sm font-medium shadow-sm transition-colors">
              {saved ? <Check className="w-4 h-4" /> : <Save className="w-4 h-4" />}
              {saved ? 'Saved' : 'Save changes'}
            </button>
          </div>
        )}
      </div>

      {readOnly && (
        <div className="mb-4 flex items-center gap-2 text-sm text-amber-700 dark:text-amber-400 bg-amber-50 dark:bg-amber-900/10 border border-amber-200 dark:border-amber-900/30 rounded-lg px-3 py-2">
          <Lock className="w-4 h-4 shrink-0" /> You have read-only access. Only owners can change settings.
        </div>
      )}

      <div className="flex flex-col md:flex-row gap-5">
        {/* Sidebar (desktop) / horizontal chip scroller (mobile) */}
        <nav className={isMobile
          ? 'flex gap-2 overflow-x-auto -mx-3 px-3 pb-1 no-scrollbar'
          : 'w-56 shrink-0 space-y-1'}>
          {/* Integrations is OWNER-ONLY and slot-driven: no slot, no entry,
              rather than a section that opens on nothing. */}
          {SECTIONS.filter(s => s.id !== 'integrations' || (role === 'owner' && !!integrationsSlot)).map(s => (
            <button key={s.id} onClick={() => setActive(s.id)}
              className={`flex items-center gap-2 rounded-lg text-sm font-medium transition-colors whitespace-nowrap ${
                isMobile ? 'px-3 py-2 shrink-0' : 'w-full px-3 py-2'
              } ${active === s.id
                ? 'bg-indigo-50 text-indigo-700 dark:bg-indigo-900/30 dark:text-indigo-300'
                : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'}`}>
              {s.icon}<span>{s.label}</span>
            </button>
          ))}
        </nav>

        {/* Active section */}
        <div className="flex-1 min-w-0">
          <fieldset disabled={readOnly} className={readOnly ? 'opacity-70' : ''}>
            {active === 'general' && (
              <>
                <GeneralSection draft={draft} patch={patch} />
                {/* OWNER-ONLY, and placed under General because it seeds from
                    the store name and address right above it. Multi-store
                    stage 1 — nothing else in the app asks for a location. */}
                {role === 'owner' && locationsSlot}
              </>
            )}
            {active === 'store' && <StoreSection draft={draft} patch={patch} />}
            {active === 'repairs' && <RepairsSection draft={draft} setDraft={setDraft} />}
            {active === 'checkout' && <CheckoutSection draft={draft} patch={patch} togglePay={(k, v) => patch('payments', { [k]: v } as any)} />}
            {active === 'taxes' && <TaxesSection draft={draft} patch={patch} />}
            {active === 'labels' && <LabelsSection draft={draft} patch={patch} />}
            {active === 'customers' && <CustomersSection draft={draft} patch={patch} />}
            {active === 'operations' && <OperationsSection draft={draft} patch={patch} confirmPaidBreakChange={confirmPaidBreakChange} canManage={canManage} workspaceId={workspaceId} />}
            {active === 'kiosk' && <KioskSection draft={draft} patch={patch} />}
            {active === 'builds' && <BuildsSection draft={draft} patch={patch} />}
            {active === 'payroll' && <PayrollSection draft={draft} patch={patch} />}
            {active === 'expenses' && <ExpenseCategoriesSection draft={draft} patch={patch} />}
            {active === 'reviews' && <ReviewsSection draft={draft} patch={patch} />}
            {active === 'dashboard' && <DashboardSection draft={draft} patch={patch} />}
            {active === 'appearance' && <AppearanceSection draft={draft} patch={patch} />}
            {active === 'integrations' && role === 'owner' && integrationsSlot}
            {active === 'roles' && <RolesSection />}
            {active === 'data' && <DataSection draft={draft} patch={patch} backupSlot={backupSlot} loadBackupHistory={loadBackupHistory} onDownloadBackup={onDownloadBackup} />}
            {active === 'about' && <AboutSection appVersion={appVersion} role={role} />}
          </fieldset>

          {/* Sticky mobile save bar */}
          {!readOnly && dirty && isMobile && (
            <div className="sticky bottom-0 mt-4 -mx-3 px-3 py-3 bg-white/90 dark:bg-slate-950/90 backdrop-blur border-t border-slate-200 dark:border-slate-800 safe-b flex gap-2">
              <button onClick={() => setDraft(settings)} className="px-4 py-2.5 text-sm text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700 rounded-lg">Reset</button>
              <button onClick={handleSave} disabled={busy} className="flex-1 flex items-center justify-center gap-2 px-4 py-2.5 bg-indigo-600 text-white rounded-lg text-sm font-medium">
                {saved ? <Check className="w-4 h-4" /> : <Save className="w-4 h-4" />} {saved ? 'Saved' : 'Save changes'}
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

/* ------------------------------ Sections ------------------------------ */

type PatchFn = <K extends keyof AppSettings>(section: K, value: Partial<AppSettings[K]>) => void;

const GeneralSection: React.FC<{ draft: AppSettings; patch: PatchFn }> = ({ draft, patch }) => (
  <SettingsSection title="General" description="Core identity and regional formatting.">
    <SettingsCard>
      <SettingsTextField label="Store name" value={draft.general.storeName} onChange={v => patch('general', { storeName: v })} placeholder="FlipThatTech" />
      <SettingsSelect label="Currency" value={draft.general.currency} onChange={v => patch('general', { currency: v })}
        options={CURRENCIES.map(c => ({ value: c, label: c }))} />
      <SettingsSelect label="Time zone" value={draft.general.timeZone} onChange={v => patch('general', { timeZone: v })}
        options={TIME_ZONES.map(t => ({ value: t, label: t }))} />
      <SettingsSelect label="Date format" value={draft.general.dateFormat} onChange={v => patch('general', { dateFormat: v as any })}
        options={[
          { value: 'YYYY-MM-DD', label: 'YYYY-MM-DD (2026-07-20)' },
          { value: 'MM/DD/YYYY', label: 'MM/DD/YYYY (07/20/2026)' },
          { value: 'DD/MM/YYYY', label: 'DD/MM/YYYY (20/07/2026)' },
        ]} />
    </SettingsCard>
  </SettingsSection>
);

const StoreSection: React.FC<{ draft: AppSettings; patch: PatchFn }> = ({ draft, patch }) => (
  <SettingsSection title="Store Profile" description="Contact details used on receipts, labels and documents.">
    <SettingsCard>
      <SettingsTextField label="Address" value={draft.general.address} onChange={v => patch('general', { address: v })} placeholder="123 Main St, Toronto, ON" />
      <SettingsTextField label="Phone" type="tel" value={draft.general.phone} onChange={v => patch('general', { phone: formatPhoneInput(v) })} placeholder="(555) 123-4567" />
      <SettingsTextField label="Email" type="email" value={draft.general.email} onChange={v => patch('general', { email: v })} placeholder="shop@flipthattech.com" />
      <SettingsTextField label="Website" type="url" value={draft.general.website} onChange={v => patch('general', { website: v })} placeholder="https://flipthattech.com" />
      <SettingsTextField label="Business / tax number" value={draft.general.businessNumber} onChange={v => patch('general', { businessNumber: v })} placeholder="Optional" />
      <SettingsTextField label="Logo URL" value={draft.general.logoUrl} onChange={v => patch('general', { logoUrl: v })} hint="Shown on documents where supported." placeholder="https://…/logo.png" />
    </SettingsCard>
  </SettingsSection>
);

const RepairsSection: React.FC<{ draft: AppSettings; setDraft: React.Dispatch<React.SetStateAction<AppSettings>> }> = ({ draft, setDraft }) => {
  const move = (i: number, dir: -1 | 1) => setDraft(d => {
    const arr = [...d.repairStatuses];
    const j = i + dir;
    if (j < 0 || j >= arr.length) return d;
    [arr[i], arr[j]] = [arr[j], arr[i]];
    return { ...d, repairStatuses: arr };
  });
  const setField = (i: number, f: 'label' | 'color', v: string) => setDraft(d => {
    const arr = d.repairStatuses.map((s, k) => k === i ? { ...s, [f]: v } : s);
    return { ...d, repairStatuses: arr };
  });
  return (
    <SettingsSection title="Repairs" description="Rename and reorder repair statuses, and set their badge colors. The underlying workflow is unchanged.">
      <SettingsCard>
        <div className="space-y-2">
          {draft.repairStatuses.map((s, i) => (
            <div key={s.key} className="flex items-center gap-2">
              <div className="flex flex-col text-slate-300 dark:text-slate-600">
                <button type="button" aria-label="Move up" onClick={() => move(i, -1)} className="hover:text-slate-500 disabled:opacity-30" disabled={i === 0}>▲</button>
                <button type="button" aria-label="Move down" onClick={() => move(i, 1)} className="hover:text-slate-500 disabled:opacity-30" disabled={i === draft.repairStatuses.length - 1}>▼</button>
              </div>
              <input value={s.label} onChange={e => setField(i, 'label', e.target.value)}
                className="flex-1 min-w-0 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-sm text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-500" />
              <select value={s.color} onChange={e => setField(i, 'color', e.target.value)}
                className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-2 py-2 text-sm text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-500">
                {STATUS_COLOR_OPTIONS.map(c => <option key={c} value={c}>{c}</option>)}
              </select>
              <span className="text-xs text-slate-400 w-16 hidden sm:block truncate" title={REPAIR_STATUS_LABEL[s.key]}>{s.key}</span>
            </div>
          ))}
        </div>
        <p className="text-xs text-slate-400 dark:text-slate-500 mt-3">Adding or removing statuses isn't supported — the set is fixed by the repair workflow. You can rename, recolor and reorder them.</p>
      </SettingsCard>
    </SettingsSection>
  );
};

const PAYMENT_LABELS: Record<PaymentMethodKey, string> = {
  cash: 'Cash', card: 'Card', mixed: 'Mixed (split)', etransfer: 'E-Transfer', storeCredit: 'Store credit',
};

const CheckoutSection: React.FC<{ draft: AppSettings; patch: PatchFn; togglePay: (k: PaymentMethodKey, v: boolean) => void }> = ({ draft, patch, togglePay }) => (
  <SettingsSection title="Checkout & Payments" description="Point-of-sale defaults and which payment methods are accepted.">
    <SettingsCard title="Checkout">
      <SettingsSelect label="Default payment method" value={draft.checkout.defaultPaymentMethod} onChange={v => patch('checkout', { defaultPaymentMethod: v as any })}
        options={[{ value: 'cash', label: 'Cash' }, { value: 'card', label: 'Card' }, { value: 'mixed', label: 'Mixed' }]} />
      <SettingsToggle label="Require a customer" hint="Prompt for a customer before completing a sale." checked={draft.checkout.requireCustomer} onChange={v => patch('checkout', { requireCustomer: v })} />
      <SettingsToggle label="Allow walk-in sales" hint="Permit sales without attaching a customer record." checked={draft.checkout.allowWalkIn} onChange={v => patch('checkout', { allowWalkIn: v })} />
      <SettingsTextField label="Receipt printer name" value={draft.checkout.receiptPrinter} onChange={v => patch('checkout', { receiptPrinter: v })} placeholder="Optional" />
    </SettingsCard>
    <SettingsCard title="Accepted payment methods">
      {(Object.keys(PAYMENT_LABELS) as PaymentMethodKey[]).map(k => (
        <SettingsToggle key={k} label={PAYMENT_LABELS[k]} checked={draft.payments[k]} onChange={v => togglePay(k, v)} />
      ))}
    </SettingsCard>
  </SettingsSection>
);

const TaxesSection: React.FC<{ draft: AppSettings; patch: PatchFn }> = ({ draft, patch }) => (
  <SettingsSection title="Taxes" description="Sales tax applied at checkout. The rate feeds the Quick Sale calculator.">
    <SettingsCard>
      <SettingsTextField label="Tax name" value={draft.tax.name} onChange={v => patch('tax', { name: v })} placeholder="HST" />
      <SettingsTextField label="Rate (%)" type="number" min={0} max={100} step={0.01} value={draft.tax.percent}
        onChange={v => patch('tax', { percent: Math.max(0, Math.min(100, parseFloat(v) || 0)) })} />
      <SettingsToggle label="Prices include tax" hint="Treat listed prices as tax-inclusive." checked={draft.tax.inclusive} onChange={v => patch('tax', { inclusive: v })} />
    </SettingsCard>
  </SettingsSection>
);

const LabelsSection: React.FC<{ draft: AppSettings; patch: PatchFn }> = ({ draft, patch }) => {
  const sizes = mergeLabelSizes(draft.labels.customSizes);
  const customSizes = sizes.filter(s => s.custom);
  const [form, setForm] = useState({ name: '', w: '', h: '', dymo: false });

  const dims = (s: LabelSize) => s.dymo
    ? `${(s.w * 25.4).toFixed(0)} × ${(s.h * 25.4).toFixed(0)} mm`
    : `${+s.w.toFixed(2)} × ${+s.h.toFixed(2)} in`;

  const addSize = () => {
    const w = parseFloat(form.w), h = parseFloat(form.h);
    const name = form.name.trim();
    if (!name || !(w > 0) || !(h > 0)) return;
    const base = 'custom-' + (name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'size');
    let id = base, n = 2;
    while (sizes.some(s => s.id === id)) id = `${base}-${n++}`;
    patch('labels', { customSizes: [...draft.labels.customSizes, { id, label: name, w, h, dymo: form.dymo, custom: true }] });
    setForm({ name: '', w: '', h: '', dymo: false });
  };
  const removeSize = (id: string) =>
    patch('labels', { customSizes: draft.labels.customSizes.filter(s => s.id !== id) });

  const fieldCls = 'w-full px-2.5 py-1.5 text-sm bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-md outline-none focus:ring-2 focus:ring-indigo-500 text-slate-900 dark:text-slate-100';

  return (
    <SettingsSection title="Labels & Printing" description="Defaults for the inventory and repair label printer.">
      <SettingsCard>
        <SettingsSelect label="Default label size" value={draft.labels.defaultSize} onChange={v => patch('labels', { defaultSize: v })}
          options={sizes.map(s => ({ value: s.id, label: `${s.label}${s.custom ? ' (custom)' : ''}` }))} />
        <SettingsSelect label="Barcode format" value={draft.labels.barcodeFormat} onChange={v => patch('labels', { barcodeFormat: v as any })}
          options={[{ value: 'CODE128', label: 'CODE128' }, { value: 'EAN13', label: 'EAN-13' }]} />
        <SettingsSelect label="QR encodes" value={draft.labels.qrContent} onChange={v => patch('labels', { qrContent: v as any })}
          options={[{ value: 'sku', label: 'SKU' }, { value: 'id', label: 'Item ID' }, { value: 'imei', label: 'IMEI / Serial' }, { value: 'url', label: 'Lookup URL' }]} />
        <SettingsTextField label="Margin (mm)" type="number" min={0} max={10} step={0.5} value={draft.labels.marginMm} onChange={v => patch('labels', { marginMm: parseFloat(v) || 0 })} />
        <SettingsTextField label="Print density (Zebra ^MD)" type="number" min={-30} max={30} step={1} value={draft.labels.density} onChange={v => patch('labels', { density: Math.round(parseFloat(v) || 0) })} hint="-30 (light) to 30 (dark)." />
      </SettingsCard>

      <SettingsCard title="Label content spacing" description="Fine-tune the ZP 450 (2×1&Prime;, 2×2&Prime;, 2×3&Prime;, 4×6&Prime;) label layout — Dymo labels are unaffected. Leave blank to use the built-in default.">
        <SettingsTextField label="Content padding (mm)" type="number" min={0} max={6} step={0.1}
          value={draft.labels.paddingMm ?? ''} placeholder="Default (2.0mm)"
          onChange={v => patch('labels', { paddingMm: v === '' ? undefined : (parseFloat(v) || 0) })}
          hint="Space around the label content on all sides." />
        <SettingsTextField label="Line spacing (mm)" type="number" min={0} max={1.5} step={0.1}
          value={draft.labels.lineSpacingMm ?? ''} placeholder="Default (1.1mm)"
          onChange={v => patch('labels', { lineSpacingMm: v === '' ? undefined : Math.min(1.5, Math.max(0, parseFloat(v) || 0)) })}
          hint="Gap between the org/code/device/sub/serial lines. 0 = tight, max 1.5 — higher values overflow the small labels and can re-trigger print shrink-to-fit." />
        <SettingsTextField label="Push content down (mm)" type="number" min={0} max={MAX_PUSH_DOWN_MM} step={0.05}
          value={draft.labels.contentPushDownMm ?? ''} placeholder="Default (0mm)"
          onChange={v => patch('labels', { contentPushDownMm: v === '' ? undefined : Math.min(MAX_PUSH_DOWN_MM, Math.max(0, parseFloat(v) || 0)) })}
          hint={`Shifts the whole text block down as one group, to close up whitespace below the last line — doesn't change the spacing between lines or font size. This is a ceiling (max ${MAX_PUSH_DOWN_MM}mm), not a guarantee: the actual amount applied is automatically capped per item so a fully-specified device (long name, storage/color, 15-digit IMEI) on the smallest label never gets cropped, even if that means less movement than you set here — shorter content (no storage/color, no serial) gets the full amount. A previous fixed ceiling (2.5mm, applied unconditionally) was confirmed by physical print comparison to crop content and appear to grow text size at higher values, even though this setting only ever emits a plain top offset — that's now handled per-item instead of by shrinking the ceiling for everyone.`} />
      </SettingsCard>

      <SettingsCard>
        <div className="py-2">
          <p className="text-sm font-medium text-slate-700 dark:text-slate-200">Label sizes</p>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">Built-in presets always available; add your own for a DYMO or Zebra printer. Dimensions are in inches (the DYMO toggle rotates content to fit portrait-fed address stock).</p>
        </div>
        <ul className="divide-y divide-slate-100 dark:divide-slate-800">
          {sizes.map(s => (
            <li key={s.id} className="flex items-center justify-between gap-3 py-2">
              <div className="min-w-0">
                <span className="text-sm text-slate-700 dark:text-slate-200">{s.label}</span>
                <span className="ml-2 text-xs text-slate-400">{dims(s)}{s.dymo ? ' · DYMO' : ''}</span>
              </div>
              {s.custom
                ? <button onClick={() => removeSize(s.id)} aria-label={`Remove ${s.label}`} title="Remove custom size" className="shrink-0 text-slate-400 hover:text-rose-500"><Trash2 className="w-4 h-4" /></button>
                : <span className="shrink-0 text-[10px] uppercase tracking-wide text-slate-400">Built-in</span>}
            </li>
          ))}
        </ul>
        <div className="mt-2 pt-3 border-t border-slate-100 dark:border-slate-800">
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400 mb-2">Add a custom size</p>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 items-end">
            <label className="col-span-2 sm:col-span-1 text-xs text-slate-500 dark:text-slate-400">Name
              <input value={form.name} onChange={e => setForm(f => ({ ...f, name: e.target.value }))} placeholder="e.g. 3 × 2 thermal" className={`${fieldCls} mt-0.5`} /></label>
            <label className="text-xs text-slate-500 dark:text-slate-400">Width (in)
              <input type="number" min={0} step={0.1} value={form.w} onChange={e => setForm(f => ({ ...f, w: e.target.value }))} placeholder="3" className={`${fieldCls} mt-0.5`} /></label>
            <label className="text-xs text-slate-500 dark:text-slate-400">Height (in)
              <input type="number" min={0} step={0.1} value={form.h} onChange={e => setForm(f => ({ ...f, h: e.target.value }))} placeholder="2" className={`${fieldCls} mt-0.5`} /></label>
            <label className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300 cursor-pointer h-9">
              <input type="checkbox" checked={form.dymo} onChange={e => setForm(f => ({ ...f, dymo: e.target.checked }))} className="rounded" /> DYMO-style
            </label>
          </div>
          <button onClick={addSize} disabled={!form.name.trim() || !(parseFloat(form.w) > 0) || !(parseFloat(form.h) > 0)}
            className="mt-3 inline-flex items-center gap-2 px-3 py-1.5 text-sm rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-40 text-white font-medium">
            <Plus className="w-4 h-4" /> Add size
          </button>
        </div>
      </SettingsCard>
    </SettingsSection>
  );
};

const CustomersSection: React.FC<{ draft: AppSettings; patch: PatchFn }> = ({ draft, patch }) => (
  <SettingsSection title="Customers" description="Required fields and CRM behavior.">
    <SettingsCard>
      <SettingsToggle label="Require phone number" checked={draft.customers.requirePhone} onChange={v => patch('customers', { requirePhone: v })} />
      <SettingsToggle label="Require email" checked={draft.customers.requireEmail} onChange={v => patch('customers', { requireEmail: v })} />
      <SettingsToggle label="Duplicate detection" hint="Warn when a new customer matches an existing phone or email." checked={draft.customers.duplicateDetection} onChange={v => patch('customers', { duplicateDetection: v })} />
      <SettingsTextField label="Default tags" hint="Comma-separated. Offered as quick-add tags." value={draft.customers.defaultTags.join(', ')}
        onChange={v => patch('customers', { defaultTags: v.split(',').map(t => t.trim()).filter(Boolean) })} />
    </SettingsCard>
  </SettingsSection>
);

const OperationsSection: React.FC<{ draft: AppSettings; patch: PatchFn; confirmPaidBreakChange?: (next: PaidBreakPolicy) => boolean; canManage?: boolean; workspaceId?: string }> = ({ draft, patch, confirmPaidBreakChange, canManage = false, workspaceId }) => (
  <SettingsSection title="Operations" description="Defaults and windows for the cash drawer, sale reversals and inventory alerts.">
    <SettingsCard>
      <SettingsTextField label="Default opening cash float ($)" type="number" min={0} step={0.01}
        hint="Pre-filled as the starting drawer cash on the daily reconciliation screen."
        value={draft.operations.openingFloatDefault}
        onChange={v => patch('operations', { openingFloatDefault: Math.max(0, parseFloat(v) || 0) })}
        onFocus={selectOnFocus} />
      <SettingsTextField label="Void window (days)" type="number" min={0} max={365} step={1}
        hint="How long after a sale it can still be voided. 0 = same calendar day only. Returns handle anything after this."
        value={draft.operations.voidWindowDays}
        onChange={v => patch('operations', { voidWindowDays: Math.max(0, Math.round(parseFloat(v) || 0)) })} />
      <SettingsTextField label="Default restocking fee (%)" type="number" min={0} max={100} step={0.01}
        hint="Pre-filled (as a % of the sale total) when processing a return. Still editable per return. 0 = none."
        value={draft.operations.returnRestockingFeePercent}
        onChange={v => patch('operations', { returnRestockingFeePercent: Math.max(0, Math.min(100, parseFloat(v) || 0)) })} />
      <SettingsTextField label="Aging inventory alert (days)" type="number" min={1} max={365} step={1}
        hint="An unsold device older than this triggers the aging-inventory notification."
        value={draft.operations.agingInventoryDays}
        onChange={v => patch('operations', { agingInventoryDays: Math.max(1, Math.round(parseFloat(v) || 1)) })} />
      <SettingsTextField label="Stale layaway alert (days)" type="number" min={1} max={365} step={1}
        hint="An open layaway older than this is flagged on the Layaways list as needing follow-up."
        value={draft.operations.staleLayawayDays}
        onChange={v => patch('operations', { staleLayawayDays: Math.max(1, Math.round(parseFloat(v) || 1)) })} />
      <SettingsTextField label="Long shift alert (hours)" type="number" min={MIN_LONG_SHIFT_HOURS} max={MAX_LONG_SHIFT_HOURS} step={1}
        hint="A single shift longer than this is flagged on Daily Hours and on the pay-period review before approval. It never blocks approval and never changes anyone's hours — it exists because a forgotten clock-out can close at 20 h and otherwise reach payout looking completely ordinary. Times on the Time Clock screen are shown in the shop's time zone (set under General)."
        value={draft.operations.longShiftHours ?? DEFAULT_LONG_SHIFT_HOURS}
        onChange={v => patch('operations', {
          longShiftHours: Math.max(MIN_LONG_SHIFT_HOURS, Math.min(MAX_LONG_SHIFT_HOURS, Math.round(parseFloat(v) || DEFAULT_LONG_SHIFT_HOURS))),
        })} />
      <SettingsTextField label="Books start date" type="date"
        hint="Reports, profit, expenses and alerts ignore anything before this date. Nothing is deleted — every sale, repair, customer and inventory record stays fully visible and searchable. Leave blank to include everything."
        value={draft.operations.booksStartDate || ''}
        onChange={v => patch('operations', { booksStartDate: v })} />
      {/* Owner-only, and it writes immediately rather than through Save —
          see the component for why it is not a workspace setting. */}
      <SettingsTextField label="Minimum margin (%)" type="number" min={0} max={500} step={1}
        hint="A device must sell for at least its cost plus this percentage. Staff never see the figure — a sale under it needs a manager or owner to approve. 0 = no percentage floor."
        value={draft.operations.minMarginPercent ?? 0}
        onChange={v => patch('operations', { minMarginPercent: Math.max(0, parseFloat(v) || 0) })} />
      <SettingsTextField label="Minimum margin ($)" type="number" min={0} step={0.01}
        hint="A device must also sell for at least its cost plus this amount. When both are set the HIGHER of the two applies. 0 = no dollar floor."
        value={draft.operations.minMarginDollars ?? 0}
        onChange={v => patch('operations', { minMarginDollars: Math.max(0, parseFloat(v) || 0) })} />
      <SettingsTextField label="Device warranty (days)" type="number" min={0} max={3650} step={1}
        hint="Default warranty on devices you sell. Can be changed per sale. It is stamped onto the sale line at checkout, so changing it here never alters a sale already made. 0 = sold as-is."
        value={draft.operations.deviceWarrantyDays ?? 90}
        onChange={v => patch('operations', { deviceWarrantyDays: Math.max(0, Math.round(parseFloat(v) || 0)) })} />
      <SettingsTextField label="Accessory warranty (days)" type="number" min={0} max={3650} step={1}
        hint="Default warranty on accessories. Can be changed per sale. 0 = sold as-is."
        value={draft.operations.accessoryWarrantyDays ?? 0}
        onChange={v => patch('operations', { accessoryWarrantyDays: Math.max(0, Math.round(parseFloat(v) || 0)) })} />
      {/* THE AI SPENDING LIMIT. Enforced server-side — the client's copy of
          this number decides nothing (functions/src/ai/usage.ts). */}
      <SettingsTextField label="Daily AI request limit" type="number" min={MIN_DAILY_AI_CALLS} max={MAX_DAILY_AI_CALLS} step={10}
        hint="How many AI requests this shop may make in a day — the assistant, listing writer, bulk entry and IMEI scanning together. Enforced on the server, so a runaway loop stops here rather than on next month's bill. Resets at midnight UTC."
        value={draft.operations.aiDailyCallCap ?? DEFAULT_DAILY_AI_CALLS}
        onChange={v => patch('operations', {
          aiDailyCallCap: Math.min(MAX_DAILY_AI_CALLS, Math.max(MIN_DAILY_AI_CALLS, Math.round(parseFloat(v) || DEFAULT_DAILY_AI_CALLS))),
        })} />
      {canManage && <AiUsagePanel workspaceId={workspaceId} cap={draft.operations.aiDailyCallCap ?? DEFAULT_DAILY_AI_CALLS} />}
      {/* The owner's own words for his models, plus the one-off re-index that
          lets older stock be counted. Next to the AI settings because that is
          the only thing that reads them. */}
      <ModelAliasesPanel
        value={draft.operations.modelAliases || []}
        onChange={v => patch('operations', { modelAliases: v })}
        canManage={canManage}
        workspaceId={workspaceId} />
      <SettingsTextField label="PC build labour rate ($/hr)" type="number" min={0} step={0.01}
        hint="Pre-filled when logging hours on a custom PC build. The rate is snapshotted onto each entry, so a later change never restates hours already logged."
        value={draft.operations.buildLabourRate ?? 15}
        onChange={v => patch('operations', { buildLabourRate: Math.max(0, parseFloat(v) || 0) })} />
      {canManage && <RegisterModeToggle />}
      <PaidBreakPicker
        value={draft.operations.paidBreakReasons || []}
        capMinutes={draft.operations.paidBreakCapMinutes || 0}
        confirmChange={confirmPaidBreakChange}
        // Stamped so a pay period approved under the previous setting can be
        // DATED as such rather than merely flagged. ONE date for the whole
        // paid-break setting — the reason list and the cap are two halves of
        // one promise, and the note reads the same whichever moved.
        onChange={(v, capMinutes) => patch('operations', {
          paidBreakReasons: v, paidBreakCapMinutes: capMinutes, paidBreakReasonsUpdatedAt: Date.now(),
        })} />
    </SettingsCard>
  </SettingsSection>
);

/* ----------------------------- Counter Kiosk ----------------------------- */

const rowInputCls =
  'min-w-0 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-2.5 py-1.5 text-sm ' +
  'text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-500';

/** Move one row of a list up or down; out-of-range moves are no-ops. */
function moved<T>(list: T[], i: number, dir: -1 | 1): T[] {
  const j = i + dir;
  if (j < 0 || j >= list.length) return list;
  const arr = [...list];
  [arr[i], arr[j]] = [arr[j], arr[i]];
  return arr;
}

const MoveButtons: React.FC<{ i: number; count: number; onMove: (dir: -1 | 1) => void }> = ({ i, count, onMove }) => (
  <div className="flex flex-col text-slate-300 dark:text-slate-600 shrink-0 leading-none">
    <button type="button" aria-label="Move up" disabled={i === 0} onClick={() => onMove(-1)} className="hover:text-slate-500 disabled:opacity-30">▲</button>
    <button type="button" aria-label="Move down" disabled={i === count - 1} onClick={() => onMove(1)} className="hover:text-slate-500 disabled:opacity-30">▼</button>
  </div>
);

/**
 * THE COUNTER KIOSK.
 *
 * Everything the tablet by the till shows, and the link that puts it there.
 * Three things live here because they are one job: the link, the repair price
 * list and the trade-in ranges. Two of those are ALSO used inside the shop —
 * the repair prices show on the Repairs screen for staff quoting somebody at
 * the counter — so they are ordinary settings, not kiosk-only decoration.
 */
const KioskSection: React.FC<{ draft: AppSettings; patch: PatchFn }> = ({ draft, patch }) => {
  const [copied, setCopied] = useState(false);
  const token = draft.operations.kioskToken || '';
  const url = token ? kioskUrl(STATUS_PAGE_ORIGIN, token) : '';
  const prices = draft.operations.repairPrices || [];
  const ranges = draft.operations.tradeInRanges || [];

  const setPrices = (next: RepairPrice[]) => patch('operations', { repairPrices: next });
  const setRanges = (next: TradeInRange[]) => patch('operations', { tradeInRanges: next });

  const generate = () => {
    // Generating a SECOND time is a rotation, not an addition: the tablet
    // holding the old link stops working the moment this is saved, which is
    // exactly what "revoke and re-issue" has to mean.
    if (token && !window.confirm('Generate a new link?\n\nThe tablet is using the current link. A new one stops the old link working as soon as you save, and the tablet will need the new address.')) return;
    patch('operations', { kioskToken: newShareToken(), kioskTokenCreatedAt: Date.now() });
    setCopied(false);
  };
  const revoke = () => {
    if (!window.confirm('Turn the kiosk off?\n\nThe link stops working as soon as you save. Nothing else changes — your prices and ranges stay exactly as they are.')) return;
    patch('operations', { kioskToken: '', kioskTokenCreatedAt: 0 });
    setCopied(false);
  };
  const copy = async () => {
    try { await navigator.clipboard.writeText(url); setCopied(true); setTimeout(() => setCopied(false), 2000); } catch { /* clipboard blocked — the link is on screen to read */ }
  };

  const addPrice = () => setPrices([...prices, { id: newId(), deviceModel: '', repairType: '', price: 0, active: true }]);
  const patchPrice = (id: string, v: Partial<RepairPrice>) => setPrices(prices.map(p => p.id === id ? { ...p, ...v } : p));
  const addRange = () => setRanges([...ranges, { id: newId(), deviceModel: '', condition: '', lowPrice: 0, highPrice: 0, active: true }]);
  const patchRange = (id: string, v: Partial<TradeInRange>) => setRanges(ranges.map(r => r.id === id ? { ...r, ...v } : r));

  return (
    <SettingsSection title="Counter Kiosk" description="A tablet on the counter customers browse themselves: what is in stock, what a repair costs, and what you pay for their old phone. No login, no prices you didn't put here, and nothing internal.">
      <SettingsCard title="Kiosk link" description="Open this address on the tablet. It needs no account — the link is the whole of it, which is why it is long and why you can replace it at any time.">
        {token ? (
          <>
            <div className="flex items-center gap-2 flex-wrap">
              <code className="flex-1 min-w-[220px] px-2.5 py-2 bg-slate-100 dark:bg-slate-800 rounded-lg text-xs text-slate-700 dark:text-slate-200 break-all">{url}</code>
              <button type="button" onClick={copy} className="flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium bg-indigo-600 hover:bg-indigo-700 text-white">
                {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />} {copied ? 'Copied' : 'Copy'}
              </button>
              <a href={url} target="_blank" rel="noopener noreferrer" className="flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300">
                <ExternalLink className="w-3.5 h-3.5" /> Preview
              </a>
            </div>
            <div className="flex items-center gap-2 mt-3">
              <button type="button" onClick={generate} className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300">
                <RefreshCw className="w-3.5 h-3.5" /> New link
              </button>
              <button type="button" onClick={revoke} className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-900/20">
                <Trash2 className="w-3.5 h-3.5" /> Turn kiosk off
              </button>
            </div>
            <p className="text-xs text-slate-400 dark:text-slate-500 mt-3">
              Anyone with this link sees the same page the tablet does — in-stock devices with their prices, your repair list and your trade-in ranges. Costs, margins, IMEIs, serials and customer details are never sent to it. Treat the link like the shop's front window: fine in public, but replace it if it ends up somewhere you didn't put it.
            </p>
          </>
        ) : (
          <div className="flex flex-col items-start gap-3">
            <p className="text-sm text-slate-500 dark:text-slate-400">The kiosk is off. Generate a link to switch it on.</p>
            <button type="button" onClick={generate} className="flex items-center gap-1.5 px-3 py-2 rounded-lg text-sm font-medium bg-indigo-600 hover:bg-indigo-700 text-white">
              <Plus className="w-4 h-4" /> Generate kiosk link
            </button>
          </div>
        )}
        <p className="text-xs text-amber-600 dark:text-amber-400 mt-3 flex items-start gap-1.5">
          <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
          Changes here — including the link itself — only take effect once you press Save changes.
        </p>
      </SettingsCard>

      <SettingsCard
        title="Repair prices"
        description="Shown on the kiosk, grouped by device, AND on the Repairs screen (Retail Tickets → Price list) so staff quoting somebody at the counter read the same numbers. Tick “from” where the price is a starting point — an unusual job costs more, and a flat number on a public screen becomes a promise.">
        <div className="space-y-2">
          {prices.map((p, i) => (
            <div key={p.id} className={`flex items-center gap-2 ${p.active === false ? 'opacity-50' : ''}`}>
              <MoveButtons i={i} count={prices.length} onMove={dir => setPrices(moved(prices, i, dir))} />
              <input value={p.deviceModel} placeholder="iPhone 13" onChange={e => patchPrice(p.id, { deviceModel: e.target.value })} className={`${rowInputCls} flex-1`} aria-label="Device model" />
              <input value={p.repairType} placeholder="Screen" onChange={e => patchPrice(p.id, { repairType: e.target.value })} className={`${rowInputCls} flex-1`} aria-label="Repair type" />
              <input type="number" min={0} step={0.01} value={p.price} onFocus={selectOnFocus} onChange={e => patchPrice(p.id, { price: Math.max(0, parseFloat(e.target.value) || 0) })} className={`${rowInputCls} w-24`} aria-label="Price" />
              <label className="flex items-center gap-1 text-xs text-slate-500 dark:text-slate-400 shrink-0" title="Show as “from $X” — a starting price">
                <input type="checkbox" checked={!!p.fromPrice} onChange={e => patchPrice(p.id, { fromPrice: e.target.checked })} /> from
              </label>
              <input value={p.turnaround || ''} placeholder="Same day" onChange={e => patchPrice(p.id, { turnaround: e.target.value })} className={`${rowInputCls} w-28 hidden sm:block`} aria-label="Turnaround" />
              <button type="button" aria-label={p.active === false ? 'Show on the kiosk' : 'Hide from the kiosk'} title={p.active === false ? 'Hidden — click to show' : 'Showing — click to hide'}
                onClick={() => patchPrice(p.id, { active: p.active === false })} className="p-1.5 text-slate-400 hover:text-indigo-600 shrink-0">
                {p.active === false ? <ArchiveRestore className="w-4 h-4" /> : <Archive className="w-4 h-4" />}
              </button>
              <button type="button" aria-label="Delete" onClick={() => setPrices(prices.filter(x => x.id !== p.id))} className="p-1.5 text-slate-400 hover:text-rose-600 shrink-0"><Trash2 className="w-4 h-4" /></button>
            </div>
          ))}
          {prices.length === 0 && <p className="text-sm text-slate-400 dark:text-slate-500 py-2">No repair prices yet. The kiosk simply leaves the Repairs section out until there is one.</p>}
        </div>
        <button type="button" onClick={addPrice} className="flex items-center gap-1.5 mt-3 px-3 py-1.5 rounded-lg text-xs font-medium bg-indigo-600 hover:bg-indigo-700 text-white"><Plus className="w-3.5 h-3.5" /> Add repair price</button>
        <div className="mt-4 pt-3 border-t border-slate-100 dark:border-slate-800">
          <SettingsTextField label="Repair warranty (days)" type="number" min={0} max={3650} step={1}
            hint="Shown beside the price list on the kiosk. This is the warranty on your repair WORK — device sales have their own under Operations."
            value={draft.operations.repairWarrantyDays ?? 30}
            onChange={v => patch('operations', { repairWarrantyDays: Math.max(0, Math.round(parseFloat(v) || 0)) })} />
        </div>
      </SettingsCard>

      <SettingsCard
        title="Trade-in ranges"
        description="What you pay for a customer's device, as a RANGE. The kiosk never shows a firm number and says plainly that the final offer depends on an inspection — battery health, a past repair and a swollen battery all move it, and none of them can be seen from a tablet.">
        <datalist id="kiosk-tradein-conditions">
          {TRADE_IN_CONDITIONS.map(c => <option key={c} value={c} />)}
        </datalist>
        <div className="space-y-2">
          {ranges.map((r, i) => (
            <div key={r.id} className={`flex items-center gap-2 ${r.active === false ? 'opacity-50' : ''}`}>
              <MoveButtons i={i} count={ranges.length} onMove={dir => setRanges(moved(ranges, i, dir))} />
              <input value={r.deviceModel} placeholder="iPhone 13" onChange={e => patchRange(r.id, { deviceModel: e.target.value })} className={`${rowInputCls} flex-1`} aria-label="Device model" />
              <input value={r.condition} list="kiosk-tradein-conditions" placeholder="Good — light scratches" onChange={e => patchRange(r.id, { condition: e.target.value })} className={`${rowInputCls} flex-1`} aria-label="Condition" />
              <input type="number" min={0} step={1} value={r.lowPrice} onFocus={selectOnFocus} onChange={e => patchRange(r.id, { lowPrice: Math.max(0, parseFloat(e.target.value) || 0) })} className={`${rowInputCls} w-20`} aria-label="Low price" />
              <span className="text-slate-400 text-sm shrink-0">–</span>
              <input type="number" min={0} step={1} value={r.highPrice} onFocus={selectOnFocus} onChange={e => patchRange(r.id, { highPrice: Math.max(0, parseFloat(e.target.value) || 0) })} className={`${rowInputCls} w-20`} aria-label="High price" />
              <button type="button" aria-label={r.active === false ? 'Show on the kiosk' : 'Hide from the kiosk'} title={r.active === false ? 'Hidden — click to show' : 'Showing — click to hide'}
                onClick={() => patchRange(r.id, { active: r.active === false })} className="p-1.5 text-slate-400 hover:text-indigo-600 shrink-0">
                {r.active === false ? <ArchiveRestore className="w-4 h-4" /> : <Archive className="w-4 h-4" />}
              </button>
              <button type="button" aria-label="Delete" onClick={() => setRanges(ranges.filter(x => x.id !== r.id))} className="p-1.5 text-slate-400 hover:text-rose-600 shrink-0"><Trash2 className="w-4 h-4" /></button>
            </div>
          ))}
          {ranges.length === 0 && <p className="text-sm text-slate-400 dark:text-slate-500 py-2">No trade-in ranges yet. The kiosk leaves the “Sell us yours” section out until there is one.</p>}
        </div>
        <button type="button" onClick={addRange} className="flex items-center gap-1.5 mt-3 px-3 py-1.5 rounded-lg text-xs font-medium bg-indigo-600 hover:bg-indigo-700 text-white"><Plus className="w-3.5 h-3.5" /> Add trade-in range</button>
        <p className="text-xs text-slate-400 dark:text-slate-500 mt-3">The kiosk collects nothing from the customer — no name, no phone, no email. It shows the range and tells them to come to the counter.</p>
      </SettingsCard>

      <SettingsCard title="Setting the tablet up">
        <ul className="text-sm text-slate-600 dark:text-slate-300 space-y-1.5 list-disc pl-5">
          <li>Open the kiosk link in the tablet's browser and add it to the home screen, so it opens full-screen with no address bar to type over.</li>
          <li><strong>iPad:</strong> Settings → Accessibility → Guided Access, then triple-click the side button on the kiosk page. <strong>Android:</strong> Settings → Security → Screen pinning.</li>
          <li>Turn <strong>Auto-Lock off</strong> (iPad: Settings → Display &amp; Brightness → Auto-Lock → Never) and leave the tablet on its charger — the page is built to sit on all day.</li>
          <li>The page refreshes itself every couple of minutes, and if the wifi drops it keeps showing the last prices it had with a quiet “last updated” line rather than going blank.</li>
        </ul>
      </SettingsCard>
    </SettingsSection>
  );
};

/**
 * PC BUILDS — the labour rate lives under Operations with the other money
 * defaults; what lives here is the thing that needs a screen of its own: the
 * per-GPU frame-rate table every build's performance section reads from.
 */
const BuildsSection: React.FC<{ draft: AppSettings; patch: PatchFn }> = ({ draft, patch }) => (
  <SettingsSection title="PC Builds"
    description="What each graphics card actually runs at. One table for the shop, so every build with the same card quotes the same figures — rather than a fresh guess per advert, which is how two of your own ads end up disagreeing.">
    <SettingsCard>
      <GpuPerformanceSettings
        rows={draft.operations.gpuPerformance || []}
        onChange={gpuPerformance => patch('operations', { gpuPerformance })} />
    </SettingsCard>
  </SettingsSection>
);

const PayrollSection: React.FC<{ draft: AppSettings; patch: PatchFn }> = ({ draft, patch }) => (
  <SettingsSection title="Payroll" description="Pay period schedule used for the Time Clock payroll summary. Changing this only affects periods going forward — already-paid periods keep their original dates and amounts.">
    <SettingsCard>
      <SettingsSelect label="Pay cycle" value={draft.payroll.cycle}
        onChange={v => patch('payroll', { cycle: v as PayCycle })}
        options={Object.entries(PAY_CYCLE_LABEL).map(([value, label]) => ({ value, label }))} />
      <SettingsTextField label="Anchor date" type="date"
        hint="Any date that fell on the first day of a pay period. Periods are calculated forward and backward from this date at the cycle length above."
        value={draft.payroll.anchorISO}
        onChange={v => patch('payroll', { anchorISO: v })} />
    </SettingsCard>
  </SettingsSection>
);

// Add/rename/archive expense categories (domain/expenses.ts's ExpenseCategory).
// Archiving hides a category from the "add expense" picker without deleting
// it or its history — existing expenses already filed under it keep showing
// their real category name, they just can't be picked again.
const ExpenseCategoriesSection: React.FC<{ draft: AppSettings; patch: PatchFn }> = ({ draft, patch }) => {
  const [newLabel, setNewLabel] = useState('');
  const categories = draft.expenses.categories;
  const setCategories = (next: ExpenseCategory[]) => patch('expenses', { categories: next });
  const rename = (key: string, label: string) => setCategories(categories.map(c => c.key === key ? { ...c, label } : c));
  const toggleArchived = (key: string) => setCategories(categories.map(c => c.key === key ? { ...c, archived: !c.archived } : c));
  const add = () => {
    const label = newLabel.trim();
    if (!label) return;
    const key = label.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || newId();
    if (categories.some(c => c.key === key)) return; // no duplicate keys
    setCategories([...categories, { key, label }]);
    setNewLabel('');
  };
  return (
    <SettingsSection title="Expense Categories" description="Owner-editable categories for the expense ledger (Reports → Expenses). Archiving hides a category from new entries without touching its history.">
      <SettingsCard>
        <div className="space-y-1.5">
          {categories.map(c => (
            <div key={c.key} className={`flex items-center gap-2 py-1.5 ${c.archived ? 'opacity-50' : ''}`}>
              <input value={c.label} onChange={e => rename(c.key, e.target.value)}
                className="flex-1 px-2.5 py-1.5 bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-sm text-slate-900 dark:text-slate-100" />
              {c.excludeFromPL && <span className="text-[10px] uppercase tracking-wide text-amber-500 font-semibold shrink-0" title="Excluded from net profit — already accounted for elsewhere">informational</span>}
              <button onClick={() => toggleArchived(c.key)} title={c.archived ? 'Restore' : 'Archive'} className="p-1.5 text-slate-400 hover:text-indigo-600 shrink-0">
                {c.archived ? <ArchiveRestore className="w-4 h-4" /> : <Archive className="w-4 h-4" />}
              </button>
            </div>
          ))}
        </div>
        <div className="flex items-center gap-2 pt-3 mt-2 border-t border-slate-100 dark:border-slate-800">
          <input value={newLabel} onChange={e => setNewLabel(e.target.value)} onKeyDown={e => e.key === 'Enter' && add()}
            placeholder="New category name" className="flex-1 px-2.5 py-1.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg text-sm text-slate-900 dark:text-slate-100" />
          <button onClick={add} disabled={!newLabel.trim()} className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-indigo-600 hover:bg-indigo-700 disabled:opacity-40 text-white"><Plus className="w-3.5 h-3.5" /> Add</button>
        </div>
      </SettingsCard>
    </SettingsSection>
  );
};

// Google review requests (domain/reviews.ts) — hidden entirely in the app
// until reviewLink is set here, so a shop that hasn't configured one never
// sees a broken/placeholder link go out.
const ReviewsSection: React.FC<{ draft: AppSettings; patch: PatchFn }> = ({ draft, patch }) => (
  <SettingsSection title="Google Reviews" description="Ask happy customers for a Google review after a completed repair pickup or sale. Hidden from staff entirely until a review link is set below.">
    <SettingsCard>
      <SettingsTextField label="Google review link" value={draft.reviews.reviewLink} placeholder="https://g.page/r/…/review"
        hint="The feature stays hidden until this is set — never sends a broken link."
        onChange={v => patch('reviews', { reviewLink: v })} />
      <SettingsToggle label="Prompt automatically on pickup/checkout" checked={draft.reviews.autoPromptOnComplete}
        hint="Off by default — never auto-texts customers without you turning this on. Staff can always send a request manually regardless of this setting."
        onChange={v => patch('reviews', { autoPromptOnComplete: v })} />
      <SettingsTextField label="Repeat request window (days)" type="number" min={1} max={365} step={1}
        hint="Never re-request a review from the same customer within this many days."
        value={draft.reviews.repeatWindowDays}
        onChange={v => patch('reviews', { repeatWindowDays: Math.max(1, Math.round(parseFloat(v) || 1)) })} />
      <label className="block py-2">
        <span className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">Message template</span>
        <span className="block text-xs text-slate-400 mb-1">Supports {'{shopName}'}, {'{name}'} and {'{link}'} placeholders.</span>
        <textarea value={draft.reviews.template} onChange={e => patch('reviews', { template: e.target.value })} rows={3}
          className="w-full px-3 py-2 bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-sm text-slate-900 dark:text-slate-100" />
      </label>
    </SettingsCard>
  </SettingsSection>
);

const DashboardSection: React.FC<{ draft: AppSettings; patch: PatchFn }> = ({ draft, patch }) => (
  <SettingsSection title="Dashboard" description="Landing page and which home widgets are shown.">
    <SettingsCard title="Landing">
      <SettingsSelect label="Default landing page" value={draft.dashboard.landingView as string} onChange={v => patch('dashboard', { landingView: v as any })} options={LANDING_OPTIONS} />
      <SettingsSelect label="Default analytics range" value={draft.dashboard.analyticsRange} onChange={v => patch('dashboard', { analyticsRange: v as any })}
        options={[
          { value: 'today', label: 'Today' }, { value: 'yesterday', label: 'Yesterday' },
          { value: 'last7', label: 'Last 7 days' }, { value: 'month', label: 'This month' }, { value: 'year', label: 'This year' },
        ]} />
    </SettingsCard>
    <SettingsCard title="Home widgets">
      {DASHBOARD_WIDGETS.map(w => (
        <SettingsToggle key={w} label={WIDGET_LABELS[w] || w} checked={draft.dashboard.widgets[w] !== false}
          onChange={v => patch('dashboard', { widgets: { ...draft.dashboard.widgets, [w]: v } })} />
      ))}
    </SettingsCard>
  </SettingsSection>
);

const AppearanceSection: React.FC<{ draft: AppSettings; patch: PatchFn }> = ({ draft, patch }) => (
  <SettingsSection title="Appearance" description="Theme for this workspace.">
    <SettingsCard>
      <div className="grid grid-cols-3 gap-2">
        {(['light', 'dark', 'system'] as ThemeMode[]).map(t => (
          <button key={t} type="button" onClick={() => patch('appearance', { theme: t })}
            className={`py-3 rounded-lg border text-sm font-medium capitalize transition-colors ${
              draft.appearance.theme === t
                ? 'border-indigo-500 bg-indigo-50 text-indigo-700 dark:bg-indigo-900/30 dark:text-indigo-300'
                : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'}`}>
            {t}
          </button>
        ))}
      </div>
      <p className="text-xs text-slate-400 dark:text-slate-500 mt-3">"System" follows your device's light/dark preference.</p>
    </SettingsCard>
  </SettingsSection>
);

const ROLE_ORDER: Role[] = ['owner', 'manager', 'employee', 'technician'];
const PERM_ROWS: { perm: Permission; label: string }[] = [
  { perm: 'inventory.add', label: 'Add inventory' },
  { perm: 'inventory.edit', label: 'Edit inventory' },
  { perm: 'inventory.delete', label: 'Delete inventory' },
  { perm: 'sales.complete', label: 'Complete sales' },
  { perm: 'cash.log', label: 'Log cash out / withdrawals' },
  { perm: 'cash.reconcile', label: 'Reconcile the cash drawer' },
  { perm: 'repairs.tech', label: 'Work on repairs' },
  { perm: 'repairs.manage', label: 'Manage repairs' },
  { perm: 'builds.manage', label: 'Custom PC builds' },
  { perm: 'reports.view', label: 'View reports' },
  { perm: 'reports.profit.summary', label: 'See profit summary (period totals)' },
  { perm: 'reports.profit.detailed', label: 'See detailed profit (full history & costs)' },
  { perm: 'timeclock.use', label: 'Use the time clock' },
  { perm: 'payroll.manage', label: 'View payroll summary' },
  { perm: 'users.tech', label: 'Manage technicians' },
  { perm: 'users.manage', label: 'Manage all users' },
  { perm: 'audit.view', label: 'View audit log' },
  { perm: 'backup.export', label: 'Export backups' },
  { perm: 'settings.manage', label: 'Manage settings' },
];

const RolesSection: React.FC = () => {
  const has = (role: Role, perm: Permission) => {
    // Profit tiers aren't stored in ROLE_PERMISSIONS — mirror can()'s defaults.
    // Summary (period totals) is an owner + manager default; detailed (full
    // history & costs) is owner-only by default. Managers/employees get the
    // rest via the per-user "allow profit" override.
    if (perm === 'reports.profit.summary') return role === 'owner' || role === 'manager';
    if (perm === 'reports.profit.detailed') return role === 'owner';
    return ROLE_PERMISSIONS[role].includes(perm);
  };
  return (
    <SettingsSection title="Security & Roles" description="Reference matrix of what each role can do. Roles are fixed to protect data integrity; assign roles per user in the Users area.">
      <SettingsCard>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
                <th className="py-2 pr-3 font-medium">Capability</th>
                {ROLE_ORDER.map(r => <th key={r} className="py-2 px-2 font-medium text-center">{ROLE_LABEL[r]}</th>)}
              </tr>
            </thead>
            <tbody>
              {PERM_ROWS.map(row => (
                <tr key={row.perm} className="border-b border-slate-100 dark:border-slate-800/60">
                  <td className="py-2 pr-3 text-slate-700 dark:text-slate-200">{row.label}</td>
                  {ROLE_ORDER.map(r => (
                    <td key={r} className="py-2 px-2 text-center">
                      {has(r, row.perm)
                        ? <Check className="w-4 h-4 text-emerald-500 inline" />
                        : <span className="text-slate-300 dark:text-slate-600">—</span>}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="text-xs text-slate-400 dark:text-slate-500 mt-3">Detailed profit visibility (and the summary for employees) can be granted per user via the "allow profit" override in the Users area.</p>
      </SettingsCard>
    </SettingsSection>
  );
};

const fmtBytes = (n: number): string => {
  if (!n) return '0 B';
  const u = ['B', 'KB', 'MB', 'GB'];
  const i = Math.min(u.length - 1, Math.floor(Math.log(n) / Math.log(1024)));
  return `${(n / Math.pow(1024, i)).toFixed(i ? 1 : 0)} ${u[i]}`;
};

const DataSection: React.FC<{
  draft: AppSettings;
  patch: <K extends keyof AppSettings>(section: K, value: Partial<AppSettings[K]>) => void;
  backupSlot?: React.ReactNode;
  loadBackupHistory?: () => Promise<BackupFileMeta[]>;
  onDownloadBackup?: (path: string) => void;
}> = ({ draft, patch, backupSlot, loadBackupHistory, onDownloadBackup }) => (
  <SettingsSection title="Data & Backups" description="Export your workspace data, and schedule automated cloud backups.">
    <SettingsCard>
      {backupSlot || <p className="text-sm text-slate-500 dark:text-slate-400">Backup tools are unavailable.</p>}
    </SettingsCard>

    <SettingsCard>
      <div className="flex items-center gap-3 pb-1">
        <div className="p-2 bg-indigo-100 dark:bg-indigo-900/30 text-indigo-600 dark:text-indigo-400 rounded-lg"><CalendarClock className="w-5 h-5" /></div>
        <div>
          <h3 className="font-medium text-slate-900 dark:text-white">Automated Backups</h3>
          <p className="text-xs text-slate-500 dark:text-slate-400">A scheduled server job snapshots your whole workspace to secure cloud storage and prunes old copies automatically.</p>
        </div>
      </div>
      <SettingsToggle
        label="Enable automated backups"
        hint="Runs on the schedule below; requires the backup Cloud Function to be deployed."
        checked={draft.backups.enabled}
        onChange={v => patch('backups', { enabled: v })} />
      <SettingsSelect
        label="Frequency"
        value={draft.backups.frequency}
        onChange={v => patch('backups', { frequency: (v === 'weekly' ? 'weekly' : 'daily') })}
        options={[{ value: 'daily', label: 'Daily' }, { value: 'weekly', label: 'Weekly' }]} />
      <SettingsTextField
        label="Keep last N backups"
        type="number" min={1} max={365} step={1}
        value={draft.backups.retention}
        onChange={v => patch('backups', { retention: Math.max(1, Math.round(parseFloat(v) || 0)) })}
        hint="Older automated backups beyond this count are deleted to cap storage growth." />
    </SettingsCard>

    {loadBackupHistory && <BackupHistory load={loadBackupHistory} onDownload={onDownloadBackup} />}
  </SettingsSection>
);

const BackupHistory: React.FC<{
  load: () => Promise<BackupFileMeta[]>;
  onDownload?: (path: string) => void;
}> = ({ load, onDownload }) => {
  const [items, setItems] = useState<BackupFileMeta[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const run = () => {
    setBusy(true); setErr(null);
    load()
      .then(setItems)
      .catch(() => { setItems([]); setErr('Could not load backup history. If automated backups were just enabled, none exist yet.'); })
      .finally(() => setBusy(false));
  };
  // Load once on mount; the Refresh button re-runs.
  React.useEffect(() => { run(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);

  return (
    <SettingsCard>
      <div className="flex items-center justify-between pb-1">
        <h3 className="font-medium text-slate-900 dark:text-white">Backup history</h3>
        <button onClick={run} disabled={busy} className="flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400 hover:text-indigo-600 disabled:opacity-50">
          {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />} Refresh
        </button>
      </div>
      {err && <p className="text-xs text-slate-400 py-2">{err}</p>}
      {!err && items && items.length === 0 && !busy && (
        <p className="text-sm text-slate-500 dark:text-slate-400 py-2">No automated backups yet.</p>
      )}
      {items && items.length > 0 && (
        <ul className="divide-y divide-slate-100 dark:divide-slate-800">
          {items.map(b => (
            <li key={b.path} className="flex items-center justify-between gap-3 py-2">
              <div className="min-w-0">
                <p className="text-sm text-slate-800 dark:text-slate-100">{new Date(b.created).toLocaleString()}</p>
                <p className="text-xs text-slate-400">{fmtBytes(b.size)}</p>
              </div>
              <button
                onClick={() => onDownload?.(b.path)}
                className="flex items-center gap-1.5 shrink-0 px-3 py-1.5 text-xs font-medium border border-slate-200 dark:border-slate-700 rounded-lg text-slate-600 dark:text-slate-300 hover:border-indigo-400 hover:text-indigo-600">
                <Download className="w-3.5 h-3.5" /> Download
              </button>
            </li>
          ))}
        </ul>
      )}
    </SettingsCard>
  );
};

const AboutSection: React.FC<{ appVersion: string; role: Role }> = ({ appVersion, role }) => {
  const [copied, setCopied] = useState(false);
  const copyStatusLink = () => {
    navigator.clipboard?.writeText(STATUS_PAGE_ORIGIN).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    }).catch(() => {});
  };
  return (
    <SettingsSection title="About" description="FlipThatTech Dashboard.">
      <SettingsCard>
        <dl className="text-sm divide-y divide-slate-100 dark:divide-slate-800">
          <div className="flex justify-between py-2"><dt className="text-slate-500 dark:text-slate-400">Application</dt><dd className="text-slate-800 dark:text-slate-100 font-medium">FlipThatTech Dashboard</dd></div>
          <div className="flex justify-between py-2"><dt className="text-slate-500 dark:text-slate-400">Version</dt><dd className="text-slate-800 dark:text-slate-100 font-medium">{appVersion}</dd></div>
          <div className="flex justify-between py-2"><dt className="text-slate-500 dark:text-slate-400">Your role</dt><dd className="text-slate-800 dark:text-slate-100 font-medium">{ROLE_LABEL[role]}</dd></div>
          <div className="flex justify-between items-center py-2">
            <dt className="text-slate-500 dark:text-slate-400">Public repair status page</dt>
            <dd className="flex items-center gap-2">
              <span className="text-slate-800 dark:text-slate-100 font-medium">{STATUS_PAGE_ORIGIN}</span>
              <button type="button" onClick={copyStatusLink} title="Copy status page link"
                className="flex items-center gap-1 p-1.5 rounded-lg text-slate-500 hover:text-indigo-600 text-xs">
                {copied ? <><Check className="w-3.5 h-3.5" /> Copied</> : <Copy className="w-3.5 h-3.5" />}
              </button>
            </dd>
          </div>
        </dl>
      </SettingsCard>
    </SettingsSection>
  );
};

// Which break kinds still count as PAID hours (domain/timeclock.ts's
// workedMs). A checkbox per reason rather than one on/off switch, because
// paid-ness is decided per break: the realistic setup here is lunch paid,
// personal and bank unpaid, on the same shift.
const PaidBreakPicker: React.FC<{
  value: BreakReason[];
  /** Minutes of paid break per shift; 0 = no cap. */
  capMinutes: number;
  onChange: (v: BreakReason[], capMinutes: number) => void;
  confirmChange?: (next: PaidBreakPolicy) => boolean;
}> = ({ value, capMinutes, onChange, confirmChange }) => {
  // Ticking a reason here — or changing the cap — rewrites hours for every
  // period that hasn't been paid yet. The owner is told how many, for real,
  // BEFORE the change lands.
  const commit = (reasons: BreakReason[], cap: number) => {
    if (confirmChange && !confirmChange({ reasons, capMinutes: cap })) return;
    onChange(reasons, cap);
  };
  const toggle = (id: BreakReason) => {
    commit(value.includes(id) ? value.filter(v => v !== id) : [...value, id], capMinutes);
  };
  /** Typed into, then committed on blur — a confirm per keystroke is unusable. */
  const [capDraft, setCapDraft] = useState(String(capMinutes || ''));
  useEffect(() => { setCapDraft(String(capMinutes || '')); }, [capMinutes]);
  const commitCap = () => {
    const next = Math.max(0, Math.round(parseFloat(capDraft) || 0));
    if (next === capMinutes) { setCapDraft(String(capMinutes || '')); return; }
    commit(value, next);
  };
  return (
    <div className="py-2">
      <p className="text-sm font-medium text-slate-700 dark:text-slate-200">Paid breaks</p>
      <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 mb-2">
        Breaks of these kinds still count as paid hours. Staff punch every break either way, so you keep the record.
      </p>
      <div className="flex flex-wrap gap-2">
        {BREAK_REASONS.map(r => (
          <button key={r.id} type="button" onClick={() => toggle(r.id)}
            className={`px-3 py-1.5 rounded-lg text-sm font-medium border ${value.includes(r.id)
              ? 'bg-emerald-600 text-white border-emerald-600'
              : 'bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700'}`}>
            {r.label}{value.includes(r.id) ? ' · paid' : ''}
          </button>
        ))}
      </div>
      {value.length === 0 && (
        <p className="text-[11px] text-slate-400 mt-1.5">Nothing selected — every break is deducted from paid hours.</p>
      )}

      {/* THE CAP. Only offered once something is paid, because a ceiling on
          nothing is just a confusing box. 30 is the obvious value here, in
          the UI where the owner can see and change it — there is no 30 in
          the maths (domain/timeclock.ts). */}
      {value.length > 0 && (
        <div className="mt-3 pt-3 border-t border-slate-100 dark:border-slate-800">
          <label className="block text-sm font-medium text-slate-700 dark:text-slate-200" htmlFor="paid-break-cap">
            Most paid break time per shift
          </label>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 mb-2">
            Minutes. Break time beyond this is unpaid — the earliest break in the shift is paid first.
            Leave it at 0 for no limit, which is how it has always worked.
          </p>
          <div className="flex items-center gap-2 flex-wrap">
            <input id="paid-break-cap" type="number" min={0} step={5} inputMode="numeric"
              aria-label="Most paid break time per shift, in minutes"
              value={capDraft}
              onChange={e => setCapDraft(e.target.value)}
              onBlur={commitCap}
              onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
              className={`${rowInputCls} w-24`} />
            <span className="text-xs text-slate-500 dark:text-slate-400">minutes</span>
            {capMinutes !== 30 && (
              <button type="button" onClick={() => commit(value, 30)}
                className="px-2.5 py-1 rounded-lg text-xs font-medium bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700">
                Use 30 minutes
              </button>
            )}
          </div>
          <p className="text-[11px] text-slate-400 mt-1.5">{paidBreakRuleNote({ reasons: value, capMinutes })}</p>
        </div>
      )}
    </div>
  );
};


/**
 * REGISTER MODE — the one setting on this screen that is NOT stored in the
 * workspace settings document.
 *
 * It describes the MACHINE, so it lives in localStorage on this device
 * (services/registerMode.ts). A workspace setting would put the back-office
 * laptop on a 60-second lock; a user setting would follow the owner home to
 * their own computer. That is why this control saves immediately instead of
 * waiting for the Save button, and why it says plainly which computer it
 * applies to.
 */
const RegisterModeToggle: React.FC = () => {
  const [mode, setMode] = useState<DeviceMode>(readDeviceMode);
  const set = (next: DeviceMode) => setMode(writeDeviceMode(next));

  return (
    <div className="py-2">
      <p className="text-sm font-medium text-slate-700 dark:text-slate-200">Shared register</p>
      <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 mb-2">
        Turn this on for the counter computer that two or more people share. It applies to
        THIS COMPUTER ONLY and is not saved to your workspace — every other device is unaffected.
      </p>
      <button type="button" onClick={() => set({ ...mode, isRegister: !mode.isRegister })}
        className={`w-full flex items-center justify-between gap-2 px-3 py-2 rounded-lg text-sm font-medium border ${mode.isRegister
          ? 'bg-indigo-50 dark:bg-indigo-900/20 border-indigo-300 dark:border-indigo-700 text-indigo-700 dark:text-indigo-300'
          : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-500 dark:text-slate-400'}`}>
        <span>This is a shared register</span>
        <span className={`relative inline-flex h-5 w-9 items-center rounded-full transition-colors ${mode.isRegister ? 'bg-indigo-600' : 'bg-slate-300 dark:bg-slate-700'}`}>
          <span className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white transition-transform ${mode.isRegister ? 'translate-x-[18px]' : 'translate-x-[3px]'}`} />
        </span>
      </button>
      {mode.isRegister && (
        <div className="mt-2">
          <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">Lock after (seconds of inactivity)</label>
          <input type="number" min={REGISTER_IDLE_MIN_SECONDS} max={REGISTER_IDLE_MAX_SECONDS} step={5}
            value={mode.idleSeconds ?? REGISTER_IDLE_SECONDS}
            onChange={e => set({ ...mode, idleSeconds: parseInt(e.target.value, 10) })}
            className="px-3 py-2 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-sm w-32" />
          <p className="text-[11px] text-slate-400 mt-1">
            On a register the lock applies to everyone, not just owners and managers — it is the
            moment the next person takes over, which is what keeps sales attributed to whoever
            actually rang them. Separate from the workspace auto-lock above, which is unchanged.
          </p>
        </div>
      )}
    </div>
  );
};
