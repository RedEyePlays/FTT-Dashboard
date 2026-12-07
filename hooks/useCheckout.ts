import { useState, useMemo, useRef, useEffect } from 'react';
import { InventoryItem, ItemKind, DeviceType, SalesTransaction, Customer, Repair, ListingPlatform, Offer, Location } from '../types';
import { getPOSSettings, getStoreProfile } from '../components/SettingsModal';
import { newId } from '../domain/ids';
import { commitmentExcept, commitmentWarning, committedCounts } from '../domain/offers';
import { kindOf, getDeviceDisplayName } from '../domain/inventory';
import { sameIdentifier, matchesRepairIdentifier } from '../domain/identifierSearch';
import { isZeroPricedDevice as isZeroPricedLine, cartHasZeroPricedDevice, searchCheckoutInventory, salesBalanceOwing, mixedPaymentMismatch as computeMixedPaymentMismatch, taxAppliesForSale, costShareForLine, mixedSaleTax, taxableControlState, taxSummaryLabel } from '../domain/pos';
import { hasListedElsewhere } from '../domain/listing';
import { recordStore } from '../domain/storeScope';
import { activeLocations, defaultLocation, locationName } from '../domain/locations';
import { RepairSalePrefill, repairSalePrefill, isRepairOpen, matchesRepair, openRepairFor } from '../domain/repairs';
import { printSalesReceipt, PAYMENT_METHOD_LABEL } from '../services/salesReceipt';
import { PRINT_PREVIEW_BAR_STYLE, PRINT_PREVIEW_BAR_HTML } from '../services/printPreview';
import { todayISO } from '../domain/dates';
import {
  FloorSettings, floorFor, isBelowFloor, BELOW_FLOOR_WARNING, NO_COST_NOTE, belowFloorStamp,
} from '../domain/priceFloor';
import { WarrantySettings, defaultWarrantyDays, stampWarranty, warrantyUntil } from '../domain/warranty';
import { PersistedCheckoutState, revalidateRestoredCart, describeDroppedLines, checkoutStorageKey, mergeSeededWithRestored } from '../domain/checkoutPersistence';
import { saveCheckoutState, loadCheckoutState, clearCheckoutState } from '../services/checkoutPersistence';

// All Quick Sale / checkout state, pricing math and the commit-payload builder
// live here so the desktop CartSaleView and the mobile step flow share ONE
// implementation of the business logic (no duplication).

export interface CartCheckout {
  soldRows: InventoryItem[];              // device rows to mark sold (replace by id)
  accessoryQtys: Record<string, number>; // accessoryId -> qty to decrement
  transaction: SalesTransaction;         // sales record to persist
  customer?: Customer;                   // customer to upsert
  newInventoryItems?: InventoryItem[];   // custom items to add to inventory
}

export type CustomCategory = 'device' | 'accessory' | 'service' | 'other';

// Device-type options for a custom device line — the analytics-meaningful set
// (Phone/Tablet/Laptop/Watch/Desktop PC each map to a named category;
// Other → Other Devices).
export const CUSTOM_DEVICE_TYPES: DeviceType[] = ['Phone', 'Tablet', 'Laptop', 'Watch', 'Desktop PC', 'Other'];

export interface CartLine {
  key: string;
  inventoryId: string;   // '' for custom items not tied to inventory
  kind: ItemKind;
  name: string;
  code: string;
  quantity: number;
  maxQty: number;        // accessories: available stock; devices: 1; custom: 9999
  unitPrice: number;
  purchaseCost: number;  // per-unit purchase / cost estimate
  repairCost: number;    // per-unit repair (devices)
  taxable: boolean;
  discount: number;
  isCustom?: boolean;
  category?: CustomCategory;
  deviceType?: DeviceType; // device lines: real item's type, or a custom device's chosen type
  imei?: string;
  notes?: string;
  addToInventory?: boolean;
  // Snapshot of the source item's InventoryItem.listedPlatforms at add-to-cart
  // time (domain/listing.ts) — drives the pre-checkout double-sell warning.
  listedPlatforms?: ListingPlatform[];
  // Snapshot of the still-open repair ticket on the source device at
  // add-to-cart time — drives the pre-checkout "this device is on the bench"
  // acknowledgement (same non-blocking-but-acknowledged gate as
  // listedPlatforms above; selling a device as-is is legitimate).
  openRepairNumber?: string;
  /**
   * WHICH SAVED OFFER THIS LINE WAS SEEDED FROM, when it was (domain/offers.ts).
   *
   * Not a snapshot of anything and not used in any arithmetic: it exists so
   * the out-on-offer warning below can discount THIS offer's own commitment.
   * A cart the offer just pushed here conflicting with that same offer is the
   * screen arguing with itself, which is how a safeguard gets dismissed by
   * reflex and stops working. Every other open offer still counts.
   */
  fromOfferId?: string;
  // A CUSTOMER PC ORDER: the warranty clock starts when they collect it, not
  // when the deposit is taken (domain/warranty.ts).
  startsWarrantyAtPickup?: boolean;
  // WHICH REPAIR THIS SERVICE LINE IS, for the repair prefill only.
  //
  // The cart already tracks a linked repair in `linkedRepairId`, but that is
  // hook state, not part of the line — so a cart coming back out of
  // sessionStorage had no way to say which of its lines was the repair. That
  // is what `mergeSeededWithRestored` needs in order to replace a stale
  // repair line instead of either stomping the fresh one or duplicating it.
  repairId?: string;
}

// A device sold that was flagged listed elsewhere — surfaced on the post-sale
// confirmation screen as a delist reminder (see handleCheckout).
export interface DelistReminder { name: string; platforms: ListingPlatform[] }

interface Args {
  inventory: InventoryItem[];
  customers?: Customer[];
  // Open retail repairs, so a tech can find and add a "Ready for Pickup" repair
  // to the sale directly from Quick Sale (same result as the ticket's Check Out).
  repairs?: Repair[];
  initialCustomer?: Customer;
  onConsumeInitial?: () => void;
  // Pre-seed the cart as a repair checkout (device/parts/labor/price as one
  // service line + the repair's customer), so a "Ready for Pickup" repair is
  // completed through the same Quick Sale flow as a regular in-store sale.
  initialRepair?: RepairSalePrefill;
  onConsumeInitialRepair?: () => void;
  // Pre-seed the cart with one inventory device. Used by a customer PC order's
  // "Take deposit" button: the reserved build device lands in the cart and the
  // deposit is then taken through the ORDINARY layaway flow, with no bespoke
  // deposit path of its own.
  initialInventoryId?: string;
  onConsumeInitialInventory?: () => void;
  // Pre-seed the cart with a WHOLE BATCH of inventory devices — a wholesale
  // lot sent over from Inventory's bulk actions. Separate from the singular
  // prop above rather than replacing it: the PC-order path has its own
  // meaning ("this build, then a deposit") and its own tests, and the two
  // seeds are independent. Which devices are eligible is decided by
  // domain/sellBatch.ts before the ids ever get here.
  initialInventoryIds?: string[];
  onConsumeInitialInventoryBatch?: () => void;
  /** The saved offer those ids came from, if they came from one. */
  initialOfferId?: string;
  /**
   * Live wholesale offers, for the out-on-offer warning. LIVE, not a snapshot
   * taken at add-to-cart time like `listedPlatforms` and `openRepairNumber`:
   * an offer can be raised, answered or closed while a cart sits in
   * sessionStorage across a navigation, and a stale snapshot would both miss a
   * quote raised since and keep warning about one the buyer has declined.
   */
  offers?: Offer[];
  onComplete: (payload: CartCheckout) => void;
  // Allocate a real SKU the same way normal device intake does (App's atomic
  // generator). Used to give a custom device opted into inventory a proper SKU
  // instead of a blank one.
  onGenerateSku?: (deviceType?: DeviceType) => Promise<string>;
  // Enables auto-save/restore of the in-progress cart (domain/checkoutPersistence.ts)
  // when set, scoped to exactly this workspace+user — a different user or an
  // unauthenticated/preview session (undefined/null) never restores anyone's
  // cart. Both ids are required together so a caller can't build a
  // half-scoped key by accident.
  persist?: { workspaceId: string; userId: string } | null;
  // settings.operations.minMarginPercent / minMarginDollars — the workspace
  // floor. Unset = no floor, which is exactly today's behaviour.
  floorSettings?: FloorSettings;
  // settings.operations.deviceWarrantyDays / accessoryWarrantyDays — what the
  // shop gives on what it sells (domain/warranty.ts). Unset falls back to the
  // 90/0 defaults.
  warrantySettings?: WarrantySettings;
  /**
   * WHICH TILL THIS IS, for the other-store warning (multi-store stage 6).
   *
   * Inventory now shows one shop's stock by default, but Quick Sale's picker
   * still searches every store — deliberately, because selling the other
   * shop's phone is a real transaction: it is mid-transfer, or the customer is
   * collecting there. What is not legitimate is doing it without knowing,
   * promising a handset that is a half-hour drive away.
   *
   * Both unset in a single-store workspace, and the warning never fires.
   */
  locations?: Location[];
  activeLocationId?: string;
}

