// Equivalent to `git rev-parse --local-env-vars`, plus every config-injection entry (including indexed keys).
// Keep this block identical in the standalone bootstrap template, which cannot import the shared checkout yet.
export function managedGitEnvironment(env = process.env) {
  const local = new Set([
    "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_OBJECT_DIRECTORY", "GIT_DIR", "GIT_WORK_TREE",
    "GIT_IMPLICIT_WORK_TREE", "GIT_GRAFT_FILE", "GIT_INDEX_FILE", "GIT_NO_REPLACE_OBJECTS",
    "GIT_REPLACE_REF_BASE", "GIT_PREFIX", "GIT_SHALLOW_FILE", "GIT_COMMON_DIR",
  ]);
  return Object.fromEntries(Object.entries(env).filter(([key]) => {
    // Windows environment names are case-insensitive; do not retain a differently-cased selector there.
    const name = key.toUpperCase();
    return !local.has(name) && name !== "GIT_CONFIG" && !name.startsWith("GIT_CONFIG_");
  }));
}
