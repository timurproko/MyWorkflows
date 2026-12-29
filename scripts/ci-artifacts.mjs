import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const readError = (error) => String(error.stderr || error.message || error).trim().split(/\r?\n/)[0];

function readJsonFiles(dir, name) {
  const found = [];
  const walk = (d) => {
    for (const entry of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, entry.name);
      if (entry.isDirectory()) walk(p);
      else if (entry.name === name) found.push(JSON.parse(readFileSync(p, "utf8")));
    }
  };
  walk(dir);
  return found;
}

// The documents named `name` in a run's artifacts matching `pattern`. A run that simply has no such artifact is normal
// (null, quietly); any other failure, such as a token without `actions: read`, is reported by the caller's attempt.
export function artifactDocuments(gh, repo, runId, pattern, name) {
  const dir = mkdtempSync(join(tmpdir(), "ci-plan-"));
  try {
    gh(["run", "download", String(runId), "-R", repo, "-p", pattern, "-D", dir]);
    return readJsonFiles(dir, name);
  } catch (error) {
    if (/^(no valid artifacts found to download|no artifact matches any of the names or patterns provided)$/i.test(readError(error))) return null;
    throw error;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export function retryArtifactDocument(gh, repo, runId, artifact, file) {
  try {
    const docs = artifactDocuments(gh, repo, runId, artifact, file);
    if (docs && (docs.length !== 1 || docs[0] === null)) throw new Error(`expected exactly one ${file} in ${artifact}`);
    return docs?.[0] ?? null;
  } catch (error) {
    if (/\bHTTP (404|410)\b/.test(readError(error))) return null;
    throw error;
  }
}
