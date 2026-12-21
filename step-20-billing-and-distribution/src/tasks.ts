/**
 * The MCP Tasks extension (`io.modelcontextprotocol/tasks`) in front of the
 * step 13 report Workflow (step 14).
 *
 * The SDK has no runtime for this extension, so this module answers its few
 * messages itself, before the MCP handler sees them:
 *   - tools/call generate_sales_report, from a client that declared the
 *     extension, starts a run and returns a task handle (resultType "task");
 *   - tasks/get, tasks/update and tasks/cancel work on that handle.
 * Every other message, and generate_sales_report from a client without the
 * extension, goes on to the normal MCP handler, so the step 13 tools stay the
 * fallback.
 *
 * The task ID is the report run ID, which is also the Workflow instance ID.
 * Every lookup is made in the caller's own company, so another company's task
 * ID gets the same "not found" as one that never existed.
 */
import { z } from "zod";
import { forTenant, type RouterEnv } from "./router";
import { type RunDetail, RUN_ID, CONFIRM_EVENT, cancelRun, reportWorkflow, runDetail, startReportRun } from "./sales-report";
import { type TenantContext, ToolError } from "./tenant";
import { userState } from "./user-state-client";

export const TASKS_EXTENSION = "io.modelcontextprotocol/tasks";
/** The key of the one question a task can ask: "run this large report?". */
export const CONFIRM_KEY = "confirm-large-report";
const POLL_MS = 2000;
const TTL_MS = 7 * 24 * 60 * 60 * 1000;
const INVALID_PARAMS = -32602;

type Json = Record<string, unknown>;
type Env = RouterEnv & { AUTH_DB: D1Database };

const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);

/** Did the client say, in this request's _meta, that it understands Tasks? */
export function clientSupportsTasks(message: Json): boolean {
  const params = message.params;
  if (!isObject(params) || !isObject(params._meta)) return false;
  const caps = params._meta["io.modelcontextprotocol/clientCapabilities"];
  if (!isObject(caps) || !isObject(caps.extensions)) return false;
  return TASKS_EXTENSION in caps.extensions;
}

/** The task fields every task result carries. */
function base(run: RunDetail) {
  return {
    taskId: run.runId,
    statusMessage: run.progressMessage ?? undefined,
    createdAt: run.createdAt,
    lastUpdatedAt: run.updatedAt,
    ttlMs: TTL_MS,
    pollIntervalMs: POLL_MS,
  };
}

/** Map a report run (and what its Workflow says) to a task's status. */
export function taskOf(run: RunDetail): Json {
  const t = base(run);
  switch (run.status) {
    case "published":
      return {
        ...t,
        status: "completed",
        statusMessage: "Published.",
        result: {
          content: [{ type: "text", text: `Sales report ${run.runId} is published: ${JSON.stringify(run.report)}` }],
          structuredContent: { runId: run.runId, status: "published", report: run.report },
        },
      };
    case "refused":
    case "expired":
      return { ...t, status: "failed", error: { code: -32000, message: run.refusalReason ?? "The report was stopped." } };
    case "cancelled":
      return { ...t, status: "cancelled", statusMessage: run.refusalReason ?? "Cancelled." };
    case "input_required":
      return {
        ...t,
        status: "input_required",
        inputRequests: {
          [CONFIRM_KEY]: {
            method: "elicitation/create",
            params: {
              mode: "form",
              message: run.inputMessage ?? "Do you want to run this large report?",
              requestedSchema: {
                type: "object",
                properties: { confirm: { type: "boolean", title: "Run this report" } },
                required: ["confirm"],
              },
            },
          },
        },
      };
    default: {
      // The Workflow itself ended badly (a step ran out of retries): say so, not "working" forever.
      if (run.workflowStatus === "errored") {
        return { ...t, status: "failed", error: { code: -32000, message: run.error ?? "The report failed. Start a new one." } };
      }
      if (run.workflowStatus === "terminated") return { ...t, status: "cancelled" };
      const waiting = run.status === "awaiting_approval";
      return {
        ...t,
        status: "working",
        statusMessage: waiting ? "Draft ready. An admin must approve it with approve_report before it is published." : t.statusMessage,
      };
    }
  }
}

function ok(id: unknown, result: Json): Response {
  return Response.json({ jsonrpc: "2.0", id, result });
}

function rpcError(id: unknown, code: number, message: string): Response {
  return Response.json({ jsonrpc: "2.0", id, error: { code, message } });
}

const NOT_FOUND = "Task not found.";

const StartArgs = z.object({ year: z.number().int().min(2000).max(2100), years: z.number().int().min(1).max(3).default(1) });

/**
 * Answer a Tasks message, or return null so the normal MCP handler takes it.
 * `tenant` is the verified caller: company, user and role come from the token
 * and the database, never from the message.
 */
