
export type ItemKind = 'device' | 'accessory';

// 'Desktop PC' is the shop's own custom builds (domain/pcBuild.ts). It is a
// device type like any other on purpose: once a build is finished it is an
// ordinary inventory device and flows through the floor price, the till, the
// Money Trail, the Sales Ledger and search with no special-casing.
export type DeviceType = 'Phone' | 'Tablet' | 'Laptop' | 'Console' | 'Watch' | 'Desktop PC' | 'Other';

// A laptop's drive. The CAPACITY stays in `storage`, which phones and laptops
// share; this is only the kind of drive it is. Absent on every record that is
// not a laptop, and on laptops entered before it existed.
export type StorageType = 'SSD' | 'HDD';

// External marketplaces an item might ALSO be listed on while in-store —
// see domain/listing.ts (labels, warning/reminder logic) and
// InventoryItem.listedPlatforms.
// 'shopify' is SET BY THE SERVER, not by a person ticking a box: the
// inventory sync adds it to a unit it has listed and removes it when the
// unit stops being eligible (functions/src/shopifySync.ts). It is in the
// same list as the hand-ticked platforms on purpose — the till's
// double-sell warning should name the shop's own website exactly as loudly
// as it names eBay.
export type ListingPlatform = 'bestbuy' | 'kijiji' | 'facebook' | 'ebay' | 'shopify' | 'other';

// 'pending_repair' doubles as auto-inventory's "In Repair" (a device with an
// open ticket under an auto_inventory batch — domain/autoInventory.ts) and
// 'ready' as its "Available for sale" once that ticket completes, rather than
// adding parallel status values for the same two states.
export type DeviceStatus =
  | 'pending_purchase'
  | 'pending_repair'
  | 'ready'
  | 'reserved'   // spoken for on a layaway / deposit sale — held, not yet paid off
  | 'sold'
  | 'returned';

export interface InventoryItem {
  id: string;
  kind?: ItemKind; // 'device' (serialized) or 'accessory' (stock). Legacy rows = device.
  sku?: string; // internal SKU e.g. PHN-000001
  manufacturerBarcode?: string; // optional UPC/EAN from the manufacturer

  date: string; // Purchase Date / Date In (YYYY-MM-DD)
  item: string; // Product Name/Model
  imei: string; // IMEI or Serial Number (devices)
  boughtFrom: string;
  // Seller link — the customer this item was bought FROM. Buyers and sellers
  // are the same people (one customer record per person), so this points at a
  // plain Customer; the buying side of a person's history is derived from it
  // (domain/customers.ts's sellerPurchasesFor). Optional and additive:
  // `boughtFrom` stays the display text for one-off sellers and for every
  // legacy row written before this field existed — those keep rendering
  // exactly as before, and nothing auto-matches old text to a customer.
  // Named for the seller side explicitly because `soldTo` on this same record
  // is the buyer side; a bare `customerId` would be ambiguous here.
  boughtFromCustomerId?: string;
  // Snapshot of the seller's phone at purchase time (only written when a
  // customer was linked or entered). Second-hand dealer record-keeping wants
  // seller identity attached to the purchase itself, not just to a customer
  // record that may later be edited or merged away.
  boughtFromPhone?: string;
  purchaseCost: number;
  repairCost: number;

  // --- Device attributes ---
  deviceType?: DeviceType;
  brand?: string;
  model?: string;
  storage?: string;
  color?: string;
  // --- PHONE-SHAPED FIELDS. Not shown on a laptop (domain/deviceSpecs.ts). ---
  carrier?: string;
  batteryHealth?: string;
  condition?: string;
  /* --- LAPTOP SPEC FIELDS ---------------------------------------------------
   *
   * TOP-LEVEL AND OPTIONAL, not a nested `spec` object. The record is already
   * a flat bag of type-specific optional fields — `carrier`, `batteryHealth`
   * and `condition` directly above are phone-only and live here — and three
   * things in the app are keyed on FLAT field names:
   *
   *   • the inventory grid's inline editing and its bulk actions, which call
   *     onUpdate(id, field: keyof InventoryItem, value);
   *   • the CSV export/round-trip, whose columns are field keys;
   *   • the restore path, which reconciles documents field by field.
   *
   * A nested object would be invisible to all three without special-casing
   * each one, so it would buy tidiness in the type and cost correctness in
   * the app. `storage` is REUSED rather than duplicated — a laptop's capacity
   * is the same field as a phone's.
   *
   * By the owner's decision a laptop has NO battery health and NO condition,
   * and brand/model are left empty (the whole name goes in `item`, e.g.
   * "Dell XPS 15"). Nothing requires them: every display path is item-first
   * (domain/inventory.ts's getDeviceDisplayName), and the AI count key falls
   * back to `item` when `model` is empty (domain/modelKey.ts).
   */
  cpu?: string;
  ram?: string;
  /** 'SSD' | 'HDD' — the capacity itself is `storage`, shared with phones. */
  storageType?: StorageType;
  screenSize?: string;
  gpu?: string;
  purchaseSource?: string; // channel: Marketplace, Device Buyer, Trade-in, etc.
  targetSalePrice?: number;
  // OWNER-ONLY per-device floor, for the phone that needs its own answer.
  // Overrides the workspace margin settings outright (domain/priceFloor.ts) —
  // a computed floor must never quietly raise a figure the owner set by hand.
  // Absent on every device, which means "use the workspace setting".
  minSalePrice?: number;
  deviceStatus?: DeviceStatus;
  /**
   * Photos of this device, main one FIRST. See DevicePhoto: a real photo
   * outranks an auto-fetched stock one everywhere, and both are kept.
   */
  photos?: DevicePhoto[];
  listed?: boolean; // posted for sale (marketplace/storefront) — independent of deviceStatus
  // Which external platform(s) this item is ALSO currently listed on (multiple
  // allowed) — see domain/listing.ts. Distinct from `listed` (a generic
  // "posted somewhere" flag) and from a sale's `platformName` (which platform
  // a completed sale went through): this is "still live elsewhere right now,"
  // the double-sell risk a Quick Sale warns about. Cleared automatically the
  // moment the item sells in-store (see hooks/useCheckout.ts's handleCheckout)
  // since it's no longer available anywhere at that point.
  listedPlatforms?: ListingPlatform[];
  /** The last generated advert for this device. A draft — see SavedListing. */
  lastListing?: SavedListing;

  // --- Auto-inventory (domain/autoInventory.ts) ---
  // Normalized identity used for IMEI/serial matching — always kept in sync
  // with `imei` on every write (never computed only at query/match time), so
  // matching is a plain equality check against this field. IMEI (15 digits,
  // Luhn-valid) normalizes to digits-only; anything else is treated as a
  // serial and normalizes to trimmed/uppercased text.
  imeiNormalized?: string;
  autoCreated?: boolean;    // this record was auto-created by a repair ticket, not entered by hand
  sourceTicketId?: string;  // the repair ticket that created (or most recently attached to) this record
  batchId?: string;         // the wholesale batch whose auto_inventory ticket created this record
  // Set when an auto-created record's originating ticket was voided/deleted
  // and no other ticket references it — flagged instead of hard-deleted so
  // nothing about inventory ever silently disappears from a ticket action.
  flaggedForReview?: boolean;

  // --- Accessory attributes (stock) ---
  quantity?: number;
  costPerUnit?: number;
  sellingPrice?: number;
  lowStockThreshold?: number;

  // Sales Data
  soldDate: string; // YYYY-MM-DD, empty if not sold
  soldTo: string;
  salePrice: number;
  shippingCost?: number; // Cost to ship the item to the buyer
  platformFees?: number; // Computed dollar amount of platform fees
  platformName?: string;
  platformFeePercent?: number;

  // Item classification (POS cart)
  category?: string; // e.g. 'device', 'accessory', 'other'
  transactionId?: string; // groups line items sold in one cart transaction

  // --- Shopify order allocation (functions/src/shopifyOrders.ts) ---
  // Set when a website order claims THIS physical handset. The unit goes
  // `reserved` at orders/create and `sold` at orders/paid; both fields are
  // cleared again if the order is cancelled.
  //
  // Two fields rather than one because they answer different questions: the
  // id is what the webhook matches on (stable, never shown), and the name is
  // what staff and the customer both say out loud ("#1042") — which is what
  // the Inventory chip shows so somebody can find the right box to ship.
  shopifyOrderId?: string;
  shopifyOrderName?: string;

  // Customer Details (POS)
  customerName?: string;
  customerPhone?: string;
  customerNotes?: string;

  // Payment (POS)
  paymentMethod?: 'cash' | 'card' | 'mixed' | 'etransfer';
  taxCollected?: number;
  cashAmount?: number;
  cashTaxStatus?: 'none' | 'separate' | 'included';
  // Same "was tax charged" decision as cashTaxStatus, for a standalone
  // e-transfer sale (see hooks/useCheckout.ts's taxApplies).
  etransferTaxStatus?: 'none' | 'separate';
  paymentNotes?: string;

  // The custom PC build this device came out of (domain/pcBuild.ts). Set when
  // a shelf build is finished; the build carries the matching inventoryId, so
  // neither is reachable only from the other.
  pcBuildId?: string;

  // Drop-off / device buyer sourcing
  buyerId?: string;
  buyerName?: string;
  dropOffId?: string;

  notes: string;
  /**
   * WHERE THE STOCK PHYSICALLY IS.
   *
   * A TRANSFER MOVES THIS FIELD AND NOTHING ELSE (multi-store stage 4). The
   * device keeps its id, its SKU, its purchase cost, its repair history, its
   * warranty start and its photos — the whole reason this build exists rather
   * than two separate workspaces. A transfer is never a delete-and-recreate
   * and never a second row at the destination.
   *
   * It changes ON RECEIPT, not on dispatch: until the destination confirms,
   * the device's last known place is where it was sent from, which is what
   * makes a cancel a no-op on this field and a never-arrived device traceable
   * to the store that still nominally holds it.
   *
   * COST TRAVELS WITH THE DEVICE and the SELLING store takes the profit. There
   * is no internal transfer price and no profit split: a phone bought in
   * Brampton for $200 and sold in Mississauga for $400 earns Mississauga $200.
   * That falls out of this field moving on its own — `purchaseCost` is
   * untouched, so margin stays right.
   *
   * Multi-store stage 1 — see Location. OPTIONAL, AND ABSENT MEANS "AS
   * BEFORE": the backfill (services/firestoreDb.ts's backfillLocationIds)
   * assigns Brampton to the rows that predate the split, and only ever to rows
   * with no location.
   */
  locationId?: string;
  /**
   * THE TRANSFER THIS DEVICE IS CURRENTLY IN, while it is in transit.
   *
   * DELIBERATELY NOT A `deviceStatus` VALUE. `deviceStatus` is about the
   * device's condition and sale state — a device in transit may also be
   * `pending_repair`, and a single field cannot hold both without losing one
   * of them. So transit is its own, orthogonal fact, and every existing
   * status keeps meaning exactly what it meant.
   *
   * It is also what makes "is this sellable right now" a LOCAL question. A
   * device in transit is on neither store's shelf, and the POS, the pickers
   * and the inventory tabs all need to know that without joining against the
   * transfers collection on every render. The transfers record is the
   * accountability trail; this is the index into it.
   *
   * Set on dispatch, cleared on receipt or cancellation. Absent on every
   * device that is not in a car right now, which is almost all of them.
   */
  inTransferId?: string;
}

/* ---------------- Moving stock between stores (multi-store stage 4) -------- */

/**
 * A device in transit is a real state with real money in it, which is why a
 * transfer is its own record rather than a field flip: "it's at the other
 * store now" is not good enough when a phone goes missing in a car.
 *
 *   'in_transit' — sent, not yet confirmed at the destination.
 *   'received'   — confirmed by someone AT the destination. The devices'
 *                  locationId moved at this moment and not before.
 *   'cancelled'  — it never left, or it came back. The devices are unchanged
 *                  and still belong to the store that sent them.
 */
export type TransferStatus = 'in_transit' | 'received' | 'cancelled';

export interface InventoryTransfer {
  id: string;
  /** Inventory ids travelling together. A device is never split, obviously. */
  itemIds: string[];
  fromLocationId: string;
  toLocationId: string;
  status: TransferStatus;
  /** Who put it in the car, and when. */
  sentAt: number;
  sentBy: string;
  sentByEmail?: string;
  /**
   * Who confirmed it at the OTHER END, and when. Absent until then — and the
   * receiving step is not a formality: it is the only thing that catches a
   * device that never arrived, which is why nothing auto-receives and the
   * sender cannot receive their own transfer.
   */
  receivedAt?: number;
  receivedBy?: string;
  receivedByEmail?: string;
  cancelledAt?: number;
  cancelledBy?: string;
  cancelledByEmail?: string;
  note?: string;
  /**
   * Devices that were RESERVED for a layaway and were sent anyway, by a
   * deliberate override. Somebody has paid a deposit on each of these, so the
   * override is recorded on the transfer rather than being a decision that
   * leaves no trace.
   */
  reservedOverrides?: string[];
  /**
   * A SNAPSHOT of what each device cost when it was sent, for the devices in
   * this transfer. Not used in any arithmetic — a transfer moves no money, and
   * the device's own purchaseCost stays authoritative — but it makes a dispute
   * about a device that vanished in transit answerable at the value it had at
   * the time.
   */
  valueAtSend?: number;
}

