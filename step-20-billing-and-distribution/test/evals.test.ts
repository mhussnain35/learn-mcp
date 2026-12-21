/// <reference types="@cloudflare/vitest-plugin/types" />
import { beforeAll, describe, expect, it } from "vitest";
import billing from "../evals/billing-prompts.json";
import dashboard from "../evals/dashboard-prompts.json";
import prompts from "../evals/prompts.json";
import { confusions, judge, type EvalPrompt } from "../evals/choice";
import { callMcp, connectNewUser, registerClient } from "./helpers";

type Tool = { name: string; description?: string; inputSchema: { properties?: Record<string, unknown> }; _meta?: { ui?: { resourceUri?: string } } };
const evalPrompts = prompts.prompts as EvalPrompt[];
const dashboardPrompts = dashboard.prompts as unknown as EvalPrompt[];
const billingPrompts = billing.prompts as unknown as EvalPrompt[];
let tools: Tool[];

beforeAll(async () => {
  const { token } = await connectNewUser(await registerClient(), "evals-a@example.com");
  const { body } = await callMcp(token, "tools/list");
  tools = (body.result as { tools: Tool[] }).tools;
});

describe("eval set against the live tool list", () => {
  it("has 30 prompts with unique IDs from managers and staff", () => {
    expect(evalPrompts).toHaveLength(30);
    expect(new Set(evalPrompts.map((p) => p.id)).size).toBe(30);
    expect(new Set(evalPrompts.map((p) => p.role))).toEqual(new Set(["manager", "staff"]));
  });

  it("every expected tool exists and has every expected argument", () => {
    for (const p of evalPrompts) {
      const tool = tools.find((t) => t.name === p.expectedTool);
      expect(tool, `${p.id}: no tool ${p.expectedTool}`).toBeDefined();
      for (const arg of Object.keys(p.expectedArgs)) {
        expect(Object.keys(tool!.inputSchema.properties ?? {}), `${p.id}: ${p.expectedTool} has no argument ${arg}`).toContain(arg);
      }
    }
  });

  it("every expected widget is the one the tool points at, and no other tool shows one", () => {
    for (const p of evalPrompts) {
      const uri = tools.find((t) => t.name === p.expectedTool)!._meta?.ui?.resourceUri;
      if (p.expectedWidget) expect(uri, p.id).toContain(`/${p.expectedWidget}.html`);
      else expect(uri, `${p.id} expects no widget`).toBeUndefined();
    }
  });

  it("covers the tools people use most: every tool with a widget is in the set", () => {
    const withWidget = tools.filter((t) => t._meta?.ui?.resourceUri).map((t) => t.name);
    // The 30 general prompts plus the 20 dashboard prompts added in step 19.
    const covered = new Set([...evalPrompts, ...dashboardPrompts, ...billingPrompts].map((p) => p.expectedTool));
    for (const name of withWidget) expect(covered.has(name), `${name} has a widget but no eval prompt`).toBe(true);
  });
});

describe("billing prompts (step 20)", () => {
  it("each names a real tool, its arguments and the plan card widget", () => {
    expect(billingPrompts).toHaveLength(6);
    for (const p of billingPrompts) {
      const tool = tools.find((t) => t.name === p.expectedTool);
      expect(tool, p.id).toBeDefined();
      for (const arg of Object.keys(p.expectedArgs)) expect(Object.keys(tool!.inputSchema.properties ?? {}), p.id).toContain(arg);
      expect(tool!._meta?.ui?.resourceUri, p.id).toContain("/plan-card.html");
    }
  });
});

describe("tool descriptions the model reads", () => {
  it("every tool has a description long enough to choose by, and no tool takes a company or user", () => {
    for (const t of tools) {
      expect((t.description ?? "").length, `${t.name} description`).toBeGreaterThan(40);
      const names = Object.keys(t.inputSchema.properties ?? {});
      for (const forbidden of ["orgId", "org_id", "userId", "user_id", "tenantId", "tenant_id"]) {
        expect(names, `${t.name} must not take ${forbidden}`).not.toContain(forbidden);
      }
    }
  });

  it("no two tools open with the same sentence", () => {
    const openings = tools.map((t) => (t.description ?? "").split(/[.:]/)[0].trim().toLowerCase());
    expect(new Set(openings).size).toBe(openings.length);
  });
});

describe("eval scoring", () => {
  const p: EvalPrompt = { id: "X1", role: "staff", prompt: "p", expectedTool: "list_orders", expectedArgs: { customer: "cus_003", limit: 5 }, expectedWidget: null, readOnly: true };

  it("passes the right tool with the right arguments", () => {
    expect(judge(p, { tool: "list_orders", args: { customer: "CUS_003 ", limit: 5 } })).toMatchObject({ toolOk: true, argsOk: true });
  });
  it("flags a missing argument", () => {
    expect(judge(p, { tool: "list_orders", args: { limit: 5 } })).toMatchObject({ toolOk: true, argsOk: false, missingArgs: ["customer"] });
  });
  it("flags the wrong tool and says which was picked", () => {
    const v = judge(p, { tool: "get_sales_summary", args: {} });
    expect(v).toMatchObject({ toolOk: false, argsOk: false, picked: "get_sales_summary" });
    expect(confusions([p], [v])).toEqual([{ pair: "list_orders -> get_sales_summary", ids: ["X1"] }]);
  });
  it("treats no tool call as a miss", () => {
    expect(judge(p, { tool: null, args: {} })).toMatchObject({ toolOk: false, picked: null });
  });
});
