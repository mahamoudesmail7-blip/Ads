// MULTI-TENANT — plan limits that are enforced where the thing is created (not only displayed).
// users + stores + AI spend are enforced in their own modules; this one covers AD ACCOUNTS (the selected one + the extra "view" accounts of the workspace).
// The owner's workspace has no limits (limits.* = null).
import { currentWorkspace } from './context.js';

const planError = (message) => Object.assign(new Error(message), { status: 403, error: 'PLAN_LIMIT', code: 'PLAN_LIMIT' });

/** Throws PLAN_LIMIT when the union of ad accounts a workspace would end up with exceeds its plan. `selected` = the connected account id (or null), `viewIds` = ambViewAccountIds. */
export function assertAdAccountLimit({ selected = null, viewIds = [] } = {}) {
  const ws = currentWorkspace(); const max = ws && !ws.isOwner ? ws.limits?.maxAdAccounts : null;
  if (max == null) return;
  const all = new Set([...(selected ? [String(selected)] : []), ...(Array.isArray(viewIds) ? viewIds : []).map(String)].filter(Boolean));
  if (all.size > max) throw planError(`باقتك بتسمح بحد أقصى ${max} حساب إعلاني، وإنت بتحاول توصل لـ ${all.size}. ترقّى بالباقة أو شيل حساب.`);
}