/* ----------------------- WHOLESALE OFFERS (domain/offers.ts) --------------- */

/**
 * WHAT THE OWNER SET AS THE OUTCOME OF ONE QUOTED DEVICE — and the complete
 * list of what an offer line is allowed to STORE about its fate.
 *
 * 'sold' IS NOT HERE, DELIBERATELY. An offer never records a sale: a sale is a
 * `salesTransaction` with money in it, written by the ordinary checkout, and
 * anything that bypasses it is revenue that never reaches the P&L, the drawer
 * or the dashboard. Whether a quoted device sold is READ BACK from inventory
 * (see domain/offers.ts's `offerLineState`), never written here.
 */
export type OfferLineOutcome = 'pending' | 'declined';

export interface OfferLine {
  /** The InventoryItem this line quotes. */
  itemId: string;
  /**
   * The owner's grade and buyer-facing note for THIS buyer — PER LINE, not per
   * device, because the same phone quoted to two buyers is legitimately
   * described differently to each. Both are exported in the offer sheet's
   * existing Grade and Notes columns.
   */
  grade?: string;
  note?: string;
  outcome: OfferLineOutcome;
  /**
   * When this line was pushed to Quick Sale from this offer. NOT a sale and
   * NOT money: a record that the owner took that action, which is the only
   * thing that tells "the buyer took this one" apart from "it sold in-store
   * to somebody else while the offer was out". Without it a device sold over
   * the counter would read on the offer as though the buyer had bought it.
   */
  sentToSaleAt?: number;
}

/**
 * A SAVED WHOLESALE OFFER: who it was quoted to, what was in it, and how each
 * device ended up.
 *
 * NO LOCATION, deliberately. The stock in a lot is the company's and a batch
 * plainly spans both stores — but the SALE lands at one store, and the
 * `salesTransaction` is already stamped with it by the till that rings it
 * (multi-store stage 5). Putting a location on the offer would create a
 * second, competing answer to "whose profit is this": the offer's guess
 * against the till's fact. The till wins, so the offer does not guess.
 *
 * NO MONEY FIELD of any kind — no agreed price, no revenue, no total. See
 * `OfferLineOutcome` and domain/offers.ts.
 */
export interface Offer {
  id: string;
  buyerName: string;
  /** Phone, email, "the guy from Scarborough" — free text, not a Customer. */
  buyerContact?: string;
  /** The day it was raised (ISO yyyy-mm-dd). */
  date: string;
  /** Owner-controlled lifecycle. Everything else about progress is derived. */
  status: 'open' | 'closed';
  lines: OfferLine[];
  /** An internal note about the offer. Never exported. */
  notes?: string;
  createdAt: number;
  createdBy?: string;
  updatedAt?: number;
  /**
   * When the sheet was last EXPORTED. An offer stays editable afterwards, and
   * the file in the buyer's inbox is a snapshot of the moment it was made —
   * so a change after this timestamp means the buyer is holding a stale sheet,
   * which the screen says out loud rather than leaving the owner to remember.
   */
  sentAt?: number;
}

// Who FUNDED the purchase — the store advancing money it is owed back, the
// buyer using his own money, or the owner paying out of pocket.
// 'personal' = the owner paid out of pocket: not store cash (never touches the
// drawer, at acceptance or at settlement) though the buyer still owes the
// principal back. Same vocabulary/shape as RepairPurchasePaidBy's
// 'store' | 'personal'.
//
// LEGACY NAME: the 'runner' member is a STORED Firestore field value on
// DropOff.paidBy, written to real documents since day one. The concept is now
// called "device buyer" everywhere in the UI and in code identifiers, but
// renaming this string literal would silently orphan every historical
// drop-off (they'd stop matching `paidBy === 'runner'` and their funding would
// be misread as store-advanced money the buyer owes back). So the literal
// stays 'runner' and only the human-readable label changes — see
// domain/dropoffs.ts's BUYER_FUNDED and PAID_BY_LABEL in
// components/DropOffView.tsx, components/SettlementReviewModal.tsx and
// services/settlementInvoice.ts, all of which render it as "Buyer-funded".
export type PaidBy = 'runner' | 'store' | 'personal';

// Where the money for a REFUND actually came from, when a sale is voided or
// returned.
//
// Before this existed the refund source was never asked: the app assumed the
// money went back exactly the way it came in — the cash portion of the sale
// always logged as a cash-out on today's drawer, card/e-transfer never
// touching it. That is usually right, but there was no way to record the two
// cases that happen in a real shop: refunding out of the owner's own pocket
// because the till is short, and refunding a card sale in cash from the till.
// Both left the drawer's expected cash wrong.
//
// Same vocabulary and shape as PaidBy / RepairPurchasePaidBy above, so
// "store cash vs the owner's own cash" means one thing across the app. Only
// 'store_cash' ever moves the drawer (domain/pos.ts's refundDrawerEffect) —
// 'personal' deliberately does not, exactly like PaidBy 'personal'.
export type RefundPaidFrom = 'store_cash' | 'personal' | 'card' | 'etransfer' | 'other';

// One source a refund was paid from, and how much of the refund came from it.
// A single-source refund is one entry; a mixed-payment sale can be refunded
// across several, and the amounts must add up to the refund total (see
// domain/pos.ts's refundSplitsValid, which mirrors the checkout's own
// mixed-payment validation).
export interface RefundSplit {
  paidFrom: RefundPaidFrom;
  amount: number;
}

// THE BUSINESS MODEL (confirmed by the owner, and the reason for the drop-off
// financing rework): the device buyer sources devices FOR HIMSELF. The store
// never acquires them. The store's role is financing plus a service fee, so at
// settlement money only ever flows INTO the store:
//   • store-funded  — the store paid the seller; the buyer owes that principal
//     back PLUS the service fee.
//   • buyer-funded  — the buyer used his own money; he owes the fee only.
//   • personal-funded — the owner paid out of pocket; the buyer still owes
//     principal + fee, but only the FEE is store cash (see
//     domain/dropoffs.ts's settlementDrawerEffect).
// Only the FEE is profit — the principal is a receivable being repaid, never
// revenue. See domain/dropoffs.ts for the money math.

// How the device buyer actually settled up. Only 'cash' touches the cash
// drawer's expected total — an e-transfer or other non-cash payment never
// should (see domain/dropoffs.ts's settlementDrawerEffect).
export type SettlementPaymentMethod = 'cash' | 'etransfer' | 'other';

export type DropOffStatus = 'pending' | 'accepted' | 'rejected' | 'paidout' | 'settled';

export interface DeviceBuyer {
  id: string;
  name: string;
  phone: string;
  notes: string;
}

export interface DropOff {
  id: string;
  // The device buyer who sourced this device. STORED AS `runnerId` on documents
  // written before the Runner→Device Buyer rename; those legacy documents are
  // normalized at the read boundary (domain/dropoffs.ts's withResolvedBuyerId,
  // applied in hooks/useWorkspaceData.ts) so nothing downstream ever sees
  // `runnerId` and no Firestore migration was needed. New writes only ever set
  // `buyerId`. Same pattern as RepairBatch.private falling back to the legacy
  // `autoInventory` field.
  buyerId: string;
  item: string;              // device / item name
  imei: string;              // IMEI / serial, optional
  sellerName: string;        // marketplace seller name, optional
  sellerContact: string;     // marketplace seller contact, optional
  // The customer record this seller resolved to, when intake could link one
  // (domain/sellerLink.ts). Optional and additive: every drop-off taken before
  // this simply has no link and reads exactly as it did.
  sellerCustomerId?: string;
  purchasePrice: number;     // what was paid to the seller
  paidBy: PaidBy;            // who funded the purchase: legacy stored value 'runner' = the buyer's own money, 'store' = store cash (buyer owes it back), 'personal' = the owner's own money (buyer still owes it back)
  dropOffFee: number;        // the store's service fee for financing/handling this device — owed BY the buyer TO the store
  dateDropped: string;       // YYYY-MM-DD
  status: DropOffStatus;
  notes: string;
  // LEGACY ONLY: set on drop-offs that were added to store stock back when the
  // code wrongly assumed the store acquired the device. Financed drop-offs
  // never enter inventory now (see App.tsx / components/DropOffView.tsx); this
  // field is still read so those historical records keep showing their badge.
  inventoryId?: string;
  settlementId?: string;     // set once included in a weekly settlement
  // Staff attribution for the accept step (the moment real cash can leave the
  // till). Stamped from the authenticated user in App.tsx's
  // handleAddDropOffToInventory, never client-supplied. Optional — drop-offs
  // accepted before this field existed simply don't carry it.
  acceptedBy?: string;
  acceptedByEmail?: string;
  acceptedAt?: number;
  /**
   * WHERE THE DEVICE CAME IN.
   *
   * Multi-store stage 1 — see Location.
   *
   * OPTIONAL, AND ABSENT MEANS "AS BEFORE". Every record written before the
   * second store existed has none, and nothing in the app branches on it yet —
   * which is what makes this stage invisible and reversible. The backfill
   * (services/firestoreDb.ts's backfillLocationIds) assigns Brampton to the
   * rows that predate the split, and only ever to rows with no location.
   */
  locationId?: string;
}

// A per-device fee correction made on the pre-settlement review screen —
// kept on the settlement record (not just applied silently) so the record
// itself shows exactly what was changed. `originalFee` is the drop-off's
// dropOffFee at review time; `adjustedFee` is what was actually paid for
// that device in this settlement.
export interface SettlementLineAdjustment {
  dropOffId: string;
  originalFee: number;
  adjustedFee: number;
}

export interface Settlement {
  id: string;
  // See DropOff.buyerId — same legacy `runnerId` fallback, same normalization
  // boundary, no migration.
  buyerId: string;
  date: string;              // YYYY-MM-DD settled — the day the settlement was actually done (backdatable)
  // The Saturday that closes the settlement WEEK this run covers, YYYY-MM-DD.
  // Distinct from `date`: a week that was missed is settled on some later day,
  // and both facts matter — "settled Tuesday, for the week ending Saturday the
  // 12th". Optional, so every settlement recorded before weeks were tracked
  // still reads exactly as it did; nothing is migrated or inferred.
  periodEnd?: string;
  dropOffIds: string[];       // devices actually included in this settlement — a device reviewed but excluded is simply left out (still 'accepted'/'paidout', eligible for a later settlement)
  // --- Corrected financing model (records written from the rework onward) ---
  // `model: 'financing'` is the presence check that separates a new record
  // from a pre-rework one — nothing stored was ever migrated, exactly like
  // RepairBatch.private falling back to legacy `autoInventory` and buyerId
  // falling back to legacy `runnerId`. Every consumer branches on it.
  model?: 'financing';
  // Principal the buyer owes back, split by whose cash actually funded the
  // purchase. Kept as two numbers because only the store-funded half is the
  // store's till being repaid.
  principalStoreFunded?: number;
  principalPersonalFunded?: number;
  principalOwed?: number;        // principalStoreFunded + principalPersonalFunded
  totalFees: number;             // the store's service fees, AFTER any per-line adjustments below
  amountOwed?: number;           // what the BUYER owes the store: principalOwed + totalFees + adjustmentAmount
  storeCashIn?: number;          // the part of amountOwed that is store cash: principalStoreFunded + totalFees + adjustmentAmount
  // --- Legacy (pre-rework) fields: never written by new code ---
  // Recorded under the inverted model where the store was believed to
  // reimburse the buyer. Left exactly as stored — reading them is how history
  // stays truthful; nothing recomputes or rewrites them.
  totalPurchaseFronted?: number; // cash the buyer was thought to have fronted for the store
  amountPaid?: number;           // net paid OUT to the buyer (negative = the buyer owed the store)
  // How the settlement was actually paid. Optional for backward compatibility
  // with settlements recorded before this field existed — absent is treated as
  // 'cash' (matching how every settlement was implicitly handled previously).
  paymentMethod?: SettlementPaymentMethod;
  notes: string;
  // Per-device fee corrections made on the review screen — only entries
  // where the fee actually changed from the drop-off's stored dropOffFee.
  // Undefined/empty when nothing was adjusted.
  lineAdjustments?: SettlementLineAdjustment[];
  // A settlement-level correction (e.g. a one-off credit/deduction agreed
  // with the device buyer) that doesn't belong to any single device line.
  // POSITIVE increases what the buyer owes, negative reduces it. Folded into
  // amountOwed/storeCashIn (legacy records: amountPaid); kept here separately
  // (with its note) so the settlement record shows it was applied, not just a
  // mismatched total.
  adjustmentAmount?: number;
  adjustmentNote?: string;
  // Staff attribution — who actually paid the device buyer out, and when.
  // Stamped server-side of the client boundary in App.tsx's
  // handleSettleDeviceBuyer from the AUTHENTICATED user (appUser), never from
  // anything the settlement draft carried in. Optional because settlements
  // recorded before employees held dropoffs.manage predate the fields; the
  // audit log ('dropoff.settle') covers those.
  settledBy?: string;
  settledByEmail?: string;
  settledAt?: number;
  /**
   * WHERE THE DEVICES CAME IN, for the buyer run being settled.
   *
   * Multi-store stage 1 — see Location.
   *
   * OPTIONAL, AND ABSENT MEANS "AS BEFORE". Every record written before the
   * second store existed has none, and nothing in the app branches on it yet —
   * which is what makes this stage invisible and reversible. The backfill
   * (services/firestoreDb.ts's backfillLocationIds) assigns Brampton to the
   * rows that predate the split, and only ever to rows with no location.
   */
  locationId?: string;
}

