# Shared CI planner

A pull request's first run tests only the test files it changes and the tests that directly cover its changed files,
plus quick repository-wide checks, within a small job and minute limit. A nightly run tests everything and catches the
rest. A repository adopts it with `.delivery/ci.json`, four composite actions kept here (`actions/ci-plan`,
`actions/ci-required`, `actions/ci-record`, `actions/ci-footprints`) and the reusable workflow `nightly-triage.yml`.
A fifth action, `actions/runner-recovery`, reruns a run that failed only because GitHub never gave a job a hosted
runner, and the reusable workflow `nightly-gate.yml` starts the nightly full run near a set local time although GitHub
starts scheduled runs hours late.

## `.delivery/ci.json`

```json
{
  "jobs": {
    "checks": { "name": "Repository checks", "always": true },
    "names": { "inputs": ["packages/**", "tools/**"], "light": true },
    "control-panel": {
      "name": "Control panel tests",
      "inputs": ["packages/control-panel/**"],
      "ignore": ["**/*.md"],
      "tests": ["packages/control-panel/test/**/*.test.ts"],
      "test_minutes": 26
    },
    "node": { "name": "Node tests", "inputs": ["packages/**"], "covers": ["packages/runtime/test/**/*.test.ts"] },
    "native": { "name": "Host build and tests", "inputs": ["native/host/**"], "nightly_only": true }
  },
  "reads": { "packages/control-panel/test/design-tokens.test.ts": ["packages/control-panel/ui/**/*.css"] },
  "global_inputs": [".github/**", "package.json", "pnpm-lock.yaml"],
  "durations": { "packages/control-panel/test/host-runner.test.ts": 240 },
  "max_test_jobs": { "pull_request": 4, "night": 6 },
  "first_run": { "max_jobs": 2, "max_minutes": 15, "shared": 10 },
  "main_push": "reached",
  "fix_scope": "failed-plus-reach",
  "bisect_setup_command": "corepack enable && pnpm install --frozen-lockfile",
  "bisect_command": "node --test {file}"
}
```

- A job's `inputs` are the files that make it relevant; `ignore` removes some. A job with `tests` is a test job: its
  matrix groups are test files. A job without `tests` runs whole or not at all. `light: true` marks a job that also
  runs on drafts; a light job has no tests.
- `always: true` marks a whole job that runs in every plan that tests anything: every first run, fix round and full
  run, and the push of a merge. Put the quick checks about the whole repository in one such job, such as types, file
  sizes, banned names and module boundaries: no footprint reaches them, so a first run would otherwise leave them to the
  nightly. Draft, `hold` and `skip` plans skip it unless it is also `light`. An `always` job has no `tests` and is not
  `nightly_only`; a value other than `true` or `false` is a configuration error.
- `covers` lists the test files a whole job runs, for a job that runs a package's own test command instead of planned
  files. A first run starts it only when one of those tests is changed or directly covers a changed file (below); a
  whole job without `covers` runs when a changed file is among its inputs. `covers` is only for a whole job that is
  neither `light` nor `always`.
- `nightly_only: true` marks a job too long for pull requests. It runs only in scheduled and manually dispatched runs.
  Every pull-request plan skips it, including a full one after a conflict merge, and so does every push to the default
  branch. The nightly full run and its triage report what it finds. A job cannot be both `light` and `nightly_only`,
  and a value other than `true` or `false` is a configuration error.
- `test_minutes` (optional, a positive number) is how long a job's `ci-record` step lets its tests run before it ends
  them itself, so the job fails with its log and `failed-tests.json` instead of being cancelled at its `timeout-minutes`
  with neither. It counts from the start of that step: leave the job's setup and the uploads after it room below
  the job's limit, such as 26 for a 30-minute job. See [Time budget](#time-budget).
- `first_run` limits a pull request's first run and its fix rounds. `max_jobs` (default 2, or the number of test jobs a
  pull request can run when that is more) caps their matrix groups; a value below that number is a configuration
  error. `max_minutes` (default 15) caps the summed `durations` of the selected test files. `shared` (default 10): a
  changed file that more tests than this load or import is shared (a server, a panel, a package index); only the tests
  named after it run, and the rest wait for the nightly.
- `reads` optionally maps test files or globs to repository-relative path globs they read without importing, including
  files opened by a constructed path, folders walked and pages driven. A matching change selects each reader as a direct
  cover, even for a shared file, within `max_minutes`. Multiple matching keys combine. Once the map exists, every test
  in `tests` or `covers` that calls `readdir`, `opendir` or `glob` (including Sync variants) must match a key; use an
  empty list for tests that list only scratch files. When reads alone reach a whole job with `covers`, its estimated
  duration counts against the budget, using the sum of its covered files or its measured `duration_seconds`. Keep the
  measurements current. Whole jobs that already run without reads retain their previous budgeting behavior. Without
  the map no such check or selection occurs.
- `global_inputs` changing makes a push to the default branch full when it would otherwise plan what the merge reaches.
  A pull request never runs everything for one: its plan summary names the changed global inputs as left for the
  nightly. `nightly_only` jobs still skip.
- `smoke` is still accepted so existing files parse, but no plan adds smoke files any more: put such checks in an
  `always` job.
- `durations` maps a test file to seconds; a missing file counts as the median. Groups are balanced by it and the first
  run's minute limit counts it. The `ci-plan` action's `durations` input (or `--durations <file>`) names a JSON file of
  the same shape that replaces it, so a measured map need not be copied into `ci.json`.
- `min_group_seconds` (default 60): in a full or push plan, a job gets another matrix group only while its groups would
  each stay at least this long. `0` always fills the cap. A first run ignores it: a job there gets another group only
  while its groups would each run longer than `max_minutes` divided by `max_jobs`.
