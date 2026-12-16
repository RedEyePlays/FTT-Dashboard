import { onCall, HttpsError, CallableRequest } from "firebase-functions/v2/https";
import { defineSecret, defineString } from "firebase-functions/params";
import * as admin from "firebase-admin";
import { Role, hasProfitVisibility } from "./permissions";
import { createClaudeProvider } from "./ai/claude";
import { createGeminiProvider } from "./ai/gemini";
import { AiRouter, fallbackFromConfig, providerFromConfig } from "./ai/router";
import { ProviderError, ValidationError } from "./ai/types";
import {
  ChatTurn, InventoryRow, needsProfitVisibility, runBulkParse, runChat,
  runImeiExtract, runInsights, runListing, runGpuPerformance, runReceiptParse,
} from "./ai/tasks";
import { CategoryOption } from "./ai/receiptPolicy";
import { ModelAlias, cleanAliases } from "./ai/countPolicy";
import { Viewer } from "./ai/retrievalPolicy";
import { retrieveContext } from "./ai/context";
import {
  AttachmentInput, PreparedAttachment, checkAttachment, prepareAttachment,
} from "./ai/attachmentPolicy";
import { capStateFor, recordUsage } from "./ai/usage";
import { capMessage, estimateTokens, overCap, usageDay } from "./ai/usagePolicy";
import { modelFor } from "./ai/models";

if (!admin.apps.length) admin.initializeApp();

// Scheduled automated Firestore→Storage backups (see backups.ts).
export { scheduledBackups } from "./backups";

// Public, no-auth repair-status lookup for customers (see repairLookup.ts).
export { repairStatusLookup } from "./repairLookup";

// Public PC-build listing lookup — one link per build for Marketplace posts.
// Link-only: the token is the whole access check, and what comes back is
// built from an allow-list (publicBuildPolicy.ts), never the stored document.
export { buildShareLookup } from "./buildLookup";

// Automatic stock device photos from Wikimedia Commons. Every licence and
// match decision is in commonsPolicy.ts and fails closed — a wrong photo is
// worse than no photo, and an unlicensed one is worse than both.
export { autoDevicePhoto, findDevicePhoto } from "./deviceImage";

// The one-time sweep for stock already on the shelf. The trigger above only
// ever fired on a create or on a change to what it searches on, so it has
// never run for existing devices — see src/deviceImage.ts.
export { backfillStockPhotos } from "./deviceImage";

// The counter kiosk's listing. No account is signed into the tablet: it is
// identified by an unguessable token, and everything returned is built from
// an allow-list (showroomPolicy.ts). Assume the tablet is picked up by
// somebody who would like to know what the shop paid.
export { showroomLookup } from "./showroomLookup";

// The only write path a technician has for completedAt/warrantyUntil now
// that firestore.rules excludes them from direct client writes (see repairs.ts).
export { techUpdateRepair } from "./repairs";

// Owner-only, in-app staff password reset (see staffPassword.ts). Firebase's
// email reset is useless for staff accounts here — they routinely use
// addresses that don't receive mail — so the owner sets the password directly
// via the Admin SDK and hands it over out-of-band.
export { setStaffPassword } from "./staffPassword";

// Owner (or manager, for a technician account only), in-app staff account
// creation (see staffUser.ts) — sets the email/password/PIN directly, no
// self-claimed "pending invite" step.
export { createStaffUser } from "./staffUser";

// Keeps the kiosk punch roster (user_data/{ws}/kioskStaff) in sync with
// users/{uid} — the ONLY writer of that collection (see kioskStaff.ts for why
// the mirror exists and why it's a trigger, not a callable).
export { syncKioskStaff } from "./kioskStaff";

// Fast user switching on a shared counter register. Server-side because
// firestore.rules will not let a technician's session read a colleague's
// pinHash, so the browser cannot do the check in the general case — see
// switchUser.ts.
export { switchUser } from "./switchUser";

