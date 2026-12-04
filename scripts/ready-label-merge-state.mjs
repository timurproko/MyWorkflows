import { validateRepository } from "./repository-labels.mjs";

const fields = "number state isDraft headRefOid baseRefName mergeable mergeStateStatus";
export const MERGE_STATE_QUERY = `query DeliveryMergeState($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){nameWithOwner pullRequest(number:$number){${fields}}}}`;
export const MERGE_CHECKS_QUERY = `query DeliveryMergeChecks($owner:String!,$name:String!,$number:Int!,$cursor:String){repository(owner:$owner,name:$name){nameWithOwner pullRequest(number:$number){${fields} commits(last:1){nodes{commit{oid statusCheckRollup{contexts(first:100,after:$cursor){nodes{__typename ... on CheckRun{databaseId name status conclusion isRequired(pullRequestNumber:$number) detailsUrl checkSuite{databaseId app{databaseId slug}}} ... on StatusContext{context state isRequired(pullRequestNumber:$number)}} pageInfo{endCursor hasNextPage}}}}}}}}}`;
const id = value => Number.isSafeInteger(value) && value > 0;

function advisoryWorkflow(name, number) {
  const labels = ["Discover readiness candidates (advisory)", "Capture immutable review evidence (advisory)", `Reconcile managed review labels (advisory) (${number})`];
  if (labels.some(suffix => name?.endsWith(` / ${suffix}`))) return "review-labels.yml";
  if (["Capture delivery push evidence (advisory)", "Recompute merge readiness (advisory)", "Policy and default-branch health (advisory)", "Sync the base labels", "Clear the closed pull request's managed review labels"].some(suffix => name?.endsWith(` / ${suffix}`))) return "delivery.yml";
  return null;
}

/** An advisory NAME is insufficient: bind the head, App, suite, current attempt,
 * exact Actions job/check URL and trusted reusable workflow graph. Never exempt
 * arbitrary non-required or external statuses to turn UNSTABLE into Ready.
 */
async function ownAdvisory({ node, repository, number, head, get }) {
  if (!node) return false;
  const workflow = advisoryWorkflow(node.name, number);
  if (node.__typename !== "CheckRun" || node.isRequired !== false || !workflow || !id(node.databaseId)
    || !id(node.checkSuite?.databaseId) || node.checkSuite.app?.databaseId !== 15368 || node.checkSuite.app.slug !== "github-actions") return false;
  const prefix = `https://github.com/${repository}/actions/runs/`;
  if (!node.detailsUrl?.startsWith(prefix)) return false;
  const match = /^(\d+)\/job\/(\d+)$/.exec(node.detailsUrl.slice(prefix.length));
  if (!match) return false;
  const [runId, jobId] = match.slice(1).map(Number);
  if (!id(runId) || !id(jobId)) return false;
  const run = await get(`/actions/runs/${runId}`);
  if (run.id !== runId || run.repository?.full_name !== repository || run.head_sha !== head || !id(run.run_attempt)
    || run.check_suite_id !== node.checkSuite.databaseId || !run.referenced_workflows?.some(ref => ref.path?.startsWith(`timurproko/MyWorkflows/.github/workflows/${workflow}@`) && /^[a-f0-9]{40}$/.test(ref.sha ?? ""))) return false;
  for (let page = 1; page <= 30; page++) {
    const result = await get(`/actions/runs/${runId}/attempts/${run.run_attempt}/jobs?per_page=100&page=${page}`);
    if (!Array.isArray(result?.jobs) || result.jobs.length > 100) return false;
    const matches = result.jobs.filter(job => job.id === jobId);
    if (matches.length) return matches.length === 1 && matches[0].run_id === runId && matches[0].run_attempt === run.run_attempt
      && matches[0].head_sha === head && matches[0].name === node.name
      && matches[0].check_run_url === `https://api.github.com/repos/${repository}/check-runs/${node.databaseId}`
      && matches[0].status?.toUpperCase() === node.status && (matches[0].conclusion?.toUpperCase() ?? null) === node.conclusion;
    if (result.jobs.length < 100) break;
  }
  return false;
}

