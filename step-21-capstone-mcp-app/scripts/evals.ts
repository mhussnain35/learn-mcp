/**
 * npm run evals
 *
 * Checks that the model picks the right tool, arguments and widget for the
 * 25 stockroom prompts in evals/prompts.json plus the 6 billing prompts in
 * evals/billing-prompts.json. Two parts:
 *
 * 1. Offline (always): every expected tool exists in src/server.ts and every
 *    prompt names an expected argument that tool really has. No network.
 * 2. Live choice-only (when ANTHROPIC_API_KEY, MCP_URL and MCP_ACCESS_TOKEN are
 *    in .dev.vars): reads tools/list from the staging server, sends each
 *    prompt to the Claude API with those definitions, and records which tool
 *    and arguments the model chose, without running anything. It costs a
 *    little per run. MCP_ACCESS_TOKEN is a short-lived token for a test
 *    user: it is read from .dev.vars and never printed or written.
 *
 * Results go to evals/results.md. Widgets are checked by hand in each client
 * (the API run returns no widgets), so the table keeps a manual-pass section.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { confusions, judge, type Choice, type EvalPrompt, type Verdict } from "../evals/choice.ts";

try {
  process.loadEnvFile(".dev.vars");
} catch {
  /* optional: offline mode needs nothing */
}

const prompts = [
  ...(JSON.parse(readFileSync("evals/prompts.json", "utf8")) as { prompts: EvalPrompt[] }).prompts,
  ...(JSON.parse(readFileSync("evals/billing-prompts.json", "utf8")) as { prompts: EvalPrompt[] }).prompts,
];
const source = readFileSync("src/server.ts", "utf8");

// ---- 1. offline: tool names and argument names from the source
const toolBlocks = new Map<string, string>();
const starts = [...source.matchAll(/registerTool\(\s*"([a-z_]+)"/g)];
starts.forEach((m, i) => toolBlocks.set(m[1], source.slice(m.index!, starts[i + 1]?.index ?? source.length)));

const offline = prompts.map((p) => {
  const block = toolBlocks.get(p.expectedTool);
  const missing = block ? Object.keys(p.expectedArgs).filter((k) => !new RegExp(`\\b${k}\\b`).test(block)) : Object.keys(p.expectedArgs);
  // The screen a prompt expects must be the one the tool opens, and a tool that expects none opens none.
  const opens = block ? [...block.matchAll(/uiMeta\(WIDGETS\.(\w+)\.uri\)/g)].map((m) => m[1]) : [];
  const widgetKey = p.expectedWidget ? p.expectedWidget.replace(/-(\w)/g, (_, c: string) => c.toUpperCase()) : null;
  const widgetOk = widgetKey === null ? opens.length === 0 : opens.includes(widgetKey);
  return {
    id: p.id,
    ok: Boolean(block) && missing.length === 0 && widgetOk,
    note: !block ? `no tool ${p.expectedTool}` : missing.length ? `unknown args: ${missing.join(", ")}` : !widgetOk ? `tool does not open ${p.expectedWidget ?? "no screen"}` : "",
  };
});
const offlinePassed = offline.filter((o) => o.ok).length;
console.log(`Offline: ${offlinePassed}/${prompts.length} prompts name a real tool and real arguments (${toolBlocks.size} tools in src/server.ts).`);
for (const o of offline.filter((x) => !x.ok)) console.log(`  ${o.id}: ${o.note}`);

// ---- 2. live choice-only
const { ANTHROPIC_API_KEY: apiKey, MCP_URL: mcpUrl, MCP_ACCESS_TOKEN: mcpToken, EVAL_MODEL: model = "claude-sonnet-5-5" } = process.env;
let verdicts: Verdict[] | null = null;
let liveNote = "Live run skipped: ANTHROPIC_API_KEY, MCP_URL and MCP_ACCESS_TOKEN are not set in .dev.vars.";

if (apiKey && mcpUrl && mcpToken) {
  const listed = await fetch(mcpUrl, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${mcpToken}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
  });
  const text = await listed.text();
  const json = JSON.parse(text.startsWith("event:") || text.includes("\ndata:") ? text.split("\n").find((l) => l.startsWith("data:"))!.slice(5) : text);
  const tools = (json.result.tools as Array<{ name: string; description?: string; inputSchema: unknown }>).map((t) => ({ name: t.name, description: t.description ?? "", input_schema: t.inputSchema }));
  verdicts = [];
  for (const p of prompts) {
    const res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "x-api-key": apiKey, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: JSON.stringify({ model, max_tokens: 400, tools, messages: [{ role: "user", content: p.prompt }] }),
    });
    const body = (await res.json()) as { content?: Array<{ type: string; name?: string; input?: Record<string, unknown> }>; error?: { message: string } };
    if (!res.ok) throw new Error(`Claude API error on ${p.id}: ${body.error?.message ?? res.status}`);
    const use = body.content?.find((c) => c.type === "tool_use");
    const choice: Choice = { tool: use?.name ?? null, args: use?.input ?? {} };
    verdicts.push(judge(p, choice));
  }
  const ok = verdicts.filter((v) => v.argsOk).length;
  console.log(`Live (${model}): ${ok}/${prompts.length} chose the right tool and arguments.`);
  liveNote = `Live choice-only run with ${model}: ${ok}/${prompts.length} right tool and arguments.`;
} else {
  console.log(liveNote);
}

// ---- results table
const rows = prompts.map((p, i) => {
  const v = verdicts?.[i];
  const live = v ? (v.argsOk ? "pass" : v.toolOk ? `args: ${v.missingArgs.join(", ")}` : `picked ${v.picked ?? "nothing"}`) : "not run";
  return `| ${p.id} | ${p.role} | ${p.prompt.replace(/\|/g, "/").slice(0, 70)} | \`${p.expectedTool}\` | ${p.expectedWidget ?? "none"} | ${offline[i].ok ? "pass" : "FAIL"} | ${live} |`;
});
const confused = verdicts ? confusions(prompts, verdicts) : [];
const md = [
  "# Eval results",
  "",
  `Generated by \`npm run evals\`. ${liveNote}`,
  "",
  `Offline check: ${offlinePassed}/${prompts.length}.`,
  "",
  "| ID | Role | Prompt | Expected tool | Widget | Offline | Live choice |",
  "| --- | --- | --- | --- | --- | --- | --- |",
  ...rows,
  "",
  ...(confused.length ? ["## Tools the model confused", "", ...confused.map((c) => `- ${c.pair}: ${c.ids.join(", ")}`), ""] : []),
].join("\n");
writeFileSync("evals/results.md", md);
console.log("Wrote evals/results.md");
// Step 18: the release gate. MIN_EVAL_PASS_RATE (0 to 1, default 1) is the share of
// live prompts that must pick the right tool and arguments; CI sets 0.9 for staging.
const minRate = Number(process.env.MIN_EVAL_PASS_RATE ?? "1");
const liveRate = verdicts ? verdicts.filter((v) => v.argsOk).length / prompts.length : 1;
if (verdicts) console.log(`Live pass rate ${(liveRate * 100).toFixed(0)}% (needs ${(minRate * 100).toFixed(0)}%).`);
process.exit(offlinePassed === prompts.length && liveRate >= minRate ? 0 : 1);
