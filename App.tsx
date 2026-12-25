
import React, { useState, useEffect, useRef, useMemo, lazy, Suspense } from 'react';
import { AuthScreen } from './components/AuthScreen';
import { SettingsModal, cacheLabelSizes, cacheStoreProfile, cacheLabelSpacing } from './components/SettingsModal';
import type { CartCheckout } from './components/CartSaleView';

// Code-splitting: every page-level view loads on demand as its own chunk (each
// route only downloads the JS it renders) instead of bloating the initial
// bundle. They all render inside the single <Suspense> boundary below. Named
// exports are unwrapped to default for React.lazy.
// DataEntryForm is only reachable via the 'entry'/'edit' views, and it pulls in
// the `qrcode` library plus both camera scanners — no reason for any of that to
// be in the first-load bundle. GlobalSearch only ever mounts behind Cmd/Ctrl+K.
const DataEntryForm = lazy(() => import('./components/DataEntryForm').then(m => ({ default: m.DataEntryForm })));
const GlobalSearch = lazy(() => import('./components/GlobalSearch').then(m => ({ default: m.GlobalSearch })));
const Dashboard = lazy(() => import('./components/Dashboard').then(m => ({ default: m.Dashboard })));
const QuickSaleView = lazy(() => import('./components/QuickSaleView').then(m => ({ default: m.QuickSaleView })));
const QuickPurchaseView = lazy(() => import('./components/QuickPurchaseView').then(m => ({ default: m.QuickPurchaseView })));
const InventoryView = lazy(() => import('./components/InventoryView').then(m => ({ default: m.InventoryView })));
const OffersView = lazy(() => import('./components/OffersView').then(m => ({ default: m.OffersView })));
const RepairsView = lazy(() => import('./components/RepairsView').then(m => ({ default: m.RepairsView })));
const TechRepairsView = lazy(() => import('./components/TechRepairsView').then(m => ({ default: m.TechRepairsView })));
// The kiosk punch screen. Lazy like every other page-level view, so the door
// iPad downloads this and nothing else of the dashboard.
const KioskPunchView = lazy(() => import('./components/KioskPunchView').then(m => ({ default: m.KioskPunchView })));
const CustomersView = lazy(() => import('./components/CustomersView').then(m => ({ default: m.CustomersView })));
const LayawaysView = lazy(() => import('./components/LayawaysView').then(m => ({ default: m.LayawaysView })));
const OwnerAnalytics = lazy(() => import('./components/OwnerAnalytics').then(m => ({ default: m.OwnerAnalytics })));
const ReportsView = lazy(() => import('./components/ReportsView').then(m => ({ default: m.ReportsView })));
const LogCashMovementModal = lazy(() => import('./components/LogCashMovementModal').then(m => ({ default: m.LogCashMovementModal })));
const BulkEntryModal = lazy(() => import('./components/BulkEntryModal').then(m => ({ default: m.BulkEntryModal })));
const NotesBoard = lazy(() => import('./components/NotesBoard').then(m => ({ default: m.NotesBoard })));
const SettingsView = lazy(() => import('./components/SettingsView').then(m => ({ default: m.SettingsView })));
const BackupPanel = lazy(() => import('./components/BackupPanel').then(m => ({ default: m.BackupPanel })));
const CalculatorTool = lazy(() => import('./components/CalculatorTool').then(m => ({ default: m.CalculatorTool })));
const AIChatView = lazy(() => import('./components/AIChatView').then(m => ({ default: m.AIChatView })));
import { SearchData, SearchResult, SearchPage } from './domain/search';
const DropOffView = lazy(() => import('./components/DropOffView').then(m => ({ default: m.DropOffView })));
const UsersView = lazy(() => import('./components/UsersView').then(m => ({ default: m.UsersView })));
const AuditLogView = lazy(() => import('./components/AuditLogView').then(m => ({ default: m.AuditLogView })));
const TimeClockView = lazy(() => import('./components/TimeClockView').then(m => ({ default: m.TimeClockView })));
const CloseOutView = lazy(() => import('./components/CloseOutView').then(m => ({ default: m.CloseOutView })));
const PcBuildsView = lazy(() => import('./components/PcBuildsView').then(m => ({ default: m.PcBuildsView })));
// Lazy like every other route: the Firebase Storage SDK and the image
// resizing only load for the people who actually scan receipts.
const ReceiptsView = lazy(() => import('./components/ReceiptsView').then(m => ({ default: m.ReceiptsView })));
import { InventoryItem, ViewState, Note, Task, AppData, ChatMessage, DeviceBuyer, DropOff, Settlement, ItemKind, DeviceType, ActivityEntry, Customer, WorkspaceInvite, Role, Permission, Repair, RepairBatch, TimeEntry, PayPeriodPaid, PayPeriodApproval, BreakReason, SalesTransaction, CashReconciliation, StaffNote, BalancePayment, Expense, RecurringExpense, RefundSplit, StaffBonus, KioskStaff, CashDrawerEntry, AppUser, PcBuild, Receipt, ReceiptEntered, InventoryTransfer, InterStoreTransfer, Offer, CatchUpTreatment } from './types';
import { skuPrefix, nextSku } from './services/sku';
import { BUILD_STATUS_LABEL, buildToInventoryItem } from './domain/pcBuild';
import { REPAIR_PREFIX, BATCH_PREFIX, applyTechEdit, techUpdateAuditPlan, repairSalePrefill, completeRepair, completeRepairSale, dateToEpochMs, isRepairOpen, flagDeviceForRepair, restoredDeviceStatus } from './domain/repairs';
import { repairCostWriteback, applyRepairCostDelta } from './domain/repairCostWriteback';
import { bonusDrawerEffect, canSaveBonus, visibleBonuses } from './domain/bonuses';
import { attributeDrawerEntry, stampNewEntries } from './domain/dayLedger';
import { CrashReport, crashActivityLine, crashId } from './domain/crashReport';
import { isCostEntry, isCostEntryField, costAccessFor } from './domain/costVisibility';
import { dbErrorHeading, sectionUnavailableNotice } from './domain/subscriptionAccess';
import { TechScreen, techScreenFor } from './domain/techShell';
import { floorFor, buildBelowFloorSaleAudit, targetBelowFloor, TARGET_BELOW_FLOOR_NOTE, belowFloorSales } from './domain/priceFloor';
import { paidBreakChangeImpact, paidBreakChangeMessage, paidBreakChangeAudit, samePaidBreakRule } from './domain/paidBreakChange';
import { buildKioskClockIn, buildKioskClockOut, buildKioskStartBreak, buildKioskEndBreak, validateKioskWrite } from './domain/kiosk';
import { markTicketDeviceSold } from './domain/repairVisibility';
import { MergePlan, resolveCustomerForDraft, CustomerDraft } from './domain/customers';
import { can, canPrintDropOffLabel } from './services/rbac';
import { downloadJson, toCSV, triggerDownload } from './services/backup';
import { INITIAL_DATA } from './constants';
import { auth } from './services/firebase';
import { createUserWithEmailAndPassword, signInWithEmailAndPassword, signOut, reauthenticateWithCredential, EmailAuthProvider } from 'firebase/auth';
import { LockScreen } from './components/LockScreen';
import { SwitchUserScreen } from './components/SwitchUserScreen';
import { useInactivityTimer } from './hooks/useInactivityTimer';
import { useAppLock } from './hooks/useAppLock';
import { hashPin, verifyPin, canAssignPin, isValidPinFormat, isValidKioskPinFormat, canHaveKioskPin } from './domain/pin';
import { DeviceMode, autoLockApplies, idleMinutesFor, switchingAvailable } from './domain/registerMode';
import { readDeviceMode, writeDeviceMode } from './services/registerMode';
import { switchUser as callSwitchUser, switchErrorMessage } from './services/switchUserFunctions';
import {
  saveMeta, saveItem, saveItemSettled, deleteItem, deleteInventoryItem, syncArray, allocateSku,
  logActivityDoc, commitSale, voidSale, returnSale, collectLayawayBalance, commitCashReconciliation, seedSampleData,
  commitTransferSend, commitTransferReceive, commitTransferCancel,
  updateUserDoc, setInvite, deleteInvite,
  logAudit, exportWorkspaceData, recordBackup, saveSettings,
  saveTimeEntry, savePayPeriodPaid, deletePayPeriodPaid, savePayPeriodApproval, deletePayPeriodApproval,
  saveStaffNote, deleteStaffNote, commitAutoInventory, settleDeviceBuyer,
  saveStaffBonus, deleteStaffBonus,
  saveExpense, saveReceipt, deleteReceipt, deleteExpense, saveRecurringExpense, deleteRecurringExpense,
} from './services/firestoreDb';
import { decideAutoInventory, autoInventoryPurchaseDrawerEffect, autoInventoryCandidate, missingForSale, shouldEvaluateAutoInventory, unappliedOnAttach, AutoInventoryNotice } from './domain/autoInventory';
import { buildQuickPurchaseItem, quickPurchaseDrawerEffect } from './domain/quickPurchase';
import type { QuickPurchaseSaveInput } from './components/QuickPurchaseView';
import { listingPlatformsLabel } from './domain/listing';
import { describeCallableError } from './domain/callableErrors';
import { AppSettings } from './domain/settings';
import { techUpdateRepair, findDevicePhoto } from './services/repairFunctions';
import { deleteDevicePhotoObjects } from './services/devicePhotoUpload';
import { setStaffPassword, createStaffUser } from './services/userFunctions';
import { stampVoid, stampReturn, stampReconcile, stampSettlement, stampDropOffAccept, stampExpense, stampStore } from './domain/attribution';
import { useWorkspaceData } from './hooks/useWorkspaceData';
import { newId, mkActivity } from './domain/ids';
import { collectionFor, stockChange, applyDirectSale } from './domain/inventory';
import { canVoidSale, canReturnSale, returnRefund, saleAccessoryRestock, saleDeviceListedPlatforms, collectedOnSale, refundDrawerEffect, refundSplitsValid, singleRefundSource } from './domain/pos';
import { applyBalancePayment, cashPortionOfPayment } from './domain/layaway';
import { stampPickupWarranty } from './domain/warranty';
import { expectedCashForDate, expectedCashForDateAt, cashDrawerSummary, drawerCarryOver, openDrawerPatch, ReconciliationInput, drawerStateChange, changesDrawerState, recomputedExpectedCash, recomputedVariance, DrawerAppends, closeDrawerPlan, correctFloatPlan } from './domain/reports';
import { drawersAt, drawerOn, drawerIdFor, drawerLocationId } from './domain/drawerKey';
import { locationName, defaultLocation, pcBuildsAt } from './domain/locations';
import { kioskStoreFor } from './domain/kiosk';
import {
  buildTransfer, applySend, applyReceive, applyCancel, markReceived, markCancelled,
  canReceive as canReceiveTransfer, canCancel as canCancelTransfer, checkSend, staleTransfers,
} from './domain/transfers';
import { markSentToSale } from './domain/offers';
import { clockInStoreChoices, canClockInAt } from './domain/shiftLocation';
import { useActiveStore } from './hooks/useActiveStore';
import { useReportScope } from './hooks/useReportScope';
import { StorePicker } from './components/StorePicker';
import { useToday } from './hooks/useToday';
import { duePeriodsFor, buildRecurringExpense, canMutateExpense } from './domain/expenses';
import { isEligibleForReviewRequest, ReviewEligibility, reviewRequestsSentOn, underDailyReviewRequestCap } from './domain/reviews';
const RequestReviewModal = lazy(() => import('./components/RequestReviewModal').then(m => ({ default: m.RequestReviewModal })));
import type { CashMovementKind } from './components/LogCashMovementModal';
const OpenDrawerModal = lazy(() => import('./components/OpenDrawerModal').then(m => ({ default: m.OpenDrawerModal })));
const CloseDrawerModal = lazy(() => import('./components/CloseDrawerModal').then(m => ({ default: m.CloseDrawerModal })));
const CorrectFloatModal = lazy(() => import('./components/CorrectFloatModal').then(m => ({ default: m.CorrectFloatModal })));
import {
  openEntryFor, isOnBreak, periodPayFor, paidKey, toISODate, PayPeriod, correctClockOut, isValidClockOutCorrection,
  payrollDue, PAY_CYCLE_DAYS, payPeriodFor, isPayrollStaff, PaidBreakPolicy,
  ShiftEdit, applyShiftEdit, isValidShiftEdit, periodLockFor, PERIOD_LOCK_WARNING,
} from './domain/timeclock';
import { rateAtFor, applyRateChange, rateChangeAllowed, RATE_IN_PAID_PERIOD_MESSAGE } from './domain/payRates';
import {
  UserPayPeriod, userPeriodKey, staffOnPeriod, applyGroupChange, moveAllowed,
  moveRefusalMessage, payGroupOf, PAY_GROUP_LABEL, DEFAULT_CATCH_UP,
  cancelPendingMove, setCatchUpTreatment, foldAllowed, FOLD_SIGNED_OFF_MESSAGE, pendingMoveFor,
} from './domain/payGroups';
import { buildAlerts } from './domain/alerts';
import { UNGRADED_FILTER, needsGrading } from './domain/deviceSpecs';
import { productsWithWeakPhoto, productsWithoutImage, shopifySkipBreakdown } from './domain/shopifyEligibility';
import { changedSettingsSections } from './domain/audit';
import { settlementDrawerEffect, dropOffAcceptDrawerEffect } from './domain/dropoffs';
import { InvSection, DEFAULT_INV_SECTION, invPath, parseInvPath } from './domain/inventoryNav';
import { viewPath, parseViewPath, isRoutableView } from './domain/appNav';
import { AppHeader } from './components/AppHeader';
import { MobileNav } from './components/MobileNav';
import { MobileDrawer } from './components/MobileDrawer';
import { Calculator } from 'lucide-react';
import { useIsMobile } from './hooks/useMediaQuery';
import { useKeyedSubmitGuard } from './hooks/useSubmitGuard';

// Page titles for the mobile header bar.
const PAGE_TITLES: Record<ViewState, string> = {
  dashboard: 'Dashboard', analytics: 'Analytics', reports: 'Reports', entry: 'Add Item', edit: 'Edit Item',
  grid: 'Inventory', notes: 'Notes', ai: 'AI Assistant', pos: 'Checkout', quickpurchase: 'Quick Purchase', dropoff: 'Drop-Offs',
  repairs: 'Repairs', customers: 'Customers', users: 'Users', audit: 'Audit Log',
  settings: 'Settings', timeclock: 'Time Clock', closeout: 'Close Out', layaways: 'Layaways', offers: 'Offers',
  pcbuilds: 'PC Builds',
  receipts: 'Receipts',
};
import { LoadingScreen, LoadingSkeleton, DbErrorScreen } from './components/StatusScreens';
import { ErrorBoundary } from './components/ErrorBoundary';
import { setErrorContext, captureError } from './services/errorReporting';
import { OfflineError } from './services/functionsGuard';
import { todayISO } from './domain/dates';
import { checkoutStorageKey } from './domain/checkoutPersistence';
import { clearCheckoutState } from './services/checkoutPersistence';
import { mergeById, mergeSkuCounters } from './domain/restore';
import { canOpenNotes } from './domain/notes';
import {
  ExpenseDraft, applyEdit, canDeleteReceipt, expenseFromReceipt, linkReceipt,
  markNotExpense, orphanedReceipts, unlinkReceipt,
} from './domain/receipt';
import { useReceiptCapture } from './hooks/useReceiptCapture';
import { useConnectionStatus } from './hooks/useConnectionStatus';
import { deleteReceiptObjects, receiptUrl } from './services/receiptUpload';
import { LocationsPanel } from './components/LocationsPanel';
import { ShopifyPanel } from './components/ShopifyPanel';
import { useShopifyMeta } from './hooks/useShopifyMeta';

// Suspense fallback for lazily-loaded views — reuses LoadingScreen's spinner
// style, but sized to sit inside the content area rather than full-screen.
const ViewLoader: React.FC = () => (
  <div className="flex-1 flex items-center justify-center py-20">
    <div className="w-8 h-8 border-4 border-indigo-500 border-t-transparent rounded-full animate-spin" />
  </div>
);

