// Fast drop-in for makefun-diff 1.0.0.
//
// Same answer as makefun-diff for every input, computed faster:
//   - lines are interned to small integers once, so every comparison in the
//     search is an integer comparison, never a string comparison;
//   - Myers's greedy search runs on flat Int32Arrays (one V row per d, kept
//     for backtracking) with no per-step object allocation;
//   - the patch is emitted straight from the split parts, without ever
//     building a line-string array.
//
// The edit script is make.fun's rule, word for word: common prefix, then
// common suffix; between them Myers's greedy search from the first lines,
// keeping on each diagonal the path reaching furthest into the old text,
// the deletion when a deletion and an insertion reach the same point, never
// moving past either text's end, pruning no edge diagonal, following every
// run of equal lines as far as it goes; the first path to reach both ends
// is the script.

const KEEP = 0;
const DELETE = 1;
const INSERT = 2;
const CONTEXT = 3;

/** Split a text into its lines' contents (without the trailing "\n"). */
function splitParts(text) {
  return text.split('\n');
}

/**
 * Intern the lines of both texts to integer ids.
 *
 * A line is its content plus whether it ends with "\n". Lines with a
 * newline intern by content; the at most one bare last line per text lives
 * in a separate id space, equal to the other text's bare line only when
 * their contents are equal, never equal to a line that ends with "\n".
 *
 * Returns { a, b, aParts, bParts, n, m } where a/b are Int32Arrays of ids
 * and aParts/bParts the split parts (line i has a trailing "\n" exactly
 * when i < parts.length - 1).
 */
function intern(oldText, newText) {
  const aParts = splitParts(oldText);
  const bParts = splitParts(newText);
  const aLast = aParts.length - 1;
  const bLast = bParts.length - 1;
  // A trailing empty part means the text ends with "\n": it is no line.
  const aBare = aParts[aLast] !== '' ? aParts[aLast] : null;
  const bBare = bParts[bLast] !== '' ? bParts[bLast] : null;
  const aN = aBare === null ? aLast : aLast + 1;
  const bN = bBare === null ? bLast : bLast + 1;

  const ids = new Map();
  let next = 0;
  const a = new Int32Array(aN);
  for (let i = 0; i < aN; i++) {
    if (i === aLast && aBare !== null) continue; // bare line, id below
    const s = aParts[i];
    let id = ids.get(s);
    if (id === undefined) {
      id = next++;
      ids.set(s, id);
    }
    a[i] = id;
  }
  const b = new Int32Array(bN);
  for (let i = 0; i < bN; i++) {
    if (i === bLast && bBare !== null) continue;
    const s = bParts[i];
    let id = ids.get(s);
    if (id === undefined) {
      id = next++;
      ids.set(s, id);
    }
    b[i] = id;
  }
  // Bare last lines: fresh ids, shared only when both texts end bare with
  // the same content.
  if (aBare !== null && bBare !== null && aBare === bBare) {
    a[aLast] = next;
    b[bLast] = next;
    next++;
  } else {
    if (aBare !== null) {
      a[aLast] = next++;
    }
    if (bBare !== null) {
      b[bLast] = next++;
    }
  }
  return { a, b, aParts, bParts, n: aN, m: bN };
}

/**
 * The edit runs of a2 into b2 (arrays of line ids), in order, as
 * [{ kind, count }] with kind KEEP/DELETE/INSERT.
 *
 * Myers's greedy search with make.fun's tie-break. V[d] is one Int32Array
 * per d, diagonal k at index k + d, every row kept so the script is rebuilt
 * by walking the choices back down. Rows are allocated one per d (no big
 * flat buffer, no copying), and every row is fully written before it is
 * read, so no initialization is needed.
 */
