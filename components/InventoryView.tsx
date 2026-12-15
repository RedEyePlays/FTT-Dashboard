import React, { useState, useMemo, useCallback, useRef, useEffect, useLayoutEffect, lazy, Suspense } from 'react';
import {
  Search, Smartphone, Package, QrCode, Trash2, X, Plus, ScanLine, AlertTriangle,
  Columns3, SlidersHorizontal, Bookmark, Download, Upload, Copy, ChevronUp, ChevronDown,
  ChevronLeft, ChevronRight, CheckSquare, Square, Boxes, ListPlus, Pin,
  Pencil, MoreVertical, Printer, Truck, History, ScrollText, Wrench, Tag, DollarSign, CheckCircle2, AlertCircle, ShoppingBag,
} from 'lucide-react';
import { InventoryItem, DeviceBuyer, ItemKind, DeviceType, DeviceStatus, ActivityEntry, AuditEntry, Repair, Note, Role, Customer, Location, InventoryTransfer, AppUser } from '../types';
import { CustomerDraft } from '../domain/customers';
import { STOCK_PHOTO_NOTE, mainPhoto } from '../domain/devicePhotos';
import { linkedRepairFor, REPAIR_STATUS_LABEL } from '../domain/repairs';
import { inRepairTicketFor } from '../domain/repairVisibility';
import { isStalePendingRepair, isOrphanedPendingRepair, PENDING_REPAIR_STALE_DAYS } from '../domain/alerts';
import { printShelfTag, printShelfTagsBatch } from '../services/shelfTag';
import { getStoreProfile, getLabelSizes, getLabelSpacing } from './SettingsModal';
import { loadLabelPrefs, printInventoryLabelsBatch } from '../services/inventoryLabel';
import {
  ImportPlan, CONFLICT_MESSAGE, applyImportRow, describeImportPlan, importRowChanges,
  newImportedItem, planImport, rowSku,
} from '../domain/inventoryImport';
import {
  BATCH_FLAG_NOTE, BatchResolution, MAX_BATCH_PASTE, batchFlagged, batchIds,
  batchLocationLabel, batchPasteTooLargeMessage, describeBatch, parseIdentifierList, resolveBatch,
} from '../domain/batchSelection';
import {
  OFFER_SHEET_EXCLUDED_NOTE, offerSheetCsv, offerSheetFileName,
} from '../domain/offerSheet';
import {
  MAX_SELL_BATCH, SELL_BLOCK_NOTE, SellBatchPlan, describeSellBatch, planSellBatch,
  sellBatchTooLargeMessage,
} from '../domain/sellBatch';
import { NumberCell, TextCell } from './gridCells';
import { useStableCallback } from '../hooks/useStableCallback';
import { ItemFormModal } from './ItemFormModal';
// Lazy: defers jsPDF (~390 kB) until a label is actually printed.
const LabelModal = lazy(() => import('./LabelModal').then(m => ({ default: m.LabelModal })));
import { useIsMobile } from '../hooks/useMediaQuery';
import { ResponsiveDialog, EmptyState } from './responsive';
import { InvSection, INV_SECTIONS } from '../domain/inventoryNav';
import {
  inTab, tabKind, tabAddsType, tabNeedsTypePicker, effectiveDeviceType,
  laptopSpecLine, OTHER_DEVICE_TYPES, hasLaptopFields,
  SALE_GRADES, UNGRADED_FILTER, gradeRequiredForSale, needsGrading, saleGrade,
} from '../domain/deviceSpecs';
import { SKIP_FIX, SKIP_LABEL, shopifySkipReason } from '../domain/shopifyEligibility';
import { TransferModal } from './TransferModal';
import { InTransitPanel } from './InTransitPanel';
import { actableStores, canSendFrom, checkSend, transferFor, transitLabel } from '../domain/transfers';
import { activeLocations, defaultLocation, locationName } from '../domain/locations';
import {
  ALL_STORES_SCOPE, StoreScope, inventoryAtStore, isAllStores, recordStore,
} from '../domain/storeScope';
import { StoreScopePicker } from './StoreScopePicker';
import { getDeviceDisplayName, priceFieldFor } from '../domain/inventory';
import {
  isDerivedCostColumn, isCostEntryField, costAccessFor, RECORDED_LABEL, stripCostFields,
} from '../domain/costVisibility';
import { listedElsewhereTitle } from '../domain/listing';
import {
  identifierHits, matchesItemIdentifier, outsideFilterNote, noIdentifierMatchMessage,
} from '../domain/identifierSearch';
import { buildSearchIndex, queryWords, matchesWords } from '../domain/itemSearch';
import { blankRows, blankRowsLabel, BLANK_ROWS_EXPLANATION } from '../domain/blankRows';
import { clampWidth, fitWidths } from '../domain/columnLayout';
import { usePersistedFilter } from '../hooks/usePersistedFilter';
import { todayISO } from '../domain/dates';

interface Props {
  inventory: InventoryItem[];
  deviceBuyers: DeviceBuyer[];
  activity: ActivityEntry[];
  auditLogs?: AuditEntry[]; // display-only, for the per-row Audit Log popover
  canViewCost?: boolean;    // owner/authorized — show purchase cost on mobile cards
  userId?: string;          // signed-in user's uid — scopes remembered filters so they never leak between accounts
  section: InvSection;              // active inventory section (URL-driven)
  /**
   * A filter to open on, overriding the remembered one, ONCE.
   *
   * Settings' Shopify panel links here to show the ungraded units it just
   * counted, and a link that landed on the grid under whatever filter the
   * user last left would simply not work. Applied on mount only — this
   * component unmounts when the view changes, so arriving from that link is
   * a fresh mount — and the user's own choice from then on is theirs again
   * and is what gets remembered.
   */
  openWithStatusFilter?: string;
  onSelectSection: (s: InvSection) => void; // switch section (updates the route)
  onSave: (item: InventoryItem) => void;
  /** Photo uploads need the workspace and the acting user. */
  workspaceId?: string;
  currentUserId?: string;
  onFindStockPhoto?: (item: InventoryItem) => Promise<boolean>;
  /** settings.operations.deviceWarrantyDays — what a generated advert promises. */
  deviceWarrantyDays?: number;
  // May return a promise so bulk actions can tell which items in a multi-select
  // action actually succeeded, instead of assuming every write landed.
  onUpdate: (id: string, field: keyof InventoryItem, value: any) => void | Promise<void>;
  onDelete: (id: string) => void;
  onGenerateSku: (kind: ItemKind, deviceType?: DeviceType) => Promise<string>;
  /**
   * THE SKU THIS ROW WOULD GET — shown in a quick-add row before anything is
   * typed, so the owner sees `FTT-000318` sitting there and can only replace
   * it deliberately.
   *
   * A PREVIEW, NOT A RESERVATION. It is computed from the local counter mirror
   * (services/sku.ts's pure `nextSku`) and allocates nothing, because an
   * abandoned quick-add row must still leave nothing behind — reserving a
   * number to display it would burn one on every row somebody started and
   * walked away from, and `nextSku` never reuses a number. The real,
   * atomic allocation still happens on the first real edit.
   *
   * Optional: without it the row starts blank, exactly as before.
   */
  previewSku?: (kind: ItemKind, deviceType?: DeviceType) => string;
  onSeed?: () => void;
  // Internal repair linking (owner/manager): start a repair ticket for a device,
  // and open the ticket already linked to one.
  repairs?: Repair[];
  // Customer list + inline creation, for the item modal's "Bought From"
  // picker (same field/behaviour as Quick Purchase).
  customers?: Customer[];
  onCreateCustomer?: (draft: CustomerDraft) => Customer | undefined;
  onCreateRepair?: (item: InventoryItem) => void;
  onOpenRepair?: (repairId: string) => void;
  notes?: Note[];                        // workspace notes, for the linked-notes panel
  noteRole?: Role;                       // viewer's role, gates which linked notes show
  onOpenNote?: (noteId: string) => void; // jump to a linked note in the Notes board
  /**
   * SELL THE SELECTION AS ONE SALE. Hands a batch of device ids to Quick Sale,
   * which seeds them as ordinary device cart lines. Optional, and absent
   * without `sales.complete` — a bulk action that puts stock in a till is a
   * selling permission, not an inventory one.
   */
  onSellSelection?: (ids: string[]) => void;
  /**
   * MOVING STOCK BETWEEN STORES (multi-store stage 4). All four are optional:
   * a workspace with one store passes none of them and the In Transit tab
   * stays empty, exactly as before.
   */
  locations?: Location[];
  transfers?: InventoryTransfer[];
  me?: AppUser | null;
  /**
   * The store this terminal is working at — where a send goes FROM, and now
   * ALSO WHICH STOCK THE GRID SHOWS BY DEFAULT (multi-store stage 6).
   *
   * This screen was the last one still showing every shop's stock to
   * everybody: with one store that was invisible, with two it is wrong. It is
   * scoped through the ACTIVE STORE rather than the viewer's `locationIds`, so
   * switching stores changes this grid the same way it changes every other
   * scoped screen, and so the owner — who is permitted everywhere — gets one
   * shop by default instead of both.
   */
  activeLocationId?: string;
  onSendTransfer?: (input: { toLocationId: string; items: InventoryItem[]; note?: string; overriddenIds: string[] }) => void | Promise<unknown>;
  onReceiveTransfer?: (transfer: InventoryTransfer) => void;
  onCancelTransfer?: (transfer: InventoryTransfer) => void;
}

// Each section is an independent view with its own table, controls, pagination,
// bulk actions and Add button. The active section is owned by App (URL-routed).
type Page = InvSection;
interface Sort { key: string; dir: 'asc' | 'desc'; }
interface SavedView { name: string; page: Page; query: string; sort: Sort | null; statusFilter: string; hidden: Record<'device' | 'accessory', string[]>; }

const PAGE_SIZE = 50; // rows per page in each sub-page table

const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const today = () => todayISO();
const kindOf = (i: InventoryItem): ItemKind => i.kind ?? 'device';
const isSold = (i: InventoryItem) => kindOf(i) === 'device' && (!!i.soldDate || i.deviceStatus === 'sold');
const isLow = (i: InventoryItem) => kindOf(i) === 'accessory' && (i.quantity ?? 0) <= (i.lowStockThreshold ?? 0);
const money = (n?: number) => `$${(n || 0).toFixed(2)}`;
const totalCost = (i: InventoryItem) => (i.purchaseCost || 0) + (i.repairCost || 0);
const profitOf = (i: InventoryItem) => i.salePrice ? i.salePrice - i.purchaseCost - (i.repairCost || 0) : 0;

// Actual sale-price cell: editable directly so an off-POS sale (private sale,
// trade show, …) can be logged without running Quick Sale. Value commits on
// blur / Enter — not per keystroke — so the row isn't stamped sold (and yanked
// out of the Devices tab) while the number is still being typed. Stays blank
// with a dash placeholder until a real sale price exists. Module-scope so the
// input keeps focus across parent re-renders.
/**
 * The Actual (sale price) cell — now a thin wrapper over the shared
 * draft-then-commit NumberCell (components/gridCells.tsx), which was
 * extracted FROM this component when the offer screen needed an editable
 * Target. The only thing left here is the confirmation, which is specific to
 * this column.
 */
const ActualCell: React.FC<{ item: InventoryItem; onCommit: (v: number) => void; className: string }> = ({ item, onCommit, className }) => (
  <NumberCell
    value={item.salePrice || 0}
    resetOn={item.soldDate}
    placeholder={!item.soldDate ? '\u2014' : undefined}
    onCommit={onCommit}
    className={className}
    // Entering an Actual price marks the device sold immediately on save (see
    // domain/inventory.ts's applyDirectSale) — this narrow "Target"/"Actual"
    // column pair sits adjacent in the grid and is easy to fat-finger, so guard
    // the one transition that actually does something irreversible-feeling: a
    // not-yet-sold item (no prior salePrice, no soldDate) getting its first
    // nonzero Actual price. Editing an already-sold item's price back and forth
    // needs no extra confirmation.
    confirm={n => {
      const firstTimeMarkingSold = !(item.salePrice || 0) && !item.soldDate && n > 0;
      return !firstTimeMarkingSold
        || window.confirm(`Mark "${item.item || item.sku || 'this item'}" as SOLD for $${n.toFixed(2)}? It will move out of active inventory into Sold.`);
    }} />
);

// Date cell: shows a muted dash instead of the browser's literal "yyyy-mm-dd"
// placeholder when empty (consistent with how blank Profit renders), while
// staying a real date picker on focus.
const DateCell: React.FC<{ value?: string; onChange: (v: string) => void; className: string }> = ({ value, onChange, className }) => {
  const [focused, setFocused] = useState(false);
  const empty = !value;
  return (
    <div className="relative">
      <input type="date" value={value ?? ''}
        onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
        onChange={e => onChange(e.target.value)}
        className={`${className} ${empty && !focused ? 'text-transparent' : ''}`} />
      {empty && !focused && <span className="absolute inset-0 flex items-center px-2 text-slate-300 dark:text-slate-600 pointer-events-none">–</span>}
    </div>
  );
};

const DEVICE_TYPES: DeviceType[] = ['Phone', 'Tablet', 'Laptop', 'Console', 'Watch', 'Desktop PC', 'Other'];
// THE SALE GRADES. The grid edits what a unit is SOLD as, so it offers the
// same five the item form does — "Like New" is no longer one of them, and a
// stored "Like New" renders as Excellent below rather than being rewritten.
const CONDITIONS: string[] = [...SALE_GRADES];
const STATUS_OPTS: { value: DeviceStatus; label: string }[] = [
  { value: 'pending_purchase', label: 'Pending Purchase' },
  { value: 'pending_repair', label: 'Pending Repair' },
  { value: 'ready', label: 'Ready for Sale' },
  { value: 'reserved', label: 'Reserved (Layaway)' },
  { value: 'sold', label: 'Sold' },
  { value: 'returned', label: 'Returned' },
];
// Extra Filters entries beyond a plain deviceStatus match — the two ways the
// in-repair flag goes wrong and leaves a device silently out of stock (see
// domain/alerts.ts's pendingRepairIssues).
const FLAG_STALE_REPAIR = 'flag:stale_repair';
const FLAG_ORPHANED_REPAIR = 'flag:orphan_repair';
/**
 * UNGRADED — the filter this PR exists to give the owner.
 *
 * Every phone and tablet on the shelf whose grade is blank or is a word that
 * is no longer a grade. It is the review list: the old form seeded "Good" on
 * an untouched record, so nothing can tell a real grade from a defaulted one
 * and nothing should try — somebody has to look at the handsets. This is how
 * they find the ones that at least admit they have not been looked at.
 *
 * A FILTER, NOT A WALL, like every other entry here: the units are all still
 * in the grid, this just narrows to them.
 */
const FLAG_UNGRADED = UNGRADED_FILTER;
const FLAG_OPTS: { value: string; label: string }[] = [
  { value: FLAG_UNGRADED, label: 'Ungraded' },
  { value: FLAG_STALE_REPAIR, label: `In repair > ${PENDING_REPAIR_STALE_DAYS} days` },
  { value: FLAG_ORPHANED_REPAIR, label: 'In repair · no open ticket' },
];



const STATUS_CELL: Record<DeviceStatus, string> = {
  pending_purchase: 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300',
  pending_repair: 'bg-orange-100 text-orange-800 dark:bg-orange-900/40 dark:text-orange-300',
  ready: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300',
  reserved: 'bg-sky-100 text-sky-800 dark:bg-sky-900/40 dark:text-sky-300',
  sold: 'bg-slate-200 text-slate-700 dark:bg-slate-700 dark:text-slate-200',
  returned: 'bg-rose-100 text-rose-800 dark:bg-rose-900/40 dark:text-rose-300',
};
// The SKU cell's in-repair treatment: the exact `pending_repair` orange from
// STATUS_CELL above (never a second, parallel color for the same state), sized
// to fit the narrow frozen SKU column — the wrench icon shrinks rather than
// widening the column, and the SKU itself truncates.
const REPAIR_SKU_CELL = `${STATUS_CELL.pending_repair} font-mono text-xs`;
const repairSkuTitle = (r: Repair): string => `In repair — ${r.repairNumber} · ${REPAIR_STATUS_LABEL[r.status]}`;

// The Item cell's listed-elsewhere treatment. Deliberately the SAME amber as
// the mobile item card's badge (components/InventoryView.tsx's ItemCard) so one
// state has one color across both views — and deliberately a different hue from
// REPAIR_SKU_CELL's orange above, since a device can be BOTH in repair and
// listed elsewhere at once and the two flags must stay tellable apart. They
// also live on different cells (SKU vs Item), so they never compete for width.
// The listed-elsewhere treatment: BLUE, and the same blue for every
// listing platform (Best Buy, Kijiji, Facebook, eBay, Other) — one
// state, one colour, whichever site the device is posted on. Kept
// distinct from REPAIR_SKU_CELL's orange above, since a device can be
// both in repair AND listed at once and the two flags must stay
// tellable apart.
const LISTED_CELL = 'bg-blue-100 text-blue-700 dark:bg-blue-900/40 dark:text-blue-300';

// Short labels for the compact in-table status pill (values are unchanged).
/**
 * A UNIT A WEBSITE ORDER HAS CLAIMED.
 *
 * GREEN, and deliberately not the blue of "listed elsewhere" or the orange
 * of "in repair": those two say where a device COULD go, and this one says
 * where it IS going. Somebody has paid, and the only useful thing the shelf
 * can tell staff is which box to pull and what number to write on it.
 *
 * The order name is shown rather than hidden in a tooltip — unlike the
 * listed-elsewhere icon, which names a site nobody has to type. "#1042" is
 * the thing a packer copies onto the label, so it has to be readable without
 * hovering, which also makes it readable on a phone where there is no hover
 * at all.
 */
const SHOPIFY_ORDER_CELL = 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300';
export const shopifyOrderChipLabel = (i: Pick<InventoryItem, 'shopifyOrderName'>): string =>
  `Online order ${i.shopifyOrderName}`;

const STATUS_SHORT: Record<DeviceStatus, string> = {
  pending_purchase: 'Purchase',
  pending_repair: 'Repair',
  ready: 'Ready',
  reserved: 'Reserved',
  sold: 'Sold',
  returned: 'Returned',
};

type ColType = 'text' | 'number' | 'date' | 'select' | 'computed';
// `frozen` pins a column to the left while scrolling; `emphasis` tunes text
// weight; `readOnly` shows the value as plain text (edited in the form instead);
// `hideCol` keeps the column out of the table + Columns menu but still exports it
// (so removing a display column never drops the underlying data from CSV).
interface Col { key: string; label: string; type: ColType; w: number; min?: number; max?: number; flex?: boolean; align?: 'right'; frozen?: boolean; emphasis?: 'strong' | 'muted'; readOnly?: boolean; hideCol?: boolean; options?: { value: string; label: string }[]; compute?: (i: InventoryItem) => string; sortVal?: (i: InventoryItem) => number | string; }
const opt = (arr: string[]) => arr.map(v => ({ value: v, label: v }));

// The Item column / card title use the shared getDeviceDisplayName helper so the
// combined name (with legacy fallbacks) is identical everywhere it appears.
const itemLabel = getDeviceDisplayName;

// Minimums are kept lean so the full default column set still fits within the
// container (no horizontal scroll) even at ~1024px — the bounded fit shrinks
// columns toward these mins. Notes is capped at 300 and opened via a drawer.
// Every DeviceType, for the retype cell. Taken from the type rather than
// retyped here, so a new one cannot be added to the model and forgotten here.
const DEVICE_TYPE_OPTIONS: DeviceType[] = ['Phone', 'Laptop', 'Tablet', 'Watch', 'Console', 'Desktop PC', 'Other'];

const DEVICE_COLS: Col[] = [
  // Frozen identity block — stays pinned to the left. Defaults are compact so the
  // full set leaves some unused width to grow into on wide screens; mins sum
  // small enough that everything still fits (no scroll) down to ~1024px.
  { key: 'date', label: 'Date In', type: 'date', w: 96, min: 54, max: 140, frozen: true },
  { key: 'sku', label: 'SKU', type: 'text', w: 100, min: 68, max: 160, frozen: true, emphasis: 'muted' },
  { key: 'imei', label: 'IMEI/Serial', type: 'text', w: 140, min: 68, max: 240, frozen: true, emphasis: 'muted' },
  // The Item cell is a plain text field written straight to `item` (typed as one
  // string, e.g. "Apple iPhone 12"). Kept as a computed column so it shows the
  // display name (item, or a brand+model fallback for legacy rows) and sorts by
  // it; the underlying `item` field round-trips via the hidden column below.
  { key: '__item', label: 'Item', type: 'computed', w: 170, min: 80, max: 400, flex: true, frozen: true, emphasis: 'strong', compute: itemLabel, sortVal: i => itemLabel(i).toLowerCase() },
  // Not shown in the table. Type is edited in the form; Brand/Model remain as
  // underlying fields (search/labels/legacy display) but are no longer edited via
  // the Item cell. All kept with hideCol so CSV export still round-trips them —
  // including `item`, which is now the primary name field.
  { key: 'item', label: 'Item Name', type: 'text', w: 170, hideCol: true },
  // THE CHEAP RETYPE. Every device in the workspace is currently filed as a
  // phone, correctly or not, and nothing in this change migrates that (a guess
  // from the item name is right for "MacBook" and wrong for a Dell model
  // number, and a wrong guess puts the wrong fields on the record). So the
  // type is an editable cell: the shop retypes a row as it comes across it and
  // it moves to the right tab, instead of needing a migration at all.
  { key: 'deviceType', label: 'Type', type: 'select', w: 92, min: 64, max: 130, options: opt(DEVICE_TYPE_OPTIONS) },
  { key: 'brand', label: 'Brand', type: 'text', w: 100, hideCol: true },
  { key: 'model', label: 'Model', type: 'text', w: 140, hideCol: true },
  { key: 'storage', label: 'Storage', type: 'text', w: 84, min: 46, max: 120 },
  { key: 'color', label: 'Color', type: 'text', w: 90, min: 48, max: 150 },
  { key: 'batteryHealth', label: 'Battery', type: 'text', w: 68, min: 40, max: 110 },
  // LAPTOP SPECS — REAL COLUMNS NOW, not hideCol.
  //
  // They shipped as hideCol so they would not be five empty columns on the
  // Phones tab, which solved that and created a worse problem: `hideCol`
  // removes a column from the COLUMNS MENU as well (see the menu's
  // `activeCols.filter(c => !c.hideCol)`), so the specs the laptop work was
  // for were not hidden-by-default — they were unreachable. The grid showed a
  // laptop its STORAGE, COLOR and BATTERY and no way at all to see its CPU.
  //
  // So they are ordinary columns, available in the menu on every tab, and
  // which ones START visible is now decided per tab (TAB_HIDDEN_DEFAULT).
  { key: 'cpu', label: 'CPU', type: 'text', w: 120, min: 70, max: 200 },
  { key: 'ram', label: 'RAM', type: 'text', w: 80, min: 48, max: 130 },
  { key: 'storageType', label: 'Storage Type', type: 'text', w: 90, min: 56, max: 140 },
  { key: 'screenSize', label: 'Screen Size', type: 'text', w: 90, min: 56, max: 140 },
  { key: 'gpu', label: 'GPU', type: 'text', w: 120, min: 70, max: 200 },
  { key: 'condition', label: 'Condition', type: 'select', w: 108, min: 80, max: 150, options: opt(CONDITIONS) },
  // 'Bought From' is no longer shown in the grid (or Columns menu). Kept here
  // with hideCol so the value still round-trips through CSV export and stays in
  // Firestore; it remains editable in the expand form.
  { key: 'boughtFrom', label: 'Bought From', type: 'text', w: 130, emphasis: 'muted', hideCol: true },
  { key: 'purchaseSource', label: 'Source', type: 'text', w: 84, min: 42, max: 140, emphasis: 'muted' },
  // Financial group — kept contiguous.
  { key: 'purchaseCost', label: 'Purchase', type: 'number', w: 80, min: 46, max: 130, align: 'right' },
  { key: 'repairCost', label: 'Repair', type: 'number', w: 78, min: 44, max: 130, align: 'right' },
  { key: '__total', label: 'Total Cost', type: 'computed', w: 84, min: 48, max: 130, align: 'right', compute: i => money(totalCost(i)), sortVal: totalCost },
  { key: 'targetSalePrice', label: 'Target', type: 'number', w: 78, min: 44, max: 130, align: 'right' },
  // Actual = the real sale price the device sold for; drives the Profit column.
  { key: 'salePrice', label: 'Actual', type: 'number', w: 78, min: 44, max: 130, align: 'right' },
  // Profit is only real once the device has actually sold (Date Sold set). Until
  // then show '—' — never compute a profit against an unrealized/placeholder price.
  { key: '__profit', label: 'Profit', type: 'computed', w: 84, min: 48, max: 130, align: 'right', compute: i => i.soldDate ? money(profitOf(i)) : '—', sortVal: i => (i.soldDate ? profitOf(i) : 0) },
  /* ---------------- STATUS IS A REAL COLUMN NOW ----------------
   *
   * It used to say here that Status was "intentionally not shown in the grid"
   * because the Filters, the form and analytics all carried it. That held for
   * the SCREEN and was never true of the FILE: an export had no status at all,
   * so a device on the repair bench, one reserved against a layaway and one
   * sitting ready on the shelf came out identical. Anybody working from the
   * sheet could not tell a bench from stock.
   *
   * HIDDEN BY DEFAULT ON EVERY TAB, ALWAYS IN THE EXPORT.
   *
   * On Sold and In Transit it is the same word on every row by definition. On
   * Phones, Laptops and Other it is "ready" for most rows, and the grid
   * already surfaces the exceptions far better than a column would — the
   * status Filter, and the two stale-repair flags beside it. So on screen it
   * is a toggle away in the Columns menu rather than ~90px of mostly-identical
   * text on a grid that is already tight at 1024px.
   *
   * The file is the opposite case: there are no filters in a spreadsheet, so
   * the column is always written. `activeCols` is cost-filtered only, never
   * hidden-filtered, which is what makes that true — see `exportTab`.
   *
   * The cell renderer for this key (the coloured pill with STATUS_SHORT) was
   * already written and sitting unused; this is the column it was waiting for.
   */
  { key: 'deviceStatus', label: 'Status', type: 'select', w: 104, min: 64, max: 150, options: STATUS_OPTS },
  // Sale group.
  { key: 'soldDate', label: 'Date Sold', type: 'date', w: 96, min: 50, max: 150 },
  // Notes before Customer: `soldTo` is only filled in after a sale, so it reads
  // last. Both columns keep every property they had — this is a reorder only,
  // and every saved layout (hidden columns, widths, saved views) is keyed by
  // column `key`, never by position, so stored layouts survive it untouched.
  { key: 'notes', label: 'Notes', type: 'text', w: 140, min: 54, max: 300, flex: true, emphasis: 'muted' },
  { key: 'soldTo', label: 'Customer', type: 'text', w: 104, min: 46, max: 220 },
];
const ACCESSORY_COLS: Col[] = [
  { key: 'date', label: 'Date Added', type: 'date', w: 130, min: 72, max: 150 },
  { key: 'sku', label: 'SKU', type: 'text', w: 120, min: 76, max: 160, emphasis: 'muted' },
  { key: 'manufacturerBarcode', label: 'Barcode', type: 'text', w: 160, min: 88, max: 220 },
  { key: 'item', label: 'Item Name', type: 'text', w: 220, min: 110, max: 400, flex: true, emphasis: 'strong' },
  { key: 'category', label: 'Category', type: 'text', w: 130, min: 72, max: 160 },
  { key: 'quantity', label: 'Quantity', type: 'number', w: 96, min: 56, max: 130, align: 'right' },
  { key: 'costPerUnit', label: 'Cost/Unit', type: 'number', w: 100, min: 60, max: 140, align: 'right' },
  { key: 'sellingPrice', label: 'Selling Price', type: 'number', w: 110, min: 64, max: 140, align: 'right' },
  { key: 'lowStockThreshold', label: 'Low Stock', type: 'number', w: 100, min: 60, max: 140, align: 'right' },
  { key: 'notes', label: 'Notes', type: 'text', w: 220, min: 60, max: 300, flex: true, emphasis: 'muted' },
];