export async function handleTaskMessage(request: Request, tenant: TenantContext, env: Env): Promise<Response | null> {
  if (request.method !== "POST") return null;
  let message: unknown;
  try {
    message = await request.clone().json();
  } catch {
    return null;
  }
  if (!isObject(message) || typeof message.method !== "string") return null;
  const { id, method } = message;
  const params = isObject(message.params) ? message.params : {};
  const db = <T,>(work: (tx: import("pg").Client) => Promise<T>) => forTenant(tenant, env, work);

  // generate_sales_report from a client that understands Tasks: return a handle at once.
  if (method === "tools/call" && params.name === "generate_sales_report" && clientSupportsTasks(message)) {
    const args = StartArgs.safeParse(params.arguments ?? {});
    if (!args.success) return rpcError(id, INVALID_PARAMS, "generate_sales_report needs a year (like 2026) and, optionally, years from 1 to 3.");
    try {
      const rate = await userState(tenant).checkRate();
      if (!rate.allowed) {
        return rpcError(id, -32000, `RATE_LIMITED: you can make a limited number of changes a minute and that limit is used up. Wait ${rate.retryAfterSeconds} seconds, then try again.`);
      }
      const runId = await startReportRun(tenant, db, args.data.year, args.data.years);
      const run = await db((tx) => runDetail(tx, tenant.orgId, runId));
      return ok(id, { resultType: "task", ...taskOf({ ...run, status: "queued", progressMessage: "Queued." }) });
    } catch (error) {
      return rpcError(id, -32000, error instanceof ToolError ? error.message : "The report could not be started. Try again in a moment.");
    }
  }

  if (method !== "tasks/get" && method !== "tasks/update" && method !== "tasks/cancel") return null;

  const taskId = params.taskId;
  if (typeof taskId !== "string" || !RUN_ID.test(taskId)) return rpcError(id, INVALID_PARAMS, NOT_FOUND);
  let run: RunDetail;
  try {
    // Looked up inside the caller's company: another company's ID is simply not found.
    run = await db((tx) => runDetail(tx, tenant.orgId, taskId));
  } catch {
    return rpcError(id, INVALID_PARAMS, NOT_FOUND);
  }

  if (method === "tasks/get") return ok(id, { resultType: "complete", ...taskOf(run) });

  if (method === "tasks/cancel") {
    // The person who started it, or an admin of the company, may cancel.
    if (run.startedBy !== tenant.userId && tenant.role !== "admin") {
      return rpcError(id, INVALID_PARAMS, "Only the person who started this task, or an admin, can cancel it.");
    }
    if (!run.finished) {
      await db((tx) => cancelRun(tx, tenant.orgId, taskId, "The task was cancelled."));
      try {
        await (await reportWorkflow().get(taskId)).terminate();
      } catch {
        // Already ended or gone: the run is marked cancelled either way.
      }
    }
    return ok(id, { resultType: "complete" });
  }

  // tasks/update: the answer to the one question, from the person who started the task.
  if (run.startedBy !== tenant.userId) return rpcError(id, INVALID_PARAMS, NOT_FOUND);
  if (run.status !== "input_required") return ok(id, { resultType: "complete" });
  const responses = isObject(params.inputResponses) ? params.inputResponses : {};
  const answer = responses[CONFIRM_KEY];
  if (answer === undefined) return ok(id, { resultType: "complete" });
  const accept = isObject(answer) && answer.action === "accept" && isObject(answer.content) && answer.content.confirm === true;
  try {
    await (await reportWorkflow().get(taskId)).sendEvent({ type: CONFIRM_EVENT, payload: { userId: tenant.userId, accept } });
  } catch {
    return rpcError(id, -32000, "The answer could not be delivered. Try again in a moment.");
  }
  return ok(id, { resultType: "complete" });
}

/** Add the Tasks extension to the capabilities a server/discover response lists. */
export async function advertiseTasks(response: Response): Promise<Response> {
  try {
    const type = response.headers.get("content-type") ?? "";
    const text = await response.clone().text();
    const patch = (raw: string): string => {
      const json = JSON.parse(raw) as { result?: { capabilities?: { extensions?: Json } } };
      const caps = json.result?.capabilities;
      if (!caps) return raw;
      caps.extensions = { ...(caps.extensions ?? {}), [TASKS_EXTENSION]: {} };
      return JSON.stringify(json);
    };
    let body: string;
    if (type.includes("text/event-stream")) {
      body = text.split("\n").map((l) => (l.startsWith("data: ") ? `data: ${patch(l.slice(6))}` : l)).join("\n");
    } else {
      body = patch(text);
    }
    const headers = new Headers(response.headers);
    headers.delete("content-length");
    return new Response(body, { status: response.status, headers });
  } catch {
    return response;
  }
}
