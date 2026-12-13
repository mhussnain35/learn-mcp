import { exports } from "cloudflare:workers";
import { type TenantContext, tenantObjectName } from "./tenant";
import type { UserState } from "./user-state";

/**
 * The signed-in user's own UserState object. The name comes from the verified
 * company and user IDs, never from tool input, so no tool call can reach
 * another user's draft or count.
 *
 * The class is reached through the Worker's own `exports` (no binding; it is
 * declared under `exports` in cloudflare.config.ts). It is looked up on every
 * call, not once at startup: `exports` is not filled in while the Worker's
 * module is still loading, so a top-level lookup gives `undefined` when deployed.
 */
export function userState(tenant: Pick<TenantContext, "orgId" | "userId">) {
  const namespace = (exports as unknown as { UserState?: DurableObjectNamespace<UserState> }).UserState;
  if (!namespace) {
    throw new Error("The UserState Durable Object is not available in this deployment.");
  }
  return namespace.getByName(tenantObjectName(tenant, "user"));
}
