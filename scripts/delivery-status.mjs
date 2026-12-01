/** Reporting only: a successful waiting check never grants permission to promote or merge. */
const WAITING = new Map([
  ["closed", "Pull request is closed; nothing to promote or finalize."],
  ["unassociated", "No delivery checklist or linked change; nothing to promote."],
  ["legacy-version-1", "Legacy version-1 delivery is outside automatic version-3 finalization; nothing changed."],
  ["legacy-version-2", "Legacy version-2 delivery is outside automatic version-3 finalization; nothing changed."],
  ["draft", "PR stays draft: not a candidate for this inspection; nothing changed."],
  ["draft-ineligible-identity", "PR stays draft: fork or non-target candidate is outside App promotion; nothing changed."],
  ...["draft-head-changed", "draft-changed-before-ready", "draft-target-changed"].map(reason =>
    [reason, "PR stays draft: snapshot changed during inspection; awaiting the next delivery event."]),
  ...["target-changed-before-push", "head-changed-before-push", "body-changed-before-update", "head-changed-before-body-update"].map(reason =>
    [reason, "Delivery snapshot changed during reconciliation; no stale write was attempted; awaiting the next delivery event."]),
]);
const COUNTED = new Set(["draft", "draft-implementation-progress-incomplete", "draft-tasks-incomplete"]);
const SUCCESS = new Set(["promoted", "finalized", "refinalized", "already-finalized", "body-updated", "would-reconcile"]);

// Treat candidate text as data in Markdown and workflow-command messages, not markup or new commands.
export function safeStatusText(value) {
  return String(value ?? "").replace(/[\x00-\x1f\x7f-\x9f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 2000)
    .replaceAll("::", ": :").replace(/[&<>`*_[\]\\]/g, character => `&#${character.codePointAt(0)};`);
}

function validProgress(value, source) {
  return value?.source === source && Number.isSafeInteger(value.open) && Number.isSafeInteger(value.total)
    && value.open > 0 && value.open <= value.total;
}

/** An explicit waiting allowlist; neither a skipped disposition nor an unknown reason implies success. */
export function deliveryStatus(result) {
  const reason = result.reason;
  if (result.disposition !== "failed" && COUNTED.has(reason) && result.progress) {
    const source = reason === "draft-tasks-incomplete" ? "OpenSpec tasks" : "Implementation";
    if (validProgress(result.progress, source)) {
      const { open, total } = result.progress;
      let message = `PR stays draft: ${open} of ${total} outcomes are open (${source}).`;
      const implementation = result.implementationProgress;
      if (source === "OpenSpec tasks" && implementation?.source === "Implementation" && implementation.open === 0
        && Number.isSafeInteger(implementation.total) && implementation.total > 0) {
        message += ` PR Implementation: all ${implementation.total} outcomes are checked; OpenSpec tasks remain open.`;
      }
      return { exitCode: 0, message };
    }
  } else if (result.disposition !== "failed" && WAITING.has(reason)) {
    return { exitCode: 0, message: WAITING.get(reason) };
  }
  if (!reason && SUCCESS.has(result.disposition)) return { exitCode: 0, message: `Delivery ${safeStatusText(result.disposition)}.` };
  const detail = result.detail ? ` ${safeStatusText(result.detail)}` : "";
  return { exitCode: 1, message: `Delivery refused (${safeStatusText(reason ?? "internal-error")}): inspect the delivery refusal and repair it before rerunning.${detail}` };
}

export function deliverySummary(number, result) {
  const { message } = deliveryStatus(result);
  const commits = result.commits?.length ? `; pushed ${result.commits.map(commit => `${safeStatusText(commit.kind)} ${safeStatusText(commit.sha?.slice(0, 8))}`).join(", ")}` : "";
  return `- PR #${number}: ${message}${commits}${result.bodyUpdated ? "; body fence updated" : ""}${result.archive ? `; archive ${safeStatusText(result.archive)}` : ""}`;
}
