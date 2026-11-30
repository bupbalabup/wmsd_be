import { AsyncLocalStorage } from "node:async_hooks";
import { idString } from "./domain.js";

const actors = new AsyncLocalStorage();

// Keep only authorization-time primitives, never mutable user or role documents.
// An incomplete actor gets no scope, so audit writes fall back to the write-time lookup
// instead of failing an already authorized request.
export function withAuditActor(user, work) {
  const actorId = idString(user?._id);
  const username = user?.username;
  const roleCode = user?.roleId?.code;
  if (!actorId || typeof username !== "string" || !username ||
      typeof roleCode !== "string" || !roleCode) {
    return work();
  }
  return actors.run(Object.freeze({ actorId, username, roleCode }), work);
}

export function auditActorSnapshot(actorId) {
  if (actorId == null) return undefined;
  const actor = actors.getStore();
  if (!actor) return undefined;
  if (actor.actorId !== idString(actorId)) {
    throw new Error("Audit actor does not match the authorized actor");
  }
  return { username: actor.username, roleCode: actor.roleCode };
}