// A note can reference one record. This is a lightweight pointer, not an
// owning relationship — the record knows nothing about it, and deleting the
// note (or the record) leaves the other side intact.
export type NoteLinkType = 'customer' | 'inventory' | 'repair';

// Who may read a note. Notes routinely hold purchase prices, supplier
// settlements and personal numbers — the same class of data the app already
// hides from employees/technicians elsewhere (inventory cost column, AI
// gating, reports) — so each note carries its own audience.
//
// An absent value reads as 'managers', NOT 'everyone': notes written before
// this existed were authored with no expectation of being employee-visible,
// so the safe default is the restrictive one. See DEFAULT_NOTE_VISIBILITY.
export type NoteVisibility = 'everyone' | 'managers' | 'owner';

export interface Note {
  id: string;
  title: string;
  content: string;
  color: 'yellow' | 'blue' | 'green' | 'rose' | 'violet' | 'slate';
  date: string;
  // Pinned pages always sort to the top of the list (see domain/notes.ts).
  pinned?: boolean;
  // Attribution. These pages are shared, so every save records who touched it.
  updatedAt?: number;
  updatedBy?: string;       // AppUser id
  updatedByEmail?: string;
  // Optional link to a customer / inventory item / repair. `linkLabel` is a
  // denormalized display name so the notes list renders without a lookup; the
  // record views resolve by linkType + linkId.
  linkType?: NoteLinkType;
  linkId?: string;
  linkLabel?: string;
  // Absent = 'managers' (see NoteVisibility / DEFAULT_NOTE_VISIBILITY).
  visibility?: NoteVisibility;
}

export interface Task {
  id: string;
  text: string;
  completed: boolean;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'model';
  text: string;
  timestamp: Date;
}

export interface Customer {
  id: string;
  name: string;
  phone: string;
  email?: string;
  notes?: string;                // internal notes
  kind?: 'retail' | 'wholesale'; // wholesale = a repair business/shop
  company?: string;              // wholesale company name
  contactPerson?: string;        // wholesale contact
  preferredContact?: 'phone' | 'email' | 'text';
  tags?: string[];               // VIP, Wholesale, Business, Student, …
  createdAt?: number;            // epoch ms, best-effort first-seen fallback

  // Future-ready (reserved; not yet surfaced in the UI). The CRM stats derive
  // everything else from linked records, but these are per-customer balances /
  // programmes that will need to be stored on the customer document.
  storeCredit?: number;          // store credit balance
  loyaltyPoints?: number;        // loyalty points balance
  giftCardIds?: string[];        // → gift cards issued to this customer

  // Google review requests (domain/reviews.ts) — never send to an opted-out
  // customer, and never re-request within the configured repeat window, so
  // both need to be tracked directly on the customer record.
  reviewOptOut?: boolean;
  lastReviewRequestedAt?: number;              // epoch ms
  lastReviewRequestChannel?: 'sms' | 'whatsapp' | 'email' | 'manual';
}

// Reserved for future customer interaction history (SMS / email / marketing /
// appointments). Stored under user_data/{ws}/customerInteractions when built.
export interface CustomerInteraction {
  id: string;
  customerId: string;
  ts: number;
  channel: 'sms' | 'email' | 'call' | 'note' | 'appointment' | 'campaign';
  direction?: 'in' | 'out';
  subject?: string;
  body?: string;
}

export type ExpensePaymentMethod = 'cash' | 'card' | 'etransfer' | 'debit' | 'other';
export type RecurringFrequency = 'weekly' | 'monthly' | 'yearly';

// General expense ledger (domain/expenses.ts) — the single source of truth
// for every business expense regardless of how it was paid. A cash-paid
// expense ALSO gets a matching CashDrawerEntry appended to that day's
// CashReconciliation.cashOut (see App.tsx's handleSaveExpense) so the drawer
// stays accurate — cashDrawerLinked just records that the drawer effect was
// already applied, it isn't a second source of truth.
export interface Expense {
  id: string;
  date: string;                  // YYYY-MM-DD
  amount: number;
  category: string;              // key into AppSettings.expenses.categories
  paymentMethod: ExpensePaymentMethod;
  payee?: string;                 // vendor/payee, free text
  note?: string;
  attachmentUrl?: string;         // receipt photo/document (Cloud Storage URL)
  enteredBy: string;
  enteredByEmail: string;
  createdAt: number;
  cashDrawerLinked?: boolean;     // true once its drawer cash-out effect was applied
  recurringId?: string;           // set when auto-generated from a RecurringExpense
  recurringPeriod?: string;       // the period key it was generated for, e.g. '2026-03'
  /**
   * WHICH STORE THE COST BELONGS TO, or COMPANY_LOCATION_ID for one that
   * belongs to neither (multi-store stage 1). See Location.
   *
   * The owner's decision: rent, hydro and wages land on their own store;
   * parts bought from Chinese suppliers are an expense rather than inventory
   * and are tagged to the COMPANY, as are the app's own running costs and the
   * owner's pay. Company costs appear only in the combined P&L.
   *
   * OPTIONAL. An untagged expense is counted in the combined P&L and, because
   * stage 5 resolves an untagged record to the DEFAULT store, in that store's
   * too — it can never vanish from either. The Expenses ledger lists every
   * untagged row with a one-tap retag so a company cost can be moved out of
   * both stores; the backfill assigns historical expenses to the default
   * store so they are visible there rather than silently counted.
   *
   * NEW EXPENSES ARE NEVER UNTAGGED: the entry form requires an answer and
   * offers no default (domain/storeScope.ts's expenseNeedsStore). A defaulted
   * tag is how rent ends up on the wrong store.
   */
  locationId?: string;
}

// A template for an expense that recurs on a schedule (rent, subscriptions).
// generatedPeriods/skippedPeriods make "one Expense per period, skippable"
// idempotent — domain/expenses.ts's duePeriodsFor never re-offers a period
// that's already in either list.
// How a recurring template's amount is decided when a period comes due.
//   'fixed'    — the template's `amount` is used verbatim (rent, a subscription).
//   'variable' — the template carries NO authoritative amount (utilities,
//                phone, card-processing fees). The period stays PENDING until
//                someone types the real figure; it must never post
//                automatically at a guessed/last-month number, which would
//                silently corrupt the P&L.
// Undefined is treated as 'fixed' so every template that existed before this
// field keeps its exact previous behavior.
export type RecurringAmountMode = 'fixed' | 'variable';

/**
 * A PHOTOGRAPHED RECEIPT. THE ARCHIVE IS THE PRODUCT.
 *
 * Its own collection, deliberately NOT a field on Expense: the whole point is
 * that a receipt can exist with no expense attached, forever. The owner's
 * stated need is "just in case I forget something or I just need something for
 * my record in the future" — a shoebox that does not lose things, not a faster
 * way to type expenses. An expense is an OPTIONAL action on top of the file.
 *
 * NOTHING HERE EVER BECOMES AN EXPENSE ON ITS OWN. There is no auto-post, no
 * confidence shortcut and no setting that turns one on. `linkedExpenseId` is
 * set only by the review screen, after the owner has read a draft and tapped
 * to create it. That is the feature's main promise and the rest of this shape
 * exists to keep it.
 */
export type ReceiptStatus =
  /**
   * Filed, nothing done with it. THE DEFAULT AND A PERMANENT RESTING STATE —
   * not a to-do item, and never hidden by a default filter. Most receipts in a
   * working archive will sit here forever, which is success, not backlog.
   */
  | 'unreviewed'
  /** An Expense was created from it; `linkedExpenseId` says which. */
  | 'linked'
  /**
   * Deliberately not an expense — personal, a duplicate, warranty paperwork,
   * already captured. A REAL OUTCOME, not a soft delete: the image stays, the
   * document stays, and it stays searchable.
   */
  | 'not_expense';

/** One stored image of a receipt. A two-page invoice is one receipt, two pages. */
export interface ReceiptPage {
  /** Storage path, not a URL — URLs are derived at read time. */
  path: string;
  thumbPath?: string;
  /** Bytes of the stored (already resized) image. */
  sizeBytes?: number;
  contentType?: string;
}

/**
 * WHAT THE MODEL THOUGHT IT SAW. SUGGESTIONS, NEVER FACTS.
 *
 * Kept strictly separate from anything the owner typed (`entered` below), so
 * "was the parsing any good?" stays answerable. A correction never overwrites
 * the parse it corrected.
 *
 * EVERY FIELD IS OPTIONAL BECAUSE THE MODEL MUST NOT GUESS. A field it cannot
 * read comes back absent, not approximated. An empty field the owner fills in
 * is a minor annoyance; a confidently wrong total that reaches a draft is the
 * failure this whole design exists to avoid.
 */
export interface ReceiptParse {
  date?: string;            // YYYY-MM-DD
  total?: number;
  currency?: string;        // ISO 4217, e.g. 'CAD'
  payee?: string;
  tax?: number;
  /**
   * A key from THIS workspace's AppSettings.expenses.categories — never a
   * category the model invented. Clamped server-side
   * (functions/src/ai/receiptPolicy.ts) against the list the callable was given.
   */
  category?: string;
  /** Free text the model read, for full-text search. */
  text?: string;
  /** When the parse ran, and what answered it. */
  parsedAt?: number;
  model?: string;
  /**
   * Why there is no parse. A receipt that will not parse is STILL FILED and
   * still searchable by upload date — a parse failure is a fact about the
   * photo, not an error state for the receipt.
   */
  failed?: string;
}

/** The fields the owner typed or corrected. Always wins over `parsed`. */
export interface ReceiptEntered {
  date?: string;
  total?: number;
  currency?: string;
  payee?: string;
  tax?: number;
  category?: string;
  note?: string;
}

export interface Receipt {
  id: string;
  pages: ReceiptPage[];
  status: ReceiptStatus;
  /** Set only when status is 'linked'. Cleared if that expense is deleted. */
  linkedExpenseId?: string;
  /** The model's suggestions. Absent until the parse returns. */
  parsed?: ReceiptParse;
  /** The owner's own values. Absent until somebody edits something. */
  entered?: ReceiptEntered;
  uploadedBy: string;
  uploadedByEmail: string;
  uploadedAt: number;
  /** Set when a receipt is marked not_expense, for the "why" in the list. */
  notExpenseReason?: string;
  updatedAt?: number;
}

export interface RecurringExpense {
  id: string;
  category: string;
  /** The amount posted each period when amountMode is 'fixed'. Ignored (and
   * conventionally 0) for 'variable' templates — see estimatedAmount. */
  amount: number;
  amountMode?: RecurringAmountMode;   // undefined === 'fixed' (back-compat)
  /** Variable templates only: a typical/expected figure used purely to
   * PREFILL the "enter the amount" field. Never posted on its own. */
  estimatedAmount?: number;
  paymentMethod: ExpensePaymentMethod;
  payee?: string;
  note?: string;
  frequency: RecurringFrequency;
  startDate: string;              // YYYY-MM-DD — first occurrence
  active: boolean;
  createdBy: string;
  createdByEmail: string;
  createdAt: number;
  generatedPeriods?: string[];    // period keys already turned into an Expense
  skippedPeriods?: string[];      // period keys explicitly skipped for this template
  /**
   * WHICH STORE THIS RECURRING COST BELONGS TO, or COMPANY_LOCATION_ID for one
   * that belongs to neither (multi-store stage 5). Copied onto every Expense
   * the template generates (domain/expenses.ts's buildRecurringExpense).
   *
   * THE TEMPLATE IS WHERE THIS MATTERS MOST. Rent is the canonical recurring
   * expense and the canonical per-store cost; a template with no tag would
   * quietly post an untagged expense every single month, so the tag is asked
   * for once, at the template, rather than re-asked on every period.
   *
   * OPTIONAL, AND ABSENT MEANS "AS BEFORE" — templates created before this
   * generate untagged expenses exactly as they did, which read as the default
   * store (see domain/storeScope.ts) and can be retagged in the ledger.
   */
  locationId?: string;
}