// Bumped to v2 so existing users pick up the new default layout (Brand, Model,
// and Condition hidden by default — still toggleable in the Columns menu).
const LS_HIDDEN = 'inv_hidden_cols_v2';
const DEFAULT_HIDDEN: Record<'device' | 'accessory', string[]> = { device: ['condition'], accessory: [] };

/* ---------------- DEFAULT COLUMNS FOLLOW THE TAB ---------------- */
//
// The tabs landed and the columns did not: the Laptops tab showed STORAGE,
// COLOR and BATTERY — a column that is always blank on a laptop — and none of
// the specs the laptop work was for. The form got this right and the grid did
// not.
//
// THIS CHANGES THE DEFAULT, NOT THE CEILING. Every column stays in the Columns
// menu on every tab, and the owner's own choice always wins (see
// `hiddenFor` — a tab the owner has never touched takes the default; one they
// have takes theirs, forever).

/** The laptop spec columns, named once so the per-tab lists cannot drift. */
const SPEC_COLS = ['cpu', 'ram', 'storageType', 'screenSize', 'gpu'];

/**
 * Status, hidden by default on every device tab — see DEVICE_COLS for why.
 *
 * DELIBERATELY NOT ADDED TO `DEFAULT_HIDDEN.device`, which looks like the
 * obvious place and is a trap. That constant is also the yardstick
 * `legacyCustomised` measures a stored layout against: adding a key to it
 * would make every owner whose saved set is the old `['condition']` suddenly
 * read as "has customised their columns", which flips the Phones tab onto a
 * different branch of `hiddenFor` for people who have never touched a column.
 * The per-tab lists below are the right place, and `hiddenFor` adds it to the
 * legacy branch explicitly.
 */
const STATUS_COL = 'deviceStatus';

/**
 * CONDITION IS NO LONGER HIDDEN BY DEFAULT, and that is most of why this
 * change exists.
 *
 * It was hidden on every tab, which is how the shelf came to be full of
 * records carrying a grade nobody ever looked at the phone to decide: the
 * form seeded one and the grid never showed it, so there was nowhere the
 * mistake could be noticed. Making grades real means putting them in front of
 * somebody.
 *
 * NOT by touching `DEFAULT_HIDDEN` — see the trap above it. Removed from the
 * per-tab lists instead, which is the branch a tab the owner has never
 * customised actually takes.
 *
 * ONE THING THIS DELIBERATELY DOES NOT DO: second-guess a saved layout that
 * hid Condition. A genuinely customised set (`legacyCustomised`) still wins
 * and still hides it. But a saved set of exactly `['condition']` is
 * INDISTINGUISHABLE from "has never touched a column" — the component writes
 * the default to localStorage on mount, so after one visit every untouched
 * browser holds that exact value. Honouring it would hide the column again
 * for every existing owner, which is the opposite of the point. Laptops keeps
 * it hidden, because a laptop has no Condition at all.
 */
const TAB_HIDDEN_DEFAULT: Partial<Record<InvSection, string[]>> = {
  // PHONES: today's layout, plus Condition now shown. The five spec columns
  // are new, so hiding them here is not a change to what anybody sees.
  phones: [STATUS_COL, ...SPEC_COLS],
  // LAPTOPS: the specs, and none of the phone fields.
  //
  // `batteryHealth` and `color` go because they are ALWAYS BLANK on a laptop —
  // the owner records neither — and a column that can only ever be empty is
  // worse than no column: it reads as missing data. `condition` is hidden for
  // the same reason it is hidden on phones, and because a laptop has no
  // Condition at all (domain/deviceSpecs.ts's hasCondition).
  //
  // There is no `carrier` column in this grid to hide — carrier is a form
  // field only, so the brief's third phone column does not apply here.
  laptops: [STATUS_COL, 'condition', 'color', 'batteryHealth'],
  // OTHER spans tablets, watches, consoles and desktop PCs — four shapes with
  // little in common. The shared answer is the PHONE-ISH set: storage, colour
  // and battery health are all real on a tablet and a watch, and a console or
  // a PC simply leaves them blank. The laptop specs are hidden because four of
  // five of those kinds have no use for them; a desktop PC that does is one
  // toggle away, and a build's parts live on the build itself.
  other: [STATUS_COL, ...SPEC_COLS],
  // SOLD spans every type, so it keeps a NEUTRAL set — today's columns. Any
  // type-specific guess here would be wrong for most of the rows in it.
  sold: [STATUS_COL, ...SPEC_COLS],
  // IN TRANSIT spans types for the same reason Sold does — a phone and a
  // laptop can be in the same car (multi-store stage 4) — so it takes the
  // same neutral set. Without an entry here it would fall through to the
  // legacy per-kind default, which no longer hides the spec columns now that
  // they are real, and the tab would show CPU and GPU on a list of phones.
  intransit: [STATUS_COL, ...SPEC_COLS],
};

/**
 * THE TYPE COLUMN IS GONE FROM PHONES AND LAPTOPS — removed, not hidden.
 *
 * Everything on Phones is a phone and everything on Laptops is a laptop, so an
 * inline type dropdown there is noise, and a mis-click silently moves an item
 * to a tab the owner will not think to look in. It stays on OTHER, which
 * genuinely spans four kinds, and on SOLD, which spans everything.
 *
 * Retyping an item is still possible — the item form's own Type dropdown
 * (components/ItemFormModal.tsx, shown whenever an existing item is opened),
 * which is now the only route and is covered by its own test.
 */
const TYPELESS_TABS: InvSection[] = ['phones', 'laptops'];
const LS_HIDDEN_BY_TAB = 'inv_hidden_cols_by_tab_v1';
const LS_VIEWS = 'inv_saved_views_v1';
// Per-column width overrides from drag-resizing, kept per kind (device/accessory)
// and per column key. Empty = use the column's default width.
const LS_COLW = 'inv_col_widths_v1';
type ColWidths = Record<'device' | 'accessory', Record<string, number>>;
const MIN_COL_W = 40; // absolute floor for a stored width (per-column mins clamp further)
const loadLS = <T,>(k: string, fb: T): T => { try { const r = localStorage.getItem(k); return r ? JSON.parse(r) : fb; } catch { return fb; } };

// Filtered out of activeCols before the table renders or CSV exports it, so
// an unauthorized role can't see or export cost data through either path
// (see domain/inventory.ts's isCostRevealingColumn).
// WITHOUT cost visibility, only the DERIVED columns (total, profit) are
// removed. The three cost-ENTRY columns stay in the table and are masked per
// cell — removing them was what took away the only place to type the value,
// which is why every employee-added device looked like 100% margin until the
// owner filled the cost in by hand.
const visibleCols = (cols: Col[], canViewCost: boolean): Col[] =>
  canViewCost ? cols : cols.filter(c => !isDerivedCostColumn(c.key));

// --- CSV helpers ---
// THE EXPORT WRITES RAW FIELDS, so masking the table cell is not enough on its
// own: a masked column with an exportable value underneath is a mask in name
// only. Every row goes through stripCostFields first, which replaces a
// recorded cost with the word rather than the figure.
const toCSV = (rows: InventoryItem[], cols: Col[], canViewCost: boolean, withKind = true): string => {
  const headers = [...(withKind ? ['kind'] : []), ...cols.filter(c => c.type !== 'computed').map(c => c.key)];
  const esc = (v: any) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const lines = rows.map(r => {
    const safe = stripCostFields(r as unknown as Record<string, unknown>, canViewCost);
    return headers.map(h => esc(h === 'kind' ? kindOf(r) : safe[h])).join(',');
  });
  return [headers.join(','), ...lines].join('\n');
};
/**
 * WHICH KIND A CSV ROW IS.
 *
 * `kind` when the column is there — unchanged, so every file exported before
 * this imports exactly as it did.
 *
 * WHEN IT IS ABSENT, INFER IT. A per-tab export has no `kind` column (every
 * row in it is the same kind, so the column would be a constant), and the old
 * rule treated a missing value as 'device' — which would have quietly turned
 * a re-imported Accessories sheet into devices. The giveaway is a column only
 * an accessory has; none of these appears in DEVICE_COLS, so a device sheet
 * can never match.
 *
 * This WIDENS what import accepts rather than changing it: a row carrying
 * `kind` is read from `kind`, exactly as before.
 */
const ACCESSORY_ONLY_KEYS = ['quantity', 'costPerUnit', 'sellingPrice', 'lowStockThreshold', 'category', 'manufacturerBarcode'];
export const importedKind = (r: Record<string, string>): ItemKind => {
  if (r.kind) return r.kind === 'accessory' ? 'accessory' : 'device';
  return ACCESSORY_ONLY_KEYS.some(k => k in r) ? 'accessory' : 'device';
};

const parseCSV = (text: string): Record<string, string>[] => {
  const rows: string[][] = [];
  let cur: string[] = [], val = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { val += '"'; i++; } else q = false; } else val += c; }
    else if (c === '"') q = true;
    else if (c === ',') { cur.push(val); val = ''; }
    else if (c === '\n' || c === '\r') { if (val !== '' || cur.length) { cur.push(val); rows.push(cur); cur = []; val = ''; } }
    else val += c;
  }
  if (val !== '' || cur.length) { cur.push(val); rows.push(cur); }
  const header = rows.shift(); if (!header) return [];
  return rows.filter(r => r.some(x => x !== '')).map(r => Object.fromEntries(header.map((h, i) => [h.trim(), r[i] ?? ''])));
};

/**
 * The row thumbnail. A REAL photo wins over the auto-fetched stock one
 * (domain/devicePhotos.ts), so the placeholder drops behind the moment
 * somebody photographs the device.
 */
const PhotoThumb: React.FC<{ item: InventoryItem; onClick: () => void }> = ({ item, onClick }) => {
  const photo = mainPhoto(item.photos);
  if (!photo) return null;
  return (
    <button onClick={onClick} title={photo.kind === 'stock' ? STOCK_PHOTO_NOTE : 'Photos'}
      className="relative w-7 h-7 rounded overflow-hidden border border-slate-200 dark:border-slate-700 shrink-0">
      <img src={photo.thumbUrl || photo.url} alt="" loading="lazy" className="w-full h-full object-cover" />
      {photo.kind === 'stock' && <span className="absolute inset-x-0 bottom-0 h-1 bg-amber-400/80" />}
    </button>
  );
};

