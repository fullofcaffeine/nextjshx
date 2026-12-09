// The draw of the sealed D8 tasks (docs/dx-benchmark.md#the-sealed-task-set).
//
// Why: the design reviewer writes the candidates, so the reviewer must not
// also pick among them. The owner's random seed picks one candidate for each
// place. The owner checks the hash and the seed of each row against the
// owner's own copy, but a wrong pick in the table would still pass that
// check. So a test of the D8 runner recomputes every pick of the draw record
// table with this module, and a row with a wrong pick fails CI.
//
// What: a pick is the SHA-256 of the seed, one line feed, and the label, read
// as one integer, modulo the place's candidate count. A replacement takes the
// next candidate of the same place (after the last, the first), but never one
// that already left the set. Only a place with no candidate left gets a new
// commitment and a new seed; any other new draw is a re-roll. No seed is used
// twice, and only the first seed makes the block draw.

import crypto from "node:crypto";

// The fault classes for which a task leaves the sealed set (step 6 of the draw).
export const FAULT_CLASSES = Object.freeze(["unclear text", "wrong test", "shared-spec conflict", "leaked"]);

/** The pick of the place `label` that has `count` candidates: 0 is the place's first candidate in the list. */
export function drawPick(seed, label, count) {
  if (!Number.isInteger(count) || count < 1) throw new Error(`a place needs at least one candidate, not ${count}`);
  const hex = crypto.createHash("sha256").update(`${seed}\n${label}`).digest("hex");
  return Number(BigInt(`0x${hex}`) % BigInt(count));
}

const BLOCK = "[a-z0-9]+(?:-[a-z0-9]+)*";
const ENTRY_NAME = new RegExp(`^(${BLOCK})(?:/([1-9]\\d*))?$`);

/**
 * Reads a cell of places or picks: entries joined by `;`, each a name, a
 * colon, and numbers. A block name (`field-ledger-a: 2 3 2 2 2`) gives one
 * number for each of its places in order, from place 1; a place label
 * (`field-ledger-a/3: 2`) gives one number, and so does `keep`. Gives a Map
 * from each label to its number, or a problem.
 */
export function readDrawCell(cell) {
  const values = new Map();
  for (const entry of cell.split(";").map((part) => part.trim())) {
    const match = /^([^:\s]+):((?:\s+\d+)+)$/.exec(entry);
    const name = match === null ? null : ENTRY_NAME.exec(match[1]);
    if (name === null) return { problem: `"${entry}" is not "<block or label>: <numbers>"` };
    const numbers = match[2].trim().split(/\s+/).map(Number);
    const onePlace = name[2] !== undefined || name[1] === "keep";
    if (onePlace && numbers.length !== 1) return { problem: `"${entry}" names one place, so it gives one number` };
    const labels = onePlace ? [match[1]] : numbers.map((_, at) => `${name[1]}/${at + 1}`);
    for (const [at, label] of labels.entries()) {
      if (values.has(label)) return { problem: `"${label}" appears twice` };
      values.set(label, numbers[at]);
    }
  }
  return { values };
}

/**
 * The rows of the draw record table in the Markdown of docs/dx-benchmark.md:
 * the table whose header starts with `| Date | What |`. Backticks are left
 * out of each cell.
 */
export function drawTableRows(markdown) {
  const lines = markdown.split("\n");
  const start = lines.findIndex((line) => line.startsWith("| Date | What | Blocks"));
  if (start === -1) throw new Error("the draw record table is missing: no line starts with | Date | What | Blocks");
  const rows = [];
  for (let index = start + 2; index < lines.length && lines[index].startsWith("|"); index += 1) {
    const cells = lines[index].split("|").slice(1, -1).map((cell) => cell.replaceAll("`", "").trim());
    rows.push({ line: index + 1, cells });
  }
  return rows;
}

const sameLabels = (left, right) => [...left.keys()].sort().join(",") === [...right.keys()].sort().join(",");

