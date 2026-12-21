/**
 * npm run eval:dashboard
 *
 * Checks the 20 dashboard prompts in evals/dashboard-prompts.json against the
 * code, with no network and no model:
 *
 * 1. Every prompt names a tool that exists in src/server.ts and arguments that tool really has.
 * 2. The widget a prompt expects is the one that tool opens (_meta: uiMeta(WIDGETS.x.uri)),
 *    and a tool that expects no widget opens none.
 * 3. Every widget in the library has a description, a registered resource and at least one prompt.
 * 4. The 10 intents named in the prompts are the same 10 listed in the monthly-sales-review skill.
 * 5. The prompts cover at least three different widgets, so "two different intents, two different
 *    dashboards" is true by construction.
 *
 * It writes evals/dashboard-results.md. The model's own choices are checked by hand in each
 * client (see NOTES.md); this script only proves the map is consistent.
 */
import { readFileSync, writeFileSync } from "node:fs";

interface Prompt {
  id: string;
  intent: string;
  prompt: string;
  expectedTool: string;
  expectedArgs: Record<string, string | number>;
  expectedWidget: string | null;
}

const prompts = (JSON.parse(readFileSync("evals/dashboard-prompts.json", "utf8")) as { prompts: Prompt[] }).prompts;
const server = readFileSync("src/server.ts", "utf8");
const widgetsSrc = readFileSync("src/widgets.ts", "utf8");
const skill = readFileSync("skills/monthly-sales-review/SKILL.md", "utf8");

// tool name -> its source block
const blocks = new Map<string, string>();
const starts = [...server.matchAll(/registerTool\(\s*"([a-z_]+)"/g)];
starts.forEach((m, i) => blocks.set(m[1], server.slice(m.index!, starts[i + 1]?.index ?? server.length)));

// widget key (kebab file name) -> WIDGETS entry name, from src/widgets.ts
const widgetKeys = new Map<string, string>();
for (const m of widgetsSrc.matchAll(/^\s{2}(\w+): \{\s*\n\s*uri: "ui:\/\/stockroom\/([a-z-]+)\.html"/gm)) widgetKeys.set(m[2], m[1]);
const widgetDescribed = new Set([...widgetsSrc.matchAll(/uri: "ui:\/\/stockroom\/([a-z-]+)\.html",\s*\n\s*name: "[^"]+",\s*\n\s*html: \w+,\s*\n\s*description: "[^"]{40,}"/g)].map((m) => m[1]));

const problems: string[] = [];
const rows: string[] = [];
for (const p of prompts) {
  const block = blocks.get(p.expectedTool);
  const issues: string[] = [];
  if (!block) issues.push(`no tool ${p.expectedTool}`);
  else {
    const missing = Object.keys(p.expectedArgs).filter((k) => !new RegExp(`\\b${k}\\b`).test(block));
    if (missing.length) issues.push(`unknown args: ${missing.join(", ")}`);
    const opens = [...block.matchAll(/_meta: uiMeta\(WIDGETS\.(\w+)\.uri\)/g)].map((m) => m[1]);
    if (p.expectedWidget === null) {
      if (opens.length) issues.push(`expects no widget but the tool opens ${opens[0]}`);
    } else {
      const key = widgetKeys.get(p.expectedWidget);
      if (!key) issues.push(`no widget ${p.expectedWidget} in src/widgets.ts`);
      else if (!opens.includes(key)) issues.push(`tool does not open ${p.expectedWidget}`);
    }
  }
  if (issues.length) problems.push(`${p.id}: ${issues.join("; ")}`);
  rows.push(`| ${p.id} | ${p.intent} | ${p.prompt} | ${p.expectedTool} | ${p.expectedWidget ?? "none"} | ${issues.length ? issues.join("; ") : "ok"} |`);
}

// widgets: described, covered
// Step 20: the plan card is covered by the billing prompts (evals/billing-prompts.json).
const billingPrompts = (JSON.parse(readFileSync("evals/billing-prompts.json", "utf8")) as { prompts: Prompt[] }).prompts;
const used = new Set([...prompts, ...billingPrompts].map((p) => p.expectedWidget).filter(Boolean) as string[]);
for (const key of widgetKeys.keys()) {
  if (!widgetDescribed.has(key)) problems.push(`widget ${key} has no description of 40+ characters`);
  if (!used.has(key)) problems.push(`widget ${key} has no prompt`);
}
if (!/registerAppResource\([\s\S]*?w\.description/.test(widgetsSrc)) problems.push("registerWidgets does not pass the widget description");

// intents: prompts vs skill
const intents = [...new Set(prompts.map((p) => p.intent))].sort();
const skillIntents = [...skill.matchAll(/^\| `([a-z-]+)` \|/gm)].map((m) => m[1]).sort();
if (prompts.length !== 20) problems.push(`expected 20 prompts, found ${prompts.length}`);
if (intents.length !== 10) problems.push(`expected 10 intents in the prompts, found ${intents.length}`);
if (JSON.stringify(intents) !== JSON.stringify(skillIntents)) problems.push(`skill intents [${skillIntents.join(", ")}] do not match prompt intents [${intents.join(", ")}]`);
if (used.size < 3) problems.push("fewer than 3 different widgets are covered");

const passed = prompts.length - new Set(problems.filter((x) => /^D\d+/.test(x)).map((x) => x.split(":")[0])).size;
console.log(`Dashboard eval: ${passed}/${prompts.length} prompts map to a real tool, real arguments and the right widget.`);
console.log(`Intents: ${intents.length} (${intents.join(", ")}). Widgets covered: ${[...used].join(", ")}.`);
for (const x of problems) console.log(`  PROBLEM ${x}`);

writeFileSync(
  "evals/dashboard-results.md",
  [
    "# Dashboard eval (offline)",
    "",
    `${passed}/${prompts.length} prompts map to a real tool, real arguments and the widget that tool opens. ${intents.length} intents, ${used.size} widgets covered.`,
    "",
    "| id | intent | prompt | expected tool | expected widget | check |",
    "| --- | --- | --- | --- | --- | --- |",
    ...rows,
    "",
    problems.length ? `Problems:\n${problems.map((x) => `- ${x}`).join("\n")}` : "No problems.",
    "",
    "Not covered here: which tool the model really picks. Check that by hand in Claude and ChatGPT (see NOTES.md).",
    "",
  ].join("\n"),
);
if (problems.length) process.exit(1);