// --- Shopify: one-way inventory sync -----------------------------------
//
// The dashboard is the source of truth for stock; this pushes it to the
// website so a unit sold at the counter stops being for sale online.
//
// NOT SAFE TO PUBLISH UNTIL THE ORDER WEBHOOKS BELOW ARE REGISTERED. On its
// own this is one-way: a Shopify sale is invisible here and the next
// inventory write puts the sold unit back on sale. Products are created as
// DRAFT and SHOPIFY_SYNC defaults to "off" for that reason — see
// src/shopifySync.ts's header before publishing anything.
export { shopifyInventorySync, shopifySyncAll } from "./shopifySync";

// --- Shopify: orders come back ------------------------------------------
//
// The other half, and the half that makes publishing safe. A website order
// reserves a SPECIFIC handset, so the next recount tells Shopify there is
// one fewer; paying for it writes a sales transaction the P&L and the tax
// report can see; cancelling releases it. HMAC-verified and idempotent —
// see src/shopifyOrders.ts.
export { shopifyOrdersWebhook, shopifyRegisterWebhooks } from "./shopifyOrders";

// --- AI provider keys ---------------------------------------------------
//
// Both keys live in Firebase's server-side Secret Manager and are NEVER
// shipped to the client. Both are declared on the function so either provider
// can answer (see src/ai/router.ts for when the fallback fires). Set them with:
//   firebase functions:secrets:set ANTHROPIC_API_KEY
//   firebase functions:secrets:set GEMINI_API_KEY
const ANTHROPIC_API_KEY = defineSecret("ANTHROPIC_API_KEY");
const GEMINI_API_KEY = defineSecret("GEMINI_API_KEY");

// Which provider answers, and whether the other one covers for it. Plain
// environment values rather than secrets — neither is sensitive, and a typo in
// either falls back to the default rather than taking AI features down.
//   AI_PROVIDER = "claude" (default) | "gemini"
//   AI_FALLBACK = "on" (default) | "off"   <- ONE FLAG to retire the fallback
const AI_PROVIDER = defineString("AI_PROVIDER", { default: "claude" });
const AI_FALLBACK = defineString("AI_FALLBACK", { default: "on" });

type AiRequest =
  | { op: "insights"; data: InventoryRow[] }
  | { op: "bulkParse"; text: string }
  | { op: "imeiExtract"; base64Image: string }
  // NO INVENTORY. The client sends the QUESTION and the conversation; the
  // server retrieves what the question refers to (src/ai/context.ts). The old
  // shape sent every row of the shop's inventory on every single turn.
  | {
    op: "chat";
    history: ChatTurn[];
    /** Files attached to THIS message only. Never resent on later turns. */
    attachments?: AttachmentInput[];
    /** One-liners for files attached earlier in this conversation. */
    attachmentSummaries?: string[];
    /** Legacy field from the previous shape. Ignored — see above. */
    inventory?: InventoryRow[];
  }
  // The FACTS object is built on the client from an allow-list
  // (domain/listing.ts) — never an inventory row, never a build document.
  | { op: "listing"; facts: Record<string, unknown>; platform?: string; length?: string; markUsedParts?: boolean }
  | { op: "gpuPerformance"; gpuModel: string }
  // A PHOTOGRAPHED RECEIPT, read into SUGGESTIONS. The image is sent for one
  // parse at upload time and is not retained here; the stored copy lives in
  // Cloud Storage under the workspace's own prefix (storage.rules).
  //
  // Nothing in this op's path creates an Expense. It cannot: it returns
  // suggestions, and the only route into the books stays the existing expense
  // write path, reached from the review screen after an explicit tap.
  | {
    op: "receiptParse";
    base64Image: string;
    mediaType?: string;
  };