/**
 * Every problem of the draw record table: a cell in the wrong form, a pick
 * that the seed does not give, or a draw that step 6 forbids. A commitment
 * row has the places and their candidate counts, the SHA-256 of
 * candidates.txt, and, once the owner gave it, the seed (32 hexadecimal
 * characters, from `openssl rand -hex 16`) and one pick for each place (with
 * `keep` for the block draw). A replacement row has the fault class, the
 * words "confirmed by the owner", and the new pick of one place, which is the
 * next candidate after that place's pick, or `none` when that next candidate
 * already left the set.
 *
 * Step 6 forbids two draws, and the check refuses both. A place gets a new
 * commitment only when no candidate is left: a new list or a new seed for a
 * place that still has a candidate is a re-roll. A replacement never comes
 * back to a candidate that left the set.
 *
 * Each commitment needs a seed that no earlier row has: with an old seed, the
 * reviewer would know the picks before writing the new list. The block draw
 * belongs to the first row with a seed, and that row gives it when it names
 * two blocks: a later seed would give a second chance. The list names both
 * blocks, so the first commitment names both, in one row. Two blocks in two
 * rows would leave no row that may give the block draw, so a third block could
 * never come in; the check refuses that split at its first row, before the
 * seed exists. The set has two blocks, so the table names at most two, or
 * three when the block draw drops one. The check sees only the table: the
 * owner compares the counts and the hash with candidates.txt, and the blocks
 * with the set, at the approval.
 */
