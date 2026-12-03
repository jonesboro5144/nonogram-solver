// A nonogram solver for make.fun's nonogram-solver-01-run-20261202.
//
// Method: exact line solving by forward/backward dynamic programming,
// propagation to a fixed point, and depth-first search. At each stuck
// node the search probes: every unknown cell is tried both ways, a
// value that contradicts is ruled out, and the cells both trials agree
// on are set; this repeats until a full pass moves nothing. It then
// branches on the first unknown cell of the line with the fewest
// unknown cells. Fully deterministic: no clock, no randomness; work is
// budgeted by counted line solves, never by time, so two executions
// write the same bytes.
//
// Input:  /input/<id>/puzzle.txt  (or $MAKEFUN_INPUT_DIR)
// Output: /output/<id>/solution.txt (or $MAKEFUN_OUTPUT_DIR)
//   one line a row, '#' filled, '.' empty.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const UNKNOWN = 0;
const FILLED = 1;
const EMPTY = 2;

function parsePuzzle(text) {
  const lines = text.trim().split('\n');
  const [width, height] = lines[0].split(' ').map(Number);
  const clue = (l) => (l.trim() === '0' ? [] : l.trim().split(/\s+/).map(Number));
  const rows = lines.slice(1, 1 + height).map(clue);
  const cols = lines.slice(1 + height, 1 + height + width).map(clue);
  return { width, height, rows, cols };
}

class Solver {
  constructor(puzzle, budget) {
    this.W = puzzle.width;
    this.H = puzzle.height;
    this.rows = puzzle.rows;
    this.cols = puzzle.cols;
    this.budget = budget;
    this.work = 0;
    this.overBudget = false;
    const maxL = Math.max(this.W, this.H);
    let maxK = 0;
    for (const c of [...this.rows, ...this.cols]) if (c.length > maxK) maxK = c.length;
    this.maxL = maxL;
    this.maxK = maxK;
    this.fwd = new Uint8Array((maxK + 1) * (maxL + 1));
    this.bwd = new Uint8Array((maxK + 1) * (maxL + 1));
    this.prefF = new Int32Array(maxL + 1);
    this.prefE = new Int32Array(maxL + 1);
    this.fillMark = new Int32Array(maxL + 1);
    this.canEmpty = new Uint8Array(maxL);
    this.lineBuf = new Int8Array(maxL);
    this.outBuf = new Int8Array(maxL);
    this.dirtyR = new Uint8Array(this.H);
    this.dirtyC = new Uint8Array(this.W);
  }

  // One trial: `grid` copied, `cell` set to `value`, then propagated
  // from that cell's row and column only.
  // Returns {grid, status} with status as propagate's.
  trial(grid, cell, value) {
    const g = grid.slice();
    g[cell] = value;
    const st = this.propagate(g, (cell / this.W) | 0, cell % this.W);
    return { grid: g, status: st };
  }

  // Probing on `grid` (changed in place): propagate, then try every
  // unknown cell both ways; a value that contradicts is ruled out (the
  // other is set, with everything its trial propagated), and cells both
  // trials agree on are set. Repeats until a full pass moves nothing.
  // Returns 0 contradiction, 1 stuck, 2 solved, 3 work budget spent.
  probe(grid) {
    let st = this.propagate(grid);
    if (st !== 1) return st;
    for (let moved = true; moved;) {
      moved = false;
      for (let cell = 0; cell < grid.length; cell++) {
        if (grid[cell] !== UNKNOWN) continue;
        const a = this.trial(grid, cell, FILLED);
        if (a.status === 2) { grid.set(a.grid); return 2; }
        const b = this.trial(grid, cell, EMPTY);
        if (b.status === 2 && a.status === 0) { grid.set(b.grid); return 2; }
        if (a.status === 0 && b.status === 0) return 0;
        let changed = false;
        if (a.status === 0) {
          grid.set(b.grid);
          changed = true;
        } else if (b.status === 0) {
          grid.set(a.grid);
          changed = true;
        } else {
          for (let i = 0; i < grid.length; i++) {
            if (grid[i] === UNKNOWN && a.grid[i] !== UNKNOWN && a.grid[i] === b.grid[i]) {
              grid[i] = a.grid[i];
              changed = true;
            }
          }
          if (changed) {
            st = this.propagate(grid);
            if (st !== 1) return st;
          }
        }
        if (changed) moved = true;
        if (this.overBudget) return 3;
      }
    }
    return 1;
  }

