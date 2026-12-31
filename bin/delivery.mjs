#!/usr/bin/env node
// The local command agents and maintainers use. Every subcommand works from any repository checkout.
import { parseArgs } from "node:util";

const USAGE = `Usage: delivery <command>

  check-body --body-file <path> [--final]   Check body, change scope and pinned OpenSpec before publication
  check-body --pr <number> [--final]        Check the remote PR body and immutable OpenSpec head snapshot
  live on <folder> [--for <duration>] [--json]
                                            Explicitly requested live folder in the primary checkout; default 8h,
                                            maximum 24h. Local ignored marker; no branch, index or source changes
  live off <folder> [--json]                Revoke a live folder and remove its owned marker, never source
  live status [<folder>] [--json]           Read live-folder request owner, scope and expiry; no renewal
  live app <app> [--json]                   Resolve one app under accepted repository policy; read-only
  start <type>/<short-name> [--base <branch>]
                                            Start, or return to, one task's checkout and print its path: a slot
                                            from the treehouse pool when pooled worktrees are on, else
                                            .worktrees/<short-name>, on a branch cut from origin's default
                                            branch, or from --base. A pooled machine never falls back to
                                            .worktrees/ and refuses to continue a checkout in the other place
  start --detach <name> [--base <branch>]   The same for a checkout without a branch, for reading only.
                                            --json prints path, branch, created and pooled as one JSON line
  cleanup [--apply] [--path <worktree>] [--json]
                                            Preview, or with --apply revoke local live-folder markers (never source),
                                            then act on: merged clean worktrees (a pool slot
                                            is returned to its pool instead) and local branches whose upstream
                                            is gone, deleted only when their pull request keeps every commit;
                                            a clean primary checkout on the default branch is fast-forwarded;
                                            idle pool slots beyond the warm reserve are destroyed safely;
                                            verified stale registrations and an empty .worktrees/ are cleared.
                                            --path limits it to one task; nothing else is touched.
                                            Prints one summary line and a reasoned "Left alone" list, or with
                                            --json one version 1 JSON object. Exit 0 complete, 1 deferred,
                                            failed or partial, 2 a usage error before anything was done
  pending [--json]                          List what cleanup left alone, per repository, with first-seen age;
                                            read-only
  finish <worktree> [--force]               Remove one task's worktree and its merged branch; the worktree is
                                            named by path, by its folder under .worktrees/, or by its branch.
                                            --force also discards its uncommitted, untracked and ignored
                                            files, never commits that are not merged
  pre-push [<remote> [<url>]]               What a Git pre-push hook runs: refuse, with exit code 1, a push whose
                                            new commits name someone by an address that is not a GitHub no-reply
                                            address. Reads the push git describes on standard input; names
                                            commits and fields, never an address
  guard [<command>...]                      Refuse, with exit code 2, a shell command that creates a worktree
                                            with Git; an agent's pre-command hook runs it, with the command
                                            as arguments or as the hook's JSON on standard input
  pool [on|off] [--keep-idle <n>] [--json]  Show, or set, whether this machine uses pooled worktrees; they
                                            need treehouse installed. --keep-idle sets how many idle slots
                                            cleanup keeps warm in each pool (default 2)
  protect [--repo <owner/name>] [--apply]   Compare defaults or the repository's .github/protection.json;
                                            --apply installs missing protection. Changing existing rules
                                            also requires --allow-rule-changes
  fast-merge --repo <owner/name>            Read-only drift report and exact strict-bit proposals; no apply mode
                                            Repeat --repo to inspect a named list
  base-health --repo <owner/name>           Product test evidence for the exact default head; read-only
  instructions [--apply]                    Check managed instructions and candidate repository rules;
                                            --apply writes only AGENTS.md and CLAUDE.md
  repo-rules [--json]                        Read accepted repository policy and catalog at origin's default head
  repo-rules --skill <name> --at <sha>        Read one cataloged skill from the same accepted snapshot
  openspec <arguments>                      Run OpenSpec at the version the shared workflow pins, for example
                                            delivery openspec validate --all --strict
  install [--dev]                           Download the shared workflow to ~/.workflow and link
                                            its skill and this command from there; --dev links this checkout
  status                                    Show the managed copy's pinned and installed OpenSpec version
  update                                    Fast-forward ~/.workflow now (otherwise hourly)
  bootstrap                                 Make ~/.workflow present and current, quietly and without ever
                                            failing; for a repository's install script or Git hook
`;

