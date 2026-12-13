import type { ServerContext } from "@modelcontextprotocol/server";
import { SkillsExtension, skillEntry, type Skill, type SkillSource } from "@modelcontextprotocol/server/ext/skills";
import REVIEW_SKILL from "../skills/monthly-sales-review/SKILL.md?raw";
import { getPlaybook, renderPlaybookSkill } from "./playbook";
import { forTenant, type RouterEnv } from "./router";
import type { TenantContext } from "./tenant";

const BASE = "skill://";
const REVIEW_PATH = "stockroom/monthly-sales-review";
const PLAYBOOK_PATH = "stockroom/company-playbook";

/**
 * The skills this caller may see: one shared review skill, and the caller's
 * own company playbook. The company comes from the verified tenant context,
 * never from a request argument, and nothing here is cached across callers
 * (cacheScope private, ttl 0), so one company's playbook can't reach another.
 *
 * The playbook is rebuilt from the database on every call. skillEntry hashes
 * the rendered text, so its digest changes whenever an admin edits it and the
 * client asks for approval again.
 */
export function skillsFor(tenant: TenantContext, env: RouterEnv): SkillsExtension {
  const files = async (): Promise<Array<{ path: string; text: string }>> => {
    const playbook = await forTenant(tenant, env, (tx) => getPlaybook(tx, tenant.orgId));
    return [
      { path: REVIEW_PATH, text: REVIEW_SKILL },
      { path: PLAYBOOK_PATH, text: renderPlaybookSkill(playbook) },
    ];
  };
  const entries = async (): Promise<Skill[]> =>
    Promise.all((await files()).map((f) => skillEntry(f.path, { "SKILL.md": f.text }, { baseUri: BASE })));

  const source: SkillSource = {
    async list() {
      return { skills: await entries() };
    },
    async get(uri: string, _ctx: ServerContext) {
      return (await entries()).find((skill) => skill.uri === uri);
    },
    async read(uri: string) {
      const match = (await files()).find((f) => uri === `${BASE}${f.path}/SKILL.md`);
      return match ? { text: match.text, mimeType: "text/markdown" } : undefined;
    },
  };
  return new SkillsExtension({ source, baseUri: BASE, cacheHint: { ttlMs: 0, cacheScope: "private" } });
}