  // One line solved exactly. `line` holds the current states (length L),
  // `clue` the block lengths. Writes the forced states into `out` and
  // returns true, or false when no arrangement fits (a contradiction).
  solveLine(line, clue, out) {
    const L = line.length;
    const k = clue.length;
    const { fwd, bwd, prefF, prefE, fillMark, canEmpty } = this;
    const S = L + 1;
    prefF[0] = 0;
    prefE[0] = 0;
    for (let i = 0; i < L; i++) {
      prefF[i + 1] = prefF[i] + (line[i] === FILLED ? 1 : 0);
      prefE[i + 1] = prefE[i] + (line[i] === EMPTY ? 1 : 0);
    }
    // fwd[j*S+i]: first j blocks fit in cells [0, i).
    for (let i = 0; i <= L; i++) fwd[i] = prefF[i] === 0 ? 1 : 0;
    for (let j = 1; j <= k; j++) {
      const len = clue[j - 1];
      const base = j * S;
      const prev = (j - 1) * S;
      fwd[base] = 0;
      for (let i = 1; i <= L; i++) {
        let ok = 0;
        if (fwd[base + i - 1] && line[i - 1] !== FILLED) ok = 1;
        else {
          const s = i - len;
          if (s >= 0 && prefE[i] - prefE[s] === 0) {
            if (j === 1) { if (fwd[s]) ok = 1; }
            else if (s >= 1 && line[s - 1] !== FILLED && fwd[prev + s - 1]) ok = 1;
          }
        }
        fwd[base + i] = ok;
      }
    }
    if (!fwd[k * S + L]) return false;
    // bwd[j*S+i]: blocks j..k-1 fit in cells [i, L).
    for (let i = 0; i <= L; i++) bwd[k * S + i] = prefF[L] - prefF[i] === 0 ? 1 : 0;
    for (let j = k - 1; j >= 0; j--) {
      const len = clue[j];
      const base = j * S;
      const next = (j + 1) * S;
      bwd[base + L] = 0;
      for (let i = L - 1; i >= 0; i--) {
        let ok = 0;
        if (line[i] !== FILLED && bwd[base + i + 1]) ok = 1;
        else {
          const e = i + len;
          if (e <= L && prefE[e] - prefE[i] === 0) {
            if (j === k - 1) { if (bwd[k * S + e]) ok = 1; }
            else if (e < L && line[e] !== FILLED && bwd[next + e + 1]) ok = 1;
          }
        }
        bwd[base + i] = ok;
      }
    }
    // canEmpty[c]: some arrangement leaves cell c empty.
    for (let c = 0; c < L; c++) {
      if (line[c] === FILLED) { canEmpty[c] = 0; continue; }
      let e = 0;
      for (let j = 0; j <= k; j++) {
        if (fwd[j * S + c] && bwd[j * S + c + 1]) { e = 1; break; }
      }
      canEmpty[c] = e;
    }
    // fillMark: every placement of every block marks the cells it fills.
    fillMark.fill(0, 0, L + 1);
    for (let j = 0; j < k; j++) {
      const len = clue[j];
      for (let s = 0; s + len <= L; s++) {
        if (prefE[s + len] - prefE[s] !== 0) continue;
        const e = s + len;
        let left;
        if (j === 0) left = fwd[s] === 1;
        else left = s >= 1 && line[s - 1] !== FILLED && fwd[j * S + s - 1] === 1;
        if (!left) continue;
        let right;
        if (j === k - 1) right = bwd[k * S + e] === 1;
        else right = e < L && line[e] !== FILLED && bwd[(j + 1) * S + e + 1] === 1;
        if (!right) continue;
        fillMark[s]++;
        fillMark[e]--;
      }
    }
    let run = 0;
    for (let c = 0; c < L; c++) {
      run += fillMark[c];
      const f = run > 0;
      const e = canEmpty[c] === 1;
      if (!f && !e) return false;
      out[c] = f && e ? UNKNOWN : f ? FILLED : EMPTY;
    }
    return true;
  }

