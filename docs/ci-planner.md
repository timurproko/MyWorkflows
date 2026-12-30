# Shared CI planner

Pull requests test what a change reaches; a nightly run tests everything. A repository adopts it with
`.delivery/ci.json`, four composite actions kept here (`actions/ci-plan`, `actions/ci-required`,
`actions/ci-record`, `actions/ci-footprints`) and the reusable workflow `nightly-triage.yml`.

## `.delivery/ci.json`

```json
{
  "jobs": {
    "names": { "inputs": ["packages/**", "tools/**"], "light": true },
    "control-panel": {
      "name": "Control panel tests",
      "inputs": ["packages/control-panel/**"],
      "ignore": ["**/*.md"],
      "tests": ["packages/control-panel/test/**/*.test.ts"],
      "smoke": ["packages/control-panel/test/delivery-gates.test.ts"]
    },
    "native": { "name": "Host build and tests", "inputs": ["native/host/**"], "nightly_only": true }
  },
  "global_inputs": [".github/**", "package.json", "pnpm-lock.yaml"],
  "durations": { "packages/control-panel/test/host-runner.test.ts": 240 },
  "max_test_jobs": { "pull_request": 4, "night": 6 },
  "main_push": "reached",
  "fix_scope": "failed-plus-reach",
  "bisect_setup_command": "corepack enable && pnpm install --frozen-lockfile",
  "bisect_command": "node --test {file}"
}
```

- A job's `inputs` are the files that make it relevant; `ignore` removes some. A job with `tests` is a test job: its
  matrix groups are test files. A job without `tests` runs whole or not at all. `light: true` marks a job that also
  runs on drafts; a light job has no tests.
- `nightly_only: true` marks a job too long for pull requests. It runs only in scheduled and manually dispatched runs.
  Every pull-request plan skips it, including a full one after a global input changed, and so does every push to the
  default branch. The nightly full run and its triage report what it finds. A job cannot be both `light` and
  `nightly_only`, and a value other than `true` or `false` is a configuration error.
- `global_inputs` changing makes the run full (the mode shows as `full`); `nightly_only` jobs still skip.
- `smoke` lists test files that run along with any job that runs in the reached, fix and push modes; a job that is
  skipped runs no smoke. Keep them short.
- `durations` maps a test file to seconds; a missing file counts as the median. Groups are balanced by it. The
  `ci-plan` action's `durations` input (or `--durations <file>`) names a JSON file of the same shape that replaces it, so a
  measured map need not be copied into `ci.json`.
- `min_group_seconds` (default 60): a job gets another matrix group only while its groups would each stay at least this
  long, so a handful of reached files run in one or two groups instead of filling the cap. `0` always fills the cap.
- `max_test_jobs` caps matrix groups across all test jobs: pull-request modes use `pull_request`, everything else
  (schedule, dispatch, default-branch push) uses `night`. More test jobs than the cap is a configuration error.
- `main_push`: `reached` plans the merge diff; `full` tests everything on each merge.
- `fix_scope`: `failed-plus-reach` reruns failed tests, what the fix reaches and smoke; `failed-only` drops the reach.
- `bisect_command`: nightly triage's bisect runs it per failing test file (`{file}` is replaced; exit non-zero = bad).
- `bisect_setup_command` (optional, default none): runs through `sh` from the repository root before `bisect_command` at
  every commit the bisect tests, such as `pnpm install` and a native build. A commit where it fails is skipped, not
  judged bad. Use `runs_on` on `nightly-triage.yml` for a Windows runner; `sh` comes with Git for Windows.
- Globs: `*` stays in one folder, `**` crosses folders, `{a,b}` alternates; paths are repository-relative.

## Modes

