import React from 'react';
import { InventoryItem, Customer, DeviceType, Repair, Offer, Location } from '../types';
import { FloorSettings } from '../domain/priceFloor';
import { WarrantySettings } from '../domain/warranty';
import { RepairSalePrefill } from '../domain/repairs';
import { CashDrawerSummary } from '../domain/reports';
import { CartSaleView, CartCheckout } from './CartSaleView';
import { MobileCheckout } from './MobileCheckout';
import { CashDrawerPanel } from './CashDrawerPanel';
import type { CashMovementKind } from './LogCashMovementModal';
import { useIsMobile } from '../hooks/useMediaQuery';

interface Props {
  inventory: InventoryItem[];
  customers?: Customer[];
  repairs?: Repair[];              // ready repairs, searchable/selectable in-cart
  initialCustomer?: Customer;      // pre-seed the sale with this customer (CRM quick action)
  onConsumeInitial?: () => void;
  initialRepair?: RepairSalePrefill; // pre-seed a repair checkout (Repairs → Check Out)
  onConsumeInitialRepair?: () => void;
  initialInventoryId?: string;
  onConsumeInitialInventory?: () => void;
  /** A wholesale lot sent over from Inventory's bulk actions. */
  initialInventoryIds?: string[];
  onConsumeInitialInventoryBatch?: () => void;
  /** The saved offer the batch came from, and the live offers (domain/offers.ts). */
  initialOfferId?: string;
  offers?: Offer[];
  onSellCart: (payload: CartCheckout) => void;
  canViewProfit?: boolean;         // gate cost/profit figures (same pattern as Dashboard)
  onGenerateSku?: (deviceType?: DeviceType) => Promise<string>; // real SKU for a custom device added to inventory
  // Register cash drawer — shown here, where cash is actually handled. Present
  // only when the user may log cash (cash.log).
  cashDrawer?: CashDrawerSummary;
  /** Which store's till the panel is showing — see components/StoreTag.tsx. */
  storeLabel?: string;
  onOpenDrawer?: () => void;
  onLogCash?: (kind: CashMovementKind) => void;
  // Close (count + reconcile) the drawer for the day — present only when the
  // viewer can reconcile (cash.reconcile), so an employee sees Open/In/Out but
  // no close action they don't have permission to complete.
  onCloseDrawer?: () => void;
  /** Owner-only float correction (App gates it). */
  onCorrectFloat?: () => void;
  reconciledToday?: boolean;
  onCartDirtyChange?: (dirty: boolean) => void; // reports whether the Quick Sale cart has unsaved items
  // Enables cart auto-save/restore across navigation (hooks/useCheckout.ts),
  // scoped to exactly this workspace+user. Omit/null for an unauthenticated
  // preview, where there's no user id to scope a save to.
  persist?: { workspaceId: string; userId: string } | null;
  // Floor price (domain/priceFloor.ts) — the workspace margin settings, and
  // the manager/owner PIN approval for a line that falls under its floor.
  floorSettings?: FloorSettings;
  // What the shop gives on what it sells (domain/warranty.ts).
  warrantySettings?: WarrantySettings;
  /**
   * WHICH TILL THIS IS (multi-store stage 6), for the other-store warning.
   *
   * The picker still searches EVERY store's stock — unlike the Inventory
   * grid, which now defaults to one shop. Selling the other shop's phone is a
   * real transaction and is not blocked; it is named. See useCheckout's
   * other-store safeguard.
   */
  locations?: Location[];
  activeLocationId?: string;
}

// Quick Sale = the desktop split-screen cart on ≥md, a step-based flow on phones.
// Both share the same checkout logic (hooks/useCheckout) — no duplicated business
// logic; only the presentation differs, and only one renders at a time.
export const QuickSaleView: React.FC<Props> = ({ inventory, customers, repairs, initialCustomer, onConsumeInitial, initialRepair, onConsumeInitialRepair, initialInventoryId, onConsumeInitialInventory, initialInventoryIds, onConsumeInitialInventoryBatch, initialOfferId, offers, onSellCart, canViewProfit = true, onGenerateSku, cashDrawer, storeLabel, onOpenDrawer, onLogCash, onCloseDrawer, onCorrectFloat, reconciledToday, onCartDirtyChange, persist, floorSettings, warrantySettings, locations, activeLocationId }) => {
  const isMobile = useIsMobile();
  const common = { inventory, customers, repairs, initialCustomer, onConsumeInitial, initialRepair, onConsumeInitialRepair, initialInventoryId, onConsumeInitialInventory, initialInventoryIds, onConsumeInitialInventoryBatch, initialOfferId, offers, canViewProfit, onGenerateSku, onDirtyChange: onCartDirtyChange, persist, floorSettings, warrantySettings, locations, activeLocationId } as const;
  const checkout = isMobile
    ? <MobileCheckout {...common} onComplete={onSellCart} />
    : <CartSaleView {...common} onComplete={onSellCart} />;
  return (
    <div className="flex flex-col gap-4 flex-1 min-h-0">
      {cashDrawer && onOpenDrawer && onLogCash && (
        <CashDrawerPanel summary={cashDrawer} storeLabel={storeLabel} onOpenDrawer={onOpenDrawer} onLog={onLogCash} onCloseDrawer={onCloseDrawer} reconciledToday={reconciledToday} onCorrectFloat={onCorrectFloat} />
      )}
      {checkout}
    </div>
  );
};
