# Shared CI planner

Pull requests test what a change reaches; a nightly run tests everything. A repository adopts it with
`.delivery/ci.json` and four composite actions kept here: `actions/ci-plan`, `actions/ci-required`,
`actions/ci-record` and the reusable workflow `nightly-triage.yml`.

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
    }
  },
  "global_inputs": [".github/**", "package.json", "pnpm-lock.yaml"],
  "durations": { "packages/control-panel/test/host-runner.test.ts": 240 },
  "max_test_jobs": { "pull_request": 4, "night": 6 },
  "main_push": "reached",
  "fix_scope": "failed-plus-reach",
  "bisect_command": "node --test {file}"
}
```

- A job's `inputs` are the files that make it relevant; `ignore` removes some. A job with `tests` is a test job: its
  matrix groups are test files. A job without `tests` runs whole or not at all. `light: true` marks a job that also
  runs on drafts; a light job has no tests.
- `global_inputs` changing makes the run full (the mode shows as `full`).
- `smoke` lists test files that always run with a relevant job in the reached, fix and push modes. Keep them short.
- `durations` maps a test file to seconds; a missing file counts as the median. Groups are balanced by it.
- `max_test_jobs` caps matrix groups across all test jobs: pull-request modes use `pull_request`, everything else
  (schedule, dispatch, default-branch push) uses `night`. More test jobs than the cap is a configuration error.
- `main_push`: `reached` plans the merge diff; `full` tests everything on each merge.
- `fix_scope`: `failed-plus-reach` reruns failed tests, what the fix reaches and smoke; `failed-only` drops the reach.
- `bisect_command`: nightly triage's bisect runs it per failing test file (`{file}` is replaced; exit non-zero = bad).
- Globs: `*` stays in one folder, `**` crosses folders, `{a,b}` alternates; paths are repository-relative.

## Modes

| Event | Mode | What runs |
| --- | --- | --- |
| schedule, manual dispatch | `full` | every job, every test |
| draft pull request | `light` | `light` jobs only |
| ready head with an unarchived OpenSpec change | `hold` | nothing: finalization pushes a new head that gets the real run |
| pull request whose previous completed, non-cancelled run failed | `fix` | that run's failed test files, plus (when `fix_scope` says so) what the diff since its head reaches, plus smoke; a failed job with no recorded files runs whole; `full` when the diff touches a global input |
| other pull request | `reached` | tests whose footprint meets a changed file, changed or new test files, smoke; a changed source file no footprint owns runs that job's full set |
| push to the default branch | `reached` or `full` | per `main_push`; `skip` when the merged pull request's head had the same tree and a green `full` run |

A `hold` run succeeds with every job skipped: the Delivery check, not tests, blocks an unarchived change from merging.
Without a footprint map (no green nightly with an uploaded `ci-footprints` artifact) every reached plan runs full.

## Wiring a workflow

```yaml
jobs:
  plan:
    runs-on: ubuntu-latest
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
          footprints: ${{ github.event_name == 'schedule' }}
  required:
    name: CI required
    if: always()
    needs: [plan, node]
    runs-on: ubuntu-latest
    steps:
      - uses: timurproko/MyWorkflows/actions/ci-required@main
        with: { plan: "${{ needs.plan.outputs.plan }}", needs: "${{ toJSON(needs) }}" }
```

Name the matrix `name` so a job's runs read `<job name> 1/3`; the planner finds a previous run's failed jobs by that
prefix. Concurrency, cancellation and the shared `plan` job id belong to the caller; there are no retries anywhere.
`ci-required` passes only when every planned job succeeded and every unplanned job was skipped, and fails when the
plan is missing or a job is neither planned nor ignored. Name the aggregate `CI required`.

## Footprints and failed tests

`ci-record` runs `node --test` with `NODE_V8_COVERAGE` (only when `footprints` is true) and keeps the repository files
each test file's process loaded; a browser test lists the modules its page was served in a JSON file passed as
`browser-modules`. The nightly merges the partial maps with `node scripts/ci-record.mjs merge ci-footprints.json <parts>`
and uploads `ci-footprints`; the planner reads the newest green nightly's artifact on the default branch. Every run
uploads `failed-tests-<job>-<group>` (`failed-tests.json`: the failing test files), which the next `fix` plan reads.
Other runners write `{ "version": 1, "files": [...] }` themselves.

## Nightly triage

Call `nightly-triage.yml` from a `workflow_run` workflow after the scheduled run (and by dispatch with a run id). A
failure opens one draft pull request `fix/nightly-<date>` labelled `nightly-failure`, with failing test names, 40 log
lines per failed job, the merges since the last green night and a bisect of up to five failing test files within
40 minutes (needs `bisect_command`). Later failures and the next green run become comments. It never merges.
