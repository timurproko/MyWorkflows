/**
 * Infinitary publishes a pull request description as a story: `## Why`, `## What changed`, `## Before and after`
 * and `## Checked` come first, the author's own sections follow as `## <title>` headings, and `### Risk` with the
 * risk table closes it. Each line of an author's section is published as its own paragraph with Markdown and HTML
 * escaped, so `- [x] Item.` arrives as `\- \[x\] Item\.` and `<details>` as `&lt;details&gt;`.
 *
 * A delivery written in that layout carries `## Proposal` through `## Automation` as those author's sections. The
 * delivery parsers read only that block, unescaped, so every Delivery rule applies to the text the author wrote.
 *
 * A delivery body handed over as the story's project text is published verbatim above the story instead: the body
 * starts at `## Proposal`, and the story follows from its `## Why`. The parsers read the text above the story as written.
 */

const STORY_HEADINGS = ["Why", "What changed", "Before and after", "Checked"];
const DELIVERY_HEADINGS = ["Proposal", "Implementation", "Acceptance", "Automation"];
const MAX_BODY_BYTES = 256 * 1024;
const ESCAPED = /\\([\\`*_{}[\]()#+.!|~/-])/g;
const ENTITIES = { lt: "<", gt: ">", amp: "&" };

/** The inverse of the story's escaping of one author line: backslash escapes, then the three entities it writes. */
export function unescapeStoryText(line) {
  return line.replace(ESCAPED, "$1").replace(/&(lt|gt|amp);/g, (_, name) => ENTITIES[name]);
}

/** Headings GitHub renders: outside code fences and HTML comments, as the Delivery layout check counts them. */
function renderedHeadings(lines) {
  const headings = [];
  let fence = null;
  let comment = false;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (comment) { if (line.includes("-->")) comment = false; continue; }
    if (line.includes("<!--")) { if (!line.includes("-->")) comment = true; continue; }
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence) {
      if (new RegExp(`^ {0,3}${fence.character}{${fence.length},}\\s*$`).test(line)) fence = null;
      continue;
    }
    if (marker) { fence = { character: marker[0], length: marker.length }; continue; }
    const heading = /^(#{1,6}) (\S.*)$/.exec(line);
    if (heading) headings.push({ level: heading[1].length, name: heading[2], index });
  }
  return headings;
}

/**
 * The line range of the Delivery sections in a story description, or null when the body is not one. `escaped` says
 * whether the story escaped them as its own sections or carries them as written above it.
 * Invariant: only an unambiguous story is unwrapped. Anything else, today's plain body included, is read as written,
 * so a Delivery heading outside the block, or text after Automation that is not a whole story, fails the existing
 * layout checks.
 */
export function storyDeliveryBlock(body) {
  if (typeof body !== "string" || Buffer.byteLength(body) > MAX_BODY_BYTES || body.replaceAll("\r\n", "").includes("\r")) return null;
  const lines = body.replaceAll("\r\n", "\n").split("\n");
  const firstLine = lines.find(line => line.trim());
  const headings = renderedHeadings(lines);
  const sections = headings.filter(heading => heading.level === 2);
  if (firstLine === `## ${DELIVERY_HEADINGS[0]}`) {
    const story = sections.findIndex(section => !DELIVERY_HEADINGS.includes(section.name));
    if (story < 0 || STORY_HEADINGS.some((name, index) => sections[story + index]?.name !== name)
      || sections.slice(story).some(section => DELIVERY_HEADINGS.includes(section.name))) return null;
    return { lines, from: sections[0].index, to: sections[story].index, escaped: false };
  }
  if (firstLine !== `## ${STORY_HEADINGS[0]}`) return null;
  if (STORY_HEADINGS.some((name, index) => sections[index]?.name !== name)) return null;
  const first = headings.findIndex(heading => heading.level === 2 && heading.name === DELIVERY_HEADINGS[0]);
  if (first < 0 || headings[first].index < sections[STORY_HEADINGS.length - 1].index) return null;
  let next = first + 1;
  while (next < headings.length && headings[next].level === 2 && DELIVERY_HEADINGS.includes(headings[next].name)) next += 1;
  const outside = headings.some((heading, index) => (index < first || index >= next)
    && heading.level === 2 && DELIVERY_HEADINGS.includes(heading.name));
  if (outside) return null;
  return { lines, from: headings[first].index, to: next < headings.length ? headings[next].index : lines.length, escaped: true };
}

/**
 * The Delivery sections of a pull request body as plain Markdown: a story description's block, unescaped where the
 * story escaped it, or any other body unchanged. The result of a story ends with one newline, like a written body file.
 */
export function deliveryText(body) {
  const block = storyDeliveryBlock(body);
  if (!block) return body;
  const text = block.lines.slice(block.from, block.to).map(line => !block.escaped || /^## /.test(line) ? line : unescapeStoryText(line));
  while (text.length && !text.at(-1).trim()) text.pop();
  return `${text.join("\n")}\n`;
}
