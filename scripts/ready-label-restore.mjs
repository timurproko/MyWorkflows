const SHA = /^[a-f0-9]{40}$/;
const leaves = value => {
  if (value?.truncated !== false || !Array.isArray(value.tree) || value.tree.some(entry => typeof entry.path !== "string" || !SHA.test(entry.sha ?? ""))) return null;
  return new Map(value.tree.filter(entry => entry.type !== "tree").map(entry => [entry.path, `${entry.mode}:${entry.sha}`]));
};

/** Prove the finalizer's restore operation, not just its subject or App identity.
 * Commit files bound the changed scope; Git tree identities prove moves preserve
 * bytes/modes and canonical specs reset exactly to the actual merge-base.
 */
export async function proveDeliveryRestore({ commit, change, specPaths, baseSha, get, files }) {
  const parent = commit.parents[0].sha;
  const before = leaves(await get(`/git/trees/${parent}?recursive=1`));
  const after = leaves(await get(`/git/trees/${commit.sha}?recursive=1`));
  const comparison = await get(`/compare/${parent}...${baseSha}`);
  const baseline = comparison.merge_base_commit?.sha;
  if (!before || !after || !SHA.test(baseline ?? "")) return false;
  const base = leaves(await get(`/git/trees/${baseline}?recursive=1`));
  if (!base) return false;
  const pattern = new RegExp(`^(openspec/changes/archive/\\d{4}-\\d{2}-\\d{2}-${change}/)`);
  const archives = [...new Set([...before.keys()].map(path => pattern.exec(path)?.[1]).filter(Boolean))];
  if (archives.length !== 1) return false;
  const archive = archives[0], active = `openspec/changes/${change}/`;
  if ([...before.keys()].some(path => path.startsWith(active))) return false;
  const allowed = path => path.startsWith(archive) || path.startsWith(active) || specPaths.includes(path);
  if (!files.length || files.some(file => !allowed(file.filename) || file.previous_filename && !allowed(file.previous_filename))) return false;
  const expected = new Map([...before].filter(([path]) => allowed(path)));
  if (!expected.has(`${archive}.openspec.yaml`) || !expected.has(`${archive}acceptance.md`)) return false;
  for (const [path, value] of before) if (path.startsWith(archive)) {
    expected.delete(path);
    if (path !== `${archive}acceptance.md`) expected.set(`${active}${path.slice(archive.length)}`, value);
  }
  for (const path of specPaths) {
    if (base.has(path)) expected.set(path, base.get(path)); else expected.delete(path);
  }
  const actual = new Map([...after].filter(([path]) => allowed(path)));
  return actual.size === expected.size && [...expected].every(([path, value]) => actual.get(path) === value);
}