// insights/chat send the full inventory — including purchaseCost, salePrice,
// repairCost — to the model and can return real profit/margin figures, so they
// need the same server-side gate reports.profit.summary already enforces for
// every other profit-surfacing view. The frontend menu gate (App.tsx/
// AppHeader) is UX only; this is what actually stops a technician/employee
// from calling aiGenerate directly and getting profit data back regardless.
//
// UNCHANGED BY THE PROVIDER SWITCH, and it runs BEFORE any provider is called,
// so a permission refusal can never be mistaken for a provider failure and can
// never trigger the fallback.
async function requireProfitVisibility(uid: string): Promise<void> {
  const caller = await loadCaller(uid);
  if (!caller.viewer.canSeeMoney) {
    throw new HttpsError(
      "permission-denied",
      "This AI feature surfaces profit/margin figures your account doesn't have access to."
    );
  }
}

/**
 * WHO IS ASKING, AND WHAT THEY MAY BE TOLD.
 *
 * Read from the caller's OWN user document, never from anything the client
 * sent — the workspace a request reads from is not the client's to choose.
 *
 * Two separate visibilities, because they are two separate doors:
 *   • money  — reports.profit.*, gating cost, margin and profit;
 *   • payroll — payroll.manage (OWNER ONLY), gating wages and hours.
 * A manager without the Financials override passes the chat's own gate and
 * must STILL not be handed a purchase cost by the assistant, which is what
 * the per-field stripping in retrievalPolicy.ts is for. The same is now true
 * of a wage: a manager may use the assistant and must never be told what
 * anybody is paid.
 */
interface Caller {
  workspaceId: string;
  role: Role | undefined;
  viewer: Viewer;
}

async function loadCaller(uid: string): Promise<Caller> {
  const snap = await admin.firestore().collection("users").doc(uid).get();
  const data = snap.data() as {
    role?: Role; disabled?: boolean; allowProfit?: boolean; workspaceId?: string;
  } | undefined;
  if (!data || data.disabled) {
    return { workspaceId: "", role: undefined, viewer: { canSeeMoney: false, canSeePayroll: false } };
  }
  return {
    workspaceId: typeof data.workspaceId === "string" ? data.workspaceId : "",
    role: data.role,
    viewer: {
      canSeeMoney: hasProfitVisibility(data.role, data.allowProfit),
      /**
       * MIRRORS services/rbac.ts: payroll.manage is OWNER ONLY, and the
       * allowProfit override does NOT grant it.
       *
       * It was owner + manager. A copy that is no longer a copy is the bug
       * this kind of change creates, and this file cannot import rbac.ts (a
       * separate TypeScript project), so the agreement is ASSERTED instead:
       * services/rbac.payrollOwnerOnly.test.ts reads both sources and fails if
       * the roles they name diverge.
       */
      canSeePayroll: data.role === "owner",
    },
  };
}

/**
 * A rough input size for ops that do not report their own.
 *
 * The request body is what was sent, so its length is the honest stand-in.
 * Never LOGGED — only measured, and only as a character count.
 */
function approxRequestChars(body: AiRequest): number {
  try { return JSON.stringify(body).length; } catch { return 0; }
}

/** The last thing the user actually asked — what retrieval plans against. */
function lastUserText(history: ChatTurn[]): string {
  for (let i = history.length - 1; i >= 0; i--) {
    const h = history[i];
    if (h?.role === "user") return (h.parts || []).map(p => p?.text || "").join(" ").trim();
  }
  return "";
}

/** The shop's own name, for the prompt. Best effort — never fails the call. */
/**
 * THIS WORKSPACE'S OWN EXPENSE CATEGORIES, read server-side.
 *
 * Read from the shop's settings rather than accepted from the client, because
 * the list is what bounds the model's category suggestion: a client that could
 * send its own list could have a receipt suggest a category the expense form
 * would then refuse, which turns a one-tap confirm into a puzzle.
 *
 * An unreadable settings document yields an empty list, and an empty list
 * means the model is told to omit the category entirely — a missing suggestion
 * the owner picks themselves, never an invented one.
 */