const App: React.FC = () => {
  // --- DATA LAYER (auth, role/workspace, Firestore subscriptions) ---
  const {
    user, isLoadingAuth, authError, setAuthError,
    appUser, roleLoading, workspaceId, workspaceUsers, invites, auditLogs, loadMoreAuditLogs, auditHasMore,
    data, notes, setNotes, tasks, setTasks,
    deviceBuyers, dropOffs, settlements, settlementsLoaded, interStoreTransfers, salesTransactions, customers, repairs, repairBatches, pcBuilds,
    timeEntries, payPeriods, payPeriodApprovals, staffBonuses, kioskStaff, cashReconciliations, staffNotes, expenses, recurringExpenses,
    skuCounters, setSkuCounters, activityLog, lastBackup, settings, receipts, locations, transfers, offers, shopifyOrderAlerts,
    dbLoading, dbError, reconnect, refusedCollections, enableExtendedData, enableCashData,
    deviceBuyersRef, dropOffsRef, settlementsRef, customersRef, salesTransactionsRef,
    repairsRef, repairBatchesRef, skuRef, dataRef,
  } = useWorkspaceData();

  // --- UI STATE ---
  const [view, setView] = useState<ViewState>('dashboard');
  /**
   * The technician shell's own screen.
   *
   * Technicians do NOT go through the main shell or its navigation — they get
   * a focused screen, by the owner's decision. That shell used to be hard-wired
   * to the repairs view, which made 'builds.manage' a permission they held and
   * could never reach: there was no route to PC Builds from anywhere in it.
   *
   * EXACTLY TWO VALUES. Every other view stays unreachable for this role, and
   * the setter below clamps anything else back to 'repairs' rather than
   * trusting the caller.
   */
  const [techView, setTechView] = useState<TechScreen>('repairs');
  // Load the deferred collections (time entries, pay periods, cash
  // reconciliations, drop-offs, settlements) the first time the user opens a view
  // that needs them. Idempotent; once enabled it stays for the session.
  useEffect(() => {
    if (view === 'timeclock' || view === 'reports' || view === 'dropoff') enableExtendedData();
    // The Dashboard itself needs deferred data for two of its own figures:
    //
    //   • timeEntries/payPeriods for the "payroll due" nudge
    //     (domain/timeclock.ts's payrollDue) — payroll.manage.
    //   • settlements for the fee income in the period cards' profit
    //     (domain/dashboardPeriods.ts) — reports.profit.summary, the same
    //     permission that governs the P&L's fee-income line.
    //
    // The second is why this is no longer an owner/manager role check: a
    // manager already qualified, but so does an employee an owner has granted
    // the allowProfit override, and without this their cards would understate
    // profit by every settled fee — permanently, since nothing else they do
    // would ever trigger the load. Every role that reaches either branch may
    // read what it subscribes to (domain/subscriptionAccess.ts: settlements is
    // activeMemberOf, so every human role can; the two manager-up collections
    // are filtered out per role there, not here). A technician or kiosk holds
    // neither permission and still triggers no extra read by opening a screen.
    // `can` directly rather than the `allow` helper: that helper is declared
    // further down the component, so naming it in this effect's dependency
    // array would read it before initialization.
    const may = (p: Permission) => can(appUser?.role, p, { allowProfit: appUser?.allowProfit });
    if (view === 'dashboard' && (may('payroll.manage') || may('reports.profit.summary'))) enableExtendedData();
  }, [view, appUser?.role, appUser?.allowProfit, enableExtendedData]);
  // Active Inventory sub-section, mirrored to the URL (/inventory/<section>).
  const [invSection, setInvSection] = useState<InvSection>(DEFAULT_INV_SECTION);
  // A customer to pre-seed the POS / Repairs view with (from a CRM quick action).
  const [prefillCustomer, setPrefillCustomer] = useState<Customer | undefined>(undefined);
  // A new, prefilled repair to open in the Repairs view (e.g. an internal repair
  // started from an inventory device row).
  const [prefillRepair, setPrefillRepair] = useState<Repair | undefined>(undefined);
  // A retail repair being checked out through Quick Sale (Repairs → Check Out).
  // Seeds the POS cart with the repair's service line + customer; on sale commit
  // the repair is stamped complete and linked to the transaction.
  const [prefillRepairSale, setPrefillRepairSale] = useState<Repair | undefined>(undefined);
  // One inventory device to drop into the POS cart — a customer PC order's
  // reserved build, on its way to the ordinary layaway deposit.
  const [prefillInventoryId, setPrefillInventoryId] = useState<string | undefined>(undefined);
  // A whole wholesale lot on its way to the POS cart — Inventory's "Sell as
  // one sale" bulk action. Separate from the single-device prefill above: that
  // one means "this build, then a deposit", this one means "these thirty".
  const [prefillInventoryIds, setPrefillInventoryIds] = useState<string[] | undefined>(undefined);
  // Which saved offer that batch came from, so the till does not warn about
  // the very offer that sent the devices to it (domain/offers.ts).
  const [prefillOfferId, setPrefillOfferId] = useState<string | undefined>(undefined);
  const [drawerOpen, setDrawerOpen] = useState(false);
  // Deep-link targets from Global Search (open a specific record on the target view).
  const [focusRepairId, setFocusRepairId] = useState<string | undefined>(undefined);
  const [focusCustomerId, setFocusCustomerId] = useState<string | undefined>(undefined);
  // Set when opening a linked note from a record's detail view, so the Notes
  // board knows which page to select on arrival.
  const [focusNoteId, setFocusNoteId] = useState<string | undefined>(undefined);

  // The assistant's conversations are stored PER USER in Firestore now
  // (services/aiChats.ts), not held here — a refresh used to lose the thread,
  // and there was only ever one of them. The sidebar and the tab render the
  // same component and therefore share the same saved chats.
  const [isAiSidebarOpen, setIsAiSidebarOpen] = useState(false);

  const [editingItem, setEditingItem] = useState<InventoryItem | undefined>(undefined);
  const [showBulkModal, setShowBulkModal] = useState(false);
  const [showSettingsModal, setShowSettingsModal] = useState(false);
  const [showCalculator, setShowCalculator] = useState(false);
  const isMobile = useIsMobile();
  // Cash drawer UI: which movement kind to log (null = closed), and the
  // open-drawer modal. Both live on the POS screen where cash is handled.
  const [cashLogKind, setCashLogKind] = useState<CashMovementKind | null>(null);
  const [showOpenDrawer, setShowOpenDrawer] = useState(false);
  const [showCloseDrawer, setShowCloseDrawer] = useState(false);
  const [showCorrectFloat, setShowCorrectFloat] = useState(false);
  const [showFinder, setShowFinder] = useState(false);

  // Theme State
  const [darkMode, setDarkMode] = useState(() => {
    if (typeof window !== 'undefined') {
      return localStorage.getItem('bizTrackTheme') === 'dark';
    }
    return false;
  });

  // --- AUTH HANDLERS ---
  const handleAuthenticate = async (email: string, password: string, isRegister: boolean) => {
    setAuthError(null);
    try {
      if (isRegister) {
        await createUserWithEmailAndPassword(auth, email, password);
        // New accounts start empty; sample data can be seeded on demand.
      } else {
        await signInWithEmailAndPassword(auth, email, password);
      }
    } catch (e: any) {
      // ALREADY VISIBLE: setAuthError puts the reason on the sign-in form
      // itself, which is the right place for it. The console line is only for
      // a developer reading the full error object.
      console.error(e);
      setAuthError(e.message || "Authentication failed");
    }
  };

  const handleLock = async () => {
    setAppLocked(false); // signing out fully — nothing to stay "locked" over
    // The in-progress Quick Sale cart (hooks/useCheckout.ts's sessionStorage
    // auto-save) must never survive a sign-out — the storage key is already
    // namespaced by workspace+user so a DIFFERENT user signing in afterward
    // would never read it anyway, but this covers the SAME user signing back
    // in too: without this, they'd otherwise see their old cart restored,
    // which is surprising after an explicit sign-out (vs. the whole point of
    // this feature, which is restoring across a same-session navigation).
    if (uid && appUser) clearCheckoutState(checkoutStorageKey(uid, appUser.id));
    // SILENT ON PURPOSE is NOT acceptable here: a sign-out that failed means
    // the session is still live on a shared register, which is the opposite of
    // what the person just asked for.
    try { await signOut(auth); } catch (e) { writeFailed('Signing out', e, 'You are still signed in on this device.'); }
  };

  // REGISTER MODE — a property of this MACHINE, held in localStorage
  // (services/registerMode.ts). Not a user setting (it would follow the owner
  // home) and not a workspace setting (it would put the back-office laptop on
  // a 60-second timer).
  const [deviceMode, setDeviceMode] = useState<DeviceMode>(readDeviceMode);

  // --- AUTO-LOCK (inactivity) ------------------------------------------------
  // A lock OVERLAY, not a sign-out: the authenticated session stays intact, the
  // rest of the app just isn't rendered while `appLocked` is true (see the
  // early return near the bottom). See useAppLock.ts / domain/appLock.ts for
  // the localStorage persistence (sessionStorage died with the tab, which
  // walked straight past the lock), the uid keying, and the "only a genuine
  // sign-out clears it" rule.
  //
  // The idle window is passed in so that returning after longer than it comes
  // back LOCKED: closing the tab must never be a way to reset the timer. It is
  // 0 when auto-lock doesn't apply to this person on this device, in which
  // case being away is not by itself a reason to lock.
  const lockIdleMs = autoLockApplies(appUser?.role, deviceMode)
    ? Math.round(idleMinutesFor(deviceMode, settings.operations.autoLockMinutes) * 60_000)
    : 0;
  const [appLocked, setAppLocked] = useAppLock(user, isLoadingAuth, lockIdleMs);

  // Auto-lock (inactivity timeout).
  //
  // OFF A REGISTER this is unchanged: owner/manager only, on
  // settings.operations.autoLockMinutes. An employee/technician working their
  // own machine is never auto-locked and can still lock manually below.
  //
  // ON A REGISTER it applies to EVERY role, on the register's own much shorter
  // timer — the lock there is not about hiding a screen, it is the moment at
  // which the handover happens. Without it the session signed in at 9am
  // attributes the whole day's sales, refunds and drawer pulls.
  useInactivityTimer(
    idleMinutesFor(deviceMode, settings.operations.autoLockMinutes),
    autoLockApplies(appUser?.role, deviceMode) && !appLocked,
    () => setAppLocked(true),
  );

  // Manual lock, available to every role (unlike the inactivity timer above)
  // — stepping away from the counter is a legitimate reason to lock for
  // anyone, not just owner/manager. This only sets the overlay flag; unlike
  // handleLock it never signs out, so the session/cart/etc. are untouched.
  const handleManualLock = () => setAppLocked(true);

  /* --- FAST USER SWITCHING on a shared register ------------------------- */
  //
  // Two or three people share the counter. Signing out and typing an email and
  // password at every handover is too slow to survive a Saturday, so it does
  // not happen — and every sale, refund and drawer pull for the rest of the
  // day is attributed to whoever signed in that morning. The Day Money Trail
  // then answers "who moved this money" with "the register", which is no
  // answer at all.
  const [switching, setSwitching] = useState(false);

  // A cart must NEVER cross a handover: whoever completes it would be recorded
  // as the person who rang it, which is exactly the lie this PR exists to stop.
  // The switch is refused outright until the sale is completed or cleared by
  // the person who started it — this app has no authority to discard somebody
  // else's work on their behalf.
  const switchBlockedBy = (): string | null =>
    cartDirtyRef.current
      ? 'There is a sale in progress on this register. Complete it or clear the cart before handing over.'
      : null;

  const handleSwitchUser = async (targetUid: string, pin: string): Promise<string | null> => {
    try {
      // The PIN is checked by the switchUser callable, never here:
      // firestore.rules will not let a technician's session read a
      // colleague's pinHash, so the browser genuinely cannot do it.
      await callSwitchUser(targetUid, pin, deviceMode.deviceId);
      // On success the Firebase Auth listener fires with the NEW uid, and
      // useWorkspaceData re-derives appUser, permissions, subscriptions and
      // every view gate from it. Nothing from the previous user is carried
      // across: the old session was signed out before the new one was created
      // (services/switchUserFunctions.ts), and the persisted cart is keyed by
      // workspace AND user (domain/checkoutPersistence.ts) so the incoming
      // person never restores somebody else's.
      //
      // The drawer is deliberately untouched — it belongs to the shop, not to
      // whoever is standing at it, so a handover opens, closes and reconciles
      // nothing.
      setSwitching(false);
      setAppLocked(false);
      setView('dashboard');
      return null;
    } catch (e) {
      // OFFLINE IS THE CASE THAT MATTERS. switchUserFunctions throws before
      // touching the session, so the person who was signed in is still signed
      // in and can carry on. What must never happen is the quiet failure:
      // keeping the previous session while the screen implies a switch took.
      return switchErrorMessage(e);
    }
  };

  // Re-entrancy guard for payroll approve/mark-paid — keyed by action+user+
  // period so a double-click on one employee's row can't double-record,
  // without blocking another row's button (same pattern as the drop-off/
  // device-buyer-settlement write-once guards).
  const payrollGuard = useKeyedSubmitGuard();

  // PIN unlock: verify client-side against the user's own stored hash+salt
  // (already synced locally — this is the account's own doc, always self-
  // readable). No network round trip, no plaintext PIN ever leaves the device.
  const handleUnlockWithPin = async (pin: string): Promise<boolean> => {
    if (!appUser?.pinHash || !appUser.pinSalt) return false;
    const ok = await verifyPin(pin, { hash: appUser.pinHash, salt: appUser.pinSalt, iterations: appUser.pinIterations || 0 });
    if (ok) setAppLocked(false);
    return ok;
  };

  // Fallback unlock when no PIN is set: re-verify the real Firebase Auth
  // credential (reauthenticate, not sign in) so the session/token are
  // untouched — this only proves "still you", it doesn't start a new session.
  const handleUnlockWithPassword = async (password: string): Promise<boolean> => {
    if (!auth.currentUser || !appUser) return false;
    try {
      await reauthenticateWithCredential(auth.currentUser, EmailAuthProvider.credential(appUser.email, password));
      setAppLocked(false);
      return true;
    } catch {
      return false;
    }
  };

  // Owner/manager sets or updates a PIN for a user strictly below their role
  // rank (never a peer or above — see domain/pin.ts canAssignPin). Hashed
  // client-side before it ever touches the network; the plaintext PIN is
  // discarded the moment this returns.
  const handleSetPin = async (targetUid: string, pin: string): Promise<boolean> => {
    if (!appUser || !allow('users.pin') || !isValidPinFormat(pin)) return false;
    const target = workspaceUsers.find(u => u.id === targetUid);
    if (!target || !canAssignPin(appUser.role, target.role)) return false;
    const { hash, salt, iterations } = await hashPin(pin);
    await updateUserDoc(targetUid, {
      pinHash: hash, pinSalt: salt, pinIterations: iterations,
      pinUpdatedAt: Date.now(), pinUpdatedBy: appUser.id, pinUpdatedByEmail: appUser.email,
    }).catch(() => { throw new Error('save-failed'); });
    audit('user.set_pin', 'user', targetUid, undefined, { email: target.email });
    return true;
  };

  // KIOSK PUNCH PIN — owner-only, and a different credential from handleSetPin
  // above. Writing the six kioskPin* fields to users/{uid} is all the client
  // does; the syncKioskStaff trigger (functions/src/kioskStaff.ts) then mirrors
  // them into the kioskStaff roster the door iPad reads. That mirror is never
  // client-writable, which is what stops a compromised session from inventing
  // a punch identity.
  const handleSetKioskPin = async (targetUid: string, pin: string): Promise<boolean> => {
    if (!appUser || appUser.role !== 'owner' || !isValidKioskPinFormat(pin)) return false;
    const target = workspaceUsers.find(u => u.id === targetUid);
    if (!target || !canHaveKioskPin(target.role)) return false;
    const { hash, salt, iterations } = await hashPin(pin);
    await updateUserDoc(targetUid, {
      kioskPinHash: hash, kioskPinSalt: salt, kioskPinIterations: iterations,
      kioskPinUpdatedAt: Date.now(), kioskPinUpdatedBy: appUser.id, kioskPinUpdatedByEmail: appUser.email,
    }).catch(() => { throw new Error('save-failed'); });
    audit('user.set_kiosk_pin', 'user', targetUid, undefined, { email: target.email });
    return true;
  };

  // Clearing the PIN removes the person from the door entirely: the trigger
  // sees no kiosk PIN and DELETES their kioskStaff record, so the tile and the
  // stored hash both go, not just the tile.
  const handleClearKioskPin = async (targetUid: string): Promise<boolean> => {
    if (!appUser || appUser.role !== 'owner') return false;
    const target = workspaceUsers.find(u => u.id === targetUid);
    if (!target) return false;
    await updateUserDoc(targetUid, {
      kioskPinHash: null, kioskPinSalt: null, kioskPinIterations: null,
      kioskPinUpdatedAt: Date.now(), kioskPinUpdatedBy: appUser.id, kioskPinUpdatedByEmail: appUser.email,
    } as any).catch(() => { throw new Error('save-failed'); });
    audit('user.clear_kiosk_pin', 'user', targetUid, undefined, { email: target.email });
    return true;
  };

  // Gated by security.manage (owner + manager) rather than routed through
  // handleSaveSettings, which is owner-only (settings.manage) — a manager may
  // change this one operational field without unlocking the rest of Settings.
  const handleSetAutoLockMinutes = (minutes: number) => {
    if (!uid || !allow('security.manage')) return;
    const before = settings.operations.autoLockMinutes;
    const after = Math.max(0, Math.round(minutes));
    const next: AppSettings = { ...settings, operations: { ...settings.operations, autoLockMinutes: after } };
    saveSettings(uid, next).catch(() => {});
    audit('settings.update', 'settings', 'app', { autoLockMinutes: before }, { autoLockMinutes: after });
  };

  // All shop writes target the workspace (owner's uid), so staff share one dataset.
  const uid = workspaceId;

  // Role-based permission check (mirrors the Firestore rules)
  const allow = (p: Permission) => can(appUser?.role, p, { allowProfit: appUser?.allowProfit });

  /* ------------- WHICH STORE'S TILL THIS IS (multi-store stage 2) ------------- */
  //
  // The cash drawer is one document per STORE per day (domain/drawerKey.ts).
  // Every cash figure on screen and every cash write below is scoped through
  // these values, so there is one place that decides "whose till?" rather than
  // fourteen call sites each deciding for themselves.
  //
  // With no store list configured, `activeLocationId` is '' and every helper
  // here degrades to exactly today's single-shop behaviour.
  const {
    activeLocationId, activeLocation, permitted: permittedStores, setActiveLocationId,
  } = useActiveStore(appUser, locations);
  const defaultLocationId = useMemo(() => defaultLocation(locations)?.id || '', [locations]);
  /**
   * DOES THE SHOP BUILD PCs WHERE THIS TERMINAL IS (multi-store stage 9)?
   *
   * "PC building happens at Brampton. Mississauga should not see the tab at
   * all." A property of the SHOP, so `PcBuild` keeps no `locationId` and no
   * existing build has to be decided about.
   *
   * Read from the ACTIVE STORE, so it changes the moment somebody switches
   * stores in the header — which is the case worth designing for: the owner
   * on PC Builds at Brampton switching to Mississauga. Never from a hardcoded
   * id or name: a second store taking up PC building later is one switch
   * flipped and nothing else.
   *
   * ANDed with allow('builds.manage') at every use, never instead of it.
   */
  const storeBuildsPcs = useMemo(
    () => pcBuildsAt(locations, activeLocationId),
    [locations, activeLocationId],
  );
  /* ------------- WHOSE NUMBERS THE REPORTS SHOW (multi-store stage 5) -------------
   *
   * ONE scope for the Dashboard, Owner Analytics and the Reports tabs, so no
   * two money screens can disagree about which shop is on display. It is
   * DELIBERATELY SEPARATE from `activeLocationId` above: that is a physical
   * fact about where this iPad is and which till it writes to, and reading the
   * other shop's P&L must not move it. See hooks/useReportScope.ts.
   *
   * With no store list this resolves to '' — the combined books, which is
   * exactly what every figure is today.
   */
  const { scope: reportScope, choices: scopeChoices, setScope: setReportScope } =
    useReportScope(appUser, locations);
  /**
   * The Shopify sync's own status — last run, last error (Settings →
   * Integrations). OWNER ONLY, and the hook attaches no listener at all for
   * anyone else rather than attaching one that gets refused.
   */
  const shopifyMeta = useShopifyMeta(workspaceId, appUser?.role === 'owner');
  // WHICH STORE THIS IPAD IS, for a kiosk device account (multi-store stage
  // 3). Resolved from the DEVICE'S OWN account record — never from the person
  // punching, and never from the store list, which a kiosk deliberately does
  // not read (domain/kiosk.ts). Empty and not-ready on every other role,
  // which is correct: nothing else punches on behalf of somebody else.
  const kioskStore = useMemo(() => kioskStoreFor(appUser), [appUser]);
  // The name shown on every cash screen. A till figure with no store against
  // it is the one that gets counted into the wrong day.
  const storeLabel = activeLocationId ? locationName(locations, activeLocationId) : '';
  // THIS store's drawer history, and nothing else. The carry-over, the
  // unreconciled-days flag, Day History and the close-out all take a LIST of
  // reconciliations, so scoping the list is what keeps each of them inside one
  // store — the float left in Brampton last night must never become
  // Mississauga's opening float this morning.
  const storeDrawers = useMemo(
    () => drawersAt(cashReconciliations, activeLocationId, defaultLocationId),
    [cashReconciliations, activeLocationId, defaultLocationId],
  );
  // This store's cash takings for a day — not the company's. Both drawers
  // expecting every store's cash would make each one read as short by the
  // other's day (domain/reports.ts's expectedCashForDateAt).
  const storeCashSalesFor = useMemo(
    () => (d: string) => expectedCashForDateAt(salesTransactions, d, activeLocationId, defaultLocationId),
    [salesTransactions, activeLocationId, defaultLocationId],
  );
  const drawerForDate = (d: string) => drawerOn(cashReconciliations, d, activeLocationId, defaultLocationId);

  // The register cash drawer lives on POS (not just Reports), so load cash
  // reconciliations for anyone who can handle cash the moment they're on POS —
  // and on Reports. Without this the drawer summary is blank and Open Drawer /
  // cash-log writes have no live record to read-modify-write against.
  // Drop-Off is included too: settling a device buyer in cash writes a cashOut entry
  // to today's drawer record (handleSettleDeviceBuyer, via commitDrawerRecord) —
  // without cashReconciliations already loaded, commitDrawerRecord's merge
  // would build off an empty local record and overwrite the real one (opening
  // float and all) with a stripped-down doc containing only that one entry.
  const canLogCash = allow('cash.log');
  const canManageDropoffs = allow('dropoffs.manage');
  useEffect(() => {
    if (view === 'reports' || (view === 'pos' && canLogCash) || (view === 'dropoff' && canManageDropoffs)) enableCashData();
  }, [view, canLogCash, canManageDropoffs, enableCashData]);

  // Write an activity entry to Firestore (Recent Activity is generated from DB changes)
  const logActivity = (text: string) => { if (uid) logActivityDoc(uid, mkActivity(text)).catch(() => {}); };

  // A crash that nobody screenshots is still recoverable after the fact.
  // Called from the error boundary, which wraps this in its own try/catch —
  // but everything in here is already non-throwing (both writes swallow their
  // own rejections), so a logging failure can never re-enter the boundary
  // that is currently rendering a crash.
  const handleCrash = (report: CrashReport) => {
    logActivity(crashActivityLine(report));
    audit('app.crash', 'app', crashId(report), undefined, {
      screen: report.screen,
      message: report.message,
      at: report.at,
      appVersion: report.appVersion,
    });
  };

  /**
   * A WRITE THAT MOVES MONEY, STOCK OR HOURS FAILED, AND SOMEBODY HAS TO KNOW.
   *
   * ~16 catch blocks in this file used to handle a failure entirely by calling
   * console.error. The drawer bug that cost real money hid in exactly one of
   * them for weeks: the shop carried on, the screen showed a figure that had
   * never been saved, and nothing said otherwise.
   *
   * Every such catch now routes here. Non-throwing by construction, so it can
   * be used inside a .catch() without turning a failed write into an unhandled
   * rejection on top of it.
   */
  const writeFailed = (what: string, e: unknown, consequence?: string) => {
    console.error(`${what} failed`, e);
    try { captureError(e, { where: 'writeFailed', what }); } catch { /* reporting is best-effort */ }
    try {
      // IT DOES NOT ASSERT A CAUSE IT DOES NOT KNOW.
      //
      // This said "Check your connection and try again" for EVERY failed
      // write. A return with a blank restocking fee was rejected by Firestore
      // for an undefined field value, and the owner spent real time chasing
      // connectivity because the message told them to. The connection is now
      // offered as one possibility rather than stated as the reason.
      //
      // Deliberately NOT a classification of error codes into causes: a wrong
      // guess is what caused this, and getting it right is a bigger change
      // than a message. What stays is the part that was always true and
      // useful — what failed, what it means, and to tell the owner.
      window.alert(
        `${what} could NOT be saved.\n\n`
        + (consequence ? `${consequence}\n\n` : '')
        + 'Please try again. If it keeps failing, write it down and tell the owner — '
        + 'it may be your connection, or it may be a problem in the app.',
      );
    } catch { /* no window (tests) — the console line above is still there */ }
  };

  // Append an audit entry (who / what / before / after)
  const audit = (action: string, entityType: string, entityId?: string, before?: any, after?: any) => {
    if (!uid || !appUser) return;
    logAudit(uid, { id: newId(), ts: Date.now(), userId: appUser.id, userEmail: appUser.email, action, entityType, entityId, before, after }).catch(() => {});
  };

  // --- Global Search: permission-scoped data (empty categories = no results) ---
  const canAnalytics = (appUser?.role === 'owner' || appUser?.role === 'manager') && allow('reports.profit.detailed');
  // Notes are the one surface with no permission of its own — a page's audience
  // is set per note, so "can this role reach Notes at all" is a data question,
  // not an rbac one. A role with nothing visible gets no nav item and no route.
  const canSeeAnyNote = useMemo(() => canOpenNotes(appUser?.role, notes), [appUser?.role, notes]);
  const searchPages: SearchPage[] = useMemo(() => {
    const p: SearchPage[] = [{ id: 'dashboard', label: 'Dashboard', keywords: 'home overview', view: 'dashboard' }];
    if (canAnalytics) p.push({ id: 'analytics', label: 'Analytics', keywords: 'reports owner profit', view: 'analytics' });
    p.push({ id: 'grid', label: 'Inventory', keywords: 'stock devices accessories', view: 'grid' });
    p.push({ id: 'pos', label: 'Checkout', keywords: 'sell quick sale pos sales', view: 'pos' });
    if (allow('inventory.add')) p.push({ id: 'quickpurchase', label: 'Quick Purchase', keywords: 'buy purchase device counter cash', view: 'quickpurchase' });
    if (allow('repairs.tech')) p.push({ id: 'repairs', label: 'Repairs', keywords: 'tickets', view: 'repairs' });
    // THE THIRD ROUTE TO THE TAB, and the easiest to miss: global search
    // offers views as navigable PAGES. Gating the two nav entries and leaving
    // this would keep the tab one ⌘K away at a store that does not build.
    if (allow('builds.manage') && storeBuildsPcs) p.push({ id: 'pcbuilds', label: 'PC Builds', keywords: 'custom pc desktop computer build parts gaming', view: 'pcbuilds' });
    if (allow('sales.complete')) p.push({ id: 'offers', label: 'Offers', keywords: 'wholesale offer quote buyer batch lot bulk sheet', view: 'offers' });
    if (allow('timeclock.use')) p.push({ id: 'timeclock', label: 'Time Clock', keywords: 'clock in out hours shift break payroll pay', view: 'timeclock' });
    if (allow('closeout.view')) p.push({ id: 'closeout', label: 'Close Out', keywords: 'end of day summary lock up reconcile', view: 'closeout' });
    if (allow('reports.view')) p.push({ id: 'customers', label: 'Customers', keywords: 'crm clients', view: 'customers' });
    if (allow('dropoffs.manage')) p.push({ id: 'dropoff', label: 'Drop-Offs', view: 'dropoff' });
    if (allow('audit.view')) p.push({ id: 'audit', label: 'Audit Log', view: 'audit' });
    if (allow('users.tech')) p.push({ id: 'users', label: 'Users', keywords: 'staff roles permissions', view: 'users' });
    if (canSeeAnyNote) p.push({ id: 'notes', label: 'Notes', view: 'notes' });
    if (allow('reports.profit.summary')) p.push({ id: 'ai', label: 'AI Assistant', view: 'ai' });
    p.push({ id: 'labels', label: 'Labels', keywords: 'print qr barcode', view: 'grid' });
    p.push({ id: 'settings', label: 'Settings', keywords: 'backup preferences', action: 'settings' });
    return p;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [appUser?.role, appUser?.allowProfit, canSeeAnyNote, storeBuildsPcs]);

  const searchData: SearchData = useMemo(() => ({
    inventory: data,
    repairs: allow('repairs.tech') ? repairs : [],
    batches: [],
    customers: allow('reports.view') ? customers : [],
    sales: allow('reports.view') ? salesTransactions : [],
    users: allow('users.tech') ? workspaceUsers : [],
    pages: searchPages,
    // Only so a PART SERIAL finds the custom PC it is inside — and NOT
    // gated on the store (stage 9). This feeds the warranty answer, whose
    // result navigates to the SALE rather than to the builds tab, so it
    // routes nobody into a view that would refuse them; and a covered
    // machine has to be answerable at either counter. The PAGE entry above,
    // which IS a route to the tab, is gated.
    builds: pcBuilds,
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [data, repairs, customers, salesTransactions, workspaceUsers, searchPages, pcBuilds, appUser?.role, appUser?.allowProfit]);

  // Standing, actionable alerts for the notifications menu (low stock, overdue /
  // unclaimed repairs). Derived from live data already in memory.
  /**
   * How many phones and tablets are sitting ungraded.
   *
   * Counted here rather than in the Settings panel because this is where the
   * inventory already is, and a panel that grew its own copy of the shelf to
   * answer one number would be a second place for the shelf to be wrong.
   */
  const ungradedDevices = useMemo(() => data.filter(needsGrading).length, [data]);

  /**
   * Why each phone and tablet is or is not on the website.
   *
   * Computed here for the same reason the ungraded count is: the inventory
   * is already in memory, and a Settings panel that grew its own copy of the
   * shelf to answer one question would be a second place for the shelf to be
   * wrong. Owner-only in practice — the panel is the only reader.
   */
  const shopifySkips = useMemo(() => shopifySkipBreakdown(data), [data]);
  const shopifyNoImage = useMemo(() => productsWithoutImage(data), [data]);
  const shopifyWeakImage = useMemo(() => productsWithWeakPhoto(data), [data]);

  // The Shopify panel's "Review them in Inventory" link. Held here because
  // InventoryView unmounts on every view change, so the filter has to arrive
  // with the mount (see its `openWithStatusFilter`).
  const [invStatusFilter, setInvStatusFilter] = useState<string | undefined>(undefined);

  const alerts = useMemo(() => buildAlerts({ inventory: data, repairs, shopifyOrderAlerts, now: Date.now(), agingDays: settings.operations.agingInventoryDays }), [data, repairs, shopifyOrderAlerts, settings.operations.agingInventoryDays]);

  /**
   * THE PAID-BREAK POLICY, DERIVED ONCE.
   *
   * Which break reasons are paid, and the ceiling on paid break time per
   * shift. Every screen, the kiosk, the pay stub, the CSV, the per-store wage
   * split and the payroll figures take THIS value — the cap lives in
   * domain/timeclock.ts's helpers, so it lands everywhere at once. Handing one
   * caller the reason list and another the whole policy is how store-level
   * profit and company payroll would come to disagree by exactly the capped
   * minutes.
   */
  const paidBreakRule = useMemo<PaidBreakPolicy>(() => ({
    reasons: settings.operations.paidBreakReasons || [],
    capMinutes: settings.operations.paidBreakCapMinutes || 0,
  }), [settings.operations.paidBreakReasons, settings.operations.paidBreakCapMinutes]);

  // Dashboard "payroll due" nudge — most-recently-ended pay period with
  // unpaid worked hours, using the owner's configured cycle/anchor. Only
  // meaningful once timeEntries/payPeriods are loaded (enableExtendedData is
  // triggered for owner/manager on Dashboard visit — see the effect above).
  const dashboardPayrollDue = useMemo(
    () => payrollDue(timeEntries, workspaceUsers, payPeriods, Date.now(), PAY_CYCLE_DAYS[settings.payroll.cycle], settings.payroll.anchorISO, paidBreakRule, rateAtFor),
    [timeEntries, workspaceUsers, payPeriods, settings.payroll.cycle, settings.payroll.anchorISO, paidBreakRule],
  );

  // Keeps crash reports (services/errorReporting.ts) tagged with where the
  // user was and what they could do — debugging context, not PII (role is a
  // job title, not a name).
  useEffect(() => { setErrorContext({ route: view, role: appUser?.role }); }, [view, appUser?.role]);

  // Per-user notification read state persists on the user doc, so it follows the
  // staff member across devices instead of living in this browser's localStorage.
  const handleMarkNotificationsSeen = (ts: number) => {
    if (appUser) updateUserDoc(appUser.id, { notifSeenTs: ts }).catch(() => {});
  };

  const handleSearchSelect = (r: SearchResult) => {
    setShowFinder(false);
    switch (r.type) {
      case 'page': if (r.action === 'settings') setShowSettingsModal(true); else if (r.view) navigate(r.view); break;
      case 'inventory': { const it = data.find(i => i.id === r.itemId); if (it) { setEditingItem(it); setView('edit'); } break; }
      case 'repair': setFocusRepairId(r.itemId); navigate('repairs'); break;
      case 'customer': setFocusCustomerId(r.itemId); navigate('customers'); break;
      case 'sale':
      // A warranty hit routes to the buyer, where the sale and its history live.
      case 'warranty': if (r.customerId) { setFocusCustomerId(r.customerId); navigate('customers'); } break;
      case 'user': navigate('users'); break;
    }
  };

  // Seed sample data into Firestore (demo option only)
  const handleSeedSampleData = async () => {
    if (!uid || !allow('inventory.add')) return;
    await seedSampleData(uid, INITIAL_DATA);
    logActivity('Sample data loaded');
    audit('backup.seed', 'inventory');
  };


  // Global Search: Cmd/Ctrl+K toggles the command palette.
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && (e.key === 'k' || e.key === 'K')) { e.preventDefault(); setShowFinder(s => !s); }
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, []);

  // THEME HANDLING
  useEffect(() => {
    if (darkMode) {
      document.documentElement.classList.add('dark');
      localStorage.setItem('bizTrackTheme', 'dark');
    } else {
      document.documentElement.classList.remove('dark');
      localStorage.setItem('bizTrackTheme', 'light');
    }
  }, [darkMode]);

  // Apply the workspace theme preference. 'system' follows the OS setting live;
  // 'light'/'dark' pin it. The header toggle still works within a session.
  useEffect(() => {
    const t = settings.appearance.theme;
    if (t === 'system') {
      if (typeof window === 'undefined' || !window.matchMedia) return;
      const mq = window.matchMedia('(prefers-color-scheme: dark)');
      setDarkMode(mq.matches);
      const handler = (e: MediaQueryListEvent) => setDarkMode(e.matches);
      mq.addEventListener('change', handler);
      return () => mq.removeEventListener('change', handler);
    }
    setDarkMode(t === 'dark');
  }, [settings.appearance.theme]);

  // Mirror the workspace's custom label sizes into the local cache so the label
  // modals (which don't receive settings as props) can read the merged list.
  useEffect(() => { cacheLabelSizes(settings.labels.customSizes); }, [settings.labels.customSizes]);

  // Mirror the owner's label content padding / line spacing / push-down
  // overrides the same way, so the label modals' HTML/PDF paths apply them
  // live without settings as props.
  useEffect(() => {
    cacheLabelSpacing({ paddingMm: settings.labels.paddingMm, lineGapMm: settings.labels.lineSpacingMm, pushDownMm: settings.labels.contentPushDownMm });
  }, [settings.labels.paddingMm, settings.labels.lineSpacingMm, settings.labels.contentPushDownMm]);

  // Mirror the store profile (business identity) into the local cache so the
  // checkout hook can print a proper invoice header without settings as props.
  useEffect(() => { cacheStoreProfile(settings.general); }, [settings.general]);

  // Mirror the owner's "QR encodes" choice into the same local label-prefs blob
  // the label modal reads (it doesn't receive settings as props), so a device's
  // QR encodes the configured field (SKU / ID / IMEI / URL).
  useEffect(() => {
    try {
      const prev = JSON.parse(localStorage.getItem('ftt_label_tpl_v1') || '{}');
      localStorage.setItem('ftt_label_tpl_v1', JSON.stringify({ ...prev, qrContent: settings.labels.qrContent }));
    } catch { /* ignore */ }
  }, [settings.labels.qrContent]);

  // Whether the Quick Sale cart currently has unsold items — kept as a ref
  // (not state) since it's only read inside navigate()/beforeunload, not rendered.
  const cartDirtyRef = useRef(false);
  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (view === 'pos' && cartDirtyRef.current) { e.preventDefault(); e.returnValue = ''; }
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [view]);

  // Apply the configured default landing page once, on first load.
  const landingAppliedRef = useRef(false);
  useEffect(() => {
    if (landingAppliedRef.current || !appUser || dbLoading) return;
    landingAppliedRef.current = true;
    const lv = settings.dashboard.landingView;
    if (lv && lv !== 'dashboard' && lv !== 'entry' && lv !== 'edit') setView(lv);
  }, [appUser, dbLoading, settings.dashboard.landingView]);

  // --- Inventory routing (/inventory/<section>) -------------------------------
  // Open Inventory at a section, syncing the URL so refresh + shared links work.
  const goInventory = (s: InvSection) => {
    setInvSection(s);
    setView('grid');
    const path = invPath(s);
    if (window.location.pathname !== path) window.history.pushState(null, '', path);
  };
  // Navigation wrapper for every nav surface: clicking Inventory opens Devices;
  // every other page pushes its own path so a refresh / shared link restores it.
  // Leaving Quick Sale used to warn first if the cart had items (never rung
  // up) — removed now that the cart auto-saves (hooks/useCheckout.ts's
  // persist option) and is restored, re-validated against live data, the
  // next time Quick Sale is reopened in this tab. Leaving really is safe now,
  // so the redundant confirm() is gone; cartDirtyRef/onCartDirtyChange stay
  // wired only for the beforeunload handler below, which guards an actual
  // browser tab close — that genuinely still loses the sessionStorage-backed
  // save, unlike in-app navigation.
  const navigate = (v: ViewState) => {
    if (v === 'grid') { goInventory(DEFAULT_INV_SECTION); return; }
    const path = viewPath(v);
    if (isRoutableView(v) && window.location.pathname !== path) window.history.pushState(null, '', path);
    setView(v);
  };
  // On first load, restore the page (and inventory section) from the URL.
  useEffect(() => {
    const s = parseInvPath(window.location.pathname);
    if (s) {
      landingAppliedRef.current = true; // an explicit inventory URL wins over the configured landing page
      setInvSection(s);
      setView('grid');
      const path = invPath(s);
      if (window.location.pathname !== path) window.history.replaceState(null, '', path);
    } else {
      const v = parseViewPath(window.location.pathname);
      // A real, non-dashboard page in the URL wins over the configured landing page.
      if (v && v !== 'dashboard' && isRoutableView(v)) { landingAppliedRef.current = true; setView(v); }
    }
    // Back/forward across the whole app (inventory sections included).
    const onPop = () => {
      const sec = parseInvPath(window.location.pathname);
      if (sec) { setInvSection(sec); setView('grid'); return; }
      const v = parseViewPath(window.location.pathname);
      setView(v && isRoutableView(v) ? v : 'dashboard');
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Keep the localStorage-mirrored POS tax rate in sync with the live Firestore
  // settings on every load (not just when Settings happens to get saved) — a
  // browser/terminal that's never had Settings manually saved on it used to
  // fall back to the hardcoded 13% default indefinitely instead of the shop's
  // actual configured rate. Runs whenever `settings` changes, so it also picks
  // up a rate change saved from a different device.
  useEffect(() => {
    try { localStorage.setItem('posSettings', JSON.stringify({ taxRate: settings.tax.percent })); }
    catch { /* ignore */ }
  }, [settings.tax.percent]);

  // Ticking a paid-break reason recalculates hours for every period that has
  // not been paid yet. Already-paid periods carry a snapshot and are safe, but
  // the owner must be told the real number before the change lands — so this
  // computes it rather than asserting a sentence.
  const paidBreakImpactOf = (after: PaidBreakPolicy) => paidBreakChangeImpact({
    entries: timeEntries,
    users: workspaceUsers,
    approvals: payPeriodApprovals,
    paid: payPeriods,
    before: paidBreakRule,
    after,
    now: Date.now(),
    days: PAY_CYCLE_DAYS[settings.payroll.cycle],
    anchorISO: settings.payroll.anchorISO,
  });

  const confirmPaidBreakChange = (after: PaidBreakPolicy): boolean =>
    window.confirm(paidBreakChangeMessage(paidBreakImpactOf(after), { before: paidBreakRule, after }));

  // Persist owner settings to Firestore, and mirror the few values that other
  // components read from localStorage (POS tax rate, default label template).
  const handleSaveSettings = async (next: AppSettings) => {
    if (!uid || !allow('settings.manage')) return;
    // Record which sections actually changed (e.g. ['tax','labels']) rather than a
    // generic "Settings updated" with no detail.
    const changed = changedSettingsSections(settings, next);
    // A paid-break change rewrites hours for every unpaid period, so it gets
    // its own audit entry — old reasons, new reasons, and how many periods
    // recalculated — instead of hiding inside "Settings updated: operations".
    // THE GATE IS THE WHOLE POLICY, not just the reason list: a cap change
    // with an unchanged list would otherwise have slipped through with no
    // audit entry at all (domain/paidBreakChange.ts's samePaidBreakRule).
    const breaksBefore: PaidBreakPolicy = paidBreakRule;
    const breaksAfter: PaidBreakPolicy = {
      reasons: next.operations.paidBreakReasons || [],
      capMinutes: next.operations.paidBreakCapMinutes || 0,
    };
    await saveSettings(uid, next);
    audit('settings.update', 'settings', 'app', undefined, { changed });
    if (!samePaidBreakRule(breaksBefore, breaksAfter)) {
      audit('settings.paid_breaks', 'settings', 'app',
        { paidBreakReasons: [...breaksBefore.reasons], paidBreakCapMinutes: breaksBefore.capMinutes },
        paidBreakChangeAudit(breaksBefore, breaksAfter, paidBreakImpactOf(breaksAfter)));
    }
    logActivity(changed.length ? `Settings updated: ${changed.join(', ')}` : 'Settings updated');
    try {
      localStorage.setItem('posSettings', JSON.stringify({ taxRate: next.tax.percent }));
      const prevTpl = JSON.parse(localStorage.getItem('ftt_label_tpl_v1') || '{}');
      localStorage.setItem('ftt_label_tpl_v1', JSON.stringify({ ...prevTpl, template: next.labels.defaultSize }));
      cacheLabelSizes(next.labels.customSizes);
      cacheLabelSpacing({ paddingMm: next.labels.paddingMm, lineGapMm: next.labels.lineSpacingMm, pushDownMm: next.labels.contentPushDownMm });
    } catch { /* ignore */ }
  };

  // A device that sells while a repair ticket on it is still open. The sale
  // deliberately does NOT close the ticket — somebody's unfinished work would
  // be silently discarded — so it stamps `deviceSoldAt` instead. The device
  // stops displaying as in-repair immediately (that rule reads the device, see
  // domain/repairVisibility), and the stamp surfaces the ticket in Repairs as
  // needing attention so it is finished or cancelled deliberately rather than
  // left orphaned. Idempotent: re-running a sale path can't churn the ticket.
  const stampSoldDeviceRepairs = (inventoryIds: string[], exceptRepairId?: string) => {
    if (!uid || !inventoryIds.length) return;
    const now = Date.now();
    const ids = new Set(inventoryIds);
    repairsRef.current.filter(r => r.id !== exceptRepairId && !!r.inventoryId && ids.has(r.inventoryId)).forEach(r => {
      const stamp = markTicketDeviceSold(r, now);
      if (!stamp) return;
      saveItem(uid, 'repairs', { ...r, ...stamp });
      logActivity(`${r.repairNumber} — device sold while this repair is still open`);
      audit('repair.device_sold', 'repair', r.id, undefined, stamp);
    });
  };

  // --- Inventory writes go straight to Firestore; live subs update the UI ---
  // Leaving the form IS the success message on this screen, so it happens only
  // once the write has actually landed. It used to navigate away on the next
  // line regardless, which is the same failure Quick Purchase had: the entry
  // is gone from the screen and may never have been saved.
  const handleSaveItem = async (raw: InventoryItem) => {
    // Entering an Actual sale price on the form records a direct sale (stamps
    // soldDate + marks sold) so it counts in reporting like a Quick Sale.
    // WHERE IT WAS TAKEN IN, on creation only (stage 7). `stampStore` leaves
    // an existing id alone — a received device must keep the destination's —
    // and `isNew` is the second lock on that: an EDIT of a device created
    // before this shipped must not have today's shop written onto it, which
    // would be the backfill this change deliberately refuses.
    const isNew = !dataRef.current.some(i => i.id === raw.id);
    const item = isNew ? stampStore(applyDirectSale(raw), activeLocationId) : applyDirectSale(raw);
    if (uid && (isNew ? allow('inventory.add') : allow('inventory.edit'))) {
      const outcome = await saveItemSettled(uid, collectionFor(item), item);
      if (isNew) { logActivity(`${item.sku || item.item || 'Item'} added${queuedSuffix(outcome === 'queued')}`); audit('inventory.add', collectionFor(item), item.id, undefined, item); }
      else audit('inventory.edit', collectionFor(item), item.id);
      if (item.soldDate && !raw.soldDate) stampSoldDeviceRepairs([item.id]);
    }
    goInventory(DEFAULT_INV_SECTION);
    setEditingItem(undefined);
  };

  /**
   * DELETE A STOCK ROW, AND EVERYTHING KEYED TO IT.
   *
   * Three things happen, in this order, and the order is the point:
   *
   *   1. THE AUDIT ENTRY IS WRITTEN FIRST, carrying the whole item as
   *      `before` — SKU, cost, repair cost, price, IMEI, who bought it. It has
   *      to be first: after the row is gone there is nothing left to describe
   *      it, and auditLogs is append-only in firestore.rules, so the entry
   *      outlives the record it is about. That is what makes a manager's
   *      delete traceable rather than simply a row that used to be there.
   *   2. The IMEI index entry and the device document go together
   *      (services/firestoreDb.ts's deleteInventoryItem), index first, so a
   *      failure cannot leave a claim on an identity nothing owns.
   *   3. Its photos are removed from Storage. A device photo outliving its
   *      device is a file the shop pays for monthly and nobody can reach.
   *
   * A failure is SAID OUT LOUD. This used to be fire-and-forget: a rules
   * rejection — which is exactly what a manager got until this change — left
   * the row on screen with nothing to explain it, and the natural next move is
   * to tap delete again.
   */
  const handleDeleteItem = async (id: string) => {
    if (!uid || !allow('inventory.delete')) return;
    const target = dataRef.current.find(i => i.id === id);
    const collection = target ? collectionFor(target) : 'inventory';
    audit('inventory.delete', collection, id, target);
    try {
      await deleteInventoryItem(uid, collection, target || { id });
    } catch (e) {
      writeFailed('The item', e, 'It has not been deleted.');
      return;
    }
    logActivity(`${target?.sku || target?.item || 'Item'} deleted`);
    // Best effort, and deliberately after the row is gone: a photo that will
    // not delete must not keep a device the owner asked to remove.
    for (const photo of target?.photos || []) {
      deleteDevicePhotoObjects(uid, id, photo).catch(() => { /* orphan file, not a blocked delete */ });
    }
  };

  // Update single field (inline edit). Returns the write's promise so bulk
  // callers (e.g. Inventory's multi-select actions) can detect per-item
  // failures instead of assuming every write in a batch succeeded.
  const handleUpdateItem = (id: string, field: keyof InventoryItem, value: any): Promise<void> => {
    if (!uid || !allow('inventory.edit')) return Promise.resolve();
    const target = dataRef.current.find(i => i.id === id);
    if (!target) return Promise.reject(new Error(`Item ${id} not found`));
    const label = target.sku || target.item || id;
    if (field === 'deviceStatus') logActivity(`${label} marked ${String(value).replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase())}`);
    else if (field === 'quantity') { logActivity(`${label} quantity updated`); audit('accessory.quantity', collectionFor(target), id, { quantity: target.quantity }, { quantity: value }); }
    // A cost that is ALREADY recorded may only be changed by somebody who can
    // see it. Checked BEFORE anything is audited or written: without this,
    // re-typing the field would be a way to learn it — type a number and watch
    // whether the app treats it as a change. The UI renders these cells
    // read-only, so reaching here means the guard is doing real work.
    if (isCostEntryField(field as string)
      && costAccessFor(allow('reports.profit.detailed'), (target as any)[field]) === 'locked') {
      return Promise.resolve();
    }
    audit('inventory.edit', collectionFor(target), id, { [field]: (target as any)[field] }, { [field]: value });
    // RECORDING A COST gets its own audit entry, distinct from the generic
    // inventory.edit above. It is the moment a device stops looking like 100%
    // margin, and the owner needs to be able to see who supplied the number
    // without reading every edit on the row.
    if (isCostEntry(field as string, (target as any)[field], value)) {
      audit('inventory.cost_recorded', collectionFor(target), id, undefined, {
        field, value, device: label, by: appUser?.email,
      });
      logActivity(`${label} — ${field === 'repairCost' ? 'repair cost' : 'cost'} recorded`);
    }
    /**
     * A TARGET UNDER THE FLOOR, WARNED ON HERE TOO — a hole this closes.
     *
     * `handleSaveInventoryItem` (the Add/Edit form) has always warned when a
     * saved target sits below the minimum the device may sell for. This
     * handler — the INLINE path, used by the Inventory grid's own Target cell
     * and now by the offer screen's — never did. So the same mistake typed
     * into the grid was accepted in silence, which was already true before
     * the offer screen existed and would simply have been inherited by it.
     *
     * Same wording, same owner-facing gate (it takes cost visibility to be
     * able to act on it), same warn-don't-block: the owner may have a reason,
     * and the write below goes ahead either way.
     */
    if (field === 'targetSalePrice'
      && allow('reports.profit.detailed')
      && targetBelowFloor({ ...target, targetSalePrice: value },
        { minMarginPercent: settings.operations.minMarginPercent, minMarginDollars: settings.operations.minMarginDollars })) {
      window.alert(`${TARGET_BELOW_FLOOR_NOTE}\n\n${label} is saved, but its target price is below the minimum it may sell for.`);
    }
    // Entering an Actual sale price inline records a direct sale: stamp soldDate +
    // mark sold (like Quick Sale) so it leaves active stock and feeds reporting.
    const next = applyDirectSale({ ...target, [field]: value });
    if (field === 'salePrice' && next.soldDate && !target.soldDate) logActivity(`${label} sold for $${(next.salePrice || 0).toFixed(2)}`);
    if (next.soldDate && !target.soldDate) stampSoldDeviceRepairs([next.id]);
    return saveItem(uid, collectionFor(target), next);
  };

  // Update an entire row
  const handleUpdateRow = (updatedItem: InventoryItem) => { if (uid && allow('inventory.edit')) saveItem(uid, collectionFor(updatedItem), updatedItem); };

  // Generate the next unique internal SKU for a kind/device type (never reused).
  // Allocation is atomic: the counter is read-incremented-written inside a
  // Firestore transaction, so two staff generating a SKU at once can't collide.
  const handleGenerateSku = async (kind: ItemKind, deviceType?: DeviceType): Promise<string> => {
    const prefix = skuPrefix(kind, deviceType);
    if (!uid) return nextSku(prefix, skuRef.current, dataRef.current).sku; // no workspace yet (unauthenticated preview)
    try {
      const { sku, counters } = await allocateSku(uid, prefix, dataRef.current);
      skuRef.current = counters;
      setSkuCounters(counters);
      return sku;
    } catch (e) {
      // SKU allocation cannot be made safe offline — the counter is the only
      // thing stopping two devices taking the same number, and two
      // disconnected clients cannot agree on it. So this refuses and SAYS SO,
      // rather than rejecting with a raw Firebase error or inventing a
      // provisional SKU that somebody would have to reconcile later.
      if (e instanceof OfflineError) window.alert(e.message);
      throw e;
    }
  };

  /**
   * THE SKU A NEW ROW WOULD GET, without allocating it.
   *
   * The inventory grid's quick-add row shows this the moment it appears, so
   * the number is visible before anything is typed and can only be replaced
   * deliberately. It runs the SAME pure `nextSku` the allocator runs, against
   * the local counter mirror and the live inventory.
   *
   * IT RESERVES NOTHING, deliberately. An abandoned quick-add row must leave
   * nothing behind, and `nextSku` never reuses a number — so allocating one
   * just to display it would burn a number on every row somebody started and
   * walked away from. The authoritative number is still allocated atomically
   * on the first real edit (handleGenerateSku above), which is also what makes
   * two rows in a row get different SKUs.
   *
   * The only cost is that another terminal allocating in between makes the
   * preview one number stale. The row still saves with a correct, unique SKU —
   * it is just not always the one that was on screen, which is the right way
   * round: a visible number that is occasionally off by one beats a blank
   * field that silently eats the real one.
   */
  const previewSku = (kind: ItemKind, deviceType?: DeviceType): string =>
    nextSku(skuPrefix(kind, deviceType), skuRef.current, dataRef.current).sku;

  // Add or update a single inventory item (device or accessory) from InventoryView
  const handleSaveInventoryItem = async (raw: InventoryItem) => {
    if (!uid) return;
    // Entering an Actual sale price records a direct sale (private sale, trade
    // show, …): stamp soldDate + mark sold so it leaves active stock and feeds
    // the dashboard/P&L the same way Quick Sale does.
    // Stamped on creation only — see handleSaveItem above for why `isNew`
    // guards it rather than `stampStore` alone.
    const isNew = !dataRef.current.some(i => i.id === raw.id);
    const item = isNew ? stampStore(applyDirectSale(raw), activeLocationId) : applyDirectSale(raw);
    if (isNew ? !allow('inventory.add') : !allow('inventory.edit')) return;
    if (isNew) { logActivity(`${item.sku || item.item || 'Item'} added`); audit('inventory.add', collectionFor(item), item.id, undefined, item); }
    else audit('inventory.edit', collectionFor(item), item.id);
    if (item.soldDate && !raw.soldDate) logActivity(`${item.sku || item.item || 'Device'} sold for $${(item.salePrice || 0).toFixed(2)}`);
    // A TARGET UNDER THE FLOOR is a pricing mistake, and the moment to catch
    // it is here — not at the till with a customer waiting. Owner-facing only
    // (it takes cost visibility to be able to act on it), and it warns rather
    // than blocks: the owner may have a reason.
    if (allow('reports.profit.detailed')
      && targetBelowFloor(item, { minMarginPercent: settings.operations.minMarginPercent, minMarginDollars: settings.operations.minMarginDollars })) {
      window.alert(`${TARGET_BELOW_FLOOR_NOTE}\n\n${item.sku || item.item || 'This device'} is saved, but its target price is below the minimum it may sell for.`);
    }
    // Awaited and allowed to REJECT: ItemFormModal keeps the form open and
    // shows the reason rather than closing on a write that never happened.
    const outcome = await saveItemSettled(uid, collectionFor(item), item);
    if (item.soldDate && !raw.soldDate) stampSoldDeviceRepairs([item.id]);
    return { queued: outcome === 'queued' };
  };

  // Quick Purchase (QuickPurchaseView): the buying-side counterpart to Quick
  // Sale — creates a real inventory record (status 'ready', same as a normal
  // Add Item save) and, when store-paid, logs the drawer cash-out in the same
  // action (same pattern as the FTT Personal repair purchase-cost feature —
  // see domain/autoInventory.ts's autoInventoryPurchaseDrawerEffect).
  /**
   * NOTHING IS CLAIMED UNTIL IT IS WRITTEN.
   *
   * A reported Quick Purchase never reached inventory. The view called this
   * without awaiting it, then said "Saved" and wiped the form — so a SKU
   * allocation that threw (it re-throws on any failure) lost the purchase
   * behind a success message, with everything the staff member had typed gone.
   *
   * This now REJECTS on failure, and the view awaits it: the form stays
   * exactly as typed and the real reason is shown. And the drawer cash-out
   * happens only AFTER the device is saved — the shop must never pay out for
   * a phone that isn't in inventory.
   */
  const handleQuickPurchase = async (input: QuickPurchaseSaveInput) => {
    if (!uid || !allow('inventory.add')) throw new Error('You don\'t have permission to add inventory.');
    const sku = await handleGenerateSku('device');
    // Always a new device, so no `isNew` guard is needed here.
    const item = stampStore(buildQuickPurchaseItem(input, { id: newId(), sku }, todayISO()), activeLocationId);
    const outcome = await saveItemSettled(uid, 'inventory', item);
    // Only now is any of this true.
    logActivity(`${item.sku} added — quick purchase ($${item.purchaseCost.toFixed(2)})${queuedSuffix(outcome === 'queued')}`);
    audit('inventory.add', 'inventory', item.id, undefined, item);

    const purchaseEffect = quickPurchaseDrawerEffect(input.purchaseCost, input.paidBy);
    if (purchaseEffect) {
      const date = todayISO();
      const listKey: 'cashIn' | 'cashOut' = purchaseEffect.kind;
      const entry = { id: newId(), amount: purchaseEffect.amount, note: `Quick Purchase — ${item.item}` };
      const saved = await commitDrawerRecord(date, {}, { [listKey]: [entry] }, { path: 'quickPurchase', purchaseId: item.id });
      // The device IS saved at this point, so a drawer failure is not a reason
      // to tell the buyer their purchase was lost — it is its own problem, and
      // writeFailed (inside commitDrawerRecord) has already said so.
      if (saved) logActivity(`Cash paid out $${purchaseEffect.amount.toFixed(2)} — quick purchase (${item.item})${queuedSuffix(saved.queued)}`);
    }
    return { queued: outcome === 'queued' };
  };

  // Sell a cart: mark devices sold in Firestore, decrement accessory quantities,
  // create a sales transaction + customer, log activity — one atomic commit.
  const handleSellCart = (payload: CartCheckout) => {
    if (!uid || !allow('sales.complete')) return;
    // WHO RANG IT, from the authenticated user — never from the payload. The
    // below-minimum review list needs it to answer "who is discounting", and
    // a seller the client could set would not be an answer.
    const transaction: SalesTransaction = {
      ...payload.transaction,
      soldBy: appUser.id,
      soldByEmail: appUser.email,
      // WHERE IT WAS RUNG, from this terminal's store — not from the payload,
      // same reasoning as the seller above. The day's cash sales are what the
      // store's drawer is counted against (domain/reports.ts's
      // expectedCashForDateAt), so an unstamped sale would be counted into the
      // default store's till. Omitted entirely when no store list exists, so
      // nothing is stamped with a location the workspace does not have.
      ...(activeLocationId ? { locationId: activeLocationId } : {}),
    };
    const balanceOwing = transaction.balanceOwing || 0;
    const isLayaway = balanceOwing > 0;
    audit('sale.complete', 'sale', transaction.id, undefined, { totalPaid: transaction.totalPaid, lines: transaction.lines.length, deposit: transaction.deposit, balanceOwing: balanceOwing || undefined });
    // BELOW THE MINIMUM. One audit entry per discounted line, so the owner can
    // review each one rather than a sale-level flag that hides which device it
    // was. The floor and the cost go in the RECORD only — it is owner-visible,
    // and without them it cannot answer how far below the price was.
    transaction.lines.forEach((l, lineIndex) => {
      if (!l.belowFloor) return;
      audit('sale.below_minimum', 'sale', transaction.id, undefined, buildBelowFloorSaleAudit({
        sellerUid: appUser.id, sellerEmail: appUser.email,
        inventoryId: l.inventoryId,
        deviceLabel: l.name || `Line ${lineIndex + 1}`,
        salePrice: l.unitPrice || 0,
        transactionId: transaction.id,
        floorPrice: l.floorAtSale ?? null,
        costAtSale: l.costAtSale ?? null,
        at: Date.now(),
      }));
      logActivity(`${l.name || 'Device'} sold below minimum price by ${appUser.email.split('@')[0]}`);
    });
    // Pass a signed delta (not an absolute quantity): commitSale applies it with
    // Firestore's atomic increment(), so two concurrent sales of the same
    // accessory both subtract correctly instead of one silently overwriting the
    // other off a shared stale snapshot.
    const accessoryUpdates = Object.entries(payload.accessoryQtys).map(([id, soldQty]) => ({ id, delta: stockChange(soldQty) }));
    // Delist reminder (durable copy of the confirmation-screen notice — see
    // useCheckout's delistReminders): a device flagged listed elsewhere that
    // just sold in-store for real (not a layaway hold). listedPlatforms is
    // already cleared on payload.soldRows by the time it gets here, so the
    // "was it listed" check reads the pre-sale snapshot still in dataRef.
    const delistNotices: ActivityEntry[] = isLayaway ? [] : payload.soldRows
      .map(d => dataRef.current.find(i => i.id === d.id))
      .filter((i): i is InventoryItem => !!i && (i.listedPlatforms?.length || 0) > 0)
      .map(i => mkActivity(`Remember to delist ${i.sku || i.item} from: ${listingPlatformsLabel(i.listedPlatforms)}`));
    const activity: ActivityEntry[] = [
      ...payload.soldRows.map(d => mkActivity(`${d.sku || d.item} ${isLayaway ? 'reserved (layaway) for' : 'sold to'} ${d.customerName || d.soldTo || 'customer'}`)),
      ...delistNotices,
      ...Object.keys(payload.accessoryQtys).map(id => {
        const a = dataRef.current.find(i => i.id === id); return mkActivity(`${a?.sku || 'Accessory'} quantity updated`);
      }),
    ];
    commitSale(uid, { soldRows: payload.soldRows, accessoryUpdates, transaction, customer: payload.customer, activity }).catch(e => writeFailed('The sale', e, 'The customer has NOT been charged in the records and stock was not adjusted.'));

    // Repair checkout: this sale recognized a repair's revenue/profit, so stamp
    // the repair complete and link it to the transaction. Analytics reads that
    // link to count the repair's money once (via the sale), never twice.
    const repairId = transaction.repairId;
    if (repairId && !isLayaway) {
      const rep = repairsRef.current.find(r => r.id === repairId);
      if (rep) {
        const terminal = rep.type === 'retail' ? 'picked_up' : 'completed';
        // Backdated the same way the sale itself was — a repair checked out
        // through a backdated Quick Sale reflects that same completion date,
        // not the moment it was actually entered.
        const done = { ...completeRepairSale(rep, transaction.id, dateToEpochMs(transaction.date), terminal), completedBy: appUser.id };
        saveItem(uid, 'repairs', done);
        logActivity(`${done.repairNumber} checked out (${transaction.customerName || 'customer'})`);
        audit('repair.status_change', 'repair', done.id, { status: rep.status }, { status: terminal });
        audit('repair.completed', 'repair', done.id, undefined, { salesTransactionId: transaction.id });
      }
    }

    // Devices that just left the shop with a repair ticket still open. Skipped
    // for a layaway (nothing has actually gone yet) and for the ticket this
    // sale just checked out (it was closed above, not orphaned).
    if (!isLayaway) stampSoldDeviceRepairs(payload.soldRows.map(d => d.id), repairId);

    // Custom items opted into inventory: fill a real SKU and persist to the right collection
    (payload.newInventoryItems || []).forEach(async item => {
      const kind: ItemKind = (item.kind ?? 'device');
      const withSku = item.sku ? item : { ...item, sku: await handleGenerateSku(kind, item.deviceType) };
      // NOT IN THE BRIEF'S LIST, and a real creation path all the same: a
      // custom line ticked "add to inventory" is born at the till that rang
      // it, which is `activeLocationId` — the same store the sale itself is
      // stamped with a few lines above.
      saveItem(uid, collectionFor(withSku), stampStore(withSku, activeLocationId));
      logActivity(`${withSku.sku || withSku.item} added from custom sale`);
    });

    // Auto-prompt (off by default) — only for an actually-completed sale
    // (never a layaway deposit, which isn't "done" yet) with a real
    // identified customer (never a walk-in with no record to update).
    if (!isLayaway && payload.customer?.id) {
      autoPromptReviewRequest(payload.customer, {});
    }
  };

  // Collect a payment against an open layaway's remaining balance (item 1 of
  // the layaway-completion batch — before this there was no way to ever pay
  // one off; the device stayed `reserved` forever). `input.date` backdates
  // the payment record and the device's soldDate the same way a checkout's
  // own Sale Date can be backdated — but the cash-drawer effect always posts
  // to TODAY (todayISO()), never the backdated date, for the same reason
  // handleVoidSale/handleReturnSale always post their refund entries to
  // today: the cash physically enters the till today, and retroactively
  // crediting an already-reconciled past day would silently corrupt it.
  const handleCollectBalance = async (tx: SalesTransaction, input: {
    amount: number; paymentMethod: 'cash' | 'card' | 'mixed' | 'etransfer';
    cashAmount?: number; cardAmount?: number; etransferAmount?: number; date: string;
  }): Promise<SalesTransaction> => {
    if (!uid || !appUser || !allow('sales.complete')) throw new Error('Not permitted to collect payment on this sale.');

    const payment: BalancePayment = {
      id: newId(), amount: input.amount, paymentMethod: input.paymentMethod,
      cashAmount: input.paymentMethod === 'mixed' ? input.cashAmount : undefined,
      cardAmount: input.paymentMethod === 'mixed' ? input.cardAmount : undefined,
      etransferAmount: input.paymentMethod === 'mixed' ? input.etransferAmount : undefined,
      date: input.date, at: Date.now(), by: appUser.id, byEmail: appUser.email,
    };
    let { transaction, fullyPaid } = applyBalancePayment(tx, payment);

    // PICKUP IS WHEN A CUSTOM PC ORDER'S WARRANTY STARTS. The lines were marked
    // at deposit time and dated nowhere; this is the moment the customer takes
    // the machine home, so this is when the ninety days begins
    // (domain/warranty.ts). Lines already dated are left alone — stamping twice
    // would restart a clock that is already running.
    if (fullyPaid) {
      transaction = { ...transaction, lines: stampPickupWarranty(transaction.lines || [], input.date) };
    }

    const activity: ActivityEntry[] = [
      mkActivity(`${input.amount.toFixed(2)} collected on layaway ${tx.id.slice(0, 8)} (${tx.customerName || 'customer'})${fullyPaid ? ' — paid in full' : ` — ${(transaction.balanceOwing || 0).toFixed(2)} still owing`}`),
    ];

    let devices: InventoryItem[] | undefined;
    let repair: Repair | undefined;

    if (fullyPaid) {
      // Only NOW does the reserved device actually become sold — matching
      // the normal (non-layaway) checkout's own delist-reminder pattern
      // (App.tsx's handleSellCart), since this device genuinely wasn't off
      // the market anywhere else until this moment.
      const reservedDevices = dataRef.current.filter(i => (i.kind ?? 'device') === 'device' && i.transactionId === tx.id);
      if (reservedDevices.length) {
        devices = reservedDevices.map(d => ({
          ...d, deviceStatus: 'sold', soldDate: input.date, listedPlatforms: [],
        }));
        activity.push(...reservedDevices
          .filter(d => (d.listedPlatforms?.length || 0) > 0)
          .map(d => mkActivity(`Remember to delist ${d.sku || d.item} from: ${listingPlatformsLabel(d.listedPlatforms)}`)));
      }

      // Repair checkout deferred pending the layaway (handleSellCart skips
      // completion entirely while isLayaway) — completes now, backdated to
      // the same payoff date as the device.
      if (tx.repairId) {
        const rep = repairsRef.current.find(r => r.id === tx.repairId);
        if (rep) {
          const terminal = rep.type === 'retail' ? 'picked_up' : 'completed';
          repair = { ...completeRepairSale(rep, tx.id, dateToEpochMs(input.date), terminal), completedBy: appUser.id };
          activity.push(mkActivity(`${repair.repairNumber} checked out (${tx.customerName || 'customer'})`));
        }
      }
    }

    await collectLayawayBalance(uid, { transaction, devices, repair, activity });
    audit('sale.layaway_payment', 'sale', tx.id, { balanceOwing: tx.balanceOwing }, { amount: input.amount, balanceOwing: transaction.balanceOwing, fullyPaid });
    if (repair) {
      audit('repair.status_change', 'repair', repair.id, { status: repairsRef.current.find(r => r.id === repair!.id)?.status }, { status: repair.status });
      audit('repair.completed', 'repair', repair.id, undefined, { salesTransactionId: tx.id });
    }

    const cashPortion = cashPortionOfPayment(payment);
    if (cashPortion >= 0.005) {
      const date = todayISO();
      const entry = { id: newId(), amount: cashPortion, note: `Layaway balance collected — ${tx.id.slice(0, 8)} (${tx.customerName || 'customer'})` };
      commitDrawerRecord(date, {}, { cashIn: [entry] }, { path: 'collectBalance', transactionId: tx.id });
    }

    return transaction;
  };

  // Reverse a completed sale (anyone with sales.void — owner/manager/employee
  // — inside the same-day window). Returns sold
  // devices to stock, restocks accessories atomically, and flags the transaction
  // voided (kept for audit). Does NOT touch custom lines (no inventoryId).
  const handleVoidSale = (tx: SalesTransaction, opts: { refundSplits: RefundSplit[] }) => {
    if (!uid || !appUser || !allow('sales.void')) return;
    if (!canVoidSale(tx, todayISO(), settings.operations.voidWindowDays)) return;
    // Where the money went back from, as chosen in the dialog. Rejected here
    // too, not only in the UI: an unbalanced split would feed a wrong figure
    // straight into the drawer's expected cash.
    const refundSplits = opts.refundSplits || [];
    if (!refundSplitsValid(refundSplits, collectedOnSale(tx)).valid) {
      console.error('Void rejected — refund sources do not add up to the refund.');
      window.alert('The refund sources do not add up to the amount being refunded, so nothing was voided. Check the split and try again.');
      return;
    }

    // Device lines are the actual sold inventory rows (still carrying this txn id).
    // Restore each device's listedPlatforms snapshot (SalesLine.listedPlatforms,
    // taken at sale time) rather than leaving it cleared — a voided/returned sale
    // shouldn't silently drop the fact that a device might still be listed live
    // elsewhere.
    const listedPlatformsByInvId = saleDeviceListedPlatforms(tx);
    const devices = dataRef.current
      .filter(i => (i.kind ?? 'device') === 'device' && i.transactionId === tx.id)
      .map(i => ({ id: i.id, listedPlatforms: listedPlatformsByInvId.get(i.id) }));
    // Restock accessories by the quantity sold on each accessory line.
    const accessoryUpdates = saleAccessoryRestock(tx);

    const isLayawayTx = (tx.balanceOwing || 0) > 0.005;
    const activity: ActivityEntry[] = [mkActivity(
      isLayawayTx
        ? `Layaway ${tx.id.slice(0, 8)} cancelled — $${collectedOnSale(tx).toFixed(2)} deposit refunded (${tx.customerName || 'customer'})`
        : `Sale ${tx.id.slice(0, 8)} voided (${tx.customerName || 'customer'})`
    )];
    voidSale(uid, {
      transactionId: tx.id, devices, accessoryUpdates,
      voided: {
        ...stampVoid(appUser, Date.now()),
        refundSplits, refundPaidFrom: singleRefundSource(refundSplits),
      },
      activity,
    }).catch(e => writeFailed('The void', e, 'The sale is still recorded as completed, and no refund was logged.'));
    audit('sale.void', 'sale', tx.id, { totalPaid: tx.totalPaid }, {
      devices: devices.length, accessories: accessoryUpdates.length,
      refundPaidFrom: singleRefundSource(refundSplits), refundSplits,
    });

    // Cash actually leaves the till right now (the day the void is processed),
    // never retroactively against the original sale's date (already reconciled
    // in virtually every real case).
    //
    // ONLY the store-cash portion of the refund moves the drawer — see
    // domain/pos.ts's refundDrawerEffect. Refunding out of the owner's own
    // pocket, or back to a card, correctly leaves the till alone; refunding a
    // CARD sale in cash from the till now correctly takes it out, which the
    // old assumed rule could not express at all.
    const voidCashEffect = refundDrawerEffect(refundSplits);
    if (voidCashEffect) {
      const date = todayISO();
      const entry = { id: newId(), amount: voidCashEffect.amount, note: `Sale ${tx.id.slice(0, 8)} voided — refund` };
      commitDrawerRecord(date, {}, { cashOut: [entry] }, { path: 'voidSale', transactionId: tx.id });
    }
  };

  // Process a return (the after-the-void-window counterpart to Void): refund the
  // customer (optionally minus a restocking fee), restock accessories atomically,
  // set each returned device to its chosen disposition (resellable or defective),
  // and flag the transaction 'returned' (kept for audit). Custom lines (no
  // inventoryId) are not touched, same as Void.
  const handleReturnSale = (tx: SalesTransaction, opts: { restockingFee?: number; disposition: 'resell' | 'defective'; refundSplits: RefundSplit[] }) => {
    if (!uid || !appUser || !allow('sales.return')) return;
    if (!canReturnSale(tx, todayISO(), settings.operations.voidWindowDays)) return;

    // Restore each device's listedPlatforms snapshot (see handleVoidSale) rather
    // than leaving it cleared.
    const listedPlatformsByInvId = saleDeviceListedPlatforms(tx);
    const devices = dataRef.current
      .filter(i => (i.kind ?? 'device') === 'device' && i.transactionId === tx.id)
      .map(i => ({ id: i.id, listedPlatforms: listedPlatformsByInvId.get(i.id) }));
    const resellDevices = opts.disposition === 'resell' ? devices : [];
    const defectiveDevices = opts.disposition === 'defective' ? devices : [];
    const accessoryUpdates = saleAccessoryRestock(tx);
    const restockingFee = opts.restockingFee && opts.restockingFee > 0 ? opts.restockingFee : undefined;
    // Refund base is what was actually COLLECTED, not the grand total due — a
    // layaway only ever took its deposit, so refunding tx.totalPaid would hand
    // back money that was never paid in (see domain/pos.ts's collectedOnSale).
    const refundAmount = returnRefund(collectedOnSale(tx), restockingFee);
    // Same guard as Void: the chosen sources must add up to what is actually
    // being handed back, or the drawer figure derived from them is wrong.
    const refundSplits = opts.refundSplits || [];
    if (!refundSplitsValid(refundSplits, refundAmount).valid) {
      console.error('Return rejected — refund sources do not add up to the refund.');
      window.alert('The refund sources do not add up to the amount being refunded, so nothing was returned. Check the split and try again.');
      return;
    }

    const isLayawayReturn = (tx.balanceOwing || 0) > 0.005;
    const activity: ActivityEntry[] = [mkActivity(
      isLayawayReturn
        ? `Layaway ${tx.id.slice(0, 8)} cancelled — refunded $${refundAmount.toFixed(2)} deposit (${tx.customerName || 'customer'})`
        : `Sale ${tx.id.slice(0, 8)} returned — refunded ${refundAmount.toFixed(2)} (${tx.customerName || 'customer'})`
    )];
    returnSale(uid, {
      transactionId: tx.id, resellDevices, defectiveDevices, accessoryUpdates,
      returned: {
        ...stampReturn(appUser, Date.now()), restockingFee, refundAmount,
        refundSplits, refundPaidFrom: singleRefundSource(refundSplits),
      },
      activity,
    }).catch(e => writeFailed('The return', e, 'The sale is still recorded as completed, and no refund was logged.'));
    audit('sale.return', 'sale', tx.id, { totalPaid: tx.totalPaid },
      { refundAmount, restockingFee: restockingFee || 0, disposition: opts.disposition, devices: devices.length, accessories: accessoryUpdates.length,
        refundPaidFrom: singleRefundSource(refundSplits), refundSplits });

    // Same today's-date cash-out rule as Void, and the same source rule: only
    // the store-cash part of the refund leaves the till.
    const returnCashEffect = refundDrawerEffect(refundSplits);
    if (returnCashEffect) {
      const date = todayISO();
      const entry = { id: newId(), amount: returnCashEffect.amount, note: `Sale ${tx.id.slice(0, 8)} returned — refund` };
      commitDrawerRecord(date, {}, { cashOut: [entry] }, { path: 'returnSale', transactionId: tx.id });
    }
  };

  // Save (or update) a day's cash-drawer reconciliation. One doc per date (id ===
  // date), recording who counted it and any variance note. Owner/manager only.
  // Merge a change into a day's drawer record and recompute the expected-cash
  // baseline (and variance, once counted) from the shared domain math — the
  // single write path for opening the drawer, logging a movement and
  // reconciling, so the three can never diverge. Returns the saved record.
  // Every drawer write goes through here, and every one of them is a
  // TRANSACTION: services/firestoreDb.ts's commitCashReconciliation re-reads
  // the day's document on the server and merges onto that
  // (domain/reports.ts's mergeDrawerRecord), rather than overwriting it with
  // a document assembled from this component's possibly-stale React state.
  // See that function for the lost-update this closes — it is the likeliest
  // cause of the reported "drawer randomly closing".
  //
  // `appends` is how movement entries are added. Callers must NOT pass
  // `patch.cashOut = [...local, entry]`: that re-asserts the whole list from a
  // snapshot and drops whatever another terminal appended in between.
  //
  // RESOLVES ONLY ONCE THE WRITE IS SAFE. It used to fire the transaction and
  // return an optimistic merge synchronously, console.error-ing on failure —
  // so callers logged "Drawer closed" whether or not anything had been saved,
  // and a failed write was invisible. Now the promise carries the outcome
  // ('committed' online, 'queued' offline) and rejects on a genuine failure,
  // and every caller waits for it before it claims anything happened.
  const commitDrawerRecord = async (
    date: string,
    patch: Partial<CashReconciliation>,
    appends?: DrawerAppends,
    auditCtx?: { path: string; [k: string]: unknown },
  ): Promise<{ record: CashReconciliation; queued: boolean } | null> => {
    if (!uid || !appUser) return null;
    const actor = { id: appUser.id, email: appUser.email };
    // ATTRIBUTION, stamped centrally rather than at each of the fourteen call
    // sites — a call site that forgot would silently write an untraceable
    // entry, which is the exact failure this closes. The write path and the
    // related record id are already here in `auditCtx`, and the actor is the
    // AUTHENTICATED user, never anything a caller passed in.
    //
    // attributeDrawerEntry never overwrites a field an entry already has, so
    // re-saving the Reports editor's lists keeps whoever actually made each
    // entry instead of crediting them all to whoever last pressed Save.
    const stampCtx = {
      at: Date.now(), by: appUser.id, byEmail: appUser.email,
      source: auditCtx?.path,
      refId: (auditCtx?.transactionId || auditCtx?.dropOffId || auditCtx?.settlementId
        || auditCtx?.bonusId || auditCtx?.expenseId || auditCtx?.purchaseId) as string | undefined,
    };
    // The record as it stands, so the stamp can tell a genuinely NEW entry
    // from one that was already there. The Reports editor saves the WHOLE of
    // each list as a patch, so without this every pre-existing entry on a day
    // got credited to whoever pressed Save the first time it was edited — see
    // domain/dayLedger.ts's stampNewEntries.
    const current = drawerForDate(date);
    const attributedPatch: Partial<CashReconciliation> = {
      ...patch,
      ...(patch.cashIn ? { cashIn: stampNewEntries(patch.cashIn, current?.cashIn, stampCtx) } : {}),
      ...(patch.cashOut ? { cashOut: stampNewEntries(patch.cashOut, current?.cashOut, stampCtx) } : {}),
      ...(patch.withdrawals ? { withdrawals: stampNewEntries(patch.withdrawals, current?.withdrawals, stampCtx) } : {}),
    };
    // Appends are new by definition, so they are stamped outright.
    const stamp = (entries?: CashDrawerEntry[]) => entries?.map(e => attributeDrawerEntry(e, stampCtx));
    const attributedAppends: DrawerAppends | undefined = appends && {
      ...(appends.cashIn ? { cashIn: stamp(appends.cashIn) } : {}),
      ...(appends.cashOut ? { cashOut: stamp(appends.cashOut) } : {}),
      ...(appends.withdrawals ? { withdrawals: stamp(appends.withdrawals) } : {}),
    };
    // WHOSE TILL, resolved once, here. `drawerIdFor` keeps writing to a
    // legacy bare-date document for a day that already has one, so the day
    // this shipped does not split in half (domain/drawerKey.ts).
    const args = {
      date,
      id: drawerIdFor(cashReconciliations, date, activeLocationId, defaultLocationId),
      locationId: activeLocationId,
      patch: attributedPatch, appends: attributedAppends,
      cashSales: storeCashSalesFor(date),
      // Within this store only: the carry-over walks back through THIS store's
      // records, so a shop that was shut yesterday carries its own last till
      // forward and never the other shop's.
      carry: drawerCarryOver(storeDrawers, date, storeCashSalesFor),
      actor,
    };
    try {
      const { record, change, outcome } = await commitCashReconciliation(uid, args);
      // A visible trail for every write that opens or closes a day. Without
      // this, a drawer that closed "by itself" left nothing to look at: who,
      // which terminal's user, when, and through which code path are all
      // now on the audit entry.
      if (changesDrawerState(change)) {
        audit('cash.drawer_state', 'cashReconciliation', date, undefined, {
          path: auditCtx?.path || 'unknown',
          openedSet: change.openedSet || undefined,
          openedCleared: change.openedCleared || undefined,
          reconciledSet: change.reconciledSet || undefined,
          reconciledCleared: change.reconciledCleared || undefined,
          openedAt: record.openedAt, reconciledAt: record.reconciledAt,
          ...auditCtx,
        });
      }
      // Offline, `record` is this client's local merge, so expected/variance
      // come from what it can see. Recompute against the record the app
      // actually holds so the figure logged matches what the screens show.
      return { record, queued: outcome === 'queued' };
    } catch (e) {
      // A REAL failure — not a lost connection, which is queued above.
      // Cash is the one thing that must never fail silently.
      console.error('Cash drawer save failed', e);
      captureError(e, { where: 'commitDrawerRecord', date, path: auditCtx?.path });
      window.alert(
        `The cash drawer change for ${date} could NOT be saved.\n\n`
        + 'Nothing was recorded — the till figures on screen do not reflect this change. '
        + 'Check your connection and try again; if it keeps failing, write the amount down and tell the owner.',
      );
      return null;
    }
  };

  // "…and it will sync when you're back online" — appended to the activity
  // line for a write the offline cache took but the server has not seen yet,
  // so nobody reads a queued close as a confirmed one.
  const queuedSuffix = (queued: boolean) => (queued ? ' (offline — will sync when reconnected)' : '');

  // Reconcile (count + close) a day — any staff who runs the register
  // (cash.reconcile, held by owner/manager/employee). Recomputes expected /
  // variance from the shared math and stamps the reconciled-by/at close
  // markers from the AUTHENTICATED user. Variances stay visible to owner/
  // manager exactly as before (the unreconciled-days flag and cash history
  // read the same fields) — who may CLOSE the drawer changed, not who may
  // review it.
  const handleSaveReconciliation = async (r: ReconciliationInput) => {
    if (!uid || !appUser || !allow('cash.reconcile')) return;
    // NO COUNT = NO CLOSE. Saving corrections to a float, a cash entry or the
    // variance note must not stamp reconciledAt — that is how editing a note
    // on today silently closed the live drawer. Only an actual count closes a
    // day, and the screen asks before it does that on an open today.
    const closing = r.countedCash != null;
    const saved = await commitDrawerRecord(r.date, {
      openingFloat: r.openingFloat, cashIn: r.cashIn, cashOut: r.cashOut, withdrawals: r.withdrawals,
      note: r.note,
      ...(closing ? { countedCash: r.countedCash, ...stampReconcile(appUser, Date.now()) } : {}),
    }, undefined, { path: closing ? 'reportsReconcile' : 'reportsEditNoCount' });
    // Nothing is claimed unless the write actually landed (or queued offline).
    if (!saved) return;
    const expected = recomputedExpectedCash(saved.record, expectedCashForDate(salesTransactions, r.date));
    if (closing) audit('cash.reconcile', 'cashReconciliation', r.date, undefined, { expected, counted: r.countedCash, variance: recomputedVariance(saved.record, expectedCashForDate(salesTransactions, r.date)), queued: saved.queued || undefined });
    else audit('cash.log', 'cashReconciliation', r.date, undefined, { kind: 'edit', expected, queued: saved.queued || undefined });
  };

  // Quick close-out right at the register (the actual "closing up" moment) —
  // count the till and reconcile in one step, instead of only being possible
  // from the full Reports > Cash tab. commitDrawerRecord merges over today's
  // existing record, so the opening float and any logged cash in/out/withdrawal
  // entries carry through unchanged; this only adds the count + note and stamps
  // the reconciled-by/at markers. Anyone with cash.reconcile (owner/manager/
  // employee) — closing up is the employee's own end-of-shift action.
  const handleCloseDrawer = async (countedCash: number, leftInDrawer: number, note?: string) => {
    if (!uid || !appUser || !allow('cash.reconcile')) return;
    const date = todayISO();
    // The count, what stays in for tomorrow, and — when anything is going to
    // the bank or the owner — the withdrawal that records it leaving. Written
    // through the ordinary drawer path, so the Money Trail shows it like any
    // other movement rather than cash quietly vanishing between two days.
    const plan = closeDrawerPlan(countedCash, leftInDrawer, note, newId());
    const saved = await commitDrawerRecord(date, {
      ...plan.patch,
      ...stampReconcile(appUser, Date.now()),
    }, plan.removal ? { withdrawals: [plan.removal] } : undefined, { path: 'closeDrawerModal' });
    // "Drawer closed" is only written once the close is actually safe. It
    // used to be logged unconditionally, so a failed write still told the
    // shop the till had been closed and counted.
    if (!saved) return;
    const cashSales = storeCashSalesFor(date);
    const expected = recomputedExpectedCash(saved.record, cashSales);
    const variance = recomputedVariance(saved.record, cashSales);
    logActivity(`Drawer closed — counted $${countedCash.toFixed(2)}${Math.abs(variance) >= 0.005 ? ` (${variance > 0 ? 'over' : 'short'} $${Math.abs(variance).toFixed(2)})` : ''}${plan.removedAmount >= 0.005 ? `, $${plan.removedAmount.toFixed(2)} taken out, $${plan.patch.leftInDrawer!.toFixed(2)} left in` : ', all left in'}${queuedSuffix(saved.queued)}`);
    audit('cash.reconcile', 'cashReconciliation', date, undefined, {
      expected, counted: countedCash, variance,
      leftInDrawer: plan.patch.leftInDrawer, removedAtClose: plan.removedAmount,
      queued: saved.queued || undefined,
    });
  };

  /**
   * Put a wrong float right, ONCE, as a recorded adjustment.
   *
   * The snowballed float is today's number, so today's number is corrected —
   * no past day is touched and no stored figure is restated. The correction
   * itself is written to the drawer as an adjustment entry carrying the reason
   * and both figures, so the Money Trail shows the write-down happening rather
   * than a till that quietly got smaller overnight. Owner only.
   */
  const handleCorrectFloat = async (newFloat: number, reason: string) => {
    if (!uid || !appUser || appUser.role !== 'owner') return;
    const date = todayISO();
    const plan = correctFloatPlan(todayDrawer.openingFloat, newFloat, reason, newId());
    const saved = await commitDrawerRecord(date, plan.patch, { withdrawals: [plan.entry] }, { path: 'correctFloat' });
    if (!saved) return;
    logActivity(`Float corrected $${todayDrawer.openingFloat.toFixed(2)} → $${newFloat.toFixed(2)} — ${reason}${queuedSuffix(saved.queued)}`);
    audit('cash.float_correction', 'cashReconciliation', date, { openingFloat: todayDrawer.openingFloat }, { openingFloat: newFloat, reason, queued: saved.queued || undefined });
  };

  // Open the drawer for the day — record the actual starting float explicitly
  // (no silent default). Available to anyone who runs the register (cash.log).
  // Always leaves the day in an active/open state (see domain/reports.ts's
  // openDrawerPatch) — including clearing a prior close/reconcile for today, so
  // a day that was already closed once can actually be resumed instead of
  // staying stuck showing "Closed today" with no way back.
  const handleOpenDrawer = async (openingFloat: number) => {
    if (!uid || !appUser || !allow('cash.log')) return;
    const date = todayISO();
    const existing = drawerForDate(date);
    const saved = await commitDrawerRecord(date, openDrawerPatch(openingFloat, { id: appUser.id, email: appUser.email }, existing), undefined, { path: 'openDrawer' });
    if (!saved) return;
    logActivity(`Drawer opened with $${openingFloat.toFixed(2)}${queuedSuffix(saved.queued)}`);
    audit('cash.log', 'cashReconciliation', date, undefined, { kind: 'open', openingFloat, queued: saved.queued || undefined });
  };

  // Log a single cash movement (cash-in / cash-out / withdrawal) against today's
  // drawer — available to anyone who handles the register (cash.log). Appends the
  // entry and recomputes the expected baseline; the count + close stay separate,
  // so a movement never masquerades as a completed reconciliation.
  const handleLogCashMovement = async ({ kind, amount, note }: { kind: CashMovementKind; amount: number; note?: string }) => {
    if (!uid || !appUser || !allow('cash.log') || !(amount > 0)) return;
    const date = todayISO();
    const listKey: 'cashIn' | 'cashOut' | 'withdrawals' = kind === 'cashIn' ? 'cashIn' : kind === 'cashOut' ? 'cashOut' : 'withdrawals';
    const saved = await commitDrawerRecord(date, {}, { [listKey]: [{ id: newId(), amount, note }] }, { path: 'logCashMovement', kind });
    if (!saved) return;
    const label = kind === 'cashIn' ? 'in' : kind === 'cashOut' ? 'paid out' : 'withdrawal';
    logActivity(`Cash ${label} $${amount.toFixed(2)}${note ? ` — ${note}` : ''}${queuedSuffix(saved.queued)}`);
    audit('cash.log', 'cashReconciliation', date, undefined, { kind, amount, queued: saved.queued || undefined });

    // "Cash out" is a general same-till payout (rent, supplies, paying a
    // device buyer COD, misc) — the same concept as the expense ledger, so it
    // is backed by a real Expense record whenever the actor holds
    // expenses.add (owner + manager). An employee no longer holds any expense
    // permission, so their cash-out stays a drawer entry only — it is still
    // logged, attributed and audited above, it just doesn't create a ledger
    // row they would have no right to write. The `allow` check stays because
    // the permission, not the role list, is the contract.
    if (kind === 'cashOut' && allow('expenses.add')) {
      const rec: Expense = stampExpense({
        id: newId(), date, amount, category: 'other', paymentMethod: 'cash', payee: note,
        enteredBy: '', enteredByEmail: '', createdAt: 0, cashDrawerLinked: true,
      }, appUser, Date.now());
      saveExpense(uid, rec).catch(e => writeFailed('The expense', e, 'It is not in the books.'));
      audit('expense.create', 'expense', rec.id, undefined, { amount, category: 'other', paymentMethod: 'cash', viaCashLog: true });
    }
  };

  // Expense ledger. Two permissions, deliberately split (services/rbac.ts):
  //   • expenses.add     — owner + manager: create an expense. A manager may
  //                        also edit/delete their OWN entries, identified by
  //                        the server-stamped enteredBy field.
  //   • expenses.viewAll — owner only: browse the whole ledger + its totals,
  //                        edit/delete ANYONE's entry, and manage recurring
  //                        templates and categories.
  // Employees and technicians hold neither and have no expense access at all.
  // Every expense records enteredBy/enteredByEmail from the
  // authenticated user plus an 'expense.create'/'expense.update' audit entry.
  // A cash-paid expense ALSO appends a matching drawer cash-out entry via the
  // SAME commitDrawerRecord helper every other cash effect in this file uses
  // — never a parallel write path — so the till and the ledger can't drift.
  // Editing an expense's amount/paymentMethod does NOT retroactively touch a
  // previously-applied drawer entry (that would silently rewrite a day that
  // may already be reconciled/closed); cashDrawerLinked simply records that
  // the effect was applied once, at creation.
  const expenseViewer = { id: appUser?.id || '', canViewAll: allow('expenses.viewAll') };

  const handleSaveExpense = (expense: Expense, isNew: boolean) => {
    if (!uid || !appUser || !allow('expenses.add')) return;
    const before = isNew ? undefined : expenses.find(e => e.id === expense.id);
    // Editing someone else's entry is owner-only — a manager may only touch
    // rows they submitted. Mirrored server-side in firestore.rules.
    if (!isNew && (!before || !canMutateExpense(before, expenseViewer))) return;
    const next: Expense = isNew ? stampExpense(expense, appUser, Date.now()) : expense;
    if (isNew && next.paymentMethod === 'cash') {
      const entry = { id: newId(), amount: next.amount, note: `${next.category} — ${next.payee || next.note || 'expense'}` };
      commitDrawerRecord(next.date, {}, { cashOut: [entry] }, { path: 'expenseCashOut', expenseId: next.id });
      next.cashDrawerLinked = true;
    }
    saveExpense(uid, next).catch(e => writeFailed('The expense', e, 'It is not in the books.'));
    audit(isNew ? 'expense.create' : 'expense.update', 'expense', next.id, before, next);
  };

  /**
   * RETAG ONE EXPENSE'S STORE (multi-store stage 5).
   *
   * Its own handler rather than a path through handleSaveExpense, because it
   * is the ONLY expense edit an owner may make to a row somebody else
   * submitted: the whole point is sorting historical and company costs out of
   * the default store's P&L, and most of those rows were entered by whoever
   * was on shift. Owner-only (`expenses.viewAll`), audited like any other
   * expense change, and it touches NOTHING but the tag — not the amount, not
   * the date, not the drawer link, so no money moves.
   */
  const handleRetagExpense = (expense: Expense, locationId: string) => {
    if (!uid || !allow('expenses.viewAll') || !locationId) return;
    const before = expenses.find(e => e.id === expense.id);
    if (!before) return;
    const next: Expense = { ...before, locationId };
    saveExpense(uid, next).catch(e => writeFailed('That store tag', e, 'It was not saved.'));
    audit('expense.update', 'expense', next.id, { locationId: before.locationId }, { locationId });
  };


  /* ---------------- Receipts: the archive, and the ONE route to an expense ---------------- */

  // Capture, offline queue, upload and parse. Nothing in this hook writes an
  // expense — see hooks/useReceiptCapture.ts.
  const connection = useConnectionStatus();
  const receiptCapture = useReceiptCapture({
    workspaceId: uid,
    me: appUser,
    isOffline: connection === 'offline',
    // The same loud-failure surfacing every other write uses. A scan that did
    // not save must never pass quietly — the owner bins the paper after
    // photographing it.
    onProblem: msg => writeFailed('That scan', new Error(msg), msg),
  });

  const handleReceiptEdit = (receiptId: string, patch: Partial<ReceiptEntered>) => {
    if (!uid || !allow('expenses.add')) return;
    const target = receipts.find(r => r.id === receiptId);
    if (!target) return;
    // STRAIGHT INTO `entered`, never into `parsed`. The original reading
    // survives every correction, which is what keeps "was the parsing any
    // good?" answerable.
    saveReceipt(uid, { ...target, entered: applyEdit(target, patch), updatedAt: Date.now() })
      .catch(e => writeFailed('That change', e, 'The receipt is unchanged.'));
  };

  /**
   * THE ONLY PLACE A RECEIPT BECOMES AN EXPENSE.
   *
   * Reached from one button in the review screen, with the draft the owner was
   * looking at. There is no auto-post, no confidence shortcut and no setting
   * that turns one on.
   *
   * It goes through the EXISTING expense write path (handleSaveExpense), which
   * is the only route into the P&L and already carries the rules, the audit
   * entry and the cash-drawer link. No second write route to the books is
   * added anywhere.
   */
  const handleCreateExpenseFromReceipt = async (receipt: Receipt, draft: ExpenseDraft) => {
    if (!uid || !appUser || !allow('expenses.add')) return;
    // The receipt's own image becomes the expense's proof, so the expense is
    // not a dead end either.
    let proof = '';
    try {
      const path = receipt.pages?.[0]?.path;
      if (path) proof = await receiptUrl(path);
    } catch {
      // A missing URL must not block the expense — the link back by id still
      // works, and the receipt screen can always produce the image.
    }
    const expense = expenseFromReceipt(draft, receipt.id, proof, appUser, Date.now(), newId);
    if (!expense) return;   // incomplete draft: the button is disabled anyway
    handleSaveExpense(expense, true);
    // Both directions, so neither screen is a dead end.
    saveReceipt(uid, linkReceipt(receipt, expense.id, Date.now()))
      .catch(e => writeFailed('Linking the receipt', e, 'The expense was created.'));
    audit('receipt.link', 'receipt', receipt.id, { status: receipt.status }, { status: 'linked', expenseId: expense.id });
  };

  const handleMarkNotExpense = (receipt: Receipt, reason?: string) => {
    if (!uid || !allow('expenses.add')) return;
    // ONE TAP, AND THE IMAGE STAYS. This is a real outcome, not a soft delete.
    saveReceipt(uid, markNotExpense(receipt, Date.now(), reason))
      .catch(e => writeFailed('That change', e, 'The receipt is unchanged.'));
    audit('receipt.not_expense', 'receipt', receipt.id, { status: receipt.status }, { status: 'not_expense', reason });
  };

  const handleReopenReceipt = (receipt: Receipt) => {
    if (!uid || !allow('expenses.add')) return;
    saveReceipt(uid, unlinkReceipt(receipt, Date.now()))
      .catch(e => writeFailed('That change', e, 'The receipt is unchanged.'));
  };

  const handleDeleteReceipt = async (receipt: Receipt) => {
    // OWNER-ONLY and deliberate (domain/receipt.ts's canDeleteReceipt,
    // mirrored in both rules files).
    if (!uid || !canDeleteReceipt(allow)) return;
    if (!window.confirm(
      'Delete this receipt?\n\nThe photo is removed for good. If you only mean "this is not a business cost", use "Not an expense" instead — that keeps the image.',
    )) return;
    audit('receipt.delete', 'receipt', receipt.id, receipt, undefined);
    try {
      await deleteReceipt(uid, receipt.id);
    } catch (e) {
      writeFailed('The receipt', e, 'It has not been deleted.');
      return;
    }
    // After the document, so a failed object delete leaves an orphan file
    // rather than a receipt that cannot be removed.
    deleteReceiptObjects(receipt).catch(() => { /* orphan file, not a blocked delete */ });
  };

  /**
   * A LINKED EXPENSE WAS DELETED — THE RECEIPT STAYS, as unreviewed.
   *
   * The photo is still a photo of a real receipt and the owner may well link
   * it again. Deleting an expense must never take the only copy of the paper
   * with it, which is the entire reason receipts are their own collection.
   */
  useEffect(() => {
    if (!uid || !allow('expenses.add')) return;
    for (const orphan of orphanedReceipts(receipts, expenses)) {
      saveReceipt(uid, unlinkReceipt(orphan, Date.now())).catch(() => { /* retried next render */ });
    }
  }, [uid, receipts, expenses]);

  const handleDeleteExpense = (expense: Expense) => {
    if (!uid || !allow('expenses.add')) return;
    if (!canMutateExpense(expense, expenseViewer)) return;
    deleteExpense(uid, expense.id).catch(e => writeFailed('Deleting the expense', e, 'It is still in the books.'));
    // Deleting an expense never reaches back to reverse its drawer effect
    // (same reasoning as edits above — the drawer entry is a historical
    // record of cash that genuinely left the till that day); an owner who
    // needs to correct that too uses the existing cash-drawer correction
    // path, same as any other drawer entry.
    audit('expense.delete', 'expense', expense.id, expense, undefined);
  };

  // Recurring templates and expense categories are owner-only configuration
  // — gated on expenses.viewAll, the owner-only half of the split.
  const handleSaveRecurringExpense = (r: RecurringExpense, isNew: boolean) => {
    if (!uid || !appUser || !allow('expenses.viewAll')) return;
    const next = isNew ? { ...r, createdBy: appUser.id, createdByEmail: appUser.email, createdAt: Date.now() } : r;
    saveRecurringExpense(uid, next).catch(e => writeFailed('The recurring expense template', e, 'Future bills will not post from it.'));
    audit(isNew ? 'expense.recurring_create' : 'expense.recurring_update', 'recurringExpense', next.id, undefined, next);
  };

  const handleDeleteRecurringExpense = (id: string) => {
    if (!uid || !allow('expenses.viewAll')) return;
    deleteRecurringExpense(uid, id).catch(e => writeFailed('Deleting the recurring expense template', e, 'It will keep posting bills.'));
    audit('expense.recurring_delete', 'recurringExpense', id);
  };

  // Turns every currently-due period (domain/expenses.ts's duePeriodsFor)
  // into a real Expense — same drawer-linking as handleSaveExpense for cash
  // ones — and records the period as generated on the template so it's
  // never offered again. Skipping is the same idea without creating an
  // Expense: the period still gets recorded so it stops being "due".
  //
  // A VARIABLE template (utilities, phone, card fees) carries no authoritative
  // amount, so `enteredAmount` is required for it: domain/expenses.ts's
  // buildRecurringExpense refuses to build a draft without one, which is what
  // guarantees a variable bill can never auto-post at a guessed figure. The
  // UI reaches this handler for a variable period only after someone has typed
  // the real number; the try/catch is the belt-and-suspenders backstop.
  const handleGenerateRecurringExpense = (r: RecurringExpense, period: { key: string; date: string }, enteredAmount?: number) => {
    if (!uid || !appUser || !allow('expenses.viewAll')) return;
    let draft: Omit<Expense, 'id'>;
    try {
      draft = buildRecurringExpense(r, period, { id: appUser.id, email: appUser.email }, Date.now(), enteredAmount);
    } catch (e) {
      console.error('Recurring expense needs an amount before it can post', e);
      window.alert('This bill varies each period, so it needs an amount before it can be posted. Enter the real figure and try again.');
      return;
    }
    const expense: Expense = { ...draft, id: newId() };
    if (expense.paymentMethod === 'cash') {
      const entry = { id: newId(), amount: expense.amount, note: `${expense.category} — ${expense.payee || 'recurring expense'}` };
      commitDrawerRecord(expense.date, {}, { cashOut: [entry] }, { path: 'recurringExpenseCashOut', expenseId: expense.id });
      expense.cashDrawerLinked = true;
    }
    saveExpense(uid, expense).catch(e => writeFailed('The expense', e, 'It is not in the books.'));
    audit('expense.create', 'expense', expense.id, undefined, { ...expense, recurring: true });
    saveRecurringExpense(uid, { ...r, generatedPeriods: [...(r.generatedPeriods || []), period.key] })
      // If this bookkeeping write is lost the SAME period is offered again,
      // which posts the bill twice — money, so it is visible.
      .catch(e => writeFailed('Recording that the recurring bill was posted', e, 'It may be offered again and posted twice — check the expense list.'));
  };

  // Skipping is identical for fixed and variable templates — one shared
  // skippedPeriods path, never forked per mode.
  const handleSkipRecurringPeriod = (r: RecurringExpense, periodKey: string) => {
    if (!uid || !allow('expenses.viewAll')) return;
    saveRecurringExpense(uid, { ...r, skippedPeriods: [...(r.skippedPeriods || []), periodKey] })
      // A lost skip means the period is offered again and the bill somebody
      // deliberately declined gets posted anyway — money, so it is visible.
      .catch(e => writeFailed('Skipping this recurring bill', e, 'It will be offered again next time.'));
    audit('expense.recurring_skip', 'recurringExpense', r.id, undefined, { periodKey });
  };

  // --- Google review requests (domain/reviews.ts) ---
  // Manual open: always shows the modal, which itself displays an
  // ineligibility reason if the eligibility check fails — useful feedback
  // rather than a button that mysteriously does nothing.
  const [reviewRequest, setReviewRequest] = useState<{ customer: Customer; eligibility: ReviewEligibility } | null>(null);
  const openReviewRequest = (customer: Customer | undefined, ctx: { isWarrantyClaim?: boolean; isCancelled?: boolean; isReversed?: boolean }) => {
    if (!customer || !settings.reviews.reviewLink) return;
    const eligibility = isEligibleForReviewRequest({ customer, now: Date.now(), repeatWindowDays: settings.reviews.repeatWindowDays, ...ctx });
    setReviewRequest({ customer, eligibility });
  };
  // Automatic prompt at pickup/checkout completion — settings.reviews.
  // autoPromptOnComplete is OFF by default and must be explicitly turned on
  // by the owner. Unlike the manual open above, this NEVER shows the modal
  // for an ineligible customer — an automatic popup explaining "we didn't
  // ask because X" would itself be an unwanted interruption; it just stays
  // silent. Also respects the daily send-rate cap.
  const autoPromptReviewRequest = (customer: Customer | undefined, ctx: { isWarrantyClaim?: boolean; isCancelled?: boolean; isReversed?: boolean }) => {
    if (!settings.reviews.autoPromptOnComplete || !customer || !settings.reviews.reviewLink) return;
    const eligibility = isEligibleForReviewRequest({ customer, now: Date.now(), repeatWindowDays: settings.reviews.repeatWindowDays, ...ctx });
    if (!eligibility.eligible) return;
    const sentToday = reviewRequestsSentOn(customers, todayISO());
    if (!underDailyReviewRequestCap(sentToday)) return;
    setReviewRequest({ customer, eligibility });
  };
  // Records the outcome on the customer record (never verifies/scrapes
  // whether a review was actually left) and audits it.
  const handleReviewRequestSent = (customer: Customer, channel: 'sms' | 'whatsapp' | 'email' | 'manual') => {
    if (!uid) return;
    saveItem(uid, 'customers', { ...customer, lastReviewRequestedAt: Date.now(), lastReviewRequestChannel: channel })
      .catch(e => writeFailed('The customer record', e, 'Your edits were not saved.'));
    audit('review.request_sent', 'customer', customer.id, undefined, { channel });
    setReviewRequest(null);
  };

  // Today's live drawer (shared math) — drives the POS running total and the
  // quick-log modal's before/after figures.
  // The previous day's leftovers: the cash physically still in the till,
  // and whether that day was ever actually closed. See
  // domain/reports.ts's drawerCarryOver — a drawer nobody closed stays
  // open across midnight, and its cash carries into today's float.
  // `today` is STATE (hooks/useToday), not a call to todayISO() inside the
  // memo. It used to be the latter, with only the data in the dependency
  // array — so a terminal left running overnight kept serving yesterday's
  // carry-over and summary while everything else in the same render had
  // already rolled over to today. The drawer could then read as never-opened
  // or as closed. Depending on a value that actually changes is what makes
  // these recompute at midnight.
  const today = useToday();
  const todayCarryOver = useMemo(
    // The cash-sales lookup makes the carried float RECOMPUTED rather than
    // read off the previous day's stored expectedCash, which an offline
    // merge write can leave stale (see domain/reports.ts).
    // THIS STORE's records and THIS STORE's cash sales — see the
    // active-store block near the top of this component.
    () => drawerCarryOver(storeDrawers, today, storeCashSalesFor),
    [storeDrawers, storeCashSalesFor, today],
  );
  const todayDrawer = useMemo(() => cashDrawerSummary(
    storeDrawers.find(r => r.date === today),
    storeCashSalesFor(today),
    todayCarryOver,
  ), [storeDrawers, storeCashSalesFor, todayCarryOver, today]);
  const todayRecon = storeDrawers.find(r => r.date === today);

  /* ---------------- Moving stock between stores (multi-store stage 4) ------ */
  //
  // THREE ACTS, each one atomic. The transfer record and every device it
  // touches are written in a single batch (services/firestoreDb.ts), so a
  // device can never be marked in transit without the record that says where
  // it is going, and a record can never claim a device that is still on the
  // shelf.
  //
  // NO MONEY MOVES. None of these writes a transaction, an expense or a
  // drawer entry, and none touches salePrice, soldDate, purchaseCost or
  // repairCost — a transfer is not a sale and not a purchase. The only P&L
  // effect is indirect: the eventual sale lands at whichever store the device
  // is at by then, with the cost that travelled with it.

  const handleSendTransfer = async (input: {
    toLocationId: string; items: InventoryItem[]; note?: string; overriddenIds: string[];
  }) => {
    if (!uid || !appUser || !allow('inventory.edit')) return;
    if (!activeLocationId || !input.toLocationId || input.toLocationId === activeLocationId) return;
    // Re-checked here, not merely in the dialog: a reserved device needs the
    // deliberate override, and a sold or already-moving one never goes.
    const { sendable, overridden } = checkSend(input.items, { overrideReservedIds: input.overriddenIds });
    if (sendable.length === 0) return;
    const now = Date.now();
    const transfer = buildTransfer({
      id: newId(), items: sendable, fromLocationId: activeLocationId, toLocationId: input.toLocationId,
      actor: { id: appUser.id, email: appUser.email }, now, note: input.note,
      overriddenIds: overridden.map(i => i.id),
    });
    const patched = sendable.map(i => applySend(i, transfer.id));
    try {
      await commitTransferSend(uid, {
        transfer, items: patched,
        activity: [mkActivity(`${sendable.length} device${sendable.length === 1 ? '' : 's'} sent to ${locationName(locations, input.toLocationId)}`)],
      });
    } catch (e) {
      writeFailed('That transfer', e, 'Nothing was sent — the devices are still on the shelf.');
      return;
    }
    audit('transfer.send', 'transfer', transfer.id, undefined, {
      from: activeLocationId, to: input.toLocationId, itemIds: transfer.itemIds,
      count: sendable.length, valueAtSend: transfer.valueAtSend,
      reservedOverrides: transfer.reservedOverrides,
    });
  };

  const handleReceiveTransfer = async (transfer: InventoryTransfer) => {
    if (!uid || !appUser || !allow('inventory.edit')) return;
    // THE SENDER CANNOT RECEIVE THEIR OWN TRANSFER, and only staff at the
    // destination can receive at all. firestore.rules says the same —
    // the receive is the only step that catches a device that never arrived.
    if (!canReceiveTransfer(appUser, locations, transfer)) return;
    const now = Date.now();
    const items = transfer.itemIds
      .map(id => dataRef.current.find(i => i.id === id))
      .filter((i): i is InventoryItem => !!i)
      // THE LOCATION MOVES HERE AND NOWHERE ELSE.
      .map(i => applyReceive(i, transfer.toLocationId));
    try {
      await commitTransferReceive(uid, {
        transfer: markReceived(transfer, { id: appUser.id, email: appUser.email }, now),
        items,
        activity: [mkActivity(`${items.length} device${items.length === 1 ? '' : 's'} received at ${locationName(locations, transfer.toLocationId)}`)],
      });
    } catch (e) {
      writeFailed('That receipt', e, 'The transfer is still showing as in transit.');
      return;
    }
    audit('transfer.receive', 'transfer', transfer.id, { status: 'in_transit' }, {
      status: 'received', to: transfer.toLocationId, itemIds: transfer.itemIds, count: items.length,
    });
  };

  const handleCancelTransfer = async (transfer: InventoryTransfer) => {
    if (!uid || !appUser || !allow('inventory.edit')) return;
    // The sender or the owner — never the receiving store, whose "it never
    // arrived so I'll cancel it" would erase a discrepancy somebody needs to
    // chase (domain/transfers.ts).
    if (!canCancelTransfer(appUser, transfer)) return;
    if (!window.confirm(
      `Cancel this transfer?\n\nThe ${transfer.itemIds.length} device${transfer.itemIds.length === 1 ? '' : 's'} go back on ${locationName(locations, transfer.fromLocationId)}'s shelf, unchanged. `
      + 'Only do this if they never left — if they were sent and have not arrived, chase them instead.',
    )) return;
    const now = Date.now();
    const items = transfer.itemIds
      .map(id => dataRef.current.find(i => i.id === id))
      .filter((i): i is InventoryItem => !!i)
      .map(applyCancel);
    try {
      await commitTransferCancel(uid, {
        transfer: markCancelled(transfer, { id: appUser.id, email: appUser.email }, now),
        items,
        activity: [mkActivity(`Transfer to ${locationName(locations, transfer.toLocationId)} cancelled`)],
      });
    } catch (e) {
      writeFailed('That cancellation', e, 'The transfer is still showing as in transit.');
      return;
    }
    audit('transfer.cancel', 'transfer', transfer.id, { status: 'in_transit' }, {
      status: 'cancelled', from: transfer.fromLocationId, to: transfer.toLocationId,
      itemIds: transfer.itemIds, daysInTransit: Math.floor((now - transfer.sentAt) / 86_400_000),
    });
  };

  const handleBulkImport = (items: InventoryItem[]) => {
    // A SECOND CREATION FUNNEL, which is why the stamp could not simply live
    // in handleSaveItem: the bulk modal writes straight through.
    if (uid) items.forEach(it => saveItem(uid, collectionFor(it), stampStore(it, activeLocationId)));
    goInventory(DEFAULT_INV_SECTION);
  };

  // Restoring a backup used to be an unconditional full replace: syncArray
  // reconciles a collection to EXACTLY match the uploaded file, deleting any
  // record not present in it. Restoring an older backup to recover one
  // deleted item therefore silently wiped every sale/repair/customer/
  // inventory record created since that backup was taken — no undo, whole
  // dataset, owner-triggered by a one-line browser confirm() that's easy to
  // reflex-dismiss. Two things fix that:
  //
  //  1. A real safety snapshot of the CURRENT live data is exported and
  //     downloaded — same full Firestore export as Settings → Backup →
  //     Export JSON — immediately before anything is touched, on EVERY
  //     restore (merge included: a merge can still overwrite a record present
  //     in both by id, so it's cheap insurance regardless of mode). If the
  //     restore turns out to be a mistake, that file is the recovery point.
  //  2. `mode` — 'merge' adds/updates every record the backup carries by id
  //     and deletes nothing (domain/restore.ts's mergeById/mergeSkuCounters);
  //     'replace' is the old exact-match behavior, now requiring the typed
  //     confirmation in RestoreConfirmModal rather than a dismissable
  //     confirm(). The scary confirmation copy and the typed-confirmation gate
  //     live in that modal — this function trusts that gate already happened
  //     and only enforces the one thing that can't be delegated to the UI:
  //     settings.manage.
  const handleRestoreData = async (restoredData: AppData, mode: 'merge' | 'replace') => {
    if (!uid || !allow('settings.manage')) return;

    const snapshot = await exportWorkspaceData(uid);
    downloadJson(`ftt-pre-restore-safety-snapshot-${todayISO()}-${Date.now()}.json`,
      { exportedAt: new Date().toISOString(), workspaceId: uid, reason: 'auto-snapshot-before-restore', data: snapshot });
    await recordBackup(uid, Date.now());
    audit('backup.export', 'backup', undefined, undefined, { format: 'json', reason: 'pre-restore-safety-snapshot' });

    const inv = restoredData.inventory || [];
    const currentDevices = dataRef.current.filter(i => (i.kind ?? 'device') === 'device');
    const currentAccessories = dataRef.current.filter(i => i.kind === 'accessory');
    const incomingDevices = inv.filter(i => (i.kind ?? 'device') === 'device');
    const incomingAccessories = inv.filter(i => i.kind === 'accessory');

    if (mode === 'replace') {
      await syncArray(uid, 'inventory', incomingDevices, currentDevices);
      await syncArray(uid, 'accessories', incomingAccessories, currentAccessories);
      await syncArray(uid, 'runners', restoredData.runners || [], deviceBuyersRef.current);
      await syncArray(uid, 'dropOffs', restoredData.dropOffs || [], dropOffsRef.current);
      await syncArray(uid, 'settlements', restoredData.settlements || [], settlementsRef.current);
      await syncArray(uid, 'customers', restoredData.customers || [], customersRef.current);
      await syncArray(uid, 'salesTransactions', restoredData.salesTransactions || [], salesTransactionsRef.current);
      await syncArray(uid, 'repairs', restoredData.repairs || [], repairsRef.current);
      await syncArray(uid, 'repairBatches', restoredData.repairBatches || [], repairBatchesRef.current);
      await saveMeta(uid, { notes: restoredData.notes || [], tasks: restoredData.tasks || [], skuCounters: restoredData.skuCounters || {} });
    } else {
      // Merge: write the union back through the same syncArray path (still
      // one atomic batch per collection), but since the union always contains
      // every id syncArray's own "prev" snapshot has, its delete-diff never
      // has anything left to delete — this is what makes reusing syncArray
      // here safe rather than switching to a separate upsert-only writer.
      await syncArray(uid, 'inventory', mergeById(currentDevices, incomingDevices), currentDevices);
      await syncArray(uid, 'accessories', mergeById(currentAccessories, incomingAccessories), currentAccessories);
      await syncArray(uid, 'runners', mergeById(deviceBuyersRef.current, restoredData.runners || []), deviceBuyersRef.current);
      await syncArray(uid, 'dropOffs', mergeById(dropOffsRef.current, restoredData.dropOffs || []), dropOffsRef.current);
      await syncArray(uid, 'settlements', mergeById(settlementsRef.current, restoredData.settlements || []), settlementsRef.current);
      await syncArray(uid, 'customers', mergeById(customersRef.current, restoredData.customers || []), customersRef.current);
      await syncArray(uid, 'salesTransactions', mergeById(salesTransactionsRef.current, restoredData.salesTransactions || []), salesTransactionsRef.current);
      await syncArray(uid, 'repairs', mergeById(repairsRef.current, restoredData.repairs || []), repairsRef.current);
      await syncArray(uid, 'repairBatches', mergeById(repairBatchesRef.current, restoredData.repairBatches || []), repairBatchesRef.current);
      await saveMeta(uid, {
        notes: mergeById(notes, restoredData.notes || []),
        tasks: mergeById(tasks, restoredData.tasks || []),
        skuCounters: mergeSkuCounters(skuCounters, restoredData.skuCounters),
      });
    }
    audit('backup.restore', 'backup', undefined, undefined, { mode });
  };

  // NOTE: there is deliberately NO "add a drop-off to inventory" handler any
  // more. Under the corrected model the store FINANCES the device buyer — it
  // advances money for a device the BUYER keeps and resells himself — so a
  // drop-off never becomes store stock. The old handler created an inventory
  // item at purchasePrice + fee, which inflated inventory value, COGS and
  // profit for a device the store did not own. Devices the store genuinely
  // buys outright to resell go through Quick Purchase
  // (domain/quickPurchase.ts), which remains the one explicit outright-purchase
  // flow. Drop-offs recorded under the old model keep their stored
  // inventoryId and inventory item — nothing was migrated or deleted.

  // Persisted notes/tasks (meta) + array-synced device buyer data
  const saveNotes = (n: Note[]) => { setNotes(n); if (uid) saveMeta(uid, { notes: n }); };
  // Jump from a record's linked-notes panel to that page in the Notes board.
  const openNote = (noteId: string) => { setFocusNoteId(noteId); navigate('notes'); };
  const saveTasks = (t: Task[]) => { setTasks(t); if (uid) saveMeta(uid, { tasks: t }); };
  const saveDeviceBuyers = (r: DeviceBuyer[]) => { if (uid && allow('dropoffs.manage')) { syncArray(uid, 'runners', r, deviceBuyersRef.current); audit('runner.edit', 'runner'); } };
  // Save the drop-off list (any status change or field edit routes through
  // here, since DropOffView diffs against one shared array). A drop-off that
  // just transitioned pending → accepted may advance real cash for the device
  // right now (paidBy 'store') — see dropOffAcceptDrawerEffect's contract at
  // the top of domain/dropoffs.ts: any cash-moving action must log its effect
  // through a function like it, via commitDrawerRecord, or the till silently
  // drifts from what's actually in the drawer. Comparing against the previous
  // array (not just "is accepted now") means this only ever fires once per
  // drop-off, on the actual transition — editing an already-accepted drop-off
  // later never re-logs the same cash.
  const saveDropOffs = async (next: DropOff[]) => {
    if (!uid || !appUser || !allow('dropoffs.manage')) return;
    const prev = dropOffsRef.current;
    const date = todayISO();
    const now = Date.now();
    // Accept attribution used to be stamped by the (now removed) "add to
    // inventory" handler, which meant a drop-off accepted without that extra
    // click carried no acceptedBy at all. It belongs on the accept itself:
    // that's the moment store cash can leave the till. Stamped from the
    // AUTHENTICATED user, never from the incoming record.
    // The cash-outs a fresh accept implies are COLLECTED here and paid out
    // below, after the drop-offs are actually saved. They used to be written
    // inside this map — so a failed syncArray left the till short for a
    // drop-off the shop had no record of. Same rule as Quick Purchase: never
    // pay out for something that isn't recorded.
    const payouts: { d: DropOff; effect: NonNullable<ReturnType<typeof dropOffAcceptDrawerEffect>> }[] = [];
    const stamped = next.map(raw => {
      const before = prev.find(p => p.id === raw.id);
      // WHICH SHOP TOOK IT IN (stage 7). This save writes the whole list, so
      // "created" is "not in `prev`" — an existing drop-off is never
      // re-stamped, which is what keeps an edit from asserting today's shop
      // onto a unit taken in last week at the other counter.
      const d = before ? raw : stampStore(raw, activeLocationId);
      if (before?.status === 'accepted' || d.status !== 'accepted') return d; // not a fresh accept
      const effect = dropOffAcceptDrawerEffect(d);
      if (effect) {
        payouts.push({ d, effect });
      }
      return stampDropOffAccept(d, appUser, now);
    });
    try {
      await syncArray(uid, 'dropOffs', stamped, prev);
    } catch (e) {
      writeFailed('The drop-off', e, 'Nothing was saved and no cash was paid out.');
      return;
    }
    // The stores the NEW drop-offs in this save were filed against. One
    // entry covers the batch, as it always has; naming the stores is what
    // makes a misattribution traceable.
    const createdStores = stamped
      .filter(d => !prev.some(p => p.id === d.id))
      .map(d => `${d.id}:${d.locationId || 'unset'}`);
    audit('dropoff.edit', 'dropOff', undefined, undefined,
      createdStores.length > 0 ? { created: createdStores } : undefined);
    for (const { d, effect } of payouts) {
      const listKey: 'cashIn' | 'cashOut' = effect.kind;
      const entry = { id: newId(), amount: effect.amount, note: `Drop-off accepted — ${d.item || d.id}` };
      const saved = await commitDrawerRecord(date, {}, { [listKey]: [entry] }, { path: 'dropOffAccept', dropOffId: d.id });
      if (saved) logActivity(`Cash advanced $${effect.amount.toFixed(2)} — drop-off accepted, owed back by the device buyer (${d.item || d.id})${queuedSuffix(saved.queued)}`);
    }
  };
  // Record one completed device buyer settlement — the buyer paying the store
  // back (principal advanced + service fee). Only a 'cash' payment method ever
  // touches the cash drawer — e-transfer/other never do (domain/dropoffs.ts's
  // settlementDrawerEffect is the single source of that decision, and it only
  // counts STORE-funded principal as till money). Writes through the same
  // commitDrawerRecord path as every other drawer movement, so the register's
  // live total and the reconciliation screen can't drift.
  // `cashDate` is the day the CASH was actually collected, which is not
  // necessarily the day the settlement is being entered — a missed Saturday
  // gets settled later, and the money may have changed hands on the day
  // itself. It defaults to today. Backdating it posts the drawer entry to
  // THAT day's record, which can change an already-reconciled day's expected
  // cash — the settlement screen warns and asks before it lets that happen.
  const handleSettleDeviceBuyer = async (settlement: Settlement, opts?: { cashDate?: string }) => {
    if (!uid || !appUser || !allow('dropoffs.manage')) return;
    // Stamp the acting user onto the settlement record itself (not only the
    // audit entry) — employees can settle a device buyer now, and a payout is
    // exactly the kind of action the owner needs to trace back to a person on
    // the record. Spread LAST so a settlement draft that already carried
    // settledBy/settledByEmail (client-supplied) can never override the
    // authenticated identity.
    /**
     * WHOSE SETTLEMENT THIS IS: THE TILL THAT COLLECTED IT (stage 7).
     *
     * A settlement groups drop-offs, and those drop-offs may legitimately
     * come from BOTH shops — a device buyer works across the company — so
     * inheriting their store is not available as an answer: there may be two.
     *
     * It is not a coin toss between the two either. A settlement is a CASH
     * EVENT: the buyer paying the store back. `settlementDrawerEffect` posts
     * its collection to `commitDrawerRecord`, which writes THIS terminal's
     * drawer, so stamping the settlement with the active store makes the
     * record agree with the till the money is physically in. Deriving it from
     * the drop-offs would file a Mississauga-collected settlement as
     * Brampton's while its cash sat in Mississauga's till — the split
     * `saleStore`'s comment in domain/storeScope.ts calls out, except that
     * here there is only one question being asked, not two.
     *
     * Nothing is lost by not inheriting: each drop-off keeps its own store,
     * so where the units came in is still answerable per unit.
     */
    const attributed = stampStore(stampSettlement(settlement, appUser, Date.now()), activeLocationId);
    // Saving the settlement and flagging its drop-offs 'settled' happen in one
    // atomic commit — settleableDropOffs (domain/dropoffs.ts) only returns
    // 'accepted'/'paidout' drop-offs, so if this ever landed as two separate
    // writes, a failure (or just a slow second write) between them would leave
    // the same drop-offs eligible for a second settlement — the buyer could be
    // billed (and collected from) twice for the same batch of devices.
    // AWAITED, and the drawer entry below depends on it. A settlement that
    // failed to write used to still post its cash collection to the drawer,
    // leaving money in the till against a settlement that does not exist.
    try {
      await settleDeviceBuyer(uid, { settlement: attributed, dropOffIds: attributed.dropOffIds });
    } catch (e) {
      writeFailed('The settlement', e, 'The device buyer is still shown as unsettled, and no cash was recorded.');
      return;
    }
    // Every edit made on the pre-settlement review screen (components/
    // SettlementReviewModal.tsx) is already ON the settlement record itself
    // (lineAdjustments / adjustmentAmount / adjustmentNote — see
    // domain/dropoffs.ts's buildSettlementFromReview), so surfacing them here
    // too means the audit log shows exactly what was corrected, by whom
    // (audit() stamps the acting user), and — via adjustmentNote — why,
    // without needing a separate before/after diff mechanism.
    audit('dropoff.settle', 'settlement', settlement.id, undefined, {
      buyerId: settlement.buyerId, amountOwed: settlement.amountOwed, storeCashIn: settlement.storeCashIn,
      principalOwed: settlement.principalOwed, totalFees: settlement.totalFees, paymentMethod: settlement.paymentMethod,
      periodEnd: settlement.periodEnd, cashDate: opts?.cashDate,
      // The till that collected it — see the stamp above for why this is the
      // active store rather than the drop-offs' own.
      locationId: attributed.locationId,
      lineAdjustments: settlement.lineAdjustments, adjustmentAmount: settlement.adjustmentAmount, adjustmentNote: settlement.adjustmentNote,
    });
    const effect = settlementDrawerEffect(settlement);
    if (effect) {
      const date = opts?.cashDate || todayISO();
      const listKey: 'cashIn' | 'cashOut' = effect.kind;
      const entry = { id: newId(), amount: effect.amount, note: `Device buyer settlement collected — ${settlement.id}${settlement.periodEnd ? ` (week ending ${settlement.periodEnd})` : ''}` };
      commitDrawerRecord(date, {}, { [listKey]: [entry] }, { path: 'settleDeviceBuyer', settlementId: settlement.id });
    }
  };

  // --- Users / roles management ---
  // Owners manage everyone (users.manage). Managers (users.tech) may manage only
  // technician accounts. A manager acting on a non-technician is a no-op here and
  // is also blocked by firestore.rules.
  const targetRoleOf = (targetUid: string): Role | undefined => workspaceUsers.find(u => u.id === targetUid)?.role;
  const canActOnUser = (role: Role | undefined): boolean =>
    allow('users.manage') || (allow('users.tech') && role === 'technician');

  const handleSetRole = (targetUid: string, role: Role) => {
    // Role changes are owner-only (managers can invite/disable techs, not re-role).
    if (!allow('users.manage') || targetUid === appUser?.id) return;
    const target = workspaceUsers.find(u => u.id === targetUid);
    updateUserDoc(targetUid, { role }).catch(() => {});
    audit('user.role_change', 'user', targetUid, { email: target?.email, role: target?.role }, { role });
  };
  const handleSetDisabled = (targetUid: string, disabled: boolean) => {
    if (targetUid === appUser?.id || !canActOnUser(targetRoleOf(targetUid))) return;
    const target = workspaceUsers.find(u => u.id === targetUid);
    updateUserDoc(targetUid, { disabled }).catch(() => {});
    audit(disabled ? 'user.disable' : 'user.enable', 'user', targetUid,
      { email: target?.email, disabled: !disabled }, { disabled });
  };
  // Reset a staff member's password. The browser can't do this — setting
  // another user's password needs the Admin SDK — so this posts to the
  // setStaffPassword Cloud Function (functions/src/staffPassword.ts), which
  // re-derives the caller's role and workspace from Firestore server-side and
  // refuses anything that isn't an owner acting on a NON-owner in their own
  // workspace. The allow('users.manage') check here is UI-level only; it is
  // not what protects the operation.
  //
  // The audit entry ('user.password_reset') is written BY THE FUNCTION, with
  // the Admin SDK, into the same append-only auditLogs collection audit()
  // uses — not from here — so the acting identity on it is the authenticated
  // one and it can't be skipped by a client that just doesn't call audit().
  // The password itself is never stored in app state, logged, or included in
  // any error surfaced here.
  //
  // Resolves to null on success, or a message to show in the dialog.
  const handleResetStaffPassword = async (targetUid: string, newPassword: string): Promise<string | null> => {
    if (!allow('users.manage') || targetUid === appUser?.id) return 'You cannot reset that password.';
    try {
      await setStaffPassword(targetUid, newPassword);
      return null;
    } catch (e: any) {
      return typeof e?.message === 'string' && e.message
        ? e.message.replace(/^.*?:\s*/, '')
        : 'Could not reset the password. Please try again.';
    }
  };

  const handleSetAllowProfit = (targetUid: string, allowProfit: boolean) => {
    if (!allow('users.manage')) return;
    updateUserDoc(targetUid, { allowProfit }).catch(() => {});
    audit('user.allow_profit', 'user', targetUid, undefined, { allowProfit });
  };
  /**
   * WHICH STORES SOMEBODY MAY WORK AT (multi-store stage 2).
   *
   * OWNER ONLY, on purpose and in two places. Here, because deciding who works
   * which shop is a decision about the business, not a rota a shift lead
   * adjusts; and in firestore.rules, where no manager-writable branch on
   * `users` names `locationIds` at all — so a manager cannot grant themselves
   * another store even by writing the document directly.
   *
   * An EMPTY list is stored as empty, not as a lockout: domain/locations.ts's
   * permittedLocations reads it as "the default store", which is what every
   * account holds until the owner sets one deliberately.
   *
   * It has nothing to do with pay. Hours come from whichever kiosk somebody
   * punches in at, and a pay period still spans both stores.
   */
  const handleSetUserLocations = (targetUid: string, locationIds: string[]) => {
    if (appUser?.role !== 'owner') return;
    const before = workspaceUsers.find(u => u.id === targetUid)?.locationIds;
    // Only ids that are really stores, so a stale picker cannot store a
    // dangling reference that reads as "no access" later.
    const known = locationIds.filter(id => locations.some(l => l.id === id));
    updateUserDoc(targetUid, { locationIds: known }).catch(e => writeFailed('That store access change', e, 'It was not saved.'));
    audit('user.locations', 'user', targetUid, { locationIds: before }, { locationIds: known });
  };

  /**
   * WHICH STORE A KIOSK DEVICE IS (multi-store stage 3). OWNER ONLY.
   *
   * A staff member punching in must never be able to change which store the
   * iPad claims to be — that is the whole integrity of the feature — so this
   * is gated here, and server-side by the fact that the only firestore.rules
   * branch which may write an arbitrary field on a user document is the
   * owner's (a kiosk's own self-update branch is lastLogin/notifSeenTs).
   *
   * The NAME is denormalized alongside the id so the punch screen can show it
   * without the kiosk reading the store list — see domain/kiosk.ts for that
   * trade-off. The id is what gets stamped on hours; the name is for the
   * header.
   */
  const handleSetKioskLocation = (deviceUid: string, locationId: string) => {
    if (appUser?.role !== 'owner') return;
    const target = workspaceUsers.find(u => u.id === deviceUid);
    if (!target || target.role !== 'kiosk') return;
    const store = locations.find(l => l.id === locationId);
    if (!store) return;
    updateUserDoc(deviceUid, { kioskLocationId: store.id, kioskLocationName: store.name })
      .catch(e => writeFailed('That kiosk\'s store', e, 'It was not saved — the iPad still records hours against whatever it had before.'));
    audit('kiosk.location', 'user', deviceUid,
      { kioskLocationId: target.kioskLocationId, kioskLocationName: target.kioskLocationName },
      { kioskLocationId: store.id, kioskLocationName: store.name });
  };

  const handleInvite = (email: string, role: Role) => {
    if (!workspaceId) return;
    // Managers may only invite technicians; owners may invite any role.
    if (!(allow('users.manage') || (allow('users.tech') && role === 'technician'))) return;
    const inv: WorkspaceInvite = { id: email.toLowerCase(), email: email.toLowerCase(), workspaceId, role, invitedBy: appUser?.email, createdAt: Date.now() };
    setInvite(inv).catch(() => {});
    audit('user.invite', 'user', email, undefined, { role });
  };
  const handleDeleteInvite = (email: string) => {
    const inv = invites.find(i => i.email === email.toLowerCase());
    if (!(allow('users.manage') || (allow('users.tech') && inv?.role === 'technician'))) return;
    deleteInvite(email).catch(() => {});
    // Record the revocation with the invited email/role — the invite doc is gone after this.
    audit('user.invite_revoke', 'user', email, { email, role: inv?.role }, undefined);
  };
  // Create a fully-usable staff account directly — email, password and an
  // optional PIN, set right now, instead of a "pending invite" that sits
  // unclaimed until the new hire signs in on their own. The browser can't do
  // this itself (creating another user's Firebase Auth account from the
  // client would sign the CALLER out and become that new user's session
  // instead), so this posts to the createStaffUser Cloud Function
  // (functions/src/staffUser.ts), which re-derives the caller's role/
  // workspace from Firestore server-side and enforces the same role ceiling
  // as handleInvite above (owner: any non-owner role; manager: technician
  // only) — the allow() check here is UI-level only, same caveat as
  // handleResetStaffPassword.
  //
  // The audit entry ('user.create') is written BY THE FUNCTION, with the
  // Admin SDK, so the acting identity is the authenticated one regardless of
  // whether this client calls audit(). Resolves to null on success, or a
  // message to show in the dialog.
  const handleCreateUser = async (input: { email: string; password: string; role: Role; pin?: string }): Promise<string | null> => {
    if (!(allow('users.manage') || (allow('users.tech') && input.role === 'technician'))) {
      return 'You do not have permission to create that account.';
    }
    try {
      await createStaffUser(input);
      return null;
    } catch (e: unknown) {
      // The bare `internal` this used to surface said nothing actionable. The
      // callable now returns a specific code per known failure mode, and this
      // classifies what's left — offline / unreachable / a deliberate server
      // refusal / a genuine crash — always logging the real error (never the
      // password: `input` is deliberately not passed to either sink).
      const failure = describeCallableError(e, {
        online: navigator.onLine,
        fallback: 'Could not create the account. Please try again.',
      });
      // ALREADY VISIBLE: `failure.message` is returned to UsersView and shown
      // on the form. The console line carries the raw error for a developer
      // and deliberately never carries `input` (which holds the password).
      console.error('[createStaffUser]', failure.kind, e, { role: input.role });
      if (failure.unexpected) captureError(e, { source: 'createStaffUser', kind: failure.kind, role: input.role });
      return failure.message;
    }
  };

  // The kiosk DEVICE account — a normal Firebase Auth account created through
  // the same createStaffUser callable as every other staff account. The whole
  // difference is its role, which is what firestore.rules keys off to deny it
  // everything except the punch roster and clock-in writes. Owner-only, both
  // here and in the callable's own server-side authorization.
  const handleCreateKioskDevice = (input: { email: string; password: string }): Promise<string | null> =>
    handleCreateUser({ ...input, role: 'kiosk' });

  // Revoking is a DISABLE, not a delete: `activeMemberOf` in firestore.rules
  // refuses a disabled account, so the iPad loses access on its next read —
  // and the account (and its audit history) stays intact rather than leaving
  // orphaned punches pointing at a uid that no longer exists.
  const handleRevokeKioskDevice = (targetUid: string) => {
    if (!appUser || appUser.role !== 'owner') return;
    const target = workspaceUsers.find(u => u.id === targetUid);
    if (target?.role !== 'kiosk') return;
    updateUserDoc(targetUid, { disabled: true }).catch(() => {});
    audit('user.disable', 'user', targetUid, { email: target.email, disabled: false }, { disabled: true, kiosk: true });
  };

  // Owner-only hourly-rate edit (rate lives on the user doc). Managers/employees
  // can't change pay — enforced here and in firestore.rules.
  //
  // A RAISE DOES NOT REPRICE HOURS ALREADY WORKED. The new rate is recorded
  // with the date it takes effect (domain/payRates.ts), and every shift is paid
  // at the rate in force on the day it was clocked in. `hourlyRate` is kept as
  // the rate in force TODAY so every existing reader of it keeps working.
  const handleChangeRate = (targetUid: string, hourlyRate: number, effectiveFrom: string) => {
    if (!uid || !appUser || !allow('users.manage')) return;
    const rate = Math.max(0, Number.isFinite(hourlyRate) ? hourlyRate : 0);
    const target = workspaceUsers.find(u => u.id === targetUid);
    if (!target) return;
    // The one hard refusal: a date inside a period that has already been PAID.
    // Those figures were signed off and the cash has gone.
    const allowed = rateChangeAllowed(effectiveFrom, payPeriods, targetUid);
    if (!allowed.ok) { window.alert(RATE_IN_PAID_PERIOD_MESSAGE); return; }
    const next = applyRateChange(target, { rate, effectiveFrom, setBy: appUser.id, setAt: Date.now() }, todayISO());
    // Same silent catch as the pay-group move next door, and the same reason
    // for fixing it: a failed write left the owner believing a rate they had
    // just confirmed was recorded.
    updateUserDoc(targetUid, next).catch(e => writeFailed(
      'The pay rate change', e, `${target.email} is still on their previous rate.`,
    ));
    audit('user.set_rate', 'user', targetUid,
      { hourlyRate: target.hourlyRate },
      { hourlyRate: next.hourlyRate, rate, effectiveFrom });
  };

  /**
   * EVERY PERIOD ALREADY SIGNED OFF for somebody — approved OR paid.
   *
   * A move is refused by what has been PAID (`moveAllowed`, unchanged). How a
   * recorded move's catch-up week is paid is refused by either, because an
   * approval is a frozen snapshot of a period's hours too, and folding
   * changes which period those hours belong to.
   */
  const signedOffPeriods = useMemo(
    () => [...payPeriods, ...payPeriodApprovals].map(p => ({ userId: p.userId, periodStart: p.periodStart, periodEnd: p.periodEnd })),
    [payPeriods, payPeriodApprovals],
  );

  // Which alternating pay week this person is on (domain/payGroups.ts). The
  // move takes effect at a period boundary and leaves ONE short catch-up
  // period behind, so no shift falls into both groups or neither — unless the
  // owner chose to fold that week into the first new-group period, which
  // covers exactly the same days in one period instead of two.
  const handleSetPayGroup = (targetUid: string, group: 'A' | 'B', effectiveFrom: string, catchUp: CatchUpTreatment = DEFAULT_CATCH_UP) => {
    if (!uid || !appUser || !allow('users.manage')) return;
    const target = workspaceUsers.find(u => u.id === targetUid);
    if (!target) return;
    const verdict = moveAllowed(target, group, effectiveFrom, payPeriods, targetUid);
    if (verdict.ok !== true) {
      // EVERY refusal is reported. This alerted only for 'inside_paid_period'
      // and returned in silence for anything else; the message now comes from
      // an exhaustive domain function, so a new reason cannot be a silent
      // dead end (domain/payGroups.ts's moveRefusalMessage).
      window.alert(moveRefusalMessage(verdict));
      return;
    }
    const next = applyGroupChange(
      target,
      { group, effectiveFrom, setBy: appUser.id, setAt: Date.now(), ...(catchUp === 'folded' ? { catchUp } : {}) },
      todayISO(),
    );
    // NOT a silent catch. On a failure the move the owner just confirmed does
    // not exist, and since `payGroup` deliberately stays on today's group
    // until the boundary, a failed write looked exactly like a working one.
    updateUserDoc(targetUid, next).catch(e => writeFailed(
      'The pay group move', e,
      `${target.email} is still in ${PAY_GROUP_LABEL[payGroupOf(target)]} and no move is recorded.`,
    ));
    audit('user.set_pay_group', 'user', targetUid,
      { payGroup: payGroupOf(target) }, { payGroup: group, effectiveFrom, catchUp });
  };

  /**
   * DROP A MOVE THAT HAS NOT TAKEN EFFECT YET.
   *
   * The entry is removed rather than countered with a second one pointing
   * back: a "moved to the group they were already in" entry would sit in the
   * history for good, reading as something that happened when nothing did.
   * Only ever a future date — a landed move is history.
   */
  const handleCancelPayGroupMove = (targetUid: string, effectiveFrom: string) => {
    if (!uid || !appUser || !allow('users.manage')) return;
    const target = workspaceUsers.find(u => u.id === targetUid);
    if (!target || effectiveFrom <= todayISO()) return;
    const next = cancelPendingMove(target, effectiveFrom, todayISO());
    updateUserDoc(targetUid, next).catch(e => writeFailed(
      'Cancelling the pay group move', e, 'The move is still recorded and will take effect as planned.',
    ));
    audit('user.set_pay_group', 'user', targetUid,
      { payGroup: payGroupOf(target), pendingFrom: effectiveFrom }, { payGroup: payGroupOf(target), cancelled: effectiveFrom });
  };

  /**
   * CHANGE HOW A RECORDED MOVE'S CATCH-UP WEEK IS PAID.
   *
   * Allowed while the move is pending and NOTHING covering the gap has been
   * approved or paid — the same line `moveAllowed` draws, through the same
   * predicate (`signedOffCovering`). Safe to flip because the periods are
   * derived from the timeline on every render and both shapes cover exactly
   * the same calendar days; the only thing that changes is which period a
   * day's hours are reviewed in.
   */
  const handleSetPayGroupCatchUp = (targetUid: string, effectiveFrom: string, catchUp: CatchUpTreatment) => {
    if (!uid || !appUser || !allow('users.manage')) return;
    const target = workspaceUsers.find(u => u.id === targetUid);
    if (!target) return;
    const verdict = foldAllowed(target, effectiveFrom, signedOffPeriods, targetUid, settings.payroll.cycle, settings.payroll.anchorISO);
    if (verdict.ok !== true) {
      if (verdict.reason === 'period_signed_off') window.alert(FOLD_SIGNED_OFF_MESSAGE);
      return;
    }
    const next = setCatchUpTreatment(target, effectiveFrom, catchUp, todayISO());
    updateUserDoc(targetUid, next).catch(e => writeFailed(
      'That catch-up choice', e, 'The move is unchanged — its catch-up week is still paid as it was.',
    ));
    audit('user.set_pay_group', 'user', targetUid,
      { effectiveFrom, catchUp: pendingMoveFor(target, todayISO())?.catchUp }, { effectiveFrom, catchUp });
  };

  // --- Staff notes (owner-only shoutout/notes log) ---
  // Deliberately not routed through audit() — the audit log is also readable
  // by managers (audit.view), and this note's text must stay owner-only.
  const handleAddStaffNote = (text: string) => {
    if (!uid || !appUser || !allow('staffNotes.manage')) return;
    const note: StaffNote = { id: newId(), ts: Date.now(), text, authorId: appUser.id, authorEmail: appUser.email };
    saveStaffNote(uid, note).catch(() => {});
  };
  const handleDeleteStaffNote = (id: string) => {
    if (!uid || !allow('staffNotes.manage')) return;
    deleteStaffNote(uid, id).catch(() => {});
  };

  // --- Time clock ---
  // Every active staff member may clock in/out & take breaks (timeclock.use).
  // Each action mutates the caller's own open shift only.
  /**
   * THE APP PUNCH — a claim, not evidence (multi-store stage 3).
   *
   * The kiosk is not the only way in: an employee holds 'timeclock.use' and
   * can clock in from any laptop or phone, where there is no device to vouch
   * for where they are. So they are ASKED, from their own store list, and the
   * answer is recorded as `locationSource: 'self_selected'` — surfaced at
   * payroll beside missed clock-outs and corrections, because the owner
   * should be able to tell which punches a person chose for themselves and
   * which a device vouched for.
   *
   * `locationId` is REQUIRED when the workspace has stores: the picker has no
   * default and this refuses rather than guessing. It is absent in a workspace
   * with no stores, which punches exactly as it did before.
   *
   * Never checked against where their TILL access is (stage 2's locationIds
   * governs both here only because they happen to be the same list — see
   * domain/shiftLocation.ts; a person's store list must never DERIVE where
   * their hours land, and nothing here derives it).
   */
  const handleClockIn = (locationId?: string) => {
    if (!uid || !appUser || !allow('timeclock.use')) return;
    if (openEntryFor(timeEntries, appUser.id)) return; // already clocked in
    const stores = clockInStoreChoices(appUser, locations);
    // A store exists but none was chosen: refuse. Filing hours against a
    // guessed shop is the failure this stage exists to prevent.
    if (stores.length > 0 && !canClockInAt(appUser, locations, locationId || '')) return;
    const entry: TimeEntry = {
      id: newId(), userId: appUser.id, userEmail: appUser.email,
      clockIn: Date.now(), breaks: [], createdAt: Date.now(),
      ...(locationId ? { locationId, locationSource: 'self_selected' as const } : {}),
    };
    saveTimeEntry(uid, entry).catch(() => {});
    audit('timeclock.clock_in', 'timeEntry', entry.id, undefined,
      locationId ? { locationId, locationSource: 'self_selected' } : undefined);
  };
  const handleClockOut = () => {
    if (!uid || !appUser || !allow('timeclock.use')) return;
    const open = openEntryFor(timeEntries, appUser.id);
    if (!open) return;
    const now = Date.now();
    // Close any still-running break at clock-out so it can't run forever.
    const breaks = (open.breaks || []).map(b => (b.end == null ? { ...b, end: now } : b));
    saveTimeEntry(uid, { ...open, breaks, clockOut: now }).catch(() => {});
    audit('timeclock.clock_out', 'timeEntry', open.id);
  };
  const handleStartBreak = (reason: BreakReason, note?: string) => {
    if (!uid || !appUser || !allow('timeclock.use')) return;
    const open = openEntryFor(timeEntries, appUser.id);
    if (!open || isOnBreak(open)) return;
    const brk = { id: newId(), start: Date.now(), reason, note };
    saveTimeEntry(uid, { ...open, breaks: [...(open.breaks || []), brk] }).catch(() => {});
    audit('timeclock.break_start', 'timeEntry', open.id, undefined, { reason });
  };
  const handleEndBreak = () => {
    if (!uid || !appUser || !allow('timeclock.use')) return;
    const open = openEntryFor(timeEntries, appUser.id);
    if (!open) return;
    const now = Date.now();
    const breaks = (open.breaks || []).map(b => (b.end == null ? { ...b, end: now } : b));
    saveTimeEntry(uid, { ...open, breaks }).catch(() => {});
    audit('timeclock.break_end', 'timeEntry', open.id);
  };
  // --- Kiosk punches (the shared door iPad) --------------------------------
  //
  // These punch for SOMEBODY ELSE — the person who just entered their PIN —
  // which is the one thing the self-service handlers above cannot do. They
  // build the same TimeEntry shapes through domain/kiosk.ts and write through
  // the same saveTimeEntry, so there is no second punch path: `source:
  // 'kiosk'` is the only difference in the stored record, and it exists so a
  // door punch and a phone punch are told apart later.
  //
  // Plain create/update writes, NOT a transaction — which is what lets the
  // offline cache queue them when the shop wifi drops (see the PR #197 notes:
  // a transaction requires a server and would simply be thrown away).
  const kioskGuard = useKeyedSubmitGuard();
  const punchAudit = (action: string, entryId: string, person: KioskStaff, extra?: Record<string, unknown>) =>
    audit(action, 'timeEntry', entryId, undefined, { source: 'kiosk', userId: person.uid, name: person.displayName, ...extra });

  // Every kiosk write to an EXISTING entry goes through here. The builders
  // already produce `existing breaks + at most one change`, and this re-checks
  // that property on the record about to be written: the breaks list may only
  // grow or have the last open break ended, never shrink, reorder, or be
  // edited. A mismatch is refused AND audited, so an attempt to trim a break
  // from the door shows up rather than failing silently. firestore.rules
  // enforces the coarse half of the same rule server-side.
  const kioskSaveEntry = async (
    person: KioskStaff, before: TimeEntry, after: TimeEntry,
    action: string, extra?: Record<string, unknown>,
  ) => {
    const check = validateKioskWrite(before, after);
    if (check.ok === false) {
      punchAudit('timeclock.punch_rejected', before.id, person, { ...extra, reason: check.reason });
      return;
    }
    await saveTimeEntry(uid!, after);
    punchAudit(action, before.id, person, extra);
  };

  const handleKioskClockIn = async (person: KioskStaff) => {
    if (!uid || appUser?.role !== 'kiosk') return;
    if (openEntryFor(timeEntries, person.uid)) return; // already on shift
    // AN UNCONFIGURED KIOSK TAKES NO PUNCHES. The screen already blocks the
    // flow; this refuses again rather than trusting it, and firestore.rules
    // refuses the write a third time. Stamping the default store instead
    // would misfile a whole shop's hours invisibly.
    if (!kioskStore.ready) {
      punchAudit('timeclock.punch_rejected', 'none', person, { reason: 'kiosk-store-not-set' });
      return;
    }
    await kioskGuard.run(`in:${person.uid}`, async () => {
      // The DEVICE's store, stamped at clock-in and never re-read after it
      // (domain/kiosk.ts's builders carry it; they do not recompute it).
      const entry = buildKioskClockIn(person, newId(), Date.now(), kioskStore.locationId);
      await saveTimeEntry(uid, entry);
      punchAudit('timeclock.clock_in', entry.id, person, { locationId: kioskStore.locationId });
    });
  };
  const handleKioskClockOut = async (person: KioskStaff, open: TimeEntry) => {
    if (!uid || appUser?.role !== 'kiosk') return;
    await kioskGuard.run(`out:${person.uid}`, async () => {
      await kioskSaveEntry(person, open, buildKioskClockOut(open, Date.now()), 'timeclock.clock_out');
    });
  };
  const handleKioskStartBreak = async (person: KioskStaff, open: TimeEntry, reason: BreakReason) => {
    if (!uid || appUser?.role !== 'kiosk' || isOnBreak(open)) return;
    await kioskGuard.run(`brk:${person.uid}`, async () => {
      await kioskSaveEntry(person, open, buildKioskStartBreak(open, newId(), reason, Date.now()), 'timeclock.break_start', { reason });
    });
  };
  const handleKioskEndBreak = async (person: KioskStaff, open: TimeEntry) => {
    if (!uid || appUser?.role !== 'kiosk') return;
    await kioskGuard.run(`endbrk:${person.uid}`, async () => {
      await kioskSaveEntry(person, open, buildKioskEndBreak(open, Date.now()), 'timeclock.break_end');
    });
  };

  // --- Correcting somebody's hours -----------------------------------------
  //
  // TWO EDITORS, ONE SET OF RULES. The narrow one (a manager fixing a missed
  // clock-out, gated by payroll.manage) and the full one (the owner editing a
  // clock-in, a clock-out or a break, gated by payroll.editShifts) both append
  // to the entry's correction history rather than overwriting it, both write a
  // matching audit entry, and both go through the one approved/paid check
  // below.

  /**
   * THE APPROVED/PAID CHECK, IN ONE PLACE.
   *
   * If this entry's clock-in falls inside a period already marked paid (or
   * already approved but not yet paid) for this user, warn before editing.
   * Neither PayPeriodPaid nor PayPeriodApproval get touched by either write —
   * both are frozen snapshots — but the underlying hours would now disagree
   * with what was reviewed/paid, and an approval reviewed before the change
   * would otherwise go stale with no visible sign of it.
   *
   * Shared by BOTH editors (and whatever third editor comes next) rather than
   * copied into each, so no editor can quietly ship without it. The decision
   * itself is domain/timeclock.ts's `periodLockFor`; the only thing here is
   * the confirm dialog, which is the part that needs a browser.
   */
  const confirmAgainstSignedOffPeriod = (target: TimeEntry): boolean => {
    const lock = periodLockFor(target, {
      payPeriods, approvals: payPeriodApprovals,
      cycleDays: PAY_CYCLE_DAYS[settings.payroll.cycle], anchorISO: settings.payroll.anchorISO,
    });
    if (lock === 'open') return true;
    return window.confirm(PERIOD_LOCK_WARNING[lock]);
  };

  const handleCorrectClockOut = (entryId: string, newClockOut: number) => {
    if (!uid || !appUser || !allow('payroll.manage')) return;
    const target = timeEntries.find(e => e.id === entryId);
    if (!target || !isValidClockOutCorrection(target, newClockOut, Date.now())) return;
    if (!confirmAgainstSignedOffPeriod(target)) return;
    const next = correctClockOut(target, newClockOut, appUser.id, Date.now(), { correctedByEmail: appUser.email });
    saveTimeEntry(uid, next).catch(() => {});
    audit('timeclock.correct_clock_out', 'timeEntry', entryId, { clockOut: target.clockOut }, { clockOut: newClockOut });
  };

  /**
   * THE OWNER'S FULL SHIFT EDIT — clock-in, clock-out and breaks.
   *
   * Owner-only, by 'payroll.editShifts' (services/rbac.ts), and enforced again
   * in firestore.rules: changing `clockIn`, or another person's `breaks`, on
   * an existing timeEntry requires the owner role there too, so this gate
   * being wrong cannot by itself let a manager through.
   *
   * The validation is the SAME pure function the editor shows its errors from
   * (`validateShiftEdit`), re-run here against the live entry list — the
   * screen's copy could be a second stale, and an overlap check is only worth
   * anything against the current data.
   */
  const handleEditShift = (entryId: string, edit: ShiftEdit, note: string) => {
    if (!uid || !appUser || !allow('payroll.editShifts')) return;
    const target = timeEntries.find(e => e.id === entryId);
    if (!target || !note.trim()) return;
    if (!isValidShiftEdit(target, edit, Date.now(), timeEntries)) return;
    if (!confirmAgainstSignedOffPeriod(target)) return;
    const next = applyShiftEdit(target, edit, appUser.id, Date.now(), { note: note.trim(), correctedByEmail: appUser.email });
    saveTimeEntry(uid, next).catch(() => {});
    // ONE AUDIT ENTRY PER SAVE, with before and after — the same shape
    // timeclock.correct_clock_out writes, under its own action name. The
    // values are kept FLAT (break count, not the break array) so
    // domain/audit.ts's auditChangeSummary can render the one-line diff the
    // Audit Log table and its CSV export both use; the per-break before/after
    // detail lives on the entry's own correction history, which is append-only
    // and shown in the "corrected" tooltip.
    audit('timeclock.edit_shift', 'timeEntry', entryId,
      { clockIn: target.clockIn, clockOut: target.clockOut, breaks: (target.breaks || []).length },
      { clockIn: edit.clockIn, clockOut: edit.clockOut, breaks: (edit.breaks || []).length, reason: note.trim() });
  };
  // Approve — payroll.manage tier (owner + manager). A distinct, earlier step
  // than Mark Paid: acknowledges the numbers are reviewed and correct, but
  // moves no money and is not itself a payment record. Mark Paid below
  // refuses to run until a matching approval exists for that user + period.
  const handleApprovePayPeriod = (targetUid: string, period: UserPayPeriod) => {
    if (!uid || !appUser || !allow('payroll.manage')) return;
    const startISO = toISODate(period.start);
    const key = `approve:${targetUid}:${startISO}:${period.group}:${period.kind}`;
    payrollGuard.run(key, async () => {
      const target = workspaceUsers.find(u => u.id === targetUid);
      // Priced per shift at the rate in force on its clock-in date, so a raise
      // inside the period doesn't reprice the hours before it.
      const pay = periodPayFor(timeEntries, targetUid, target?.hourlyRate, period, Date.now(), paidBreakRule, target ? rateAtFor(target) : undefined);
      const rec: PayPeriodApproval = {
        // Keyed by group + kind as well as period start: a catch-up period
        // begins on a boundary that is ALSO a regular period's start, and the
        // two would otherwise overwrite each other. Group A regulars keep the
        // legacy key, so every existing record still resolves.
        id: userPeriodKey(targetUid, period),
        payGroup: period.group,
        periodKind: period.kind,
        ...(pay.rateSplit ? { rateSegments: pay.segments } : {}),
        userId: targetUid,
        periodStart: startISO,
        periodEnd: toISODate(period.end - 1),
        approvedBy: appUser.id, approvedByEmail: appUser.email, approvedAt: Date.now(),
        hours: pay.hours, gross: pay.gross, rate: pay.rate,
        // The paid-break setting these figures were computed under. Stored so
        // that a later change to it is DETECTABLE on this period rather than
        // inferred — an approval without it means "unknown", and nothing is
        // claimed about it.
        paidBreakReasons: [...paidBreakRule.reasons],
        // The CAP these figures were computed under, for the same reason as
        // the list above: a later change to it must be detectable on this
        // period rather than guessed at.
        paidBreakCapMinutes: paidBreakRule.capMinutes,
      };
      await savePayPeriodApproval(uid, rec).catch(() => {});
      audit('timeclock.approve_paid', 'payPeriod', rec.id, undefined, { hours: pay.hours, gross: pay.gross });
    });
  };
  // Approve every active staff member with worked hours in the period who
  // isn't already approved — one audited action per user, guarded individually
  // so a partial failure doesn't block the rest.
  const handleApproveAllPayPeriod = (period: UserPayPeriod) => {
    if (!uid || !appUser || !allow('payroll.manage')) return;
    const startISO = toISODate(period.start);
    const approvedIds = new Set(payPeriodApprovals.filter(a => a.periodStart === startISO).map(a => a.userId));
    // WITHIN THE SHOWN GROUP ONLY. "Approve all" on group A's period must not
    // reach across and approve group B, whose period is a different fortnight.
    staffOnPeriod(
      // isPayrollStaff excludes the kiosk DEVICE account — it has no shifts.
      workspaceUsers.filter(u => isPayrollStaff(u) && !approvedIds.has(u.id)),
      period, settings.payroll.cycle, settings.payroll.anchorISO,
    )
      .filter(u => periodPayFor(timeEntries, u.id, u.hourlyRate, period, Date.now(), paidBreakRule, rateAtFor(u)).hours > 0)
      .forEach(u => handleApprovePayPeriod(u.id, period));
  };
  // Owner-only pay-period sign-off. Records that a period was reviewed/paid — it
  // moves no money. Snapshots the numbers so the acknowledgment stays accurate.
  // Refuses to run without a prior Approve record for the same user + period.
  const handleMarkPaid = (targetUid: string, period: UserPayPeriod) => {
    if (!uid || !appUser || appUser.role !== 'owner') return;
    const startISO = toISODate(period.start);
    const recordId = userPeriodKey(targetUid, period);
    const approval = payPeriodApprovals.find(a => a.id === recordId);
    if (!approval) return;
    const key = `pay:${recordId}`;
    payrollGuard.run(key, async () => {
      // Pay from the approval's own snapshot, not a fresh recompute off
      // current timeEntries — a correction made after Approve but before
      // Mark Paid must not silently change what gets recorded as paid
      // without the reviewer seeing it again (handleCorrectClockOut warns
      // on exactly this case; the reviewer must re-approve, which re-
      // snapshots, before this can record different numbers).
      const rec: PayPeriodPaid = {
        id: recordId,
        userId: targetUid,
        periodStart: startISO,
        periodEnd: approval.periodEnd,
        markedBy: appUser.id, markedByEmail: appUser.email, markedAt: Date.now(),
        hours: approval.hours, gross: approval.gross, rate: approval.rate,
        payGroup: period.group,
        periodKind: period.kind,
        ...(approval.rateSegments ? { rateSegments: approval.rateSegments } : {}),
      };
      await savePayPeriodPaid(uid, rec).catch(() => {});
      audit('timeclock.mark_paid', 'payPeriod', rec.id, undefined, { hours: rec.hours, gross: rec.gross });
    });
  };
  const handleUnmarkPaid = (targetUid: string, period: UserPayPeriod) => {
    if (!uid || !appUser || appUser.role !== 'owner') return;
    const id = userPeriodKey(targetUid, period);
    const key = `unpay:${id}`;
    payrollGuard.run(key, async () => {
      await deletePayPeriodPaid(uid, id).catch(() => {});
      audit('timeclock.unmark_paid', 'payPeriod', id);
    });
  };

  // --- Staff bonuses (owner only) ---
  //
  // A bonus is its own record, not a "Wages" expense: that category is
  // excludeFromPL (it exists for visibility, and is excluded so hourly
  // payroll isn't counted twice), so a bonus logged there never reduced net
  // profit at all. See domain/bonuses.ts.
  const handleSaveBonus = async (input: Omit<StaffBonus, 'id' | 'createdBy' | 'createdByEmail' | 'createdAt'>) => {
    if (!uid || !appUser || appUser.role !== 'owner' || !canSaveBonus(input)) return;
    const bonus: StaffBonus = {
      ...input,
      amount: Math.round(input.amount * 100) / 100,
      id: newId(),
      // Stamped from the AUTHENTICATED user, never client-supplied — the same
      // discipline every other money record in this file follows.
      createdBy: appUser.id, createdByEmail: appUser.email, createdAt: Date.now(),
    };
    await saveStaffBonus(uid, bonus).catch(e => writeFailed('The staff bonus', e, 'It will not appear on payroll or in the P&L.'));
    logActivity(`Bonus $${bonus.amount.toFixed(2)} for ${bonus.userEmail.split('@')[0]}${bonus.reason ? ` — ${bonus.reason}` : ''}`);
    audit('payroll.bonus_add', 'staffBonus', bonus.id, undefined, {
      userId: bonus.userId, amount: bonus.amount, date: bonus.date,
      paidFrom: bonus.paidFrom, payPeriodStart: bonus.payPeriodStart, reason: bonus.reason,
    });

    // Only store cash leaves the till — same rule as a refund
    // (domain/pos.ts's refundDrawerEffect) and a store-funded drop-off.
    // Paying out of the owner's own pocket deliberately leaves no trace on
    // the store's books.
    const effect = bonusDrawerEffect(bonus);
    if (effect) {
      const entry = { id: newId(), amount: effect.amount, note: `Staff bonus — ${bonus.userEmail.split('@')[0]}` };
      commitDrawerRecord(bonus.date, {}, { cashOut: [entry] }, { path: 'staffBonus', bonusId: bonus.id });
    }
  };

  const handleDeleteBonus = async (bonusId: string) => {
    if (!uid || !appUser || appUser.role !== 'owner') return;
    const target = staffBonuses.find(b => b.id === bonusId);
    if (!target) return;
    await deleteStaffBonus(uid, bonusId).catch(e => writeFailed('Deleting the staff bonus', e, 'It is still counted on payroll.'));
    audit('payroll.bonus_delete', 'staffBonus', bonusId, target, undefined);
    // The drawer entry is deliberately NOT reversed here. It recorded cash
    // that physically left the till on a day that may already be counted and
    // closed; silently crediting it back would rewrite a reconciled day — the
    // same rule every other money path in this file follows. Log the cash
    // back in explicitly if it was actually returned.
    logActivity(`Bonus removed — $${(target.amount || 0).toFixed(2)} for ${target.userEmail.split('@')[0]}`);
  };

  // --- Backups (Owner only) ---
  const handleExportJson = async () => {
    if (!uid || !allow('backup.export')) return;
    const dump = await exportWorkspaceData(uid);
    downloadJson(`ftt-backup-${todayISO()}.json`, { exportedAt: new Date().toISOString(), workspaceId: uid, data: dump });
    await recordBackup(uid, Date.now());
    audit('backup.export', 'backup', undefined, undefined, { format: 'json' });
  };
  const handleExportCsv = async () => {
    if (!uid || !allow('backup.export')) return;
    const dump = await exportWorkspaceData(uid);
    Object.entries(dump).forEach(([name, rows]) => { if (rows.length) triggerDownload(`ftt-${name}-${todayISO()}.csv`, toCSV(rows), 'text/csv;charset=utf-8;'); });
    await recordBackup(uid, Date.now());
    audit('backup.export', 'backup', undefined, undefined, { format: 'csv' });
  };

  // --- Repairs (retail tickets + wholesale batches) ---
  // Same atomic allocation as SKUs, for repair/batch numbers (own prefixes).
  const genNumber = async (prefix: string, used: string[]): Promise<string> => {
    const existing = used.map(sku => ({ sku }));
    if (!uid) return nextSku(prefix, skuRef.current, existing as any).sku;
    try {
      const { sku, counters } = await allocateSku(uid, prefix, existing);
      skuRef.current = counters; setSkuCounters(counters);
      return sku;
    } catch (e) {
      // Same allocator, same rule as handleGenerateSku above.
      if (e instanceof OfflineError) window.alert(e.message);
      throw e;
    }
  };
  const handleGenRepairNumber = () => genNumber(REPAIR_PREFIX, repairsRef.current.map(r => r.repairNumber));
  const handleGenBatchNumber = () => genNumber(BATCH_PREFIX, repairBatchesRef.current.map(b => b.batchNumber));

  // Auto-inventory cleanup for a ticket being voided/cancelled/deleted (spec
  // point 6): an auto-created record still referenced by another ticket is left
  // alone (this ticket just loses its link); one referenced by nobody else is
  // flagged for review, never hard-deleted. No-op for tickets that were never
  // resolved through domain/autoInventory.ts (inventoryAutoCreated undefined).
  //
  // `itemPatch` (e.g. the in-repair status being restored as the ticket closes)
  // is folded into whatever write this performs, and `wroteItem` reports whether
  // it was applied — the two writes must never be issued separately against the
  // same stale record, or the second silently clobbers the first.
  const cleanupOrphanedAutoInventory = (
    repair: Repair, itemPatch?: Partial<InventoryItem>,
  ): { repair: Partial<Repair>; wroteItem: boolean } => {
    const item = repair.inventoryId ? dataRef.current.find(i => i.id === repair.inventoryId) : undefined;
    if (!uid || !item) return { repair: {}, wroteItem: false };
    const applyPatch = () => { if (itemPatch) saveItem(uid, 'inventory', { ...item, ...itemPatch }); return !!itemPatch; };
    if (repair.inventoryAutoCreated === undefined || !item.autoCreated) return { repair: {}, wroteItem: applyPatch() };
    const stillReferenced = repairsRef.current.some(r => r.id !== repair.id && r.inventoryId === repair.inventoryId);
    if (stillReferenced) return { repair: { inventoryId: undefined }, wroteItem: applyPatch() };
    saveItem(uid, 'inventory', { ...item, ...itemPatch, flaggedForReview: true });
    return { repair: {}, wroteItem: true };
  };

  const handleSaveRepair = async (repair: Repair, prev?: Repair): Promise<AutoInventoryNotice | undefined> => {
    if (!uid || !allow('repairs.manage')) return undefined;
    const isNew = !repairsRef.current.some(r => r.id === repair.id);
    // WHERE THE TICKET WAS TAKEN IN. On creation only: editing a ticket
    // written before this shipped must not have today's shop asserted onto
    // it (stage 7, domain/attribution.ts's stampStore).
    let next: Repair = isNew ? stampStore({ ...repair }, activeLocationId) : { ...repair };
    // Retail customer: create once, then reuse by customerId (builds history).
    if (next.type === 'retail' && next.customerName && !next.customerId) {
      const cust: Customer = { id: newId(), name: next.customerName, phone: next.customerPhone || '', email: next.customerEmail, kind: 'retail' };
      saveItem(uid, 'customers', cust);
      next.customerId = cust.id;
    }

    // Auto-inventory (domain/autoInventory.ts): only evaluated once, the moment a
    // wholesale device ticket is first created under a batch — a ticket's
    // inventory link, once resolved, is fixed for its lifetime.
    let notice: AutoInventoryNotice | undefined;
    // Set when the auto-inventory path above already wrote the device's
    // in-repair flag, so the generic flag below doesn't write it twice.
    let inventoryFlagged = false;
    /**
     * WHY THIS IS NO LONGER ONLY `isNew`.
     *
     * "Bought From never shows up in Inventory" turned out not to be a broken
     * write at all — the record was usually never created. The add-to-
     * inventory box defaults on inside a private batch and the IMEI is
     * normally scanned AFTER the first save, so the first save decided
     * `noIdentifier`, said so once, and never looked again: scanning the IMEI
     * a minute later did nothing, for the lifetime of the ticket.
     *
     * The invariant that was documented here is "a ticket's inventory link,
     * once resolved, is fixed for its lifetime", and that still holds — the
     * guard is `!next.inventoryId`, so a ticket that HAS a record is never
     * re-evaluated. Nothing was resolved for a ticket that has none, so
     * asking again when it is saved with an identifier is what the box
     * promised in the first place.
     *
     * An old ticket in this state gets its record the next time somebody
     * saves it. If the owner already added the device by hand, the IMEI
     * matches and it ATTACHES rather than duplicating — which is exactly
     * what the IMEI index exists to guarantee.
     */
    if (shouldEvaluateAutoInventory(next, isNew)) {
      const batch = repairBatchesRef.current.find(b => b.id === next.batchId);
      const decision = decideAutoInventory(batch, next.wantsAutoInventory, next.imei, dataRef.current);
      if (decision.action === 'invalidImei') {
        return { kind: 'blocked', message: `IMEI "${decision.digits}" fails the checksum check — fix the entry or clear the IMEI/serial field before saving.` };
      }
      if (decision.action === 'noIdentifier') {
        // NOW THE ROUTINE OUTCOME, not an edge case: the add-to-inventory
        // toggle defaults on inside a private batch, so every ticket saved
        // before the IMEI is scanned lands here. Worded as what happened and
        // what to do about it rather than as a failure — the ticket saved
        // fine, and the ticket now keeps asking (shouldEvaluateAutoInventory),
        // so "scan it and save again" is the honest instruction. It used to
        // be "add it by hand", because this was the ticket's only chance.
        // SAID ONCE, ON THE SAVE THAT CREATED THE TICKET. It is still true on
        // every later save, but repeating it each time somebody edits an old
        // ticket is nagging, and the instruction has changed: the ticket now
        // keeps trying, so scanning the IMEI later is the fix rather than
        // adding the device by hand.
        if (isNew) {
          notice = {
            kind: 'warning',
            message: 'Ticket saved. It was not added to inventory yet: a device needs an IMEI or serial to have its '
              + 'own inventory record, and none was entered. Scan or type it on this ticket and save again, and the '
              + 'device will be added then.',
          };
        }
      } else if (decision.action === 'blockedClaimed') {
        return { kind: 'blocked', message: `This IMEI/serial matches an inventory record (${decision.match.sku || decision.match.item}) that is already ${decision.match.deviceStatus === 'sold' ? 'sold' : 'reserved for a customer'} — it can't be auto-attached to a new ticket. Double-check the IMEI/serial, or resolve the existing record first.` };
      } else if (decision.action === 'create' || decision.action === 'attach') {
        // SKU is pre-allocated outside commitAutoInventory's transaction (SKU
        // allocation runs its own transaction and Firestore doesn't nest them);
        // it goes unused if the transaction resolves to 'attach' instead — an
        // accepted gap, same as any other SKU counter race.
        const sku = await handleGenerateSku('device', next.deviceType);
        // Built by domain/autoInventory.ts so what the created device carries
        // is a pure function of the ticket, and therefore assertable — see
        // that module's comment on why this stopped being a literal here.
        // THE CREATE SIDE ONLY. `commitAutoInventory` may resolve to an
        // ATTACH instead, in which case this candidate is discarded and the
        // existing device's own store is left exactly as it is — see the
        // attach branch below, which spreads `result.item`. A ticket is not
        // the authority on where a device that already exists lives, and that
        // device may be at the other shop.
        const candidate: InventoryItem = stampStore(autoInventoryCandidate(next, {
          id: newId(), sku, normalized: decision.normalized, todayISO: todayISO(),
        }), activeLocationId);
        let result: Awaited<ReturnType<typeof commitAutoInventory>>;
        try {
          result = await commitAutoInventory(uid, { normalized: decision.normalized, candidate });
        } catch (e) {
          // The IMEI index is what makes "one device, one record" true, and it
          // needs a server. Offline, this REFUSES through the ticket's own
          // blocked-notice path rather than writing a record that would become
          // the duplicate the index exists to prevent.
          if (e instanceof OfflineError) return { kind: 'blocked', message: e.message };
          throw e;
        }
        next.inventoryId = result.item.id;
        if (result.action === 'create') {
          next.inventoryAutoCreated = true;
          inventoryFlagged = true; // the created record is born 'pending_repair'
          notice = { kind: 'created', sku: result.item.sku || '', missingForSale: missingForSale(next) };
          // Real cash left the drawer right now if this device's cost came out
          // of store cash — mirrors the drop-off accept fix's drawer-effect
          // pattern. Only fires for the ticket that actually creates the
          // record, never a later ticket that just attaches to it.
          const purchaseEffect = autoInventoryPurchaseDrawerEffect(next);
          if (purchaseEffect) {
            const date = todayISO();
            const listKey: 'cashIn' | 'cashOut' = purchaseEffect.kind;
            const entry = { id: newId(), amount: purchaseEffect.amount, note: `Device purchase — ${next.repairNumber || candidate.item}` };
            commitDrawerRecord(date, {}, { [listKey]: [entry] }, { path: 'autoInventoryPurchase', purchaseId: next.id });
            logActivity(`Cash paid out $${purchaseEffect.amount.toFixed(2)} — device purchase (${candidate.item})`);
          }
        } else {
          next.inventoryAutoCreated = false;
          // Same flag-and-capture as any other ticket opened against an existing
          // device (flagDeviceForRepair) — a record already flagged pending_repair
          // by another open ticket keeps its originally captured previous status.
          const flag = flagDeviceForRepair(result.item);
          if (flag) {
            next.inventoryPreviousStatus = flag.previousStatus;
            saveItem(uid, 'inventory', { ...result.item, deviceStatus: flag.deviceStatus, sourceTicketId: next.id });
          } else {
            saveItem(uid, 'inventory', { ...result.item, sourceTicketId: next.id });
          }
          inventoryFlagged = true;
          // The intake details stay on the ticket and are NOT written onto the
          // existing device — same rule purchaseCost has always followed. The
          // notice names them so they are not silently swallowed either.
          notice = {
            kind: 'attached', sku: result.item.sku, previousStatus: result.item.deviceStatus,
            unapplied: unappliedOnAttach(next),
          };
        }
      }
    }

    // Stamp completion + warranty when moving into a terminal status — 'picked_up'
    // is just as terminal as 'completed' (matches handleTechUpdateRepair's same
    // rule below), so picking either directly from the status quick-pill (which
    // otherwise writes { ...r, status: s } with no completion bookkeeping at all)
    // still gets completedAt/completedBy/warrantyUntil stamped correctly instead
    // of silently landing in a terminal state with no completion data.
    if ((next.status === 'completed' || next.status === 'picked_up') && !next.completedAt) {
      next = { ...completeRepair(next, Date.now(), next.status), completedBy: appUser.id };
    }
    // A device with an open ticket is on the bench, not on the sales floor: any
    // NEW ticket linked to an inventory item flags that device 'pending_repair'
    // and captures what it was before, exactly as the auto-inventory path above
    // always did for its own records — including a device that was already in
    // inventory the normal (manual) way, which is the gap this closes.
    if (isNew && isRepairOpen(next) && next.inventoryId && !inventoryFlagged) {
      const invItem = dataRef.current.find(i => i.id === next.inventoryId);
      const flag = invItem ? flagDeviceForRepair(invItem) : null;
      if (invItem && flag) {
        next.inventoryPreviousStatus = flag.previousStatus;
        saveItem(uid, 'inventory', { ...invItem, deviceStatus: flag.deviceStatus });
      }
    }
    // Ticket done (completed / picked up / cancelled): put the device back the
    // way it was. Never assumes 'ready' — a device that was reserved on a
    // layaway goes back to 'reserved', not onto the sales floor — and leaves it
    // flagged while a second ticket on the same device is still open
    // (domain/repairs.ts's restoredDeviceStatus). The restore and the cancelled
    // cleanup below share ONE inventory write, so neither clobbers the other.
    const linkedItem = next.inventoryId ? dataRef.current.find(i => i.id === next.inventoryId) : undefined;
    let itemPatch: Partial<InventoryItem> | undefined;
    if (linkedItem && !isRepairOpen(next) && prev && isRepairOpen(prev)) {
      const restored = restoredDeviceStatus(linkedItem, next, repairsRef.current);
      if (restored && restored !== linkedItem.deviceStatus) itemPatch = { deviceStatus: restored };
    }
    // Ticket cancelled: clean up its auto-inventory link per spec point 6.
    if (next.status === 'cancelled' && prev && prev.status !== 'cancelled' && next.inventoryAutoCreated !== undefined) {
      const cleanup = cleanupOrphanedAutoInventory(next, itemPatch);
      next = { ...next, ...cleanup.repair };
      if (cleanup.wroteItem) itemPatch = undefined;
    }
    // Write this ticket's COST back onto the device it was performed on.
    // Without this the linked item kept the `repairCost: 0` it was created
    // with, so selling a refurbished device reported the whole cost of the
    // refurb as profit. The delta is additive and reversible (see
    // domain/repairCostWriteback.ts): a second repair adds to the running
    // total, and cancelling or reopening one subtracts exactly what it put in.
    //
    // Folded into the SAME `itemPatch` the status restore above builds, so the
    // two never race to write the same document — the existing pattern here.
    if (linkedItem) {
      const wb = repairCostWriteback(next);
      if (wb.changed) {
        itemPatch = { ...(itemPatch || {}), repairCost: applyRepairCostDelta(linkedItem, wb.delta) };
        audit('repair.cost_to_inventory', 'inventory', linkedItem.id,
          { repairCost: linkedItem.repairCost || 0 },
          { repairCost: applyRepairCostDelta(linkedItem, wb.delta), fromRepair: next.repairNumber });
      }
      // Stamp the receipt even when the delta rounds to nothing, so the
      // ticket's record of what it contributed can't drift from reality.
      next = { ...next, inventoryRepairCostApplied: wb.applied };
    }
    if (itemPatch && linkedItem) saveItem(uid, 'inventory', { ...linkedItem, ...itemPatch });

    saveItem(uid, 'repairs', next);
    if (isNew) {
      logActivity(`${next.repairNumber} repair created`);
      // NAMES THE STORE IT WAS FILED AGAINST, following the clock-in path:
      // a wrong store is then traceable rather than arguable. Absent when
      // nothing was stamped, which is itself the fact worth recording.
      audit('repair.create', 'repair', next.id, undefined, {
        repairNumber: next.repairNumber, status: next.status, locationId: next.locationId,
      });
    } else {
      audit('repair.edit', 'repair', next.id);
      if (prev && prev.status !== next.status) {
        logActivity(`${next.repairNumber} → ${next.status.replace(/_/g, ' ')}`);
        audit('repair.status_change', 'repair', next.id, { status: prev.status }, { status: next.status });
        if (next.status === 'completed') audit('repair.completed', 'repair', next.id);
      }
      if (prev && prev.repairPrice !== next.repairPrice) audit('repair.price_change', 'repair', next.id, { repairPrice: prev.repairPrice }, { repairPrice: next.repairPrice });
      if (prev && (prev.customerName !== next.customerName || prev.customerPhone !== next.customerPhone)) audit('repair.customer_update', 'repair', next.id);
      // Auto-prompt (off by default, settings.reviews.autoPromptOnComplete) —
      // only on the actual transition INTO a terminal pickup state, never on
      // every subsequent edit to an already-completed ticket.
      if (prev.status !== next.status && (next.status === 'completed' || next.status === 'picked_up') && next.type === 'retail') {
        autoPromptReviewRequest(
          next.customerId ? customers.find(c => c.id === next.customerId) : undefined,
          { isWarrantyClaim: next.isWarrantyClaim },
        );
      }
    }
    return notice;
  };

  // Technician-scoped update: only the whitelisted work fields + status are
  // persisted, and each change is audited. Used by TechRepairsView. The actual
  // write goes through the techUpdateRepair Cloud Function, not a direct
  // Firestore write — firestore.rules no longer lets a technician set
  // completedAt/warrantyUntil directly (a technician could otherwise backdate
  // completion via dev tools to inflate their own turnaround stats, or set an
  // arbitrary warranty date), so that callable re-derives both server-side and
  // applies the same TECH_EDITABLE_FIELDS whitelist as applyTechEdit below.
  // `next` here is only a local, immediate view for the auto-inventory/audit
  // logic that follows — it never carries completedAt/warrantyUntil itself.
  const handleTechUpdateRepair = (stored: Repair, draft: Partial<Repair>) => {
    if (!uid || !allow('repairs.tech')) return;
    const next = applyTechEdit(stored, draft);
    // Every side effect below (the auto-inventory-ready flip, the activity log
    // line, and the audit trail) is applied ONLY after confirming the
    // techUpdateRepair Cloud Function call actually succeeded — never
    // optimistically. An audit entry (or any of these) must never exist for a
    // change that didn't actually happen.
    techUpdateRepair(stored.id, draft).then(() => {
      // The linked device goes back to what it was before the ticket once that
      // ticket is done (same rule/helper as handleSaveRepair above).
      const invItem = next.inventoryId ? dataRef.current.find(i => i.id === next.inventoryId) : undefined;
      let techItemPatch: Partial<InventoryItem> | undefined;
      if (!isRepairOpen(next) && isRepairOpen(stored) && invItem) {
        const restored = restoredDeviceStatus(invItem, next, repairsRef.current);
        if (restored && restored !== invItem.deviceStatus) techItemPatch = { deviceStatus: restored };
      }
      // A technician can move a ticket to picked_up or cancelled — both
      // terminal — so this path has to write the repair cost back too, or a
      // tech-completed refurb would keep reporting `repairCost: 0` and
      // overstate profit when the device sells. The callable derives the
      // receipt (`inventoryRepairCostApplied`) server-side from the ticket's
      // own parts, which a technician can't edit; the delta against it is
      // applied here, using the same helper the owner/manager path uses.
      if (invItem) {
        const wb = repairCostWriteback({ ...next, inventoryRepairCostApplied: stored.inventoryRepairCostApplied });
        if (wb.changed) {
          techItemPatch = { ...(techItemPatch || {}), repairCost: applyRepairCostDelta(invItem, wb.delta) };
          audit('repair.cost_to_inventory', 'inventory', invItem.id,
            { repairCost: invItem.repairCost || 0 },
            { repairCost: applyRepairCostDelta(invItem, wb.delta), fromRepair: next.repairNumber });
        }
      }
      // One write, so the status restore and the cost write-back can't clobber
      // each other — the same rule handleSaveRepair follows.
      if (invItem && techItemPatch) saveItem(uid, 'inventory', { ...invItem, ...techItemPatch });
      if (stored.status !== next.status) logActivity(`${next.repairNumber} → ${next.status.replace(/_/g, ' ')}`);
      for (const e of techUpdateAuditPlan(stored, next)) audit(e.action, 'repair', e.entityId, e.before, e.after);
    }).catch(e => {
      // The offline case is handled proactively in the UI (TechRepairsView
      // disables Save while offline) — this catch is the backstop for a
      // connection dropping mid-request. Only genuinely unexpected failures
      // are worth a crash report; "you tried this while offline" isn't one.
      if (!(e instanceof OfflineError)) captureError(e, { action: 'tech_update_repair' });
      // A technician's work log IS the record of the work done — losing it
      // silently means the notes are simply gone, so this is visible even for
      // the offline case the UI already tries to prevent.
      writeFailed('The repair update', e, 'Your notes and status change were not saved.');
    });
  };

  const handleDeleteRepair = (id: string) => {
    if (!uid || appUser?.role !== 'owner') return;
    const t = repairsRef.current.find(r => r.id === id);
    if (t) {
      // Deleting an open ticket must not leave its device stuck out of stock:
      // restore the status that ticket captured right now, instead of waiting
      // for the orphaned-flag filter to catch it later. Folded into the cleanup
      // write so the two never overwrite each other.
      const invItem = t.inventoryId ? dataRef.current.find(i => i.id === t.inventoryId) : undefined;
      const restored = invItem ? restoredDeviceStatus(invItem, t, repairsRef.current) : null;
      cleanupOrphanedAutoInventory(t, restored && restored !== invItem!.deviceStatus ? { deviceStatus: restored } : undefined);
    }
    audit('repair.delete', 'repair', id, t);
    deleteItem(uid, 'repairs', id);
  };

  const handleSaveBatch = (batch: RepairBatch, prev?: RepairBatch) => {
    if (!uid || !allow('repairs.manage')) return;
    const isNew = !repairBatchesRef.current.some(b => b.id === batch.id);
    const next: RepairBatch = { ...batch };
    if (next.companyName && !next.businessId) {
      const cust: Customer = { id: newId(), name: next.companyName, phone: next.phone || '', email: next.email, kind: 'wholesale', company: next.companyName, contactPerson: next.contactPerson };
      saveItem(uid, 'customers', cust);
      next.businessId = cust.id;
    }
    saveItem(uid, 'repairBatches', next);
    if (isNew) { logActivity(`${next.batchNumber} batch created`); audit('batch.create', 'repairBatch', next.id, undefined, { batchNumber: next.batchNumber }); }
    else {
      audit('batch.edit', 'repairBatch', next.id);
      if (prev && prev.status !== next.status) { logActivity(`${next.batchNumber} → ${next.status}`); audit('batch.status_change', 'repairBatch', next.id, { status: prev.status }, { status: next.status }); }
    }
  };

  const handleDeleteBatch = (id: string) => {
    if (!uid || appUser?.role !== 'owner') return;
    // Capture the batch before it's gone from live data — the audit log is the
    // only place its details will still exist afterward.
    const t = repairBatchesRef.current.find(b => b.id === id);
    audit('batch.delete', 'repairBatch', id, t);
    repairsRef.current.filter(r => r.batchId === id).forEach(r => { cleanupOrphanedAutoInventory(r); deleteItem(uid, 'repairs', r.id); });
    deleteItem(uid, 'repairBatches', id);
  };

  const handleRecordBatchPayment = (batch: RepairBatch, amount: number) => {
    if (!uid || !allow('repairs.manage') || !(amount > 0)) return;
    const next: RepairBatch = { ...batch, amountPaid: (batch.amountPaid || 0) + amount };
    saveItem(uid, 'repairBatches', next);
    audit('batch.payment', 'repairBatch', batch.id, { amountPaid: batch.amountPaid }, { amountPaid: next.amountPaid });
    logActivity(`${batch.batchNumber} payment $${amount.toFixed(2)}`);
  };

  const handleRepairPrintAudit = (entityType: string, id: string, docName: string) => {
    audit('invoice.printed', entityType, id, undefined, { doc: docName });
  };

  // Create-and-link a customer inline from a "Bought From" picker (Quick
  // Purchase / Add Item). Never blindly adds a second record for someone
  // already in the system: an existing phone/email match is reused and
  // enriched instead (domain/customers.ts's resolveCustomerForDraft, which
  // uses the same normalisers findDuplicateGroups flags duplicates with).
  // Returns the resolved customer synchronously so the form can link to it
  // immediately.
  const handleCreateCustomerInline = (draft: CustomerDraft): Customer | undefined => {
    if (!uid || !draft.name.trim()) return undefined;
    const result = resolveCustomerForDraft(customersRef.current, draft, newId());
    if (result.created) {
      saveItem(uid, 'customers', result.customer);
      audit('customer.create', 'customer', result.customer.id, undefined, result.customer);
      logActivity(`Customer ${result.customer.name} added`);
    } else {
      // Reused an existing record — persist only if the draft filled a gap.
      const before = customersRef.current.find(c => c.id === result.customer.id);
      if (before && JSON.stringify(before) !== JSON.stringify(result.customer)) {
        saveItem(uid, 'customers', result.customer);
        audit('customer.update', 'customer', result.customer.id, before, result.customer);
      }
    }
    return result.customer;
  };

  // BACKFILL: link historical purchases whose seller was recorded as text only
  // to a customer. Owner-only and always explicit — the list is previewed and
  // each name is chosen (domain/sellerLink.ts). Each item is written
  // independently so one failure never silently drops the rest.
  const handleLinkSeller = (items: InventoryItem[], customerId: string) => {
    if (!uid || !allow('inventory.edit')) return;
    const customer = customersRef.current.find(c => c.id === customerId);
    items.forEach(i => {
      const next: InventoryItem = {
        ...i,
        boughtFromCustomerId: customerId,
        ...(i.boughtFromPhone || !customer?.phone ? {} : { boughtFromPhone: customer.phone }),
      };
      saveItem(uid, collectionFor(next), next).catch(() => {});
    });
    audit('inventory.link_seller', 'customer', customerId, undefined, { linked: items.length });
  };

  // Customer profile edits (notes / tags / preferred contact / basic fields).
  const handleSaveCustomer = (customer: Customer, prev?: Customer) => {
    if (!uid) return;
    saveItem(uid, 'customers', customer);
    audit('customer.update', 'customer', customer.id, prev, customer);
  };

  // Merge duplicate customers: keep the primary, relink every linked record, and
  // delete the duplicate customer docs. (See domain/customers.planMerge.)
  const handleMergeCustomers = (plan: MergePlan) => {
    if (!uid || !(allow('sales.complete') || allow('repairs.manage'))) return;
    const pid = plan.customer.id;
    saveItem(uid, 'customers', plan.customer);
    plan.reassignSales.forEach(id => { const t = salesTransactions.find(x => x.id === id); if (t) saveItem(uid, 'salesTransactions', { ...t, customerId: pid, customerPhone: plan.customer.phone, customerEmail: plan.customer.email }); });
    plan.reassignRepairs.forEach(id => { const r = repairs.find(x => x.id === id); if (r) saveItem(uid, 'repairs', { ...r, customerId: pid, customerPhone: plan.customer.phone, customerEmail: plan.customer.email }); });
    plan.reassignBatches.forEach(id => { const b = repairBatches.find(x => x.id === id); if (b) saveItem(uid, 'repairBatches', { ...b, businessId: pid }); });
    // Capture the deleted duplicates' identifying fields before removal — once
    // deleted they're gone from live data, so the audit log is the only record.
    const removed = plan.removeIds.map(id => {
      const c = customers.find(x => x.id === id);
      return { id, name: c?.name, phone: c?.phone };
    });
    plan.removeIds.forEach(id => deleteItem(uid, 'customers', id));
    audit('customer.merge', 'customer', pid, { removed }, { keptId: pid, linked: plan.reassignSales.length + plan.reassignRepairs.length + plan.reassignBatches.length });
  };

  // ---- CUSTOM PC BUILDS ----------------------------------------------------
  // 'builds.manage' — the section's OWN permission, held by every human role
  // INCLUDING technicians, who are usually the people actually building the
  // machines. It deliberately does not piggy-back on 'inventory.add', which
  // technicians do not hold: gating builds behind it locked out exactly the
  // staff the feature is for. Only an owner may delete a build.
  const handleSaveBuild = async (build: PcBuild, prev?: PcBuild) => {
    if (!uid || !allow('builds.manage')) return;
    let next: PcBuild = { ...build, updatedAt: Date.now() };
    // WHO SHARED IT, from the authenticated user — never from the component.
    if (next.shareToken && next.shareToken !== prev?.shareToken) {
      next = { ...next, shareCreatedBy: appUser.id };
    }
    try {
      await saveItemSettled(uid, 'pcBuilds', next);
    } catch (e) {
      writeFailed('The PC build', e, 'Your change was not saved.');
      return;
    }
    if (!prev) {
      audit('build.create', 'pcBuild', next.id, undefined, { name: next.name, kind: next.kind });
      logActivity(`Started PC build "${next.name}"`);
    } else if (prev.shareToken !== next.shareToken) {
      // THE PUBLIC LINK CHANGED. Audited on both edges: minting one puts a
      // build on the open internet, and clearing or regenerating one takes a
      // live Marketplace listing down. The TOKEN ITSELF is never written to
      // the audit log — an audit entry is not a place to keep a credential,
      // and this one grants access to the page.
      const action = !next.shareToken ? 'build.share_stop'
        : prev.shareToken ? 'build.share_regenerate' : 'build.share_start';
      audit(action, 'pcBuild', next.id, undefined, { name: next.name, at: next.shareCreatedAt });
      logActivity(
        action === 'build.share_stop' ? `Stopped sharing PC build "${next.name}"`
          : action === 'build.share_regenerate' ? `New share link for PC build "${next.name}" — the old one no longer works`
            : `Shared PC build "${next.name}" with a public link`,
      );
    } else if (prev.status !== next.status) {
      // Every status change is audited with both ends of the move, so a
      // backwards step is visible afterwards and not only at the confirm.
      audit('build.status', 'pcBuild', next.id, { status: prev.status }, { status: next.status });
      logActivity(`PC build "${next.name}" → ${BUILD_STATUS_LABEL[next.status]}`);
    } else {
      audit('build.update', 'pcBuild', next.id, prev, next);
    }
  };

  const handleDeleteBuild = (id: string) => {
    if (!uid || appUser?.role !== 'owner') return;
    const before = pcBuilds.find(b => b.id === id);
    deleteItem(uid, 'pcBuilds', id).catch(() =>
      writeFailed('The PC build deletion', 'The build is still there.'));
    audit('build.delete', 'pcBuild', id, before, undefined);
  };

  /**
   * The build becomes an ordinary inventory device.
   *
   * The SKU is allocated HERE — at the moment the machine exists — not when the
   * build was started, so a build that never finishes never burns a number.
   * Allocation is atomic and refuses offline (handleGenerateSku), so this can
   * throw; the caller shows the message rather than creating a device with a
   * blank SKU.
   */
  const handleFinishBuild = async (build: PcBuild, itemName: string): Promise<string | undefined> => {
    // 'builds.manage', not 'inventory.add'. This creates an inventory device,
    // but ONLY the one this build became — firestore.rules authorises a
    // technician for exactly that device (it must carry a pcBuildId and be
    // unsold) and for nothing else in inventory.
    if (!uid || !allow('builds.manage')) return undefined;
    if (build.inventoryId) return build.inventoryId; // already finished — never a second device
    const sku = await handleGenerateSku('device', 'Desktop PC');
    const item = buildToInventoryItem({ build, sku, itemId: newId(), today: todayISO(), itemName });
    // A customer's machine is NOT stock: it is spoken for from the moment it
    // exists, so it is created reserved and never appears in the sellable list.
    // A NINTH CREATION PATH, and one nothing else funnels through: finishing
    // a build mints a device of its own. The machine was assembled at the
    // bench this terminal is standing at, so that is its store. NOTE this
    // stamps the INVENTORY ITEM, not the PcBuild — `PcBuild` has no
    // locationId at all and giving it one is a schema change of its own.
    const device: InventoryItem = stampStore(build.kind === 'customer'
      ? { ...item, deviceStatus: 'reserved', customerName: build.customerName || '', customerPhone: build.customerPhone || '' }
      : item, activeLocationId);
    // Offline-aware: queued counts as landed (the cache holds it), anything
    // else rejects so the build is never marked finished against a device
    // that does not exist.
    try {
      await saveItemSettled(uid, 'inventory', device);
    } catch (e) {
      writeFailed('The finished PC', e, 'The device was not added to inventory.');
      throw e;
    }
    await handleSaveBuild({ ...build, inventoryId: device.id, sku, finishedAt: Date.now() }, build);
    audit('build.finish', 'pcBuild', build.id, undefined, { inventoryId: device.id, sku, cost: device.purchaseCost });
    logActivity(`PC build "${build.name}" finished as ${sku}`);
    return device.id;
  };

  /**
   * Take a deposit on a customer order.
   *
   * There is no bespoke deposit path: the reserved device goes into the cart
   * and the ordinary layaway flow does the rest (deposit, balance, completion,
   * and — through the existing refund flow — a cancellation).
   */
  /**
   * Start a new build from an existing one's recipe.
   *
   * The COPY is made in the view (it needs fresh ids); this writes it and
   * records where it came from. Audited as a create with the source id on it,
   * so a build full of copied costs can be traced back to the receipts they
   * were estimated from.
   */
  const handleDuplicateBuild = async (source: PcBuild, copy: PcBuild) => {
    if (!uid || !allow('builds.manage')) return;
    try {
      await saveItemSettled(uid, 'pcBuilds', copy);
    } catch (e) {
      writeFailed('The duplicated build', e, 'Nothing was created.');
      return;
    }
    audit('build.create', 'pcBuild', copy.id, undefined, {
      name: copy.name, kind: copy.kind, duplicatedFrom: source.id, parts: copy.parts.length,
    });
    logActivity(`Duplicated PC build "${source.name}" as "${copy.name}"`);
  };

  const handleTakeDeposit = async (build: PcBuild) => {
    if (!allow('sales.complete')) return;
    const id = build.inventoryId || await handleFinishBuild(build, build.name);
    if (!id) return;
    if (build.customerId || build.customerName) {
      setPrefillCustomer({ id: build.customerId || '', name: build.customerName || '', phone: build.customerPhone || '', kind: 'retail' } as Customer);
    }
    setPrefillInventoryId(id);
    navigate('pos');
  };

  // Send a built batch of inventory devices to Quick Sale as cart lines.
  // Which ids are eligible was decided in Inventory (domain/sellBatch.ts);
  // this only carries them across and switches view.
  const sellInventorySelection = (ids: string[]) => {
    if (!allow('sales.complete') || ids.length === 0) return;
    setPrefillInventoryIds(ids);
    navigate('pos');
  };

  /* --- WHOLESALE OFFERS (domain/offers.ts) ------------------------------- */
  //
  // SAVE AND DELETE ARE ORDINARY COLLECTION WRITES. There is no bespoke offer
  // write path, and there is nothing for one to do: an offer holds no money,
  // so it never needs to touch inventory, the drawer or salesTransactions.
  const handleSaveOffer = (offer: Offer) => {
    if (uid && allow('sales.complete')) saveItem(uid, 'offers', offer);
  };
  /**
   * RECORD THAT CASH WAS PHYSICALLY CARRIED BETWEEN THE STORES.
   *
   * The POSITION is derived from the settlements (domain/interStore.ts) and is
   * never stored. This is the opposite — an event nothing can recompute, and
   * the only thing that clears a position.
   *
   * EXPLICIT AND AUDITED, never automatic, and it TOUCHES NO DRAWER. Both
   * tills already count correctly; what was wrong is which one the notes were
   * in, and that is fixed by a person with an envelope, not by this function.
   * Owner only, matching firestore.rules.
   */
  const handleRecordInterStoreTransfer = async (t: Omit<InterStoreTransfer, 'id'>) => {
    if (!uid || appUser?.role !== 'owner') return;
    const record: InterStoreTransfer = {
      ...t, id: newId(),
      recordedBy: appUser.id, recordedByEmail: appUser.email, recordedAt: Date.now(),
    };
    await saveItem(uid, 'interStoreTransfers', record);
    audit('interStore.transfer', 'interStoreTransfer', record.id, undefined, record);
  };
  const handleDeleteOffer = (id: string) => {
    if (uid && appUser?.role === 'owner') void deleteItem(uid, 'offers', id);
  };
  /**
   * SELL PART OF AN OFFER — and note what this function does NOT do.
   *
   * It writes no sale. It stamps the offer's lines with "these went to the
   * till" (domain/offers.ts's markSentToSale: a timestamp, no price, no sold
   * flag) and hands the ids to the SAME Quick Sale seed the Inventory bulk
   * action uses. The ordinary checkout then writes the salesTransaction, the
   * sold rows, the drawer entry and the profit, exactly as it does for a
   * walk-in — which is the only way the money reaches the P&L, the dashboard
   * and the daily close.
   *
   * `initialOfferId` travels with it so the out-on-offer warning at the till
   * does not fire on the very offer that sent the devices there.
   */
  const sellOfferLines = (offerId: string, itemIds: string[]) => {
    if (!allow('sales.complete') || itemIds.length === 0) return;
    const offer = offers.find(o => o.id === offerId);
    if (offer) handleSaveOffer(markSentToSale(offer, itemIds, Date.now()));
    setPrefillInventoryIds(itemIds);
    setPrefillOfferId(offerId);
    navigate('pos');
  };

  // Quick actions from a customer profile: seed the target view with the customer.
  const startSaleFor = (c: Customer) => { setPrefillCustomer(c); navigate('pos'); };
  const createRepairFor = (c: Customer) => { setPrefillCustomer(c); navigate('repairs'); };
  // Check out a retail repair through Quick Sale: hand the repair to the POS view,
  // which pre-seeds the cart with its service line + customer.
  const checkoutRepairViaSale = (r: Repair) => { setPrefillRepairSale(r); navigate('pos'); };

  // Start an internal repair ticket for a shop-owned device, prefilled from the
  // inventory row and linked via inventoryId. Cost/price is NOT synced back to
  // the item — the link is for visibility only; the owner sets the item's repair
  // cost manually later after reviewing the technician's notes.
  const handleCreateInternalRepair = (item: InventoryItem) => {
    if (!allow('repairs.manage')) return;
    const repair: Repair = {
      id: newId(), repairNumber: '', type: 'internal', inventoryId: item.id,
      createdAt: Date.now(), date: todayISO(),
      deviceType: item.deviceType, brand: item.brand || '', model: item.model || item.item || '',
      storage: item.storage, color: item.color, imei: item.imei || '',
      issue: '', repairPrice: 0, status: 'received',
    };
    setPrefillRepair(repair);
    navigate('repairs');
  };
  // Open an existing repair ticket in the Repairs view (e.g. the one linked to a device).
  const handleOpenRepair = (repairId: string) => { setFocusRepairId(repairId); navigate('repairs'); };

  const handleStartAdd = () => {
    setEditingItem(undefined);
    setView('entry');
  };

  if (isLoadingAuth) {
    return <LoadingScreen message="Loading…" />;
  }

  // --- RENDER LOCK SCREEN IF LOCKED ---
  if (!user) {
    return (
      <AuthScreen
        onAuthenticate={handleAuthenticate}
        error={authError}
      />
    );
  }

  // --- FIRESTORE CONNECTION STATES ---
  if (dbError) {
    return <DbErrorScreen heading={dbErrorHeading(dbError.kind)} message={dbError.message} onRetry={reconnect} onSignOut={handleLock} />;
  }
  if (roleLoading || dbLoading || !appUser) {
    return roleLoading || !appUser
      ? <LoadingScreen message="Signing you in…" />
      : <LoadingSkeleton message="Loading your inventory…" />;
  }

  // --- AUTO-LOCK: nothing else renders while locked (app-wide, every role) ---
  // Not an overlay hiding content behind it — an early return, so there is
  // nothing in the DOM to inspect/bypass. Browser back only changes `view`
  // state underneath, which this replaces outright regardless of its value.
  if (appLocked) {
    // On a register the lock screen is a HANDOVER point, so it offers the
    // switch. Everywhere else it is unchanged — there is nobody to hand over
    // to on somebody's own laptop.
    if (switching) {
      return (
        <SwitchUserScreen
          me={appUser}
          users={workspaceUsers}
          onSwitch={handleSwitchUser}
          onCancel={() => setSwitching(false)}
          blockingWork={switchBlockedBy()}
        />
      );
    }
    return (
      <LockScreen
        me={appUser}
        onUnlockWithPin={handleUnlockWithPin}
        onUnlockWithPassword={handleUnlockWithPassword}
        onSignOut={handleLock}
        onSwitchUser={switchingAvailable(deviceMode) ? () => setSwitching(true) : undefined}
      />
    );
  }

  // --- KIOSK: the punch screen and NOTHING ELSE ---------------------------
  //
  // An early return, exactly like the auto-lock branch above: the dashboard,
  // nav, global search and settings are not hidden behind a flag, they are
  // never mounted. Browser back only changes `view` state underneath, which
  // this replaces outright whatever its value. The only way out is Sign out,
  // which requires the full email and password.
  //
  // Placed ABOVE the technician branch so role ordering can never accidentally
  // fall through to a richer screen.
  if (appUser.role === 'kiosk') {
    return (
      <ErrorBoundary variant="route" label="Time clock kiosk" onCrash={handleCrash} userEmail={appUser?.email}>
        <KioskPunchView
          staff={kioskStaff}
          entries={timeEntries}
          paidBreakRule={paidBreakRule}
          shopName={settings.general.storeName}
          store={kioskStore}
          onClockIn={handleKioskClockIn}
          onClockOut={handleKioskClockOut}
          onStartBreak={handleKioskStartBreak}
          onEndBreak={handleKioskEndBreak}
          onSignOut={handleLock}
        />
      </ErrorBoundary>
    );
  }

  // --- Technician: simplified two-screen experience (same workspace) ---
  //
  // My Repairs (default, unchanged) and PC Builds. No general navigation: the
  // header renders ONE button that swaps between them, and `goTech` below is
  // the only way to move, clamping anything that is not 'pcbuilds' back to the
  // repairs screen. A technician cannot reach Inventory, Reports, Customers,
  // Settings or any other view by any route — there is no route.
  if (appUser.role === 'technician') {
    const canBuild = allow('builds.manage');
    // domain/techShell.ts is the ONLY way to move between the two screens, and
    // it is a whitelist: anything that is not the builds screen lands on
    // repairs. The header's brand button also routes through it.
    const goTech = (v: ViewState) => setTechView(techScreenFor(v, canBuild, storeBuildsPcs));
    // Applied on render too, so revoking the permission — OR MOVING TO A
    // STORE THAT DOES NOT BUILD PCs (stage 9) — while the builds screen is
    // open falls back to repairs rather than leaving it up. A technician's
    // shell has two screens and no navigation, so there is nowhere else to
    // send them and no message to show: falling back IS the answer here.
    const techScreen = techScreenFor(techView, canBuild, storeBuildsPcs);
    return (
      <div className="min-h-screen bg-slate-50/50 dark:bg-slate-950 pb-10 flex flex-col transition-colors duration-200">
        <AppHeader
          isTech
          view={techScreen}
          onNavigate={goTech}
          allow={allow}
          pcBuildsEnabled={storeBuildsPcs}
          userEmail={appUser.email}
          userRole={appUser.role}
          darkMode={darkMode}
          onToggleTheme={() => setDarkMode(!darkMode)}
          onToggleAiSidebar={() => {}}
          onOpenFinder={() => {}}
          onOpenSettings={() => {}}
          onOpenBulk={() => {}}
          onStartAdd={() => {}}
          onLock={handleLock}
          onManualLock={handleManualLock}
        isRegister={switchingAvailable(deviceMode)}
        onSwitchUser={switchingAvailable(deviceMode) ? () => { setSwitching(true); setAppLocked(true); } : undefined}
        />
        <main className="mx-auto px-4 sm:px-6 lg:px-8 py-8 flex-1 w-full max-w-6xl">
          {techScreen === 'repairs' ? (
            <ErrorBoundary variant="route" label="Repairs" onCrash={handleCrash} userEmail={appUser?.email}>
            <TechRepairsView
              repairs={repairs}
              batches={repairBatches}
              auditLogs={auditLogs}
              onTechUpdate={handleTechUpdateRepair}
              onPrintAudit={handleRepairPrintAudit}
            />
            </ErrorBoundary>
          ) : (
            <ErrorBoundary variant="route" label="PC Builds" onCrash={handleCrash} userEmail={appUser?.email}>
            <Suspense fallback={<LoadingSkeleton message="Loading PC Builds…" />}>
            {/*
              * THE SAME PcBuildsView the rest of the shop uses — not a reduced
              * copy. A technician gets the whole feature: create, parts with
              * costs, the PCPartPicker look-up, retail price with its source
              * and date, labour, status, price, both printed pieces, and
              * finishing a shelf build into inventory.
              *
              * The handlers a technician has no permission for are simply not
              * passed, so the actions do not exist for them rather than
              * failing on click:
              *   onDelete          owner only
              *   onTakeDeposit     needs sales.complete
              *   onCreateCustomer  customers are isStaffOf-write in the rules
              *   onOpenInventoryItem  would navigate to a view they cannot reach
              */}
            {/*
              * NO COST PROP. Costs on a build are visible and editable to
              * anyone who can open one, and this view renders only behind
              * allow('builds.manage') — so "can open a build" and "can see its
              * costs" are the same question and there is nothing to pass.
              *
              * This is scoped to builds ONLY. Inventory costs, Reports, the
              * Sales Ledger, the Money Trail, dashboard profit and the
              * per-user Financials toggle all keep reports.profit.detailed.
              */}
            <PcBuildsView
              builds={pcBuilds}
              // UNSCOPED, judged and left that way (stage 6). A build's parts come
              // from whatever the company owns: a tech sourcing a GPU from the other
              // shop is the normal case, not an error, and the build then names the
              // device it becomes. Scoping this would hide parts that exist.
              inventory={data}
              customers={customers}
              currentUserId={appUser.id}
              currentUserEmail={appUser.email}
              labourRate={settings.operations.buildLabourRate ?? 15}
              warrantyDays={settings.operations.deviceWarrantyDays ?? 90}
              // Photographing the finished machine happens on the build, but
              // the photos belong to the DEVICE the build became — one picture
              // then serves the spec sheet, the share link and the kiosk alike.
              workspaceId={workspaceId}
              onSaveDevice={allow('inventory.edit') ? handleSaveItem : undefined}
              // Read-only, and only to work out what has been collected against
              // a customer order — see domain/pcBuild.ts's depositOnBuild.
              sales={salesTransactions}
              onDuplicate={handleDuplicateBuild}
              // The shop's reviewed per-GPU frame-rate table (Settings → PC
              // Builds). A build whose card is not in it shows no figures.
              gpuTable={settings.operations.gpuPerformance}
              onSave={handleSaveBuild}
              onFinishBuild={handleFinishBuild}
              unavailableNotice={refusedCollections.includes('pcBuilds') ? sectionUnavailableNotice('PC Builds') : undefined}
            />
            </Suspense>
            </ErrorBoundary>
          )}
        </main>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-50/50 dark:bg-slate-950 pb-20 flex flex-col transition-colors duration-200 relative">
      {/* Header */}
      <AppHeader
        view={view}
        onNavigate={navigate}
        allow={allow}
        pcBuildsEnabled={storeBuildsPcs}
        storeSlot={<StorePicker active={activeLocation} permitted={permittedStores} onPick={setActiveLocationId} />}
        pageTitle={PAGE_TITLES[view]}
        onOpenDrawer={() => setDrawerOpen(true)}
        userEmail={appUser.email}
        userRole={appUser.role}
        darkMode={darkMode}
        onToggleTheme={() => setDarkMode(!darkMode)}
        onToggleAiSidebar={() => setIsAiSidebarOpen(!isAiSidebarOpen)}
        onOpenFinder={() => setShowFinder(true)}
        onOpenSettings={() => navigate('settings')}
        onOpenBulk={() => setShowBulkModal(true)}
        onStartAdd={handleStartAdd}
        onLock={handleLock}
        onManualLock={handleManualLock}
        isRegister={switchingAvailable(deviceMode)}
        onSwitchUser={switchingAvailable(deviceMode) ? () => { setSwitching(true); setAppLocked(true); } : undefined}
        activity={activityLog}
        alerts={alerts}
        notifSeenTs={appUser.notifSeenTs ?? 0}
        onMarkNotificationsSeen={handleMarkNotificationsSeen}
        showNotes={canSeeAnyNote}
      />

      {/* Mobile slide-out nav (all destinations + actions) */}
      <MobileDrawer
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        view={view}
        onNavigate={navigate}
        allow={allow}
        userRole={appUser.role}
        userEmail={appUser.email}
        darkMode={darkMode}
        onToggleTheme={() => setDarkMode(!darkMode)}
        onOpenFinder={() => setShowFinder(true)}
        onOpenSettings={() => navigate('settings')}
        onOpenBulk={() => setShowBulkModal(true)}
        onLock={handleLock}
        onManualLock={handleManualLock}
        isRegister={switchingAvailable(deviceMode)}
        onSwitchUser={switchingAvailable(deviceMode) ? () => { setSwitching(true); setAppLocked(true); } : undefined}
        showNotes={canSeeAnyNote}
      />

      {/* Mobile bottom navigation (top 5 destinations) */}
      <MobileNav view={view} onNavigate={navigate} allow={allow} onOpenMore={() => setDrawerOpen(true)} />

      {/* Floating calculator button — persistent on every page. Sits above the
          mobile bottom nav (bottom-0), and is hidden only on the mobile Quick
          Sale screen, whose own fixed action bar would otherwise clash with it. */}
      {!(isMobile && view === 'pos') && !showCalculator && (
        <button
          onClick={() => setShowCalculator(true)}
          aria-label="Open calculator" title="Calculator"
          className="fixed right-4 bottom-20 md:right-6 md:bottom-6 z-40 w-14 h-14 rounded-full bg-indigo-600 hover:bg-indigo-700 text-white shadow-lg shadow-indigo-600/30 flex items-center justify-center transition-transform hover:scale-105 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400"
        >
          <Calculator className="w-6 h-6" />
        </button>
      )}

      {/* Main Content */}
      {/* Inventory, the AI chat and Notes are working surfaces (wide tables, a
          three-column editor) that earn the full window; every other view keeps
          the readable constrained width. */}
      <main className={`mx-auto px-3 sm:px-6 lg:px-8 py-6 sm:py-8 flex-1 w-full flex flex-col ${view === 'grid' || view === 'ai' || view === 'notes' ? 'max-w-[98%]' : 'max-w-7xl'}`}>
        <div className="animate-fadeIn flex-1 flex flex-col">
          {/* Keyed by `view` so navigating away from a crashed screen mounts
              a fresh boundary automatically — otherwise a tripped React error
              boundary stays tripped forever, and a Reports crash would keep
              blanking Quick Sale (or any other view) too, the next time the
              user navigated there. */}
          <ErrorBoundary key={view} variant="route" label={PAGE_TITLES[view]} onCrash={handleCrash} userEmail={appUser?.email}>
          <Suspense fallback={<ViewLoader />}>
          {/* The `settlements` prop below carries device-buyer fee income into
              the period cards' PROFIT (never revenue — domain/dashboardPeriods
              .ts). It is gated on reports.profit.summary, the same permission
              that governs the P&L's fee-income line (see tabAllowed in
              components/ReportsView.tsx), and NOT a new one. It is also passed
              only once the deferred subscription has actually delivered:
              before that it is undefined rather than [], so the cards state
              that fee income is still missing instead of quietly showing a
              profit figure that is short by it. */}
          {view === 'dashboard' && (
            allow('reports.view')
              ? <Dashboard data={data} salesTransactions={salesTransactions} activity={activityLog} repairs={repairs} repairBatches={repairBatches} canViewProfit={allow('reports.profit.summary')} onViewAnalytics={() => navigate('analytics')} onViewRepairs={allow('repairs.manage') ? () => navigate('repairs') : undefined} booksStartDate={settings.operations.booksStartDate}
                  cashReconciliations={allow('cash.reconcile') ? cashReconciliations : undefined}
                  drawerStoreName={locations.length > 1 ? (r => locationName(locations, drawerLocationId(r, defaultLocationId))) : undefined}
                  transfers={transfers}
                  onViewInventoryTransfers={() => goInventory('intransit')}
                  onViewCash={allow('cash.reconcile') ? () => navigate('reports') : undefined}
                  onViewLayaways={allow('cash.reconcile') ? () => navigate('layaways') : undefined}
                  payrollDue={allow('payroll.manage') ? dashboardPayrollDue : undefined}
                  onViewPayroll={allow('payroll.manage') ? () => navigate('timeclock') : undefined}
                  settlements={allow('reports.profit.summary') && settlementsLoaded ? settlements : undefined}
                  dropOffs={dropOffs}
                  onScanReceipt={allow('expenses.add') ? () => navigate('receipts') : undefined}
                  locations={locations} scope={reportScope} scopeChoices={scopeChoices} onChangeScope={setReportScope} />
              : <div className="text-center text-slate-400 py-20">You don't have access to reports.</div>
          )}
          {view === 'layaways' && allow('sales.complete') && (
            <LayawaysView
              salesTransactions={salesTransactions}
              customers={customers}
              staleThresholdDays={settings.operations.staleLayawayDays}
              onBack={() => navigate('dashboard')}
              onOpenCustomer={(customerId) => { setFocusCustomerId(customerId); navigate('customers'); }}
              onCollectBalance={handleCollectBalance}
            />
          )}
          {view === 'analytics' && (
            (appUser.role === 'owner' || appUser.role === 'manager') && allow('reports.profit.detailed')
              ? <OwnerAnalytics salesTransactions={salesTransactions} repairs={repairs} inventory={data} customers={customers} auditLogs={auditLogs} activity={activityLog} settlements={settlements} dropOffs={dropOffs} booksStartDate={settings.operations.booksStartDate} darkMode={darkMode}
                  locations={locations} scope={reportScope} scopeChoices={scopeChoices} onChangeScope={setReportScope} />
              : <div className="text-center text-slate-400 py-20">Owner analytics are restricted to owners (and managers granted financial access).</div>
          )}
          {view === 'reports' && (
            // Entry only requires SOME reason to be here (close the drawer, or
            // see profit) — the profit-bearing tabs (P&L, Year-End, Daily
            // History, Sales Tax, Settlements) are gated a second time INSIDE
            // ReportsView via canViewProfit, so an employee who only holds
            // cash.reconcile lands on a Reports screen with just the Cash
            // Reconciliation (and, if granted, Expenses) tab — never a coarse
            // permission standing in as a proxy for profit visibility.
            (allow('cash.reconcile') || allow('reports.profit.summary'))
              ? <ReportsView salesTransactions={salesTransactions} cashReconciliations={cashReconciliations} storeDrawers={storeDrawers} storeLabel={storeLabel} cashSalesFor={storeCashSalesFor} inventory={data} payPeriods={payPeriods} staffBonuses={visibleBonuses(staffBonuses, { id: appUser?.id || '', canViewPayroll: allow('payroll.manage') })} settlements={settlements} dropOffs={dropOffs} interStoreTransfers={interStoreTransfers}
                  onRecordInterStoreTransfer={appUser?.role === 'owner' ? handleRecordInterStoreTransfer : undefined}
                  deviceBuyers={deviceBuyers} onSaveReconciliation={handleSaveReconciliation} booksStartDate={settings.operations.booksStartDate} paidBreakRule={paidBreakRule} defaultOpeningFloat={settings.operations.openingFloatDefault}
                  repairs={repairs} customers={customers} auditLogs={auditLogs} activity={activityLog} timeEntries={timeEntries} users={workspaceUsers}
                  expenses={expenses} expenseCategories={settings.expenses.categories}
                  canAddExpense={allow('expenses.add')} canViewAllExpenses={allow('expenses.viewAll')}
                  currentUserId={appUser?.id || ''} recurringExpenses={recurringExpenses}
                  canReconcile={allow('cash.reconcile')} canViewProfit={allow('reports.profit.summary')}
                  canViewDetailedProfit={allow('reports.profit.detailed')}
                  onSaveExpense={handleSaveExpense} onDeleteExpense={handleDeleteExpense}
                  onSaveRecurringExpense={handleSaveRecurringExpense} onDeleteRecurringExpense={handleDeleteRecurringExpense}
                  onGenerateRecurringExpense={handleGenerateRecurringExpense} onSkipRecurringPeriod={handleSkipRecurringPeriod}
                  locations={locations} reportScope={reportScope} scopeChoices={scopeChoices} onChangeScope={setReportScope}
                  onRetagExpense={allow('expenses.viewAll') ? handleRetagExpense : undefined} />
              : <div className="text-center text-slate-400 py-20">Reports are restricted to owners and managers.</div>
          )}
          {view === 'customers' && allow('reports.view') && (
            // THE CUSTOMER BASE IS SHARED, AND THAT IS THE OWNER'S OWN
            // EXCEPTION TO "separate everything for Mississauga" (stage 8).
            //
            // One person who buys at Brampton and gets a repair at
            // Mississauga is ONE customer, not two. Scoping this screen
            // would split their history in half, hide a device they are
            // holding, and let the same person be entered twice — the
            // duplicate-row failure stage 6 spent a whole PR avoiding, with
            // a human being instead of a handset.
            //
            // So this stays company-wide DELIBERATELY. Please do not "fix"
            // it to match Repairs and Drop-offs.
            <CustomersView
              onCreateCustomer={allow('inventory.edit') ? handleCreateCustomerInline : undefined}
              onLinkSeller={allow('inventory.edit') ? handleLinkSeller : undefined}
              customers={customers}
              salesTransactions={salesTransactions}
              repairs={repairs}
              batches={repairBatches}
              // UNSCOPED. A repair ticket already carries its own store and
              // domain/storeScope.ts has scopeRepairs for the reports; this list is
              // the device lookup behind a ticket, which must resolve wherever the
              // handset is. Out of scope for this change either way.
              inventory={data}
              auditLogs={auditLogs}
              canViewProfit={allow('reports.profit.detailed')}
              canEdit={allow('sales.complete') || allow('repairs.manage')}
              initialCustomerId={focusCustomerId}
              onConsumeInitial={() => setFocusCustomerId(undefined)}
              onSaveCustomer={handleSaveCustomer}
              onMergeCustomers={handleMergeCustomers}
              onStartSale={allow('sales.complete') ? startSaleFor : undefined}
              onCreateRepair={allow('repairs.manage') ? createRepairFor : undefined}
              onVoidSale={allow('sales.void') ? handleVoidSale : undefined}
              canVoidSale={(tx) => allow('sales.void') && canVoidSale(tx, todayISO(), settings.operations.voidWindowDays)}
              onReturnSale={allow('sales.return') ? handleReturnSale : undefined}
              canReturnSale={(tx) => allow('sales.return') && canReturnSale(tx, todayISO(), settings.operations.voidWindowDays)}
              onCollectBalance={allow('sales.complete') ? handleCollectBalance : undefined}
              defaultRestockingFeePercent={settings.operations.returnRestockingFeePercent}
              notes={notes}
              noteRole={appUser?.role}
              onOpenNote={openNote}
              onRequestReview={settings.reviews.reviewLink ? (c: Customer) => openReviewRequest(c, {}) : undefined}
            />
          )}
          {view === 'repairs' && allow('repairs.manage') && (
            <RepairsView
              repairs={repairs}
              batches={repairBatches}
              // WHOSE BENCH (stage 8). The full company list goes in; the
              // screen scopes the TICKETS and leaves the batch list and
              // every batch money figure company-wide — see its own comment.
              locations={locations}
              activeLocationId={activeLocationId}
              customers={customers}
              onCreateCustomer={allow('repairs.manage') ? handleCreateCustomerInline : undefined}
              auditLogs={auditLogs}
              canDelete={appUser.role === 'owner'}
              userId={appUser.id}
              booksStartDate={settings.operations.booksStartDate}
              initialCustomer={prefillCustomer}
              initialRepairId={focusRepairId}
              initialNewRepair={prefillRepair}
              onConsumeInitial={() => { setPrefillCustomer(undefined); setFocusRepairId(undefined); setPrefillRepair(undefined); }}
              onGenerateRepairNumber={handleGenRepairNumber}
              onGenerateBatchNumber={handleGenBatchNumber}
              onSaveRepair={handleSaveRepair}
              onCheckoutViaSale={allow('sales.complete') ? checkoutRepairViaSale : undefined}
              onDeleteRepair={handleDeleteRepair}
              onSaveBatch={handleSaveBatch}
              onDeleteBatch={handleDeleteBatch}
              onRecordPayment={handleRecordBatchPayment}
              onPrintAudit={handleRepairPrintAudit}
              sales={salesTransactions}
              // UNSCOPED. A customer's history is the COMPANY's relationship with
              // them — scoping it would hide a device they actually bought and have
              // in their hand. Nothing here is a stock figure.
              inventory={data}
              // THE WARRANTY LOOKUP, AND IT STAYS COMPANY-WIDE (stage 9).
              //
              // `builds` reaches WarrantyLookupPanel only so the serial of a
              // PART inside a custom PC finds the machine it was built into.
              // "Is this still covered?" is a question a customer asks at
              // whichever counter they walk into, and a Brampton-built PC
              // carried to Mississauga is the ordinary case — answering
              // "no such machine" there would be wrong, not private.
              //
              // Turning PC builds off at a store hides the FEATURE, not the
              // history of what was built: the same rule as closing a store.
              builds={pcBuilds}
              canViewCost={allow('reports.profit.detailed')}
              // The counter kiosk's repair price list, shown to STAFF too
              // (Retail Tickets → Price list) so whoever is quoting somebody
              // at the counter reads the same numbers the customer can see on
              // the tablet — Settings → Counter Kiosk is the one place it is
              // edited.
              repairPrices={settings.operations.repairPrices}
              repairWarrantyDays={settings.operations.repairWarrantyDays}
              users={workspaceUsers}
              canViewPerformance={allow('repairs.performance')}
              notes={notes}
              noteRole={appUser?.role}
              onOpenNote={openNote}
              onRequestReview={settings.reviews.reviewLink ? (r: Repair) => openReviewRequest(
                r.customerId ? customers.find(c => c.id === r.customerId) : undefined,
                { isWarrantyClaim: r.isWarrantyClaim, isCancelled: r.status === 'cancelled' },
              ) : undefined}
            />
          )}
          {/* THE ARCHIVE. Gated on 'expenses.add' — the same tier that may
              file an expense, so a receipt is never more reachable than the
              expense it would become (domain/receipt.ts's canUseReceipts).
              Employees, technicians and the kiosk hold no expense permission
              at all and never see it. */}
          {view === 'receipts' && (
            allow('expenses.add')
              ? <ReceiptsView
                  me={appUser}
                  receipts={receipts}
                  queue={receiptCapture.queue}
                  categories={settings.expenses.categories}
                  expenses={expenses}
                  canDelete={canDeleteReceipt(allow)}
                  isOffline={connection === 'offline'}
                  onScan={files => { void receiptCapture.scan(files); }}
                  onAddPages={(id, files) => { void receiptCapture.addPages(id, files); }}
                  onEditFields={handleReceiptEdit}
                  // THE ONLY expense-creating callback wired into this screen.
                  onCreateExpense={(r, draft) => { void handleCreateExpenseFromReceipt(r, draft); }}
                  onMarkNotExpense={handleMarkNotExpense}
                  onReopen={handleReopenReceipt}
                  onDelete={r => { void handleDeleteReceipt(r); }}
                  onRetryQueued={() => { void receiptCapture.retry(); }}
                  onOpenExpenses={() => navigate('reports')}
                />
              : <div className="text-center text-slate-400 py-20">You don't have access to receipts.</div>
          )}
          {view === 'offers' && (
            allow('sales.complete')
              ? (
                <OffersView
                  offers={offers}
                  // UNSCOPED, deliberately. A wholesale lot is legitimately built from
                  // both shops' stock — that is most of what a lot IS — and the offer
                  // already moves the devices through a transfer when it closes.
                  inventory={data}
                  canViewCost={allow('reports.profit.detailed')}
                  currentUserId={appUser.id}
                  onSave={handleSaveOffer}
                  // The SAME handler the Inventory grid uses, so a target set
                  // while quoting goes through one write path, one audit entry
                  // and one below-floor warning.
                  onUpdateItem={allow('inventory.edit') ? handleUpdateItem : undefined}
                  onDelete={appUser.role === 'owner' ? handleDeleteOffer : undefined}
                  onSellLines={sellOfferLines}
                />
              )
              : <div className="text-center text-slate-400 py-20">You don't have access to offers.</div>
          )}
          {/*
            * THE VIEW REFUSES, it is not merely unlinked (stage 9).
            *
            * Three ways in that no amount of nav gating closes: a saved URL,
            * the browser's back button, and having the tab open when the
            * store is switched — which is the likely one, the owner on PC
            * Builds at Brampton picking Mississauga from the header.
            *
            * A SHORT MESSAGE RATHER THAN A REDIRECT, and rather than a blank
            * screen. A redirect to the dashboard at the moment somebody
            * changes store looks like a mis-click and explains nothing; this
            * names the store and the reason, and the nav is right there. The
            * technician shell is the one place that DOES fall back, because
            * it has two screens, no navigation and nowhere to show this.
            *
            * NOTHING CAN BE HALF-SAVED ON THE WAY OUT. Every write in
            * PcBuildsView is called straight from a user event — `patch`,
            * `put`, `onCreate`, a checkbox's onChange — with no autosave, no
            * debounce and no timer, so an unmount has nothing in flight to
            * land. And a build carries no store at all, so a write "against
            * the wrong store" is not even expressible: the thing that makes
            * this safe is the same thing that let `PcBuild` keep no
            * `locationId`. Asserted in domain/pcBuildsStore.test.ts.
            */}
          {view === 'pcbuilds' && allow('builds.manage') && !storeBuildsPcs && (
            <div className="text-center text-slate-400 py-20">
              PC builds aren't enabled at {storeLabel || 'this store'}.
            </div>
          )}
          {view === 'pcbuilds' && allow('builds.manage') && storeBuildsPcs && (
            <PcBuildsView
              builds={pcBuilds}
              // UNSCOPED, same reasoning as the technician's PcBuildsView above.
              inventory={data}
              customers={customers}
              currentUserId={appUser.id}
              currentUserEmail={appUser.email}
              labourRate={settings.operations.buildLabourRate ?? 15}
              warrantyDays={settings.operations.deviceWarrantyDays ?? 90}
              // Photographing the finished machine happens on the build, but
              // the photos belong to the DEVICE the build became — one picture
              // then serves the spec sheet, the share link and the kiosk alike.
              workspaceId={workspaceId}
              onSaveDevice={allow('inventory.edit') ? handleSaveItem : undefined}
              // Read-only, and only to work out what has been collected against
              // a customer order — see domain/pcBuild.ts's depositOnBuild.
              sales={salesTransactions}
              onDuplicate={handleDuplicateBuild}
              // The shop's reviewed per-GPU frame-rate table (Settings → PC
              // Builds). A build whose card is not in it shows no figures.
              gpuTable={settings.operations.gpuPerformance}
              onSave={handleSaveBuild}
              onDelete={appUser.role === 'owner' ? handleDeleteBuild : undefined}
              onFinishBuild={handleFinishBuild}
              onTakeDeposit={allow('sales.complete') ? handleTakeDeposit : undefined}
              onCreateCustomer={handleCreateCustomerInline}
              onOpenInventoryItem={(id) => { const it = data.find(i => i.id === id); if (it) { setEditingItem(it); setView('edit'); } }}
              unavailableNotice={refusedCollections.includes('pcBuilds') ? sectionUnavailableNotice('PC Builds') : undefined}
            />
          )}
          {(view === 'entry' || view === 'edit') && (
            <Suspense fallback={<LoadingSkeleton message="Loading…" />}><DataEntryForm 
              initialData={editingItem} 
              onSave={handleSaveItem}
              onCancel={() => navigate('grid')}
              // UNSCOPED, and this one matters. The bulk entry form resolves
              // EXISTING devices, so a scoped list is the duplicate-row hazard
              // again: not found at this store, entered a second time, one handset
              // now two SKUs and two costs.
              inventory={data}
              canViewCost={allow('reports.profit.detailed')}
              customers={customers}
              onCreateCustomer={allow('inventory.add') ? handleCreateCustomerInline : undefined}
            /></Suspense>
          )}
          {view === 'grid' && (
            <InventoryView
              inventory={data}
              workspaceId={workspaceId}
              currentUserId={appUser.id}
              onFindStockPhoto={allow('inventory.edit')
                ? (item) => findDevicePhoto(item.id, item.brand || '', item.model || '')
                : undefined}
              deviceWarrantyDays={settings.operations.deviceWarrantyDays}
              deviceBuyers={deviceBuyers}
              customers={customers}
              onCreateCustomer={allow('inventory.add') ? handleCreateCustomerInline : undefined}
              activity={activityLog}
              auditLogs={auditLogs}
              canViewCost={allow('reports.profit.detailed')}
              userId={appUser.id}
              section={invSection}
              onSelectSection={goInventory}
              openWithStatusFilter={invStatusFilter}
              locations={locations}
              transfers={transfers}
              me={appUser}
              activeLocationId={activeLocationId}
              onSendTransfer={allow('inventory.edit') ? handleSendTransfer : undefined}
              onReceiveTransfer={allow('inventory.edit') ? handleReceiveTransfer : undefined}
              onCancelTransfer={allow('inventory.edit') ? handleCancelTransfer : undefined}
              onSellSelection={allow('sales.complete') ? sellInventorySelection : undefined}
              onSave={handleSaveInventoryItem}
              onUpdate={handleUpdateItem}
              onDelete={handleDeleteItem}
              onGenerateSku={handleGenerateSku}
              previewSku={previewSku}
              onSeed={handleSeedSampleData}
              repairs={repairs}
              onCreateRepair={allow('repairs.manage') ? handleCreateInternalRepair : undefined}
              onOpenRepair={allow('repairs.tech') ? handleOpenRepair : undefined}
              notes={notes}
              noteRole={appUser?.role}
              onOpenNote={openNote}
            />
          )}
          {view === 'pos' && (
            <QuickSaleView
              inventory={data}
              customers={customers}
              repairs={repairs}
              initialCustomer={prefillCustomer}
              onConsumeInitial={() => setPrefillCustomer(undefined)}
              initialRepair={prefillRepairSale ? repairSalePrefill(prefillRepairSale) : undefined}
              onConsumeInitialRepair={() => setPrefillRepairSale(undefined)}
              initialInventoryId={prefillInventoryId}
              onConsumeInitialInventory={() => setPrefillInventoryId(undefined)}
              initialInventoryIds={prefillInventoryIds}
              onConsumeInitialInventoryBatch={() => { setPrefillInventoryIds(undefined); setPrefillOfferId(undefined); }}
              initialOfferId={prefillOfferId}
              offers={offers}
              onSellCart={handleSellCart}
              floorSettings={{ minMarginPercent: settings.operations.minMarginPercent, minMarginDollars: settings.operations.minMarginDollars }}
              warrantySettings={{ deviceWarrantyDays: settings.operations.deviceWarrantyDays, accessoryWarrantyDays: settings.operations.accessoryWarrantyDays }}
              canViewProfit={allow('reports.profit.detailed')}
              onGenerateSku={(deviceType) => handleGenerateSku('device', deviceType)}
              // STILL `data` — EVERY STORE'S STOCK, deliberately (stage 6).
              // Inventory's grid now defaults to this store, but the till's
              // picker must not: Mississauga selling a phone that is in
              // Brampton is a real transaction (it is mid-transfer, or the
              // customer is collecting there), and a refusal at the counter
              // turns a sale into a lost sale. These two props drive a
              // warning that NAMES the shop instead — useCheckout's
              // other-store safeguard, the same acknowledge-don't-block gate
              // as $0 price, listed-elsewhere and open-repair.
              locations={locations}
              activeLocationId={activeLocationId}
              cashDrawer={allow('cash.log') ? todayDrawer : undefined}
              storeLabel={storeLabel}
              onOpenDrawer={allow('cash.log') ? () => setShowOpenDrawer(true) : undefined}
              onLogCash={allow('cash.log') ? (kind) => setCashLogKind(kind) : undefined}
              onCloseDrawer={allow('cash.reconcile') ? () => setShowCloseDrawer(true) : undefined}
              onCorrectFloat={appUser.role === 'owner' ? () => setShowCorrectFloat(true) : undefined}
              reconciledToday={!!todayRecon?.reconciledAt}
              onCartDirtyChange={(d) => { cartDirtyRef.current = d; }}
              persist={uid && appUser ? { workspaceId: uid, userId: appUser.id } : null}
            />
          )}
          {view === 'quickpurchase' && (
            <QuickPurchaseView inventory={data} onSave={handleQuickPurchase}
              customers={customers}
              onCreateCustomer={allow('inventory.add') ? handleCreateCustomerInline : undefined} />
          )}
          {view === 'dropoff' && (
            <DropOffView
              deviceBuyers={deviceBuyers}
              dropOffs={dropOffs}
              settlements={settlements}
              onDeviceBuyersChange={saveDeviceBuyers}
              onDropOffsChange={saveDropOffs}
              onSettle={handleSettleDeviceBuyer}
              cashReconciliations={storeDrawers}
              storeLabel={storeLabel}
              canPrintLabels={canPrintDropOffLabel(appUser?.role)}
              // WHICH SHOP TOOK THEM IN (stage 8). `dropOffs` stays the whole
              // company: the Drop-Offs and History tabs scope, Device Buyers
              // and Saturday Settlement deliberately do not, and every WRITE
              // uses the unscoped list — `saveDropOffs` reconciles the
              // collection to exactly the array it is handed.
              locations={locations}
              activeLocationId={activeLocationId}
            />
          )}
          {view === 'notes' && canSeeAnyNote && (
            <NotesBoard
              notes={notes}
              role={appUser?.role}
              tasks={tasks}
              onUpdateNotes={saveNotes}
              onUpdateTasks={saveTasks}
              currentUser={appUser ? { id: appUser.id, email: appUser.email } : null}
              customers={customers}
              inventory={data}
              repairs={repairs}
              initialNoteId={focusNoteId}
              onConsumeInitial={() => setFocusNoteId(undefined)}
            />
          )}
          {view === 'ai' && (
            allow('reports.profit.summary')
              ? <AIChatView userId={appUser.id} />
              : <div className="text-center text-slate-400 py-20">The AI Assistant is restricted to accounts with profit visibility.</div>
          )}
          {view === 'users' && allow('users.tech') && (
            <UsersView
              me={appUser}
              users={workspaceUsers}
              invites={invites}
              canManageAll={allow('users.manage')}
              onSetRole={handleSetRole}
              onSetDisabled={handleSetDisabled}
              onSetAllowProfit={handleSetAllowProfit}
              locations={locations}
              onSetLocations={appUser.role === 'owner' ? handleSetUserLocations : undefined}
              onSetKioskLocation={appUser.role === 'owner' ? handleSetKioskLocation : undefined}
              onChangeRate={allow('users.manage') ? handleChangeRate : undefined}
              onSetPayGroup={allow('users.manage') ? handleSetPayGroup : undefined}
              onCancelPayGroupMove={allow('users.manage') ? handleCancelPayGroupMove : undefined}
              onSetPayGroupCatchUp={allow('users.manage') ? handleSetPayGroupCatchUp : undefined}
              payCycle={settings.payroll.cycle}
              nextBoundaryISO={toISODate(payPeriodFor(Date.now(), PAY_CYCLE_DAYS[settings.payroll.cycle], settings.payroll.anchorISO).end)}
              payAnchorISO={settings.payroll.anchorISO}
              todayISO={todayISO()}
              onInvite={handleInvite}
              onDeleteInvite={handleDeleteInvite}
              onCreateUser={handleCreateUser}
              onSetPin={allow('users.pin') ? handleSetPin : undefined}
              onSetKioskPin={appUser.role === 'owner' ? handleSetKioskPin : undefined}
              onClearKioskPin={appUser.role === 'owner' ? handleClearKioskPin : undefined}
              onCreateKioskDevice={appUser.role === 'owner' ? handleCreateKioskDevice : undefined}
              onRevokeKioskDevice={appUser.role === 'owner' ? handleRevokeKioskDevice : undefined}
              onResetPassword={allow('users.manage') ? handleResetStaffPassword : undefined}
              canManageSecurity={allow('security.manage')}
              autoLockMinutes={settings.operations.autoLockMinutes}
              onSetAutoLockMinutes={allow('security.manage') ? handleSetAutoLockMinutes : undefined}
              staffNotes={staffNotes}
              canManageStaffNotes={allow('staffNotes.manage')}
              onAddStaffNote={allow('staffNotes.manage') ? handleAddStaffNote : undefined}
              onDeleteStaffNote={allow('staffNotes.manage') ? handleDeleteStaffNote : undefined}
            />
          )}
          {view === 'timeclock' && allow('timeclock.use') && (
            <TimeClockView
              me={appUser}
              users={workspaceUsers}
              entries={timeEntries}
              payPeriods={payPeriods}
              payPeriodApprovals={payPeriodApprovals}
              payCycle={settings.payroll.cycle}
              payAnchorISO={settings.payroll.anchorISO}
              shopTimeZone={settings.general.timeZone}
              longShiftHours={settings.operations.longShiftHours}
              locations={locations}
              canManagePayroll={allow('payroll.manage')}
              // THE FLOOR ROSTER, not payroll. A manager runs shifts, so they
              // keep Daily Hours — who is in, who is on break, whose shift is
              // still open — which carries no rate, no gross and (below) no
              // correction control. Gated on the role rather than on a new
              // permission: payroll.manage stays strictly owner-only, and the
              // same call-site pattern already decides canMarkPaid and
              // canAddBonus.
              canViewShiftRoster={allow('payroll.manage') || appUser.role === 'manager'}
              canMarkPaid={appUser.role === 'owner'}
              onClockIn={handleClockIn}
              onClockOut={handleClockOut}
              onStartBreak={handleStartBreak}
              onEndBreak={handleEndBreak}
              onApprovePeriod={handleApprovePayPeriod}
              onApproveAllPeriod={handleApproveAllPayPeriod}
              onMarkPaid={handleMarkPaid}
              onUnmarkPaid={handleUnmarkPaid}
              onOpenUsers={allow('users.manage') ? () => setView('users') : undefined}
              onCorrectClockOut={allow('payroll.manage') ? handleCorrectClockOut : undefined}
              canEditShifts={allow('payroll.editShifts')}
              onEditShift={handleEditShift}
              paidBreakRule={paidBreakRule}
              paidBreakRuleUpdatedAt={settings.operations.paidBreakReasonsUpdatedAt}
              staffBonuses={visibleBonuses(staffBonuses, { id: appUser.id, canViewPayroll: allow('payroll.manage') })}
              canAddBonus={appUser.role === 'owner'}
              onSaveBonus={appUser.role === 'owner' ? handleSaveBonus : undefined}
              onDeleteBonus={appUser.role === 'owner' ? handleDeleteBonus : undefined}
            />
          )}
          {view === 'closeout' && allow('closeout.view') && (
            <CloseOutView
              salesTransactions={salesTransactions}
              repairs={repairs}
              inventory={data}
              settlements={settlements}
              customers={customers}
              auditLogs={auditLogs}
              activity={activityLog}
              timeEntries={timeEntries}
              users={workspaceUsers}
              alerts={alerts}
              todayDrawer={todayDrawer}
              todayRecon={todayRecon}
              storeLabel={storeLabel}
              booksStartDate={settings.operations.booksStartDate}
              onNavigate={navigate}
            />
          )}
          {view === 'audit' && allow('audit.view') && (
            <AuditLogView logs={auditLogs} users={workspaceUsers} onLoadMore={loadMoreAuditLogs} hasMore={auditHasMore} />
          )}
          {view === 'settings' && (
            <SettingsView
              settings={settings}
              onSave={handleSaveSettings}
              confirmPaidBreakChange={confirmPaidBreakChange}
              canManage={allow('settings.manage')}
              role={appUser.role}
              workspaceId={workspaceId}
              /* OWNER-ONLY, and a slot for the same reason the stores panel
                 is one: it calls a Cloud Function and reads a document, and
                 SettingsView stays free of both. SettingsView also leaves the
                 section out of its nav when this is absent. */
              integrationsSlot={appUser.role === 'owner'
                ? <ShopifyPanel
                    meta={shopifyMeta}
                    /* WHY THE WEBSITE MAY BE SHORT. An ungraded phone is not
                       listed, which is right and also invisible from here —
                       the owner would see a product count under their shelf
                       with nothing to go on. */
                    ungradedCount={ungradedDevices}
                    skips={shopifySkips}
                    productsWithoutImage={shopifyNoImage}
                    productsWithWeakPhoto={shopifyWeakImage}
                    onReviewUngraded={() => { setInvStatusFilter(UNGRADED_FILTER); goInventory('phones'); }}
                  />
                : undefined}
              locationsSlot={
                <LocationsPanel
                  locations={locations}
                  general={settings.general}
                  workspaceId={workspaceId}
                  currentUserId={appUser.id}
                  /* THE AUDIT ENTRY. Backfilling every record in the workspace
                     is the largest single data change this app has made — if it
                     later turns out wrong, the owner needs to know exactly what
                     ran, who ran it, when, and the counts per collection. */
                  onBackfillComplete={summary => audit(
                    'locations.backfill', 'location', summary.locationId,
                    undefined,
                    {
                      locationName: summary.locationName,
                      totalWritten: summary.totalWritten,
                      perCollection: summary.perCollection,
                    },
                  )}
                />
              }
              loadBackupHistory={appUser.role === 'owner' && workspaceId ? () => import('./services/backupStorage').then(m => m.listWorkspaceBackups(workspaceId)) : undefined}
              onDownloadBackup={(path) => { import('./services/backupStorage').then(m => m.getBackupDownloadUrl(path)).then(url => window.open(url, '_blank', 'noopener')).catch(() => {}); }}
              backupSlot={
                <div className="space-y-3">
                  {allow('backup.export') && (
                    <BackupPanel lastBackup={lastBackup} onExportJson={handleExportJson} onExportCsv={handleExportCsv} />
                  )}
                  {allow('settings.manage') && (
                    <button
                      onClick={() => setShowSettingsModal(true)}
                      className="w-full flex items-center justify-center gap-2 py-2.5 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 rounded-lg text-sm font-medium">
                      Restore or import a backup…
                    </button>
                  )}
                </div>
              }
            />
          )}
          </Suspense>
          </ErrorBoundary>
        </div>
      </main>

      {/* AI Sidebar Overlay */}
      {isAiSidebarOpen && (
        <>
          <div 
             className="fixed inset-0 bg-black/20 backdrop-blur-[2px] z-[45]"
             onClick={() => setIsAiSidebarOpen(false)}
          />
          <div className="fixed inset-y-0 right-0 w-full sm:w-96 bg-white dark:bg-slate-900 shadow-2xl z-[50] animate-slideInRight flex flex-col border-l border-slate-200 dark:border-slate-800">
             <Suspense fallback={<ViewLoader />}>
               <AIChatView
                  userId={appUser.id}
                  variant="sidebar"
                  onClose={() => setIsAiSidebarOpen(false)}
               />
             </Suspense>
          </div>
        </>
      )}

      {/* Calculator Overlay */}
      {showCalculator && <Suspense fallback={null}><CalculatorTool onClose={() => setShowCalculator(false)} /></Suspense>}

      {reviewRequest && (
        <Suspense fallback={null}>
          <RequestReviewModal
            customer={reviewRequest.customer} eligibility={reviewRequest.eligibility}
            shopName={settings.general.storeName} reviewLink={settings.reviews.reviewLink} template={settings.reviews.template}
            onClose={() => setReviewRequest(null)} onSend={handleReviewRequestSent}
          />
        </Suspense>
      )}

      {showCorrectFloat && appUser.role === 'owner' && (
        <Suspense fallback={null}>
          <CorrectFloatModal storeLabel={storeLabel} currentFloat={todayDrawer.openingFloat} onClose={() => setShowCorrectFloat(false)} onCorrect={handleCorrectFloat} />
        </Suspense>
      )}

      {cashLogKind && allow('cash.log') && (
        <Suspense fallback={null}>
          <LogCashMovementModal storeLabel={storeLabel} onClose={() => setCashLogKind(null)} onLog={handleLogCashMovement} initialKind={cashLogKind} expectedBefore={todayDrawer.expected} />
        </Suspense>
      )}

      {showOpenDrawer && allow('cash.log') && (
        <Suspense fallback={null}>
          <OpenDrawerModal storeLabel={storeLabel} onClose={() => setShowOpenDrawer(false)} onOpen={handleOpenDrawer}
            /* Pre-fill with what the till was actually left holding, not the
               shop's nominal float — the cash didn't go anywhere overnight.
               Falls back to the configured default when there's nothing to
               carry (a first-ever day, or after a withdrawal to zero). */
            defaultFloat={todayCarryOver?.float || settings.operations.openingFloatDefault}
            carriedFrom={todayCarryOver && todayCarryOver.float > 0 ? todayCarryOver.fromDate : undefined}
            alreadyOpen={!!todayRecon?.openedAt} currentFloat={todayRecon?.openingFloat} />
        </Suspense>
      )}

      {showCloseDrawer && allow('cash.reconcile') && (
        <Suspense fallback={null}>
          <CloseDrawerModal storeLabel={storeLabel} onClose={() => setShowCloseDrawer(false)} onCloseDrawer={handleCloseDrawer} summary={todayDrawer}
            usualFloat={settings.operations.openingFloatDefault}
            alreadyReconciled={todayRecon?.reconciledAt ? {
              countedCash: todayRecon.countedCash || 0, variance: todayRecon.variance,
              byEmail: todayRecon.reconciledByEmail, at: todayRecon.reconciledAt,
            } : undefined} />
        </Suspense>
      )}

      {/* Modals */}
      {showBulkModal && (
        <Suspense fallback={null}>
          <BulkEntryModal
            onClose={() => setShowBulkModal(false)}
            onImport={handleBulkImport}
          />
        </Suspense>
      )}
      
      {showSettingsModal && (
         <SettingsModal
           onClose={() => setShowSettingsModal(false)}
           currentData={{ inventory: data, notes, tasks }}
           onRestore={handleRestoreData}
           canManageSettings={allow('settings.manage')}
           backup={allow('backup.export') ? { lastBackup, onExportJson: handleExportJson, onExportCsv: handleExportCsv } : undefined}
         />
      )}

      {showFinder && <Suspense fallback={null}><GlobalSearch
        open={showFinder}
        onClose={() => setShowFinder(false)}
        data={searchData}
        canViewCost={allow('reports.profit.detailed')}
        onSelect={handleSearchSelect}
      /></Suspense>}
    </div>
  );
};

export default App;
