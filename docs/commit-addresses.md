# Commit addresses

A commit names people only by GitHub no-reply addresses (`<id>+<login>@users.noreply.github.com`, shown under
Emails in your GitHub settings): as author, as committer, and in trailers such as `Co-authored-by` or
`Signed-off-by`. A personal or work address never goes into a commit, its message or its files. Commits stay
readable by their ID after a branch is deleted, and a squash merge copies every branch author into a
`Co-authored-by` trailer on the default branch. GitHub's own addresses are accepted too: `noreply@github.com`, the
committer of commits made in its web interface, and `support@github.com`, which Dependabot signs off with.

Set the address for a repository with `git config user.email <id>+<login>@users.noreply.github.com`.
`GIT_AUTHOR_EMAIL` and `GIT_COMMITTER_EMAIL`, where an environment sets them, win over that setting.

Commits authored before 2026-12-30 12:00 UTC predate the rule. They stay as they are and hold neither a push nor a
merge; removing old addresses from history is separate work, never done by these checks.

## Before a push

`delivery pre-push` is what a Git pre-push hook runs. It refuses a push when a commit the push adds breaks the rule,
and names each commit and field (author, committer or trailer), never the address. Commits the remote already has
are not read again. When it cannot read the commits, it refuses the push without repeating Git's error, which can
quote private paths.

How a clone gets the hook:

- **A clone that uses Git's own hooks folder** (`.git/hooks`, no `core.hooksPath`): `delivery bootstrap` writes the
  hook when the clone has no pre-push hook. A repository's carried bootstrap file runs it from `prepare`, so
  installing dependencies is enough. The hook runs the managed copy's `delivery pre-push` and refuses the push when
  that copy is missing. The bootstrap rewrites only a hook it wrote. It leaves a hook someone else wrote, and a
  clone that uses Git LFS (whose own pre-push hook uploads its files), and says so each time it runs.
- **A repository with its own hooks folder** (`core.hooksPath`): its pre-push hook runs the current
  [bootstrap template](../templates/workflow-bootstrap.mjs) in pre-push mode, which also keeps the shared workflow
  current: `node scripts/workflow-bootstrap.mjs pre-push "$1" || exit 1`. That replaces a separate bootstrap line.
  It refuses the push when the shared check is not on the machine. Until the hook runs it, `delivery bootstrap`
  says so each time it runs.
- **A clone without a bootstrap file**: run `delivery bootstrap` in it once.

`git push --no-verify` skips any hook; the pull request is still checked.

## On a pull request

The required `Delivery check` of the [shared workflow](../.github/workflows/delivery.yml) reads a ready pull
request's commits as GitHub lists them and fails with `commit-address` when one breaks the rule, naming commits and
fields only. A clone without the hook is caught there. GitHub lists at most 250 commits of a pull request; when a
pull request has more, the check refuses because it could not read the rest. Every repository whose delivery caller
uses the shared workflow at `main` gets this without an edit.

## Fixing a refused commit

Set the no-reply address, then rewrite the named commits on your branch, for example
`git rebase --exec "git commit --amend --no-edit --reset-author" <base>`, and correct any trailer by hand. A branch
already pushed for a pull request is then pushed with `--force-with-lease`.