export interface ActivityEntry {
  id: string;
  ts: number;   // epoch ms
  text: string; // e.g. "PHN-000021 sold to John"
}

// --- Users / roles / audit ---
/**
 * 'kiosk' is a DEVICE, not a person.
 *
 * It is the account the shared iPad by the door signs in as, and it exists to
 * be worthless if the iPad is stolen: it can read the punch roster and write
 * clock-in/out/break entries, and nothing else. It holds no permissions
 * (services/rbac.ts), never appears in payroll, is never counted as an
 * employee, and is deliberately absent from the PIN role hierarchy — a kiosk
 * account can never be assigned an app-unlock PIN, because it is not somebody
 * who unlocks a session.
 *
 * It is listed LAST on purpose: every exhaustive Record<Role, …> in the
 * codebase must name it explicitly, so adding it here is a compile error
 * anywhere it was forgotten rather than a silent fall-through to an
 * employee-shaped default.
 */
export type Role = 'owner' | 'manager' | 'employee' | 'technician' | 'kiosk';

/**
 * A PHOTO OF A DEVICE.
 *
 * Two kinds, and the difference matters to a customer:
 *   'stock' — fetched automatically from Wikimedia Commons for the model. It
 *             shows what an iPhone 13 Pro looks like, NOT what THIS one looks
 *             like, so wherever it is shown publicly it is labelled as such
 *             and carries its licence credit.
 *   'real'  — taken by staff, of the actual device. Labelled nothing, because
 *             it needs no caveat.
 *
 * ORDER IS MEANING: the first entry is the main photo, and "set as main" moves
 * it to the front. A real photo always sorts ahead of a stock one
 * (domain/devicePhotos.ts), so the moment somebody photographs the device the
 * placeholder drops behind without anybody deciding to remove it.
 */
export interface DevicePhoto {
  id: string;
  url: string;
  thumbUrl?: string;
  kind: 'stock' | 'real';
  /** Attribution required by the file's licence. Stored WITH the photo. */
  credit?: string;
  /** The Commons file page, so the licence can be checked later. */
  sourceUrl?: string;
  /**
   * The Commons file's title, e.g. "File:IPhone 15 Pro Blue.jpg".
   *
   * A stock photo is matched by searching a model name, and a loose name can
   * return the wrong handset. This makes a bad match visible and replaceable
   * rather than a mystery. Absent on every photo attached before it existed.
   */
  sourceTitle?: string;
  addedBy: string;
  addedAt: number;
}

export type Permission =
  | 'inventory.add' | 'inventory.edit' | 'inventory.delete'
  | 'sales.complete' | 'sales.void'   // sales.void = reverse a completed sale (owner + manager)
  | 'sales.return'                    // sales.return = process a return after the same-day void window (owner + manager)
  | 'cash.log'                        // cash.log = record a cash-out expense / owner withdrawal at the register (owner + manager + employee)
  | 'cash.reconcile'                  // cash.reconcile = view/manage the daily cash reconciliation report + variance (owner + manager)
  | 'dropoffs.manage'
  | 'repairs.manage'  // full repair management: create/delete, price, batches, customer
  | 'repairs.tech'    // technician-scoped: view + update repair work fields & status
  | 'repairs.performance' // view per-technician repair performance (owner + manager)
  /**
   * Custom PC builds (domain/pcBuild.ts) — the whole section.
   *
   * ITS OWN PERMISSION, held by EVERY human role including technicians. It
   * deliberately does not piggy-back on inventory.add: technicians do not hold
   * that, and technicians are usually the people actually building the
   * machines, so gating builds behind it locked out exactly the staff the
   * feature is for.
   *
   * It covers the full feature — create a build, add and edit parts, enter
   * part costs, log labour, move status, set the target/quote price, print the
   * spec sheet and the display card, and FINISH a shelf build (which creates
   * the inventory device for that build, and only that device — see
   * firestore.rules).
   *
   * What it does NOT grant: reading cost figures. That stays
   * reports.profit.detailed, per person, exactly as before. Entering a cost
   * and reading the shop's margins are different decisions.
   */
  | 'builds.manage'
  | 'reports.view'
  | 'reports.profit.summary'    // period totals (Dashboard revenue/profit cards) — manager default
  | 'reports.profit.detailed'   // full historical breakdowns + per-record cost/profit — owner default
  | 'users.manage'    // full user/role management (owner)
  | 'users.tech'      // manage technician accounts only (owner + manager)
  | 'users.pin'        // assign/update PINs for roles below the assigner (owner + manager; see domain/pin.ts canAssignPin)
  | 'security.manage'  // configure the auto-lock inactivity timer (owner + manager)
  | 'timeclock.use'   // clock in/out & take breaks (every active staff member)
  /**
   * EVERYTHING PAYROLL: the pay-period summary, hourly rates, gross pay,
   * approving a period, marking one paid, and staff bonuses. OWNER ONLY.
   *
   * It was owner + manager. The owner's decision: managers shouldn't see
   * hours or pay — the owner does all payroll management. With a second store
   * it matters more, because payroll is per PERSON across both shops and is
   * not store-scoped, so a manager at one store would be reading the other
   * store's staff wages.
   *
   * ENFORCED IN firestore.rules AND IN functions/src TOO, because neither of
   * those reads this string: the rules gate on `myRole()` and the Cloud
   * Functions keep their own copy of the payroll tier. All three are asserted
   * to agree in services/rbac.payrollOwnerOnly.test.ts.
   */
  | 'payroll.manage'
  /**
   * EDIT A SHIFT THAT IS WRONG — clock-in, clock-out and breaks — from the row
   * where the mistake is noticed. OWNER ONLY, like staffNotes.manage and
   * expenses.viewAll, and NOT granted to a manager by default.
   *
   * Why it is its own permission rather than part of payroll.manage: it was
   * drawn when a manager still held payroll.manage and could fix a forgotten
   * clock-out. Both are now owner-only, so the two no longer divide anybody's
   * access — the split is kept because the permissions mean different things
   * (reading pay versus rewriting a punch) and collapsing them would lose
   * that distinction for no gain.
   *
   * ENFORCED IN firestore.rules TOO, not only here: changing `clockIn` or
   * another person's `breaks` on an existing timeEntry requires the owner
   * role. The UI gate is a convenience; the rule is the boundary.
   */
  | 'payroll.editShifts'
  | 'closeout.view'   // end-of-day close-out summary (owner + manager)
  | 'audit.view' | 'backup.export' | 'settings.manage'
  | 'staffNotes.manage' // owner-only internal staff shoutout/notes log
  // The expense ledger is split into two permissions because entering spend
  // and BROWSING everyone's spend are different levels of trust — amounts are
  // cost/profit-sensitive data.
  | 'expenses.add'       // create an expense (owner + manager). A manager may also edit/delete their OWN entries.
  | 'expenses.viewAll';  // browse the full ledger, its totals + per-category breakdowns, and manage categories/recurring templates (owner only)

// One entry in a person's pay-rate history. `effectiveFrom` is a LOCAL
// YYYY-MM-DD: a shift is paid at the rate in force on its clock-in local date
// (domain/payRates.ts), never its UTC date, which would move a late-evening
// shift onto the next day for anyone west of UTC.
export interface RateChange {
  rate: number;
  effectiveFrom: string;  // YYYY-MM-DD, inclusive. '' means "from the start".
  setBy: string;          // uid of the owner who set it
  setAt: number;          // epoch ms
}

// Which alternating pay week somebody is on. 'A' is the workspace anchor;
// 'B' is the same schedule shifted by exactly 7 days.
export type PayGroup = 'A' | 'B';

/**
 * WHAT HAPPENS TO THE WEEK BETWEEN THE TWO GROUPS' SCHEDULES.
 *
 *   'separate' — the default and today's behaviour: the gap is paid as its own
 *                short catch-up period, so every period keeps its normal
 *                length.
 *   'folded'   — the gap's days are paid as part of this person's FIRST period
 *                in the new group, which therefore runs 21 days once.
 *
 * ABSENT MEANS 'separate', so every move recorded before this existed reads
 * correctly with no migration, and nothing changes for a workspace that never
 * asks for the fold.
 */
export type CatchUpTreatment = 'separate' | 'folded';

export interface PayGroupChange {
  group: PayGroup;
  effectiveFrom: string;  // YYYY-MM-DD — always a pay-period boundary
  setBy: string;
  setAt: number;
  /**
   * The owner's choice for this move's catch-up week. It lives HERE, on the
   * move itself, because the period it affects does not exist yet: pay periods
   * are derived from the group timeline on every render
   * (domain/payGroups.ts's payPeriodsForUser), so a decision held anywhere
   * else would be gone on reload. Absent = 'separate'.
   */
  catchUp?: CatchUpTreatment;
}

/* ---------------- Locations (multi-store, stage 1) ---------------- */

/**
 * ONE STORE.
 *
 * FlipThatTech is opening a second store in Mississauga — same company (Roxen
 * International Canada Inc.), one set of books, filterable by store. Not
 * separate entities.
 *
 * LOCATIONS ARE DATA, NOT A SETTINGS STRING. `settings.general.storeName` is a
 * single string that drives receipts; a second store needs something records
 * can POINT AT, so that renaming a store does not orphan its history and so a
 * later stage's transfers have something to reference. The settings string is
 * deliberately left alone and still drives receipts.
 *
 * NEVER HARD-DELETED. Deactivating hides a location from pickers and leaves
 * every record pointing at it intact and readable — a deleted location would
 * orphan devices, sales and shifts with no way to tell where they happened.
 */
export interface Location {
  id: string;
  /** What staff call it: "Brampton". Shown in pickers and, later, on receipts. */
  name: string;
  address?: string;
  /** False hides it from pickers. History pointing at it is untouched. */
  active: boolean;
  /**
   * The store a new record belongs to when nothing else says otherwise, and
   * the one existing data was backfilled to. Exactly one location carries it.
   */
  isDefault?: boolean;
  /**
   * DOES THIS STORE BUILD PCs? False hides the feature here. Builds pointing
   * at it are untouched — the same shape as `active` above: turning it off
   * hides something, it does not delete work.
   *
   * The owner's words were "PC building happens at Brampton. Mississauga
   * should not see the tab at all." That is a property of the SHOP, not of
   * each machine — which is why `PcBuild` still has no `locationId` and needs
   * none, and why no existing build has to be decided about.
   *
   * OPTIONAL AND ABSENT MEANS ON. Every store that exists today has no value
   * here, so nothing changes anywhere until the owner turns it off — and a
   * single-store workspace never has anything to turn off.
   */
  pcBuildsEnabled?: boolean;
  createdAt: number;
  createdBy?: string;
  updatedAt?: number;
}

/**
 * A COST THAT BELONGS TO THE COMPANY, NOT TO EITHER STORE.
 *
 * The owner's decision: rent, hydro and wages land on their own store, but
 * parts bought from Chinese suppliers are an expense rather than inventory and
 * belong to the company — as do the app's own running costs and the owner's
 * pay. These appear only in the COMBINED P&L, never in one store's.
 *
 * A sentinel rather than a real Location document, because it is not a place:
 * it has no address, nobody works there, and no device is ever at it. Used
 * only in `Expense.locationId`.
 */
export const COMPANY_LOCATION_ID = 'company';