export const InventoryView: React.FC<Props> = ({ inventory, deviceBuyers, activity, auditLogs = [], canViewCost = false, userId, section, onSelectSection, openWithStatusFilter, onSave, workspaceId, currentUserId, onFindStockPhoto, deviceWarrantyDays, onUpdate, onDelete, onGenerateSku, previewSku, onSeed, repairs = [], customers, onCreateCustomer, onCreateRepair, onOpenRepair, notes, noteRole, onOpenNote, onSellSelection,
  locations = [], transfers = [], me, activeLocationId = '',
  onSendTransfer, onReceiveTransfer, onCancelTransfer }) => {
  /* ===================================================================== *
   * WHOSE STOCK THIS GRID IS SHOWING (multi-store stage 6)
   *
   * `inventory` is, and stays, THE WHOLE WORKSPACE. Scoping the prop would
   * have been one line and would have broken the thing that matters most
   * here: a SKU or an IMEI must be found wherever the device is. The SKU
   * counter is workspace-wide (one sequence per prefix on the meta doc, see
   * services/firestoreDb.ts), so FTT-000438 is one device in one place — and
   * a scoped lookup that answers "nothing" is worse than no lookup at all,
   * because the member of staff concludes the phone does not exist and adds
   * it again. Now the same handset is two rows, two SKUs and two costs.
   *
   * So the scope is applied to the GRID AND ITS COUNTS (`scoped`), and these
   * deliberately keep reading the full list:
   *   • `scanHits` / the off-screen hit banner — finds it at the other store
   *     and now NAMES that store;
   *   • `resolveBatch` (Scan adds, Paste list) — both resolve existing items;
   *   • `ItemFormModal`'s `inventory` — the IMEI duplicate guard;
   *   • the In Transit tab and its panel — a van is at neither shop, and both
   *     ends need to see it;
   *   • the selection helpers, because a pasted batch can hold a row this
   *     grid is not currently showing.
   * ===================================================================== */
  const defaultLocationId = useMemo(() => defaultLocation(locations)?.id || '', [locations]);
  /**
   * Can this grid be unscoped at all? Only once the workspace really has two
   * shops. Not gated on the viewer's roster: Inventory shows everybody
   * everything today, and this change moves the DEFAULT VIEW, never what
   * anyone may reach. Someone at Mississauga asked "do you have a 128GB
   * iPhone 12?" has to be able to answer "not here, Brampton has two" — a
   * hard wall turns that into a lost sale, and into a duplicate row.
   */
  const multiStore = useMemo(() => activeLocations(locations).length > 1 && !!activeLocationId, [locations, activeLocationId]);
  /**
   * ALL STORES IS A VIEW CHOICE, NOT AN ACTIVE STORE.
   *
   * `useActiveStore` always resolves to a real shop, so "see everything"
   * cannot be expressed by moving the active store — and it must not be,
   * because the active store is a physical fact about which till this iPad
   * writes to (hooks/useActiveStore.ts). Holding it as a local toggle means
   * switching stores in the header moves this grid for free.
   */
  const [showAllStores, setShowAllStores] = useState(false);
  const invScope: StoreScope = showAllStores && multiStore ? ALL_STORES_SCOPE : activeLocationId;
  const scoped = useMemo(
    () => (multiStore ? inventoryAtStore(inventory, invScope, defaultLocationId) : inventory),
    [inventory, invScope, defaultLocationId, multiStore],
  );
  /** Which shop holds a row — for the off-screen hit note and the store column. */
  const storeNameOf = (i: InventoryItem) => locationName(locations, recordStore(i, defaultLocationId));
  /** Is this row at a DIFFERENT shop from the one the grid is filtered to? */
  const outOfScope = (i: InventoryItem) =>
    multiStore && !isAllStores(invScope) && recordStore(i, defaultLocationId) !== invScope;
  /**
   * THE REPAIR LOOKUPS, INDEXED ONCE PER DATA CHANGE RATHER THAN PER ROW.
   *
   * These were called inside the row loop: `linkedRepairFor` filters and sorts
   * the whole repairs array, and `openRepairOf` ran `inventory.find()` over
   * every item and then scanned repairs again — 50 rows × (690 + 400) on every
   * render. Measured at only ~0.3 ms for a page of rows, so this is NOT where
   * the typing lag came from and is not claimed as the fix.
   *
   * It is done anyway because the memoised Row needs RESOLVED VALUES, not
   * lookup functions: a function prop is a new identity each render, and a
   * memo handed one never hits. Indexing is what lets the row be compared at
   * all, and the per-row cost disappearing is a side benefit.
   */
  const repairIndex = useMemo(() => {
    const linked = new Map<string, Repair>();
    const open = new Map<string, Repair>();
    // Bucket the tickets by device FIRST, so each item is resolved against its
    // own handful rather than all 400. Indexing every item against every
    // ticket would be 690 × 400 on each keystroke — slower than the per-row
    // scanning it replaced, which is a real trap: the obvious "index it"
    // rewrite made it worse before this loop was split in two.
    const byItem = new Map<string, Repair[]>();
    for (const r of repairs) {
      const k = r.inventoryId;
      if (!k) continue;
      const bucket = byItem.get(k);
      if (bucket) bucket.push(r); else byItem.set(k, [r]);
    }
    for (const item of inventory) {
      const mine = byItem.get(item.id);
      if (!mine) continue;
      // The SAME domain functions, handed a pre-filtered bucket. Their own
      // `inventoryId` filter is then a no-op, and which ticket wins is still
      // entirely their decision — not re-derived here.
      const l = linkedRepairFor(item.id, mine);
      if (l) linked.set(item.id, l);
      // Only a STILL-OPEN ticket flags the device as in repair; a
      // completed/picked up/cancelled one leaves the SKU cell exactly as it
      // was. Resolved through the ITEM, not just its id, so a SOLD device
      // never shows the orange in-repair SKU however its tickets stand — the
      // device has left the shop, whatever the paperwork still says. See
      // domain/repairVisibility.ts.
      const o = inRepairTicketFor(item, mine);
      if (o) open.set(item.id, o);
    }
    return { linked, open };
  }, [inventory, repairs]);
  const linkedRepairOf = useCallback((id: string) => repairIndex.linked.get(id), [repairIndex]);
  const openRepairOf = useCallback((id: string) => repairIndex.open.get(id), [repairIndex]);
  const isMobile = useIsMobile();
  const [selectMode, setSelectMode] = useState(false); // mobile multi-select
  const [mobileFilter, setMobileFilter] = useState(false);
  // The active section is controlled by App (URL-routed); `setPage` navigates.
  const page = section;
  const setPage = onSelectSection;
  const [pageNum, setPageNum] = useState(1); // pagination within the active sub-page
  const [historyItem, setHistoryItem] = useState<{ item: InventoryItem; mode: 'history' | 'audit' } | null>(null);
  // "Why isn't this on Shopify?" — see WhyNotOnShopifyModal.
  const [whyItem, setWhyItem] = useState<InventoryItem | null>(null);
  const [query, setQuery] = useState('');
  /**
   * THE FILTER RUNS ON A SETTLED QUERY, THE INPUT ON EVERY CHARACTER.
   *
   * `query` is what the box shows and must update instantly — anything else
   * is a laggy caret. `appliedQuery` is what the 690-row filter, the sort and
   * the fifty rows are rebuilt from, and it only moves once typing pauses. So
   * a fast typist's characters all land, and the list catches up a beat later.
   *
   * 140 ms, matching GlobalSearch's existing debounce, so the two feel the
   * same. Trailing edge with a cleanup, so the LAST keystroke is always
   * applied — the failure mode of a naive debounce is the final character
   * never reaching the filter, which looks exactly like the bug being fixed.
   *
   * SCANNING IS DELIBERATELY NOT DEBOUNCED: `scanHits` and `onSearchEnter`
   * below read the live `query`, because a scanner types a whole code in
   * milliseconds and then sends Enter, and 140 ms of lag between the code and
   * the Enter would make it open the wrong thing or nothing at all.
   */
  const [appliedQuery, setAppliedQuery] = useState('');
  useEffect(() => {
    if (query === appliedQuery) return;
    const t = setTimeout(() => setAppliedQuery(query), 140);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query]);
  const [sort, setSort] = useState<Sort | null>(null);
  const [statusFilter, setStatusFilter] = usePersistedFilter<string>('inv_status_filter', userId, 'all');
  // See `openWithStatusFilter`. A ref, not a dependency: this must fire once
  // on arrival and never fight the user afterwards.
  const openedWith = useRef<string | undefined>(openWithStatusFilter);
  useEffect(() => {
    if (openedWith.current) { setStatusFilter(openedWith.current); openedWith.current = undefined; }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // The Sold tab's own type filter — Sold holds every sold device, so this is
  // how "which laptops did we sell" gets asked without splitting the tab.
  const [soldType, setSoldType] = usePersistedFilter<string>('inv_sold_type', userId, 'all');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  /**
   * IS THE CURRENT SELECTION A *BUILT BATCH*?
   *
   * THE DECISION THIS FLAG RECORDS. Wiping the selection when the page, the
   * search, the status filter or the sort changes (see the reset effect below)
   * is kept for a HAND-TICKED selection and abandoned for a BUILT one, rather
   * than removed outright. The two are different intents:
   *
   *   • Ticking rows is scoped to what is on screen. You tick three of the
   *     rows you can see; change the filter and those three rows are no longer
   *     what you were looking at, and a stale tick you have forgotten about is
   *     how a bulk price update lands on the wrong device. Wiping is right.
   *   • A batch built from a list of identifiers is a deliberate, named set.
   *     The owner is ASSEMBLING it, and searching, switching tabs and scanning
   *     are how it gets assembled — a sold device and an in-stock one live on
   *     different tabs, so a batch that cannot cross a tab cannot be built at
   *     all. Wiping is fatal.
   *
   * So the moment anything is added by identifier the selection is pinned, and
   * from then on only a deliberate Clear (or a bulk action that consumes it)
   * empties it. The pin is visible in the bulk bar — a selection that survives
   * a filter change must say that it is doing so, or it becomes the stale tick
   * the wipe existed to prevent.
   */
  const [pinned, setPinned] = useState(false);
  const [hidden, setHidden] = useState<Record<'device' | 'accessory', string[]>>(() => loadLS(LS_HIDDEN, DEFAULT_HIDDEN));
  /**
   * THE OWNER'S OWN COLUMN CHOICE, PER TAB — and the thing that distinguishes
   * "never touched it" from "deliberately set" is simply WHETHER THERE IS AN
   * ENTRY. An absent tab takes the tab's default; the moment the owner toggles
   * a column on a tab, that tab's set is stored and the default stops applying
   * to it, for good.
   *
   * Stored under its own key, so the pre-tabs layout in LS_HIDDEN is still
   * there and still readable (see hiddenFor below) rather than being migrated
   * or stamped over.
   */
  const [hiddenByTab, setHiddenByTab] = useState<Partial<Record<InvSection, string[]>>>(() => loadLS(LS_HIDDEN_BY_TAB, {}));
  const [views, setViews] = useState<SavedView[]>(() => loadLS(LS_VIEWS, []));
  const [menu, setMenu] = useState<null | 'cols' | 'views' | 'filter' | 'export'>(null);
  // A parsed import, planned against live inventory and held until the owner
  // confirms it — see importCSV.
  const [importPlan, setImportPlan] = useState<{ plan: ImportPlan; fileName: string } | null>(null);
  const [expandItem, setExpandItem] = useState<InventoryItem | null>(null);
  const [labelItem, setLabelItem] = useState<InventoryItem | null>(null);
  const [colW, setColW] = useState<ColWidths>(() => loadLS(LS_COLW, { device: {}, accessory: {} }));
  const searchRef = useRef<HTMLInputElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => { localStorage.setItem(LS_HIDDEN, JSON.stringify(hidden)); }, [hidden]);
  useEffect(() => { localStorage.setItem(LS_HIDDEN_BY_TAB, JSON.stringify(hiddenByTab)); }, [hiddenByTab]);
  useEffect(() => { localStorage.setItem(LS_VIEWS, JSON.stringify(views)); }, [views]);
  useEffect(() => { localStorage.setItem(LS_COLW, JSON.stringify(colW)); }, [colW]);

  // Drag-resize: set / clear a column's width override for the active kind.
  const setColumnWidth = (kind: 'device' | 'accessory', key: string, w: number) =>
    setColW(c => ({ ...c, [kind]: { ...c[kind], [key]: Math.max(MIN_COL_W, Math.round(w)) } }));
  const resetColumnWidth = (kind: 'device' | 'accessory', key: string) =>
    setColW(c => { const next = { ...c[kind] }; delete next[key]; return { ...c, [kind]: next }; });
  const resetAllWidths = (kind: 'device' | 'accessory') => setColW(c => ({ ...c, [kind]: {} }));
  // Reset pagination + selection whenever the active page or its filters change
  // — EXCEPT a pinned batch, which is being assembled across exactly these
  // changes (see `pinned` above). `pinned` is read without being a dependency
  // on purpose: this effect must fire on a FILTER change, not when the pin
  // itself flips, and the closure React invokes on a filter change is the one
  // from that render, so the value it reads is current.
  useEffect(() => {
    setPageNum(1);
    if (!pinned) setSelected(new Set());
    setBulkResult(null);
    setBulkPriceOpen(false);
  }, [page, appliedQuery, statusFilter, sort]);

  // One count per tab, from the SAME predicate the tables filter by
  // (domain/deviceSpecs.ts's inTab) — so a tab's badge can never disagree with
  // what opening it shows. Sold crosses the device tabs: a sold laptop is
  // counted under Sold and not under Laptops.
  //
  // THE COUNTS FOLLOW THE STORE FILTER, all but one. "Phones 247" over a grid
  // holding 112 of them would make the tabs the new lie, so they are counted
  // off `scoped`. IN TRANSIT IS THE EXCEPTION and it is deliberate: that tab
  // is fed from the unscoped list because a device in a van is on neither
  // store's shelf and both ends need to see it, so its badge is counted the
  // same way the tab is filled. Scoping one and not the other is what would
  // make them disagree.
  const counts = useMemo(() => ({
    all: scoped.length,
    phones: scoped.filter(i => inTab(i, 'phones')).length,
    laptops: scoped.filter(i => inTab(i, 'laptops')).length,
    accessories: scoped.filter(i => inTab(i, 'accessories')).length,
    other: scoped.filter(i => inTab(i, 'other')).length,
    intransit: inventory.filter(i => inTab(i, 'intransit')).length,
    sold: scoped.filter(i => inTab(i, 'sold')).length,
    lowstock: scoped.filter(isLow).length,
  }), [scoped, inventory]);

  // The searchable text for every row, built ONCE per inventory list rather
  // than re-reading seven fields off every row on every keystroke.
  //
  // Built over the FULL list, not `scoped`: the In Transit tab is unscoped and
  // its rows must still answer a search, and an index that depended on the
  // store filter would be rebuilt every time somebody toggled it.
  const searchIndex = useMemo(() => buildSearchIndex(inventory, getDeviceDisplayName), [inventory]);
  const words = useMemo(() => queryWords(appliedQuery), [appliedQuery]);

  const matchesQuery = (i: InventoryItem) => {
    if (words.length === 0) return true;
    // An IDENTIFIER hit first, compared with separators stripped on both sides
    // (domain/identifierSearch.ts). A stored IMEI written "35 123456 789012 3"
    // never matched a scanner's "351234567890123" under plain substring
    // matching, which is why scans came back "Nothing here" for devices sitting
    // on the shelf.
    if (matchesItemIdentifier(i, appliedQuery.trim())) return true;
    // Then a MULTI-WORD search across everything written on the device
    // (domain/itemSearch.ts). "iPhone 16 128GB White" spans four fields, so
    // testing the whole query as one substring per field found nothing — and
    // storage, colour, carrier, condition, battery health, notes and bought-from
    // were never searched at all.
    const s = searchIndex.get(i.id);
    return s ? matchesWords(s, words) : false;
  };

  const applySort = (rows: InventoryItem[], cols: Col[]) => {
    if (!sort) return rows;
    const col = cols.find(c => c.key === sort.key);
    if (!col) return rows;
    const val = (i: InventoryItem) => col.sortVal ? col.sortVal(i) : ((i as any)[sort.key] ?? '');
    return [...rows].sort((a, b) => {
      const va = val(a), vb = val(b);
      const cmp = typeof va === 'number' && typeof vb === 'number' ? va - vb : String(va).localeCompare(String(vb));
      return sort.dir === 'asc' ? cmp : -cmp;
    });
  };

  // All devices matching the query + status filter — the shared base for both the
  // Devices ("in stock") view and the Sold view.
  //
  // Lifted out of the memo so the SAME query, filter and sort can be applied
  // to two different lists: the store-scoped grid, and the unscoped one the In
  // Transit tab needs. Two pipelines, one set of rules.
  const devicePipeline = (list: InventoryItem[]) => {
    let r = list.filter(i => kindOf(i) === 'device' && matchesQuery(i));
    if (statusFilter === FLAG_UNGRADED) r = r.filter(needsGrading);
    else if (statusFilter === FLAG_STALE_REPAIR) r = r.filter(i => isStalePendingRepair(i, repairs, Date.now()));
    else if (statusFilter === FLAG_ORPHANED_REPAIR) r = r.filter(i => isOrphanedPendingRepair(i, repairs));
    else if (statusFilter !== 'all') r = r.filter(i => i.deviceStatus === statusFilter);
    // Default order: oldest Date In first, so aging stock surfaces at the top and
    // nothing sits forgotten at the bottom. A user's column-header sort overrides
    // this via applySort.
    r = r.sort((a, b) => (a.date || '').localeCompare(b.date || ''));
    return applySort(r, DEVICE_COLS);
  };
  const deviceRows = useMemo(
    () => devicePipeline(scoped),
    [scoped, repairs, appliedQuery, statusFilter, sort],
  );
  // Devices tab = current stock only: once a device is sold it drops out of here
  // and lives only under the Sold tab.
  const devices = useMemo(() => deviceRows.filter(i => !isSold(i)), [deviceRows]);
  // IN-STOCK devices split by type. The split is the whole point of the tabs:
  // adding from a typed tab is what stops `deviceType` being left on its
  // 'Phone' default (domain/deviceSpecs.ts).
  const phones = useMemo(() => devices.filter(i => inTab(i, 'phones')), [devices]);
  const laptops = useMemo(() => devices.filter(i => inTab(i, 'laptops')), [devices]);
  const otherDevices = useMemo(() => devices.filter(i => inTab(i, 'other')), [devices]);
  // IN TRANSIT: on neither store's shelf, and still the company's asset the
  // whole time (domain/transfers.ts). Its own tab rather than a marker among
  // sellable stock — a marker gets missed and the device gets promised to a
  // customer.
  //
  // FED FROM THE UNSCOPED LIST, unchanged by stage 6. `applySend` leaves
  // `locationId` on the SENDER until the other end confirms, so a store filter
  // would show the van to the shop that despatched it and hide it from the one
  // waiting for it — which is precisely the end that needs to know. "Where is
  // my stuff" and "what can I sell today" are different questions; this tab
  // answers the first one for both stores.
  const inTransit = useMemo(
    () => devicePipeline(inventory).filter(i => !isSold(i) && inTab(i, 'intransit')),
    [inventory, repairs, appliedQuery, statusFilter, sort],
  );
  const accessories = useMemo(() => {
    let r = scoped.filter(i => kindOf(i) === 'accessory' && matchesQuery(i)).sort((a, b) => (b.date || '').localeCompare(a.date || ''));
    return applySort(r, ACCESSORY_COLS);
  }, [scoped, appliedQuery, sort]);

  const soldDevices = deviceRows.filter(isSold);
  const lowAccessories = accessories.filter(isLow);

  // Rows/columns/kind for the currently open sub-page (a single table per page).
  const activeKind: 'device' | 'accessory' = tabKind(page);
  // Memoised: a fresh array here is a fresh `cols` prop on every row, which
  // is a guaranteed memo miss for all fifty of them.
  /**
   * A STORE COLUMN, BUT ONLY IN THE COMBINED VIEW.
   *
   * In the scoped view every row is at the store named above the grid, so a
   * column repeating it 50 times is noise. In the combined view it is the
   * answer to the question the view exists for — "not here, Brampton has two"
   * — and without it the rows are indistinguishable. Also shown on the In
   * Transit tab, which is combined whatever the filter says.
   */
  const storeCol: Col = useMemo(() => ({
    key: '__store', label: 'Store', type: 'computed', w: 112, min: 70, max: 180,
    readOnly: true, emphasis: 'muted',
    compute: storeNameOf, sortVal: i => storeNameOf(i).toLowerCase(),
  }), [locations, defaultLocationId]);
  const showStoreCol = multiStore && (isAllStores(invScope) || page === 'intransit');
  const activeCols = useMemo(
    () => {
      const base = visibleCols(activeKind === 'device' ? DEVICE_COLS : ACCESSORY_COLS, canViewCost);
      return showStoreCol ? [...base, storeCol] : base;
    },
    [activeKind, canViewCost, showStoreCol, storeCol],
  );
  // SOLD IS ONE TAB FOR EVERYTHING SOLD, phones and laptops together, with its
  // own type filter inside it — because "what did we sell" is the question, not
  // "what did we sell that was a laptop".
  const soldShown = useMemo(
    () => (soldType === 'all' ? soldDevices : soldDevices.filter(i => effectiveDeviceType(i) === soldType)),
    [soldDevices, soldType],
  );
  const activeRows =
    page === 'phones' ? phones :
    page === 'laptops' ? laptops :
    page === 'other' ? otherDevices :
    page === 'intransit' ? inTransit :
    page === 'sold' ? soldShown :
    page === 'accessories' ? accessories :
    page === 'lowstock' ? lowAccessories : [];
  const activeTitle = INV_SECTIONS.find(x => x.id === page)?.label ?? '';
  const totalPages = Math.max(1, Math.ceil(activeRows.length / PAGE_SIZE));
  const clampedPage = Math.min(pageNum, totalPages);
  const pageRows = activeRows.slice((clampedPage - 1) * PAGE_SIZE, clampedPage * PAGE_SIZE);

  // --- Scanning an identifier ignores the page and the filters ---------------
  //
  // A scan is an unambiguous statement about ONE physical thing: the person
  // holding the scanner already knows which device they mean. Answering
  // "Nothing here" because that device is sold, or is an accessory, or because
  // a status filter this user set weeks ago is still narrow, is the app telling
  // them something they know to be false.
  //
  // So an EXACT normalised identifier match is looked up across the WHOLE
  // inventory and shown above the table with a note saying where it actually
  // lives. Partial and name searches are untouched and still respect the page
  // and the filters — widening those would turn an ordinary search into a
  // firehose. The persisted filter is not changed either; it just stops hiding
  // a scanned code (see usePersistedFilter('inv_status_filter') above).
  const scanHits = useMemo(() => identifierHits(inventory, query), [inventory, query]);
  const onScreenIds = useMemo(() => new Set(activeRows.map(i => i.id)), [activeRows]);
  const offScreenHits = scanHits.filter(i => !onScreenIds.has(i.id));
  // Set only when a scan found nothing at all — never when the table simply has
  // no rows for the current filter, which is a different thing entirely.
  const [scanMsg, setScanMsg] = useState<string | null>(null);
  useEffect(() => { setScanMsg(null); }, [query]);
  /**
   * What the last scan-to-add did. Deliberately NOT `scanMsg`: that one is
   * cleared by the effect above on every query change, and scan-to-add empties
   * the query as its last act, so the feedback would erase itself.
   */
  const [scanAddMsg, setScanAddMsg] = useState<{ ok: boolean; text: string } | null>(null);

  // Focus management for the scanner. A wedge scanner types wherever the caret
  // happens to be; if that is nowhere, the code is simply lost and the person
  // scans again, harder. So the search box takes focus when Inventory opens and
  // gets it back after an item opened by a scan is closed. Skipped on mobile,
  // where focusing an input throws up the on-screen keyboard unasked.
  const focusSearch = () => searchRef.current?.focus();
  const openedByScan = useRef(false);
  useEffect(() => { if (!isMobile) focusSearch(); }, [isMobile]);

  const openItem = (i: InventoryItem, fromScan = false) => {
    openedByScan.current = fromScan;
    setExpandItem(i);
  };
  const closeItem = () => {
    setExpandItem(null);
    if (openedByScan.current && !isMobile) { openedByScan.current = false; focusSearch(); }
  };

  // Enter is what a scanner sends after the code. Exactly one identifier match
  // opens that item outright — that is the whole point of scanning. Several
  // matches are left on screen to choose between, and nothing at all says so in
  // words rather than showing an empty table.
  const onSearchEnter = () => {
    const v = query.trim();
    if (!v) return;
    // SCAN-TO-ADD: the same keystrokes, the opposite intent. The code goes
    // into the batch, the box is emptied for the next handset, and nothing is
    // filtered or opened. Unmatched and ambiguous codes are reported rather
    // than swallowed — a scan that quietly did nothing is a device missing
    // from the offer. (See `scanAdds`.)
    if (scanAdds) {
      const r = resolveBatch(inventory, v);
      addToBatch(batchIds(r));
      // Emptying the box is what stops the scan filtering the table — and it
      // is also why this feedback needs its own state: the effect above wipes
      // `scanMsg` on every query change, this message included.
      setQuery('');
      setScanAddMsg(r.matched.length > 0
        ? {
            ok: true,
            text: `Added ${r.matched[0].item.sku || r.matched[0].item.item}`
              + `${r.matched.length > 1 ? ` +${r.matched.length - 1} more` : ''} to the batch.`,
          }
        : r.ambiguous.length > 0
          ? { ok: false, text: `“${v}” matches ${r.ambiguous[0].items.length} items — not added. Open it from the table instead.` }
          : { ok: false, text: noIdentifierMatchMessage(v) });
      return;
    }
    if (scanHits.length === 1) { setScanMsg(null); openItem(scanHits[0], true); return; }
    /**
     * ENTER ENDS THE TYPING, SO IT FLUSHES THE SEARCH DEBOUNCE.
     *
     * Two reasons. A scanner types a code and sends Enter within a few
     * milliseconds, and waiting 140 ms to narrow the table after it has
     * already been asked to would be the lag this change exists to remove.
     * And the "nothing matches that code" message is decided from
     * `activeRows` — the rows this tab is actually showing — which is
     * debounced, so deciding it now would read the PREVIOUS query's table and
     * stay silent on a code that matches nothing.
     *
     * So the query is applied at once and the decision is left to the render
     * that follows, where `activeRows` has caught up. `pendingScanCheck`
     * carries the code across that one render; the effect below spends it.
     */
    if (appliedQuery.trim() === v) {
      // The debounce has already settled on this code (a slow typist, or a
      // second Enter): `activeRows` is current, so decide now.
      setScanMsg(scanHits.length === 0 && activeRows.length === 0 ? noIdentifierMatchMessage(v) : null);
      return;
    }
    pendingScanCheck.current = v;
    setAppliedQuery(v);
  };

  const pendingScanCheck = useRef<string | null>(null);
  useEffect(() => {
    const v = pendingScanCheck.current;
    // Only once the applied query really is the scanned code — never on an
    // ordinary debounce tick, and never twice for one Enter.
    if (v === null || appliedQuery.trim() !== v) return;
    pendingScanCheck.current = null;
    setScanMsg(scanHits.length === 0 && activeRows.length === 0 ? noIdentifierMatchMessage(v) : null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [appliedQuery, activeRows, scanHits]);

  // --- actions ---
  // --- Adding an item -------------------------------------------------------
  //
  // "Add Device" used to open NO FORM. It allocated a SKU and immediately SAVED
  // a blank device to Firestore, then dropped the user into the inline table.
  // Nothing was focused, so a USB/Bluetooth scanner — which types the code and
  // then sends Enter — typed into nothing; and every click that wasn't followed
  // through left an empty junk device in inventory, counted in every stock
  // figure. It now opens the real add form (ItemFormModal), which focuses the
  // IMEI field, handles the scanner's Enter, runs the duplicate guard, and
  // WRITES NOTHING until Save.
  const [addKind, setAddKind] = useState<ItemKind | null>(null);
  // The three tabs that replaced the single Devices tab. Everything that used
  // to say `page === 'devices'` means "one of these" — the status filter, the
  // quick-add row, the bulk actions.
  const isDeviceStockTab = page === 'phones' || page === 'laptops' || page === 'other';
  // Opening Add from outside a device tab lands on Phones, which is where the
  // old Devices tab pointed.
  const openAddDevice = () => { if (!isDeviceStockTab) setPage('phones'); setAddKind('device'); };
  const openAddAccessory = () => { setPage('accessories'); setAddKind('accessory'); };

  // The inline "Quick add row", kept for people who prefer typing straight into
  // the table. It is a LOCAL DRAFT: it exists only on screen until the first
  // field is filled in, at which point it is saved for real (SKU allocated
  // then). An abandoned draft leaves nothing behind.
  const [draft, setDraft] = useState<InventoryItem | null>(null);
  /**
   * The previewed SKU the current draft row is showing.
   *
   * Kept beside the draft rather than on it, so `commitDraft` can tell an
   * UNTOUCHED preview from a SKU the owner typed on purpose: if the field
   * still holds this, nobody chose it and the real number is allocated; if it
   * holds anything else, that is a deliberate custom SKU and it is kept.
   */
  const [draftSku, setDraftSku] = useState('');
  const blankDevice = (): InventoryItem => ({ id: uid(), kind: 'device', sku: '', date: today(), item: '', imei: '', boughtFrom: '', purchaseCost: 0, repairCost: 0, soldDate: '', soldTo: '', salePrice: 0, deviceType: 'Phone', brand: '', model: '', storage: '', color: '', carrier: '', batteryHealth: '', condition: 'Good', purchaseSource: '', targetSalePrice: 0, deviceStatus: 'ready', notes: '' });
  const blankAccessory = (): InventoryItem => ({ id: uid(), kind: 'accessory', sku: '', date: today(), item: '', imei: '', boughtFrom: '', purchaseCost: 0, repairCost: 0, soldDate: '', soldTo: '', salePrice: 0, manufacturerBarcode: '', category: '', quantity: 1, costPerUnit: 0, sellingPrice: 0, lowStockThreshold: 3, notes: '' });
  // A quick-add row inherits the TAB's type, the same as the Add form — so a
  // row typed straight into the Laptops table is a laptop.
  // THE SKU IS FILLED IN THE MOMENT THE ROW APPEARS. The SKU column sits at
  // the front of the row and used to render empty, so typing there was the
  // natural first move — and it silently replaced the generated number.
  const startDraft = (row: InventoryItem) => {
    const sku = previewSku ? previewSku(kindOf(row), row.deviceType) : '';
    setDraftSku(sku);
    setDraft({ ...row, sku });
  };
  const addDeviceRow = async () => {
    if (!isDeviceStockTab) setPage('phones');
    startDraft({ ...blankDevice(), deviceType: tabAddsType(page) ?? 'Phone' });
  };
  const addAccessoryRow = async () => { setPage('accessories'); startDraft(blankAccessory()); };

  // The first edit to a draft row is what creates it. Until then it is not in
  // the database at all.
  const commitDraft = async (field: keyof InventoryItem, value: any) => {
    if (!draft) return;
    // THE EDIT IS APPLIED FIRST, and the SKU decided after it.
    //
    // THE BUG THIS FIXES: this used to spread `sku` and THEN `[field]: value`,
    // so when the field being edited WAS `sku`, the typed text overwrote the
    // number that had just been allocated — and because `nextSku` never
    // reuses a number, the counter had already advanced and that SKU was gone.
    // The owner typed into the SKU column (the first column, rendering empty)
    // and got an item called `eee` with no auto-number, silently.
    const next = { ...draft, [field]: value } as InventoryItem;
    const typed = (next.sku || '').trim();
    // UNTOUCHED PREVIEW → allocate for real. The preview is not a
    // reservation, so the authoritative number comes from the atomic
    // allocator here, which is also what keeps two rows in a row distinct.
    // ANYTHING ELSE → the owner typed a SKU on purpose, and it is kept.
    const sku = typed && typed !== draftSku
      ? typed
      : await onGenerateSku(kindOf(next), next.deviceType);
    onSave({ ...next, sku });
    setDraft(null);
    setDraftSku('');
  };
  const updateRow = (id: string, field: keyof InventoryItem, value: any) => {
    if (draft && id === draft.id) return commitDraft(field, value);
    return onUpdate(id, field, value);
  };

  // Junk left over from the old behaviour. Listed for the owner to review —
  // NEVER auto-deleted (domain/blankRows.ts).
  //
  // NOT store-scoped, on purpose. A blank row has no `locationId`, so scoping
  // would file every one of them under the default store and let the other
  // shop's view report the workspace clean. This is a cleanup tool, not a
  // stock figure, and it is better over-inclusive.
  const [showCleanup, setShowCleanup] = useState(false);
  const junk = useMemo(() => blankRows(inventory), [inventory]);
  // The draft is shown at the top of the table it belongs to, and nowhere else.
  const draftOnThisPage = !!draft && kindOf(draft!) === activeKind
    && (activeKind === 'device' ? isDeviceStockTab : page === 'accessories');
  const sheetRows = draftOnThisPage ? [draft!, ...pageRows] : pageRows;

  /* ---------------- STABLE ROW CALLBACKS AND COLUMNS -----------------------
   *
   * The memoised Row (below) can only skip a render if every prop it is given
   * is identity-stable. These were inline arrows and freshly-built arrays at
   * the <Sheet> call, so all fifty rows failed their memo check on every
   * keystroke and the memo saved nothing.
   *
   * `useStableCallback` rather than `useCallback` for the handlers, because
   * several of them close over props App rebuilds on its own renders — see
   * that hook for why depending on those would defeat the purpose. The
   * columns are a `useMemo`, since they genuinely must change when the tab or
   * the hidden-column set does. */
  const rowUpdate = useStableCallback(updateRow);
  const rowDelete = useStableCallback((id: string) => {
    if (draft && id === draft.id) { setDraft(null); setDraftSku(''); return; }
    onDelete(id);
  });
  // `duplicate` is declared below; the wrapper reads it at call time.
  const rowDuplicate = useStableCallback((i: InventoryItem) => duplicate(i));
  const rowExpand = useStableCallback((it: InventoryItem) => openItem(it));
  const rowLabel = useStableCallback((it: InventoryItem) => setLabelItem(it));
  const rowHistory = useStableCallback((it: InventoryItem, mode: 'history' | 'audit') => setHistoryItem({ item: it, mode }));
  const rowWhyShopify = useStableCallback((it: InventoryItem) => setWhyItem(it));
  // These two stay UNDEFINED when the prop is absent — the row renders a
  // different cell for "this viewer cannot open repairs" and a stable no-op
  // would silently turn that into a dead button.
  const createRepair = useStableCallback((it: InventoryItem) => onCreateRepair?.(it));
  const openRepair = useStableCallback((id: string) => onOpenRepair?.(id));
  const rowCreateRepair = onCreateRepair ? createRepair : undefined;
  const rowOpenRepair = onOpenRepair ? openRepair : undefined;
  const duplicate = async (i: InventoryItem) => {
    const k = kindOf(i);
    const sku = await onGenerateSku(k, i.deviceType);
    onSave({ ...i, id: uid(), sku, soldDate: '', soldTo: '', salePrice: 0, deviceStatus: k === 'device' ? 'ready' : i.deviceStatus });
  };
  const toggleSel = useStableCallback((id: string) => setSelected(s => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; }));
  const toggleSelAll = (rows: InventoryItem[]) => setSelected(s => {
    const allSel = rows.every(r => s.has(r.id));
    const n = new Set(s); rows.forEach(r => allSel ? n.delete(r.id) : n.add(r.id)); return n;
  });
  /**
   * EMPTYING THE SELECTION IS ALWAYS DELIBERATE — and always unpins, so the
   * next hand-ticked selection goes back to the ordinary wipe-on-filter
   * behaviour. Every place that used to call `setSelected(new Set())` goes
   * through here, so there is one way to end a batch rather than five.
   */
  const clearSelection = () => { setSelected(new Set()); setPinned(false); };

  /* --- BUILDING A BATCH FROM IDENTIFIERS (domain/batchSelection.ts) ------- */
  const [batchOpen, setBatchOpen] = useState(false);
  const [batchText, setBatchText] = useState('');
  const [batchResolved, setBatchResolved] = useState<BatchResolution | null>(null);
  const [batchNote, setBatchNote] = useState<string | null>(null);
  /**
   * SCAN-TO-ADD. The scanner types into the search box and sends Enter, so
   * every scan used to REPLACE the query — which filtered the table and (via
   * the reset effect) threw away everything selected so far. With this on,
   * Enter resolves the code, ADDS it to the batch and clears the box ready for
   * the next handset; the query never lingers, so nothing is filtered either.
   *
   * It is a visible, explicit mode rather than a guess at intent: the same
   * keystrokes mean "find this one" and "add this one", and the only honest
   * way to tell them apart is to ask.
   */
  const [scanAdds, setScanAdds] = useState(false);

  /** Add resolved ids to the selection, pinning it as a built batch. */
  const addToBatch = (ids: string[]) => {
    if (ids.length === 0) return;
    setPinned(true);
    // On a phone the bulk bar only exists in selection mode, so a batch built
    // there would otherwise be invisible and unusable.
    if (isMobile) setSelectMode(true);
    setSelected(s => { const n = new Set(s); ids.forEach(id => n.add(id)); return n; });
  };

  /** Resolve the pasted blob and show what it found — nothing is selected yet. */
  const resolvePaste = () => {
    const count = parseIdentifierList(batchText).length;
    if (count > MAX_BATCH_PASTE) { setBatchResolved(null); setBatchNote(batchPasteTooLargeMessage(count)); return; }
    setBatchNote(null);
    setBatchResolved(resolveBatch(inventory, batchText));
  };

  /* --- SELLING THE BATCH AS ONE SALE (domain/sellBatch.ts) --------------- */
  const [sellPlan, setSellPlan] = useState<SellBatchPlan | null>(null);
  const [sellTooLarge, setSellTooLarge] = useState<string | null>(null);

  /**
   * Plan it and show it. A CONFIRMATION STEP IS RIGHT HERE, unlike the label
   * batch (which deliberately has none): this one leaves the screen. The owner
   * lands in Quick Sale with a cart already full, and the three things they
   * need to know — what is not being sent, what is reserved or on the bench,
   * and what the lot would come to at target prices — can only be read before
   * they go, not after.
   */
  const openSellBatch = () => {
    const items = inventory.filter(i => selected.has(i.id));
    const plan = planSellBatch(items);
    if (plan.sellable.length > MAX_SELL_BATCH) {
      setSellTooLarge(sellBatchTooLargeMessage(plan.sellable.length));
      setSellPlan(null);
      return;
    }
    setSellTooLarge(null);
    setSellPlan(plan);
  };

  const confirmSellBatch = () => {
    if (!sellPlan || !onSellSelection) return;
    onSellSelection(sellPlan.sellable.map(i => i.id));
    setSellPlan(null);
    // The batch has been handed over; leaving it ticked behind us is how the
    // same lot gets sent twice.
    clearSelection();
  };

  /** Commit the resolution the owner has just read. */
  const applyPaste = () => {
    if (!batchResolved) return;
    const ids = batchIds(batchResolved);
    addToBatch(ids);
    setBatchNote(`Added ${ids.length} item${ids.length === 1 ? '' : 's'} to the batch.`);
    setBatchResolved(null);
    setBatchText('');
    setBatchOpen(false);
  };
  // SENDING TO THE OTHER STORE. Offered only when there is another store this
  // person may send to, and only from a tab holding sellable stock — a sold
  // device is not the shop's to move and one already in transit is in a car.
  const [sendOpen, setSendOpen] = useState(false);
  const sendableSelection = useMemo(
    () => checkSend(inventory.filter(i => selected.has(i.id))).sendable,
    [inventory, selected],
  );
  const canSend = !!onSendTransfer
    && canSendFrom(me || undefined, locations, activeLocationId)
    && actableStores(me || undefined, locations).some(l => l.id !== activeLocationId);

  const bulkDelete = () => { selected.forEach(id => onDelete(id)); clearSelection(); };
  const bulkStatus = (status: DeviceStatus) => { selected.forEach(id => { const it = inventory.find(x => x.id === id); if (it && kindOf(it) === 'device') onUpdate(id, 'deviceStatus', status); }); };

  // Bulk price / listed actions run each write independently and report which
  // ones actually succeeded — a multi-select action must never silently drop
  // failures for some items while claiming success for the whole selection.
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkResult, setBulkResult] = useState<{ ok: number; fail: number; failLabels: string[] } | null>(null);
  const [bulkPriceOpen, setBulkPriceOpen] = useState(false);
  const [bulkPriceValue, setBulkPriceValue] = useState('');

  const labelOf = (id: string) => { const it = inventory.find(x => x.id === id); return it?.sku || it?.item || id; };

  const runBulk = async (ids: string[], apply: (id: string) => void | Promise<void>) => {
    setBulkBusy(true);
    setBulkResult(null);
    const results = await Promise.allSettled(ids.map(id => Promise.resolve(apply(id))));
    const fails = results
      .map((r, idx) => ({ r, id: ids[idx] }))
      .filter((x): x is { r: PromiseRejectedResult; id: string } => x.r.status === 'rejected');
    setBulkBusy(false);
    setBulkResult({ ok: ids.length - fails.length, fail: fails.length, failLabels: fails.map(f => labelOf(f.id)) });
  };

  const bulkMarkListed = () => runBulk([...selected], id => onUpdate(id, 'listed', true));

  const applyBulkPrice = () => {
    const price = parseFloat(bulkPriceValue);
    if (!isFinite(price) || price < 0) return;
    setBulkPriceOpen(false); setBulkPriceValue('');
    runBulk([...selected], id => {
      const it = inventory.find(x => x.id === id);
      if (!it) return Promise.reject(new Error('Item no longer exists'));
      return onUpdate(id, priceFieldFor(it), price);
    });
  };

  const bulkPrintShelfTags = () => {
    const items = inventory.filter(i => selected.has(i.id));
    printShelfTagsBatch(items, { storeName: getStoreProfile().storeName });
  };

  /**
   * PRINT A QR LABEL FOR EVERY SELECTED ROW, IN ONE JOB.
   *
   * The shelf tag has had a bulk action all along; the QR label — the one the
   * owner puts on a device in the showcase — did not, so putting a shelf of
   * stock out meant opening the Print Label modal once per device.
   *
   * Everything about one label (the template, the Show QR / barcode / status
   * toggles, the content, the images) comes from the SAME builders the modal
   * uses, reading the owner's saved preferences — see
   * services/inventoryLabel.ts. No second set of settings, and nothing to
   * re-pick per batch.
   */
  const bulkPrintLabels = () => {
    const items = inventory.filter(i => selected.has(i.id));
    if (items.length === 0) return;
    const sizes = getLabelSizes();
    const prefs = loadLabelPrefs(sizes);
    const media = sizes.find(t => t.id === prefs.template) || sizes[0];
    if (!media) return;
    void printInventoryLabelsBatch(items, media, prefs, {
      storeName: getStoreProfile().storeName,
      spacing: getLabelSpacing(),
    });
  };

  const exportCSV = (rows: InventoryItem[], cols: Col[], name: string, withKind = true) => {
    const blob = new Blob([toCSV(rows, cols, canViewCost, withKind)], { type: 'text/csv;charset=utf-8;' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `${name}_${today()}.csv`; a.click();
  };

  /* ---------------- EXPORT WHAT IS ON THE SCREEN ----------------
   *
   * The export used to hand `exportCSV` the raw `inventory` array and the
   * union of DEVICE_COLS and ACCESSORY_COLS. Selecting Laptops and pressing
   * Export produced all 640 rows in the workspace — every accessory, 388 sold
   * devices — in a sheet with two record shapes jammed together, so it
   * carried `kind` plus a duplicate `date`, `sku` and `item`, and half of
   * every row was empty.
   *
   * `activeRows` and `activeCols` are what the grid itself renders, and they
   * already have the tab, the search box, the status filter (stale- and
   * orphaned-repair flags included) and the sort applied. Exporting those is
   * the whole fix for the first fault: there is now ONE source for "what is
   * being looked at", so the file and the screen cannot disagree again.
   *
   * `activeCols` is filtered for COST PERMISSION ONLY, never for hidden-ness,
   * which is deliberate and load-bearing: Status is hidden by default, and a
   * column that silently dropped out of the file because it was hidden on
   * screen would be this same bug wearing a different hat.
   *
   * No `kind` column — every tab holds one kind, so it would be a constant.
   * `importCSV` infers the kind when the column is absent (see there), so
   * these files still round-trip.
   */
  const exportTab = () => exportCSV(activeRows, activeCols, page, false);

  /**
   * EVERYTHING, AS A DELIBERATE SECOND ACTION.
   *
   * Still a real need — backups, the accountant, a bulk edit in a
   * spreadsheet — so it keeps its own entry rather than being removed. What
   * must not happen is the old behaviour, where the obvious button quietly
   * did the broad thing.
   *
   * It is a small menu off the Export button rather than a second button,
   * because a menu can SAY WHAT EACH ONE WILL GIVE YOU: the two entries carry
   * their own row counts, so "Laptops (12 rows)" beside "Everything (640
   * rows, 2 files)" makes the difference impossible to miss at the moment of
   * choosing. A second icon button on a toolbar that already has six would
   * have been one more unlabelled download arrow.
   *
   * TWO FILES, not one sheet. A device and an accessory are different record
   * shapes; merging them is what produced the duplicate headers and the
   * half-empty rows.
   */
  const allDevices = useMemo(() => inventory.filter(i => kindOf(i) === 'device'), [inventory]);
  const allAccessories = useMemo(() => inventory.filter(i => kindOf(i) === 'accessory'), [inventory]);
  /**
   * THE BUYER-SAFE SHEET (domain/offerSheet.ts).
   *
   * Same source of truth as `exportTab` — `activeRows`, so the tab, the search
   * box, the status filter and the sort all apply — with ONE addition: when
   * there is a selection, the selection IS the export. That is the whole point
   * of the wholesale flow. The batch built from a pasted list spans tabs by
   * design (a reserved device and an in-stock one are on different tabs), so
   * narrowing it back down to the open tab would throw away exactly the thing
   * that was just assembled. `inventory.filter` rather than
   * `activeRows.filter`, for that reason.
   *
   * The menu entry names its own row count AND what the file leaves out, so
   * the promise is on screen at the moment of export rather than in a comment
   * in a module nobody reading their email has seen.
   */
  const offerRows = selected.size > 0 ? inventory.filter(i => selected.has(i.id)) : activeRows;
  const exportOfferSheet = () => {
    const blob = new Blob([offerSheetCsv(offerRows)], { type: 'text/csv;charset=utf-8;' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = offerSheetFileName(today());
    a.click();
    setMenu(null);
  };

  const exportEverything = () => {
    exportCSV(allDevices, visibleCols(DEVICE_COLS, canViewCost), 'inventory-devices');
    exportCSV(allAccessories, visibleCols(ACCESSORY_COLS, canViewCost), 'inventory-accessories');
    setMenu(null);
  };
  /**
   * IMPORT MATCHES, AND SHOWS ITS WORKING BEFORE IT WRITES ANYTHING.
   *
   * It used to build every row as a new record and save it immediately, so
   * exporting, marking up in Excel and importing back DOUBLED the inventory —
   * two records per SKU, two per IMEI, silently. See
   * domain/inventoryImport.ts for the matching and for what an import is
   * allowed to overwrite.
   *
   * NOTHING IS WRITTEN UNTIL THE OWNER SEES THE COUNTS. The file is parsed,
   * planned against live inventory and held; the dialog says how many rows
   * would update, how many are new and which conflict, and only then does
   * Apply run. An import that cannot be previewed is one that cannot safely
   * be run — which is exactly how this bug stayed invisible.
   */
  const importCSV = (file: File) => {
    const reader = new FileReader();
    reader.onload = e => {
      const rows = parseCSV(String(e.target?.result || ''));
      if (rows.length === 0) { window.alert('That file has no rows.'); return; }
      setImportPlan({ plan: planImport(rows, inventory), fileName: file.name });
    };
    reader.readAsText(file);
  };

  const applyImportPlan = async () => {
    const pending = importPlan;
    if (!pending) return;
    setImportPlan(null);
    for (const o of pending.plan.outcomes) {
      if (o.kind === 'conflict') continue;      // reported in the dialog, never merged
      if (o.kind === 'update') { onSave(applyImportRow(o.existing, o.row)); continue; }
      const k: ItemKind = importedKind(o.row);
      const sku = rowSku(o.row) || await onGenerateSku(k, (o.row.deviceType as DeviceType) || undefined);
      onSave(newImportedItem(o.row, k, uid(), sku, today()));
    }
  };

  const saveView = () => {
    const name = prompt('Save current view as:');
    if (!name) return;
    // A saved view has always been per PAGE, so it stores the column set of
    // the page it was saved on — now read through hiddenFor, so a view saved
    // on Laptops captures the laptop columns rather than the legacy per-kind
    // set it would have captured before.
    setViews(v => [...v.filter(x => x.name !== name), {
      name, page, query, sort, statusFilter,
      hidden: { ...hidden, [tabKind(page)]: hiddenFor(page) },
    }]);
  };
  const applyView = (v: SavedView) => {
    const target = ((v as any).page === 'devices' ? 'phones' : (v as any).page ?? 'phones') as Page;
    setPage(target); setQuery(v.query); setSort(v.sort); setStatusFilter(v.statusFilter);
    setHidden(v.hidden);
    // Applied to the view's OWN tab as a deliberate choice, so it survives the
    // per-tab defaults — a saved view is as explicit as a toggle.
    setHiddenByTab(h => ({ ...h, [target]: v.hidden[tabKind(target)] ?? [] }));
    setMenu(null);
  };

  const onSortToggle = (key: string) => setSort(s => s?.key === key ? (s.dir === 'asc' ? { key, dir: 'desc' } : null) : { key, dir: 'asc' });

  /**
   * WHICH COLUMNS ARE HIDDEN ON THE TAB IN FRONT OF YOU.
   *
   * In order:
   *   1. THE OWNER'S OWN SET for this tab, if they have ever toggled a column
   *      on it. Presence of the entry IS the record that they chose — nothing
   *      here ever overwrites it.
   *   2. For ACCESSORIES (and Low Stock, its view), the existing per-kind
   *      set — those columns are unchanged by this work, so they keep
   *      behaving exactly as they did.
   *   3. A LEGACY CUSTOMISED SET on the PHONES tab. Anybody who trimmed the
   *      old single Devices tab made that choice about the list Phones is the
   *      direct successor of, so it is honoured there — and NOT propagated to
   *      Laptops, which would be the "stamping over" problem in reverse:
   *      their old choice would hide the laptop specs they have never seen.
   *   4. The tab's default.
   */
  const legacyCustomised = JSON.stringify([...hidden.device].sort()) !== JSON.stringify([...DEFAULT_HIDDEN.device].sort());
  const hiddenFor = (tab: InvSection): string[] => {
    const own = hiddenByTab[tab];
    if (own) return own;
    if (tabKind(tab) === 'accessory') return hidden.accessory;
    // A legacy customised set predates the Status column, so it would leave it
    // SHOWN for exactly the people who have been most deliberate about their
    // columns. Union it in; an explicit toggle still wins, because that writes
    // `hiddenByTab` which is checked above.
    if (tab === 'phones' && legacyCustomised) return [...hidden.device, STATUS_COL];
    return TAB_HIDDEN_DEFAULT[tab] ?? hidden.device;
  };
  const activeHidden = hiddenFor(page);

  /**
   * The columns that EXIST on this tab at all — before anything is hidden.
   *
   * Only one thing is removed rather than hidden: the inline Type dropdown on
   * Phones and Laptops, where every row is already that type (TYPELESS_TABS).
   */
  const colsOnTab = (tab: InvSection, cols: Col[]): Col[] =>
    (TYPELESS_TABS.includes(tab) ? cols.filter(c => c.key !== 'deviceType') : cols);

  const toggleCol = (tab: InvSection, key: string) =>
    setHiddenByTab(h => {
      const cur = h[tab] ?? hiddenFor(tab);
      return { ...h, [tab]: cur.includes(key) ? cur.filter(k => k !== key) : [...cur, key] };
    });

  const visCols = (tab: InvSection, cols: Col[]) => {
    const hide = hiddenFor(tab);
    return colsOnTab(tab, cols).filter(c => !c.hideCol && !hide.includes(c.key));
  };

  /**
   * The columns handed to the grid, memoised so the array identity only
   * changes when the columns really do. Rebuilt inline at the <Sheet> call
   * before, which was a new array every render and therefore a guaranteed
   * miss on every memoised row.
   *
   * The deps are everything `visCols` reads through `hiddenFor`: the tab, the
   * column set for its kind, and both halves of the hidden-column state
   * (`hiddenByTab` wins, `hidden` is the pre-tabs fallback, and
   * `legacyCustomised` decides whether Status is unioned in).
   */
  const sheetCols = useMemo(
    () => visCols(page, activeCols),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [page, activeCols, hidden, hiddenByTab, legacyCustomised],
  );

  const sectionCount: Record<InvSection, number> = { phones: counts.phones, laptops: counts.laptops, accessories: counts.accessories, other: counts.other, intransit: counts.intransit, sold: counts.sold, lowstock: counts.lowstock };

  // Compact top navigation: switches inventory sections (not table filters).
  // A single horizontally-scrollable pill row serves both desktop and mobile,
  // so it never causes page-level horizontal overflow.
  const SectionSwitcher = (
    <nav aria-label="Inventory sections" className="flex gap-2 overflow-x-auto pb-1 -mx-1 px-1">
      {INV_SECTIONS.map(s => {
        const active = page === s.id;
        return (
          <button key={s.id} onClick={() => setPage(s.id)} aria-current={active ? 'page' : undefined}
            className={`shrink-0 whitespace-nowrap flex items-center gap-2 px-3.5 py-2 rounded-lg text-sm font-medium border transition-colors ${
              active
                ? 'bg-indigo-600 border-indigo-600 text-white shadow-sm'
                : 'bg-white dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700 hover:border-indigo-300'
            }`}>
            {s.label}
            <span className={`text-xs ${active ? 'text-indigo-100' : 'text-slate-400'}`}>{sectionCount[s.id]}</span>
          </button>
        );
      })}
    </nav>
  );

  // The very first item. These open the same add FORM as the toolbar buttons —
  // the inline draft row has no table to live in on this screen, so pointing
  // them at it would give a button that does nothing at all.
  const addForm = addKind ? (
    // ADDING FROM A TAB SETS THE TYPE. This is the actual fix: the dropdown
    // was never missing, it was just easy to leave on 'Phone'. Add from the
    // Laptops tab and it is a laptop, with nothing to forget
    // (domain/deviceSpecs.ts's tabAddsType).
    <ItemFormModal initialKind={addKind} initialDeviceType={addKind === 'device' ? tabAddsType(page) : undefined}
      canViewCost={canViewCost} deviceBuyers={deviceBuyers}
      inventory={inventory} customers={customers} onCreateCustomer={onCreateCustomer}
      onSave={(item) => { onSave(item); setAddKind(null); }}
      onGenerateSku={onGenerateSku}
      onOpenDuplicate={(it) => { setAddKind(null); openItem(it); }}
      workspaceId={workspaceId} currentUserId={currentUserId} onFindStockPhoto={onFindStockPhoto} deviceWarrantyDays={deviceWarrantyDays}
      onClose={() => { setAddKind(null); if (!isMobile) focusSearch(); }} />
  ) : null;

  if (inventory.length === 0) {
    return (
      <div className="h-full min-h-[60vh] flex flex-col items-center justify-center text-center gap-4">
        <div className="w-16 h-16 rounded-2xl bg-slate-100 dark:bg-slate-800 flex items-center justify-center"><Boxes className="w-8 h-8 text-slate-300" /></div>
        <div>
          <p className="text-lg font-bold text-slate-800 dark:text-slate-100">No inventory yet</p>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">Add your first device or accessory, or load sample data to explore.</p>
        </div>
        <div className="flex gap-2 flex-wrap justify-center">
          <button onClick={openAddDevice} className="flex items-center gap-2 px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-sm font-medium"><Smartphone className="w-4 h-4" /> Add Device</button>
          <button onClick={openAddAccessory} className="flex items-center gap-2 px-4 py-2 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 rounded-lg text-sm font-medium"><Package className="w-4 h-4" /> Add Accessory</button>
          {onSeed && <button onClick={onSeed} className="flex items-center gap-2 px-4 py-2 bg-white dark:bg-slate-800 border border-indigo-300 dark:border-indigo-700 text-indigo-600 dark:text-indigo-300 rounded-lg text-sm font-medium"><Boxes className="w-4 h-4" /> Load Sample Data</button>}
        </div>
        {addForm}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4 h-full" onClick={() => menu && setMenu(null)}>
      {/* Top section switcher (Devices / Accessories / Sold / Low Stock) */}
      {SectionSwitcher}

      {/* Section title */}
      <div className="flex items-baseline gap-2">
        <h2 className="text-lg font-bold text-slate-800 dark:text-slate-100 leading-tight">{activeTitle}</h2>
        <span className="text-sm text-slate-400">{activeRows.length}</span>
      </div>

      {/* WHOSE STOCK THIS IS, IN THE SAME CONTROL THE MONEY SCREENS USE.
          The Filters menu was the obvious home and is the wrong one twice
          over: it only renders on the device stock tabs, so Accessories and
          Sold would have had no way to change the filter they were obeying;
          and a setting folded behind a menu is exactly the shape of thing
          that gets left on and forgotten, while EVERY COUNT ON THIS SCREEN
          depends on it. StoreScopePicker is already the shop's answer to
          "this is not a caption, this is which shop you are looking at" —
          see its own comment — so the Inventory grid uses it rather than
          inventing a second vocabulary for the same idea.

          Its money caveat is suppressed: that text is about profit before
          company overhead, which has nothing to do with a stock list. */}
      {multiStore && (
        <div className="-mt-1">
          <StoreScopePicker
            scope={invScope}
            choices={[activeLocationId, ALL_STORES_SCOPE]}
            locations={locations}
            showNote={false}
            onChange={s => setShowAllStores(isAllStores(s))}
          />
          <p className="text-xs text-slate-400 mt-1.5">
            {isAllStores(invScope)
              ? 'Every store’s stock together — the Store column says which shop holds each row. Counts below are company-wide.'
              : `Only stock at ${locationName(locations, activeLocationId)}. Scan or search a SKU or IMEI to find a device at the other store.`}
          </p>
        </div>
      )}

      {/* SOLD CROSSES THESE TABS, and that is the one thing about this layout
          somebody could lose a device over: a laptop that sold is in Sold and
          NOT in Laptops. Said on screen rather than left to be worked out. */}
      {isDeviceStockTab && (
        <p className="text-xs text-slate-400 -mt-2">
          {/* "HERE" NOW MEANS HERE. This line said `here` and meant the whole
              company, which is the small version of the bug this change is
              about: with one shop it was true, with two it was a claim the
              screen could not back up. */}
          {multiStore
            ? (isAllStores(invScope)
              ? 'In stock at every store'
              : `In stock at ${locationName(locations, activeLocationId)}`)
            : 'In stock here only'}
          {' — anything sold moves to the '}
          <button onClick={() => setPage('sold')} className="underline font-medium hover:text-indigo-500">Sold tab</button>
          {counts.sold > 0 ? ` (${counts.sold})` : ''}
          {/* Multi-store stage 4: a device being moved between stores is on
              neither shelf, so it is not in this list either. */}
          {counts.intransit > 0 && (
            <>
              , and anything being moved between stores to{' '}
              <button onClick={() => setPage('intransit')} className="underline font-medium hover:text-indigo-500">In Transit</button>
              {` (${counts.intransit})`}
            </>
          )}.
          {page === 'other' && ' Tablets, watches, consoles and desktop PCs.'}
        </p>
      )}
      {page === 'sold' && (
        <p className="text-xs text-slate-400 -mt-2">
          Everything sold, every kind of device together. Filter by type below.
        </p>
      )}
      {/* IN TRANSIT. On neither store's shelf and still the company's asset —
          visible to both stores and the owner, because in transit is where
          things get lost. */}
      {page === 'intransit' && (
        <>
          <p className="text-xs text-slate-400 -mt-2">
            Being moved between stores. Not sellable at either end until somebody at the
            destination confirms it arrived — and still counted in inventory value the whole time.
          </p>
          {onReceiveTransfer && onCancelTransfer && (
            <InTransitPanel transfers={transfers} inventory={inventory} locations={locations}
              me={me} now={Date.now()}
              onReceive={onReceiveTransfer} onCancel={onCancelTransfer} />
          )}
        </>
      )}

          {/* Controls (scoped to this page) */}
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative flex-1 min-w-[220px]">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input ref={searchRef} value={query} onChange={e => setQuery(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); onSearchEnter(); } }}
                placeholder={scanAdds
                  ? 'Scan to ADD to the batch — each code is added, not searched…'
                  : 'Scan or search by SKU, IMEI, serial, barcode, or name…'}
                className={`w-full pl-9 pr-24 py-2.5 bg-white dark:bg-slate-900 border rounded-lg text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-500 ${scanAdds ? 'border-indigo-500 ring-1 ring-indigo-300 dark:ring-indigo-700' : 'border-slate-200 dark:border-slate-700'}`} />
              <span className={`absolute right-3 top-1/2 -translate-y-1/2 flex items-center gap-1 text-[11px] ${scanAdds ? 'text-indigo-600 dark:text-indigo-400 font-medium' : 'text-slate-400'}`}>
                <ScanLine className="w-3.5 h-3.5" /> {scanAdds ? 'adding to batch' : 'scanner ready'}
              </span>
            </div>

            {/* BUILDING A BATCH BY IDENTIFIER — the wholesale case. Both of
                these pin the selection, so it survives the search, tab, filter
                and sort changes that building it requires. */}
            <button onClick={() => { setBatchOpen(true); setBatchResolved(null); setBatchNote(null); }}
              title="Paste a list of SKUs, IMEIs or serials and select all of them"
              className="flex items-center gap-2 px-3 py-2.5 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-sm text-slate-700 dark:text-slate-200 hover:border-indigo-400">
              <ListPlus className="w-4 h-4" /> <span className="hidden lg:inline">Paste list</span>
            </button>
            <button onClick={() => { setScanAdds(m => !m); setScanMsg(null); setScanAddMsg(null); setQuery(''); }}
              title={scanAdds
                ? 'Scanning is adding to the batch. Turn off to go back to searching.'
                : 'Switch the scanner to ADD each code to the batch instead of searching for it'}
              className={`flex items-center gap-2 px-3 py-2.5 border rounded-lg text-sm ${scanAdds
                ? 'bg-indigo-600 border-indigo-600 text-white hover:bg-indigo-700'
                : 'bg-white dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:border-indigo-400'}`}>
              <ScanLine className="w-4 h-4" /> <span className="hidden lg:inline">{scanAdds ? 'Scan adds: on' : 'Scan adds'}</span>
            </button>

            {/* The Sold tab's type filter. Sold is deliberately ONE tab — "what
                did we sell" is the question — so the split lives inside it. */}
            {page === 'sold' && (
              <select aria-label="Sold device type" value={soldType} onChange={e => setSoldType(e.target.value)}
                className="px-3 py-2.5 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-sm text-slate-700 dark:text-slate-200">
                <option value="all">All types</option>
                {DEVICE_TYPE_OPTIONS.map(t => <option key={t} value={t}>{t}</option>)}
              </select>
            )}

            {/* Mobile: selection-mode toggle */}
            <button onClick={() => { setSelectMode(m => !m); clearSelection(); }} className="md:hidden flex items-center gap-2 px-3 py-2.5 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-sm text-slate-700 dark:text-slate-200"><CheckSquare className="w-4 h-4" /> {selectMode ? 'Done' : 'Select'}</button>

            {/* Mobile filters/sort sheet trigger */}
            <button onClick={() => setMobileFilter(true)} className="md:hidden flex items-center gap-2 px-3 py-2.5 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-sm text-slate-700 dark:text-slate-200 hover:border-indigo-400"><SlidersHorizontal className="w-4 h-4" /> Sort{isDeviceStockTab && statusFilter !== 'all' && <span className="w-2 h-2 rounded-full bg-indigo-500" />}</button>

            {/* Desktop status filter (device pages only) */}
            {isDeviceStockTab && (
              <div className="relative hidden md:block" onClick={e => e.stopPropagation()}>
                <button onClick={() => setMenu(menu === 'filter' ? null : 'filter')} className="flex items-center gap-2 px-3 py-2.5 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-sm text-slate-700 dark:text-slate-200 hover:border-indigo-400"><SlidersHorizontal className="w-4 h-4" /> Filters{statusFilter !== 'all' && <span className="w-2 h-2 rounded-full bg-indigo-500" />}</button>
                {menu === 'filter' && (
                  <div className="absolute right-0 mt-1 w-56 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl shadow-lg z-30 p-3">
                    <p className="text-xs font-semibold text-slate-500 mb-1">Device Status</p>
                    <select value={statusFilter} onChange={e => setStatusFilter(e.target.value)} className="w-full p-2 bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-md text-sm">
                      <option value="all">All statuses</option>
                      {STATUS_OPTS.map(s => <option key={s.value} value={s.value}>{s.label}</option>)}
                      <optgroup label="Needs attention">
                        {FLAG_OPTS.map(f => <option key={f.value} value={f.value}>{f.label}</option>)}
                      </optgroup>
                    </select>
                  </div>
                )}
              </div>
            )}

            {/* Columns (this page's kind only) */}
            <div className="relative hidden md:block" onClick={e => e.stopPropagation()}>
              <button onClick={() => setMenu(menu === 'cols' ? null : 'cols')} className="flex items-center gap-2 px-3 py-2.5 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-sm text-slate-700 dark:text-slate-200 hover:border-indigo-400"><Columns3 className="w-4 h-4" /> Columns</button>
              {menu === 'cols' && (
                <div className="absolute right-0 mt-1 w-64 max-h-80 overflow-y-auto bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl shadow-lg z-30 p-3 space-y-1">
                  {/* EVERY column this tab has, still available — the per-tab
                      defaults change which START visible, never which exist.
                      The one exception is the inline Type dropdown on Phones
                      and Laptops, which is removed from those two tabs. */}
                  <p className="text-xs font-semibold text-slate-500 mb-1">{activeTitle} columns</p>
                  {colsOnTab(page, activeCols).filter(c => !c.hideCol).map(c => (
                    <label key={c.key} className="flex items-center gap-2 text-sm py-0.5 cursor-pointer text-slate-600 dark:text-slate-300">
                      <input type="checkbox" checked={!activeHidden.includes(c.key)} onChange={() => toggleCol(page, c.key)} className="rounded" /> {c.label}
                    </label>
                  ))}
                  <div className="my-1 border-t border-slate-100 dark:border-slate-800" />
                  <button onClick={() => resetAllWidths(activeKind)} disabled={Object.keys(colW[activeKind]).length === 0}
                    className="w-full text-left px-1 py-1 text-xs text-indigo-600 dark:text-indigo-400 hover:underline disabled:text-slate-400 disabled:no-underline disabled:cursor-default">
                    Reset column widths
                  </button>
                  <p className="text-[11px] text-slate-400 leading-tight mt-1">Tip: drag a column's right edge to resize; double-click the edge to reset it.</p>
                </div>
              )}
            </div>

            {/* Saved views (desktop) */}
            <div className="relative hidden md:block" onClick={e => e.stopPropagation()}>
              <button onClick={() => setMenu(menu === 'views' ? null : 'views')} className="flex items-center gap-2 px-3 py-2.5 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-sm text-slate-700 dark:text-slate-200 hover:border-indigo-400"><Bookmark className="w-4 h-4" /> Views</button>
              {menu === 'views' && (
                <div className="absolute right-0 mt-1 w-56 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl shadow-lg z-30 p-2">
                  <button onClick={saveView} className="w-full text-left px-2 py-1.5 text-sm rounded-md hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center gap-2 text-indigo-600"><Plus className="w-4 h-4" /> Save current view</button>
                  {views.length === 0 && <p className="text-xs text-slate-400 px-2 py-2">No saved views</p>}
                  {views.map(v => (
                    <div key={v.name} className="flex items-center justify-between px-2 py-1 rounded-md hover:bg-slate-100 dark:hover:bg-slate-800">
                      <button onClick={() => applyView(v)} className="text-sm text-slate-700 dark:text-slate-200 truncate flex-1 text-left">{v.name}</button>
                      <button onClick={() => setViews(vs => vs.filter(x => x.name !== v.name))} className="text-slate-400 hover:text-rose-500"><X className="w-3.5 h-3.5" /></button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Export — a menu, not a button, so the narrow and the broad
                action are both named and both carry their row count. */}
            <div className="relative hidden md:block" onClick={e => e.stopPropagation()}>
              <button onClick={() => setMenu(menu === 'export' ? null : 'export')} title="Export CSV"
                className="flex items-center gap-2 px-3 py-2.5 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-sm text-slate-700 dark:text-slate-200 hover:border-indigo-400">
                <Download className="w-4 h-4" />
              </button>
              {menu === 'export' && (
                <div className="absolute right-0 mt-1 w-72 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl shadow-lg z-30 p-2">
                  <button onClick={() => { exportTab(); setMenu(null); }}
                    className="w-full text-left px-2 py-2 rounded-md hover:bg-slate-100 dark:hover:bg-slate-800">
                    <span className="block text-sm text-slate-700 dark:text-slate-200">{activeTitle} — {activeRows.length} row{activeRows.length === 1 ? '' : 's'}</span>
                    <span className="block text-[11px] text-slate-400">What is on screen now: this tab, search, filter and sort.</span>
                  </button>
                  <div className="my-1 border-t border-slate-100 dark:border-slate-800" />
                  {/* THE BUYER-SAFE SHEET. The exclusions are named here, on
                      the entry that produces the file. */}
                  <button onClick={exportOfferSheet}
                    className="w-full text-left px-2 py-2 rounded-md hover:bg-slate-100 dark:hover:bg-slate-800">
                    <span className="block text-sm text-slate-700 dark:text-slate-200">
                      Offer sheet for a buyer — {offerRows.length} row{offerRows.length === 1 ? '' : 's'}
                      {selected.size > 0 && <span className="text-indigo-600 dark:text-indigo-400"> (your selection)</span>}
                    </span>
                    <span className="block text-[11px] text-slate-400">
                      Identity and condition only. {OFFER_SHEET_EXCLUDED_NOTE} No price — blank Grade and Notes columns for the buyer.
                    </span>
                  </button>
                  <div className="my-1 border-t border-slate-100 dark:border-slate-800" />
                  <button onClick={exportEverything}
                    className="w-full text-left px-2 py-2 rounded-md hover:bg-slate-100 dark:hover:bg-slate-800">
                    <span className="block text-sm text-slate-700 dark:text-slate-200">Everything — {allDevices.length + allAccessories.length} rows, 2 files</span>
                    <span className="block text-[11px] text-slate-400">All devices and all accessories, sold included, as separate sheets.</span>
                  </button>
                </div>
              )}
            </div>
            <button onClick={() => fileRef.current?.click()} title="Import CSV" className="hidden md:flex items-center gap-2 px-3 py-2.5 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-sm text-slate-700 dark:text-slate-200 hover:border-indigo-400"><Upload className="w-4 h-4" /></button>
            <input ref={fileRef} type="file" accept=".csv" className="hidden" onChange={e => e.target.files?.[0] && importCSV(e.target.files[0])} />

            {/* Add button (relevant to this page's kind) */}
            <button onClick={() => (activeKind === 'device' ? openAddDevice() : openAddAccessory())} className="flex items-center gap-2 px-3 py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-sm font-medium">
              {activeKind === 'device' ? <Smartphone className="w-4 h-4" /> : <Package className="w-4 h-4" />}
              <span className="hidden sm:inline">{activeKind === 'device' ? 'Add Device' : 'Add Accessory'}</span>
            </button>
            {/* Quick add row: for people who prefer typing straight into the
                table. It is a local draft — nothing is written (and no SKU is
                allocated) until the first field is filled in. */}
            {(isDeviceStockTab || page === 'accessories') && (
              <button onClick={() => (activeKind === 'device' ? addDeviceRow() : addAccessoryRow())} disabled={!!draft}
                title="Add an empty row to type into. Nothing is saved until you fill something in."
                className="hidden md:flex items-center gap-2 px-3 py-2.5 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-sm text-slate-700 dark:text-slate-200 hover:border-indigo-400 disabled:opacity-40">
                <Plus className="w-4 h-4" /> Quick add row
              </button>
            )}
          </div>

          {/* Scanned an identifier that this page/filter would have hidden.
              Shown above the table rather than injected into it: an accessory
              dropped into the device grid (or vice versa) would be rendered
              against the wrong columns. */}
          {offScreenHits.length > 0 && (
            <div className="flex flex-col gap-2">
              {offScreenHits.map(i => (
                <button key={i.id} onClick={() => openItem(i, true)}
                  className="flex items-center justify-between gap-3 text-left bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 rounded-lg px-3 py-2 hover:border-amber-400">
                  <span className="min-w-0">
                    <span className="block text-sm font-medium text-amber-900 dark:text-amber-200 truncate">{getDeviceDisplayName(i)}</span>
                    <span className="block text-[11px] font-mono text-amber-700 dark:text-amber-400 truncate">{i.sku || i.imei || i.manufacturerBarcode}</span>
                  </span>
                  {/* NAMES THE SHOP when the store filter is why it is off
                      screen. This banner is the whole reason `scanHits` still
                      reads the unscoped list: the SKU counter is
                      workspace-wide, so FTT-000438 is one device in one
                      place, and a scoped lookup answering "nothing" is how
                      the same handset ends up entered twice. */}
                  <span className="text-[11px] text-amber-700 dark:text-amber-400 shrink-0">
                    {outsideFilterNote(i, false, outOfScope(i) ? storeNameOf(i) : undefined)}
                  </span>
                </button>
              ))}
            </div>
          )}

          {/* A scan that matched nothing anywhere — said in words, because an
              empty table does not distinguish "no such code" from "not on this
              page". */}
          {/* What the last scan added — or why it added nothing. A scan that
              quietly did nothing is a device missing from the offer. */}
          {scanAddMsg && (
            <div className={`flex items-start gap-2 rounded-lg px-3 py-2 text-sm border ${scanAddMsg.ok
              ? 'bg-indigo-50 dark:bg-indigo-900/20 border-indigo-200 dark:border-indigo-800 text-indigo-700 dark:text-indigo-300'
              : 'bg-rose-50 dark:bg-rose-900/20 border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300'}`}>
              {scanAddMsg.ok ? <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" /> : <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />}
              <span>{scanAddMsg.text}</span>
              <button onClick={() => setScanAddMsg(null)} className="ml-auto opacity-70 hover:opacity-100 shrink-0"><X className="w-3.5 h-3.5" /></button>
            </div>
          )}

          {scanMsg && (
            <div className="flex items-start gap-2 bg-rose-50 dark:bg-rose-900/20 border border-rose-200 dark:border-rose-800 rounded-lg px-3 py-2 text-sm text-rose-700 dark:text-rose-300">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{scanMsg}</span>
              <button onClick={() => setScanMsg(null)} className="ml-auto opacity-70 hover:opacity-100 shrink-0"><X className="w-3.5 h-3.5" /></button>
            </div>
          )}

          {/* Junk from the old Add Device button. Owner-facing, opt-in, never
              automatic (domain/blankRows.ts). */}
          {canViewCost && junk.length > 0 && (
            <button onClick={() => setShowCleanup(true)}
              className="self-start flex items-center gap-2 text-xs text-amber-700 dark:text-amber-400 bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 rounded-lg px-3 py-1.5 hover:border-amber-400">
              <AlertTriangle className="w-3.5 h-3.5" /> {blankRowsLabel(junk.length)} — review and clean up
            </button>
          )}

          {/* Bulk action bar (desktop) */}
          {selected.size > 0 && (
            <div className="hidden md:flex flex-col gap-2">
              <div className="flex items-center gap-2 flex-wrap bg-indigo-50 dark:bg-indigo-900/20 border border-indigo-200 dark:border-indigo-800 rounded-lg px-3 py-2">
                <span className="text-sm font-medium text-indigo-700 dark:text-indigo-300">{selected.size} selected</span>
                {/* A selection that outlives a filter change has to SAY that
                    it is doing so, or it becomes the stale tick the wipe
                    existed to prevent. */}
                {pinned && (
                  <span title="Built from a list of identifiers — kept while you search, switch tabs, filter and sort. Only Clear empties it."
                    className="flex items-center gap-1 text-[11px] font-medium px-1.5 py-0.5 rounded-full bg-indigo-100 dark:bg-indigo-800/60 text-indigo-700 dark:text-indigo-200">
                    <Pin className="w-3 h-3" /> batch kept across filters
                  </span>
                )}
                {activeKind === 'device' && (
                  <select onChange={e => { if (e.target.value) { bulkStatus(e.target.value as DeviceStatus); e.target.value = ''; } }} className="text-sm bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-md px-2 py-1">
                    <option value="">Set status…</option>
                    {STATUS_OPTS.map(s => <option key={s.value} value={s.value}>{s.label}</option>)}
                  </select>
                )}
                {bulkPriceOpen ? (
                  <span className="flex items-center gap-1">
                    <input autoFocus type="number" step="0.01" min="0" value={bulkPriceValue} onChange={e => setBulkPriceValue(e.target.value)}
                      onKeyDown={e => e.key === 'Enter' && applyBulkPrice()} placeholder="New price"
                      className="w-24 text-sm bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-md px-2 py-1" />
                    <button onClick={applyBulkPrice} disabled={!bulkPriceValue} className="text-sm px-2 py-1 rounded-md bg-indigo-600 hover:bg-indigo-700 disabled:opacity-40 text-white">Apply</button>
                    <button onClick={() => { setBulkPriceOpen(false); setBulkPriceValue(''); }} className="text-sm px-2 py-1 rounded-md text-slate-500 hover:text-slate-700">Cancel</button>
                  </span>
                ) : (
                  <button onClick={() => setBulkPriceOpen(true)} disabled={bulkBusy} className="text-sm px-2 py-1 rounded-md bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 hover:border-indigo-400 flex items-center gap-1 disabled:opacity-40"><DollarSign className="w-3.5 h-3.5" /> Update Price</button>
                )}
                <button onClick={bulkMarkListed} disabled={bulkBusy} className="text-sm px-2 py-1 rounded-md bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 hover:border-indigo-400 flex items-center gap-1 disabled:opacity-40"><Tag className="w-3.5 h-3.5" /> Mark Listed</button>
                {canSend && activeKind === 'device' && isDeviceStockTab && (
                  <button onClick={() => setSendOpen(true)} disabled={bulkBusy || sendableSelection.length === 0}
                    title={sendableSelection.length === 0 ? 'Nothing in this selection can be sent' : 'Send to another store'}
                    className="text-sm px-2 py-1 rounded-md bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 hover:border-indigo-400 flex items-center gap-1 disabled:opacity-40"><Truck className="w-3.5 h-3.5" /> Send to store</button>
                )}
                {/* SELL THE LOT. Only with selling permission, and only from
                    a device tab — an accessory selection has nothing to send. */}
                {onSellSelection && activeKind === 'device' && (
                  <button onClick={openSellBatch} disabled={bulkBusy}
                    title="Send these devices to Quick Sale as one sale"
                    className="text-sm px-2 py-1 rounded-md bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 hover:border-indigo-400 flex items-center gap-1 disabled:opacity-40"><DollarSign className="w-3.5 h-3.5" /> Sell as one sale</button>
                )}
                <button onClick={bulkPrintShelfTags} disabled={bulkBusy} className="text-sm px-2 py-1 rounded-md bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 hover:border-indigo-400 flex items-center gap-1 disabled:opacity-40"><Printer className="w-3.5 h-3.5" /> Print Shelf Tags</button>
                <button onClick={bulkPrintLabels} disabled={bulkBusy} className="text-sm px-2 py-1 rounded-md bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 hover:border-indigo-400 flex items-center gap-1 disabled:opacity-40"><QrCode className="w-3.5 h-3.5" /> Print Labels</button>
                <button onClick={() => exportCSV(inventory.filter(i => selected.has(i.id)), activeCols, 'selection')} className="text-sm px-2 py-1 rounded-md bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 hover:border-indigo-400 flex items-center gap-1"><Download className="w-3.5 h-3.5" /> Export</button>
                <button onClick={bulkDelete} className="text-sm px-2 py-1 rounded-md bg-rose-50 text-rose-600 dark:bg-rose-900/30 dark:text-rose-300 hover:bg-rose-100 flex items-center gap-1"><Trash2 className="w-3.5 h-3.5" /> Delete</button>
                <button onClick={() => { clearSelection(); setBulkResult(null); }} className="text-sm px-2 py-1 rounded-md text-slate-500 hover:text-slate-700">Clear</button>
                {bulkBusy && <span className="text-xs text-indigo-500">Working…</span>}
              </div>
              {bulkResult && (
                <div className={`flex items-start gap-2 text-sm rounded-lg px-3 py-2 border ${bulkResult.fail > 0 ? 'bg-amber-50 dark:bg-amber-900/20 border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-300' : 'bg-emerald-50 dark:bg-emerald-900/20 border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300'}`}>
                  {bulkResult.fail > 0 ? <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" /> : <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />}
                  <span>
                    {bulkResult.fail === 0
                      ? `Updated ${bulkResult.ok} item${bulkResult.ok !== 1 ? 's' : ''}.`
                      : `Updated ${bulkResult.ok} of ${bulkResult.ok + bulkResult.fail} items — ${bulkResult.fail} failed: ${bulkResult.failLabels.join(', ')}.`}
                  </span>
                  <button onClick={() => setBulkResult(null)} className="ml-auto text-xs opacity-70 hover:opacity-100 shrink-0"><X className="w-3.5 h-3.5" /></button>
                </div>
              )}
            </div>
          )}

          {/* Mobile: cards for this page */}
          {isMobile && (
            <div className="flex flex-col gap-2 pb-24">
              {pageRows.length === 0
                ? <EmptyState icon={<Boxes className="w-6 h-6" />} title="Nothing here" hint="Try a different search or filter." />
                : pageRows.map(i => (
                  <InvCard key={i.id} item={i} canViewCost={canViewCost} selectMode={selectMode} selected={selected.has(i.id)}
                    onToggleSel={() => toggleSel(i.id)} onOpen={() => openItem(i)} onLabel={() => setLabelItem(i)}
                    onUpdate={updateRow} onDelete={onDelete} onDuplicate={duplicate} onHistory={mode => setHistoryItem({ item: i, mode })} onWhyShopify={() => setWhyItem(i)}
                    linkedRepair={linkedRepairOf(i.id)} openRepair={openRepairOf(i.id)} onCreateRepair={onCreateRepair} onOpenRepair={onOpenRepair} />
                ))}
            </div>
          )}

          {/* Desktop: single table for this page */}
          <div className="hidden md:flex flex-1 flex-col gap-3 overflow-hidden">
            <div className="flex-1 overflow-auto min-w-0">
              <Sheet title={activeTitle} total={activeRows.length} cols={sheetCols} rows={sheetRows} canViewCost={canViewCost}
                sort={sort} onSort={onSortToggle} selected={selected} onToggleSel={toggleSel} onToggleAll={toggleSelAll}
                onUpdate={rowUpdate} onDelete={rowDelete}
                onDuplicate={rowDuplicate} onExpand={rowExpand} onLabel={rowLabel}
                onHistory={rowHistory} onWhyShopify={rowWhyShopify}
                linkedRepairOf={linkedRepairOf} onCreateRepair={rowCreateRepair} onOpenRepair={rowOpenRepair} openRepairOf={openRepairOf}
                widths={colW[activeKind]} onResize={(key, w) => setColumnWidth(activeKind, key, w)} onResetWidth={(key) => resetColumnWidth(activeKind, key)}
                onAddRow={(isDeviceStockTab || page === 'accessories') ? (activeKind === 'device' ? addDeviceRow : addAccessoryRow) : undefined}
                addLabel={activeKind === 'device' ? 'Add Device row' : 'Add Accessory row'} lowFlag={page === 'lowstock'} />
            </div>
          </div>

          {/* Pagination (shared by mobile + desktop) */}
          {activeRows.length > PAGE_SIZE && (
            <div className="flex items-center justify-between gap-3 text-sm pb-24 md:pb-0">
              <span className="text-slate-500 dark:text-slate-400">{(clampedPage - 1) * PAGE_SIZE + 1}–{Math.min(clampedPage * PAGE_SIZE, activeRows.length)} of {activeRows.length}</span>
              <div className="flex items-center gap-1">
                <button disabled={clampedPage <= 1} onClick={() => setPageNum(p => Math.max(1, p - 1))} className="flex items-center gap-1 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 disabled:opacity-40 disabled:cursor-not-allowed hover:border-indigo-400"><ChevronLeft className="w-4 h-4" /> Prev</button>
                <span className="px-2 text-slate-500 dark:text-slate-400">Page {clampedPage} / {totalPages}</span>
                <button disabled={clampedPage >= totalPages} onClick={() => setPageNum(p => Math.min(totalPages, p + 1))} className="flex items-center gap-1 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 disabled:opacity-40 disabled:cursor-not-allowed hover:border-indigo-400">Next <ChevronRight className="w-4 h-4" /></button>
              </div>
            </div>
          )}

          {/* Mobile: bottom bulk action bar (selection mode) */}
          {isMobile && selectMode && selected.size > 0 && (
            <div className="md:hidden fixed left-0 right-0 bottom-14 z-40 bg-white/95 dark:bg-slate-900/95 backdrop-blur border-t border-slate-200 dark:border-slate-800 safe-b">
              {bulkResult && (
                <div className={`flex items-start gap-2 text-xs px-3 py-2 border-b ${bulkResult.fail > 0 ? 'bg-amber-50 dark:bg-amber-900/20 border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-300' : 'bg-emerald-50 dark:bg-emerald-900/20 border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300'}`}>
                  {bulkResult.fail > 0 ? <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" /> : <CheckCircle2 className="w-3.5 h-3.5 shrink-0 mt-0.5" />}
                  <span>
                    {bulkResult.fail === 0
                      ? `Updated ${bulkResult.ok} item${bulkResult.ok !== 1 ? 's' : ''}.`
                      : `Updated ${bulkResult.ok} of ${bulkResult.ok + bulkResult.fail} — ${bulkResult.fail} failed: ${bulkResult.failLabels.join(', ')}.`}
                  </span>
                  <button onClick={() => setBulkResult(null)} className="ml-auto opacity-70"><X className="w-3.5 h-3.5" /></button>
                </div>
              )}
              {bulkPriceOpen ? (
                <div className="px-3 py-2 flex items-center gap-2">
                  <input autoFocus type="number" step="0.01" min="0" value={bulkPriceValue} onChange={e => setBulkPriceValue(e.target.value)}
                    onKeyDown={e => e.key === 'Enter' && applyBulkPrice()} placeholder="New price"
                    className="flex-1 text-sm bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-md px-2 py-1.5" />
                  <button onClick={applyBulkPrice} disabled={!bulkPriceValue} className="text-sm px-3 py-1.5 rounded-md bg-indigo-600 hover:bg-indigo-700 disabled:opacity-40 text-white">Apply</button>
                  <button onClick={() => { setBulkPriceOpen(false); setBulkPriceValue(''); }} className="text-sm px-2 py-1.5 rounded-md text-slate-500">Cancel</button>
                </div>
              ) : (
                <div className="px-3 py-2 flex items-center gap-2 overflow-x-auto">
                  <span className="text-sm font-medium text-indigo-700 dark:text-indigo-300 shrink-0 flex items-center gap-1">
                    {selected.size}{pinned && <Pin className="w-3 h-3" aria-label="batch kept across filters" />}
                  </span>
                  {activeKind === 'device' && (
                    <select onChange={e => { if (e.target.value) { bulkStatus(e.target.value as DeviceStatus); e.target.value = ''; } }} className="text-sm bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-md px-2 py-1.5 shrink-0">
                      <option value="">Status…</option>
                      {STATUS_OPTS.map(s => <option key={s.value} value={s.value}>{s.label}</option>)}
                    </select>
                  )}
                  <button onClick={() => setBulkPriceOpen(true)} disabled={bulkBusy} aria-label="Update price" className="tap-target flex items-center justify-center rounded-md bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 shrink-0 disabled:opacity-40"><DollarSign className="w-4 h-4" /></button>
                  <button onClick={bulkMarkListed} disabled={bulkBusy} aria-label="Mark listed" className="tap-target flex items-center justify-center rounded-md bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 shrink-0 disabled:opacity-40"><Tag className="w-4 h-4" /></button>
                  {onSellSelection && activeKind === 'device' && (
                    <button onClick={openSellBatch} disabled={bulkBusy} aria-label="Sell as one sale" className="tap-target flex items-center justify-center rounded-md bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 shrink-0 disabled:opacity-40"><DollarSign className="w-4 h-4" /></button>
                  )}
                  <button onClick={bulkPrintShelfTags} disabled={bulkBusy} aria-label="Print shelf tags" className="tap-target flex items-center justify-center rounded-md bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 shrink-0 disabled:opacity-40"><Printer className="w-4 h-4" /></button>
                  <button onClick={bulkPrintLabels} disabled={bulkBusy} aria-label="Print labels" className="tap-target flex items-center justify-center rounded-md bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 shrink-0 disabled:opacity-40"><QrCode className="w-4 h-4" /></button>
                  <button onClick={() => exportCSV(inventory.filter(i => selected.has(i.id)), activeCols, 'selection')} aria-label="Export selection" className="tap-target flex items-center justify-center rounded-md bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 shrink-0"><Download className="w-4 h-4" /></button>
                  <button onClick={bulkDelete} aria-label="Delete selection" className="tap-target flex items-center justify-center rounded-md bg-rose-50 text-rose-600 dark:bg-rose-900/30 dark:text-rose-300 shrink-0"><Trash2 className="w-4 h-4" /></button>
                  <button onClick={() => { clearSelection(); setBulkResult(null); }} className="text-sm px-2 py-1 rounded-md text-slate-500 shrink-0">Clear</button>
                </div>
              )}
            </div>
          )}

      {/* SELLING THE LOT — what goes, what does not, and what it comes to.
          This action leaves the screen, so everything the owner needs to know
          has to be readable before they go, not after they land in a cart. */}
      <ResponsiveDialog open={!!sellPlan || !!sellTooLarge} onClose={() => { setSellPlan(null); setSellTooLarge(null); }}
        title="Sell this batch as one sale"
        footer={
          <div className="flex items-center gap-2">
            <button onClick={() => { setSellPlan(null); setSellTooLarge(null); }} className="px-3 py-2 text-sm text-slate-500 hover:text-slate-700">Cancel</button>
            {sellPlan && (
              <button onClick={confirmSellBatch} disabled={sellPlan.sellable.length === 0}
                className="px-4 py-2 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-40 text-white rounded-lg text-sm font-medium">
                Send {sellPlan.sellable.length} to Quick Sale
              </button>
            )}
          </div>
        }>
        {sellTooLarge
          ? (
            <p className="text-sm rounded-lg px-3 py-2 bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-300">
              {sellTooLarge}
            </p>
          )
          : sellPlan && (
            <div className="space-y-3">
              <p className="text-sm font-medium text-slate-700 dark:text-slate-200">{describeSellBatch(sellPlan)}</p>
              {/* ONE AGREED LOT PRICE. Each line is seeded at that device's own
                  target price — no pricing is invented here — and this is the
                  sum, so the gap to the agreed figure is a number on screen
                  rather than arithmetic at the counter. */}
              <div className="text-sm rounded-lg px-3 py-2 bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300">
                <p>
                  The cart is seeded at each device's own target price, which comes
                  to <span className="font-semibold">${sellPlan.targetTotal.toFixed(2)}</span> for
                  the {sellPlan.sellable.length} device{sellPlan.sellable.length === 1 ? '' : 's'}.
                </p>
                <p className="text-xs mt-1 text-slate-500 dark:text-slate-400">
                  A wholesale lot goes for one agreed figure, so adjust the line prices or discounts
                  in Quick Sale until the total is what the buyer agreed. Nothing is priced for you.
                </p>
              </div>
              {sellPlan.blocked.length > 0 && (
                <div className="text-sm rounded-lg px-3 py-2 bg-rose-50 dark:bg-rose-900/20 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300">
                  <p className="font-medium">Not being sent:</p>
                  <ul className="mt-1 space-y-0.5">
                    {sellPlan.blocked.map(b => (
                      <li key={b.item.id} className="text-xs">
                        <span className="font-mono">{b.item.sku || b.item.item}</span> — {SELL_BLOCK_NOTE[b.reason]}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {sellPlan.flagged.length > 0 && (
                <div className="text-sm rounded-lg px-3 py-2 bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-300">
                  <p className="font-medium">Going, but worth a look first:</p>
                  <ul className="mt-1 space-y-0.5">
                    {sellPlan.flagged.map(f => (
                      <li key={f.item.id} className="text-xs">
                        <span className="font-mono">{f.item.sku || f.item.item}</span> — {BATCH_FLAG_NOTE[f.flag]}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}
      </ResponsiveDialog>

      {/* PASTE A LIST, SEE WHAT IT FOUND, THEN SELECT IT.
          Two steps on purpose: nothing is added to the selection until the
          owner has read what did and did not resolve. A wholesale offer built
          from a list with two silent misses is an offer with two devices
          missing from it, discovered at the counter. */}
      <ResponsiveDialog open={batchOpen} onClose={() => setBatchOpen(false)} title="Build a batch from a list"
        footer={
          <div className="flex items-center gap-2">
            <button onClick={() => setBatchOpen(false)} className="px-3 py-2 text-sm text-slate-500 hover:text-slate-700">Cancel</button>
            {batchResolved
              ? (
                <button onClick={applyPaste} disabled={batchResolved.matched.length === 0}
                  className="px-4 py-2 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-40 text-white rounded-lg text-sm font-medium">
                  Add {batchResolved.matched.length} to selection
                </button>
              )
              : (
                <button onClick={resolvePaste} disabled={!batchText.trim()}
                  className="px-4 py-2 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-40 text-white rounded-lg text-sm font-medium">
                  Find these
                </button>
              )}
          </div>
        }>
        <div className="space-y-3">
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Paste SKUs, IMEIs or serials — one per line, or separated by commas or spaces. The
            shop's <span className="font-mono">FTT-</span> prefix is optional, so the short code printed on a shelf tag works.
            Whatever is found is <span className="font-medium">added</span> to the current selection and kept while you
            search, switch tabs, filter and sort.
          </p>
          <textarea value={batchText} onChange={e => { setBatchText(e.target.value); setBatchResolved(null); }}
            rows={7} aria-label="Identifiers to add"
            placeholder={'FTT-000101\n000102\n35 678901 234000 2'}
            className="w-full p-2.5 font-mono text-sm bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500" />
          {batchNote && (
            <p className="text-sm rounded-lg px-3 py-2 bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-300">
              {batchNote}
            </p>
          )}
          {batchResolved && (
            <div className="space-y-2">
              <p className="text-sm font-medium text-slate-700 dark:text-slate-200">{describeBatch(batchResolved)}</p>
              {batchResolved.unmatched.length > 0 && (
                <div className="text-sm rounded-lg px-3 py-2 bg-rose-50 dark:bg-rose-900/20 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300">
                  <p className="font-medium">Not in inventory — nothing will be selected for these:</p>
                  <p className="font-mono text-xs mt-1 break-all">{batchResolved.unmatched.join(', ')}</p>
                </div>
              )}
              {batchResolved.ambiguous.length > 0 && (
                <div className="text-sm rounded-lg px-3 py-2 bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-300">
                  <p className="font-medium">Matches more than one item — skipped rather than guessed at:</p>
                  <p className="font-mono text-xs mt-1 break-all">
                    {batchResolved.ambiguous.map(a => `${a.identifier} (${a.items.length})`).join(', ')}
                  </p>
                </div>
              )}
              {/* Not a block — a wholesale batch legitimately includes a
                  device reserved for a customer who never came back. The
                  owner is the one who knows that; what is not acceptable is
                  finding out afterwards. */}
              {batchFlagged(batchResolved).length > 0 && (
                <div className="text-sm rounded-lg px-3 py-2 bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300">
                  <p className="font-medium">Found, and worth a look before you offer them — these will be selected:</p>
                  <ul className="mt-1 space-y-0.5">
                    {batchFlagged(batchResolved).map(m => (
                      <li key={m.item.id} className="text-xs">
                        <span className="font-mono">{m.item.sku || m.identifier}</span>
                        {' — '}{BATCH_FLAG_NOTE[m.flag!]} ({batchLocationLabel(m.item)})
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}
        </div>
      </ResponsiveDialog>

      {/* Mobile filter + sort sheet */}
      <ResponsiveDialog open={mobileFilter} onClose={() => setMobileFilter(false)} title="Filters & sort"
        footer={<button onClick={() => setMobileFilter(false)} className="px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-sm font-medium">Done</button>}>
        <div className="space-y-4">
          {isDeviceStockTab && (
            <div>
              <p className="text-xs font-semibold text-slate-500 mb-1">Device Status</p>
              <select value={statusFilter} onChange={e => setStatusFilter(e.target.value)} className="w-full p-2.5 bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-sm">
                <option value="all">All statuses</option>
                {STATUS_OPTS.map(s => <option key={s.value} value={s.value}>{s.label}</option>)}
                <optgroup label="Needs attention">
                  {FLAG_OPTS.map(f => <option key={f.value} value={f.value}>{f.label}</option>)}
                </optgroup>
              </select>
            </div>
          )}
          <div>
            <p className="text-xs font-semibold text-slate-500 mb-1">Sort by</p>
            <select value={sort ? `${sort.key}:${sort.dir}` : ''} onChange={e => { const v = e.target.value; setSort(v ? { key: v.split(':')[0], dir: v.split(':')[1] as 'asc' | 'desc' } : null); }}
              className="w-full p-2.5 bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-sm">
              <option value="">Newest first (default)</option>
              <option value="item:asc">Name A–Z</option>
              <option value="item:desc">Name Z–A</option>
              <option value="salePrice:desc">Sale price high–low</option>
              <option value="salePrice:asc">Sale price low–high</option>
            </select>
          </div>
          <div>
            <p className="text-xs font-semibold text-slate-500 mb-1">Add</p>
            <div className="flex gap-2">
              <button onClick={() => { addDeviceRow(); setMobileFilter(false); }} className="flex-1 flex items-center justify-center gap-2 py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-sm font-medium"><Smartphone className="w-4 h-4" /> Device</button>
              <button onClick={() => { addAccessoryRow(); setMobileFilter(false); }} className="flex-1 flex items-center justify-center gap-2 py-2.5 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 rounded-lg text-sm font-medium"><Package className="w-4 h-4" /> Accessory</button>
            </div>
          </div>
        </div>
      </ResponsiveDialog>

      {/* ADD form. Nothing is written to the database until Save, and no SKU is
          allocated until then either — an abandoned form burns neither. */}
      {addForm}

      {/* THE IMPORT PREVIEW — nothing is written until this is confirmed. */}
      {importPlan && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 backdrop-blur-sm p-4" onClick={() => setImportPlan(null)}>
          <div className="bg-white dark:bg-slate-900 rounded-2xl w-full max-w-lg border border-slate-200 dark:border-slate-700 max-h-[85vh] flex flex-col" onClick={e => e.stopPropagation()}>
            <div className="px-5 py-3 border-b border-slate-100 dark:border-slate-800 flex justify-between items-center">
              <h2 className="font-bold text-slate-800 dark:text-slate-100">Import {importPlan.fileName}</h2>
              <button onClick={() => setImportPlan(null)}><X className="w-5 h-5 text-slate-400" /></button>
            </div>
            <div className="px-5 pt-4">
              <p className="text-sm font-semibold text-slate-700 dark:text-slate-200">{describeImportPlan(importPlan.plan)}</p>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                Rows are matched on SKU, then IMEI/serial — a matching row UPDATES that item instead of adding a
                second copy of it. Only the columns present in the file are touched, and cost, supplier and sale
                fields are never written by an import.
              </p>
            </div>
            <div className="flex-1 overflow-y-auto px-5 py-3 space-y-1">
              {importPlan.plan.outcomes.map((o, idx) => (
                <div key={idx} className="flex items-start justify-between gap-2 text-sm py-1 border-b border-slate-50 dark:border-slate-800/60 last:border-0">
                  <span className="font-mono text-xs text-slate-500 shrink-0 w-28 truncate">{rowSku(o.row) || o.row.imei || '(no id)'}</span>
                  {o.kind === 'conflict' ? (
                    <span className="text-xs text-rose-600 dark:text-rose-400 flex-1">Skipped — {CONFLICT_MESSAGE[o.reason]}</span>
                  ) : o.kind === 'update' ? (
                    <span className="text-xs text-slate-500 dark:text-slate-400 flex-1 truncate">
                      Update {o.existing.item || o.existing.sku}
                      {importRowChanges(o.existing, o.row).length
                        ? ` · ${importRowChanges(o.existing, o.row).join(', ')}`
                        : ' · no change'}
                    </span>
                  ) : (
                    <span className="text-xs text-emerald-600 dark:text-emerald-400 flex-1">New item</span>
                  )}
                </div>
              ))}
            </div>
            <div className="px-5 py-3 border-t border-slate-100 dark:border-slate-800 flex justify-end gap-2">
              <button onClick={() => setImportPlan(null)} className="px-4 py-2 text-sm rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">Cancel</button>
              <button onClick={() => void applyImportPlan()}
                disabled={importPlan.plan.updates + importPlan.plan.creates === 0}
                className="px-4 py-2 text-sm rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white font-medium disabled:opacity-40">
                Apply {importPlan.plan.updates + importPlan.plan.creates} row{importPlan.plan.updates + importPlan.plan.creates === 1 ? '' : 's'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Empty rows the OLD Add Device button left behind. Listed, never
          auto-deleted (domain/blankRows.ts). */}
      {showCleanup && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 backdrop-blur-sm p-4" onClick={() => setShowCleanup(false)}>
          <div className="bg-white dark:bg-slate-900 rounded-2xl w-full max-w-lg border border-slate-200 dark:border-slate-700 max-h-[85vh] flex flex-col" onClick={e => e.stopPropagation()}>
            <div className="px-5 py-3 border-b border-slate-100 dark:border-slate-800 flex justify-between items-center">
              <h2 className="font-bold text-slate-800 dark:text-slate-100">Empty inventory rows ({junk.length})</h2>
              <button onClick={() => setShowCleanup(false)}><X className="w-5 h-5 text-slate-400" /></button>
            </div>
            <p className="px-5 pt-3 text-xs text-slate-500 dark:text-slate-400">{BLANK_ROWS_EXPLANATION}</p>
            <div className="flex-1 overflow-y-auto px-5 py-3 space-y-1">
              {junk.map(i => (
                <div key={i.id} className="flex items-center justify-between gap-2 text-sm py-1 border-b border-slate-50 dark:border-slate-800/60 last:border-0">
                  <span className="font-mono text-xs text-slate-500">{i.sku || i.id}</span>
                  <span className="text-xs text-slate-400">{kindOf(i)} · added {i.date || '—'}</span>
                </div>
              ))}
              {junk.length === 0 && <p className="text-sm text-slate-400 text-center py-6">Nothing to clean up.</p>}
            </div>
            <div className="px-5 py-3 border-t border-slate-100 dark:border-slate-800 flex justify-end gap-2">
              <button onClick={() => setShowCleanup(false)} className="px-4 py-2 text-sm rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">Close</button>
              <button disabled={junk.length === 0}
                onClick={() => {
                  if (!window.confirm(`Delete ${junk.length} empty row${junk.length === 1 ? '' : 's'}? This cannot be undone.`)) return;
                  junk.forEach(i => onDelete(i.id));
                  setShowCleanup(false);
                }}
                className="px-4 py-2 text-sm rounded-lg bg-rose-600 hover:bg-rose-700 disabled:opacity-40 text-white font-medium">
                Delete all {junk.length}
              </button>
            </div>
          </div>
        </div>
      )}

      {sendOpen && onSendTransfer && (
        <TransferModal items={inventory.filter(i => selected.has(i.id))}
          fromLocationId={activeLocationId} locations={locations}
          destinations={actableStores(me || undefined, locations)}
          onClose={() => setSendOpen(false)}
          onSend={async input => { await onSendTransfer(input); clearSelection(); }} />
      )}

      {expandItem && <ItemFormModal initial={expandItem} locations={locations} activeTransfer={transferFor(expandItem, transfers)} canViewCost={canViewCost} deviceBuyers={deviceBuyers} onSave={onSave} onGenerateSku={onGenerateSku} onClose={closeItem}
        workspaceId={workspaceId} currentUserId={currentUserId} onFindStockPhoto={onFindStockPhoto} deviceWarrantyDays={deviceWarrantyDays}
        linkedRepair={linkedRepairOf(expandItem.id)}
        onCreateRepair={onCreateRepair ? () => { onCreateRepair(expandItem); setExpandItem(null); } : undefined}
        onOpenRepair={onOpenRepair ? (id: string) => { onOpenRepair(id); setExpandItem(null); } : undefined}
        inventory={inventory}
        customers={customers} onCreateCustomer={onCreateCustomer}
        notes={notes} noteRole={noteRole} onOpenNote={onOpenNote ? (id: string) => { onOpenNote(id); setExpandItem(null); } : undefined} />}
      {labelItem && <Suspense fallback={null}><LabelModal item={labelItem} onClose={() => setLabelItem(null)} /></Suspense>}
      {historyItem && <HistoryModal item={historyItem.item} mode={historyItem.mode} activity={activity} auditLogs={auditLogs} onClose={() => setHistoryItem(null)} />}
      {whyItem && <WhyNotOnShopifyModal item={whyItem} onClose={() => setWhyItem(null)} />}
    </div>
  );
};

/* ---------------- History / Audit popover (read-only) ---------------- */
const HistoryModal: React.FC<{ item: InventoryItem; mode: 'history' | 'audit'; activity: ActivityEntry[]; auditLogs: AuditEntry[]; onClose: () => void }> = ({ item, mode, activity, auditLogs, onClose }) => {
  const label = item.sku || item.item || item.id;
  const fmt = (ts: number) => new Date(ts).toLocaleString();
  // History: activity entries that mention this item's SKU or name. Audit: audit
  // entries recorded against this item's id. Both are read-only views of data
  // the app already holds.
  const historyRows = activity.filter(a => (item.sku && a.text.includes(item.sku)) || (item.item && a.text.includes(item.item)));
  const auditRows = auditLogs.filter(a => a.entityId === item.id);
  const isAudit = mode === 'audit';
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 backdrop-blur-sm p-4" onClick={onClose}>
      <div className="bg-white dark:bg-slate-900 w-full max-w-lg rounded-2xl shadow-2xl border border-slate-200 dark:border-slate-700 max-h-[80vh] flex flex-col" onClick={e => e.stopPropagation()}>
        <div className="px-5 py-3.5 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
          <h2 className="text-sm font-bold text-slate-800 dark:text-slate-100 flex items-center gap-2">
            {isAudit ? <ScrollText className="w-4 h-4 text-indigo-500" /> : <History className="w-4 h-4 text-indigo-500" />}
            {isAudit ? 'Audit Log' : 'History'} · <span className="font-mono text-xs text-slate-500">{label}</span>
          </h2>
          <button onClick={onClose} className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"><X className="w-4 h-4" /></button>
        </div>
        <div className="p-5 overflow-y-auto custom-scrollbar">
          {isAudit ? (
            auditRows.length === 0 ? <p className="text-sm text-slate-400">No audit entries for this item.</p> : (
              <ul className="space-y-2">
                {auditRows.map(a => (
                  <li key={a.id} className="text-sm border-l-2 border-indigo-200 dark:border-indigo-800 pl-3">
                    <div className="font-medium text-slate-700 dark:text-slate-200">{a.action}</div>
                    <div className="text-xs text-slate-400">{fmt(a.ts)} · {a.userEmail}</div>
                  </li>
                ))}
              </ul>
            )
          ) : (
            historyRows.length === 0 ? <p className="text-sm text-slate-400">No history entries for this item.</p> : (
              <ul className="space-y-2">
                {historyRows.map(a => (
                  <li key={a.id} className="text-sm border-l-2 border-indigo-200 dark:border-indigo-800 pl-3">
                    <div className="text-slate-700 dark:text-slate-200">{a.text}</div>
                    <div className="text-xs text-slate-400">{fmt(a.ts)}</div>
                  </li>
                ))}
              </ul>
            )
          )}
        </div>
      </div>
    </div>
  );
};

// Device-only repair row actions, shared by the desktop and mobile menus: open
// the linked internal repair (with its status) if one exists, else offer to
// create one. No-op (empty) for accessories or when the callbacks are absent.
type RowMenuItem = { icon: React.ReactNode; label: string; run: () => void };
const repairMenuItems = (
  item: InventoryItem,
  linkedRepairOf?: (id: string) => Repair | undefined,
  onCreateRepair?: (i: InventoryItem) => void,
  onOpenRepair?: (repairId: string) => void,
): RowMenuItem[] => {
  if (kindOf(item) !== 'device') return [];
  const linked = linkedRepairOf?.(item.id);
  if (linked && onOpenRepair) {
    return [{ icon: <Wrench className="w-4 h-4" />, label: `Repair · ${REPAIR_STATUS_LABEL[linked.status]}`, run: () => onOpenRepair(linked.id) }];
  }
  if (onCreateRepair) {
    return [{ icon: <Wrench className="w-4 h-4" />, label: 'Create repair ticket', run: () => onCreateRepair(item) }];
  }
  return [];
};

/**
 * "WHY ISN'T THIS ON SHOPIFY?" — for one device, in one sentence.
 *
 * The Settings panel counts the shelf; this answers for the phone somebody
 * is actually looking at, which is the question they have when a customer is
 * on the line asking why they cannot find it on the website.
 *
 * It reads `shopifySkipReason`, the same function the panel counts with and
 * the same rules the server lists by, so the number in Settings and the
 * sentence here can never disagree.
 */
const WhyNotOnShopifyModal: React.FC<{ item: InventoryItem; onClose: () => void }> = ({ item, onClose }) => {
  const reason = shopifySkipReason(item);
  const name = getDeviceDisplayName(item);
  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/50 backdrop-blur-sm p-4" onClick={onClose}>
      <div className="bg-white dark:bg-slate-900 rounded-2xl w-full max-w-md border border-slate-200 dark:border-slate-700" onClick={e => e.stopPropagation()}>
        <div className="px-5 py-3 border-b border-slate-100 dark:border-slate-800 flex justify-between items-center">
          <h2 className="font-bold text-slate-800 dark:text-slate-100 flex items-center gap-2">
            <ShoppingBag className="w-4 h-4 text-indigo-500" /> Shopify
          </h2>
          <button onClick={onClose} aria-label="Close" className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"><X className="w-5 h-5" /></button>
        </div>
        <div className="px-5 py-4 space-y-3 text-sm">
          <p className="text-slate-500 dark:text-slate-400">{name === '—' ? (item.sku || 'This device') : name}</p>
          {reason === null ? (
            <>
              <p className="flex items-start gap-2 font-medium text-emerald-700 dark:text-emerald-400">
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                <span>This one is listed.</span>
              </p>
              <p className="text-slate-600 dark:text-slate-300">
                It goes up at the next sync, grouped with every other unit of the same model,
                storage, colour and grade. If it is not on the site yet, the sync may be off —
                check Settings → Integrations.
              </p>
            </>
          ) : (
            <>
              <p className="flex items-start gap-2 font-medium text-amber-700 dark:text-amber-400">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>Not listed — {SKIP_LABEL[reason]}.</span>
              </p>
              <p className="text-slate-600 dark:text-slate-300">{SKIP_FIX[reason]}</p>
              <p className="text-xs text-slate-400">
                A device is checked in order, so fixing this may reveal the next thing it needs.
              </p>
            </>
          )}
        </div>
        <div className="px-5 py-3 border-t border-slate-100 dark:border-slate-800 flex justify-end">
          <button onClick={onClose} className="px-4 py-2 text-sm rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">Close</button>
        </div>
      </div>
    </div>
  );
};

/* ---------------- Sheet ---------------- */
/* ---------------- Grid cell helpers, hoisted to module scope ----------------
 * Pure, and used by both Sheet and the memoised Row below. They were closures
 * inside Sheet, which meant a new identity on every Sheet render — harmless
 * while the row was inline, and a memo-breaker the moment it was not. */
const emph = (c: Col) =>
  c.emphasis === 'strong' ? 'font-semibold text-slate-900 dark:text-slate-100'
    : c.emphasis === 'muted' ? 'text-slate-500 dark:text-slate-400'
      : 'text-slate-700 dark:text-slate-200';
const cellBase = 'w-full px-2 py-1.5 bg-transparent outline-none text-sm focus:bg-white dark:focus:bg-slate-800 focus:ring-2 focus:ring-indigo-500 rounded';
const openAt = (e: React.MouseEvent, width: number) => {
  const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
  return { x: Math.min(r.left, window.innerWidth - width - 12), y: r.bottom + 4 };
};

/**
 * ONE GRID ROW, MEMOISED — and the reason this is its own component.
 *
 * It used to be an inline `rows.map(i => …)` inside Sheet, which meant every
 * keystroke anywhere on the screen re-rendered all fifty rows. With 26 device
 * columns, of which 23 render a live form control, that is ~700 controlled
 * inputs reconciled per character — measured at ~27 ms a keystroke on a
 * 690-item workspace, against roughly 100 ms between keystrokes for somebody
 * typing quickly. That is the dropped characters: the browser is still
 * reconciling the previous one when the next arrives.
 *
 * A row needs to re-render when ITS OWN item, selection, open-repair ticket or
 * columns change, and at no other time. `React.memo` can only deliver that if
 * every prop below is identity-stable between renders:
 *
 *   • `item` — a new object only when that item actually changed (App's state
 *     update maps the array and keeps the untouched objects);
 *   • `sel`, `low`, `canViewCost` — booleans, not the selection Set;
 *   • `openRepair` / `linkedRepair` — RESOLVED values from a memoised index,
 *     not lookup functions that return a fresh result each call;
 *   • `cols` — memoised in Sheet;
 *   • every callback — made identity-stable with `useStableCallback`, because
 *     a memo whose props are rebuilt every render is decorative.
 *
 * The per-cell closures (`onChange={e => onUpdate(i.id, …)}`) are still
 * allocated fresh — but INSIDE this boundary, so they are only built when the
 * row genuinely re-renders. That is the half that is easy to miss: moving the
 * memo in without stabilising the callbacks would have changed nothing at all.
 */
interface RowProps {
  i: InventoryItem;
  cols: Col[];
  sel: boolean;
  low: boolean;
  openRepair?: Repair;
  linkedRepair?: Repair;
  canViewCost: boolean;
  onUpdate: (id: string, f: keyof InventoryItem, v: any) => void;
  onDelete: (id: string) => void;
  onDuplicate: (i: InventoryItem) => void;
  onExpand: (i: InventoryItem) => void;
  onLabel: (i: InventoryItem) => void;
  onHistory: (i: InventoryItem, mode: 'history' | 'audit') => void;
  onCreateRepair?: (i: InventoryItem) => void;
  onOpenRepair?: (repairId: string) => void;
  onToggleSel: (id: string) => void;
  onOpenMenu: (i: InventoryItem, e: React.MouseEvent) => void;
  onOpenNotes: (i: InventoryItem) => void;
}

/**
 * HOW MANY TIMES A ROW HAS RENDERED, for the regression test that this memo
 * still works. One integer increment per row render — free — and the only way
 * to assert the thing that actually matters: that typing one character does
 * not re-render fifty rows. Without it the memoisation rots silently the
 * first time somebody adds an inline prop at the call site, and nothing goes
 * red. See components/InventoryView.perf.test.tsx.
 */
export const __rowRenderCount = { n: 0 };

const SheetRow: React.FC<RowProps> = ({
  i, cols, sel, low, openRepair, linkedRepair, canViewCost,
  onUpdate, onDelete, onDuplicate, onExpand, onLabel, onHistory,
  onCreateRepair, onOpenRepair, onToggleSel, onOpenMenu, onOpenNotes,
}) => {
  __rowRenderCount.n++;
  // Frozen cells need an opaque background so scrolled content can't show through.
  const frozenBg = sel ? 'bg-indigo-50 dark:bg-slate-800' : 'bg-white dark:bg-slate-900';
  return (
    <tr key={i.id} className={`hover:bg-slate-50 dark:hover:bg-slate-800/40 ${sel ? 'bg-indigo-50/50 dark:bg-indigo-900/10' : low ? 'bg-rose-50/40 dark:bg-rose-900/10' : ''}`}>
      <td style={{ left: 0 }} className={`px-2 py-1.5 whitespace-nowrap sticky z-10 ${frozenBg}`}>
        <div className="flex items-center gap-1">
          <button onClick={() => onToggleSel(i.id)} className="p-1" title="Select">{sel ? <CheckSquare className="w-4 h-4 text-indigo-500" /> : <Square className="w-4 h-4 text-slate-300" />}</button>
          <button onClick={() => onExpand(i)} className="p-1 text-slate-400 hover:text-indigo-600" title="Edit"><Pencil className="w-4 h-4" /></button>
          <button onClick={() => onLabel(i)} className="p-1 text-slate-400 hover:text-indigo-600" title="Print label"><Printer className="w-4 h-4" /></button>
          <button onClick={e => onOpenMenu(i, e)} className="p-1 text-slate-400 hover:text-indigo-600" title="More actions"><MoreVertical className="w-4 h-4" /></button>
          {/* A thumbnail, so a shelf of similar-looking phones is
              scannable by eye. Clicking it opens the device, where
              the gallery is. A device with no photo shows nothing
              rather than an empty box on every row. */}
          <PhotoThumb item={i} onClick={() => onExpand(i)} />
        </div>
      </td>
      {cols.map(c => {
        // ONE call per cell. The item cell asked for it three times — once for
        // the title, once to test the placeholder and once to render it — and
        // `compute` walks the device's fields to build a display name.
        const computed = c.compute ? c.compute(i) : '';
        return (
        <td key={c.key}
          style={{ overflow: 'hidden', ...(c.frozen ? { left: `var(--l-${c.key})`, position: 'sticky' as const } : {}) }}
          className={`p-0 align-top ${c.frozen ? `sticky z-10 ${frozenBg}` : ''}`}>
          {c.key === 'sku' && openRepair ? (
            // Device is on the bench: the SKU cell itself carries the
            // flag (the owner's device table has no Status column and
            // isn't getting one) and opens the ticket on click.
            <button onClick={() => onOpenRepair?.(openRepair.id)} title={repairSkuTitle(openRepair)}
              disabled={!onOpenRepair}
              className={`w-full h-full text-left px-2 py-1.5 flex items-center gap-1 ${REPAIR_SKU_CELL} ${onOpenRepair ? 'cursor-pointer hover:brightness-95' : 'cursor-default'}`}>
              <Wrench className="w-3 h-3 shrink-0" />
              <span className="truncate">{(i.sku as any) || '—'}</span>
            </button>
          ) : c.key === 'notes' ? (
            // Notes: truncated in the grid; click opens the full note in a drawer.
            <button onClick={() => onOpenNotes(i)} title={String((i.notes as any) ?? '')}
              className={`w-full text-left px-2 py-1.5 text-sm truncate rounded hover:bg-indigo-50 dark:hover:bg-indigo-900/20 ${emph(c)}`}>
              {i.notes ? String(i.notes) : <span className="text-slate-300 dark:text-slate-600 italic">Add note…</span>}
            </button>
          ) : c.key === '__item' ? (
            // Item: a single plain text field typed straight into `item`.
            // Empty legacy rows show their brand+model name as a
            // placeholder (still displayed everywhere via the helper).
            //
            // A device also listed on an external marketplace carries
            // its flag HERE, beside the name — the same cell the mobile
            // item card badges, and the same reasoning as the in-repair
            // SKU cell above: this table has no Status column and isn't
            // getting one, so an existing cell has to carry the state.
            // The badge is `shrink-0` beside a `flex-1 min-w-0` input,
            // so it never widens the column or clips itself — the input
            // gives up the width, exactly as the SKU truncates for the
            // wrench icon. Unlisted devices render the bare input, byte
            // for byte what they rendered before.
            // The Shopify order chip rides on the SAME cell and for the same
            // reason the listed-elsewhere icon does: the Status column is
            // HIDDEN BY DEFAULT (see DEVICE_COLS), so a flag that lived there
            // would be invisible to the person packing the box.
            (i.listedPlatforms?.length || 0) > 0 || i.shopifyOrderName ? (
              <div className="flex items-center gap-1 pr-1">
                <TextCell value={(i.item as any) ?? ''} title={computed}
                  placeholder={computed === '—' ? 'Item name' : computed}
                  onCommit={v => onUpdate(i.id, 'item', v)}
                  className={`${cellBase} flex-1 min-w-0 ${emph(c)}`} />
                {/* ICON ONLY — no text at all. The platform name
                    lives in the hover title instead, which is
                    what the owner asked for: the flag should
                    take almost no width in the column, and
                    say "Best Buy" when you point at it. */}
                {(i.listedPlatforms?.length || 0) > 0 && (
                  <span title={listedElsewhereTitle(i.listedPlatforms)}
                    aria-label={listedElsewhereTitle(i.listedPlatforms)}
                    className={`shrink-0 inline-flex items-center p-0.5 rounded ${LISTED_CELL}`}>
                    <Tag className="w-3 h-3 shrink-0" />
                  </span>
                )}
                {/* THE ORDER NUMBER IN WORDS, unlike the icon beside it. The
                    listed-elsewhere flag names a site nobody has to type;
                    "#1042" is what a packer writes on the label, so it is
                    readable without hovering — which also makes it readable
                    on a phone, where there is no hover at all. */}
                {i.shopifyOrderName && (
                  <span title={shopifyOrderChipLabel(i)} aria-label={shopifyOrderChipLabel(i)}
                    className={`shrink-0 max-w-[12ch] truncate rounded px-1.5 py-0.5 text-[11px] font-semibold leading-tight ${SHOPIFY_ORDER_CELL}`}>
                    {i.shopifyOrderName}
                  </span>
                )}
              </div>
            ) : (
              <TextCell value={(i.item as any) ?? ''} title={computed}
                placeholder={computed === '—' ? 'Item name' : computed}
                onCommit={v => onUpdate(i.id, 'item', v)}
                className={`${cellBase} ${emph(c)}`} />
            )
          ) : c.type === 'computed' ? (
            <div title={computed} className={`px-2 py-1.5 text-sm truncate ${c.align === 'right' ? 'text-right font-mono' : ''} ${emph(c)}`}>
              {c.key === '__profit' && i.soldDate ? <span className={profitOf(i) >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}>{computed}</span> : computed}
            </div>
          ) : c.readOnly ? (
            <div title={String((i[c.key as keyof InventoryItem] as any) ?? '')} className={`px-2 py-1.5 text-sm truncate ${emph(c)}`}>{((i[c.key as keyof InventoryItem] as any) ?? '') || '—'}</div>
          ) : c.type === 'select' ? (
            c.key === 'deviceStatus' ? (
              <div className="px-2 py-1 flex items-center">
                <select value={(i.deviceStatus as any) ?? 'ready'} onChange={e => onUpdate(i.id, 'deviceStatus', e.target.value)}
                  className={`appearance-none cursor-pointer rounded px-2 py-0.5 text-[11px] font-semibold leading-tight outline-none focus:ring-2 focus:ring-indigo-500 ${STATUS_CELL[(i.deviceStatus as DeviceStatus) || 'ready']}`}>
                  {c.options!.map(o => <option key={o.value} value={o.value}>{STATUS_SHORT[o.value as DeviceStatus] ?? o.label}</option>)}
                </select>
              </div>
            ) : c.key === 'condition' ? (
              /*
               * THE GRADE CELL, with two jobs the plain select below cannot do.
               *
               * UNGRADED IS SHOWN AS A STATE, in amber, not as an empty cell.
               * An empty cell reads as "nothing to see"; this is the single
               * most important thing on the row to fix, and it is what the
               * Ungraded filter collects.
               *
               * A STORED 'Like New' READS AS Excellent. The record is not
               * rewritten — it says what somebody assessed — but the grid
               * shows the grade it is actually sold under, so the shelf, the
               * kiosk and the website all say one thing.
               */
              <div className="px-2 py-1 flex items-center gap-1 min-w-0">
                <select value={saleGrade(i.condition) ?? ''}
                  onChange={e => onUpdate(i.id, 'condition', e.target.value)}
                  className={`${cellBase} ${emph(c)} min-w-0 flex-1 ${saleGrade(i.condition) ? '' : 'text-amber-700 dark:text-amber-400 font-semibold'}`}>
                  <option value="">Ungraded</option>
                  {c.options!.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                </select>
              </div>
            ) : (
              <select value={(i[c.key as keyof InventoryItem] as any) ?? ''} onChange={e => onUpdate(i.id, c.key as keyof InventoryItem, e.target.value)} className={`${cellBase} ${emph(c)}`}>
                {c.options!.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
            )
          ) : c.key === 'salePrice' ? (
            // Actual: editable directly (records a private/off-POS sale).
            // Commits on blur so the row isn't marked sold mid-keystroke;
            // stays blank until a real sale exists.
            <ActualCell item={i} onCommit={v => onUpdate(i.id, 'salePrice', v)}
              className={`${cellBase} ${emph(c)} text-right font-mono dark:[color-scheme:dark]`} />
          ) : c.type === 'date' ? (
            // Date shows a dash placeholder (not the native yyyy-mm-dd) when empty.
            <DateCell value={(i[c.key as keyof InventoryItem] as any) ?? ''}
              onChange={v => onUpdate(i.id, c.key as keyof InventoryItem, v)}
              className={`${cellBase} ${emph(c)} dark:[color-scheme:dark]`} />
          ) : isCostEntryField(c.key) && costAccessFor(canViewCost, i[c.key as keyof InventoryItem]) === 'locked' ? (
            // RECORDED, and this viewer may not see it. Rendered as
            // a word, never a figure — and NOT as a disabled input
            // holding the value, which would put it in the DOM.
            // Read-only because re-typing the field would otherwise
            // be a way to learn it.
            <div className={`px-2 py-1.5 text-sm truncate ${c.align === 'right' ? 'text-right' : ''} text-slate-400 italic`}>
              {RECORDED_LABEL}
            </div>
          ) : (
            <div className="relative">
              {low && c.key === 'quantity' && <AlertTriangle className="w-3 h-3 text-rose-500 absolute right-1 top-1/2 -translate-y-1/2 pointer-events-none" />}
              {/* EVERY editable cell now drafts and commits once. The number
                  branch was NOT already doing this: only the Actual column
                  went through NumberCell, so Purchase, Repair, Target,
                  Quantity, Cost/unit, Selling and Low-stock all wrote a whole
                  document per digit, exactly like the text cells.
                  `zeroAs="zero"` keeps them printing "0" as they always have,
                  so this is a write-path change and nothing moves on screen. */}
              {c.type === 'number' ? (
                <NumberCell value={(i[c.key as keyof InventoryItem] as any) ?? 0} zeroAs="zero"
                  onCommit={v => onUpdate(i.id, c.key as keyof InventoryItem, v)}
                  className={`${cellBase} ${emph(c)} ${c.align === 'right' ? 'text-right font-mono' : ''} dark:[color-scheme:dark]`} />
              ) : (
                <TextCell value={(i[c.key as keyof InventoryItem] as any) ?? ''}
                  title={String((i[c.key as keyof InventoryItem] as any) ?? '')}
                  onCommit={v => onUpdate(i.id, c.key as keyof InventoryItem, v)}
                  className={`${cellBase} ${emph(c)} ${c.align === 'right' ? 'text-right font-mono' : ''} ${c.key === 'sku' ? 'font-mono text-xs' : ''} dark:[color-scheme:dark]`} />
              )}
            </div>
          )}
        </td>
      );
      })}
      <td aria-hidden />
    </tr>
  );
};

export const Row = React.memo(SheetRow);
Row.displayName = 'SheetRow';

const Sheet: React.FC<{
  title: string; total?: number; cols: Col[]; rows: InventoryItem[]; sort: Sort | null; onSort: (k: string) => void;
  selected: Set<string>; onToggleSel: (id: string) => void; onToggleAll: (rows: InventoryItem[]) => void;
  onUpdate: (id: string, f: keyof InventoryItem, v: any) => void; onDelete: (id: string) => void;
  onDuplicate: (i: InventoryItem) => void; onExpand: (i: InventoryItem) => void; onLabel: (i: InventoryItem) => void;
  onHistory: (i: InventoryItem, mode: 'history' | 'audit') => void;
  onWhyShopify: (i: InventoryItem) => void;
  linkedRepairOf?: (id: string) => Repair | undefined;
  onCreateRepair?: (i: InventoryItem) => void;
  onOpenRepair?: (repairId: string) => void;
  // The still-open ticket (if any) on a device — drives the SKU cell's in-repair
  // highlight. Distinct from linkedRepairOf, which also returns closed tickets.
  openRepairOf?: (id: string) => Repair | undefined;
  widths?: Record<string, number>; onResize?: (key: string, w: number) => void; onResetWidth?: (key: string) => void;
  onAddRow?: () => void; addLabel: string; lowFlag?: boolean;
  // Drives the per-cell cost mask. The COLUMNS are already filtered by
  // visibleCols; this is what decides, cell by cell, whether a cost field is
  // enterable (blank) or shown as "Recorded" (already set).
  canViewCost: boolean;
}> = ({ title, total, cols, rows, sort, onSort, selected, onToggleSel, onToggleAll, onUpdate, onDelete, onDuplicate, onExpand, onLabel, onHistory, onWhyShopify, linkedRepairOf, onCreateRepair, onOpenRepair, openRepairOf, widths, onResize, onResetWidth, onAddRow, addLabel, lowFlag, canViewCost }) => {
  // Row overflow menu. State lives at the Sheet root and the menu renders outside
  // the sticky table subtree (fixed-positioned) so it isn't clipped or trapped
  // under the sticky columns' stacking context.
  const [menu, setMenu] = useState<{ i: InventoryItem; x: number; y: number } | null>(null);

  // Full note viewer: clicking a Notes cell opens the note in a side drawer
  // (truncated in the grid, full text here) instead of an inline input.
  const [notesItem, setNotesItem] = useState<InventoryItem | null>(null);

  /**
   * The two row callbacks Sheet owns, made identity-stable so they do not
   * break the memo on every row (see components/gridCells.tsx's sibling
   * reasoning and hooks/useStableCallback.ts). Both only ever set local state,
   * so there is nothing for a stale closure to get wrong.
   */
  const onOpenMenu = useStableCallback((i: InventoryItem, e: React.MouseEvent) =>
    setMenu({ i, ...openAt(e, 180) }));
  const onOpenNotes = useStableCallback((i: InventoryItem) => setNotesItem(i));

  // The table is fitted INSIDE this container — it never scrolls horizontally and
  // no column is pushed off-screen. We measure the container so the fit knows how
  // much width is available (and re-fit when the viewport changes).
  const containerRef = useRef<HTMLDivElement>(null);
  const [containerW, setContainerW] = useState(0);
  useLayoutEffect(() => {
    const el = containerRef.current; if (!el) return;
    const measure = () => setContainerW(el.clientWidth);
    measure();
    const ro = new ResizeObserver(measure); ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const ACTIONS_W = 124; // fits select + edit + print-label + more icons
  // Bounded independent widths: each column keeps its own width, but the whole
  // table is fitted within the container. Any width the columns don't use becomes
  // a trailing spacer a column can grow INTO — once that unused width is consumed
  // the column stops growing, so the table never exceeds the container and no
  // neighbour is shrunk. Widths + the frozen columns' sticky-left offsets ride on
  // CSS vars (via a <colgroup>) so a drag updates them imperatively — no per-row
  // re-render — committing the override on release.
  const fit = fitWidths(cols, ACTIONS_W, containerW, widths ?? {});
  const buildVars = (overrideKey?: string, overrideVal?: number): Record<string, string> => {
    const vars: Record<string, string> = { '--w-actions': `${ACTIONS_W}px` };
    let used = ACTIONS_W, accL = ACTIONS_W;
    for (const c of cols) {
      const w = overrideKey === c.key ? overrideVal! : fit.widths[c.key];
      vars[`--w-${c.key}`] = `${w}px`;
      if (c.frozen) { vars[`--l-${c.key}`] = `${accL}px`; accL += w; }
      used += w;
    }
    // The spacer soaks up any unused container width so the table fills the box.
    vars['--w-spacer'] = `${Math.max(0, containerW - used)}px`;
    return vars;
  };
  // The width CSS vars are owned entirely by this effect (not React's style prop)
  // so React never diffs them away: every render writes the full committed set,
  // overwriting any imperative values left on the table by an in-progress drag.
  const tableRef = useRef<HTMLTableElement>(null);
  useLayoutEffect(() => {
    const t = tableRef.current; if (!t) return;
    const vars = buildVars();
    for (const k in vars) t.style.setProperty(k, vars[k]);
  });

  // Live drag-resize: only the dragged column changes. Growth is capped to the
  // currently-unused width (`fit.spacer`) so the table can never overflow the
  // container and neighbours are never shrunk; shrinking is bounded only by the
  // column's own min. The override is committed to state (+localStorage) on
  // release. Once no unused width remains, a column simply can't grow further.
  const startResize = (e: React.MouseEvent, c: Col) => {
    e.preventDefault(); e.stopPropagation();
    const table = tableRef.current;
    const startX = e.clientX;
    const startW = fit.widths[c.key];
    const slack = fit.spacer; // unused container width available to grow into
    let latest = startW;
    const apply = () => {
      if (!table) return;
      const vars = buildVars(c.key, latest);
      for (const k in vars) table.style.setProperty(k, vars[k]);
    };
    const onMove = (ev: MouseEvent) => {
      const proposed = startW + (ev.clientX - startX);
      latest = Math.min(clampWidth(c, proposed), startW + slack);
      apply();
    };
    const onUp = () => {
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
      document.body.style.cursor = ''; document.body.style.userSelect = '';
      onResize?.(c.key, latest);
    };
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
    document.body.style.cursor = 'col-resize'; document.body.style.userSelect = 'none';
  };
  const allSel = rows.length > 0 && rows.every(r => selected.has(r.id));

  return (
    <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-2xl overflow-hidden">
      <div className="px-4 py-2.5 border-b border-slate-100 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-800/40">
        <h3 className="text-sm font-bold text-slate-700 dark:text-slate-200">{title} <span className="text-xs font-normal text-slate-400">({total ?? rows.length})</span></h3>
      </div>
      {/* Fitted table: vertical scroll only — never horizontal (the fit keeps
          every column inside this box). */}
      <div ref={containerRef} className="overflow-x-hidden overflow-y-auto max-h-[60vh]">
        <table ref={tableRef} className="border-collapse w-full" style={{ tableLayout: 'fixed', width: '100%' }}>
          <colgroup>
            <col style={{ width: 'var(--w-actions)' }} />
            {cols.map(c => <col key={c.key} style={{ width: `var(--w-${c.key})` }} />)}
            {/* Trailing spacer soaks up any unused container width. */}
            <col style={{ width: 'var(--w-spacer)' }} />
          </colgroup>
          <thead className="sticky top-0 z-20 bg-slate-50 dark:bg-slate-800">
            <tr className="text-[10px] uppercase tracking-wider text-slate-500 dark:text-slate-400 font-semibold">
              <th style={{ left: 0, top: 0 }} className="px-2 py-2 text-center border-b border-slate-200 dark:border-slate-700 sticky !z-30 bg-slate-50 dark:bg-slate-800">
                <div className="flex items-center gap-1 justify-center">
                  <button onClick={() => onToggleAll(rows)}>{allSel ? <CheckSquare className="w-4 h-4 text-indigo-500" /> : <Square className="w-4 h-4 text-slate-400" />}</button>
                  <span>Actions</span>
                </div>
              </th>
              {cols.map(c => (
                <th key={c.key}
                  style={c.frozen ? { left: `var(--l-${c.key})`, top: 0, position: 'sticky' as const } : { top: 0 }}
                  onClick={() => onSort(c.key)}
                  className={`relative px-2 py-2 border-b border-slate-200 dark:border-slate-700 cursor-pointer select-none hover:text-indigo-600 sticky top-0 ${c.align === 'right' ? 'text-right' : 'text-left'} ${c.frozen ? 'z-30 bg-slate-50 dark:bg-slate-800' : 'z-20 bg-slate-50 dark:bg-slate-800'}`}>
                  <span className="inline-flex items-center gap-1">{c.label}{sort?.key === c.key && (sort.dir === 'asc' ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />)}</span>
                  {onResize && (
                    <span onMouseDown={e => startResize(e, c)} onClick={e => e.stopPropagation()} onDoubleClick={e => { e.stopPropagation(); onResetWidth?.(c.key); }}
                      title="Drag to resize · double-click to reset"
                      className="group/rz absolute top-0 right-0 h-full w-2.5 flex justify-center cursor-col-resize z-10">
                      <span className="block w-px h-full bg-slate-200 dark:bg-slate-700 group-hover/rz:bg-indigo-500 group-hover/rz:w-0.5" />
                    </span>
                  )}
                </th>
              ))}
              <th aria-hidden style={{ top: 0 }} className="sticky top-0 z-20 border-b border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800" />
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
            {rows.length === 0 && <tr><td colSpan={cols.length + 2} className="text-center text-slate-400 text-sm py-8">No items.</td></tr>}
            {rows.map(i => (
              <Row key={i.id} i={i} cols={cols}
                sel={selected.has(i.id)} low={!!lowFlag && isLow(i)}
                openRepair={openRepairOf?.(i.id)} linkedRepair={linkedRepairOf?.(i.id)}
                canViewCost={canViewCost}
                onUpdate={onUpdate} onDelete={onDelete} onDuplicate={onDuplicate}
                onExpand={onExpand} onLabel={onLabel} onHistory={onHistory}
                onCreateRepair={onCreateRepair} onOpenRepair={onOpenRepair}
                onToggleSel={onToggleSel} onOpenMenu={onOpenMenu} onOpenNotes={onOpenNotes} />
            ))}
            {onAddRow && (
              <tr>
                <td colSpan={cols.length + 2} className="px-2 py-2">
                  <button onClick={onAddRow} className="w-full py-2.5 flex items-center justify-center gap-2 text-slate-400 hover:text-indigo-600 hover:bg-indigo-50 dark:hover:bg-indigo-900/20 border-2 border-dashed border-slate-200 dark:border-slate-700 hover:border-indigo-300 rounded-lg text-sm font-medium"><Plus className="w-4 h-4" /> {addLabel}</button>
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {/* Row overflow menu (rendered outside the table so it never clips) */}
      {menu && (
        <>
          <div className="fixed inset-0 z-40" onClick={() => setMenu(null)} />
          <div className="fixed z-50 w-44 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl shadow-2xl py-1 text-sm" style={{ left: menu.x, top: menu.y }}>
            {[
              { icon: <QrCode className="w-4 h-4" />, label: 'QR Code', run: () => onLabel(menu.i) },
              { icon: <Tag className="w-4 h-4" />, label: 'Print Shelf Tag', run: () => printShelfTag(menu.i, { storeName: getStoreProfile().storeName }) },
              { icon: <Copy className="w-4 h-4" />, label: 'Duplicate', run: () => onDuplicate(menu.i) },
              ...repairMenuItems(menu.i, linkedRepairOf, onCreateRepair, onOpenRepair),
              ...(kindOf(menu.i) === 'device'
                ? [{ icon: <ShoppingBag className="w-4 h-4" />, label: 'Why not on Shopify?', run: () => onWhyShopify(menu.i) }]
                : []),
              { icon: <History className="w-4 h-4" />, label: 'View History', run: () => onHistory(menu.i, 'history') },
              { icon: <ScrollText className="w-4 h-4" />, label: 'Audit Log', run: () => onHistory(menu.i, 'audit') },
            ].map(m => (
              <button key={m.label} onClick={() => { m.run(); setMenu(null); }} className="w-full text-left px-3 py-1.5 flex items-center gap-2 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800">
                <span className="text-slate-400">{m.icon}</span>{m.label}
              </button>
            ))}
            <div className="my-1 h-px bg-slate-100 dark:bg-slate-800" />
            <button onClick={() => { onDelete(menu.i.id); setMenu(null); }} className="w-full text-left px-3 py-1.5 flex items-center gap-2 text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-900/20">
              <Trash2 className="w-4 h-4" /> Delete
            </button>
          </div>
        </>
      )}

      {/* Full-note side drawer (opened from a Notes cell) */}
      {notesItem && (
        <NotesDrawer item={notesItem} onUpdate={onUpdate} onClose={() => setNotesItem(null)} />
      )}
    </div>
  );
};

/* Full note viewer/editor — a responsive right-side drawer. Notes are truncated
   in the grid (capped ~300px); the full text is read and edited here. */
/**
 * THE NOTE EDITOR — the worst instance of the write-per-keystroke bug, and
 * the one furthest from the grid.
 *
 * `onChange={e => { setText(…); onUpdate(item.id, 'notes', e.target.value); }}`
 * wrote the whole item document and an audit entry on every character. A note
 * is the one field people write PARAGRAPHS into: a line of repair history was
 * a hundred-odd document writes and a hundred-odd audit entries.
 *
 * Same rule as the cells now: draft locally, write once when the edit is
 * finished — here that is closing the drawer, by any of its three exits
 * (Done, the X, the backdrop, Escape), plus an unmount flush so a close that
 * skips the handler still saves.
 */
const NotesDrawer: React.FC<{ item: InventoryItem; onUpdate: (id: string, f: keyof InventoryItem, v: any) => void; onClose: () => void }> = ({ item, onUpdate, onClose }) => {
  const stored = String((item.notes as any) ?? '');
  const [text, setText] = useState(stored);
  const latest = useRef({ text, stored, onUpdate, id: item.id });
  latest.current = { text, stored, onUpdate, id: item.id };
  // `committed` is what stops one edit writing twice: Done commits, and the
  // unmount that follows in the same tick would otherwise still see a draft
  // differing from the (not yet refreshed) stored prop. Same reasoning as
  // gridCells.tsx's.
  const committed = useRef<string | null>(null);
  const commit = () => {
    const l = latest.current;
    if (l.text === l.stored || committed.current === l.text) return;
    committed.current = l.text;
    l.onUpdate(l.id, 'notes', l.text);
  };
  // Flush on unmount: the drawer can go away without `requestClose` running
  // (the row is deleted, the view unmounts), and a half-written note that
  // vanishes is worse than the writes this removes.
  useEffect(() => () => commit(), []);
  const requestClose = () => { commit(); onClose(); };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') requestClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const title = nameOf(item);
  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center p-4 animate-fadeIn" role="dialog" aria-modal="true" aria-label="Note">
      <div className="absolute inset-0 bg-black/40 backdrop-blur-sm" onClick={requestClose} />
      <div className="relative w-full max-w-md max-h-[85vh] bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-700 shadow-2xl flex flex-col">
        <div className="px-5 py-3.5 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">Note</p>
            <h2 className="font-bold text-slate-800 dark:text-slate-100 truncate">{title}</h2>
          </div>
          <button onClick={requestClose} className="shrink-0 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200" aria-label="Close"><X className="w-5 h-5" /></button>
        </div>
        <div className="p-5 flex-1 overflow-y-auto">
          <textarea autoFocus value={text} onChange={e => setText(e.target.value)} onBlur={commit}
            placeholder="Write a note for this item…"
            className="w-full h-full min-h-[240px] resize-none rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 p-3 text-sm text-slate-800 dark:text-slate-100 outline-none focus:ring-2 focus:ring-indigo-500" />
        </div>
        <div className="px-5 py-3 border-t border-slate-100 dark:border-slate-800 flex justify-end">
          <button onClick={requestClose} className="px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-medium">Done</button>
        </div>
      </div>
    </div>
  );
};

/* ---------------- Mobile inventory card ---------------- */
const salePriceOf = (i: InventoryItem) => kindOf(i) === 'device' ? (i.salePrice || i.targetSalePrice || 0) : (i.sellingPrice || 0);
const costOf = (i: InventoryItem) => kindOf(i) === 'device' ? (i.purchaseCost || 0) : (i.costPerUnit || 0);
const nameOf = (i: InventoryItem) => {
  if (kindOf(i) === 'accessory') return i.item || i.sku || 'Item';
  const n = getDeviceDisplayName(i);
  return n === '—' ? (i.sku || 'Item') : n;
};

const InvCard: React.FC<{
  item: InventoryItem;
  canViewCost: boolean;
  selectMode: boolean;
  selected: boolean;
  onToggleSel: () => void;
  onOpen: () => void;
  onLabel: () => void;
  onUpdate: (id: string, field: keyof InventoryItem, value: any) => void;
  onDelete: (id: string) => void;
  onDuplicate: (i: InventoryItem) => void;
  onHistory: (mode: 'history' | 'audit') => void;
  onWhyShopify: () => void;
  linkedRepair?: Repair;
  openRepair?: Repair;   // still-open ticket — highlights the card's SKU row
  onCreateRepair?: (i: InventoryItem) => void;
  onOpenRepair?: (repairId: string) => void;
}> = ({ item: i, canViewCost, selectMode, selected, onToggleSel, onOpen, onLabel, onDelete, onDuplicate, onHistory, onWhyShopify, linkedRepair, openRepair, onCreateRepair, onOpenRepair }) => {
  const [menu, setMenu] = useState(false);
  const isDevice = kindOf(i) === 'device';
  const copy = (v?: string) => v && navigator.clipboard?.writeText(v).catch(() => {});
  const tap = () => (selectMode ? onToggleSel() : onOpen());

  const Row: React.FC<{ label: string; children: React.ReactNode }> = ({ label, children }) => (
    <div className="flex items-center justify-between gap-3 py-0.5"><span className="text-xs text-slate-400 shrink-0">{label}</span><span className="text-sm text-slate-700 dark:text-slate-200 truncate text-right">{children}</span></div>
  );

  return (
    <div className={`relative bg-white dark:bg-slate-900 border rounded-xl p-3 ${selected ? 'border-indigo-400 ring-1 ring-indigo-400' : 'border-slate-200 dark:border-slate-700'}`}>
      <div className="flex items-start gap-2">
        {selectMode && (
          <button onClick={onToggleSel} aria-label={selected ? 'Deselect' : 'Select'} className="tap-target flex items-center justify-center -ml-1 text-indigo-600">
            {selected ? <CheckSquare className="w-5 h-5" /> : <Square className="w-5 h-5 text-slate-300" />}
          </button>
        )}
        <button onClick={tap} className="text-left min-w-0 flex-1">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="font-semibold text-slate-800 dark:text-slate-100 truncate">{nameOf(i)}</span>
            {i.listed && <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300">Listed</span>}
            {/* Same tiny blue icon as the desktop table's Item cell —
                one state, one colour, one shape in both views. The
                site name is in the hover/accessible label. */}
            {(i.listedPlatforms?.length || 0) > 0 && (
              <span title={listedElsewhereTitle(i.listedPlatforms)}
                aria-label={listedElsewhereTitle(i.listedPlatforms)}
                className={`shrink-0 inline-flex items-center p-0.5 rounded ${LISTED_CELL}`}>
                <Tag className="w-3 h-3 shrink-0" />
              </span>
            )}
            {/* The website order that claimed this handset. On a phone there
                is no hover, so the order number is the chip's text — it is
                what a packer writes on the box. */}
            {isDevice && i.shopifyOrderName && (
              <span aria-label={shopifyOrderChipLabel(i)}
                className={`text-[10px] font-semibold px-1.5 py-0.5 rounded ${SHOPIFY_ORDER_CELL}`}>
                {shopifyOrderChipLabel(i)}
              </span>
            )}
            {/* Devices no longer show a status badge here (status removed from the
                device view); accessories still flag low stock. */}
            {!isDevice && (i.quantity ?? 0) <= (i.lowStockThreshold ?? 0) && <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-rose-100 text-rose-700 dark:bg-rose-900/40 dark:text-rose-300">Low · {i.quantity ?? 0}</span>}
            {isDevice && linkedRepair && (
              <span onClick={e => { e.stopPropagation(); onOpenRepair?.(linkedRepair.id); }}
                className="inline-flex items-center gap-1 text-[10px] font-semibold px-1.5 py-0.5 rounded bg-indigo-100 text-indigo-700 dark:bg-indigo-900/40 dark:text-indigo-300">
                <Wrench className="w-3 h-3" /> {REPAIR_STATUS_LABEL[linkedRepair.status]}
              </span>
            )}
          </div>
        </button>
        <div className="flex items-center gap-0.5 shrink-0">
          <button onClick={onLabel} aria-label="Print label" title="Print label" className="tap-target flex items-center justify-center text-slate-400 hover:text-indigo-600"><Printer className="w-4 h-4" /></button>
          <button onClick={() => setMenu(m => !m)} aria-label="More actions" className="tap-target flex items-center justify-center text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"><MoreVertical className="w-5 h-5" /></button>
        </div>
      </div>

      <button onClick={tap} className="w-full text-left mt-2 block">
        <Row label="SKU">
          {openRepair ? (
            // Same in-repair treatment as the table's SKU cell, on the card's SKU row.
            <span onClick={e => { e.stopPropagation(); onOpenRepair?.(openRepair.id); }} title={repairSkuTitle(openRepair)}
              className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded ${REPAIR_SKU_CELL}`}>
              <Wrench className="w-3 h-3 shrink-0" />{i.sku || '—'}
            </span>
          ) : <span className="font-mono">{i.sku || '—'}</span>}
        </Row>
        {isDevice && i.imei && <Row label="IMEI / Serial"><span className="font-mono">{i.imei}</span></Row>}
        {isDevice && (i.storage || i.color) && <Row label="Storage / Color">{[i.storage, i.color].filter(Boolean).join(' · ') || '—'}</Row>}
        {/* THE GRADE, on the card as well as the grid. The card has no
            Condition column to un-hide, so without this a phone checked on a
            handset is the one place the ungraded unit stays invisible. */}
        {isDevice && gradeRequiredForSale(effectiveDeviceType(i)) && (
          <Row label="Grade">
            {saleGrade(i.condition)
              ? saleGrade(i.condition)
              : <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300">Ungraded</span>}
          </Row>
        )}
        <Row label="Sale price"><span className="font-semibold">{money(salePriceOf(i))}</span></Row>
        {canViewCost && <Row label="Purchase cost">{money(costOf(i))}</Row>}
        <Row label="Date added">{i.date || '—'}</Row>
      </button>

      {menu && (
        <>
          <div className="fixed inset-0 z-20" onClick={() => setMenu(false)} />
          <div className="absolute right-2 top-11 z-30 w-52 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl shadow-lg py-1 text-sm">
            {[
              { icon: <Pencil className="w-4 h-4" />, label: 'Open / Edit', run: onOpen },
              { icon: <QrCode className="w-4 h-4" />, label: 'Print Label', run: onLabel },
              { icon: <Tag className="w-4 h-4" />, label: 'Print Shelf Tag', run: () => printShelfTag(i, { storeName: getStoreProfile().storeName }) },
              { icon: <Copy className="w-4 h-4" />, label: 'Copy SKU', run: () => copy(i.sku) },
              ...(isDevice && i.imei ? [{ icon: <Copy className="w-4 h-4" />, label: 'Copy IMEI/Serial', run: () => copy(i.imei) }] : []),
              { icon: <Copy className="w-4 h-4" />, label: 'Duplicate', run: () => onDuplicate(i) },
              ...repairMenuItems(i, () => linkedRepair, onCreateRepair, onOpenRepair),
              ...(isDevice ? [{ icon: <ShoppingBag className="w-4 h-4" />, label: 'Why not on Shopify?', run: onWhyShopify }] : []),
              { icon: <History className="w-4 h-4" />, label: 'View History', run: () => onHistory('history') },
              { icon: <ScrollText className="w-4 h-4" />, label: 'Audit Log', run: () => onHistory('audit') },
              { icon: <Trash2 className="w-4 h-4" />, label: 'Delete', run: () => onDelete(i.id), danger: true },
            ].map((a, idx) => (
              <button key={idx} onClick={() => { a.run(); setMenu(false); }} className={`w-full flex items-center gap-2 px-3 py-2 text-left hover:bg-slate-100 dark:hover:bg-slate-800 ${(a as any).danger ? 'text-rose-600' : 'text-slate-700 dark:text-slate-200'}`}>{a.icon}{a.label}</button>
            ))}
          </div>
        </>
      )}
    </div>
  );
};
