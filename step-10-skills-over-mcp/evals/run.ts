/**
 * Scoring for the retrieval question set. No database and no model in here:
 * the caller supplies `candidates`, the three nearest passages for a
 * question in that company, so the same scoring runs in CI (test embedder)
 * and on a laptop (bge-m3).
 */
import type { Passage } from "../src/policies.ts";

export type Company = "a" | "b";

export interface EvalQuestion {
  company: Company;
  question: string;
  expected: { document: string; line: number } | "abstain";
}

export interface EvalScore {
  /** Answerable questions whose expected rule is among the passages above the threshold. */
  found: number;
  answerable: number;
  /** Off-topic questions where nothing passed the threshold. */
  abstained: number;
  offTopic: number;
  /** Wrong or missing answers, for the report. */
  misses: string[];
}

export function score(
  questions: EvalQuestion[],
  candidatesFor: (q: EvalQuestion) => Passage[],
  threshold: number,
): EvalScore {
  const result: EvalScore = { found: 0, answerable: 0, abstained: 0, offTopic: 0, misses: [] };
  for (const q of questions) {
    const kept = candidatesFor(q).filter((p) => p.similarity >= threshold);
    if (q.expected === "abstain") {
      result.offTopic++;
      if (kept.length === 0) result.abstained++;
      else result.misses.push(`[${q.company}] should abstain but returned ${kept[0].document} line ${kept[0].line} (${kept[0].similarity.toFixed(2)}): ${q.question}`);
      continue;
    }
    result.answerable++;
    const { document, line } = q.expected;
    if (kept.some((p) => p.document === document && p.line === line)) result.found++;
    else {
      const best = candidatesFor(q)[0];
      result.misses.push(`[${q.company}] expected ${document} line ${line}, best was ${best ? `${best.document} line ${best.line} (${best.similarity.toFixed(2)})` : "nothing"}: ${q.question}`);
    }
  }
  return result;
}

/** One line per threshold, to pick the one that finds answers and still abstains. */
export function sweep(
  questions: EvalQuestion[],
  candidatesFor: (q: EvalQuestion) => Passage[],
  thresholds: number[],
): string[] {
  return thresholds.map((t) => {
    const s = score(questions, candidatesFor, t);
    return `threshold ${t.toFixed(2)}: found ${s.found}/${s.answerable} in the top three, abstained ${s.abstained}/${s.offTopic}`;
  });
}