export interface AppUser {
  id: string;            // Firebase Auth uid
  email: string;
  role: Role;
  workspaceId: string;   // the owning account's uid; all shop data lives under user_data/{workspaceId}
  disabled?: boolean;
  allowProfit?: boolean; // employee override to view profit-sensitive figures
  // The CURRENT pay rate — the rate in force today. Kept as a plain number so
  // every existing reader keeps working; `rateHistory` below is what makes a
  // raise stop repricing hours already worked. The two are written together
  // (domain/payRates.ts's applyRateChange) and must never drift apart.
  hourlyRate?: number;   // flat pay rate for the time clock; editable by owner only
  // Every rate this person has been on, and from when. Absent on staff whose
  // rate has never been changed — domain/payRates.ts treats that as one entry
  // effective from the beginning, so nothing needed migrating and nothing
  // changes for them until a rate is actually changed.
  rateHistory?: RateChange[];
  // Which alternating pay week this person is on (see domain/payGroups.ts).
  // Unset = 'A', so an untouched workspace behaves exactly as it did and every
  // existing pay-period record is a group A record without being rewritten.
  payGroup?: PayGroup;
  payGroupHistory?: PayGroupChange[];
  notifSeenTs?: number;  // newest activity ts this user has seen (per-user read state)
  lastLogin?: number;    // epoch ms (best-effort, updated client-side)
  createdAt?: number;
  // Auto-lock PIN — assigned by a manager/owner (see domain/pin.ts), used only to
  // unlock the inactivity lock screen. Hashed (PBKDF2-SHA256) + salted; the
  // plaintext PIN is never stored or transmitted.
  pinHash?: string;
  pinSalt?: string;
  pinIterations?: number;
  pinUpdatedAt?: number;      // epoch ms
  pinUpdatedBy?: string;      // uid of the manager/owner who set it
  pinUpdatedByEmail?: string;
  // KIOSK PUNCH PIN — a DIFFERENT credential from `pinHash` above, on purpose.
  // The unlock PIN opens this person's own dashboard session; this one only
  // identifies them at the shared door iPad. Keeping them separate means a
  // 6-digit code shoulder-surfed at the door cannot unlock anybody's session.
  // Exactly 6 digits (domain/pin.ts's KIOSK_PIN_LENGTH), hashed the same way.
  kioskPinHash?: string;
  kioskPinSalt?: string;
  kioskPinIterations?: number;
  kioskPinUpdatedAt?: number;
  kioskPinUpdatedBy?: string;
  kioskPinUpdatedByEmail?: string;
  /**
   * WHICH STORE THIS KIOSK DEVICE *IS* — set on the kiosk account only.
   *
   * Multi-store stage 3. A shift's location comes from the KIOSK it was
   * punched on, never from the person: staff work both stores and their hours
   * split automatically with nobody choosing anything. Brampton's iPad stamps
   * Brampton; Mississauga's stamps Mississauga.
   *
   * DELIBERATELY A DIFFERENT FIELD FROM `locationIds` BELOW, and the two must
   * stay independent. `locationIds` says which TILL a person may touch (stage
   * 2). This says where a device's punches land. Deriving one from the other
   * would mean a person's store list silently decided where their hours were
   * filed, which is exactly what the owner ruled out.
   *
   * ONE STORE, not a list: an iPad is bolted to one wall in one shop.
   *
   * OWNER-SET ONLY, and server-enforced without a rules change: the only
   * branch in firestore.rules that may write arbitrary fields on a user
   * document is the owner's, and a kiosk's own self-update branch is
   * `hasOnly(['lastLogin', 'notifSeenTs'])` — so the device cannot change
   * which store it claims to be. That is the whole integrity of the feature.
   *
   * ABSENT = UNCONFIGURED, and an unconfigured kiosk REFUSES TO PUNCH rather
   * than stamping the default store. Silently filing Mississauga's first week
   * into Brampton would not be noticed until payroll; a kiosk that will not
   * punch is noticed in a minute.
   */
  kioskLocationId?: string;
  /**
   * The store's name at the time it was set — denormalized so the punch
   * screen can SHOW which shop it is without the kiosk reading the store
   * list. A kiosk subscribes to exactly two collections and this stage does
   * not make it three (domain/kiosk.ts says why, and what it costs: rename a
   * store and the iPad shows the old name until the owner re-saves the
   * device's store. The id, which is what hours are stamped with, is never
   * stale, and the owner's Users screen flags the mismatch).
   */
  kioskLocationName?: string;
  /**
   * WHICH STORES THIS PERSON WORKS AT — a LIST, never one store.
   *
   * Staff cover both shops, so a single-store field would have been wrong the
   * first week somebody filled in a shift across town. It decides which
   * store's cash drawer and records they act on in the app
   * (domain/locations.ts's permittedLocations).
   *
   * ABSENT OR EMPTY IS NOT A LOCKOUT — it means the DEFAULT store, which is
   * what every account holds until the owner sets one deliberately. The owner
   * always holds every store regardless of what this says.
   *
   * It has NOTHING to do with pay. Hours come from the kiosk somebody punches
   * in at, and a pay period aggregates both stores; see
   * LOCATION_ACCESS_NOT_PAYROLL, which is the sentence the Users screen shows.
   *
   * OWNER-SET ONLY. No manager-writable branch in firestore.rules names this
   * field, so a manager cannot grant themselves — or anyone — another store.
   */
  locationIds?: string[];
}

/**
 * The ONLY thing the punch screen is allowed to read about a person.
 *
 * Lives in its own `kioskStaff` collection rather than being read off
 * `users/{uid}`, because a device sitting unattended by the front door must
 * not be able to read wages, roles, emails or anything else personal — and
 * `users` carries all of that. This holds the bare minimum to draw a name
 * tile and check a PIN, and nothing more.
 *
 * Written SERVER-SIDE ONLY (functions/src/kioskStaff.ts, via the Admin SDK)
 * and kept in sync whenever a kiosk PIN is set or cleared, an account is
 * disabled or re-enabled, or a name changes. firestore.rules allows no client
 * write to it at all, ever.
 */
export interface KioskStaff {
  id: string;            // === uid, so the doc id is the person's uid
  uid: string;
  displayName: string;   // what the tile shows — never the email
  workspaceId: string;
  active: boolean;       // false hides the tile without deleting the record
  // The kiosk PIN triple, mirrored from users/{uid}. A hash, never a PIN.
  pinHash: string;
  pinSalt: string;
  pinIterations: number;
  updatedAt: number;
}

export interface WorkspaceInvite {
  id: string;            // lowercased email
  email: string;
  workspaceId: string;
  role: Role;
  invitedBy?: string;
  createdAt?: number;
}

export interface AuditEntry {
  id: string;
  ts: number;            // epoch ms
  userId: string;
  userEmail: string;
  action: string;        // e.g. 'inventory.add', 'sale.complete', 'user.role_change'
  // 'inventory' | 'accessory' | 'sale' | 'customer' | 'runner' | 'settlement' | 'user' | 'backup'
  // ('runner' is a legacy STORED entityType string for device buyers — kept so
  // historical audit entries keep resolving; see domain/audit.ts.)
  entityType: string;
  entityId?: string;
  before?: any;
  after?: any;
}

// Internal-only, owner-visible running log of quick notes about staff (e.g. a
// shoutout for handling a tough situation well). Free text + timestamp only —
// deliberately no rating, category, or approval workflow.
export interface StaffNote {
  id: string;
  ts: number;             // epoch ms
  text: string;
  authorId: string;
  authorEmail: string;
}

export interface SalesLine {
  inventoryId?: string;
  kind: ItemKind;
  name: string;
  sku?: string;
  quantity: number;
  unitPrice: number;
  deviceType?: DeviceType; // for device lines — used by analytics categorization
                           // when the line can't be resolved to an inventory item
                           // (e.g. a custom device sale)
  // Snapshot of the device's InventoryItem.listedPlatforms at the moment it sold
  // (before the sale clears the live field to []) — lets voidSale/returnSale
  // restore it if the sale is reversed, instead of silently losing the fact
  // that the device might still be listed live elsewhere.
  listedPlatforms?: ListingPlatform[];
  // THE WARRANTY THE SHOP GIVES ON THIS LINE (domain/warranty.ts).
  //
  // Stamped at checkout from settings.operations.deviceWarrantyDays /
  // accessoryWarrantyDays, per line, and overridable in the cart. Both are
  // OPTIONAL and absent on every sale written before this existed — such a
  // sale reads exactly as it always did, and is reported as "no warranty
  // recorded" rather than being retro-fitted with one the customer was never
  // promised.
  //
  // `warrantyUntil` is a LOCAL YYYY-MM-DD (domain/dates.ts) — a UTC round-trip
  // would shift an evening sale's expiry to the next day.
  warrantyDays?: number;
  warrantyUntil?: string;
  // A CUSTOMER PC ORDER's warranty starts at PICKUP, not at the deposit, so
  // the 90 days begins when they take the machine home. The line is stamped
  // with this flag at deposit time and the dates are filled in at layaway
  // completion (domain/warranty.ts's stampPickupWarranty).
  warrantyStartsAtPickup?: boolean;
  // This line went out BELOW the device's minimum price (domain/priceFloor.ts).
  // Warned at the till, never blocked; the owner reviews it afterwards.
  belowFloor?: boolean;
  // The floor and the cost AS THEY WERE at the moment of sale. Both depend on
  // settings and on the device's recorded cost, and both can change later, so
  // the review list reads these rather than recomputing and quietly restating
  // history. OWNER-VISIBLE ONLY — trimmed for a manager on the way out.
  floorAtSale?: number;
  costAtSale?: number;
}

export interface SalesTransaction {
  id: string;
  date: string;            // YYYY-MM-DD (LOCAL calendar date — see domain/dates.ts)
  // When the sale was actually rung up (epoch ms). `date` alone can't say
  // whether a sale landed before or after the drawer was counted, which is what
  // the reconciliation screen needs to explain a post-close cash difference
  // (see domain/reports.ts's cashSalesAfterClose). Absent on rows written
  // before this field existed.
  createdAt?: number;
  customerId?: string;
  customerName: string;
  customerPhone?: string;
  customerEmail?: string;
  paymentMethod?: 'cash' | 'card' | 'mixed' | 'etransfer';
  cashAmount?: number;
  cardAmount?: number;
  etransferAmount?: number;
  platformName?: string;
  subtotal: number;
  tax: number;
  platformFee: number;
  // What it cost to SHIP this sale to the buyer — postage, packaging, a
  // courier label. A flat dollar amount, not a percentage: shipping is
  // not proportional to price.
  //
  // Deliberately SEPARATE from platformFee. They are two different costs
  // on an online sale (the marketplace's commission, and getting the box
  // to the customer), and cramming shipping into the fee percentage
  // inflates it into a number that means nothing.
  //
  // A COST, never a price reduction: `subtotal`, `tax` and `totalPaid`
  // are all untouched by it — only `netProfit` is reduced. Lowering the
  // sale price to "absorb" shipping would misstate both revenue and
  // sales tax, which is exactly what this field exists to avoid.
  //
  // Absent on in-store sales (the overwhelming majority), so every
  // historical transaction reads as 0 with no migration.
  shippingCost?: number;
  purchaseCost: number;
  repairCost: number;
  totalCost: number;
  totalPaid: number;            // grand total due (subtotal + tax). NOT reduced by a deposit.
  netProfit: number;
  // Layaway / deposit: when a customer pays part now and owes the rest later,
  // `deposit` is what was actually collected and `balanceOwing` is what remains.
  // Both are absent on a normal fully-paid sale (mirrors repairs' deposit pattern).
  deposit?: number;
  balanceOwing?: number;
  lines: SalesLine[];
  notes?: string;
  // Set when this sale is a repair checkout routed through Quick Sale — links the
  // transaction back to its Repair. Lets analytics attribute the money to Repairs
  // (not devices/accessories) and avoid double-counting the same repair.
  repairId?: string;
  // Voiding (same-day mistake) and returning (later refund) both keep the record
  // for audit history rather than deleting it. Absent status = a normal completed
  // sale (legacy rows have no field).
  status?: 'completed' | 'voided' | 'returned';
  voidedAt?: number;       // epoch ms
  // WHO RANG IT. Stamped in App from the AUTHENTICATED user, never from
  // anything the checkout payload carried in. Optional, so every sale written
  // before this reads unchanged and simply shows no seller — never guessed at.
  soldBy?: string;
  soldByEmail?: string;
  voidedBy?: string;       // uid of the owner/manager who voided it
  voidedByEmail?: string;
  // Return details (status === 'returned'). refundAmount = amount actually
  // collected (deposit for a layaway, totalPaid otherwise) − restockingFee —
  // see domain/pos.ts's collectedOnSale.
  returnedAt?: number;         // epoch ms
  returnedBy?: string;         // uid of the owner/manager who processed the return
  returnedByEmail?: string;
  restockingFee?: number;      // fee withheld from the refund (0 / absent = full refund)
  refundAmount?: number;       // actual amount refunded to the customer
  // WHERE the refund money came from, recorded on void and on return alike.
  // `refundSplits` is the itemized truth (one entry per source); `refundPaidFrom`
  // is the single-source shorthand, set only when the whole refund came from one
  // place, so the common case reads without unpacking an array.
  //
  // BOTH OPTIONAL BY DESIGN. Every sale voided or returned before this existed
  // has neither, and is still read exactly as it always was: the refund is
  // assumed to have gone back the way the sale was paid (domain/pos.ts's
  // impliedRefundSplits). Nothing stored is migrated or reinterpreted.
  refundPaidFrom?: RefundPaidFrom;
  refundSplits?: RefundSplit[];
  // Layaway completion (domain/layaway.ts): every payment collected AFTER the
  // original checkout, against `balanceOwing`. Each one is independently
  // receiptable. `deposit` (above) always reflects the running total collected
  // so far — this array is the itemized history behind that number, not a
  // second source of truth for it.
  balancePayments?: BalancePayment[];
  // Stamped the moment `balanceOwing` reaches 0 through a balance payment —
  // i.e. only for a sale that started as a layaway. A sale paid in full at
  // checkout never has this set (it never had a balance to begin with).
  layawayCompletedAt?: number;
  /**
   * WHERE IT SOLD. The owner's decision: sale profit belongs to the store the DEVICE was at, and an online sale follows the device.
   *
   * Multi-store stage 1 — see Location.
   *
   * OPTIONAL, AND ABSENT MEANS "AS BEFORE". Every record written before the
   * second store existed has none, and nothing in the app branches on it yet —
   * which is what makes this stage invisible and reversible. The backfill
   * (services/firestoreDb.ts's backfillLocationIds) assigns Brampton to the
   * rows that predate the split, and only ever to rows with no location.
   */
  locationId?: string;
}

