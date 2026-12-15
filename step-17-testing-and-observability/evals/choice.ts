/**
 * Scoring for the tool-choice eval. No network and no model in here, so the
 * same scoring runs in tests and in scripts/evals.ts.
 */
export interface EvalPrompt {
  id: string;
  role: "manager" | "staff";
  prompt: string;
  expectedTool: string;
  /** Arguments the model must send. Strings match if they contain the expected text. */
  expectedArgs: Record<string, string | number>;
  /** The widget the tool shows (orders-table, sales-chart, order-form, task-status), or null. */
  expectedWidget: string | null;
  /** false for tools that change data: those are never run through the live connector. */
  readOnly: boolean;
}

export interface Choice {
  tool: string | null;
  args: Record<string, unknown>;
}

export interface Verdict {
  id: string;
  toolOk: boolean;
  argsOk: boolean;
  /** The tool the model picked instead, when it was the wrong one. */
  picked: string | null;
  missingArgs: string[];
}

/** Does what the model chose match what the prompt expects? */
export function judge(prompt: EvalPrompt, choice: Choice): Verdict {
  const toolOk = choice.tool === prompt.expectedTool;
  const missingArgs = Object.entries(prompt.expectedArgs)
    .filter(([key, want]) => {
      const got = choice.args[key];
      if (typeof want === "number") return got !== want;
      return typeof got !== "string" || !got.toLowerCase().includes(want.toLowerCase());
    })
    .map(([key]) => key);
  return { id: prompt.id, toolOk, argsOk: toolOk && missingArgs.length === 0, picked: toolOk ? null : choice.tool, missingArgs };
}

/** Tools the model confused with each other: wrong picks, grouped as "expected -> picked". */
export function confusions(prompts: EvalPrompt[], verdicts: Verdict[]): Array<{ pair: string; ids: string[] }> {
  const byPair = new Map<string, string[]>();
  for (const v of verdicts) {
    if (v.toolOk) continue;
    const p = prompts.find((x) => x.id === v.id)!;
    const pair = `${p.expectedTool} -> ${v.picked ?? "no tool"}`;
    byPair.set(pair, [...(byPair.get(pair) ?? []), v.id]);
  }
  return [...byPair].map(([pair, ids]) => ({ pair, ids }));
}