const [command, ...args] = process.argv.slice(2);

try {
  // Rationale: the guard runs before every shell command of an agent, so it does nothing but read its input.
  if (command && command !== "install" && command !== "update" && command !== "status" && command !== "bootstrap" && command !== "guard") {
    const { refreshManagedCopy } = await import("../scripts/managed-copy.mjs");
    const note = await refreshManagedCopy();
    if (note) console.error(note);
  }
  // The pre-command guard must never start another process, and a push prints only its own refusal. Every other
  // ordinary CLI start probes read-only.
  if (command !== "guard") {
    const { globalOpenspecWarning } = await import("../scripts/openspec-version.mjs");
    const warning = command === "pre-push" ? null : await globalOpenspecWarning();
    if (warning) console.error(warning);
  }
  if (command === "check-body") {
    const { main } = await import("../scripts/check-delivery-body.mjs");
    const result = await main(args);
    console.log(JSON.stringify(result, null, 2));
    if (!result.ok) process.exitCode = 1;
  } else if (command === "live") {
    const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { for: { type: "string" }, json: { type: "boolean" } } });
    const [operation, folder] = positionals;
    if (!["on", "off", "status", "app"].includes(operation) || positionals.length > 2 || operation !== "status" && !folder || operation !== "on" && values.for !== undefined) {
      throw new Error("use live on <folder> [--for 8h], live off <folder>, live status [<folder>], or live app <app>");
    }
    const { liveOn, liveOff, liveStatus, resolveLiveApp, formatLive } = await import("../scripts/live-folders.mjs");
    if (operation === "app") {
      const result = await resolveLiveApp({ app: folder });
      console.log(values.json ? JSON.stringify(result) : result.folder ?? `No default live folder: ${result.state}`);
    } else {
      const result = await ({ on: liveOn, off: liveOff, status: liveStatus })[operation]({ folder: folder ?? null, duration: values.for });
      console.log(values.json ? JSON.stringify(result) : formatLive(result));
    }
  } else if (command === "cleanup") {
    const json = args.includes("--json");
    const { cleanupRepository, exitCode, formatCleanup, usageEnvelope } = await import("../scripts/repository-cleanup.mjs");
    let values;
    let report;
    // Invariant: with --json every exit path prints exactly one envelope; 2 means nothing was done.
    try {
      ({ values } = parseArgs({ args, options: { apply: { type: "boolean" }, path: { type: "string" }, json: { type: "boolean" } } }));
      report = await cleanupRepository({ apply: Boolean(values.apply), only: values.path ?? null });
    } catch (failure) {
      if (!json) throw failure;
      report = usageEnvelope({ message: failure.message, apply: args.includes("--apply") });
    }
    console.log(json ? JSON.stringify(report, null, 2) : formatCleanup(report));
    process.exitCode = report.errors[0]?.phase === "usage" ? 2 : exitCode(report);
  } else if (command === "pending") {
    const { values } = parseArgs({ args, options: { json: { type: "boolean" } } });
    const { formatPending, listPending } = await import("../scripts/cleanup-pending.mjs");
    const { duration } = await import("../scripts/repository-cleanup.mjs");
    const list = await listPending();
    console.log(values.json ? JSON.stringify(list, null, 2) : formatPending(list, duration));
  } else if (command === "start") {
    const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { base: { type: "string" }, detach: { type: "string" }, json: { type: "boolean" } } });
    if (positionals.length !== (values.detach ? 0 : 1)) throw new Error("name exactly one branch as type/short-description, or one checkout with --detach");
    const { startWorktree } = await import("../scripts/worktree-pool.mjs");
    const started = await startWorktree({ branch: positionals[0] ?? null, detach: values.detach ?? null, base: values.base ?? null });
    // The path alone on stdout, so a script can take it; the rest is for a reader.
    console.error(`${started.created ? "started" : "continuing"} ${started.branch ?? `${values.detach} (no branch)`} in ${started.pooled ? "a pool slot" : "a worktree"}`);
    const { misplacedReport } = await import("../scripts/worktree-guard.mjs");
    for (const line of await misplacedReport()) console.error(line);
    const path = started.path.replaceAll("\\", "/");
    // --json is for a tool that hands its task checkouts to this command and must know whether the checkout is new.
    console.log(values.json ? JSON.stringify({ path, branch: started.branch, created: started.created, pooled: started.pooled }) : path);
  } else if (command === "guard") {
    const { readFileSync } = await import("node:fs");
    const { guard } = await import("../scripts/worktree-guard.mjs");
    let input = "";
    if (!args.length && !process.stdin.isTTY) { try { input = readFileSync(0, "utf8"); } catch { /* no input: nothing to refuse */ } }
    const refused = guard({ args, input });
    // Exit code 2 is what a pre-command hook reads as "do not run this"; the text goes to the agent.
    if (refused) { console.error(refused); process.exitCode = 2; }
  } else if (command === "pre-push") {
    const { positionals } = parseArgs({ args, allowPositionals: true, options: {} });
    if (positionals.length > 2 || process.stdin.isTTY) throw new Error("run it from a Git pre-push hook, which passes the remote and describes the push on standard input");
    const { readFileSync } = await import("node:fs");
    const { prePush } = await import("../scripts/commit-addresses.mjs");
    const result = prePush({ remote: positionals[0] ?? "origin", input: readFileSync(0, "utf8") });
    if (result.message) console.error(result.message);
    process.exitCode = result.exitCode;
  } else if (command === "pool") {
    const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { json: { type: "boolean" }, "keep-idle": { type: "string" } } });
    const { formatPool, poolState, writeCleanupIdleSlots, writePoolSetting } = await import("../scripts/worktree-pool.mjs");
    if (positionals.length > 1 || (positionals[0] && !["on", "off"].includes(positionals[0]))) throw new Error("use `delivery pool`, `delivery pool on` or `delivery pool off`");
    const keepIdle = values["keep-idle"];
    if (keepIdle !== undefined && !/^\d+$/.test(keepIdle)) throw new Error("--keep-idle takes a whole number of 0 or more");
    if (positionals[0]) await writePoolSetting(positionals[0] === "on");
    if (keepIdle !== undefined) await writeCleanupIdleSlots(Number(keepIdle));
    const state = await poolState();
    console.log(values.json ? JSON.stringify(state) : formatPool(state));
  } else if (command === "finish") {
    const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { force: { type: "boolean" } } });
    if (positionals.length !== 1) throw new Error("name exactly one worktree: its path, its folder under .worktrees/, or its branch");
    const { finishWorktree, formatFinish } = await import("../scripts/worktree-cleanup.mjs");
    const result = await finishWorktree({ target: positionals[0], force: Boolean(values.force) });
    console.log(formatFinish(result));
    if (!result.removed || result.failure) process.exitCode = 1;
    // Only this task's pending records change; every other one is left for the next full cleanup.
    const { recordFinish } = await import("../scripts/cleanup-pending.mjs");
    try { await recordFinish(result); } catch (failure) {
      console.error(`the cleanup journal was not updated: ${failure.message}`);
      process.exitCode = 1;
    }
  } else if (command === "fast-merge" || command === "base-health") {
    const { values } = parseArgs({ args, options: { repo: { type: "string", multiple: true } } });
    if (!values.repo?.length) throw new Error("name at least one --repo owner/name; this command is read-only");
    const { fastMergeReport, baseHealthReport } = await import("../scripts/delivery-diagnostics.mjs");
    for (const repository of values.repo) {
      const result = await (command === "fast-merge" ? fastMergeReport : baseHealthReport)({ repository });
      console.log(JSON.stringify(result, null, 2));
      if (result.status !== (command === "fast-merge" ? "aligned" : "passing")) process.exitCode = 1;
    }
  } else if (command === "protect") {
    const { values } = parseArgs({ args, options: { repo: { type: "string" }, apply: { type: "boolean" }, "allow-rule-changes": { type: "boolean" } } });
    const { formatProtection, protectRepository } = await import("../scripts/repository-protection.mjs");
    let repository = values.repo;
    if (!repository) {
      const { execFileSync } = await import("node:child_process");
      repository = execFileSync("gh", ["repo", "view", "--json", "nameWithOwner", "--jq", ".nameWithOwner"], { encoding: "utf8" }).trim();
    }
    const result = await protectRepository({ repository, apply: Boolean(values.apply), allowRuleChanges: Boolean(values["allow-rule-changes"]) });
    console.log(formatProtection(result));
    if (result.blocked) process.exitCode = 1;
  } else if (command === "instructions") {
    const { values } = parseArgs({ args, options: { apply: { type: "boolean" } } });
    const { inspectCheckout, LEFT_FOR_REVIEW } = await import("../scripts/repository-instructions.mjs");
    const { gitRoot } = await import("../scripts/repository-rules.mjs");
    const result = await inspectCheckout({ cwd: await gitRoot(), apply: Boolean(values.apply) });
    for (const line of result.lines) console.log(line);
    if (result.ok) console.log(result.lines.length ? "Agent instructions now match the shared template." : "Agent instructions match the shared template.");
    else { console.log(LEFT_FOR_REVIEW); process.exitCode = 1; }
  } else if (command === "repo-rules") {
    const { values } = parseArgs({ args, options: { json: { type: "boolean" }, at: { type: "string" }, skill: { type: "string" } } });
    if ((values.skill !== undefined) !== (values.at !== undefined)) throw new Error("pass --skill and --at together");
    const { readAcceptedRepositoryRules } = await import("../scripts/repository-rules.mjs");
    const result = await readAcceptedRepositoryRules({ at: values.at, skill: values.skill });
    console.log(!values.json && result.skill ? result.skill.text : JSON.stringify(result, null, 2));
  } else if (command === "openspec") {
    const { runOpenspec } = await import("../scripts/openspec-version.mjs");
    process.exitCode = await runOpenspec(args);
  } else if (command === "install") {
    const { values } = parseArgs({ args, options: { dev: { type: "boolean" } } });
    const { installEverything } = await import("../scripts/install.mjs");
    for (const line of await installEverything({ dev: Boolean(values.dev) })) console.log(line);
  } else if (command === "bootstrap") {
    const { bootstrap } = await import("../scripts/bootstrap.mjs");
    for (const line of await bootstrap()) console.error(line);
  } else if (command === "status") {
    const { managedRoot } = await import("../scripts/managed-copy.mjs");
    const { openspecStatusLine } = await import("../scripts/install.mjs");
    console.log(await openspecStatusLine(managedRoot()));
  } else if (command === "update") {
    const { refreshManagedCopy } = await import("../scripts/managed-copy.mjs");
    console.log(await refreshManagedCopy({ force: true }));
  } else {
    console.log(USAGE);
    if (command && command !== "help" && command !== "--help") process.exitCode = 2;
  }
} catch (error) {
  if (command === "live" && args.includes("--json")) console.log(JSON.stringify({ version: 1, ok: false, error: error.archiveDetail ?? error.message }));
  else console.error(`delivery ${command} failed: ${error.archiveDetail ?? error.message}`);
  process.exitCode = 2;
}