export function drawRecordProblems(rows) {
  const problems = [];
  // Each place, from the rows so far: its candidate count, its current pick
  // (null before its seed and after its last candidate left), the candidates
  // that left the set, and the line of its commitment row.
  const places = new Map();
  // The blocks of the table, in the order of their first row.
  const blocks = [];
  // Each seed, with the line of the row that has it.
  const seeds = new Map();
  // The line of the first row with a seed, and whether it made the block draw.
  let firstSeeded = null;
  let keepDrawn = false;
  for (const { line, cells } of rows) {
    const at = `the draw record row of line ${line}`;
    if (cells.length !== 7) {
      problems.push(`${at} has ${cells.length} cells, not 7`);
      continue;
    }
    const [date, what, counts, hash, seed, picks] = cells;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) problems.push(`${at}: the date must be YYYY-MM-DD`);
    if (what === "commitment") {
      const read = readDrawCell(counts);
      if (read.problem !== undefined) {
        problems.push(`${at}: the places: ${read.problem}`);
        continue;
      }
      if ([...read.values].some(([label, count]) => label === "keep" || count < 2)) problems.push(`${at}: each place needs at least two candidates, and keep is not a place`);
      // A new block name with a new seed could leave a block behind, so the table names two blocks, and a third only with the block draw.
      const rowBlocks = new Set([...read.values.keys()].filter((label) => label !== "keep").map((label) => label.split("/")[0]));
      // The second block in a later row: no row could then give keep, so a third block would be refused for good.
      if (blocks.length === 0 && rowBlocks.size === 1) {
        problems.push(
          `${at}: the first commitment names one block, ${[...rowBlocks][0]}; the list names both blocks of the set (step 1), so both go in this one row, and its seed also gives the block draw (keep); with the second block in a later row, no row could give keep`,
        );
      }
      for (const block of rowBlocks) {
        if (blocks.includes(block)) continue;
        blocks.push(block);
        if (blocks.length > (keepDrawn ? 3 : 2)) problems.push(`${at}: ${block} is block ${blocks.length} of the table; the set has two blocks, and a third one only replaces the block that the block draw (keep) drops`);
      }
      for (const [label, count] of read.values) {
        const earlier = places.get(label);
        if (earlier !== undefined && earlier.left.size < earlier.count) {
          problems.push(`${at}: ${label} still has a candidate from the commitment of line ${earlier.line}, so a new commitment for it is a re-roll; a place is drawn again only when no candidate is left (step 6)`);
        }
        places.set(label, { count, pick: null, left: new Set(), line });
      }
      if (!/^[0-9a-f]{64}$/.test(hash)) problems.push(`${at}: the SHA-256 of candidates.txt must be 64 lower-case hexadecimal characters`);
      if (seed === "") {
        if (picks !== "") problems.push(`${at}: picks need the seed`);
        continue;
      }
      if (!/^[0-9a-f]{32}$/.test(seed)) {
        problems.push(`${at}: the seed must be 32 lower-case hexadecimal characters, as openssl rand -hex 16 gives`);
        continue;
      }
      // An old seed is known before the new list is written, so the reviewer could choose the picks with it.
      if (seeds.has(seed)) {
        problems.push(`${at}: the seed is already in the row of line ${seeds.get(seed)}; each commitment needs a new seed from the owner, made after its commit, or the reviewer knows the picks before writing the list`);
      } else {
        seeds.set(seed, line);
      }
      const first = firstSeeded === null;
      firstSeeded ??= line;
      const chosen = readDrawCell(picks);
      if (chosen.problem !== undefined) {
        problems.push(`${at}: the picks: ${chosen.problem}`);
        continue;
      }
      const drawn = new Map(chosen.values);
      drawn.delete("keep");
      if (!sameLabels(drawn, read.values)) problems.push(`${at}: the picks must name exactly the places of the row`);
      for (const [label, count] of read.values) {
        const expected = drawPick(seed, label, count);
        if (drawn.has(label) && drawn.get(label) !== expected) problems.push(`${at}: the pick of ${label} is ${drawn.get(label)}, but the seed gives ${expected}`);
        places.set(label, { ...places.get(label), pick: expected });
      }
      // The block draw uses the first seed only: a keep that a later row could give, or leave out, is a second chance.
      if (chosen.values.has("keep")) {
        if (first) keepDrawn = true;
        else problems.push(`${at}: keep belongs to the first row with a seed, the row of line ${firstSeeded}; a block draw with a later seed gives a choice between two seeds, so it is a re-roll`);
        if (chosen.values.get("keep") !== drawPick(seed, "keep", 2)) problems.push(`${at}: the pick of keep is ${chosen.values.get("keep")}, but the seed gives ${drawPick(seed, "keep", 2)}`);
      } else if (first && rowBlocks.size > 1) {
        problems.push(`${at}: the first row with a seed names two blocks, so its picks give the block draw too: keep: ${drawPick(seed, "keep", 2)}; no later row can draw it`);
      }
    } else if (what.startsWith("replacement")) {
      const fault = /^replacement, (.+), confirmed by the owner$/.exec(what);
      if (fault === null || !FAULT_CLASSES.includes(fault[1])) {
        problems.push(`${at}: a replacement says "replacement, <class>, confirmed by the owner", with one class of ${FAULT_CLASSES.join(", ")}`);
      }
      if (counts !== "" || hash !== "" || seed !== "") problems.push(`${at}: a replacement has no places, hash, or seed of its own`);
      // When the last candidate of a place leaves, no candidate is left, and the row gives "<label>: none".
      const last = /^([^:\s]+):\s+none$/.exec(picks);
      const chosen = last === null ? readDrawCell(picks) : { values: new Map([[last[1], "none"]]) };
      if (chosen.problem !== undefined || chosen.values.size !== 1) {
        problems.push(`${at}: a replacement gives the new pick of one place, "<label>: <pick>", or "<label>: none" when no candidate is left`);
        continue;
      }
      const [[label, pick]] = chosen.values;
      const place = places.get(label);
      if (place === undefined || (place.pick === null && place.left.size === 0)) {
        problems.push(`${at}: ${label} has no pick in an earlier row`);
        continue;
      }
      if (place.pick === null) {
        problems.push(`${at}: ${label} has no candidate left; it needs a new commitment, not a replacement`);
        continue;
      }
      const left = new Set([...place.left, place.pick]);
      const next = (place.pick + 1) % place.count;
      if (left.has(next)) {
        if (pick !== "none") {
          problems.push(`${at}: the next candidate of ${label}, ${next}, already left the set, so no candidate is left: the row gives "${label}: none", and the place gets a new commitment (step 6)`);
        }
        places.set(label, { ...place, pick: null, left });
      } else {
        if (pick === "none") problems.push(`${at}: ${label} still has a candidate, ${next}, so its new pick is ${next}, not none`);
        else if (pick !== next) problems.push(`${at}: the new pick of ${label} is ${pick}, but the next candidate is ${next}`);
        places.set(label, { ...place, pick: next, left });
      }
    } else {
      problems.push(`${at}: the second cell must be "commitment" or "replacement, <class>, confirmed by the owner"`);
    }
  }
  return problems;
}
