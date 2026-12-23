import { validateRepository } from "./repository-labels.mjs";
import { formatApiError } from "./label-api.mjs";

const pin = value => value == null || value === -1 || Number.isSafeInteger(value) && value > 0;
function checks(values) {
  if (!Array.isArray(values) || values.some(check => !check || typeof check.context !== "string" || !check.context.trim() || !pin(check.integration_id))) {
    throw new Error("malformed required contexts or App pins");
  }
  return values.map(({ context, integration_id }) => ({ context, ...(integration_id != null ? { integration_id } : {}) }));
}
function classicChecks(rule, graphql = false) {
  if (rule == null) return [];
  const contexts = graphql ? rule.requiredStatusCheckContexts : rule.contexts;
  const entries = graphql ? rule.requiredStatusChecks : rule.checks;
  if (!Array.isArray(contexts) || contexts.some(context => typeof context !== "string" || !context.trim()) || !Array.isArray(entries)) {
    throw new Error("malformed classic required contexts");
  }
  return checks([...entries.map(check => ({ context: check.context, integration_id: graphql ? check.app?.databaseId : check.app_id })),
    ...contexts.filter(context => !entries.some(check => check.context === context)).map(context => ({ context }))]);
}
const failure = (source, error) => `${source}: ${formatApiError(error) || (error.status ? `HTTP ${error.status}` : "unavailable or malformed evidence")}`;

/** Proves a branch has no protection when the REST rules API is refused by the plan (private repository
 * without rulesets). Requires an unprotected named branch AND a complete inherited GraphQL ruleset
 * listing that is genuinely empty. Any read failure or ambiguity is "not proven", never absence.
 */
export async function branchProtectionAbsent({ repository, branch, get, readApi }) {
  try {
    const prefix = `repos/${repository}`;
    const current = await get(`${prefix}/branches/${encodeURIComponent(branch)}`);
    const [owner, name] = repository.split("/");
    const response = await readApi("POST", "graphql", { query: `query($owner:String!,$name:String!,$ref:String!){repository(owner:$owner,name:$name){ref(qualifiedName:$ref){branchProtectionRule{id}} rulesets(first:100,includeParents:true){nodes{id}pageInfo{hasNextPage}}}}`,
      variables: { owner, name, ref: `refs/heads/${branch}` } });
    const repo = response?.data?.repository;
    return !response?.errors?.length && current.name === branch && current.protected === false
      && Boolean(repo?.ref) && Object.hasOwn(repo.ref, "branchProtectionRule") && repo.ref.branchProtectionRule === null
      && Array.isArray(repo.rulesets?.nodes) && repo.rulesets.nodes.length === 0 && repo.rulesets.pageInfo?.hasNextPage === false;
  } catch { return false; /* Unknown remains unknown; no credential fallback. */ }
}

/** Actual effective requirements, not desired settings or settings-diagnostic uncertainty.
 * REST classic protection needs Administration; Ref reads can prove the same state
 * with the caller's existing read token. A successful fallback resolves only that read.
 */
export async function readinessProtection({ repository, get, readApi }) {
  validateRepository(repository);
  const prefix = `repos/${repository}`;
  const result = { status: "unknown", branch: null, requiredChecks: [], unknown: [] };
  try {
    const repo = await get(prefix);
    if (typeof repo.default_branch !== "string" || !repo.default_branch) throw new Error("missing default branch");
    result.branch = repo.default_branch;
  } catch (error) { result.unknown.push(failure("default branch", error)); return result; }
  const branch = encodeURIComponent(result.branch);
  let effectiveRead = false;
  try {
    for (let page = 1; ; page++) {
      if (page > 10) throw new Error("effective protection pagination limit");
      const rules = await get(`${prefix}/rules/branches/${branch}?per_page=100&page=${page}`);
      if (!Array.isArray(rules) || rules.length > 100) throw new Error("malformed effective rules");
      effectiveRead = true;
      for (const rule of rules) {
        if (typeof rule?.type !== "string") throw new Error("malformed effective rule");
        if (rule.type === "required_status_checks") result.requiredChecks.push(...checks(rule.parameters?.required_status_checks));
      }
      if (rules.length < 100) break;
    }
  } catch (error) {
    // Some private repositories cannot use the REST rules API at all. Absence
    // is still provable, but only with an unprotected named branch AND a complete
    // inherited GraphQL ruleset listing that is genuinely empty (not denied).
    const absent = !effectiveRead && [403, 404].includes(error.status)
      && await branchProtectionAbsent({ repository, branch: result.branch, get, readApi });
    if (!absent) result.unknown.push(failure("effective protection", error));
  }
  try {
    const rule = await get(`${prefix}/branches/${branch}/protection`);
    if (!rule || typeof rule !== "object" || Array.isArray(rule)) throw new Error("invalid classic protection");
    result.requiredChecks.push(...classicChecks(rule.required_status_checks));
  } catch (restError) {
    try {
      const [owner, name] = repository.split("/");
      const response = await readApi("POST", "graphql", { query: `query($owner:String!,$name:String!,$ref:String!){repository(owner:$owner,name:$name){ref(qualifiedName:$ref){branchProtectionRule{requiredStatusCheckContexts requiredStatusChecks{context app{databaseId}}}}}}`,
        variables: { owner, name, ref: `refs/heads/${result.branch}` } });
      const ref = response?.data?.repository?.ref;
      if (response?.errors?.length || !ref || !Object.hasOwn(ref, "branchProtectionRule")) throw new Error("classic protection is unknown");
      result.requiredChecks.push(...classicChecks(ref.branchProtectionRule, true));
    } catch (error) { result.unknown.push(`${failure("classic protection REST", restError)}; ${failure("classic protection GraphQL", error)}`); }
  }
  result.requiredChecks = result.requiredChecks.filter((check, index, all) => all.findIndex(other => other.context === check.context && other.integration_id === check.integration_id) === index);
  result.status = result.unknown.length ? "unknown" : "aligned";
  return result;
}