/** One payment collected against a layaway's balanceOwing, after the original checkout. */
export interface BalancePayment {
  id: string;
  amount: number;               // this payment's amount, whatever the method
  paymentMethod: 'cash' | 'card' | 'mixed' | 'etransfer';
  cashAmount?: number;          // only meaningful when paymentMethod === 'mixed'
  cardAmount?: number;
  etransferAmount?: number;
  date: string;                 // YYYY-MM-DD, backdatable the same way a sale's date is
  at: number;                   // epoch ms, when this payment was actually recorded
  by?: string;                  // uid of the staff member who took it
  byEmail?: string;
}

export interface AppData {
  inventory: InventoryItem[];
  notes: Note[];
  tasks: Task[];
  // `runners`: the backup JSON's field name, deliberately UNCHANGED. It mirrors
  // the Firestore collection name (also still `runners` — see COLLECTIONS in
  // services/firestoreDb.ts) so every backup file ever exported still restores
  // losslessly. The concept is "device buyer"; only the storage key is legacy.
  runners?: DeviceBuyer[];
  dropOffs?: DropOff[];
  settlements?: Settlement[];
  customers?: Customer[];
  salesTransactions?: SalesTransaction[];
  repairs?: Repair[];
  repairBatches?: RepairBatch[];
  skuCounters?: Record<string, number>; // monotonic per-prefix SKU counters
  activityLog?: ActivityEntry[];
}

export type ViewState = 'dashboard' | 'analytics' | 'reports' | 'entry' | 'edit' | 'grid' | 'notes' | 'ai' | 'pos' | 'quickpurchase' | 'dropoff' | 'repairs' | 'customers' | 'users' | 'audit' | 'settings' | 'timeclock' | 'closeout' | 'layaways' | 'pcbuilds' | 'receipts' | 'offers';

// A single cash movement in a day's drawer, logged as part of reconciliation:
// a manual cash-in (top-up / tip / off-sale payment), a paid cash expense, or an
// owner withdrawal / till pull. `amount` is always a positive dollar figure; the
// list it lives in (cashIn vs cashOut vs withdrawals) decides its sign in the
// expected-cash math. Its date and recorder come from the parent record.
export interface CashDrawerEntry {
  id: string;
  amount: number;          // dollars moved (always positive)
  note?: string;           // reason / note
  // WHO moved the money, WHEN, and WHY. A $200 cash-out used to be an amount
  // and nothing else, which made a shortfall untraceable.
  //
  // EVERY FIELD IS OPTIONAL, and that is the point: entries written before
  // this existed have none of them and keep working unchanged. They display
  // as "unattributed" and are never back-filled — a guess on the page used to
  // work out where money went is worse than an honest gap.
  at?: number;             // epoch ms the movement was recorded
  by?: string;             // uid of the authenticated user who recorded it
  byEmail?: string;
  source?: string;         // the write path (see domain/dayLedger.ts)
  refType?: 'sale' | 'expense' | 'settlement' | 'dropoff' | 'bonus' | 'purchase' | 'layaway' | 'manual';
  refId?: string;          // the underlying record, so the trail can link to it
  /**
   * A BOOKKEEPING ENTRY RATHER THAN A TILL MOVEMENT.
   *
   * Both kinds are shown in the Money Trail — nothing is invisible — and both
   * are EXCLUDED from the day's expected-vs-counted arithmetic, for reasons
   * that differ but land in the same place:
   *
   *  - 'closeRemoval': cash taken to the bank / the owner AT CLOSE, after the
   *    till was counted. It really left, but it left after the count, so it
   *    cannot be part of what the count was measured against. It is carried
   *    instead by the next day's opening float (see drawerCarryOver).
   *  - 'floatCorrection': no cash moved at all. The recorded float was wrong
   *    and an owner put it right; the entry is the audit record of that.
   *
   * Absent on every ordinary entry, and on every entry written before this
   * existed — so nothing about existing days changes.
   */
  adjustment?: 'closeRemoval' | 'floatCorrection';
}

/**
 * CASH PHYSICALLY CARRIED FROM ONE STORE TO THE OTHER.
 *
 * The POSITION between the stores is derived, never stored (see
 * domain/interStore.ts): accepting a store-funded drop-off empties one till
 * and settling it fills another, and the gap between them is a fact about the
 * settlements, recomputed every time it is read so it cannot drift.
 *
 * THIS IS THE OPPOSITE — AN EVENT, which nothing can derive. Somebody took
 * notes out of the Brampton drawer and put them in the Mississauga drawer. It
 * is stored because it happened, it is stamped with who recorded it because
 * cash moved, and it is never written automatically: a derivation that
 * adjusts a drawer on its own is how a cash count stops being evidence.
 *
 * The two drawer entries themselves are ordinary cash-out and cash-in
 * movements on the two days' drawers, exactly as any other movement — this
 * record is what says the two halves are one journey.
 */
export interface InterStoreTransfer {
  id: string;
  date: string;              // YYYY-MM-DD the cash actually moved
  fromLocationId: string;    // the store that was holding it
  toLocationId: string;      // the store it belongs to
  amount: number;            // always positive — the direction is the two ids
  note?: string;
  // Who recorded it, stamped from the authenticated user, never client-supplied.
  recordedBy?: string;
  recordedByEmail?: string;
  recordedAt?: number;
}

// A saved cash-drawer record — ONE PER STORE PER CALENDAR DAY. It can
// be in two states: OPEN (a starting float was set and/or movements logged, but
// not yet counted) or RECONCILED (counted + closed at end of day). `openedAt`
// marks a real start-of-day open; `reconciledAt` marks a real end-of-day count —
// so a bare cash movement is never mistaken for a completed reconciliation.
// Expected ending cash = openingFloat + cashSales + Σ cashIn − Σ cashOut − Σ withdrawals.
export interface CashReconciliation {
  /**
   * `{YYYY-MM-DD}__{locationId}` — one drawer per store per day.
   *
   * It used to be the bare date, which meant two stores collided on the same
   * document on the same day and one store's float, movements and count
   * silently overwrote the other's. See domain/drawerKey.ts for the key
   * scheme, and for why records written before that stage keep their bare-date
   * ids instead of being re-keyed (a bare id is the DEFAULT store's).
   */
  id: string;
  date: string;            // YYYY-MM-DD
  openingFloat?: number;   // starting cash in the drawer at open
  cashSales?: number;      // cash taken in from that day's sales
  cashIn?: CashDrawerEntry[];       // manual cash added (top-ups, tips, off-sale payments)
  cashOut?: CashDrawerEntry[];      // cash expenses paid out of the drawer
  withdrawals?: CashDrawerEntry[];  // owner pulls / bank deposits
  expectedCash: number;    // computed expected ENDING cash
  countedCash?: number;    // actual counted cash at close (absent until reconciled)
  /**
   * How much of the count was LEFT IN the drawer for tomorrow, set at close.
   *
   * The rest was taken out, and is recorded as a 'closeRemoval' entry. This is
   * what the next day opens with — NOT the raw count. Without it every day's
   * takings rolled into the next day's float and the float snowballed: a phone
   * shop does not start the morning with $11,865 in the till.
   *
   * ABSENT on every day closed before this existed, and those days deliberately
   * still carry their full count forward, exactly as they did. History does not
   * shift.
   */
  leftInDrawer?: number;
  variance: number;        // countedCash − expectedCash (+ over, − short); 0 until counted
  note?: string;           // explanation of a variance (required when over/short)
  // Start-of-day open (drawer float set explicitly, not silently defaulted).
  openedAt?: number;       // epoch ms
  openedBy?: string;       // uid
  openedByEmail?: string;
  // End-of-day reconciliation (counted + closed). Absent = still open.
  reconciledAt?: number;   // epoch ms
  reconciledBy?: string;   // uid
  reconciledByEmail?: string;
  recordedBy: string;      // uid of whoever last touched the record
  recordedByEmail?: string;
  recordedAt: number;      // epoch ms (last touch)
  /**
   * WHICH STORE'S DRAWER. Added now, unused now: stage 2 makes drawers per-store, and adding the field later would mean a second migration over every day's record.
   *
   * Multi-store stage 1 — see Location.
   *
   * OPTIONAL, AND ABSENT MEANS "AS BEFORE". Every record written before the
   * second store existed has none, and nothing in the app branches on it yet —
   * which is what makes this stage invisible and reversible. The backfill
   * (services/firestoreDb.ts's backfillLocationIds) assigns Brampton to the
   * rows that predate the split, and only ever to rows with no location.
   */
  locationId?: string;
}

// --- Time clock / payroll ---
// Simple shift + break tracking used by the Time Clock tab. All timestamps are
// epoch ms. Pure hours/pay math lives in domain/timeclock.ts; Firestore I/O in
// services/firestoreDb.ts.
export type BreakReason = 'lunch' | 'personal' | 'bank' | 'other';

export interface TimeBreak {
  id: string;
  start: number;          // epoch ms
  end?: number;           // epoch ms; undefined while the break is ongoing
  reason: BreakReason;
  note?: string;          // optional free text — only offered for the 'other' reason
}

/**
 * ONE FIELD CHANGED BY ONE EDIT, before and after.
 *
 * `field` is 'clockIn' | 'clockOut' (times, in `from`/`to`) or 'break' (a
 * break added, edited or removed, in `fromBreak`/`toBreak`). A break's own id
 * is carried so two edits to the same break can be followed through the
 * history rather than read as two unrelated ones.
 *
 * Absent `from`/`fromBreak` means there was nothing before (an open shift's
 * clock-out, a break being added); absent `to`/`toBreak` means there is
 * nothing after (a break being removed). Firestore drops undefined fields
 * (services/firestoreDb.ts's clean), so "absent" is what actually lands.
 */
export interface TimeEntryFieldChange {
  field: 'clockIn' | 'clockOut' | 'break';
  from?: number;          // clockIn/clockOut only — epoch ms before
  to?: number;            // clockIn/clockOut only — epoch ms after
  breakId?: string;       // break only
  change?: 'added' | 'edited' | 'removed';  // break only
  fromBreak?: TimeBreak;  // break only — absent when it was added
  toBreak?: TimeBreak;    // break only — absent when it was removed
}

/**
 * A manual correction to a shift. Corrections are appended, never overwritten
 * in place, so the original punch stays visible alongside who changed it and
 * when.
 *
 * TWO SHAPES LIVE HERE, AND BOTH STAY READABLE. Every correction written
 * before shift editing existed records only a clock-out, in `fromClockOut` /
 * `toClockOut`. A shift edit records `changes` instead, which can carry a
 * clock-in, a clock-out and any number of break changes from one save.
 * `toClockOut` is therefore optional: an edit that moved only the clock-in has
 * no clock-out to report, and inventing one would put a number in the history
 * that nobody entered. There is NO MIGRATION — read both through
 * domain/timeclock.ts's `correctionLines`, which is the one place that knows
 * about the two shapes.
 */
export interface TimeEntryCorrection {
  correctedBy: string;        // owner/manager uid who made the correction
  correctedByEmail?: string;
  correctedAt: number;        // epoch ms
  fromClockOut?: number;      // the value before this correction (undefined = was still open)
  toClockOut?: number;        // the corrected value — LEGACY SHAPE ONLY (see above)
  note?: string;
  changes?: TimeEntryFieldChange[];  // the shift-edit shape; every field this save touched
}