/**
 * The workspace's own model shorthand ("15pm" → "iPhone 15 Pro Max").
 *
 * Read server-side from settings, never from the client: the alias list
 * decides which model a question gets COUNTED against, so letting the caller
 * supply it would let them ask for a count of something the shop never
 * configured.
 */
async function modelAliasesFor(ws: string): Promise<ModelAlias[]> {
  try {
    const snap = await admin.firestore().doc(`user_data/${ws}/meta/app`).get();
    const settings = (snap.data() as Record<string, unknown> | undefined)?.settings as Record<string, unknown> | undefined;
    const operations = (settings?.operations || {}) as Record<string, unknown>;
    return cleanAliases(operations.modelAliases);
  } catch {
    // No aliases is the pre-existing behaviour, not a failure.
    return [];
  }
}

async function expenseCategoriesFor(ws: string): Promise<CategoryOption[]> {
  try {
    const snap = await admin.firestore().doc(`user_data/${ws}/meta/app`).get();
    const settings = (snap.data() as Record<string, unknown> | undefined)?.settings as Record<string, unknown> | undefined;
    const expenses = (settings?.expenses || {}) as Record<string, unknown>;
    const list = Array.isArray(expenses.categories) ? expenses.categories : [];
    return list
      .filter((c): c is Record<string, unknown> => !!c && typeof c === "object")
      .map(c => ({
        key: typeof c.key === "string" ? c.key : "",
        label: typeof c.label === "string" ? c.label : "",
        archived: c.archived === true,
      }))
      .filter(c => !!c.key);
  } catch {
    return [];
  }
}

/**
 * The image type to declare to the provider.
 *
 * Only the types the providers actually accept as an image block. A PDF is NOT
 * one of them, and a receipt uploaded as a PDF is filed and left unparsed
 * rather than mislabelled as a JPEG — see the PR.
 */
function receiptMediaType(v: unknown): "image/jpeg" | "image/png" | "image/webp" | "image/gif" {
  const t = typeof v === "string" ? v.toLowerCase().split(";")[0].trim() : "";
  if (t === "image/png" || t === "image/webp" || t === "image/gif") return t;
  // The client resizes every scan to JPEG before upload
  // (services/imageResize.ts), so this is the real default rather than a guess.
  return "image/jpeg";
}

async function shopNameFor(ws: string): Promise<string> {
  try {
    const snap = await admin.firestore().doc(`user_data/${ws}/meta/app`).get();
    const settings = (snap.data() as Record<string, unknown> | undefined)?.settings as Record<string, unknown> | undefined;
    const general = (settings?.general || {}) as Record<string, unknown>;
    const name = general.storeName;
    return typeof name === "string" && name.trim() ? name.trim() : "the shop";
  } catch {
    return "the shop";
  }
}

/**
 * Check and prepare the files attached to this message.
 *
 * REJECTED LOUDLY, not skipped: somebody who attached a 30 MB video and got a
 * normal-looking answer would reasonably believe it had been read.
 */
function prepareAttachments(inputs: AttachmentInput[] | undefined): PreparedAttachment[] {
  const out: PreparedAttachment[] = [];
  (inputs || []).forEach((a, i) => {
    const check = checkAttachment(a, i);
    if (!check.ok) throw new HttpsError("invalid-argument", `${a?.name || "That file"}: ${check.message}`);
    out.push(prepareAttachment(a, check.kind));
  });
  return out;
}

/** Build the router for this invocation from the configured provider + keys. */
function buildRouter(): AiRouter {
  const claude = createClaudeProvider(ANTHROPIC_API_KEY.value());
  const gemini = createGeminiProvider(GEMINI_API_KEY.value());
  const primaryName = providerFromConfig(AI_PROVIDER.value());
  const primary = primaryName === "gemini" ? gemini : claude;
  const other = primaryName === "gemini" ? claude : gemini;
  return new AiRouter({
    primary,
    fallback: fallbackFromConfig(AI_FALLBACK.value()) === "on" ? other : undefined,
  });
}