const uid = newId;

export function useCheckout({ inventory, customers = [], repairs = [], initialCustomer, onConsumeInitial, initialRepair, onConsumeInitialRepair, initialInventoryId, onConsumeInitialInventory, initialInventoryIds, onConsumeInitialInventoryBatch, initialOfferId, offers = [], onComplete, onGenerateSku, persist, floorSettings = {}, warrantySettings = {}, locations = [], activeLocationId = '' }: Args) {
  const [cart, setCart] = useState<CartLine[]>([]);
  const [picker, setPicker] = useState<null | ItemKind>(null);
  const [search, setSearch] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  // Explicit override to allow completing a sale that has a $0 device line.
  const [allowZeroPrice, setAllowZeroPrice] = useState(false);
  // Explicit override to allow completing a sale that has a device flagged
  // listed elsewhere (domain/listing.ts) — same non-blocking-but-acknowledged
  // pattern as the $0-price safeguard above.
  const [allowListedElsewhereSale, setAllowListedElsewhereSale] = useState(false);
  // Explicit override to allow completing a sale that has a device with an open
  // repair ticket — same acknowledge-don't-block pattern as the two above (an
  // as-is sale of a device mid-repair is a real thing; a silent one isn't).
  const [allowOpenRepairSale, setAllowOpenRepairSale] = useState(false);
  // Out-on-offer acknowledgement — see the safeguard below.
  const [allowOfferedSale, setAllowOfferedSale] = useState(false);
  // Other-store acknowledgement — see the safeguard below. Same shape again:
  // the sale is legitimate, selling it unknowingly is not.
  const [allowOtherStoreSale, setAllowOtherStoreSale] = useState(false);
  // Sold devices that were flagged listed elsewhere, captured at the moment of
  // checkout so the confirmation screen can remind the seller to delist them —
  // guaranteed to surface at least once, independent of the Firestore write.
  const [delistReminders, setDelistReminders] = useState<DelistReminder[]>([]);

  // WARRANTY OVERRIDES, per cart line index. `null` means the seller chose
  // "No warranty" explicitly; an absent key means they left the default alone.
  // The two must stay distinguishable — see domain/warranty.ts's stampWarranty.
  const [warrantyOverrides, setWarrantyOverrides] = useState<Record<number, number | null>>({});
  const setLineWarranty = (index: number, days: number | null | undefined) =>
    setWarrantyOverrides(prev => {
      const next = { ...prev };
      if (days === undefined) delete next[index];
      else next[index] = days;
      return next;
    });

  const [platformName, setPlatformName] = useState('None / In-Store');
  const [platformFeePercent, setPlatformFeePercent] = useState('0');
  // What it cost to ship this sale (postage/packaging/label). A flat
  // dollar amount, not a percent — see SalesTransaction.shippingCost.
  // Empty by default: most sales are in-store and never touch it.
  const [shippingCost, setShippingCost] = useState('');
  const [soldDate, setSoldDate] = useState(todayISO());

  const [customerName, setCustomerName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [customerEmail, setCustomerEmail] = useState('');
  const [customerNotes, setCustomerNotes] = useState('');
  const [selectedCustomerId, setSelectedCustomerId] = useState<string | undefined>(undefined);
  // The repair being checked out (if this cart was seeded from a repair). Kept so
  // the built transaction can link back to it (transaction.repairId) and the app
  // can mark the repair complete + linked once the sale commits.
  const [linkedRepairId, setLinkedRepairId] = useState<string | undefined>(undefined);
  // Print the receipt automatically when the sale completes. Opt-in — off by
  // default so completing a sale never force-opens a print dialog; the tech can
  // tick it to auto-print, or use the Print Receipt button on the done screen.
  const [printReceiptOnComplete, setPrintReceiptOnComplete] = useState(false);

  // Seed the cart from a repair checkout: one service line priced at the full
  // repair price (cost = parts cost, so profit = labor) plus the repair's
  // customer. `replace` starts a fresh cart (the ticket's Check Out flow);
  // otherwise the repair is appended to whatever's already in the cart (added
  // from the Quick Sale search) and the customer is only filled if still blank.
  const seedRepairPrefill = (p: RepairSalePrefill, replace: boolean) => {
    const c = p.customer;
    if (c && (replace || !customerName.trim())) {
      setCustomerName(c.name || '');
      setCustomerPhone(c.phone || '');
      setCustomerEmail(c.email || '');
      setSelectedCustomerId(c.id);
    }
    setLinkedRepairId(p.repairId);
    const line: CartLine = {
      key: uid(), inventoryId: '', kind: 'accessory', name: p.lineName, code: '',
      quantity: 1, maxQty: 1, unitPrice: p.repairPrice, purchaseCost: p.partsCost,
      repairCost: 0, taxable: true, discount: 0, isCustom: true, category: 'service', addToInventory: false,
      repairId: p.repairId,
    };
    // Appending also drops any line already in the cart for the SAME repair,
    // so adding a repair that is already in the cart re-prices it rather than
    // listing it twice — the same rule the restore merge applies.
    setCart(prev => replace ? [line] : [...prev.filter(l => l.repairId !== p.repairId), line]);
    // Any deposit was collected earlier — note it for the tech rather than
    // re-collecting it or deferring recognition as a layaway.
    if (p.deposit > 0) setPaymentNotes(`Repair deposit of $${p.deposit.toFixed(2)} already collected — balance due $${Math.max(0, p.repairPrice - p.deposit).toFixed(2)}.`);
  };

  useEffect(() => {
    if (!initialCustomer) return;
    setCustomerName(initialCustomer.name || '');
    setCustomerPhone(initialCustomer.phone || '');
    setCustomerEmail(initialCustomer.email || '');
    setSelectedCustomerId(initialCustomer.id);
    onConsumeInitial?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialCustomer?.id]);

  /**
   * A REPAIR PREFILL SEEDED THIS MOUNT BEATS THE SAVED CART.
   *
   * Declared BEFORE the restore effect below, which used to be the whole
   * problem: both wrote the cart on mount and the later declaration won by
   * accident, replacing the just-built repair line (priced from the repair's
   * CURRENT parts) with the saved one and its stale parts cost. The view is
   * unmounted and remounted every time the owner leaves Quick Sale
   * (App.tsx renders it as `{view === 'pos' && …}`), which is exactly what
   * they do to go and change the parts.
   *
   * Neither effect decides the outcome by ordering any more. The cart is
   * merged by identity in `mergeSeededWithRestored`, and this ref says which
   * of the scalar fields the restore must leave alone: the ones this seed
   * owns. Everything else in the save still restores as it always did.
   */
  const seededPrefillRef = useRef(false);

  // Seed the cart from the ticket's Check Out flow (fresh cart).
  useEffect(() => {
    if (!initialRepair) return;
    seededPrefillRef.current = true;
    seedRepairPrefill(initialRepair, true);
    onConsumeInitialRepair?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialRepair?.repairId]);

  const [paymentMethod, setPaymentMethod] = useState<'cash' | 'card' | 'mixed' | 'etransfer'>('cash');
  const [cashTaxStatus, setCashTaxStatus] = useState<'none' | 'separate' | 'included'>('none');
  // Same "was tax charged" decision as cashTaxStatus, for a standalone
  // e-transfer sale — mixed sales already have their own explicit Tax
  // Collected field, so this only matters for paymentMethod === 'etransfer'.
  const [etransferTaxStatus, setEtransferTaxStatus] = useState<'none' | 'separate'>('none');
  const [paymentNotes, setPaymentNotes] = useState('');

  const [cashAmount, setCashAmount] = useState('');
  const [cardAmount, setCardAmount] = useState('');
  const [etransferAmount, setEtransferAmount] = useState('');
  const [taxCollected, setTaxCollected] = useState('');
  // Deposit / layaway: amount collected now when the customer isn't paying in
  // full. Blank/0 = paid in full (unchanged behaviour).
  const [deposit, setDeposit] = useState('');

  // ---- cart auto-save / restore (domain/checkoutPersistence.ts) ----
  //
  // Leaving Quick Sale to look something up used to lose the whole
  // in-progress cart (the view unmounts, this hook's state goes with it), so
  // staff either lost work or were blocked by the old "unsaved changes"
  // navigate-away prompt. Instead the cart is auto-saved (debounced) to
  // sessionStorage under a key scoped to this exact workspace+user, and
  // restored — re-validated against live inventory first — the next time
  // Quick Sale mounts in the same tab.
  const persistKey = persist ? checkoutStorageKey(persist.workspaceId, persist.userId) : null;
  // Message for what got dropped on restore (e.g. "1 item is no longer
  // available…") — null when nothing needs saying, including the common case
  // of a clean restore with no drops (this is meant to be quiet, not a
  // "welcome back" banner every time).
  const [restoreNotice, setRestoreNotice] = useState<string | null>(null);
  // Only ever attempt a restore once per mount. Starts pre-satisfied when
  // there's no persistKey (nothing to restore, e.g. an unauthenticated
  // preview) so the save effect below isn't blocked forever.
  const restoredRef = useRef(!persistKey);
  // Read fresh inside the restore effect without adding `inventory` (which
  // changes on every Firestore update) to its dependency array — this must
  // run exactly once, using whatever inventory data is available at that
  // moment, not re-run every time inventory changes.
  const inventoryRef = useRef(inventory);
  useEffect(() => { inventoryRef.current = inventory; }, [inventory]);

  useEffect(() => {
    if (!persistKey || restoredRef.current) return;
    restoredRef.current = true;
    const saved = loadCheckoutState(persistKey, Date.now());
    if (!saved) return;
    const { cart: revalidated, droppedNames } = revalidateRestoredCart(saved.cart, inventoryRef.current);
    if (revalidated.length === 0) {
      // Nothing survived re-validation — restoring an empty cart (plus
      // whatever customer/payment fields happened to be filled in) would be
      // more confusing than just starting fresh, so drop the save entirely
      // rather than half-restoring it.
      clearCheckoutState(persistKey);
      return;
    }
    // Functional, and merged rather than assigned: a repair prefill may
    // already have seeded a line into this same commit (see
    // seededPrefillRef above). With nothing seeded this is exactly
    // `setCart(revalidated)`.
    setCart(prev => mergeSeededWithRestored(prev, revalidated));
    // THE FIELDS THE SEED OWNS are not overwritten when one ran this mount:
    // the repair's own customer and its linked id, and the deposit note the
    // seed wrote. The rest of the saved state restores as it always has —
    // this is the smallest set that stops the save contradicting the repair
    // the person just asked to check out.
    const seeded = seededPrefillRef.current;
    if (!seeded) {
      setCustomerName(saved.customerName);
      setCustomerPhone(saved.customerPhone);
      setCustomerEmail(saved.customerEmail);
      setSelectedCustomerId(saved.selectedCustomerId);
      setLinkedRepairId(saved.linkedRepairId);
    }
    setCustomerNotes(saved.customerNotes);
    setPaymentMethod(saved.paymentMethod);
    setCashTaxStatus(saved.cashTaxStatus);
    setEtransferTaxStatus(saved.etransferTaxStatus);
    if (!seeded) setPaymentNotes(saved.paymentNotes);
    setCashAmount(saved.cashAmount);
    setCardAmount(saved.cardAmount);
    setEtransferAmount(saved.etransferAmount);
    setTaxCollected(saved.taxCollected);
    setDeposit(saved.deposit);
    setPlatformName(saved.platformName);
    setPlatformFeePercent(saved.platformFeePercent);
    setShippingCost(saved.shippingCost || '');
    // soldDate is deliberately NOT restored — it stays today's date (its
    // useState initializer above), never a previously chosen/backdated value.
    if (droppedNames.length > 0) setRestoreNotice(describeDroppedLines(droppedNames));
    // Intentionally run once per mount only — see restoredRef above.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [persistKey]);

  // Debounced auto-save: fires ~400ms after the last change to any persisted
  // field, so typing in the customer name box doesn't hit sessionStorage on
  // every keystroke. Waits for the restore attempt to finish first so the
  // very first render (cart still []) can never stomp a not-yet-read saved
  // blob. An empty cart clears the saved state instead of writing one —
  // nothing "in progress" to resume once the cart's been emptied out.
  //
  // `confirmed` is in the guard AND the dependency array specifically to
  // close a race with handleCheckoutInner's explicit clearCheckoutState
  // call: without it, a debounce timer already armed by an edit made just
  // before "Complete Sale" was clicked could still fire AFTER that explicit
  // clear and silently re-persist the just-completed (and therefore
  // never-restorable) cart. Adding `confirmed` here means the moment
  // handleCheckoutInner sets it, this effect re-runs — its cleanup cancels
  // any pending timer, and the new run sees confirmed=true and skips
  // scheduling another one.
  useEffect(() => {
    if (!persistKey || !restoredRef.current || confirmed) return;
    const t = setTimeout(() => {
      if (cart.length === 0) { clearCheckoutState(persistKey); return; }
      const state: PersistedCheckoutState = {
        savedAt: Date.now(), cart,
        customerName, customerPhone, customerEmail, customerNotes, selectedCustomerId, linkedRepairId,
        paymentMethod, cashTaxStatus, etransferTaxStatus, paymentNotes,
        cashAmount, cardAmount, etransferAmount, taxCollected, deposit,
        platformName, platformFeePercent, shippingCost,
      };
      saveCheckoutState(persistKey, state);
    }, 400);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    persistKey, confirmed, cart, customerName, customerPhone, customerEmail, customerNotes, selectedCustomerId, linkedRepairId,
    paymentMethod, cashTaxStatus, etransferTaxStatus, paymentNotes,
    cashAmount, cardAmount, etransferAmount, taxCollected, deposit,
    platformName, platformFeePercent, shippingCost,
  ]);

  // Re-entrancy guard for handleCheckout (see below) — a ref because state
  // updates are async and a rapid double-invocation can slip between renders;
  // isSubmitting (state) exists only so the UI can disable the button/show a
  // "Processing…" label. The ref is the actual protection.
  const isSubmittingRef = useRef(false);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const [scan, setScan] = useState('');
  const [scanMsg, setScanMsg] = useState<string | null>(null);
  const scanRef = useRef<HTMLInputElement>(null);
  const [lastTx, setLastTx] = useState<SalesTransaction | null>(null);
  const [showTx, setShowTx] = useState(false);
  const [labelItem, setLabelItem] = useState<InventoryItem | null>(null);

  const emptyCustom = () => ({ name: '', category: 'accessory' as CustomCategory, deviceType: 'Phone' as DeviceType, quantity: '1', unitPrice: '', costEstimate: '', taxable: true, notes: '', imei: '', addToInventory: false });
  const [showCustom, setShowCustom] = useState(false);
  const [custom, setCustom] = useState(emptyCustom());

  const taxRate = getPOSSettings().taxRate;
  const feePercent = parseFloat(platformFeePercent) || 0;

  // A reserved device is spoken for on an open layaway — treat it as unavailable
  // for another sale, same as a fully sold one.
  const soldIds = new Set(inventory.filter(i => kindOf(i) === 'device' && (i.soldDate || i.deviceStatus === 'sold' || i.deviceStatus === 'reserved')).map(i => i.id));
  const inCart = new Set(cart.map(l => l.inventoryId));

  const previousPurchases = useMemo(() => {
    const n = customerName.trim().toLowerCase();
    const p = customerPhone.trim();
    if (!n && !p) return [];
    return inventory.filter(i =>
      (i.soldDate || i.deviceStatus === 'sold') &&
      ((n && (i.customerName || i.soldTo || '').toLowerCase() === n) ||
       (p && (i.customerPhone || '') === p))
    );
  }, [inventory, customerName, customerPhone]);

  const availableDevices = inventory.filter(i =>
    kindOf(i) === 'device' && !soldIds.has(i.id) && !inCart.has(i.id) &&
    ((i.item || '').toLowerCase().includes(search.toLowerCase()) ||
     (i.sku || '').toLowerCase().includes(search.toLowerCase()) ||
     (i.imei || '').toLowerCase().includes(search.toLowerCase()))
  );
  const availableAccessories = inventory.filter(i =>
    kindOf(i) === 'accessory' && (i.quantity ?? 0) > 0 && !inCart.has(i.id) &&
    ((i.item || '').toLowerCase().includes(search.toLowerCase()) ||
     (i.sku || '').toLowerCase().includes(search.toLowerCase()) ||
     (i.manufacturerBarcode || '').toLowerCase().includes(search.toLowerCase()))
  );

  // ---- math ----
  const lineSubtotal = (l: CartLine) => {
    const v = l.quantity * l.unitPrice - l.discount;
    return l.isCustom ? v : Math.max(0, v);
  };
  const linePurchase = (l: CartLine) => l.quantity * l.purchaseCost;
  const lineRepair = (l: CartLine) => l.quantity * l.repairCost;

  const subtotal = cart.reduce((s, l) => s + lineSubtotal(l), 0);
  const discountTotal = cart.reduce((s, l) => s + (l.discount || 0), 0);
  const purchaseCostTotal = cart.reduce((s, l) => s + linePurchase(l), 0);
  const repairCostTotal = cart.reduce((s, l) => s + lineRepair(l), 0);
  const totalCost = purchaseCostTotal + repairCostTotal;
  const taxableBase = cart.filter(l => l.taxable).reduce((s, l) => s + lineSubtotal(l), 0);
  const taxApplies = taxAppliesForSale(paymentMethod, cashTaxStatus, etransferTaxStatus);
  // MIXED SALES. The tax is now DERIVED like every other payment method
  // (domain/pos.ts's mixedSaleTax) instead of being a number the cashier
  // had to work out by hand: with "no tax on cash" selected, the cash is
  // treated as a tax-free payment toward the goods and whatever it
  // doesn't cover is taxed.
  //
  // The "Tax collected" box stays as an EXPLICIT OVERRIDE for a split
  // the model doesn't describe — but only when something is actually
  // typed in it. Blank no longer silently means "$0 tax on a mixed
  // sale", which is what it used to mean and is almost never what the
  // shop intends.
  const mixedTaxOverride = taxCollected.trim() !== '';
  /**
   * Whether the per-line Taxable boxes are doing anything on THIS sale, and
   * why not when they are not (domain/pos.ts). Computed once here so the cart
   * line, the custom-item form and the mobile checkout cannot disagree about
   * it — and recomputed as the payment method changes under the user, which
   * at the counter it routinely does.
   */
  const taxableControl = taxableControlState({ paymentMethod, cashTaxStatus, etransferTaxStatus, mixedTaxOverride });
  const derivedMixedTax = mixedSaleTax({
    taxableBase, cashAmount: parseFloat(cashAmount) || 0, taxRate, cashTaxed: cashTaxStatus !== 'none',
  });
  const tax = paymentMethod === 'mixed'
    ? (mixedTaxOverride ? (parseFloat(taxCollected) || 0) : derivedMixedTax)
    : (taxApplies ? taxableBase * taxRate / 100 : 0);
  const platformFee = subtotal * feePercent / 100;
  // Shipping is a COST, exactly like the platform fee: it comes out of
  // profit and NOTHING else. `totalPaid` below is deliberately
  // `subtotal + tax` still — untouched by shipping — so the recorded
  // sale price and the tax charged are unaffected. Absorbing shipping by
  // discounting the price instead would understate both.
  const shippingAmount = Math.max(0, parseFloat(shippingCost) || 0);
  const totalPaid = subtotal + tax;
  const netProfit = subtotal - totalCost - platformFee - shippingAmount;

  // ---- deposit / layaway ----
  // If the customer leaves a deposit that's less than the grand total, the sale
  // is a layaway: we record what's still owed rather than treating it as fully
  // settled. Blank/0 (or a deposit >= total) means paid in full.
  const depositAmount = parseFloat(deposit) || 0;
  const balanceOwing = salesBalanceOwing(totalPaid, depositAmount);
  const isLayaway = balanceOwing > 0;

  // Mixed-payment safeguard: cash + card + e-transfer must sum to what's
  // actually being collected right now — the deposit for a layaway, the full
  // total otherwise (same split domain/pos.ts's cashCollectedOnSale later
  // reads off cashAmount) — or the drawer's expected cash silently drifts
  // from a typo. Blocks checkout until the amounts actually add up.
  const collectedNow = isLayaway ? depositAmount : totalPaid;
  const mixedPaymentTotal = (parseFloat(cashAmount) || 0) + (parseFloat(cardAmount) || 0) + (parseFloat(etransferAmount) || 0);
  const mixedPaymentMismatch = paymentMethod === 'mixed' && computeMixedPaymentMismatch(
    { cash: parseFloat(cashAmount) || 0, card: parseFloat(cardAmount) || 0, etransfer: parseFloat(etransferAmount) || 0 },
    collectedNow,
  );

  // Customer name is optional — a blank name checks out as a "Walk-in".
  const effectiveName = customerName.trim() || 'Walk-in';

  // $0 device safeguard: flag device lines priced at $0 and block checkout until
  // the seller ticks the override (guards against selling a device whose sale
  // price was never set).
  const isZeroPricedDevice = (l: CartLine) => isZeroPricedLine(l);
  const hasZeroPricedDevice = cartHasZeroPricedDevice(cart);
  const blockedByZeroPrice = hasZeroPricedDevice && !allowZeroPrice;

  // Listed-elsewhere safeguard: any device line flagged as also listed on an
  // external platform (domain/listing.ts) blocks checkout until acknowledged —
  // guards against selling something that's actually already sold there.
  const hasListedElsewhereDevice = hasListedElsewhere(cart.filter(l => l.kind === 'device'));
  const blockedByListedElsewhere = hasListedElsewhereDevice && !allowListedElsewhereSale;

  // Open-repair safeguard: a device whose ticket is still open is physically on
  // the bench (often in pieces). It stays searchable and addable — an as-is sale
  // is legitimate — but checkout is gated on an explicit acknowledgement naming
  // the ticket, so it can never be sold silently.
  const openRepairLines = cart.filter(l => l.kind === 'device' && !!l.openRepairNumber);
  const hasOpenRepairDevice = openRepairLines.length > 0;
  const blockedByOpenRepair = hasOpenRepairDevice && !allowOpenRepairSale;

  /**
   * OUT-ON-OFFER safeguard (domain/offers.ts). THIS IS WHERE THE DOUBLE-SELL
   * ACTUALLY HAPPENS, so this is where it is caught.
   *
   * A device quoted to a wholesale buyer is neither sold nor reserved — the
   * buyer has not agreed to anything — so nothing about the device changed and
   * nothing here blocks the sale. Selling it over the counter is legitimate: a
   * customer with cash beats a wholesaler who is still thinking about it. What
   * is not legitimate is doing it UNKNOWINGLY and finding out when the buyer
   * says yes. So checkout is gated on an acknowledgement that NAMES THE
   * BUYERS, exactly as the open-repair gate names the ticket, and then it goes
   * through.
   *
   * The count is the point: two buyers quoted the same phone is normal, and
   * "out on 2 open offers (Rashid, Mo)" is what somebody at the till needs
   * told. `commitmentExcept` discounts the offer this cart was seeded from.
   */
  const offerCommitments = useMemo(() => committedCounts(offers, inventory), [offers, inventory]);
  const offeredLines = cart
    .filter(l => l.kind === 'device' && !!l.inventoryId)
    .map(l => ({ line: l, commitment: commitmentExcept(offerCommitments, l.inventoryId, l.fromOfferId) }))
    .filter((x): x is { line: CartLine; commitment: NonNullable<ReturnType<typeof commitmentExcept>> } => !!x.commitment)
    .map(x => ({ ...x, warning: commitmentWarning(x.commitment) }));
  const hasOfferedDevice = offeredLines.length > 0;
  const blockedByOffered = hasOfferedDevice && !allowOfferedSale;

  /**
   * THE DEVICE IS AT THE OTHER SHOP (multi-store stage 6).
   *
   * Mississauga could always sell a phone sitting in Brampton, and still can:
   * blocking it would break a genuine case — the handset is mid-transfer, or
   * the customer is collecting at the other counter — and a refusal at the
   * till turns a sale into a lost sale. So this is the same
   * acknowledge-don't-block gate as the three above, and it NAMES THE SHOP,
   * exactly as the open-repair gate names the ticket and the offer gate names
   * the buyers. "Sell anyway" and it goes through.
   *
   * LIVE, NOT A SNAPSHOT, unlike `listedPlatforms` and `openRepairNumber`: a
   * cart can sit in sessionStorage across a navigation while the device it
   * holds is received at this store, and a snapshot would go on warning about
   * a phone now on the shelf in front of them. Read off `inventory` the same
   * way `offerCommitments` is, and for the same reason.
   *
   * Silent in a single-store workspace: with no second shop there is nothing
   * to be at, and `activeLocationId` is '' anyway.
   */
  const storeDefaultId = useMemo(() => defaultLocation(locations)?.id || '', [locations]);
  const multiStore = useMemo(
    () => activeLocations(locations).length > 1 && !!activeLocationId,
    [locations, activeLocationId],
  );
  const otherStoreLines = useMemo(() => {
    if (!multiStore) return [];
    return cart
      .filter(l => l.kind === 'device' && !!l.inventoryId)
      .map(l => ({ line: l, item: inventory.find(i => i.id === l.inventoryId) }))
      .filter((x): x is { line: CartLine; item: InventoryItem } => !!x.item)
      .filter(x => recordStore(x.item, storeDefaultId) !== activeLocationId)
      .map(x => ({ line: x.line, storeName: locationName(locations, recordStore(x.item, storeDefaultId)) }));
  }, [cart, inventory, multiStore, storeDefaultId, activeLocationId, locations]);
  const hasOtherStoreDevice = otherStoreLines.length > 0;
  const blockedByOtherStore = hasOtherStoreDevice && !allowOtherStoreSale;

  // FLOOR PRICE (domain/priceFloor.ts). Staff cannot see cost, so nothing tells
  // them a device is going out below what the shop paid for it.
  //
  // IT WARNS, IT DOES NOT BLOCK. A manager PIN gate was tried and removed: the
  // owner wants the sale to go through, and the gate could not work anyway —
  // it verified the approver's PIN client-side out of workspaceUsers, which
  // firestore.rules does not let an employee's session read, so from the till
  // that actually needed it the approver list was always empty and a
  // below-floor sale could never be completed at all.
  //
  // The warning names no figure for somebody without cost access — not the
  // floor, not the cost, not the gap, each of which is the cost
  // back-computable in one subtraction. The owner sees the gap.
  const floorOf = (l: CartLine) => {
    if (l.kind !== 'device' || l.isCustom || !l.inventoryId) return null;
    const item = inventory.find(i => i.id === l.inventoryId);
    return item ? floorFor(item, floorSettings) : null;
  };
  /** The price the customer actually pays for one unit of this line. */
  const unitPriceOf = (l: CartLine) => lineSubtotal(l) / Math.max(1, l.quantity);
  const belowFloorLines = cart.filter(l => {
    const floor = floorOf(l);
    // Checked AFTER the discount — a floor checked against the pre-discount
    // price would be no floor at all.
    return !!floor && isBelowFloor(unitPriceOf(l), floor);
  });
  const hasBelowFloorLine = belowFloorLines.length > 0;

  /** Per-line: is this one under its floor? */
  const isBelowFloorLine = (l: CartLine) => belowFloorLines.some(x => x.key === l.key);
  /** Owner-facing: this device has no recorded cost, so there is nothing to check. */
  const hasNoCostRecorded = (l: CartLine) => floorOf(l)?.reason === 'no_cost';
  /**
   * How far under the floor, in dollars. OWNER-FACING ONLY — the caller must
   * gate this on cost visibility, because the gap plus the price IS the floor,
   * and the floor plus the margin setting IS the cost.
   */
  const belowFloorGap = (l: CartLine): number | null => {
    const floor = floorOf(l);
    return floor?.price != null ? Math.round((floor.price - unitPriceOf(l)) * 100) / 100 : null;
  };

  /** The device's target price, the number staff are supposed to aim for. */
  const targetPriceOf = (l: CartLine): number | null => {
    if (l.kind !== 'device' || l.isCustom || !l.inventoryId) return null;
    const t = inventory.find(i => i.id === l.inventoryId)?.targetSalePrice || 0;
    return t > 0 ? t : null;
  };

  // ---- mutations ----
  // The device cart line, built once so the picker and the PC-order seed below
  // cannot drift apart in what they put in the cart.
  const deviceLine = (i: InventoryItem, fromOfferId?: string): CartLine => ({
    key: uid(), inventoryId: i.id, kind: 'device', name: getDeviceDisplayName(i),
    ...(fromOfferId ? { fromOfferId } : {}),
    code: i.sku || i.imei, quantity: 1, maxQty: 1, deviceType: i.deviceType,
    unitPrice: i.targetSalePrice || 0, purchaseCost: i.purchaseCost, repairCost: i.repairCost || 0,
    taxable: true, discount: 0, listedPlatforms: i.listedPlatforms,
    openRepairNumber: openRepairFor(i.id, repairs)?.repairNumber,
  });
  const addDevice = (i: InventoryItem) => {
    setCart(c => [...c, deviceLine(i)]);
    setPicker(null); setSearch('');
  };
  // Seed the cart with one named inventory device (a customer PC order's
  // reserved build). Declared here rather than beside the other prefill effects
  // so it goes through addDevice, the same path the picker uses — the deposit
  // that follows is then an ordinary layaway on an ordinary device line.
  useEffect(() => {
    if (!initialInventoryId) return;
    const item = inventory.find(i => i.id === initialInventoryId);
    // NOT the same race as the repair prefill: this effect is declared AFTER
    // the restore, and it APPENDS functionally, so nothing of its is ever
    // stomped. Its duplicate guard did have a quieter version of the same
    // problem — it read the render-time `cart`, which on mount is still `[]`
    // even though the restore has just queued a cart containing this very
    // device, so a restored PC-order line could be added a second time. Done
    // inside the updater it sees the real value.
    if (item) {
      setCart(prev => prev.some(l => l.inventoryId === item.id) ? prev : prev.concat(deviceLine(item)));
      setPicker(null); setSearch('');
    }
    onConsumeInitialInventory?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialInventoryId]);

  /**
   * SEED THE CART WITH A WHOLE BATCH — the wholesale lot sent over from
   * Inventory's bulk actions (domain/sellBatch.ts decided which ids these are).
   *
   * Deliberately the same shape as the single-device effect above, for the same
   * reasons, and declared after it so the ordering is explicit rather than
   * incidental:
   *   • AFTER the restore, so a restored cart is never stomped;
   *   • APPENDS FUNCTIONALLY, so it cannot lose a line queued beside it;
   *   • the DUPLICATE GUARD IS INSIDE THE UPDATER, because on mount the
   *     render-time `cart` is still `[]` even when the restore has just queued
   *     a cart containing these very devices — read from outside, a restored
   *     lot would be added a second time, at full price, thirty lines over.
   *
   * It also guards WITHIN the batch: the same device reached by two different
   * identifiers in the paste is one line, not two.
   *
   * It does NOT touch pricing, warranty stamping or layaway. Each line is
   * `deviceLine(item)` — the identical line the picker builds — so the lot is
   * thirty ordinary device lines and everything downstream treats them as such.
   */
  useEffect(() => {
    if (!initialInventoryIds || initialInventoryIds.length === 0) return;
    const items = initialInventoryIds
      .map(id => inventory.find(i => i.id === id))
      .filter((i): i is InventoryItem => !!i);
    if (items.length > 0) {
      setCart(prev => {
        const have = new Set(prev.map(l => l.inventoryId));
        const add: CartLine[] = [];
        for (const item of items) {
          if (have.has(item.id)) continue;
          have.add(item.id);
          add.push(deviceLine(item, initialOfferId));
        }
        return add.length ? prev.concat(add) : prev;
      });
      setPicker(null); setSearch('');
    }
    onConsumeInitialInventoryBatch?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialInventoryIds]);

  const addAccessory = (i: InventoryItem) => {
    setCart(c => [...c, {
      key: uid(), inventoryId: i.id, kind: 'accessory', name: i.item,
      code: i.sku || i.manufacturerBarcode || '', quantity: 1, maxQty: i.quantity ?? 1,
      unitPrice: i.sellingPrice || 0, purchaseCost: i.costPerUnit || 0, repairCost: 0,
      taxable: true, discount: 0,
    }]);
    setPicker(null); setSearch('');
  };
  const updateLine = (key: string, patch: Partial<CartLine>) =>
    setCart(c => c.map(l => l.key === key ? { ...l, ...patch } : l));
  const removeLine = (key: string) => setCart(c => c.filter(l => l.key !== key));
  const num = (v: string) => parseFloat(v) || 0;

  const addCustomItem = () => {
    if (!custom.name.trim()) return;
    setCart(c => [...c, {
      key: uid(), inventoryId: '', kind: custom.category === 'device' ? 'device' : 'accessory',
      name: custom.name.trim(), code: custom.imei.trim(),
      quantity: Math.max(1, Math.round(num(custom.quantity)) || 1), maxQty: 9999,
      unitPrice: num(custom.unitPrice), purchaseCost: num(custom.costEstimate), repairCost: 0,
      taxable: custom.taxable, discount: 0,
      isCustom: true, category: custom.category,
      deviceType: custom.category === 'device' ? custom.deviceType : undefined,
      imei: custom.imei.trim() || undefined,
      notes: custom.notes.trim() || undefined, addToInventory: custom.addToInventory,
    }]);
    setCustom(emptyCustom());
    setShowCustom(false);
  };

  // Add an accessory (merging into an existing line) or a device from the typed
  // pick-list. Clears the search box + any "not found" message.
  const addScanResult = (i: InventoryItem) => {
    if (kindOf(i) === 'accessory') {
      const line = cart.find(l => l.inventoryId === i.id);
      if (line) updateLine(line.key, { quantity: Math.min(line.maxQty, line.quantity + 1) });
      else addAccessory(i);
    } else {
      addDevice(i);
    }
    setScan(''); setScanMsg(null);
  };

  // Typed-search fallback pick-list: substring matches when the value isn't an
  // exact scan. Bounded and reactive to the current input.
  const scanResults = searchCheckoutInventory(inventory, scan, {
    excludeIds: new Set<string>([...soldIds, ...inCart]),
    limit: 6,
  });

  // Checkout-eligible repairs: retail tickets that are still open (not
  // completed/cancelled/picked-up) and not already checked out via a sale — the
  // same set the ticket's Check Out button acts on. A repair already added to
  // this cart is excluded so it can't be added twice.
  const eligibleRepairs = useMemo(
    () => repairs.filter(r => r.type === 'retail' && isRepairOpen(r) && !r.salesTransactionId && r.id !== linkedRepairId),
    [repairs, linkedRepairId],
  );
  // Typed-search matches among those repairs (by repair #, customer, phone,
  // IMEI/serial, model, issue) — surfaced in the same pick-list as inventory.
  const repairMatches = scan.trim() ? eligibleRepairs.filter(r => matchesRepair(r, scan)).slice(0, 6) : [];

  // Add a ready repair to the cart (from the Quick Sale search) — same pre-fill
  // as the ticket's Check Out: a service line at the repair price (cost = parts)
  // plus the customer. Appends to the current cart rather than replacing it.
  const addRepair = (r: Repair) => {
    seedRepairPrefill(repairSalePrefill(r), false);
    setScan(''); setScanMsg(null);
  };

  const handleScan = (raw: string) => {
    const v = raw.trim();
    if (!v) return;
    // Identifiers compared with spaces, dashes and other separators stripped on
    // BOTH sides (domain/identifierSearch.ts) — a lowercase string equality
    // missed every device whose IMEI was typed in the grouped form printed on
    // the box, which is how most of them were entered.
    const eq = (a?: string) => sameIdentifier(a, v);

    // Fast path: an exact SKU/IMEI/barcode match adds instantly (real scans).
    const device = inventory.find(i => kindOf(i) === 'device' && !soldIds.has(i.id) && !inCart.has(i.id) && (eq(i.sku) || eq(i.imei)));
    if (device) { addDevice(device); setScan(''); setScanMsg(null); return; }

    const acc = inventory.find(i => kindOf(i) === 'accessory' && (i.quantity ?? 0) > 0 && (eq(i.sku) || eq(i.manufacturerBarcode)));
    if (acc) {
      const line = cart.find(l => l.inventoryId === acc.id);
      if (line) updateLine(line.key, { quantity: Math.min(line.maxQty, line.quantity + 1) });
      else addAccessory(acc);
      setScan(''); setScanMsg(null); return;
    }

    // Exact repair match (repair number or device IMEI/serial) adds it instantly.
    const rep = eligibleRepairs.find(r => matchesRepairIdentifier(r, v));
    if (rep) { addRepair(rep); return; }

    // No exact match: leave the pick-list of substring matches visible (don't
    // auto-add — several items may match). Only warn when there's nothing at all.
    if (scanResults.length === 0 && repairMatches.length === 0) { setScanMsg(`No item found for "${v}"`); setScan(''); }
    else setScanMsg(null);
  };

  // ---- checkout ----
  //
  // handleCheckout writes the whole sale — transaction, device sold-marking,
  // accessory stock decrement, cash-drawer effect, repair linking — with no
  // re-entrancy guard of its own to rely on. A second call while the first is
  // still in flight (an awaited custom-device SKU generation, or just two
  // click events landing before the button disables) would run all of that
  // twice: two SalesTransactions for one real sale, cash counted twice in the
  // drawer, accessory stock double-decremented. isSubmittingRef is set here
  // as the very first thing — before the validity checks even — and checked
  // first, so a second call while the first is mid-flight is a no-op rather
  // than a second full write. It's a ref (not just isSubmitting state)
  // specifically because state updates are async: a synchronous double-
  // invocation in the same tick would slip between renders and see the same
  // stale state twice.
  const handleCheckout = async () => {
    if (isSubmittingRef.current) return;
    if (cart.length === 0 || blockedByZeroPrice || blockedByListedElsewhere || blockedByOpenRepair || blockedByOffered || blockedByOtherStore || mixedPaymentMismatch) return;
    isSubmittingRef.current = true;
    setIsSubmitting(true);
    try {
      await handleCheckoutInner();
    } finally {
      isSubmittingRef.current = false;
      setIsSubmitting(false);
    }
  };

  const handleCheckoutInner = async () => {
    const transactionId = uid();
    const soldRows: InventoryItem[] = [];
    const accessoryQtys: Record<string, number> = {};
    const newInventoryItems: InventoryItem[] = [];
    const delistReminders: DelistReminder[] = [];

    for (const l of cart) {
      const saleShare = lineSubtotal(l);
      // Both whole-sale costs are split across lines by the SAME
      // function (domain/pos.ts's costShareForLine), so a multi-line
      // cart can never apportion shipping differently from the fee.
      const feeShare = costShareForLine(platformFee, saleShare, subtotal);
      const shippingShare = costShareForLine(shippingAmount, saleShare, subtotal);
      const taxShare = l.taxable && taxableBase > 0 ? tax * (saleShare / taxableBase) : 0;
      const common = {
        transactionId, soldDate, soldTo: effectiveName,
        customerName: effectiveName, customerPhone, customerEmail, customerNotes,
        paymentMethod, taxCollected: taxShare,
        // Also stored for a MIXED sale now — "the cash half was taken
        // untaxed" is a real fact about the sale, and dropping it left
        // the record unable to explain its own tax figure.
        cashTaxStatus: (paymentMethod === 'cash' || paymentMethod === 'mixed') ? cashTaxStatus : undefined,
        etransferTaxStatus: paymentMethod === 'etransfer' ? etransferTaxStatus : undefined,
        paymentNotes: paymentNotes || undefined,
        platformName, platformFeePercent: feePercent, platformFees: feeShare,
        // Per-device margin has to reflect it: this line's share lands on
        // the inventory row, alongside its share of the platform fee.
        shippingCost: shippingShare,
      };

      if (l.isCustom) {
        if (l.addToInventory && (l.category === 'device' || l.category === 'accessory')) {
          if (l.category === 'device') {
            const deviceType = l.deviceType || 'Other';
            // Give it a real SKU via the same allocator normal device intake uses
            // (not a blank one). Falls back to '' only if no generator is wired,
            // in which case the app fills it in on save.
            const sku = onGenerateSku ? await onGenerateSku(deviceType) : '';
            newInventoryItems.push({
              id: uid(), kind: 'device', sku, date: soldDate, item: l.name, imei: l.imei || '',
              boughtFrom: 'Custom sale', purchaseCost: l.purchaseCost, repairCost: 0,
              deviceType, condition: 'Good',
              salePrice: saleShare, notes: l.notes || 'Added from custom sale', ...common,
              // Layaway: hold the device (no sale date) until the balance is paid.
              deviceStatus: isLayaway ? 'reserved' : 'sold',
              soldDate: isLayaway ? '' : soldDate,
            } as InventoryItem);
          } else {
            newInventoryItems.push({
              id: uid(), kind: 'accessory', sku: '', date: soldDate, item: l.name, imei: '',
              boughtFrom: 'Custom sale', purchaseCost: 0, repairCost: 0, soldDate: '', soldTo: '', salePrice: 0,
              category: 'Custom', quantity: 0, costPerUnit: l.purchaseCost, sellingPrice: l.unitPrice,
              lowStockThreshold: 3, notes: l.notes || 'Added from custom sale',
            } as InventoryItem);
          }
        }
        continue;
      }

      if (l.kind === 'accessory') {
        accessoryQtys[l.inventoryId] = (accessoryQtys[l.inventoryId] || 0) + l.quantity;
      } else {
        const existing = inventory.find(i => i.id === l.inventoryId);
        // Layaway: mark the device reserved and leave its sale date empty so it
        // isn't recognized as a completed sale until the balance is paid — the
        // device isn't actually sold yet, so its listed-elsewhere flag (if any)
        // stays untouched until the balance is paid off and it really sells.
        const soldNow = !isLayaway && (existing?.listedPlatforms?.length || 0) > 0;
        if (soldNow) delistReminders.push({ name: existing!.item || existing!.sku || l.name, platforms: existing!.listedPlatforms! });
        if (existing) soldRows.push({
          ...existing, ...common, salePrice: saleShare,
          deviceStatus: isLayaway ? 'reserved' : 'sold',
          soldDate: isLayaway ? '' : soldDate,
          // Sold in-store: no longer listed anywhere, clear the flag (see
          // domain/listing.ts). The delist reminder captured above is what
          // surfaces the platforms it needs manually taking down from.
          listedPlatforms: soldNow ? [] : existing.listedPlatforms,
        });
      }
    }

    const customer: Customer | undefined = customerName.trim()
      ? { id: (selectedCustomerId || customerPhone.trim() || customerName.trim().toLowerCase().replace(/\s+/g, '-')), name: customerName.trim(), phone: customerPhone.trim(), email: customerEmail.trim() || undefined, notes: customerNotes.trim() || undefined }
      : undefined;

    const transaction: SalesTransaction = {
      id: transactionId, date: soldDate, createdAt: Date.now(),
      customerId: customer?.id, customerName: effectiveName, customerPhone: customerPhone || undefined, customerEmail: customerEmail || undefined,
      paymentMethod,
      cashAmount: paymentMethod === 'mixed' ? (parseFloat(cashAmount) || 0) : undefined,
      cardAmount: paymentMethod === 'mixed' ? (parseFloat(cardAmount) || 0) : undefined,
      etransferAmount: paymentMethod === 'mixed' ? (parseFloat(etransferAmount) || 0) : undefined,
      platformName,
      subtotal, tax, platformFee,
      shippingCost: shippingAmount || undefined,
      purchaseCost: purchaseCostTotal, repairCost: repairCostTotal,
      totalCost, totalPaid, netProfit,
      deposit: isLayaway ? depositAmount : undefined,
      balanceOwing: isLayaway ? balanceOwing : undefined,
      // WARRANTY, stamped per line from the workspace setting and whatever the
      // seller overrode in the cart (domain/warranty.ts). A device sold today
      // is covered from today; a CUSTOMER PC ORDER is marked to start at
      // pickup instead, so the ninety days begins when they collect it.
      lines: stampWarranty(cart.map(l => {
        // BELOW-MINIMUM lines are stamped with the floor and the cost AS THEY
        // WERE at the moment of sale. Both depend on settings and on the
        // device's recorded cost, and both can change afterwards — a figure
        // recomputed next week would quietly restate history, so the review
        // list reads this stamp rather than recalculating.
        const floor = floorOf(l);
        const stamp = floor ? belowFloorStamp(unitPriceOf(l), floor) : null;
        return {
          inventoryId: l.inventoryId, kind: l.kind, name: l.name, sku: l.code, quantity: l.quantity, unitPrice: l.unitPrice,
          deviceType: l.kind === 'device' ? l.deviceType : undefined,
          // Snapshot (not the just-cleared live value) so a later void/return can restore it.
          listedPlatforms: l.kind === 'device' ? l.listedPlatforms : undefined,
          ...(stamp || {}),
        };
      }),
      {
        soldDateISO: soldDate,
        settings: warrantySettings,
        overrideDays: warrantyOverrides,
        startsAtPickup: Object.fromEntries(
          cart.map((l, i) => [i, !!l.startsWarrantyAtPickup]).filter(([, v]) => v),
        ) as Record<number, boolean>,
      }),
      notes: paymentNotes || undefined,
      repairId: linkedRepairId,
    };

    onComplete({ soldRows, accessoryQtys, transaction, customer, newInventoryItems });
    setLastTx(transaction);
    setDelistReminders(delistReminders);
    setConfirmed(true);
    // A backdated sale must never silently carry its date into the next sale
    // rung up in the same session — reset to today now that this one's done.
    setSoldDate(todayISO());
    // A completed sale must never be restorable — this cart is now history,
    // not "in progress". Clear the persisted save immediately (don't wait for
    // the debounced save effect, which would otherwise re-persist this exact
    // cart moments after it was rung up).
    if (persistKey) clearCheckoutState(persistKey);
    // Opt-in auto-print: only when the tech ticked "Print receipt" at checkout.
    // Prints the just-built transaction (state's lastTx isn't set yet this tick).
    if (printReceiptOnComplete) printReceipt(transaction);
  };

  // Used both after a completed sale ("Sell Another" / "New Sale") and as the
  // explicit mid-sale "Clear cart" action — either way, an empty cart has
  // nothing left to persist, so the saved state is cleared here too (not
  // just left to the debounced save effect to notice the empty cart on its
  // own next tick).
  const reset = () => {
    setCart([]); setLinkedRepairId(undefined); setCustomerName(''); setCustomerPhone(''); setCustomerEmail(''); setCustomerNotes(''); setSelectedCustomerId(undefined);
    setPaymentNotes(''); setPaymentMethod('cash'); setCashTaxStatus('none'); setEtransferTaxStatus('none');
    setCashAmount(''); setCardAmount(''); setEtransferAmount(''); setTaxCollected(''); setDeposit('');
    setPlatformName('None / In-Store'); setPlatformFeePercent('0');
    setLastTx(null); setShowTx(false); setConfirmed(false);
    setCustom(emptyCustom()); setShowCustom(false); setAllowZeroPrice(false);
    setAllowListedElsewhereSale(false); setDelistReminders([]); setRestoreNotice(null);
    if (persistKey) clearCheckoutState(persistKey);
    setTimeout(() => scanRef.current?.focus(), 0);
  };

  // Print the thermal receipt via the shared service (same output as the
  // reprint-from-history action). Defaults to the just-completed sale.
  const printReceipt = (tx: SalesTransaction | null = lastTx) => {
    if (!tx) return;
    printSalesReceipt(tx, { storeName: getStoreProfile().storeName });
  };

  // Print a formal, full-page (8.5×11) invoice suitable for a business/wholesale
  // buyer. Same transaction data as the receipt, but with the real Store Profile
  // header (name, logo, address, contact, business/tax number) pulled from the
  // cached AppSettings.general. The invoice number reuses the transaction id —
  // it's already unique per sale, so no separate invoice counter is introduced.
  const printInvoice = () => {
    if (!lastTx) return;
    const store = getStoreProfile();
    const esc = (v?: string) => (v || '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c] as string));
    const money = (n: number) => `$${(n || 0).toFixed(2)}`;
    const rows = lastTx.lines.map(l => `<tr>
        <td>${esc(l.name)}${l.sku ? `<br/><span class="sub">${esc(l.sku)}</span>` : ''}</td>
        <td class="c">${l.quantity}</td>
        <td class="r">${money(l.unitPrice)}</td>
        <td class="r">${money(l.quantity * l.unitPrice)}</td>
      </tr>`).join('');
    const payParts = lastTx.paymentMethod === 'mixed'
      ? [['Cash', lastTx.cashAmount], ['Card', lastTx.cardAmount], ['E-transfer', lastTx.etransferAmount]].filter(([, v]) => v).map(([k, v]) => `${k}: ${money(Number(v))}`).join(' · ')
      : (PAYMENT_METHOD_LABEL[lastTx.paymentMethod || ''] || lastTx.paymentMethod || '');
    const contact = [store.address, store.phone, store.email, store.website, store.businessNumber && `Business #: ${store.businessNumber}`]
      .filter(Boolean).map(v => `<div>${esc(String(v))}</div>`).join('');
    const win = window.open('', '_blank', 'width=800,height=1000');
    if (!win) return;
    win.document.write(`<html><head><title>Invoice ${esc(lastTx.id)}</title>
      <style>
        *{box-sizing:border-box;} body{font-family:'Inter',system-ui,Arial,sans-serif;color:#111;max-width:8.5in;margin:0 auto;padding:0.6in;font-size:13px;}
        .top{display:flex;justify-content:space-between;align-items:flex-start;gap:24px;border-bottom:2px solid #111;padding-bottom:16px;margin-bottom:20px;}
        .store h1{margin:0 0 4px;font-size:22px;} .store .sub,.store div{color:#555;font-size:11px;line-height:1.5;}
        .logo{max-height:64px;max-width:180px;object-fit:contain;margin-bottom:8px;}
        .inv{text-align:right;} .inv h2{margin:0 0 6px;font-size:26px;letter-spacing:1px;color:#333;}
        .inv .meta{font-size:12px;color:#555;line-height:1.6;}
        .bill{margin-bottom:18px;} .bill .label{font-size:10px;text-transform:uppercase;letter-spacing:1px;color:#888;margin-bottom:2px;}
        .bill .who{font-size:15px;font-weight:700;}
        table{width:100%;border-collapse:collapse;margin-bottom:16px;} th{text-align:left;font-size:10px;text-transform:uppercase;letter-spacing:.5px;color:#666;border-bottom:1px solid #ccc;padding:6px 8px;}
        td{padding:8px;border-bottom:1px solid #eee;vertical-align:top;} td.c{text-align:center;} td.r{text-align:right;} .sub{color:#888;font-size:10px;}
        .totals{width:280px;margin-left:auto;font-size:13px;} .totals .row{display:flex;justify-content:space-between;padding:4px 8px;}
        .totals .grand{border-top:2px solid #111;font-weight:800;font-size:15px;margin-top:4px;padding-top:8px;}
        .totals .owe{color:#b45309;font-weight:800;}
        .pay{margin-top:20px;font-size:12px;color:#555;} .foot{margin-top:36px;text-align:center;color:#888;font-size:11px;border-top:1px solid #eee;padding-top:12px;}
        ${PRINT_PREVIEW_BAR_STYLE}
      </style></head>
      <body>
        ${PRINT_PREVIEW_BAR_HTML}
        <div class="top">
          <div class="store">
            ${store.logoUrl ? `<img class="logo" src="${esc(store.logoUrl)}" alt="${esc(store.storeName)}"/>` : ''}
            <h1>${esc(store.storeName)}</h1>
            ${contact}
          </div>
          <div class="inv">
            <h2>INVOICE</h2>
            <div class="meta">Invoice #: ${esc(lastTx.id)}<br/>Date: ${esc(lastTx.date)}</div>
          </div>
        </div>
        <div class="bill">
          <div class="label">Bill To</div>
          <div class="who">${esc(lastTx.customerName || 'Walk-in')}</div>
          ${lastTx.customerPhone ? `<div class="sub">${esc(lastTx.customerPhone)}</div>` : ''}
          ${lastTx.customerEmail ? `<div class="sub">${esc(lastTx.customerEmail)}</div>` : ''}
        </div>
        <table>
          <thead><tr><th>Item</th><th style="text-align:center">Qty</th><th style="text-align:right">Unit</th><th style="text-align:right">Amount</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
        <div class="totals">
          <div class="row"><span>Subtotal</span><span>${money(lastTx.subtotal)}</span></div>
          <div class="row"><span>Tax</span><span>${money(lastTx.tax)}</span></div>
          ${lastTx.platformFee ? `<div class="row"><span>Platform fee</span><span>-${money(lastTx.platformFee)}</span></div>` : ''}
          ${lastTx.shippingCost ? `<div class="row"><span>Shipping</span><span>-${money(lastTx.shippingCost)}</span></div>` : ''}
          <div class="row grand"><span>Total</span><span>${money(lastTx.totalPaid)}</span></div>
          ${lastTx.balanceOwing ? `<div class="row"><span>Deposit paid</span><span>${money(lastTx.deposit || 0)}</span></div><div class="row owe"><span>Balance owing</span><span>${money(lastTx.balanceOwing)}</span></div>` : ''}
        </div>
        <div class="pay">Payment method: ${esc(payParts)}${lastTx.notes ? ` · ${esc(lastTx.notes)}` : ''}</div>
        <div class="foot">Thank you for your business!${store.website ? ` · ${esc(store.website)}` : ''}</div>
      </body></html>`);
    win.document.close();
  };

  // Email the receipt via a prefilled mailto: link — no backend required, opens
  // the user's own mail client with the customer's captured email pre-addressed.
  // (Limitation: it composes a draft in their client rather than sending
  // server-side; a real transactional-email sender would be a follow-up.)
  const emailReceipt = () => {
    if (!lastTx) return;
    const lines = lastTx.lines.map(l => `- ${l.quantity} x ${l.name} — $${(l.quantity * l.unitPrice).toFixed(2)}`).join('\n');
    const body = [
      `Receipt ${lastTx.id}`,
      lastTx.date,
      '',
      lines,
      '',
      `Subtotal: $${lastTx.subtotal.toFixed(2)}`,
      `Tax: $${lastTx.tax.toFixed(2)}`,
      `Total: $${lastTx.totalPaid.toFixed(2)}`,
      ...(lastTx.balanceOwing ? [`Deposit paid: $${(lastTx.deposit || 0).toFixed(2)}`, `Balance owing: $${lastTx.balanceOwing.toFixed(2)}`] : []),
      '',
      'Thank you for your business!',
      'FlipThatTech',
    ].join('\n');
    const subject = `Your FlipThatTech receipt (${lastTx.date})`;
    const to = encodeURIComponent(lastTx.customerEmail || '');
    window.location.href = `mailto:${to}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
  };

  const soldDeviceRows = cart.filter(l => l.kind === 'device').map(l => inventory.find(i => i.id === l.inventoryId)).filter(Boolean) as InventoryItem[];

  return {
    customers,
    cart, setCart, picker, setPicker, search, setSearch, confirmed, setConfirmed,
    platformName, setPlatformName, platformFeePercent, setPlatformFeePercent,
    shippingCost, setShippingCost,
    soldDate, setSoldDate,
    customerName, setCustomerName, customerPhone, setCustomerPhone, customerEmail, setCustomerEmail,
    customerNotes, setCustomerNotes, selectedCustomerId, setSelectedCustomerId,
    paymentMethod, setPaymentMethod, cashTaxStatus, setCashTaxStatus, etransferTaxStatus, setEtransferTaxStatus, paymentNotes, setPaymentNotes,
    cashAmount, setCashAmount, cardAmount, setCardAmount, etransferAmount, setEtransferAmount, taxCollected, setTaxCollected,
    deposit, setDeposit, depositAmount, balanceOwing, isLayaway, effectiveName,
    mixedPaymentTotal, mixedPaymentMismatch, derivedMixedTax, mixedTaxOverride, taxableControl,
    /**
     * WHY THE TAX LINE READS WHAT IT READS — "no tax on this cash sale" is a
     * different fact from "nothing in the cart is taxable", and both used to
     * print the same bare "(none)". Shared by both checkouts.
     */
    taxSummary: taxSummaryLabel({ paymentMethod, cashTaxStatus, etransferTaxStatus, taxRate, taxableBase }),
    restoreNotice, setRestoreNotice,
    scan, setScan, scanMsg, setScanMsg, scanRef, lastTx, showTx, setShowTx, labelItem, setLabelItem,
    emptyCustom, showCustom, setShowCustom, custom, setCustom,
    taxRate, feePercent, previousPurchases, availableDevices, availableAccessories,
    lineSubtotal, subtotal, discountTotal, purchaseCostTotal, repairCostTotal, totalCost, taxableBase, taxApplies, tax, platformFee, shippingAmount, totalPaid, netProfit,
    isZeroPricedDevice, hasZeroPricedDevice, allowZeroPrice, setAllowZeroPrice, blockedByZeroPrice,
    hasListedElsewhereDevice, allowListedElsewhereSale, setAllowListedElsewhereSale, blockedByListedElsewhere, delistReminders,
    hasOpenRepairDevice, openRepairLines, allowOpenRepairSale, setAllowOpenRepairSale, blockedByOpenRepair,
    hasOtherStoreDevice, otherStoreLines, allowOtherStoreSale, setAllowOtherStoreSale, blockedByOtherStore,
    hasOfferedDevice, offeredLines, allowOfferedSale, setAllowOfferedSale, blockedByOffered,
    // Floor price + the per-line helpers the till renders.
    belowFloorLines, isBelowFloorLine, hasNoCostRecorded, targetPriceOf,
    hasBelowFloorLine, belowFloorGap, BELOW_FLOOR_WARNING, NO_COST_NOTE,
    addDevice, addAccessory, updateLine, removeLine, num, addCustomItem, handleScan, handleCheckout, isSubmitting, reset, printReceipt, printInvoice, emailReceipt, soldDeviceRows,
    scanResults, addScanResult,
    warrantyOverrides, setLineWarranty, warrantySettings,
    warrantyDaysFor: (l: CartLine, i: number): number => {
      const override = warrantyOverrides[i];
      return override === null ? 0 : override ?? defaultWarrantyDays(l.kind, warrantySettings);
    },
    warrantyUntilFor: (l: CartLine, i: number): string | null => {
      const override = warrantyOverrides[i];
      const days = override === null ? 0 : override ?? defaultWarrantyDays(l.kind, warrantySettings);
      return l.startsWarrantyAtPickup ? null : warrantyUntil(soldDate, days);
    },
    eligibleRepairs, repairMatches, addRepair,
    printReceiptOnComplete, setPrintReceiptOnComplete,
  };
}

export type CheckoutCtx = ReturnType<typeof useCheckout>;