export interface TimeEntry {
  id: string;
  userId: string;         // the staff member's uid (owner of this shift)
  userEmail?: string;     // denormalized for the payroll summary display
  clockIn: number;        // epoch ms
  clockOut?: number;      // epoch ms; undefined while the user is still clocked in
  breaks: TimeBreak[];
  note?: string;
  createdAt?: number;
  corrections?: TimeEntryCorrection[]; // history of manual clock-out corrections, oldest first
  // Where this punch came from. Absent = the in-app Time Clock on someone's
  // own signed-in session (every entry written before the kiosk existed).
  // 'kiosk' = the shared iPad by the door. Recorded so a door punch and a
  // phone punch are told apart in the Time Clock view and the audit log —
  // they carry different trust, and the owner should be able to see which.
  source?: 'kiosk';
  /**
   * WHERE THE SHIFT WAS WORKED. Multi-store stage 3 fills it.
   *
   * STAMPED AT CLOCK-IN AND FIXED FOR THE LIFE OF THE SHIFT. It is never
   * re-read at clock-out: a shift belongs to where it started, and re-reading
   * would let a device reconfigured mid-shift rewrite history. Breaks belong
   * to their shift and carry no location of their own. A manager's clock-out
   * correction changes times and nothing else.
   *
   * OPTIONAL, AND ABSENT MEANS "AS BEFORE" — every record written before the
   * second store existed has none, and reads as the DEFAULT store, which is
   * what stage 1's backfill assigned them anyway.
   */
  locationId?: string;
  /**
   * WHO SAID SO — a device, or the person being paid.
   *
   *   'kiosk'         — stamped by the iPad the punch was made on. The device
   *                     cannot change which store it is (see AppUser's
   *                     kioskLocationId), so this is EVIDENCE.
   *   'self_selected' — chosen by the person in the app's own Clock In, from
   *                     the stores they work at. This is a CLAIM.
   *
   * The distinction is recorded rather than inferred, and is surfaced at
   * payroll beside missed clock-outs and corrections. It cannot be derived
   * from `source`: every entry written before stage 3 has no `source` AND a
   * backfilled location nobody self-selected, so deriving it would label the
   * whole of history as self-chosen. ABSENT on all of those, which is the
   * truth — nobody chose it, a migration assigned it.
   */
  locationSource?: 'kiosk' | 'self_selected';
}

// A record-keeping acknowledgment that an owner reviewed/paid an employee for a
// pay period. This moves no money — it just marks the period as signed off so it
// isn't re-reviewed or double-counted. Snapshots the numbers at sign-off time.
export interface PayPeriodPaid {
  id: string;             // `${userId}__${periodStart}` — idempotent per user + period
  userId: string;
  periodStart: string;    // YYYY-MM-DD (inclusive)
  periodEnd: string;      // YYYY-MM-DD (inclusive)
  markedBy: string;       // owner uid who signed off
  markedByEmail?: string;
  markedAt: number;       // epoch ms
  hours: number;          // hours snapshot at sign-off
  gross: number;          // gross pay snapshot at sign-off
  rate: number;           // hourly rate snapshot at sign-off
  // The pay group and period kind these figures were computed under, so a
  // record stays readable after the person moves groups. Absent on records
  // written before pay groups existed — all of which are group A regulars.
  payGroup?: PayGroup;
  periodKind?: 'regular' | 'catchup' | 'folded';
  // Hours split by the rate each was earned at, when a raise fell inside the
  // period (domain/payRates.ts). Absent when one rate applied throughout.
  rateSegments?: { rate: number; hours: number; gross: number }[];
}

// A distinct, EARLIER step than PayPeriodPaid: the manager/owner reviewed one
// employee's numbers for a period and signed off that they're correct —
// before any money changes hands. Same idempotent-key shape and snapshot
// discipline as PayPeriodPaid, in its own collection so "approved" and
// "paid" are two independently-trackable states (a period can be approved
// without being paid yet, but never paid without having been approved —
// enforced in App.tsx's handleMarkPaid).
export interface PayPeriodApproval {
  id: string;              // `${userId}__${periodStart}` — idempotent per user + period
  userId: string;
  periodStart: string;     // YYYY-MM-DD (inclusive)
  periodEnd: string;       // YYYY-MM-DD (inclusive)
  approvedBy: string;      // owner/manager uid (payroll.manage tier)
  approvedByEmail?: string;
  approvedAt: number;      // epoch ms
  hours: number;           // hours snapshot at approval time
  gross: number;           // gross pay snapshot at approval time
  rate: number;            // hourly rate snapshot at approval time
  // The paid-break reasons in force when these figures were computed. Stored
  // so that "this period was approved under a different setting" is DETECTED
  // rather than guessed: approvals written before this field existed leave it
  // undefined, which means unknown, and no claim is made about them.
  paidBreakReasons?: BreakReason[];
  /**
   * The paid-break CAP in force when these figures were computed, in minutes;
   * 0 or absent means no cap was set. Snapshotted for the same reason as the
   * reason list beside it: a later change to the cap retroactively changes
   * what every unapproved shift is worth, and "approved under a different
   * setting" has to be DETECTABLE on the period rather than guessed.
   *
   * Absent on every approval written before the cap existed, which reads as
   * no cap — and that is the truth, because there was none.
   */
  paidBreakCapMinutes?: number;
  // Same three as PayPeriodPaid — see its comments.
  payGroup?: PayGroup;
  periodKind?: 'regular' | 'catchup' | 'folded';
  rateSegments?: { rate: number; hours: number; gross: number }[];
}

// Where a bonus was actually paid from. Deliberately the same vocabulary as
// RefundPaidFrom, minus 'card' (nobody pays staff by taking a card payment) —
// so "store cash vs the owner's own cash" means one thing across the app, and
// only 'store_cash' ever moves the till.
export type BonusPaidFrom = 'store_cash' | 'personal' | 'etransfer' | 'other';

/**
 * A one-off payment to a staff member on top of their hours.
 *
 * WHY THIS IS ITS OWN RECORD AND NOT AN EXPENSE. `PayPeriodPaid`/
 * `PayPeriodApproval` gross is strictly hours × rate — there is nowhere in
 * them for a bonus. The obvious workaround, logging it as a "Wages" expense,
 * silently loses the money: the Wages category is `excludeFromPL: true` (it
 * exists for visibility, and is excluded to avoid double-counting hourly
 * payroll, which the P&L already subtracts from the pay-period records). So a
 * bonus entered that way NEVER reduced net profit. That is a real hole, and
 * this record is what closes it: bonuses get their own P&L line, counted once,
 * dated by `date`.
 *
 * A bonus may be attached to a pay period (`payPeriodStart`) or stand alone —
 * "on the side" is how these are usually paid, and forcing one into a period
 * it wasn't part of would misstate that period.
 */
export interface StaffBonus {
  id: string;
  userId: string;
  userEmail: string;        // snapshot, so a deleted/renamed account still reads
  amount: number;
  date: string;             // YYYY-MM-DD — the day it was paid; what the P&L dates it by
  reason: string;
  paidFrom: BonusPaidFrom;
  // The pay period this belongs to, when it was attached to one. Absent = a
  // standalone bonus, not tied to any period.
  payPeriodStart?: string;  // YYYY-MM-DD
  createdBy: string;        // owner uid — stamped from the authenticated user
  createdByEmail?: string;
  createdAt: number;        // epoch ms
}

// --- Repairs ---
// 'internal' = a device the shop owns and is refurbishing before resale (no
// customer involved); links back to the InventoryItem via `inventoryId`.
export type RepairType = 'retail' | 'wholesale' | 'internal';

// A single part used on a repair (screen, battery, charging port, …). Structured
// breakdown of the repair's parts cost for accurate per-repair margin tracking.
export interface RepairPart {
  id: string;
  name: string;       // e.g. "OLED screen", "Battery"
  unitCost: number;   // cost per unit (what the shop paid)
  quantity: number;   // units used (default 1)
}

// Status set. `completed` is retained for backward compatibility with existing
// records; `picked_up` is the technician-workflow terminal (device returned).
export type RepairStatus =
  | 'received' | 'diagnosing' | 'waiting_approval' | 'waiting_parts'
  | 'in_repair' | 'testing' | 'ready_pickup' | 'completed' | 'picked_up' | 'cancelled';

export interface RepairCosmetic {
  checks: string[]; // selected from a predefined cosmetic checklist
  notes?: string;
}

// Mirrors DropOff's `PaidBy` for the same "who actually handed over the cash"
// question, applied to a wholesale device ticket's purchaseCost instead of a
// drop-off's purchasePrice. 'store' hits the cash drawer at ticket creation
// (see domain/autoInventory.ts's autoInventoryPurchaseDrawerEffect); 'personal'
// never touches it.
export type RepairPurchasePaidBy = 'store' | 'personal';

export interface Repair {
  id: string;
  repairNumber: string;         // e.g. RPR-000123
  type: RepairType;
  batchId?: string;             // set for wholesale devices → repairBatches/{id}
  // Per-ticket opt-in into auto-inventory (domain/autoInventory.ts) — only
  // offered/meaningful when the ticket's batch is private (RepairBatch.private,
  // see isPrivateBatch). Off by default: even under a private batch, a device
  // is only auto-added to inventory when this is explicitly turned on for that
  // specific ticket, not for every device under the batch.
  wantsAutoInventory?: boolean;
  // → inventory/{id}. Set for internal repairs (the device being refurbished),
  // AND for a wholesale device ticket created under a private batch with
  // wantsAutoInventory on (see domain/autoInventory.ts) — either a freshly
  // auto-created record, or an existing one this ticket got attached to by
  // IMEI/serial match.
  inventoryId?: string;
  // Auto-inventory bookkeeping (only set when inventoryId was resolved via
  // domain/autoInventory.ts, not for a manually-linked internal repair):
  // whether THIS ticket is the one that auto-created inventoryId (vs attached
  // to an existing record), and the matched record's status just before this
  // ticket touched it — kept so a manual revert is always possible.
  inventoryAutoCreated?: boolean;
  inventoryPreviousStatus?: DeviceStatus;
  // What this device cost to acquire — only meaningful (and shown) for a
  // wholesale device ticket under an auto_inventory batch: flows into the
  // auto-created inventory record's purchaseCost instead of it defaulting to
  // 0, so profit-at-sale reflects the real cost. Blank/omitted defaults to 0
  // (some personal devices genuinely have no traceable cost). Only applied
  // when THIS ticket is the one that auto-creates the inventory record
  // (inventoryAutoCreated === true) — never overwrites an existing record's
  // cost basis on a later ticket that merely attaches to it.
  purchaseCost?: number;
  /**
   * WHERE THE DEVICE CAME FROM — the same `boughtFrom` the inventory record
   * carries, asked at intake because this is the only moment anybody knows.
   *
   * The created record's `boughtFrom` was a hardcoded empty string, so a
   * device bought from the public arrived with no source at all and nothing
   * afterwards could say where it came from. Free text, matching the
   * expand-form field: the seller-customer link (`boughtFromCustomerId` /
   * `boughtFromPhone` on InventoryItem) is a counter flow with its own picker
   * and is deliberately not duplicated here.
   *
   * Applied only when THIS ticket auto-CREATES the record, exactly like
   * `purchaseCost` above — an attach never rewrites an existing device's
   * source.
   */
  boughtFrom?: string;
  // Whether that purchase cost came out of store cash (logs a cash-out entry
  // against the day's drawer at ticket creation, same drawer-effect pattern as
  // domain/dropoffs.ts's dropOffAcceptDrawerEffect) or was paid personally /
  // outside store cash (purchaseCost still applies to the inventory record,
  // the drawer is just never touched). Mirrors DropOff's paidBy pattern.
  purchasePaidBy?: RepairPurchasePaidBy;
  createdAt: number;            // epoch ms
  date: string;                 // YYYY-MM-DD (date created)

  // Customer (retail) — link + snapshot
  customerId?: string;
  customerName?: string;
  customerPhone?: string;
  customerEmail?: string;

  // Device
  deviceType?: DeviceType;
  brand?: string;
  model?: string;
  storage?: string;
  color?: string;
  imei?: string;
  carrier?: string;
  passcode?: string;
  /**
   * PHONE-SHAPED DEVICE ATTRIBUTES, asked at intake when the ticket is adding
   * the device to inventory, and carried onto the created record so a device
   * born from a repair is indistinguishable from one added directly.
   *
   * Same field names, same shapes and the same per-type rules as
   * InventoryItem: battery health is for the types `hasPhoneFields` covers,
   * and condition is not on a laptop by the owner's earlier decision
   * (domain/deviceSpecs.ts's `hasCondition`) — that rule is read from there,
   * never restated.
   */
  batteryHealth?: string;
  condition?: string;

  // Repair detail
  issue: string;
  cosmetic?: RepairCosmetic;
  internalNotes?: string;
  customerNotes?: string;

