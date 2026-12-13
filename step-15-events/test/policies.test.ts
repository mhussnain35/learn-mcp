import { describe, expect, it } from "vitest";
import { DIMENSIONS, checkVectors, testEmbed, testEmbedder, wordsOf } from "../src/ai";
import { MAX_DOCUMENT_CHARS, MAX_RULES, decide, passageText, splitRules, type Passage } from "../src/policies";
import discounts from "../data/policies/a/discounts.md?raw";

describe("splitRules: one passage per rule, cited by line", () => {
  it("makes one passage per numbered rule, with the line it starts on", () => {
    const rules = splitRules(discounts);
    expect(rules).toHaveLength(6);
    // "# Discount policy" is line 1, a blank line is 2, so rule 1 is on line 3.
    expect(rules.map((r) => r.line)).toEqual([3, 4, 5, 6, 7, 8]);
    expect(rules[2].content).toBe("A new customer may receive at most 5% on their first order, whatever the size of the order.");
  });

  it("joins a continued rule, skips headings and blank lines, and counts lines from 1", () => {
    const rules = splitRules("# Returns\n\nIntro text before the rules.\n1. Items come back within 14 days\n   if they are sealed.\n\n## Credit\n2) Cash first.\r\n");
    expect(rules).toEqual([
      { line: 4, content: "Items come back within 14 days if they are sealed." },
      { line: 8, content: "Cash first." },
    ]);
  });

  it("refuses a document with no rules, too many rules, a huge rule or a huge document", () => {
    expect(() => splitRules("Just a paragraph with no numbers.")).toThrow(/No rules found/);
    expect(() => splitRules(Array.from({ length: MAX_RULES + 1 }, (_, i) => `${i + 1}. Rule.`).join("\n"))).toThrow(/limit is 60/);
    expect(() => splitRules(`1. ${"x".repeat(1501)}`)).toThrow(/line 1 is 1501 characters/);
    expect(() => splitRules("1. a\n".repeat(MAX_DOCUMENT_CHARS))).toThrow(/too large/);
  });

  it("embeds a rule with its document title, so a bare number has context", () => {
    expect(passageText("Returns policy", { line: 3, content: "30 days." })).toBe("Returns policy: 30 days.");
  });
});

describe("embeddings", () => {
  it("fails loudly unless every vector has 1,024 numbers", () => {
    const good = [new Array(DIMENSIONS).fill(0.1)];
    expect(checkVectors(good, 1)).toBe(good);
    expect(() => checkVectors([new Array(768).fill(0.1)], 1)).toThrow(/has 768 numbers, expected 1024/);
    expect(() => checkVectors(good, 2)).toThrow(/1 vectors for 2 texts/);
    expect(() => checkVectors([[...good[0].slice(1), Number.NaN]], 1)).toThrow(/expected 1024/);
    expect(() => checkVectors(undefined, 1)).toThrow(/no vectors/);
  });

  it("the test embedder is deterministic, 1,024 long and unit length", async () => {
    const [v] = await testEmbedder(["Can I give a discount to a new customer?"]);
    expect(v).toHaveLength(DIMENSIONS);
    expect(v).toEqual(testEmbed("Can I give a discount to a new customer?"));
    expect(Math.hypot(...v)).toBeCloseTo(1, 6);
  });

  it("the test embedder puts texts that share words closer than texts that don't", () => {
    const dot = (a: number[], b: number[]) => a.reduce((s, n, i) => s + n * b[i], 0);
    const q = testEmbed("how long to return sealed items");
    expect(dot(q, testEmbed("sealed items can be returned within 14 days"))).toBeGreaterThan(dot(q, testEmbed("credit limits need approval from the owner")));
    expect(wordsOf("The Items, returned! Served chilled")).toEqual(["item", "return", "serv", "chill"]);
  });
});

describe("decide: cite or abstain", () => {
  const p = (similarity: number, line = 3): Passage => ({ document: "returns", title: "Returns", line, text: "x", similarity });

  it("keeps passages at or above the threshold, best first", () => {
    const answer = decide([p(0.8, 3), p(0.6, 4), p(0.2, 5)], 0.5);
    expect(answer.abstained).toBe(false);
    expect(answer.passages.map((x) => x.line)).toEqual([3, 4]);
    expect(answer.message).toMatch(/cite/);
  });

  it("abstains, with no passages, when nothing is close enough", () => {
    for (const candidates of [[p(0.49)], []]) {
      const answer = decide(candidates, 0.5);
      expect(answer).toMatchObject({ abstained: true, passages: [] });
      expect(answer.message).toMatch(/don't cover/);
    }
    expect(decide([p(0.5)], 0.5).abstained).toBe(false); // exactly at the threshold is enough
  });
});