function editRuns(a2, b2, n2, m2) {
  if (n2 === 0 && m2 === 0) return [];
  if (n2 === 0) return [{ kind: INSERT, count: m2 }];
  if (m2 === 0) return [{ kind: DELETE, count: n2 }];

  const rows = [];
  // d = 0: the snake from (0, 0).
  let x = 0;
  let y = 0;
  while (x < n2 && y < m2 && a2[x] === b2[y]) {
    x++;
    y++;
  }
  const row0 = new Int32Array(1);
  row0[0] = x;
  rows.push(row0);
  let D = 0;
  let kEnd = 0;
  let found = x === n2 && y === m2;
  for (let d = 1; !found; d++) {
    const prev = rows[d - 1];
    const cur = new Int32Array(2 * d + 1);
    rows.push(cur);
    let ii = 0; // index of the insertion source (diagonal k+1) in prev
    for (let k = -d; k <= d; k += 2, ii += 2) {
      // Deletion: from diagonal k-1, one old line further.
      let xDel = -1;
      if (k > -d) {
        const v = prev[ii - 2];
        if (v >= 0 && v + 1 <= n2) xDel = v + 1;
      }
      // Insertion: from diagonal k+1, one new line further, same old point.
      let xIns = -1;
      if (k < d) {
        const v = prev[ii];
        if (v >= 0 && v - k <= m2) xIns = v;
      }
      let nx;
      if (xDel >= 0 && (xIns < 0 || xDel >= xIns)) nx = xDel;
      else if (xIns >= 0) nx = xIns;
      else {
        cur[ii] = -1;
        continue;
      }
      // The snake: nx < n2 and nx - k < m2, i.e. nx < min(n2, m2 + k).
      const lim = n2 < m2 + k ? n2 : m2 + k;
      while (nx < lim && a2[nx] === b2[nx - k]) nx++;
      cur[ii] = nx;
      if (nx === n2 && nx - k === m2) {
        D = d;
        kEnd = k;
        found = true;
        break;
      }
    }
  }

  // Walk the choices back down, collecting the runs in reverse.
  const rev = [];
  x = n2;
  y = m2;
  let k = kEnd;
  for (let d = D; d > 0; d--) {
    const prev = rows[d - 1];
    const ii = k + d; // index of the insertion source (diagonal k+1) in prev
    let xDel = -1;
    let vDel = -1;
    if (k > -d) {
      vDel = prev[ii - 2];
      if (vDel >= 0 && vDel + 1 <= n2) xDel = vDel + 1;
    }
    let xIns = -1;
    let vIns = -1;
    if (k < d) {
      vIns = prev[ii];
      if (vIns >= 0 && vIns - k <= m2) xIns = vIns;
    }
    if (xDel >= 0 && (xIns < 0 || xDel >= xIns)) {
      // Deletion: the snake ran from (xDel, xDel - k) to (x, y).
      if (x > xDel) rev.push([KEEP, x - xDel]);
      rev.push([DELETE, 1]);
      x = vDel;
      y = vDel - (k - 1);
      k = k - 1;
    } else {
      // Insertion: the snake ran from (xIns, xIns - k) to (x, y).
      if (x > xIns) rev.push([KEEP, x - xIns]);
      rev.push([INSERT, 1]);
      x = vIns;
      y = vIns - (k + 1);
      k = k + 1;
    }
  }
  if (x > 0) rev.push([KEEP, x]);

  // Reverse and merge runs of one kind.
  const runs = [];
  for (let i = rev.length - 1; i >= 0; i--) {
    const [kind, count] = rev[i];
    const last = runs.length > 0 ? runs[runs.length - 1] : undefined;
    if (last !== undefined && last.kind === kind) last.count += count;
    else runs.push({ kind, count });
  }
  return runs;
}

/** make.fun's own patch of input.old into input.new. */
export function diffPatch(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  const { a, b, aParts, bParts, n, m } = intern(input.old, input.new);

  // The common prefix, then the common suffix of what is left.
  let prefix = 0;
  while (prefix < n && prefix < m && a[prefix] === b[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && a[n - 1 - suffix] === b[m - 1 - suffix]) suffix++;

  const runs = [];
  if (prefix > 0) runs.push({ kind: KEEP, count: prefix });
  const mid = editRuns(a.subarray(prefix, n - suffix), b.subarray(prefix, m - suffix), n - prefix - suffix, m - prefix - suffix);
  for (const r of mid) {
    const last = runs.length > 0 ? runs[runs.length - 1] : undefined;
    if (last !== undefined && last.kind === r.kind) last.count += r.count;
    else runs.push({ kind: r.kind, count: r.count });
  }
  if (suffix > 0) {
    const last = runs.length > 0 ? runs[runs.length - 1] : undefined;
    if (last !== undefined && last.kind === KEEP) last.count += suffix;
    else runs.push({ kind: KEEP, count: suffix });
  }

  // The change runs: each a stretch of deletions and insertions between
  // two kept lines, at old line o and new line p.
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (const r of runs) {
    if (r.kind === KEEP) {
      o += r.count;
      p += r.count;
      continue;
    }
    let c = changes.length > 0 ? changes[changes.length - 1] : undefined;
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (r.kind === DELETE) {
      c.dels += r.count;
      o += r.count;
      deleted += r.count;
    } else {
      c.ins += r.count;
      p += r.count;
      inserted += r.count;
    }
  }

  // The hunks: change runs at most 2 * CONTEXT kept lines apart share one.
  const hunks = [];
  for (const c of changes) {
    const h = hunks.length > 0 ? hunks[hunks.length - 1] : undefined;
    const prev = h !== undefined ? h[h.length - 1] : undefined;
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 2 * CONTEXT) h.push(c);
    else hunks.push([c]);
  }

  const out = [`makefun-diff/1 old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  // A line as the patch writes it: its op, the line, a newline, and "%"
  // on a line of its own when it had none.
  const written = (op, parts, i) => {
    const line = parts[i];
    return i < parts.length - 1 ? `${op}${line}\n` : `${op}${line}\n%\n`;
  };
  for (const h of hunks) {
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = Math.max(0, first.o - CONTEXT);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(CONTEXT, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (const c of h) {
      for (; at < c.o; at++) out.push(written('=', aParts, at));
      for (let i = 0; i < c.dels; i++) out.push(written('-', aParts, c.o + i));
      for (let i = 0; i < c.ins; i++) out.push(written('+', bParts, c.p + i));
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) out.push(written('=', aParts, at));
  }
  return out.join('');
}

/** makefun-diff 1.0.0's answer for one case's input. */
export function run(input) {
  return diffPatch(input);
}