  // Technician-facing work log (editable by technicians).
  techNotes?: string;        // technician notes
  diagnostics?: string;      // diagnostic findings
  workPerformed?: string;    // work performed
  partsUsed?: string;        // parts used (free text — legacy / quick note)
  parts?: RepairPart[];      // structured parts breakdown (name/unitCost/quantity)
  partsCost?: number;        // parts cost total (denormalized from `parts` when present; legacy fallback otherwise)
  // How much of this ticket's cost is CURRENTLY reflected in the linked
  // inventory item's `repairCost` (see domain/repairCostWriteback.ts).
  //
  // This is the per-ticket receipt that makes the write-back additive and
  // reversible. `inventoryItem.repairCost` is a single running total shared by
  // every ticket that has ever touched the device, so without recording what
  // THIS ticket put in there, a second repair could only overwrite the first,
  // and a cancellation could only guess how much to take back out.
  //
  // `undefined` means "this ticket has contributed nothing" — the state every
  // pre-existing ticket is in, which is what makes the change safe to deploy
  // without a migration. Never edited by hand; only ever set to the value the
  // write-back just applied.
  inventoryRepairCostApplied?: number;
  // When the linked device SOLD while this ticket was still open (epoch ms).
  //
  // A sold device with an open ticket is a real inconsistency — unfinished
  // work attached to something that has left the shop. The sale deliberately
  // does NOT close the ticket (that would silently discard the work), so it
  // stamps this instead and the Repairs list surfaces it, to be finished or
  // cancelled on purpose. Absent on every normal ticket.
  deviceSoldAt?: number;
  testingResults?: string;   // testing results / notes
  testChecks?: string[];     // testing checklist selections

  estimatedCompletion?: string; // YYYY-MM-DD
  repairPrice: number;
  deposit?: number;             // retail only
  warrantyDays?: number;
  warrantyUntil?: string;       // YYYY-MM-DD, stamped when completed
  // Set at intake when this ticket IS a warranty return/redo against earlier
  // work (not merely a device still under warranty) — an unhappy-path visit,
  // so domain/reviews.ts excludes it from review requests same as a void/
  // cancelled ticket.
  isWarrantyClaim?: boolean;
  // WHICH SALE this claim is against, set when a repair is opened from the
  // warranty lookup (domain/warranty.ts). `isWarrantyClaim` stays as it was —
  // a claim can still be flagged by hand without a linked sale, which is what
  // every existing warranty repair looks like.
  warrantySaleId?: string;
  warrantyLineIndex?: number;
  status: RepairStatus;
  photos?: string[];            // reserved for future uploads
  completedAt?: number;
  completedBy?: string;         // uid of who marked it complete (technician performance)
  // Set when the repair was checked out through Quick Sale — links to the
  // SalesTransaction that recognized its revenue/profit. Analytics reads this to
  // count the repair's money once (via the sale) instead of twice.
  salesTransactionId?: string;
  /**
   * WHERE THE WORK IS HAPPENING.
   *
   * Multi-store stage 1 — see Location.
   *
   * OPTIONAL, AND ABSENT MEANS "AS BEFORE". Every record written before the
   * second store existed has none, and nothing in the app branches on it yet —
   * which is what makes this stage invisible and reversible. The backfill
   * (services/firestoreDb.ts's backfillLocationIds) assigns Brampton to the
   * rows that predate the split, and only ever to rows with no location.
   */
  locationId?: string;
}

export type RepairBatchStatus = 'active' | 'completed' | 'cancelled';

export interface RepairBatch {
  id: string;
  batchNumber: string;          // e.g. WB-000045
  createdAt: number;
  dateReceived: string;         // YYYY-MM-DD
  businessId?: string;          // → customers/{id} (kind: 'wholesale')
  companyName: string;
  contactPerson?: string;
  phone?: string;
  email?: string;
  notes?: string;
  status: RepairBatchStatus;
  amountPaid: number;           // the only stored money fact; totals are computed
  invoicedAt?: number;
  completedAt?: number;
  // Flags this as a private/store/personal batch — devices repaired for the
  // shop or its owner, not a wholesale client (e.g. an "FTT Personal" batch)
  // — rather than this ever being keyed off a hardcoded batch name. Off by
  // default. Purely a label: it doesn't change invoices/settlements/anything
  // else about how the batch works. Only a private batch's device tickets get
  // offered the per-device Repair.wantsAutoInventory toggle — see
  // domain/autoInventory.ts's isPrivateBatch.
  private?: boolean;
  // @deprecated Superseded by `private` (see isPrivateBatch, which reads
  // `private ?? autoInventory`) — kept only so a batch saved before this
  // change (e.g. an old "FTT Personal" batch with autoInventory: true) still
  // reads as private without a data migration. Never set by new code; every
  // batch save writes `private` instead.
  autoInventory?: boolean;
}

/* ================= PC builds ================= */
//
// The shop builds custom PCs, two ways: a SHELF build (the shop builds it, it
// becomes sellable inventory) and a CUSTOMER order (someone orders one, pays a
// deposit through the EXISTING layaway flow, and picks it up).
//
// Parts are NOT stock. The shop buys them from Facebook, retail and trade-ins
// and the owner types each part's cost in — there is no parts inventory to
// deplete and none is modelled here.
//
// See domain/pcBuild.ts for the totals, the labour snapshot and the name
// generation; domain/buildSheet.ts for what a customer is allowed to see.

export type BuildKind = 'shelf' | 'customer';

export type BuildStatus =
  | 'planning' | 'parts_ordered' | 'assembling' | 'testing'
  | 'ready' | 'sold' | 'picked_up' | 'cancelled';

export type PartCategory =
  | 'CPU' | 'GPU' | 'Motherboard' | 'RAM' | 'Storage'
  | 'PSU' | 'Case' | 'Cooler' | 'Fans' | 'OS' | 'Other';

export type PartCondition = 'new' | 'used' | 'open_box';
export type PartSource = 'facebook' | 'retail' | 'trade_in' | 'online' | 'other';

export interface BuildPart {
  id: string;
  category: PartCategory;
  /** The exact model, e.g. "RTX 4070 Windforce OC 12GB". */
  name: string;
  /** Typed by the user. No stock tracking — see the note above. */
  cost: number;
  /**
   * This cost came from DUPLICATING another build, not from a receipt.
   *
   * What the shop paid last time is the best estimate of what it will pay this
   * time, so a duplicate carries the costs across rather than starting at zero
   * and showing a fictional profit. The flag is what stops an estimate being
   * mistaken for a fact: the row says so until somebody types over it, and
   * typing over it clears the flag (domain/pcBuild.ts).
   */
  costFromCopy?: boolean;
  condition: PartCondition;
  source: PartSource;
  /** The listing / order link this part came from. NEVER shown to a customer. */
  sourceUrl?: string;
  /**
   * Per-part serial and MANUFACTURER warranty, so a GPU that dies in month
   * four is claimed through its maker rather than paid for by the shop. The
   * serial is also what makes a build findable from a warranty lookup
   * (domain/warranty.ts).
   */
  serial?: string;
  mfrWarrantyUntil?: string;   // YYYY-MM-DD, local
  /**
   * What the part sells for NEW, typed by the user for now, always stored with
   * where it came from and WHEN it was checked — a price with no date behind it
   * looks current forever, and a six-month-old GPU price is worse than none.
   */
  retailPrice?: number;
  retailSource?: string;
  retailCheckedAt?: string;    // YYYY-MM-DD, local
  /** The exact PCPartPicker product link, pasted once found. */
  pcpartpickerUrl?: string;
  /**
   * WHAT A CUSTOMER WOULD PAY FOR THIS PART AT A NAMED STORE.
   *
   * The argument the shop actually wants to make is not "these parts retail
   * for X" but "you would pay X at Canada Computers to build this yourself".
   * So it is a price AND a shop name, kept separate from `retailPrice`, which
   * stays the generic new price and the fallback when this is not set.
   *
   * COMPARISON ONLY. Nothing here touches cost, profit or margin — see
   * domain/pcBuild.ts's buildTotals, where it is summed on its own.
   */
  altStorePrice?: number;
  altStoreName?: string;
}

export interface BuildLabourEntry {
  id: string;
  userId: string;
  userEmail: string;
  hours: number;
  date: string;                // YYYY-MM-DD, local
  note?: string;
  /**
   * The rate IN FORCE WHEN THIS WAS LOGGED, snapshotted so changing
   * settings.operations.buildLabourRate later never reprices a build that was
   * already costed. Same discipline as PayPeriodPaid's rate snapshot.
   */
  rate: number;
  loggedAt: number;
}

/**
 * THE LAST LISTING THE AI WROTE FOR THIS RECORD.
 *
 * Kept so navigating away does not lose it and so the same advert can be
 * re-copied a week later when the shop re-lists the item. It is a DRAFT, never
 * anything the app posts anywhere — the shop edits it and pastes it itself.
 */
export interface SavedListing {
  title: string;
  description: string;
  platform: string;
  length: string;
  generatedAt: number;
}

export interface MeasuredFps {
  id: string;
  game: string;
  resolution: string;
  preset: string;
  fps: number;
  /** An fps figure is a claim, so it has an author. */
  measuredBy: string;
  measuredByEmail?: string;
  measuredAt: number;
}

export interface PcBuild {
  id: string;
  name: string;
  kind: BuildKind;
  status: BuildStatus;
  parts: BuildPart[];
  labour: BuildLabourEntry[];
  /** Shelf build: what the shop intends to sell it for. */
  targetPrice?: number;
  /** Customer order: what the customer was quoted. */
  quotePrice?: number;
  customerId?: string;
  customerName?: string;
  customerPhone?: string;
  /**
   * The store this build is compared against ("Canada Computers"), typed once
   * and used as the default for each part's altStoreName so it is not retyped
   * nine times. Optional — without it the comparison falls back to the plain
   * retail total.
   */
  comparisonStore?: string;
  /**
   * SUPPRESS THE PRICE COMPARISON ON THE PUBLIC SHARE PAGE.
   *
   * Some machines shouldn't advertise "build it yourself at Canada Computers
   * and pay $400 more". Set on a build, the public payload omits the store and
   * retail totals, the saving, AND the per-part new/store prices — the parts
   * array carries its own pricing, so dropping only the totals would leave the
   * comparison addable up from the rows (functions/src/publicBuildPolicy.ts).
   * Hiding means NOT SENT: it is enforced where the payload is assembled, not
   * in the page, so the numbers never leave the building.
   *
   * PUBLIC PAGE ONLY, and deliberately so. The printed display card
   * (components/PcBuildsView.tsx), the customer spec sheet (domain/buildSheet
   * .ts) and the AI listing (domain/listingCopy.ts) all keep showing the
   * comparison exactly as before: this is about what strangers on the internet
   * see, not about what the shop hands a customer standing at the counter.
   *
   * Not to be confused with PcBuildsView's `showComparison`, which is a
   * transient print-preview switch on the display-card modal and resets every
   * time it opens.
   *
   * Absent/false on every existing build, which shows the comparison — the
   * behaviour they have today, with nothing migrated.
   */
  hidePublicComparison?: boolean;
  /**
   * The shop's own notes on this build — "waiting on the GPU", "customer wants
   * white cables". INTERNAL. Never on the display card, never on the public
   * listing, and not on the customer spec sheet either (domain/buildSheet.ts).
   */
  notes?: string;
  /** The build this one was duplicated from. Recorded for the audit trail. */
  duplicatedFrom?: string;
  /**
   * FRAME RATES THE SHOP MEASURED ON THIS MACHINE, during the Testing stage.
   *
   * Per build, never in the GPU table (domain/gpuPerformance.ts): it is a fact
   * about this computer, not about the model of card. A measurement replaces
   * the table's estimate for this build and is labelled "tested in-shop" —
   * which is a stronger thing to be able to say, and is true.
   */
  measuredFps?: MeasuredFps[];
  /** The last generated advert for this build. A draft — see SavedListing. */
  lastListing?: SavedListing;
  /** Set when a shelf build is finished and becomes an inventory device. */
  inventoryId?: string;
  /** The device's SKU, allocated at the moment the build was finished. */
  sku?: string;
  finishedAt?: number;
  /**
   * THE PUBLIC SHARE LINK.
   *
   * 26 characters from a CSPRNG (domain/buildShare.ts). The shop pastes
   * <status host>/build/<token> into a Facebook Marketplace post; there is no
   * index and no way to browse, so holding the token IS the access check —
   * which is why it is long. Clearing it kills the link immediately;
   * regenerating mints a new one and kills the old.
   *
   * Absent on every build that has never been shared.
   */
  shareToken?: string;
  shareCreatedAt?: number;
  shareCreatedBy?: string;
  /** Set when a customer order takes a deposit / is sold. */
  saleId?: string;
  createdBy: string;
  createdByEmail: string;
  createdAt: number;
  updatedAt: number;
}
