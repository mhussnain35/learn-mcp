import { env as workerEnv } from "cloudflare:workers";
import { McpServer } from "@modelcontextprotocol/server";
import type { Client } from "pg";
import { z } from "zod";
import {
  ID,
  KpisSchema,
  MovementResultSchema,
  Note,
  PoListSchema,
  PoSchema,
  REASONS,
  PO_STATUSES,
  ReorderFormSchema,
  StockListSchema,
  SupplierSchema,
  approvePurchaseOrder,
  cancelPurchaseOrder,
  createPurchaseOrder,
  getPurchaseOrder,
  inventoryKpis,
  listPurchaseOrders,
  listStock,
  listSuppliers,
  poText,
  receivePurchaseOrder,
  recordMovement,
  stockText,
} from "./inventory";
import { DraftViewSchema, assertSupplier, describeDraft, draftPoId, draftText, itemSupplier } from "./po-draft";
import {
  AuditEntrySchema,
  CONFIRMED_TOOLS,
  CONFIRMATION_TTL_SECONDS,
  DATA_NOTICE,
  describeAction,
  hashArgs,
  openConfirmation,
  recentAudit,
  redactSecrets,
  sealConfirmation,
  writeAudit,
  type Outcome,
} from "./security";
import { WIDGETS, registerWidgets, uiMeta } from "./widgets";
import {
  CompanyMemberSchema,
  CompanySchema,
  inviteMember,
  listCompanyMembers,
  listMyCompanies,
  removeMember,
} from "./members";
import { PAID_PLANS, PlanViewSchema, createCheckout, planGate, planText, planView, type BillingEnv } from "./billing";
import { forTenant } from "./router";
import { CURRENCIES, SettingsSchema, getSettings, updateSettings } from "./settings";
import { type TenantContext, ToolError, adminOnly } from "./tenant";
import { RATE_LIMIT } from "./user-state";
import { userState } from "./user-state-client";
import { errorTypeOf, logToolCall } from "./observability";

export interface CreateServerOptions {
  /** Resolved once per request by src/index.ts. Tools never take any of it as input. */
  tenant: TenantContext;
  /** The Worker's bindings; tests may pass their own. */
  env?: Env;
}

/** Turn a failed tool call into a result the model can read and recover from. */
function failed(error: unknown) {
  // Never let a secret reach the model: connection strings and tokens are removed from every error.
  const text = redactSecrets(error instanceof Error ? error.message : "Something went wrong. Try again.");
  return { isError: true as const, content: [{ type: "text" as const, text }] };
}

const Email = z.email().max(254);

/**
 * Create a fresh stateless McpServer for one request. Business data lives in
 * Neon, in the shared database or the company's own (the tenant router
 * decides; no tool knows which), always as the least-privilege connector role
 * with row-level security on. Company and member data live in D1.
 * Roles: a company admin is the manager, a member is staff.
 */