/**
 * Single HTTPS callable that proxies every AI interaction the dashboard needs.
 * The client sends `{ op, ...payload }`; we read the API key from Secret
 * Manager, call the provider server-side, and return the result. This keeps the
 * key off the client entirely (previously baked into the bundle via
 * VITE_API_KEY).
 *
 * THE RETURN SHAPES ARE THE CONTRACT — the client calls this from ~10 places
 * and only sees `{ text }`, `{ items }` and the imeiExtract object. Moving from
 * Gemini to Claude changed none of them.
 *
 * Ops:
 *   - insights:     financial insights markdown from the inventory log
 *   - bulkParse:    parse free text into structured inventory items
 *   - imeiExtract:  read IMEI1/IMEI2/Serial/EID separately from a base64 image
 *   - chat:           conversational assistant over the inventory
 *   - listing:        a Marketplace title + description, from an allow-listed
 *                     facts object, checked for invented figures before it is
 *                     returned (src/ai/listingPolicy.ts)
 *   - gpuPerformance: proposed fps ranges for one GPU, from published
 *                     benchmarks via web search, for a human to review
 */
export const aiGenerate = onCall(
  { secrets: [ANTHROPIC_API_KEY, GEMINI_API_KEY], region: "us-central1" },
  async (request: CallableRequest<AiRequest>) => {
    // Auth gate: only signed-in Firebase users may spend AI quota.
    if (!request.auth) {
      throw new HttpsError(
        "unauthenticated",
        "You must be signed in to use AI features."
      );
    }

    const body = request.data;
    if (!body || typeof body !== "object" || !("op" in body)) {
      throw new HttpsError("invalid-argument", "Missing 'op' in request.");
    }

    // BEFORE any provider is touched, and driven by the declared list in
    // ai/tasks.ts rather than by remembering to write the call twice.
    if (needsProfitVisibility(body.op)) {
      await requireProfitVisibility(request.auth.uid);
    }

    // THE DAILY CAP APPLIES TO EVERY OP, not just the chat. A listing writer
    // stuck in a retry loop spends the shop's money exactly as fast as a
    // conversation does, and a cap with a hole in it is a cap nobody can rely
    // on. Checked once, here, before any provider is built.
    const caller = await loadCaller(request.auth.uid);
    const cap = caller.workspaceId
      ? await capStateFor(caller.workspaceId, Date.now())
      : null;
    if (cap && overCap(cap)) throw new HttpsError("resource-exhausted", capMessage(cap));

    const router = buildRouter();
    const provider = providerFromConfig(AI_PROVIDER.value());
    const startedAt = Date.now();
    /** Rough sizes for the meter, filled in by whichever branch ran. */
    let meter: { inputChars: number; outputChars: number } | null = null;
    const meterFor = (inputChars: number, outputChars: number) => {
      meter = { inputChars, outputChars };
    };

    try {
      const result = await (async () => {
        switch (body.op) {
          case "insights":
            return { text: await runInsights(router, body.data ?? []) };
          case "bulkParse":
            return {
              items: await runBulkParse(
                router, body.text ?? "", new Date().toISOString().split("T")[0]
              ),
            };
          case "imeiExtract":
            return await runImeiExtract(router, body.base64Image ?? "");
          case "chat": {
            if (!caller.workspaceId) {
              throw new HttpsError("permission-denied", "Your account is not attached to a workspace.");
            }
            const attachments = prepareAttachments(body.attachments);
            const question = lastUserText(body.history ?? []);
            const today = new Date().toISOString().split("T")[0];

            // RETRIEVAL, server-side, before the model is called at all.
            const retrieved = await retrieveContext(
              caller.workspaceId, question, caller.viewer, today,
              await modelAliasesFor(caller.workspaceId),
            );

            const chat = await runChat(router, {
              context: retrieved.text,
              history: body.history ?? [],
              viewer: caller.viewer,
              shopName: await shopNameFor(caller.workspaceId),
              attachments,
              ...(body.attachmentSummaries?.length ? { attachmentSummaries: body.attachmentSummaries } : {}),
            });

            meterFor(chat.approxInputChars, chat.text.length);

            return {
              text: chat.text,
              notices: chat.notices,
              // WHAT ACTUALLY ANSWERED, from server config — the header used to
              // read "Gemini 2.5 Flash" regardless, which is how somebody
              // debugs the wrong model for an hour.
              provider,
              model: modelFor(provider, "reasoning"),
              recordsUsed: retrieved.records,
              attachmentSummaries: attachments.map(a => a.summary),
              usage: { used: (cap?.used ?? 0) + 1, cap: cap?.cap ?? 0, day: usageDay(Date.now()) },
            };
          }
          case "listing":
            return await runListing(router, {
              facts: body.facts ?? {},
              platform: body.platform,
              length: body.length,
              markUsedParts: body.markUsedParts === true,
            });
          case "gpuPerformance":
            return await runGpuPerformance(router, body.gpuModel ?? "");
          case "receiptParse": {
            if (!caller.workspaceId) {
              throw new HttpsError("permission-denied", "Your account is not attached to a workspace.");
            }
            // THE CATEGORY LIST COMES FROM THE SERVER, from this workspace's
            // own settings — never from the client, which must not get to
            // widen what the model may suggest.
            const categories = await expenseCategoriesFor(caller.workspaceId);
            const parsed = await runReceiptParse(
              router,
              body.base64Image ?? "",
              receiptMediaType(body.mediaType),
              categories,
              new Date().toISOString().split("T")[0],
            );
            meterFor((body.base64Image ?? "").length, JSON.stringify(parsed).length);
            return {
              parsed,
              model: modelFor(provider, "fast"),
              provider,
            };
          }
          default:
            throw new HttpsError(
              "invalid-argument",
              `Unknown op: ${(body as { op: string }).op}`
            );
        }
      })();

      // ONE meter for every op, written after the provider answered — a call
      // that failed because a vendor was down cost the shop nothing and must
      // not count against its limit.
      if (caller.workspaceId) {
        const m = meter as { inputChars: number; outputChars: number } | null;
        await recordUsage(caller.workspaceId, {
          op: body.op,
          provider,
          model: modelFor(provider, body.op === "bulkParse" || body.op === "imeiExtract" || body.op === "receiptParse" ? "fast" : "reasoning"),
          inputTokens: estimateTokens("x".repeat(m?.inputChars ?? approxRequestChars(body))),
          outputTokens: estimateTokens("x".repeat(m?.outputChars ?? JSON.stringify(result ?? "").length)),
          ms: Date.now() - startedAt,
          uid: request.auth.uid,
          at: Date.now(),
        });
      }
      return result;
    } catch (e) {
      // A permission refusal (and every other HttpsError) passes straight
      // through — it is already the right error with the right message.
      if (e instanceof HttpsError) throw e;
      // The model answered in the wrong shape. Distinct from a provider being
      // down, and never retried elsewhere — see src/ai/router.ts.
      if (e instanceof ValidationError) {
        console.error(JSON.stringify({ msg: "ai_validation_failed", op: body.op, task: e.task }));
        throw new HttpsError("internal", "The AI returned an unusable result. Please try again.");
      }
      if (e instanceof ProviderError) {
        console.error(JSON.stringify({ msg: "ai_provider_failed", op: body.op, reason: e.reason }));
        throw new HttpsError("unavailable", "The AI service is unavailable right now. Please try again shortly.");
      }
      throw e;
    }
  }
);