- `max_test_jobs` caps matrix groups across all test jobs in the other plans: `pull_request` for a fix round whose
  failed tests alone need more groups than `first_run.max_jobs`, `night` for everything else (schedule, dispatch, a
  conflict merge's full run, default-branch push). More test jobs than the cap is a configuration error.
- `main_push`: `reached` plans the merge diff unless the merged pull request's green run tested the change; `full`
  tests everything on each merge.
- `fix_scope`: `failed-plus-reach` reruns failed tests and what the fix reaches; `failed-only` drops the reach.
- `bisect_command`: nightly triage's bisect runs it per failing test file (`{file}` is replaced; exit non-zero = bad).
- `bisect_setup_command` (optional, default none): runs through `sh` from the repository root before `bisect_command` at
  every commit the bisect tests, such as `pnpm install` and a native build. A commit where it fails is skipped, not
  judged bad. Use `runs_on` on `nightly-triage.yml` for a Windows runner; `sh` comes with Git for Windows.
- Globs: `*` stays in one folder, `**` crosses folders, `{a,b}` alternates; paths are repository-relative.

## What a first run tests

A first run (`reached` on a pull request) and each fix round pick test files in this order, and keep them while their
summed durations fit `first_run.max_minutes`:

1. Failed test files of the previous run. They always rerun, even over the limit.
2. Test files the pull request adds or edits.
3. Tests that directly cover a changed file: tests that declare it in `reads`, tests that import it (relative imports, `require`, dynamic `import()` and
   `new URL(..., import.meta.url)`, read from the checkout) and tests named after it (`update-admission.test.ts` for
   `update-admission.ts`, in the closest folder; an `index` file has no namesake).
4. Tests the nightly footprint map shows loading a changed file, when no more than `first_run.shared` tests do.

A changed file that more tests than `first_run.shared` load or import runs its namesakes and tests that explicitly declare it in `reads`. A changed file no test
imports, is named after or loaded (documentation, type-only files, new files) runs nothing. Without a footprint map the
first run still selects by imports and names; it never falls back to a job's full set. The plan summary ends with the
limit, what the plan selected, and what it left for the nightly full run: the tests of shared files, the uncovered
files, the tests over the minute limit and the changed global inputs.

What this lets through until the nightly: a test that only loads a shared file, a test in another job than the change,
a change carried only by a global input or a type-only file, and two pull requests that pass apart and fail together.
The `always` job on the merge's push catches the last kind when one of its quick checks sees it.

## Modes

| Event | Mode | What runs |
| --- | --- | --- |
| schedule, manual dispatch | `full` | every job, every test |
| native rerun of an eligible failed pull-request workflow | `retry` | only the reported failed test files, the planned files of a single-group test job GitHub never gave a hosted runner, and each failed whole job with `retry_whole`, whole, from the unchanged PR head merged with the current default branch; a rerun whose first attempt was cancelled is planned like that first attempt (see [the retry](#retry-failed-files-against-the-current-default-branch)) |
| draft pull request | `light` | `light` jobs only |
| ready head with an unarchived OpenSpec change | `hold` | nothing: finalization pushes a new head that gets the real run |
| pull request with a commit, since its last completed run, that merged the default branch and had a conflict to resolve | `full` | every job except `nightly_only` ones, every test, once: the next push is planned from that run again |
| pull request whose previous run failed (passing over cancelled, `hold` and `light` runs) | `fix` | `always` jobs; per job: a job that succeeded runs only the first-run selection of the diff since the previous head (and nothing when `fix_scope` is `failed-only`); a failed job runs its failed test files (from each group's report) plus that selection; a failed group that left no report reruns its job's files from the previous plan, or the first-run selection of the whole pull request when that plan named none; a job the previous run's own `reached` or `fix` plan skipped counts as passed; any other job that did not succeed or never ran (skipped behind a failed job, cancelled, no plan artifact) gets the first-run selection of the whole pull request. If the previous run cannot be read, the whole pull request is planned as `reached` |
| other pull request | `reached` | `always` jobs and the first-run selection above |
| push to the default branch | `skip`, `checks`, `reached` or `full` | `skip` when the merged pull request's head had the same tree and a green run that was `reached` or `full` (only `full` when `main_push` is `full`); `full` when `main_push` is `full`; `checks` (only `always` jobs) when a green `reached`, `fix`, `full` or `retry` run of the merged pull request tested its change; otherwise `reached` (the first-run selection of the merge diff), or `full` when the diff is unknown or touches a global input |

A `nightly_only` job runs only in the schedule and manual dispatch row; every other row skips it.

A `hold` run skips every job, and `ci-required` fails it ("the plan is on hold"), so a pull request waiting for
OpenSpec finalization cannot read as green; finalization pushes a new head that gets the real run.
When the planner looks for a pull request's previous run it passes over `hold` and `light` runs as it does cancelled
ones, because they test only part of the change; a run whose plan artifact cannot be read is not passed over. So the
finalized head plans the same whether or not the finalization push cancelled the hold run: `reached` when no earlier
run failed, and that green run lets the merge's push skip its tree or run only its `always` jobs.
Git decides a conflict merge: the planner replays each merge commit whose other parent is in the default branch with
`git merge-tree --write-tree`. A merge since the last completed run counts; when a force push left that run's head
outside the branch, every merge since the base counts. A conflict resolved by a rebase leaves no merge commit and is
planned as an ordinary first run. Hold looks only at change folders the pull request itself adds or edits.
A repository without the planner holds validation on the change its pull request links with
[`actions/openspec-finalization`](../README.md#holding-validation-until-finalization).

## Wiring a workflow

```yaml
# A newer push cancels the older run of the same pull request. A rerun of a pull request run waits in that group
# instead of cancelling. Every other run, a manual dispatch on the pull request's branch included, has a group of its own.
concurrency:
  group: ci-${{ github.head_ref || github.run_id }}
  cancel-in-progress: ${{ github.event_name == 'pull_request' && github.run_attempt == '1' }}
jobs:
  plan:
    runs-on: ubuntu-latest
    # The planner lists Actions runs and downloads their artifacts (actions: read). It also reads the merged pull request
    # whose green run tested a push's change (pull-requests: read; a private repository refuses that read without it).
    # Full history lets it diff the pull request, find conflict merges and read the test files' imports.
    permissions: { contents: read, actions: read, pull-requests: read }
    outputs: { plan: "${{ steps.p.outputs.plan }}", jobs: "${{ steps.p.outputs.jobs }}", matrix: "${{ steps.p.outputs.matrix }}" }
    steps:
      - uses: actions/checkout@v7
        with: { fetch-depth: 0 }
      - id: p
        uses: timurproko/MyWorkflows/actions/ci-plan@main
  node:
    needs: plan
    if: fromJSON(needs.plan.outputs.jobs).node == 'run'
    strategy: { fail-fast: false, matrix: "${{ fromJSON(needs.plan.outputs.matrix).node }}" }
    name: ${{ matrix.name }}
    runs-on: windows-latest
    steps:
      # ... checkout, install ...
      - uses: timurproko/MyWorkflows/actions/ci-record@main
        with:
          job: node
          group: ${{ matrix.group }}
          args: ${{ join(matrix.files, ' ') }}
          footprints: ${{ contains(fromJSON('["schedule", "workflow_dispatch"]'), github.event_name) }}
  footprints:
    if: always() && contains(fromJSON('["schedule", "workflow_dispatch"]'), github.event_name)
    needs: node
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - uses: timurproko/MyWorkflows/actions/ci-footprints@main
  required:
    name: CI required
    if: always()
    needs: [plan, node]
    runs-on: ubuntu-latest
    steps:
      - uses: timurproko/MyWorkflows/actions/ci-required@main
        with: { plan: "${{ needs.plan.outputs.plan }}", needs: "${{ toJSON(needs) }}" }
```

The `job` input of `ci-record` is the job's id in `ci.json`. Name the matrix `name` so a job's runs read `<job name> 1/3`; the planner finds a previous run's failed jobs by that
prefix. The shared `plan` job id belongs to the caller, and so does concurrency: cancel an older pull-request run when a
newer push arrives, as above, so a busy branch holds one run's runners, not several. Only a first attempt cancels:
**Re-run all jobs** on a run that a newer push replaced enters the same group, and with `cancel-in-progress` true it
cancels the current head's run before its `Plan` can refuse the rerun. Keep a manual dispatch on the branch out of the
pull request's group too, or it cancels the pull request's run, and the next push cancels it. The group above gives
each push to the default branch a group of its own, so those runs never supersede each other; a repository that wants a
newer push to replace the older run, as a1 does, uses one group per event and pull request or branch,
`group: ci-${{ github.event_name }}-${{ github.event.pull_request.number || github.ref }}`, with
`cancel-in-progress: ${{ github.run_attempt == '1' }}`. The optional retry below
uses the original native workflow run and never starts automatically.
`ci-required` passes only when every planned job succeeded and every unplanned job was skipped, and fails when the
plan is missing or a job is neither planned nor ignored. Name the aggregate `CI required`.

The plan step prints `::warning::` whenever a GitHub read fails (a token without `actions: read` or
`pull-requests: read`, an API error) and plans more tests instead; its summary ends with `GitHub reads:` naming the
previous failed run, the footprint map's run and the merged pull request whose green run it found, or `none`.

## Retry failed files against the current default branch

On the failed **pull request run**, choose **Re-run all jobs**, or run:

```sh
gh run rerun <failed-run-id>
```

This starts a new attempt of the same workflow run so its native `CI required` job owns the result.
Do not choose **Re-run failed jobs** or rerun a single job: GitHub can reuse the original plan instead of running
`ci-plan` again. The old default-branch dispatch with a retry run ID is refused because a separate check on the
same head did not replace the original native failure. A normal default-branch dispatch still runs full CI.

If the native retry stopped before tests, use **Re-run all jobs** again on that same run after the planner problem is
fixed. For every intervening attempt, GitHub must show a completed failure or cancellation on the same run, suite and
head; a failed one must have one failed `Plan` job, one failed `CI required` job, and every other job skipped without
any steps or finished successfully before `Plan` started, such as a [nightly gate](#nightly-gate) that `Plan` waits
on. Keep the planner job
named `Plan` (or use the job ID `plan` as its default name) and make test jobs depend on it. If any intervening
attempt ran tests to a failure or has incomplete job evidence, the planner refuses recovery rather than repeating
those tests; push a new commit to get a new run. The planner reads the intervening attempts only once it finds
first-attempt evidence to use. An intervening attempt that was cancelled before any of its jobs
failed never finished, so it counts as no finished failure: a third attempt after a cancelled failed-file retry runs
that same retry again. A cancelled attempt in which a job had already failed is still refused.

When the first attempt was cancelled, before any job ran or after some jobs passed, it holds no complete list of failed
tests, and the planner never reads it as one. **Re-run all jobs** then plans the pull request's normal first run again,
as for a new run of the same event, on the same test merge as the cancelled attempt, and `CI required` passes when that
plan's jobs pass. As for a retry, the planner refuses unless the run is still the head's latest pull-request run of
this workflow, the head is unchanged, the pull request is open and ready, and GitHub reports a clean merge with the
default branch. Every later attempt of that run plans the same way, also a third attempt after a cancelled second one.

The source must be the current head's latest pull-request run of this workflow. The PR must be open, ready,
and from the same repository into its default branch. The first attempt must be a completed failure with a
native failed `CI required` job, a complete plan and job list, and usable reports from the failed groups.
In `.delivery/ci.json`, set `retry_step` to the **name of the step that calls `ci-record`** in each eligible matrix job
(for example, `"retry_step": "Run the group's control-panel test files"`). The retry validates that configuration
from the exact live default tip. It keeps each failed group's native job name but runs only its verified failed
files. In a test job, a failed setup step, a cancelled job, a failure outside the `retry_step` step, a missing or empty
report, or a reported file that is no longer an eligible test in the merge refuses the retry. There is no fallback to
whole shards, smoke, reach or nightly tests.

A whole job (one without `tests`) names no failed tests, so a retry can only run it again whole. Set
`"retry_whole": true` on each whole job that uses the checkout steps below. When such a job did not succeed in the
first attempt, however it ended, the retry runs it again whole beside the reported failed files of the test groups,
keeping its native job name, and `CI required` passes when they all pass. A first attempt in which only such jobs
failed keeps its plan as evidence as well, so its retry runs only those jobs. A whole job without `retry_whole` may not
follow the retry's test merge, so when one failed, **Re-run all jobs** plans the pull request's normal first run again,
as for a cancelled first attempt. `retry_whole` is `true` or `false`, on a whole job that is not `nightly_only`.

In a test job, a group GitHub never gave a hosted runner is the one cancelled job a retry accepts. The planner reads it as
[runner recovery](#runner-recovery) does: cancelled with an explicit empty steps list and only GitHub's allocation
annotation at failure level. Such a job ran nothing, so it is never read as a list of failed tests. When it is the
only group of an eligible test job, the retry runs it again with that job's files from the original plan, beside the
reported failed files of the other groups, and `CI required` passes when they pass; a whole job with `retry_whole` runs
again whole. The plan lists a job's files but not how they were split into groups, so for a group of a job split into
several groups, or a job that is neither an eligible test job nor a whole job with `retry_whole`, no safe list exists:
**Re-run all jobs** then plans the pull request's normal first run again, as for a cancelled first attempt. Every other
cancelled group of a test job still refuses the retry.

GitHub's list proves this is still the latest run; direct reads identify the active native attempt
and its failed first attempt. Only artifacts from before **attempt two** began are eligible as first-attempt evidence,
even when recovering on a later attempt.

On an eligible PR's failed first attempt, `ci-required` also copies the plan and available failed-file reports
from that run's artifacts to its native job log before returning failure, when a planned job a retry can run again (a
test job with `retry_step` or a whole job with `retry_whole`) failed or was cancelled. If GitHub no longer serves an artifact on the retry, the planner reads that exact first-attempt job's log, after verifying the GitHub Actions check and
job IDs for the run, suite and head. Terminal escapes elsewhere in that log do not stop the download. The planner
neither prints the log nor strips escapes to make evidence records parse. A conflicting artifact is not treated as
missing. Recovered plans and reports must pass the same checks as artifacts. Incomplete or conflicting evidence in
either place still blocks the retry.

GitHub removes a first attempt's artifacts once **Re-run all jobs** starts, and `ci-required` copies nothing when no
planned job a retry can run again failed, such as when only a whole job without `retry_whole` failed. A first attempt that kept no plan in its
artifacts and no evidence record in its `CI required` log has nothing to retry: **Re-run all jobs** then plans the
pull request's normal first run again, as for a cancelled first attempt, on that attempt and every later one.
The aggregate job must not run pull-request code or print pull-request test output; it is the evidence publisher.

Use the existing planner workflow and normal pull request triggers. In `jobs.plan`, expose two outputs alongside
its plan, matrix and jobs. Remove the old `retry_run` dispatch input and its mapping to `ci-plan` when adopting.

```yaml
outputs:
  checkout: ${{ steps.p.outputs.checkout }}
  retry: ${{ steps.p.outputs.retry }}
```

In every eligible test job and every whole job with `retry_whole`, use these checkout steps before setup or tests. Keep
any ordinary fetch-depth settings.
The local checkout path needs Git with `merge-tree --write-tree` and `contents: read` in the planner, test and aggregate jobs.

```yaml
- uses: actions/checkout@v7
  if: ${{ !needs.plan.outputs.retry || !fromJSON(needs.plan.outputs.retry).staleBase }}
  with:
    ref: ${{ needs.plan.outputs.checkout || github.sha }}
    persist-credentials: false
- uses: timurproko/MyWorkflows/actions/ci-retry-checkout@main
  if: ${{ needs.plan.outputs.retry && fromJSON(needs.plan.outputs.retry).staleBase }}
  with:
    retry: ${{ needs.plan.outputs.retry }}
```

In the aggregate job, keep the full `needs` list, host job name and normal `ci-required` inputs. Use only read permissions.
The planner also needs read access to actions, checks, contents and pull requests. The aggregate needs
`actions: read` on attempt one as well as on the retry so it can preserve evidence before the artifacts disappear.

```yaml
name: CI required
if: always() && !cancelled()
permissions: { actions: read, checks: read, contents: read, pull-requests: read }
# At the ci-required step, alongside plan and needs:
with:
  retry: ${{ needs.plan.outputs.retry }}
```

Use the existing test-only job permissions and don't pass secrets or use privileged self-hosted runners for PR code.
Keep default-branch caches, footprint collection and nightly work separate from the PR attempt. The shared actions
keep later plans and reports under attempt-specific names; give any additional caller artifacts unique attempt names
or skip them for retries. Do not overwrite the original `ci-plan` or `failed-tests-<job>-<group>` artifacts.
GitHub reruns the original workflow definition. An older PR that lacks the receipt or checkout wiring cannot use this
path just because the default-branch caller was updated. A run whose first attempt predates the evidence copy
still needs its original artifacts. A caller that honors the checkout output but lacks the local
checkout step will fail checkout on a stale merge, rather than fall back to the old event SHA.

The tested merge has the default tip the planner read and the unchanged PR head as its two parents. A cached PR base
SHA is not a veto: the planner pins the branch tip independently. When the test merge still names an older ancestor,
the planner fetches the branch and the PR head and computes the clean merge in an isolated Git repository. The test
job reproduces that commit and tree before checkout, also after the default branch has moved on, as long as the
planned tip is still in its history. No branch or synthetic commit is pushed. Right after the default branch moves,
GitHub reports no mergeability verdict while it recomputes one; the planner asks again for up to 30 seconds and
refuses only if GitHub still has none or reports a conflict.

After the tests pass, the aggregate verifies the current attempt, head and tested tree again. A pull request may merge
without updating to its default branch when they do not conflict, so a default branch that moved on after the plan
does not block the gate: the aggregate then fetches the branch and the PR head into an isolated Git repository and
requires the planned tip to still be in the branch's history and the unchanged head to merge with the branch's current
tip without conflicts. While GitHub recomputes mergeability after the move it may report no verdict; a conflict it
does report also blocks the gate. A moved head, a conflict, a rewritten default branch, an unknown merge or missing Git
evidence blocks the gate. The native job result is the only result named
`CI required` for this attempt; the retry writes no check run or commit status and needs no rule changes. It does not
replace the independent Delivery check or count as a full or reached run for skipping default-branch push CI; as the
run that finished testing the change, a green retry lets the merge's push run only its `always` jobs.

## Footprints and failed tests

A repository whose tests need its own wrapper passes it as the `runner` input of `ci-record`
(`runner: node tools/test-runner/run.mjs`). The action then runs `<runner> <reporter flags> <args>` instead of
`node --test <args>`; the runner must add `--test` itself and forward every argument to `node --test`, because the
reporter flags are how `failed-tests.json` is written.

`ci-record` runs `node --test` with `NODE_V8_COVERAGE` (only when `footprints` is true) and keeps the repository files
each test file's process loaded; a browser test lists the modules its page was served in a JSON file passed as
`browser-modules`. In a full run, scheduled or dispatched, a final job (`needs` the test jobs, `if: always()`) calls
`timurproko/MyWorkflows/actions/ci-footprints@main`, which merges the uploaded parts into `ci-footprints.json` and uploads
it as `ci-footprints`. The planner uses the newest scheduled or dispatched run on the default branch with a readable
map, even while other jobs are still running or if they failed. It passes over cancelled runs and runs without the
artifact, so an upload that has not happened yet does not displace an older map. It reads the 30 newest runs of each
event: a repository with the [nightly gate](#nightly-gate) has about nine scheduled runs a night, and only one has a map. Every run
uploads `failed-tests-<job>-<group>` (`failed-tests.json`: the failing test files, and in `tests` each failed test's name), which the next `fix` plan reads.
The Node reporter uses each file's summary to assign failures to the test file that ran, not the shared fixture that
registered a failing hook. If the file never reports a summary, the reporter keeps the failure's reported file.
Other runners write `{ "version": 1, "job": "<id in ci.json>", "group": <matrix group number>, "files": [...] }`
themselves, one per group, even when `files` is empty: the planner matches a report to a failed job by `job` and
`group`, and a failed group with no matching report reruns its job's files from the previous plan. Every run also uploads `ci-plan` (the plan
mode and each job's state), which the next fix round reads to tell a job it skipped on purpose from one that never ran.

### Time budget

GitHub keeps no log for a job it cancels at its `timeout-minutes`, and the steps after the running one do not run, so a
test group that stalls leaves neither its log nor its `failed-tests.json`. A job's `test_minutes` in
`.delivery/ci.json`, or the `test-minutes` input of `ci-record` (which wins), gives its tests a budget under that
limit; `ci-record` reads the job in `ci.json` by its `job` input (`config` names another file). When the budget runs
out, `ci-record`:

- prints an error annotation naming the test files still running and how many never started, and lists those in the log;
- ends the test runner and every process under it: `taskkill /t /f` on Windows, and elsewhere SIGTERM to the runner's
  own process group, then SIGKILL five seconds later;
- writes `failed-tests.json` with the files that failed, those still running and those never started in `files`, so the
  next fix round or retry tests all of them, the failed tests it had seen in `tests`, and
  `"stopped": { "minutes": 26, "running": [...], "not_run": [...] }`;
- uploads it and fails, so the job ends as failed and GitHub keeps its log.

`ci-record`'s reporter notes each file as Node queues, starts and finishes it, so this needs Node's test runner with the
reporter flags (a `runner` must pass them on). Test files named in `args` that Node never queued count as never
started, for a runner that hands Node its files in several runs. When neither names a test file, `ci-record` cannot
tell what did not finish and removes `failed-tests.json`, so the next fix round reruns the group's files from the
previous plan. A file never started failed nothing: a retry that passes does not list it as flaky, and the nightly
bisect leaves it out. On Windows a process whose parent ended before the budget cannot be traced to the runner, so it
is not ended.

## Nightly gate

GitHub documents that a scheduled run can be delayed when load is high and dropped when it is high enough. In November
and December 2026 the scheduled runs of the repositories using this planner were created 3 to 9 hours after their cron
time on most nights, and up to 22 hours late in the first half of December, so no single cron time starts the nightly
full run near a chosen hour. A delayed run waits in a queue that serves the evening's cron times in order, so tries every
hour through the evening cover a delay from none to more than eight hours. The reusable `nightly-gate.yml` lets one try
a night run the work:

- A night begins at `at` (default `02:00`) in `timezone` and lasts until that time the next day, across clock changes.
- The first scheduled run created in a night claims it: the gate's `Claim the night's run` step succeeds and its `run`
  output is `true`, so the rest of that scheduled run does the night's work. It still reads `event=schedule`, and a
  failure in it is the run's `failure`.
- Every other try that night ends green within seconds with `run` false: the caller skips its work and its aggregate.
  A scheduled run from before a repository adopted the gate counts as the night's work too.
- A try created after the window still claims a night no try has claimed, so a night GitHub delivers late still gets
  one run, later. A rerun of the run that claimed the night runs the work again; a rerun of another try does not.
- The gates of one workflow run one at a time, in the order they started waiting (`concurrency` with `queue: max`), so
  each reads every claim made before it, also when several tries arrive together.
- With `after`, a workflow file name, a try also waits until that workflow's run of the same night has completed, with
  any result; a later try runs it. A publication that follows a regression this way needs its own tries to go on later
  than the regression's.

Give the tries as schedule entries with a `timezone`: hourly from the evening before to just after `at`, so the last
one is still on time on a night GitHub starts runs without delay. Call the gate on every event, and let everything else
wait on it. On any event other than a schedule the gate answers `run` true without reading a run, so pull requests,
pushes and manual dispatches plan as before. Do not skip the gate outside schedule events: GitHub skips a job when any
job before it in its chain of `needs` was skipped, unless the job's own `if` uses a status function such as `always()`
or `!cancelled()`. `plan` would still run, but every job that needs it would be skipped, and `CI required` would fail
every pull request.

```yaml
on:
  schedule:
    # Hourly tries, 18:17 to 02:17 Warsaw time; the nightly gate runs the night's work in the first one created after 02:00.
    - cron: '17 0-2,18-23 * * *'
      timezone: Europe/Warsaw
  # pull_request, push and workflow_dispatch as before
jobs:
  gate:
    name: Nightly gate
    # Every event: outside a schedule the gate answers run true. A skipped gate would skip every job after plan.
    permissions: { actions: read, contents: read }
    uses: timurproko/MyWorkflows/.github/workflows/nightly-gate.yml@main
    with: { at: "02:00", timezone: Europe/Warsaw, tools_ref: main }
  plan:
    needs: gate
    # Runs on every event except a scheduled try the gate held back.
    if: ${{ needs.gate.outputs.run == 'true' }}
    # ... the plan job of "Wiring a workflow"
  required:
    name: CI required
    # A held-back try skips the plan, so it skips the aggregate too and stays green.
    if: ${{ always() && (github.event_name != 'schedule' || needs.plan.result != 'skipped') }}
    needs: [plan, node]
    # ... the required job of "Wiring a workflow"
```

Every job of the workflow must wait on the gate, directly or through `plan`: a job that does not runs in every try. A
workflow without the planner puts the same `needs` and `if` on its first job. The gate job asks for `actions: read`,
which reading the runs and their jobs needs, and `contents: read` for its tooling; a caller that grants less fails at
startup. GitHub checks those grants before it reads the gate's `if`, so when the workflow with the tries is itself called
by other workflows, as a publication may be, each job that calls it grants them too, or keep the tries in a small
workflow of their own that calls it. A workflow-level `concurrency` group that all tries share must keep
`cancel-in-progress: false`: otherwise a held-back try cancels the run doing the night's work, and no later try runs it
again. Give scheduled runs a group of their own, such as one named after `github.run_id`, or keep the shared group
without cancelling; GitHub then keeps one waiting run per group and cancels an older waiting try when a newer one
arrives, which is harmless because a try whose gate never ran claimed nothing. A gate that cannot decide fails, so its
scheduled run fails and the next try decides again. On a private repository each try that ends at the gate uses about a minute of the
account's Actions minutes, and so does its triage; the gate job of every other run, which only answers `run` true,
uses about a minute too. Nightly triage passes over a green try the gate held back; the
footprint map, the trend judge and the last green night pass over it too. Its caller's concurrency group needs
`queue: max`, so the triage of the night's run waits behind the tries' triages instead of being cancelled.

### Start a dependent night on successful completion

To adopt this in a1, update its existing Publish workflow rather than dispatching a separate publisher. Keep its npm
trusted publisher workflow file and publishing concurrency. Add a `workflow_run` subscription to `Full regression`
using `types: [completed]`, keep the existing schedule as a fallback, and set `after_success: true` alongside `after`.
The workflow name in `workflow_run.workflows` is the upstream workflow's `name`; `after` is its file name. GitHub only
fires `workflow_run` when the subscriber workflow file is on the default branch. The two workflows must use the same
night cutoff (`02:00` in `Europe/Warsaw` for a1).

```yaml
on:
  workflow_run:
    workflows: [Full regression]
    types: [completed]
  schedule:
    - cron: '41 4 * * *' # Example fallback; keep the caller's existing tries.
      timezone: Europe/Warsaw
jobs:
  gate:
    name: Nightly gate
    permissions: { actions: read, contents: read }
    uses: timurproko/MyWorkflows/.github/workflows/nightly-gate.yml@main
    with:
      at: "02:00"
      timezone: Europe/Warsaw
      after: full-regression.yml
      after_success: true
      tools_ref: main
  publish:
    needs: gate
    if: ${{ needs.gate.outputs.run == 'true' && needs.gate.outputs.tested_sha != '' }}
    runs-on: ubuntu-24.04
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          ref: ${{ needs.gate.outputs.tested_sha }}
          persist-credentials: false
      # Existing publishing steps and their job permissions go here.
```

Both triggers use the same gate job and claim for their night. A scheduled try that arrives while the regression is
running skips; the completion can then claim even if there is no later try. The gate checks the exact parent run and
attempt for a completion, or looks for a qualifying run that night for a schedule. It requires a successful scheduled
run on this repository's default branch that did work, not a green run held back by its gate. The upstream workflow's
success must mean its required regression lanes passed. A completion created after the cutoff cannot carry a regression
from the prior night into the new one. Rerunning the gate does not reclaim an already claimed night in this mode.

Check out `tested_sha` wherever the nightly jobs build or publish. Do not fall back to `github.sha` or the branch tip
for these triggers: the default branch can move between regression and publication. If the workflow also supports
manual runs, keep their checkout separate; the gate leaves `tested_sha` empty for non-nightly events. Keep queued
publication runs from cancelling each other, and make any Publish triage caller accept both nightly event types. Without
`after_success`, `after` still waits for completion with any result and `workflow_run` is not a nightly try.

## Nightly triage

Call `nightly-triage.yml` from a `workflow_run` workflow after a nightly run (and by dispatch with a run id). A
failure opens a draft pull request on `fix/nightly-<workflow id>-<UTC date>` labelled `nightly-failure`, with failing test names, 40 log
lines per failed job, the merges since the last green night and a bisect of up to five failing test files within
40 minutes. The bisect needs `bisect_command`, which must install what it needs and fail at the nightly head and pass at
the last green night, or the file is reported as not reproduced; it runs without any token in its environment. The fix
branch starts from the newest commit of the failing run's branch, fetched just before the push, not from the failing
commit: GitHub refuses the delivery App's push of a new branch whose workflow files differ from the default branch's,
and the App has no `workflows` permission. Later failures and green runs become comments on the open repair for that
workflow ([Several workflows, one caller](#several-workflows-one-caller)). It never merges.
For a completion-triggered failure, triage uses the tested commit from the gate's successful claim and checks both
nightly triggers for the last green run. If it cannot verify the failed run's tested commit, it reports the failure
without a comparison. Scheduled failures still use the scheduled history and workflow heads.
Before any of that, a run whose only failures are jobs GitHub never gave a hosted runner is rerun instead, at most twice
by default; see [Runner recovery](#runner-recovery). A green try that the [nightly gate](#nightly-gate) held back is
passed over before either: the recovery job reports it and the triage job is skipped. The trend folder and the last green
night pass over such tries as well. A repository can also judge a measurement over several nights; see
[Trend judge](#trend-judge).

The failed jobs it lists are those that failed and those GitHub cancelled before any step (an explicit empty steps
list), apart from the `ignore_jobs` gates. A pattern there matches the whole job name or, for a called workflow's job
(`<caller job> / <job>`), the part after the last ` / `; the default is `CI required`, the planner's aggregate. Each
failed job shows its failed steps, the failing test names its log reports and its last 40 log lines. Test names come
from node:test (`✖ name`), TAP (`not ok 3 - name`) and Vitest (` FAIL  <file> > <suite> > <test>`) lines. A job that
never started has no log; it is listed as having run no step, so a lane no hosted runner picked up is named once runner
recovery has used its attempts.

The label and the comments go through the caller's workflow token, not the App, and GitHub refuses the label with HTTP
403 unless that token holds `pull-requests: write`. The triage job asks for `actions: read`, `contents: read`,
`issues: write` and `pull-requests: write`. The runner recovery job before it asks for `actions: write`, which the
rerun request needs, and `checks: read`, which reading annotations on a private repository needs. A called job can
only narrow its caller's grant, so the caller must grant `actions: write`, `checks: read`, `contents: read`,
`issues: write` and `pull-requests: write`; a caller that grants less fails at startup.

```yaml
on:
  workflow_run: { workflows: [CI], types: [completed] }
  workflow_dispatch:
    inputs: { run_id: { description: CI run id to triage, required: true } }
permissions: {}
concurrency: { group: nightly-triage, queue: max }
jobs:
  triage:
    if: github.event_name == 'workflow_dispatch' || github.event.workflow_run.event == 'schedule'
    permissions: { actions: write, checks: read, contents: read, issues: write, pull-requests: write }
    uses: timurproko/MyWorkflows/.github/workflows/nightly-triage.yml@main
    with: { run_id: "${{ format('{0}', github.event.workflow_run.id || inputs.run_id) }}", tools_ref: main }
    secrets: { app_id: "${{ vars.DELIVERY_BOT_APP_ID }}", app_private_key: "${{ secrets.DELIVERY_BOT_PRIVATE_KEY }}" }
```

The caller's concurrency group lets one triage finish before the next starts. Two at once would each find no open
pull request and open two. With `queue: max` GitHub keeps up to 100 runs waiting in the group, in order. Without it,
GitHub keeps one run waiting, so a third run queued while one runs and one waits cancels the waiting one: with the
[nightly gate](#nightly-gate)'s hourly tries, that can drop the triage of the night's failing run. Keep the group on the
caller's workflow: the shared jobs set none, and a job that shares its own workflow's group is cancelled.

### Trend judge

Some measurements say little from one night: a startup time on a hosted runner can overrun its budget once and be fine
the next night. A repository judges such a measurement across nights with three optional inputs:

| Input | Default | Meaning |
| --- | --- | --- |
| `trend_command` | empty (off) | The judge, run through `sh` from the repository checkout with the trend folder's path appended as its last argument. Exit 0 means no finding; exit 1 is a finding whose Markdown is its standard output. |
| `trend_artifacts` | empty | Name pattern of the artifacts the folder holds for each run, as `gh run download -p` reads it (`*` matches any text). Required with `trend_command`. |
| `trend_runs` | `3` | How many runs the folder holds, this run included. |

On every green or failed run, before it proposes anything, the triage downloads the matching artifacts of this run and
of the `trend_runs` minus one newest completed runs of the same workflow on the same branch created before it, into one
folder:

```text
<trend folder>/
  index.json                   {"version":1,"runs":[{"id":52673523687,"number":139,"head_sha":"21ee04d...","url":"https://github.com/...","folder":"52673523687"}, ...]}
  52673523687/<artifact name>/...
  52452789798/<artifact name>/...
```

`index.json` lists the runs newest first, this run first. Each run has a folder named by its id with one folder per
matching artifact, as `gh run download` writes them; a run that uploaded no matching artifact has an empty folder. The
judge runs with no token in its environment, as the bisect does, and its standard error goes to the triage log. It may
install what it needs first in the same command, such as `npm ci && node scripts/trend.mjs`, since the path is appended
to the end of the command line.

- A finding on a green run opens the nightly pull request, or comments on the open one, the same way a failure does.
- A finding on a failed run joins the failure summary under `### Trend`.
- While a finding persists, no green note is posted.
- A broken judge must not read as a clean trend. Exit 1 with nothing on standard output, which is also how a Node
  script's uncaught error ends, is a finding that points to the triage log. Any other end, another exit code, a signal
  or a run past 10 minutes, is a finding that says the judge gave no verdict.

```yaml
    with:
      run_id: ${{ format('{0}', github.event.workflow_run.id || inputs.run_id) }}
      trend_command: node scripts/release/startup-budget-trend.mjs
      trend_artifacts: full-regression-*-package
      trend_runs: 3
```

### Several workflows, one caller

A caller may list several workflows in `workflow_run.workflows`, such as a full regression and a scheduled publication.
Each workflow gets its own repair, with change `fix-nightly-<workflow id>-<UTC date>` and branch
`fix/nightly-<workflow id>-<UTC date>`. If that change is active or archived on the base, or the branch already exists,
triage appends `-2`, `-3`, and so on to both names until it finds a free pair.

Each failure or finding comment names its workflow and carries a hidden line,
`<!-- nightly-triage: workflow <workflow id>, run <run id> -->`. Triage uses that workflow ID, not the repair's name,
to find an open pull request for a repeat failure, trend finding, or green run. That also finds older date-only
repairs and survives a workflow rename. If the repair has no such comments, triage checks the original run linked in
its proposal. A green publication run posts nothing on a pull request that only records a failed regression run.

### Flaky tests from the retry

The same triage job ends with a flaky-test step, whatever the night's result, and a caller needs no change for it. When a
pull request's retry passes, `ci-required` uploads `flaky-from-retry-<run id>` (14 days): the repository, run, pull
request and the tests the first attempt failed. `ci-record`'s `failed-tests.json` names them in `tests` (`{ file, name }`)
beside `files`; a report without `tests` still records its files, listed without a test name. A retry that fails, or a
run that never retries, uploads nothing.

The step reads the artifacts created since the newest closed `flaky-tests` pull request (at most 14 days back) and, when
they name any test, opens one draft pull request `fix(ci): flaky tests <date>` on `fix/flaky-tests-<date>`, labelled
`flaky-tests`, listing each test once with the runs and pull requests where it flaked, and holding an OpenSpec change like
the nightly pull request. With none it opens nothing. While one is open, a list that differs replaces its branch, title and
body and adds a comment; the same list changes nothing, so several triages in a day are harmless. The task it gives an
agent is to fix each flake without weakening any test, assertion, timeout or budget.

## Runner recovery

GitHub sometimes never gives a job a hosted runner: it cancels the job after about 15 minutes with no steps and the
failure annotation `The job was not acquired by Runner of type hosted even after multiple attempts`. No test ran, but a
gate that needs that job fails the run. `actions/runner-recovery` reads a completed run and requests a new attempt only
in that case. The shared nightly triage calls it before it opens or comments on a fix pull request, and a repository with
its own triage calls it the same way.

It requests a rerun only when all of these hold:

- The run completed as failed, cancelled or timed out, and every job of its latest attempt is completed with a conclusion
  GitHub documents.
- At least one job failed or was cancelled apart from the `ignore_jobs` gates, and every such job has an explicit empty
  steps list and failure annotations that are all GitHub's allocation message. Notices beside it, such as GitHub's macOS
  capacity notice, do not count.
- The run's attempt is below `max_attempt`.

Anything else leaves the run alone, so the triage reports it: a job that ran steps (a test failure or an ordinary
cancellation), a job without that annotation, annotations it cannot read, or a job in a state it does not know. Before
attempt two it waits 30 seconds and before attempt three 60 (30 seconds more for each later attempt), then reads the run
again; when another attempt has started by then, it requests nothing and reports that attempt. A rerun keeps the run's
event, so a caller that triages only `schedule` runs still sees the new attempt complete.

| Input | Default | Meaning |
| --- | --- | --- |
| `run_id` | required | The completed run to read. |
| `token` | `github.token` | Reads the run, its jobs and their annotations and requests the rerun: Actions write, and Checks read on a private repository (see below). |
| `rerun` | `all` | `all` reruns every job, which a gate that refuses evidence from an earlier attempt needs. `failed` uses GitHub's **Re-run failed jobs**, which also reruns the jobs that depend on them. |
| `max_attempt` | `3` | The last attempt a rerun may start: `3` allows two automatic reruns of a run, `1` turns recovery off. |
| `ignore_jobs` | empty | Downstream gates that fail only because a job they need never ran, one pattern per line; `*` matches any text. A pattern matches the whole job name or, for a called workflow's job (`<caller job> / <job>`), the part after the last ` / `. |

| Output | Meaning |
| --- | --- |
| `requested` | `true` when a newer attempt is on its way, because this call requested it or one had already started. Skip the fix pull request then: that attempt's completion triggers the triage again. |
| `attempt` | The attempt requested or already started; empty when `requested` is `false`. |
| `reason` | One sentence for the run summary: what was decided and why. |

Which token: the calling job's own `GITHUB_TOKEN` serves. GitHub documents that the events such a token causes start
no new workflow runs, apart from `workflow_dispatch` and `repository_dispatch`, but a run's completion is not one of
them: when a rerun requested with a workflow token ends, GitHub still triggers `workflow_run` workflows for it, both
after a full rerun and after **Re-run failed jobs**, as public run histories show. The job needs `actions: write`, and
`checks: read` on a private repository, where annotations are not public; without them GitHub refuses the request or
the read, `requested` is `false`, the reason says why, and the triage opens its fix pull request as before. A GitHub
App installation token with the **Actions** permission at **Read and write** works too.

`nightly-triage.yml` runs it in its own job, `Runner recovery`, with that job's workflow token, so the triage job that
runs the repository's bisect command never holds `actions: write`. It takes three inputs for it: `rerun` (default
`all`), `max_attempt` (default `3`) and `ignore_jobs` (default `CI required`, the planner's aggregate), which the
triage job also leaves out of the failed jobs it lists. The recovery job writes the reason to its summary, and the
triage job is skipped while `requested` is `true`. A recovery step or job that fails outright, on a wrong input for
example, does not stop the triage. A repository with its own triage wires the action before the step that proposes the
fix:

```yaml
permissions: # beside what the job's other steps need
  actions: write # the rerun request
  checks: read # annotations, on a private repository
steps:
  - id: recovery
    uses: timurproko/MyWorkflows/actions/runner-recovery@main
    with:
      run_id: ${{ github.event.workflow_run.id || inputs.run_id }}
      rerun: all
      ignore_jobs: Complete regression required
  - name: Propose the fix
    if: steps.recovery.outputs.requested != 'true'
    run: ...
```
