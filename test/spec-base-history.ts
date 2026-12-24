import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { brotliDecompressSync } from "node:zlib";

// One real pull request (timurproko/xrbuild#442) whose finalized head the delivery bot merged main into twice. The
// fixture holds each named commit's canonical control-panel spec, OpenSpec configuration and archived change, read
// from that public repository's history; every blob is checked against its Git object id below.
export const CHANGE = "update-merges-into-branch";
export const ARCHIVE = `openspec/changes/archive/2026-12-23-${CHANGE}/`;
export const SPEC = "openspec/specs/control-panel/spec.md";

/** Bot merge dbd31500: Git merged this head and main with no conflict. */
export const CLEAN = {
  mergeBase: "96311a8fea5e1f30c25fb2482ef59ba3ec040ae9", head: "b9918c1d359607d6f3885134c11221b4ed2734b6",
  target: "8e21bbce4b85eff7269c8b9266779373c7b50e49", behindBy: 3,
  /** The bot's re-finalization after that merge: the delta replayed onto main's spec. */
  refinalized: "e12cf351581c9c7147cc167919710728f68da313",
};

/** Bot merge 339971ca: this head and main conflict in the control-panel spec. */
export const CONFLICT = {
  mergeBase: "aa98520f2f7cb50a0fdafe20a495eb11785fd97d", head: "246fe040baf189dd4bcd3d066bdb7e5c2413b2d6",
  target: "848c2ebea2b78f67a7e5af6b3e3b059414d350e6", behindBy: 4,
  refinalized: "677bb1b0a6c4dd0affe5c765c4307597894e063c",
};

// Two real pull requests of the same repository whose active head the delivery bot merged main into on its first
// finalization. Each records its active change, its merge base and target's control-panel spec and configuration, and
// the spec the bot wrote after that merge. Read with history(ACTIVE_HISTORY).
export const ACTIVE_HISTORY = "active-heads-history";

/** PR 440: the head finalized at its merge base merges into main's spec with no conflict. */
export const ACTIVE_CLEAN = {
  change: "design-system-composites", head: "13e7ae1863d08c4b4f6750e3c9018847a3b8f0f9",
  mergeBase: "511e503566c980ae692c15653ecef73c5fcccfe3", target: "63641cee5a2b589e9344c57c10eab1d815b56adf",
  /** The bot's finalization after merging main (bot merge fe17ba10). */
  refinalized: "9bac82f910504a28e64720725c22a867f6ee1902",
};

/** PR 444: finalized at its merge base, the head and main both append a requirement at the end of the spec. */
export const ACTIVE_CONFLICT = {
  change: "ledger-folder-stays-private", head: "cba52059177fd9f0444c9e465838e793b32c7dec",
  mergeBase: "0d811983fb0c87705eeb5412480589b8dbb3ba87", target: "511e503566c980ae692c15653ecef73c5fcccfe3",
  /** The bot's finalization after merging main (bot merge e75ccc9e). */
  refinalized: "5c832caaf8a651aceed95b1bbdedf4f4229fa692",
};

interface Recorded { repository: string; pull?: number; body?: string; trees: Record<string, Record<string, string>>; blobs: Record<string, string> }

export function gitBlobId(bytes: Buffer): string {
  return createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
}

export function history(name = "control-panel-history") {
  const recorded: Recorded = JSON.parse(brotliDecompressSync(readFileSync(new URL(`./fixtures/spec-base/${name}.json.br`, import.meta.url))).toString());
  const blobs = new Map(Object.entries(recorded.blobs).map(([id, text]) => {
    const bytes = Buffer.from(text);
    if (gitBlobId(bytes) !== id) throw new Error(`fixture blob ${id} does not hold its recorded bytes`);
    return [id, bytes];
  }));
  /** The recorded OpenSpec paths of one commit and their blob ids. */
  const tree = (commit: string) => {
    const entries = recorded.trees[commit];
    if (!entries) throw new Error(`fixture has no tree for ${commit}`);
    return new Map(Object.entries(entries));
  };
  const blob = (id: string) => blobs.get(id)!;
  const file = (commit: string, path: string) => {
    const id = tree(commit).get(path);
    return id === undefined ? null : blob(id);
  };
  const snapshot = async (commit: string) => ({ entries: tree(commit), blob: async (path: string) => file(commit, path) });
  return { repository: recorded.repository, pull: recorded.pull, body: recorded.body, tree, blob, file, snapshot };
}
