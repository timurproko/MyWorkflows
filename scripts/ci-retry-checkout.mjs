import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { retryNeed as need, retryReceiptAttempt, retrySha as sha, withRetryMerge } from "./ci-retry-merge.mjs";

export function checkoutRetry(env, receipt, cwd = process.cwd(), remote) {
  const attempt = retryReceiptAttempt(receipt);
  need(env.GITHUB_EVENT_NAME === "pull_request" && Number.isSafeInteger(attempt) && attempt >= 2 && env.GITHUB_RUN_ATTEMPT === String(attempt)
    && env.GITHUB_REF === `refs/pull/${receipt?.number}/merge`
    && env.GITHUB_RUN_ID === String(receipt?.runId) && sha(env.GITHUB_SHA) && sha(receipt?.staleBase) && sha(receipt?.merge) && sha(receipt?.tree),
  "the local checkout needs a stale-merge receipt for this native pull request retry");
  const { GH_TOKEN, GITHUB_TOKEN, ...checkoutEnv } = process.env;
  const git = (...args) => execFileSync("git", ["--no-replace-objects", ...args], {
    cwd, env: checkoutEnv, encoding: "utf8", timeout: 120_000, stdio: ["ignore", "pipe", "pipe"],
  }).trimEnd();
  need(git("rev-parse", "HEAD") === env.GITHUB_SHA, "the local retry checkout must start at GitHub's original event commit");
  withRetryMerge(env, receipt, ({ merge, tree, expose }) => {
    need(merge === receipt.merge && tree === receipt.tree, "the local checkout did not reproduce the planned test merge");
    const depth = git("rev-parse", "--is-shallow-repository") === "true" ? ["--unshallow"] : [];
    const source = expose();
    git("fetch", ...depth, "--no-tags", "--no-recurse-submodules", "--no-write-fetch-head", "--no-auto-maintenance", "--", source, "refs/heads/retry");
    git("-c", `core.hooksPath=${source}`, "checkout", "--detach", "--no-recurse-submodules", merge);
    need(git("rev-parse", "HEAD") === merge, "the local checkout did not switch to the planned test merge");
  }, remote);
  return receipt.merge;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try { console.log(`Checked out locally verified test merge ${checkoutRetry(process.env, JSON.parse(process.env.CI_RETRY_RECEIPT))}.`); }
  catch (error) { console.error(String(error.stderr || error.message || error).trim()); process.exitCode = 1; }
}