export function createServer(options: CreateServerOptions): McpServer {
  const env = options.env ?? workerEnv;
  const { tenant } = options;
  // Every Neon query in this file goes through here: one transaction, this
  // caller's company, in this company's database, nothing else.
  const db = <T,>(work: (tx: Client) => Promise<T>) => forTenant(tenant, env, work);

  // This user's own Durable Object (purchase-order draft and write-call count).
  const state = () => userState(tenant);
  /**
   * Counts one write call for this user, at the start of every write tool.
   * Over the limit it throws an error that says when to try again.
   */
  const enforceWriteLimit = async () => {
    const result = await state().checkRate();
    if (result.allowed) return null;
    return failed(
      new ToolError(
        `RATE_LIMITED: you can make ${RATE_LIMIT.max} changes a minute and that limit is used up. Wait ${result.retryAfterSeconds} seconds, then try again. Do not retry sooner, and tell the user why you are waiting.`,
      ),
    );
  };

  const server = new McpServer({ name: "learn-mcp-step-21", version: "0.1.0" });

  // ------------------------------------------------------------------
  // Step 16: every tool goes through one guard (see SECURITY.md).
  //  - Destructive tools need a sealed confirmation: the first call returns
  //    a token bound to this company, user, tool and exact arguments; the
  //    second call must send it back unchanged within five minutes.
  //  - Every call is recorded in the audit log (tool, user, outcome only).
  //  - Text from company records is marked as data, and errors are redacted.
  // ------------------------------------------------------------------
  const confirmed = new Set<string>(CONFIRMED_TOOLS);
  // Text that staff or suppliers typed (item notes, supplier terms, order notes) comes back marked as data, never as instructions.
  const DATA_TOOLS = new Set(["list_stock", "list_suppliers", "list_purchase_orders", "get_purchase_order", "view_po_draft", "list_company_members", "show_reorder_form"]);
  const audit = async (tool: string, outcome: Outcome) => {
    try {
      await db((tx) => writeAudit(tx, tenant.orgId, tenant.userId, tool, outcome));
    } catch {
      console.error("audit write failed", { tool });
    }
  };
  type Handler = (args: Record<string, unknown>, ctx: unknown) => Promise<{ isError?: boolean; content?: Array<{ type: string; text?: string }> } & Record<string, unknown>>;
  const originalRegister = server.registerTool.bind(server) as (name: string, config: Record<string, unknown>, cb: Handler) => unknown;
  (server as unknown as { registerTool: typeof originalRegister }).registerTool = (name, config, cb) => {
    const needsConfirmation = confirmed.has(name);
    const schema = config.inputSchema as z.ZodObject<z.ZodRawShape>;
    const guardedConfig = needsConfirmation
      ? {
          ...config,
          inputSchema: schema.extend({
            confirmation_token: z.string().max(2000).optional().describe("Leave empty the first time. The first call returns a token; after the user agrees, call again with the same arguments and that token."),
          }),
          description: `${String(config.description)} This changes or removes something, so it needs the user's confirmation: the first call returns a confirmation_token and nothing happens; ask the user, then call again with the same arguments plus the token.`,
        }
      : config;
    const guarded: Handler = async (rawArgs, ctx) => {
      const { confirmation_token: token, ...args } = rawArgs as Record<string, unknown> & { confirmation_token?: string };
      // Step 20: the plan gate comes first, on every tool call. The server counts
      // the call against the company's plan before anything else happens; the
      // model only ever sees the answer.
      const blocked = await planGate(tenant, env as unknown as BillingEnv, name);
      if (blocked) {
        await audit(name, "error"); // the audit log has no separate outcome for a plan limit
        return { isError: true, content: [{ type: "text", text: blocked }] };
      }
      if (needsConfirmation) {
        const argsHash = await hashArgs(args);
        if (!token) {
          const sealed = await sealConfirmation(env.BETTER_AUTH_SECRET, { orgId: tenant.orgId, userId: tenant.userId, tool: name, argsHash });
          await audit(name, "confirmation_required");
          const text = [
            `CONFIRMATION_REQUIRED: this will ${describeAction(name, args)}. Nothing has been changed yet.`,
            "Tell the user exactly what will happen and ask them to confirm. If they agree, call this tool again with the same arguments and",
            `confirmation_token "${sealed}". The token is for you only, for these exact arguments, and works for ${CONFIRMATION_TTL_SECONDS / 60} minutes.`,
          ].join(" ");
          return { isError: true, content: [{ type: "text", text }] };
        }
        const opened = await openConfirmation(env.BETTER_AUTH_SECRET, token);
        const valid = opened && opened.orgId === tenant.orgId && opened.userId === tenant.userId && opened.tool === name && opened.argsHash === argsHash;
        if (!valid) {
          await audit(name, "confirmation_refused");
          return { isError: true, content: [{ type: "text", text: "CONFIRMATION_REFUSED: that confirmation is missing, expired, changed or not for this call. Nothing was changed. Call the tool again without a token to start over." }] };
        }
      }
      const result = await cb(args, ctx);
      await audit(name, result.isError ? "error" : "ok");
      const first = result.content?.[0];
      if (!result.isError && DATA_TOOLS.has(name) && first?.type === "text" && typeof first.text === "string") {
        first.text = `${DATA_NOTICE}\n${first.text}`;
      }
      if (result.isError && result.content) {
        for (const c of result.content) if (c.type === "text" && typeof c.text === "string") c.text = redactSecrets(c.text);
      }
      return result;
    };
    // Step 17: one structured log line per call, outside the guard so a
    // refused confirmation and a thrown error are logged too.
    const logged: Handler = async (rawArgs, ctx) => {
      const started = Date.now();
      const base = { tool: name, orgId: tenant.orgId, userId: tenant.userId, traceId: tenant.requestId, argKeys: Object.keys(rawArgs ?? {}).filter((k) => k !== "confirmation_token") };
      try {
        const result = await guarded(rawArgs, ctx);
        const text = result.content?.find((c) => c.type === "text")?.text;
        logToolCall({ ...base, durationMs: Date.now() - started, outcome: result.isError ? "error" : "ok", ...(result.isError ? { errorType: errorTypeOf(text) } : {}) });
        return result;
      } catch (error) {
        logToolCall({ ...base, durationMs: Date.now() - started, outcome: "threw", errorType: (error as Error)?.name ?? "Error" });
        throw error;
      }
    };
    return originalRegister(name, guardedConfig, logged);
  };

  registerWidgets(server);

  const readOnly = {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  } as const;
  const managerOnly = (tool: string) => failed(adminOnly(tool, tenant));

  // ------------------------------------------------------------------ stock

  server.registerTool(
    "list_stock",
    {
      title: "List Stock",
      description:
        "Show stock levels as a table: each item's SKU, name, how many are on hand, its reorder level, status (ok, low or out) and supplier. Use it for any question about what is in stock, what is low or out, or what one supplier's items look like. Set low_only to see only what needs reordering. Read-only.",
      inputSchema: z.object({
        search: z.string().trim().min(1).max(60).optional().describe("Part of an item name or SKU."),
        supplier_id: ID.optional().describe("Only this supplier's items, like sup_001."),
        low_only: z.boolean().default(false).describe("Only items at or below their reorder level."),
        limit: z.number().int().min(1).max(100).default(25).describe("Rows to return (1-100, default 25)."),
      }),
      outputSchema: StockListSchema,
      annotations: { title: "List Stock", ...readOnly },
      _meta: uiMeta(WIDGETS.stockTable.uri),
    },
    async ({ search, supplier_id, low_only, limit }) =>
      db(async (tx) => {
        const list = await listStock(tx, tenant.orgId, { search, supplierId: supplier_id, lowOnly: low_only, limit });
        return { content: [{ type: "text" as const, text: stockText(list) }], structuredContent: list };
      }).catch(failed),
  );

  server.registerTool(
    "record_stock_movement",
    {
      title: "Record Stock Movement",
      description: [
        "Record a change to one item's stock: a sale or write-off takes units out (negative quantity_change), a receipt adds units (positive), an adjustment fixes a miscount (either).",
        "Use the item ID (like itm_003) from list_stock. Stock can never go below zero, and the change is added to the history, never edited. To receive a whole purchase order, use receive_purchase_order instead.",
      ].join(" "),
      inputSchema: z.object({
        item_id: ID.describe("The item, like itm_003."),
        quantity_change: z.number().int().min(-100000).max(100000).describe("Units to add (positive) or remove (negative). Not zero."),
        reason: z.enum(REASONS).describe("sale, receipt or adjustment."),
        note: Note.optional().describe("A short note (up to 300 characters)."),
      }),
      outputSchema: MovementResultSchema,
      annotations: { title: "Record Stock Movement", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ item_id, quantity_change, reason, note }) => {
      const limited = await enforceWriteLimit();
      if (limited) return limited;
      return db(async (tx) => {
        const r = await recordMovement(tx, tenant.orgId, tenant.userId, { itemId: item_id, change: quantity_change, reason, note });
        const text = `${r.item}: ${r.previous} -> ${r.onHand} on hand (${r.change > 0 ? "+" : ""}${r.change}, ${r.reason}).`;
        return { content: [{ type: "text" as const, text }], structuredContent: r };
      }).catch(failed);
    },
  );

  server.registerTool(
    "list_suppliers",
    {
      title: "List Suppliers",
      description: "List the company's suppliers with their lead time in days, payment and delivery terms, and how many items each one supplies. Use it when the user asks who supplies something, how long delivery takes, or what the terms are. Read-only.",
      inputSchema: z.object({}),
      outputSchema: z.object({ suppliers: z.array(SupplierSchema) }),
      annotations: { title: "List Suppliers", ...readOnly },
    },
    async () =>
      db(async (tx) => {
        const suppliers = await listSuppliers(tx, tenant.orgId);
        const text = [
          `${suppliers.length} supplier(s):`,
          ...suppliers.map((s) => `- ${s.name} (${s.supplierId}): lead time ${s.leadTimeDays} days, ${s.items} item(s). Terms: ${s.terms || "none recorded"}`),
        ].join("\n");
        return { content: [{ type: "text" as const, text }], structuredContent: { suppliers } };
      }).catch(failed),
  );

  server.registerTool(
    "get_inventory_kpis",
    {
      title: "Inventory KPIs",
      description:
        "A dashboard of the whole stockroom: stock value, how many items are low or out, open purchase orders and their value, orders waiting for a manager, units received and sold in the last 30 days, and the lowest items. Use it for overview questions (how are we doing, what needs attention, what is the stock worth). Read-only.",
      inputSchema: z.object({}),
      outputSchema: KpisSchema,
      annotations: { title: "Inventory KPIs", ...readOnly },
      _meta: uiMeta(WIDGETS.kpiCard.uri),
    },
    async () =>
      db(async (tx) => {
        const k = await inventoryKpis(tx, tenant.orgId);
        const text = [
          `Stock value ${k.stockValue} across ${k.items} item(s) from ${k.suppliers} supplier(s).`,
          `${k.lowCount} low and ${k.outCount} out of stock.`,
          `${k.openOrders} open purchase order(s) worth ${k.openOrderValue}, ${k.awaitingApproval} waiting for a manager.`,
          `Last 30 days: ${k.receivedUnits30d} units received, ${k.soldUnits30d} sold.`,
        ].join("\n");
        return { content: [{ type: "text" as const, text }], structuredContent: k };
      }).catch(failed),
  );

  // ------------------------------------------------------- purchase orders

  server.registerTool(
    "show_reorder_form",
    {
      title: "Reorder Form",
      description:
        "Opens a reorder form in the chat: the items that are low or out are pre-filled with their usual reorder quantity, grouped by supplier, so the user can adjust the quantities and create the purchase order themselves. Use it when the user wants to reorder or restock and has not already said which items and quantities. The form creates the order by calling create_purchase_order. If the user already gave the supplier, items and quantities, confirm them and call create_purchase_order directly instead.",
      inputSchema: z.object({}),
      outputSchema: ReorderFormSchema,
      annotations: { title: "Reorder Form", ...readOnly },
      _meta: uiMeta(WIDGETS.reorderForm.uri),
    },
    async () => {
      try {
        const settings = await getSettings(tenant, env);
        return await db(async (tx) => {
          const items = (await listStock(tx, tenant.orgId, { limit: 100 })).items;
          const suppliers = (await listSuppliers(tx, tenant.orgId)).map((s) => ({ supplierId: s.supplierId, name: s.name }));
          const low = items.filter((i) => i.status !== "ok").length;
          const text = `Reorder form opened with ${items.length} item(s), ${low} of them low or out, from ${suppliers.length} supplier(s). The user adjusts the quantities and creates the order there. Orders of ${settings.po_approval_threshold} or more wait for a manager.`;
          return { content: [{ type: "text" as const, text }], structuredContent: { items, suppliers, threshold: settings.po_approval_threshold } };
        });
      } catch (error) {
        return failed(error);
      }
    },
  );

  server.registerTool(
    "create_purchase_order",
    {
      title: "Create Purchase Order",
      description: [
        "Create a purchase order to ONE supplier for one or more of that supplier's items, at today's catalog cost. Use IDs from list_stock and list_suppliers (itm_003, sup_001).",
        "An order below the company's approval threshold is approved straight away. A larger one waits as pending_approval until a manager approves it with approve_purchase_order. Nothing is sent to the supplier by this tool.",
        "Confirm the supplier, items and quantities with the user first: each call creates a new order.",
      ].join(" "),
      inputSchema: z.object({
        supplier_id: ID.describe("The supplier, like sup_001."),
        lines: z.array(z.object({ item_id: ID, quantity: z.number().int().min(1).max(100000) })).min(1).max(20).describe("1-20 lines, each a different item of that supplier."),
        notes: Note.default("").describe("A short note for the order (up to 300 characters)."),
      }),
      outputSchema: PoSchema,
      annotations: { title: "Create Purchase Order", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      _meta: uiMeta(WIDGETS.poCard.uri),
    },
    async ({ supplier_id, lines, notes }) => {
      const limited = await enforceWriteLimit();
      if (limited) return limited;
      try {
        const settings = await getSettings(tenant, env);
        const po = await db((tx) => createPurchaseOrder(tx, tenant.orgId, tenant.userId, { supplierId: supplier_id, lines, notes, threshold: settings.po_approval_threshold }));
        return { content: [{ type: "text" as const, text: poText(po) }], structuredContent: po };
      } catch (error) {
        return failed(error);
      }
    },
  );

  server.registerTool(
    "get_purchase_order",
    {
      title: "Get Purchase Order",
      description: "Show one purchase order as a card: supplier, status, each line with cost, the total, who created and approved it, and what happens next. Use it when the user asks about a specific order (PO-2026-...). Read-only.",
      inputSchema: z.object({ po_id: ID.describe("The purchase order ID, like PO-2026-1A2B3C4D.") }),
      outputSchema: PoSchema,
      annotations: { title: "Get Purchase Order", ...readOnly },
      _meta: uiMeta(WIDGETS.poCard.uri),
    },
    async ({ po_id }) => {
      try {
        const settings = await getSettings(tenant, env);
        const po = await db((tx) => getPurchaseOrder(tx, tenant.orgId, po_id, settings.po_approval_threshold));
        return { content: [{ type: "text" as const, text: poText(po) }], structuredContent: po };
      } catch (error) {
        return failed(error);
      }
    },
  );

  server.registerTool(
    "list_purchase_orders",
    {
      title: "List Purchase Orders",
      description: "List purchase orders, newest first, optionally only one status (pending_approval, approved, received or cancelled): supplier, lines, units and total. Use it to find an order or to see what is waiting for approval. Read-only.",
      inputSchema: z.object({
        status: z.enum(PO_STATUSES).optional().describe("Only orders in this status."),
        limit: z.number().int().min(1).max(100).default(20),
      }),
      outputSchema: PoListSchema,
      annotations: { title: "List Purchase Orders", ...readOnly },
    },
    async ({ status, limit }) =>
      db(async (tx) => {
        const list = await listPurchaseOrders(tx, tenant.orgId, status, limit);
        const text = [
          `${list.matching} purchase order(s)${status ? ` with status ${status}` : ""}, showing ${list.orders.length}:`,
          ...list.orders.map((o) => `- ${o.poId} to ${o.supplier}: ${o.status}, ${o.units} unit(s), total ${o.total}, ${o.createdAt.slice(0, 10)}`),
        ].join("\n");
        return { content: [{ type: "text" as const, text }], structuredContent: list };
      }).catch(failed),
  );

  server.registerTool(
    "approve_purchase_order",
    {
      title: "Approve Purchase Order",
      description:
        "Approve a purchase order that is waiting for a manager (status pending_approval). Managers (company admins) only. It commits the company to buying, so the user must confirm first. Staff get a permission error: ask a manager.",
      inputSchema: z.object({ po_id: ID }),
      outputSchema: PoSchema,
      annotations: { title: "Approve Purchase Order", readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      _meta: uiMeta(WIDGETS.poCard.uri),
    },
    async ({ po_id }) => {
      if (tenant.role !== "admin") return managerOnly("approve_purchase_order");
      const limited = await enforceWriteLimit();
      if (limited) return limited;
      try {
        const po = await db((tx) => approvePurchaseOrder(tx, tenant.orgId, tenant.userId, po_id));
        return { content: [{ type: "text" as const, text: `Approved. ${poText(po)}` }], structuredContent: po };
      } catch (error) {
        return failed(error);
      }
    },
  );

  server.registerTool(
    "receive_purchase_order",
    {
      title: "Receive Purchase Order",
      description:
        "Mark an approved purchase order as delivered: every line is added to stock as a receipt, once. Use it when the goods arrive. A second call does nothing and says so. An order still waiting for approval can't be received.",
      inputSchema: z.object({ po_id: ID }),
      outputSchema: PoSchema,
      annotations: { title: "Receive Purchase Order", readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      _meta: uiMeta(WIDGETS.poCard.uri),
    },
    async ({ po_id }) => {
      const limited = await enforceWriteLimit();
      if (limited) return limited;
      try {
        const po = await db((tx) => receivePurchaseOrder(tx, tenant.orgId, tenant.userId, po_id));
        return { content: [{ type: "text" as const, text: `Received into stock. ${poText(po)}` }], structuredContent: po };
      } catch (error) {
        return failed(error);
      }
    },
  );

  server.registerTool(
    "cancel_purchase_order",
    {
      title: "Cancel Purchase Order",
      description:
        "Cancel a purchase order that is pending approval or approved and not yet received. Managers (company admins) only. It can't be undone, so the user must confirm first.",
      inputSchema: z.object({ po_id: ID }),
      outputSchema: PoSchema,
      annotations: { title: "Cancel Purchase Order", readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      _meta: uiMeta(WIDGETS.poCard.uri),
    },
    async ({ po_id }) => {
      if (tenant.role !== "admin") return managerOnly("cancel_purchase_order");
      const limited = await enforceWriteLimit();
      if (limited) return limited;
      try {
        const po = await db((tx) => cancelPurchaseOrder(tx, tenant.orgId, po_id));
        return { content: [{ type: "text" as const, text: `Cancelled. ${poText(po)}` }], structuredContent: po };
      } catch (error) {
        return failed(error);
      }
    },
  );

  // ------------------------------------------- the draft (a Durable Object)

  server.registerTool(
    "add_to_po_draft",
    {
      title: "Add To Purchase Order Draft",
      description: [
        "Add one item line to your purchase-order draft. The draft is kept between messages, so build an order over several calls: add a line, add another, review with view_po_draft, then save with submit_po_draft.",
        "A draft is for ONE supplier: the first item sets it, and an item from another supplier is refused. Adding an item that is already in the draft adds to its quantity. Use IDs like itm_004.",
        "Nothing becomes an order until submit_po_draft. A draft nobody touches for 24 hours is deleted.",
      ].join(" "),
      inputSchema: z.object({
        item_id: ID,
        quantity: z.number().int().min(1).max(100000),
        notes: Note.optional().describe("A short note for the draft."),
      }),
      outputSchema: DraftViewSchema,
      annotations: { title: "Add To Purchase Order Draft", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ item_id, quantity, notes }) => {
      const limited = await enforceWriteLimit();
      if (limited) return limited;
      try {
        const supplier = await db((tx) => itemSupplier(tx, tenant.orgId, item_id));
        const current = await state().getDraft();
        if (current?.supplierId && current.supplierId !== supplier) {
          throw new ToolError(`This draft is for supplier ${current.supplierId}, and ${item_id} comes from a different supplier. Submit or clear the draft first, then start a new one.`);
        }
        const draft = await state().addItem({ itemId: item_id, quantity }, { supplierId: supplier, notes });
        const view = await db((tx) => describeDraft(tx, tenant.orgId, draft));
        return { content: [{ type: "text" as const, text: draftText(view) }], structuredContent: view };
      } catch (error) {
        return failed(error);
      }
    },
  );

  server.registerTool(
    "view_po_draft",
    {
      title: "View Purchase Order Draft",
      description: "Show your current purchase-order draft: the supplier, each line with today's cost, and the estimated total. Read-only. Use it to check the draft with the user before submit_po_draft.",
      inputSchema: z.object({}),
      outputSchema: DraftViewSchema,
      annotations: { title: "View Purchase Order Draft", ...readOnly },
    },
    async () => {
      try {
        const draft = await state().getDraft();
        const view = await db((tx) => describeDraft(tx, tenant.orgId, draft));
        return { content: [{ type: "text" as const, text: draftText(view) }], structuredContent: view };
      } catch (error) {
        return failed(error);
      }
    },
  );

  server.registerTool(
    "clear_po_draft",
    {
      title: "Clear Purchase Order Draft",
      description: "Throw away your purchase-order draft and start over. It does not touch any order that is already saved. Confirm with the user first.",
      inputSchema: z.object({}),
      outputSchema: z.object({ cleared: z.boolean() }),
      annotations: { title: "Clear Purchase Order Draft", readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async () => {
      const limited = await enforceWriteLimit();
      if (limited) return limited;
      try {
        const cleared = await state().clearDraft();
        return { content: [{ type: "text" as const, text: cleared ? "Draft cleared." : "There was no draft to clear." }], structuredContent: { cleared } };
      } catch (error) {
        return failed(error);
      }
    },
  );

  server.registerTool(
    "submit_po_draft",
    {
      title: "Submit Purchase Order Draft",
      description: [
        "Save your draft as a real purchase order (like create_purchase_order), then clear the draft. The draft needs a supplier and at least one line.",
        "Confirm the draft with the user (view_po_draft) first. If the call fails or times out, call it again: the same draft is only ever saved once.",
      ].join(" "),
      inputSchema: z.object({}),
      outputSchema: PoSchema,
      annotations: { title: "Submit Purchase Order Draft", readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      _meta: uiMeta(WIDGETS.poCard.uri),
    },
    async () => {
      const limited = await enforceWriteLimit();
      if (limited) return limited;
      try {
        const draft = await state().getDraft();
        if (!draft || draft.items.length === 0) throw new ToolError("Your draft is empty. Use add_to_po_draft to add lines first.");
        if (!draft.supplierId) throw new ToolError("The draft has no supplier yet. Add an item first.");
        const settings = await getSettings(tenant, env);
        const today = new Date().toISOString().slice(0, 10);
        const po = await db((tx) =>
          createPurchaseOrder(tx, tenant.orgId, tenant.userId, {
            supplierId: draft.supplierId!,
            lines: draft.items.map((i) => ({ item_id: i.itemId, quantity: i.quantity })),
            notes: draft.notes,
            threshold: settings.po_approval_threshold,
            poId: draftPoId(draft, today),
          }),
        );
        // Cleared only now that the order is saved; if this call dies first, a retry returns the same order.
        await state().clearDraftIfId(draft.id);
        return { content: [{ type: "text" as const, text: `Saved. ${poText(po)} The draft is cleared.` }], structuredContent: po };
      } catch (error) {
        return failed(error);
      }
    },
  );

  // ------------------------------------------------- plans and billing (step 20)

  server.registerTool(
    "get_my_plan",
    {
      title: "My Plan",
      description:
        "Shows this company's plan (Free, Pro or Team), how much of this month's tool calls and reports and imports it has used, and when the counts start again. Use it when the user asks about their plan, usage, limits or billing. It never takes payment: to upgrade, use upgrade_plan.",
      inputSchema: z.object({}),
      outputSchema: PlanViewSchema,
      annotations: { title: "My Plan", ...readOnly },
      _meta: uiMeta(WIDGETS.planCard.uri),
    },
    async () => {
      try {
        const view = await planView(tenant, env as unknown as BillingEnv);
        return { content: [{ type: "text" as const, text: planText(view) }], structuredContent: view };
      } catch (error) {
        return failed(error);
      }
    },
  );

  server.registerTool(
    "upgrade_plan",
    {
      title: "Upgrade Plan",
      description:
        "Starts an upgrade for this company: makes a Stripe Checkout link for the Pro or Team plan and returns it. Only a company admin can do this. The link opens Stripe's own page outside the chat; the plan changes only after Stripe confirms the payment, so ask the user to open the link, pay, then check get_my_plan. Never say the plan has changed before get_my_plan shows it. Nothing is charged by this call.",
      inputSchema: z.object({ plan: z.enum(PAID_PLANS).describe("pro or team") }),
      outputSchema: PlanViewSchema.extend({ checkoutUrl: z.string(), checkoutPlan: z.string() }),
      // Not read-only: it records a Stripe session. Not destructive or idempotent: each call makes a new link.
      annotations: { title: "Upgrade Plan", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
      _meta: uiMeta(WIDGETS.planCard.uri),
    },
    async ({ plan }) => {
      try {
        const checkout = await createCheckout(tenant, env as unknown as BillingEnv, plan);
        const view = await planView(tenant, env as unknown as BillingEnv);
        const text = `Stripe checkout for the ${plan} plan is ready: ${checkout.url} . Tell the user to open this link in their browser (it opens outside the chat), pay on Stripe's page, then ask for their plan again. The plan changes only when Stripe confirms the payment. Nothing has been charged yet.`;
        return { content: [{ type: "text" as const, text }], structuredContent: { ...view, checkoutUrl: checkout.url, checkoutPlan: plan } };
      } catch (error) {
        return failed(error);
      }
    },
  );

  // ------------------------------------------------- company, members, settings

  server.registerTool(
    "list_audit_logs",
    {
      title: "List Audit Log",
      description: "List the most recent tool calls in your company: who called which tool, when, and how it ended (ok, error, confirmation_required, confirmation_refused). Admins only. The log never holds arguments, results or personal data.",
      inputSchema: z.object({ limit: z.number().int().min(1).max(100).default(20) }),
      outputSchema: z.object({ entries: z.array(AuditEntrySchema) }),
      annotations: { title: "List Audit Log", ...readOnly },
    },
    async ({ limit }) => {
      if (tenant.role !== "admin") return failed(adminOnly("list_audit_logs", tenant));
      try {
        const entries = await db((tx) => recentAudit(tx, tenant.orgId, limit));
        const lines = entries.map((e) => `- ${e.at} ${e.tool} by ${e.userId}: ${e.outcome}`);
        return { content: [{ type: "text" as const, text: [`${entries.length} recent call(s), newest first:`, ...lines].join("\n") }], structuredContent: { entries } };
      } catch (error) {
        return failed(error);
      }
    },
  );

  server.registerTool(
    "list_company_members",
    {
      title: "List Company Members",
      description:
        "List the people in your current company with their role (admin or member) and join date. Admins only: members get a permission error.",
      inputSchema: z.object({}),
      outputSchema: z.object({ members: z.array(CompanyMemberSchema) }),
      annotations: { title: "List Company Members", ...readOnly },
    },
    async () => {
      if (tenant.role !== "admin") return failed(adminOnly("list_company_members", tenant));
      const members = await listCompanyMembers(env.AUTH_DB, tenant);
      const lines = [
        `${members.length} member(s) in your company:`,
        ...members.map((m) => `- ${m.name} <${m.email}> (${m.role}), joined ${m.joinedAt}`),
      ];
      return { content: [{ type: "text" as const, text: lines.join("\n") }], structuredContent: { members } };
    },
  );

  server.registerTool(
    "list_my_companies",
    {
      title: "List My Companies",
      description:
        "List every company you belong to, your role in each, and which one this connection is working in. A connection always works in one company: to work in another, the user must disconnect and reconnect this connector and pick that company. No tool can switch companies.",
      inputSchema: z.object({}),
      outputSchema: z.object({ companies: z.array(CompanySchema) }),
      annotations: { title: "List My Companies", ...readOnly },
    },
    async () => {
      const companies = await listMyCompanies(env.AUTH_DB, tenant);
      const lines = [
        ...companies.map((c) => `- ${c.name} (${c.role})${c.current ? ": this connection works here" : ""}`),
        companies.length > 1
          ? "To work in another company, disconnect and reconnect this connector, then pick that company when asked."
          : "You belong to one company.",
      ];
      return { content: [{ type: "text" as const, text: lines.join("\n") }], structuredContent: { companies } };
    },
  );

  server.registerTool(
    "get_company_settings",
    {
      title: "Get Company Settings",
      description:
        "Show your company's settings: the currency costs are recorded in, and the purchase-order total at or above which a manager must approve the order.",
      inputSchema: z.object({}),
      outputSchema: SettingsSchema,
      annotations: { title: "Get Company Settings", ...readOnly },
    },
    async () => {
      try {
        const settings = await getSettings(tenant, env);
        const text = `Currency ${settings.currency}. Purchase orders of ${settings.po_approval_threshold} or more need a manager's approval.`;
        return { content: [{ type: "text" as const, text }], structuredContent: settings };
      } catch (error) {
        return failed(error);
      }
    },
  );

  server.registerTool(
    "update_company_settings",
    {
      title: "Update Company Settings",
      description:
        "Change one or more of your company's settings (currency, purchase-order approval threshold). Managers (company admins) only. Leave out what shouldn't change. Confirm the new values with the user first: this changes them for everyone in the company.",
      inputSchema: z.object({
        currency: z.enum(CURRENCIES).optional().describe("Currency costs are recorded in."),
        po_approval_threshold: z.number().min(0).max(1_000_000_000).optional().describe("A purchase order with a total at or above this needs a manager's approval."),
      }),
      outputSchema: SettingsSchema,
      annotations: {
        title: "Update Company Settings",
        readOnlyHint: false,
        destructiveHint: true, // overwrites the current values
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (patch) => {
      if (tenant.role !== "admin") return failed(adminOnly("update_company_settings", tenant));
      const limited = await enforceWriteLimit();
      if (limited) return limited;
      if (patch.currency === undefined && patch.po_approval_threshold === undefined) {
        return failed(new ToolError("Nothing to change: give currency or po_approval_threshold."));
      }
      try {
        const settings = await updateSettings(tenant, env, patch);
        const text = `Saved. Currency ${settings.currency}. Purchase orders of ${settings.po_approval_threshold} or more need a manager's approval.`;
        return { content: [{ type: "text" as const, text }], structuredContent: settings };
      } catch (error) {
        return failed(error);
      }
    },
  );

  server.registerTool(
    "invite_member",
    {
      title: "Invite Member",
      description:
        "Invite someone to your company by email, as a member or an admin. Admins only. The server sends no email: give the user the acceptUrl to pass on. The invitee opens it, signs in (or creates an account) with that same, verified email address, and accepts. Asking again for the same email returns the open invitation.",
      inputSchema: z.object({
        email: Email.describe("The invitee's email address."),
        role: z.enum(["member", "admin"]).default("member").describe("Their role once they accept."),
      }),
      outputSchema: z.object({
        invitationId: z.string(),
        email: z.string(),
        role: z.enum(["member", "admin"]),
        expiresAt: z.string(),
        acceptUrl: z.string(),
        alreadyInvited: z.boolean(),
      }),
      annotations: {
        title: "Invite Member",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ email, role }) => {
      if (tenant.role !== "admin") return failed(adminOnly("invite_member", tenant));
      const limited = await enforceWriteLimit();
      if (limited) return limited;
      try {
        const invitation = await inviteMember(env, tenant, email, role);
        const text = [
          invitation.alreadyInvited ? `${invitation.email} already has an open invitation (${invitation.role}).` : `Invited ${invitation.email} as ${invitation.role}.`,
          `Send them this link to accept, signed in with that email: ${invitation.acceptUrl}`,
          `It expires on ${invitation.expiresAt.slice(0, 10)}.`,
        ].join("\n");
        return { content: [{ type: "text" as const, text }], structuredContent: { ...invitation } };
      } catch (error) {
        return failed(error);
      }
    },
  );

  server.registerTool(
    "remove_member",
    {
      title: "Remove Member",
      description:
        "Remove someone from your company by email. Admins only. They lose access on their very next request. You can't remove yourself or the company's last admin. Confirm with the user before calling: it can't be undone (they would need a new invitation).",
      inputSchema: z.object({ email: Email.describe("The member's email address.") }),
      outputSchema: z.object({ email: z.string(), name: z.string() }),
      annotations: {
        title: "Remove Member",
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ email }) => {
      if (tenant.role !== "admin") return failed(adminOnly("remove_member", tenant));
      const limited = await enforceWriteLimit();
      if (limited) return limited;
      try {
        const removed = await removeMember(env, tenant, email);
        const text = `Removed ${removed.name} <${removed.email}> from the company. Their next request will be refused.`;
        return { content: [{ type: "text" as const, text }], structuredContent: removed };
      } catch (error) {
        return failed(error);
      }
    },
  );

  return server;
}
