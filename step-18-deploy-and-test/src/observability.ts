/**
 * Structured logs and spans (step 17). See OBSERVABILITY.md for where to look.
 *
 * Two rules keep these logs safe to keep and search:
 *  - They hold IDs, names, timings and error types only. Never tool
 *    arguments, never result text, never emails or names.
 *  - Anything free-form (an error message) goes through redactSecrets first.
 *
 * One JSON object per line, so Workers Logs can filter and count by field
 * (for example `tool = "create_order" AND outcome = "error"`).
 */
import { redactSecrets } from "./security";

export type CallOutcome = "ok" | "error" | "threw";

export interface ToolCallLog {
  /** The MCP tool name. */
  tool: string;
  orgId: string;
  userId: string;
  /** One ID per request (the cf-ray header), shared by every log line and span of the call. */
  traceId: string;
  durationMs: number;
  outcome: CallOutcome;
  /** A short code such as CONFIRMATION_REQUIRED, RATE_LIMITED or TypeError. Never the message. */
  errorType?: string;
  /** The names of the arguments the model sent, never their values. */
  argKeys: string[];
}

/** The first word of a recoverable error ("RATE_LIMITED: ...") or a generic label. */
export function errorTypeOf(text: string | undefined): string {
  const code = /^([A-Z][A-Z_]{3,}):/.exec(text ?? "");
  return code ? code[1] : "tool_error";
}

/** One structured line per tool call. */
export function logToolCall(entry: ToolCallLog): void {
  console.log(JSON.stringify({ event: "tool_call", ...entry }));
}

export interface SpanLog {
  event: "span";
  name: string;
  traceId: string;
  durationMs: number;
  ok: boolean;
  /** Only the error's class name or database code, never its message. */
  errorType?: string;
}

/**
 * Time one piece of work (a database transaction, a queue send, a workflow
 * start) and log it under the request's trace ID. The work's result and
 * errors pass through untouched.
 */
export async function withSpan<T>(name: string, traceId: string | undefined, work: () => Promise<T>): Promise<T> {
  const started = Date.now();
  const line = (ok: boolean, error?: unknown): SpanLog => ({
    event: "span",
    name,
    traceId: traceId ?? "none",
    durationMs: Date.now() - started,
    ok,
    ...(ok ? {} : { errorType: redactSecrets(String((error as { code?: string; name?: string })?.code ?? (error as Error)?.name ?? "Error")).slice(0, 60) }),
  });
  try {
    const result = await work();
    console.log(JSON.stringify(line(true)));
    return result;
  } catch (error) {
    console.log(JSON.stringify(line(false, error)));
    throw error;
  }
}