/** GitHub, not our own selection of required check attempts, owns protected
 * readiness. Only the UNSTABLE exception reads individual checks, with GitHub's
 * per-PR isRequired flag and positive provenance for our advisory-only failures.
 */
export async function githubMergeReadiness({ repository, number, head, base, readApi, get }) {
  validateRepository(repository);
  const [owner, name] = repository.split("/");
  const variables = { owner, name, number };
  const unknown = reason => ({ green: false, retryable: true, reason: `GitHub merge state UNKNOWN (${reason})` });
  function pullFrom(response) {
    const repo = response?.data?.repository, pull = repo?.pullRequest;
    if (response?.errors?.length || repo?.nameWithOwner !== repository || pull?.number !== number
      || pull.headRefOid !== head || pull.baseRefName !== base) return null;
    return pull;
  }
  const pull = pullFrom(await readApi("POST", "graphql", { query: MERGE_STATE_QUERY, variables }));
  if (!pull) return unknown("head-bound evidence unavailable or changed");
  if (pull.state !== "OPEN" || pull.isDraft !== false) return { green: false, reason: "GitHub pull request closed or draft" };
  const state = pull.mergeStateStatus;
  if (state === "UNKNOWN" || pull.mergeable === "UNKNOWN") return unknown("lazy computation");
  if (pull.mergeable !== "MERGEABLE") return { green: false, reason: "GitHub pull request is not mergeable" };
  if (["CLEAN", "HAS_HOOKS"].includes(state)) return { green: true, reason: `GitHub merge state ${state}` };
  if (state !== "UNSTABLE") return { green: false, reason: `GitHub merge state ${["BLOCKED", "BEHIND", "DIRTY", "DRAFT"].includes(state) ? state : "unavailable"}` };
  let cursor = null, advisory = 0;
  const cursors = new Set(), checks = new Set();
  for (let page = 0; page < 30; page++) {
    const current = pullFrom(await readApi("POST", "graphql", { query: MERGE_CHECKS_QUERY, variables: { ...variables, cursor } }));
    if (!current || current.state !== "OPEN" || current.isDraft !== false || current.mergeStateStatus !== state || current.mergeable !== "MERGEABLE") return unknown("state changed during advisory proof");
    const commits = current.commits?.nodes, commit = commits?.length === 1 && commits[0]?.commit;
    const contexts = commit?.statusCheckRollup?.contexts;
    if (commit?.oid !== head || !Array.isArray(contexts?.nodes) || contexts.nodes.length > 100 || typeof contexts.pageInfo?.hasNextPage !== "boolean") return unknown("incomplete advisory proof");
    for (const node of contexts.nodes) {
      const key = node?.__typename === "CheckRun" ? `check:${node.databaseId}` : `status:${node?.context}`;
      if (checks.has(key)) return unknown("duplicate advisory proof");
      checks.add(key);
      if (node?.__typename === "CheckRun" && node.status === "COMPLETED" && ["SUCCESS", "SKIPPED"].includes(node.conclusion)
        || node?.__typename === "StatusContext" && node.state === "SUCCESS") continue;
      let proven;
      try { proven = await ownAdvisory({ node, repository, number, head, get }); }
      catch (error) {
        if (error.code === "READINESS_READ_UNAVAILABLE") throw error;
        return unknown("advisory provenance unavailable");
      }
      if (!proven) return { green: false, reason: "GitHub merge state UNSTABLE: nonpassing required, external or unproven advisory check" };
      advisory++;
    }
    if (!contexts.pageInfo.hasNextPage) return advisory > 0
      ? { green: true, reason: "GitHub merge state UNSTABLE: only proven non-required delivery advisory checks are nonpassing" }
      : unknown("UNSTABLE without an advisory-only explanation");
    cursor = contexts.pageInfo.endCursor;
    if (typeof cursor !== "string" || !cursor || cursors.has(cursor)) return unknown("invalid advisory pagination");
    cursors.add(cursor);
  }
  return unknown("advisory pagination limit");
}