| Event | Mode | What runs |
| --- | --- | --- |
| schedule, manual dispatch | `full` | every job, every test |
| native rerun of an eligible failed pull-request workflow | `retry` | only the reported failed test files, from the unchanged PR head merged with the current default branch |
| draft pull request | `light` | `light` jobs only |
| ready head with an unarchived OpenSpec change | `hold` | nothing: finalization pushes a new head that gets the real run |
| pull request whose previous run failed (passing over cancelled, `hold` and `light` runs) | `fix` | per job: a job that succeeded runs only what the diff since the previous head reaches (and nothing when `fix_scope` is `failed-only`); a failed job runs its failed test files (from each group's report) plus what that diff reaches, and runs whole when a failed group left no report; a job the previous run's own `reached` or `fix` plan skipped counts as passed; any other job that did not succeed or never ran (skipped behind a failed job, cancelled, no plan artifact) is planned as reached from the whole pull request; smoke joins every job that runs; `full` when the diff touches a global input. If the previous run cannot be read, the whole pull request is planned as reached |
| other pull request | `reached` | tests whose footprint meets a changed file, changed or new test files, smoke; a changed source file no footprint owns runs that job's full set |
| push to the default branch | `reached` or `full` | per `main_push`; `skip` when the merged pull request's head had the same tree and a green run that was `reached` or `full` (only `full` when `main_push` is `full`) |

A `nightly_only` job runs only in the schedule and manual dispatch row; every other row skips it.

A `hold` run skips every job, and `ci-required` fails it ("the plan is on hold"), so a pull request waiting for
OpenSpec finalization cannot read as green; finalization pushes a new head that gets the real run.
When the planner looks for a pull request's previous run it passes over `hold` and `light` runs as it does cancelled
ones, because they test only part of the change; a run whose plan artifact cannot be read is not passed over. So the
finalized head plans the same whether or not the finalization push cancelled the hold run: `reached` (or `full` for a
global input) when no earlier run failed, and that green run lets the merge's push skip its tree.
Without a footprint map (no recent scheduled or dispatched run with an uploaded `ci-footprints` artifact) each job a
change reaches runs its full set. Hold looks only at change folders the pull request itself adds or edits.

## Wiring a workflow

```yaml
jobs:
  plan:
    runs-on: ubuntu-latest
    # The planner lists Actions runs and downloads their artifacts (actions: read). It also reads the merged pull request
    # that tested a push's tree (pull-requests: read; a private repository refuses that read without it).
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
prefix. Concurrency, cancellation and the shared `plan` job id belong to the caller; the optional retry below uses the original native workflow run and never starts automatically.
`ci-required` passes only when every planned job succeeded and every unplanned job was skipped, and fails when the
plan is missing or a job is neither planned nor ignored. Name the aggregate `CI required`.

The plan step prints `::warning::` whenever a GitHub read fails (a token without `actions: read` or
`pull-requests: read`, an API error) and plans more tests instead; its summary ends with `GitHub reads:` naming the
previous failed run, the footprint map's run and the tested-tree pull request it found, or `none`.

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
fixed. For every intervening attempt, GitHub must show a completed failure on the same run, suite and head, with one
failed `Plan` job, one failed `CI required` job, and every other job skipped without any steps. Keep the planner job
named `Plan` (or use the job ID `plan` as its default name) and make test jobs depend on it. If any intervening
attempt ran tests or has incomplete job evidence, the planner refuses recovery rather than repeating those tests.

The source must be the current head's latest pull-request run of this workflow. The PR must be open, ready,
and from the same repository into its default branch. The first attempt must be a completed failure with a
native failed `CI required` job, a complete plan and job list, and usable reports from the failed groups.
In `.delivery/ci.json`, set `retry_step` to the **name of the step that calls `ci-record`** in each eligible matrix job
(for example, `"retry_step": "Run the group's control-panel test files"`). The retry validates that configuration
from the exact live default tip. It keeps each failed group's native job name but runs only its verified failed
files. A failed setup step, a cancelled job, a non-test failure, a missing or empty report, or a reported file that
is no longer an eligible test in the merge refuses the retry. There is no fallback to whole shards, smoke, reach
or nightly tests. GitHub's list proves this is still the latest run; direct reads identify the active native attempt
and its failed first attempt. Only artifacts from before **attempt two** began are eligible as first-attempt evidence,
even when recovering on a later attempt.

On an eligible PR's failed first attempt, `ci-required` also copies the plan and available failed-file reports
from that run's artifacts to its native job log before returning failure. If GitHub no longer serves an artifact
on the retry, the planner reads that exact first-attempt job's log, after verifying the GitHub Actions check and
job IDs for the run, suite and head. Terminal escapes elsewhere in that log do not stop the download. The planner
neither prints the log nor strips escapes to make evidence records parse. A conflicting artifact is not treated as
missing. Recovered plans and reports must pass the same checks as artifacts. Missing or incomplete evidence in
both places still blocks the retry.
The aggregate job must not run pull-request code or print pull-request test output; it is the evidence publisher.

Use the existing planner workflow and normal pull request triggers. In `jobs.plan`, expose two outputs alongside
its plan, matrix and jobs. Remove the old `retry_run` dispatch input and its mapping to `ci-plan` when adopting.

```yaml
outputs:
  checkout: ${{ steps.p.outputs.checkout }}
  retry: ${{ steps.p.outputs.retry }}
```

In every eligible test job, use these checkout steps before setup or tests. Keep any ordinary fetch-depth settings.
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
replace the independent Delivery check or count as a full or reached run for skipping default-branch push CI.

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
artifact, so an upload that has not happened yet does not displace an older map. Every run
uploads `failed-tests-<job>-<group>` (`failed-tests.json`: the failing test files), which the next `fix` plan reads.
Other runners write `{ "version": 1, "job": "<id in ci.json>", "group": <matrix group number>, "files": [...] }`
themselves, one per group, even when `files` is empty: the planner matches a report to a failed job by `job` and
`group`, and a failed group with no matching report runs its job whole. Every run also uploads `ci-plan` (the plan
mode and each job's state), which the next fix round reads to tell a job it skipped on purpose from one that never ran.

## Nightly triage

Call `nightly-triage.yml` from a `workflow_run` workflow after the scheduled run (and by dispatch with a run id). A
failure opens one draft pull request `fix/nightly-<date>` labelled `nightly-failure`, with failing test names, 40 log
lines per failed job, the merges since the last green night and a bisect of up to five failing test files within
40 minutes. The bisect needs `bisect_command`, which must install what it needs and fail at the nightly head and pass at
the last green night, or the file is reported as not reproduced; it runs without any token in its environment. The fix
branch starts from the newest commit of the failing run's branch, fetched just before the push, not from the failing
commit: GitHub refuses the delivery App's push of a new branch whose workflow files differ from the default branch's,
and the App has no `workflows` permission. Later failures and the next green run become comments. It never merges.

The label and the comments go through the caller's workflow token, not the App, and GitHub refuses the label with HTTP
403 unless that token holds `pull-requests: write`. The triage job asks for `actions: read`, `contents: read`,
`issues: write` and `pull-requests: write`, and a called job can only narrow its caller's grant, so the caller must
grant all four; a caller that grants less fails at startup.

```yaml
on:
  workflow_run: { workflows: [CI], types: [completed] }
  workflow_dispatch:
    inputs: { run_id: { description: CI run id to triage, required: true } }
permissions: {}
jobs:
  triage:
    if: github.event_name == 'workflow_dispatch' || github.event.workflow_run.event == 'schedule'
    permissions: { actions: read, contents: read, issues: write, pull-requests: write }
    uses: timurproko/MyWorkflows/.github/workflows/nightly-triage.yml@main
    with: { run_id: "${{ format('{0}', github.event.workflow_run.id || inputs.run_id) }}", tools_ref: main }
    secrets: { app_id: "${{ vars.DELIVERY_BOT_APP_ID }}", app_private_key: "${{ secrets.DELIVERY_BOT_PRIVATE_KEY }}" }
```