  // Propagate to a fixed point on `grid` (changed in place).
  // `dRow`/`dCol` name the lines that may have changed since the last
  // fixed point (-1: every line); only those lines are solved first and
  // the rest are revisited when a cell they share changes. This keeps a
  // trial that sets one cell cheap: most lines are already settled.
  // Returns 0 contradiction, 1 stuck, 2 solved, 3 work budget spent.
  propagate(grid, dRow = -1, dCol = -1) {
    const { W, H } = this;
    const dirtyR = this.dirtyR;
    const dirtyC = this.dirtyC;
    dirtyR.fill(0, 0, H);
    dirtyC.fill(0, 0, W);
    if (dRow < 0) dirtyR.fill(1, 0, H); else dirtyR[dRow] = 1;
    if (dCol < 0) dirtyC.fill(1, 0, W); else dirtyC[dCol] = 1;
    for (;;) {
      let changed = false;
      for (let y = 0; y < H; y++) {
        if (!dirtyR[y]) continue;
        dirtyR[y] = 0;
        for (let x = 0; x < W; x++) this.lineBuf[x] = grid[y * W + x];
        if (++this.work > this.budget) { this.overBudget = true; return 3; }
        if (!this.solveLine(this.lineBuf.subarray(0, W), this.rows[y], this.outBuf)) return 0;
        for (let x = 0; x < W; x++) {
          if (this.outBuf[x] !== this.lineBuf[x]) {
            grid[y * W + x] = this.outBuf[x];
            dirtyC[x] = 1;
            changed = true;
          }
        }
      }
      for (let x = 0; x < W; x++) {
        if (!dirtyC[x]) continue;
        dirtyC[x] = 0;
        for (let y = 0; y < H; y++) this.lineBuf[y] = grid[y * W + x];
        if (++this.work > this.budget) { this.overBudget = true; return 3; }
        if (!this.solveLine(this.lineBuf.subarray(0, H), this.cols[x], this.outBuf)) return 0;
        for (let y = 0; y < H; y++) {
          if (this.outBuf[y] !== this.lineBuf[y]) {
            grid[y * W + x] = this.outBuf[y];
            dirtyR[y] = 1;
            changed = true;
          }
        }
      }
      if (!changed) break;
    }
    for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) return 1;
    return this.verify(grid) ? 2 : 0;
  }

  // Whether a full grid satisfies every clue.
  verify(grid) {
    const { W, H } = this;
    for (let y = 0; y < H; y++) {
      if (!this.lineMatches(grid, y * W, 1, this.rows[y])) return false;
    }
    for (let x = 0; x < W; x++) {
      if (!this.lineMatches(grid, x, W, this.cols[x])) return false;
    }
    return true;
  }

  lineMatches(grid, start, step, clue) {
    let bi = 0;
    let cur = 0;
    let cells = 0;
    const limit = step === 1 ? this.W : this.H;
    for (let idx = start; cells < limit; idx += step, cells++) {
      if (grid[idx] === FILLED) cur++;
      else if (cur > 0) {
        if (bi >= clue.length || clue[bi] !== cur) return false;
        bi++;
        cur = 0;
      }
    }
    if (cur > 0) {
      if (bi >= clue.length || clue[bi] !== cur) return false;
      bi++;
    }
    return bi === clue.length;
  }

  // Depth-first search from `grid`. Returns a solved grid, or null.
  // `dRow`/`dCol` name the lines that may have changed since the
  // parent's fixed point (-1: every line).
  dfs(grid, dRow = -1, dCol = -1) {
    if (this.overBudget) return null;
    let status = this.propagate(grid, dRow, dCol);
    if (status === 3) return null;
    if (status === 0) return null;
    if (status === 2) return grid;
    // Probing at every node: it collapses the tree on the puzzles
    // where propagation alone stalls.
    status = this.probe(grid);
    if (status === 3) return null;
    if (status === 0) return null;
    if (status === 2) return grid;
    // Branch on the first unknown cell of the line (row or column)
    // with the fewest unknown cells.
    const { W, H } = this;
    let best = -1;
    let bestCount = Infinity;
    for (let y = 0; y < H; y++) {
      let n = 0;
      let first = -1;
      for (let x = 0; x < W; x++) if (grid[y * W + x] === UNKNOWN) { n++; if (first < 0) first = y * W + x; }
      if (n > 0 && n < bestCount) { bestCount = n; best = first; }
    }
    for (let x = 0; x < W; x++) {
      let n = 0;
      let first = -1;
      for (let y = 0; y < H; y++) if (grid[y * W + x] === UNKNOWN) { n++; if (first < 0) first = y * W + x; }
      if (n > 0 && n < bestCount) { bestCount = n; best = first; }
    }
    if (best < 0) return null;
    const crow = (best / W) | 0;
    const ccol = best % W;
    for (const v of [FILLED, EMPTY]) {
      const g = grid.slice();
      g[best] = v;
      const r = this.dfs(g, crow, ccol);
      if (r) return r;
      if (this.overBudget) return null;
    }
    return null;
  }

  solve() {
    const grid = new Int8Array(this.W * this.H);
    const solved = this.dfs(grid);
    return solved ?? grid;
  }
}

function gridText(puzzle, grid) {
  const out = [];
  for (let y = 0; y < puzzle.height; y++) {
    let row = '';
    for (let x = 0; x < puzzle.width; x++) {
      row += grid[y * puzzle.width + x] === FILLED ? '#' : '.';
    }
    out.push(row);
  }
  return out.join('\n') + '\n';
}

// Work budgets, counted line solves. The whole set shares one budget;
// each puzzle also has its own cap by size, so one hard puzzle cannot
// eat the budget the other nine need. The small puzzles solve in under
// a thousand line solves; the 40-50 puzzles in ~80k; the 60-70 puzzles
// are given a fail-fast cap. Practice set: 6 of 10 solved, ~290k work.
const TOTAL_BUDGET = 400000;
const capFor = (puzzle) => {
  const area = puzzle.width * puzzle.height;
  if (area <= 900) return 50000;
  if (area <= 2500) return 150000;
  return 50000;
};

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
const ids = readdirSync(I).sort();
let remaining = TOTAL_BUDGET;
for (const id of ids) {
  const puzzle = parsePuzzle(readFileSync(join(I, id, 'puzzle.txt'), 'utf8'));
  const budget = Math.min(capFor(puzzle), remaining);
  const solver = new Solver(puzzle, budget);
  const grid = solver.solve();
  remaining -= solver.work;
  if (remaining < 0) remaining = 0;
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), gridText(puzzle, grid));
}
