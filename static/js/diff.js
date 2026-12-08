function splitLines(text) {
  if (!text) return [];
  return String(text).replace(/\r\n/g, "\n").split("\n");
}

function myersDiff(a, b) {
  const n = a.length;
  const m = b.length;
  const maxD = Math.min(n + m, 1500);
  const v = new Map([[1, 0]]);
  const trace = [];

  for (let d = 0; d <= maxD; d++) {
    trace.push(new Map(v));
    for (let k = -d; k <= d; k += 2) {
      let x;
      if (k === -d || (k !== d && (v.get(k - 1) ?? 0) < (v.get(k + 1) ?? 0))) {
        x = v.get(k + 1) ?? 0;
      } else {
        x = (v.get(k - 1) ?? 0) + 1;
      }
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x += 1;
        y += 1;
      }
      v.set(k, x);
      if (x >= n && y >= m) {
        const edits = [];
        let cx = n;
        let cy = m;
        for (let step = d; step > 0; step--) {
          const prevV = trace[step];
          const ck = cx - cy;
          let prevK;
          if (ck === -step || (ck !== step && (prevV.get(ck - 1) ?? 0) < (prevV.get(ck + 1) ?? 0))) {
            prevK = ck + 1;
          } else {
            prevK = ck - 1;
          }
          const prevX = prevV.get(prevK) ?? 0;
          const prevY = prevX - prevK;
          while (cx > prevX && cy > prevY) {
            edits.push({ type: "equal", text: a[cx - 1] });
            cx -= 1;
            cy -= 1;
          }
          if (cx > prevX) {
            edits.push({ type: "del", text: a[cx - 1] });
            cx -= 1;
          } else if (cy > prevY) {
            edits.push({ type: "add", text: b[cy - 1] });
            cy -= 1;
          }
        }
        while (cx > 0 && cy > 0) {
          edits.push({ type: "equal", text: a[cx - 1] });
          cx -= 1;
          cy -= 1;
        }
        while (cx > 0) {
          edits.push({ type: "del", text: a[cx - 1] });
          cx -= 1;
        }
        while (cy > 0) {
          edits.push({ type: "add", text: b[cy - 1] });
          cy -= 1;
        }
        edits.reverse();
        return edits;
      }
    }
  }

  // Fallback for huge diffs exceeding MAX_D
  return [
    ...a.map((text) => ({ type: "del", text })),
    ...b.map((text) => ({ type: "add", text })),
  ];
}

export function computeLineDiff(oldText, newText) {
  const oldLines = splitLines(oldText);
  const newLines = splitLines(newText);

  let prefix = 0;
  const minLen = Math.min(oldLines.length, newLines.length);
  while (prefix < minLen && oldLines[prefix] === newLines[prefix]) {
    prefix += 1;
  }

  let suffix = 0;
  while (
    suffix < minLen - prefix &&
    oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  const midOld = oldLines.slice(prefix, oldLines.length - suffix);
  const midNew = newLines.slice(prefix, newLines.length - suffix);
  const midOps = midOld.length || midNew.length ? myersDiff(midOld, midNew) : [];

  const ops = [];
  let oldLn = 1;
  let newLn = 1;
  let added = 0;
  let removed = 0;

  for (let i = 0; i < prefix; i++) {
    ops.push({ type: "equal", oldLine: oldLn++, newLine: newLn++, text: oldLines[i] });
  }
  for (const op of midOps) {
    if (op.type === "equal") {
      ops.push({ type: "equal", oldLine: oldLn++, newLine: newLn++, text: op.text });
    } else if (op.type === "del") {
      removed += 1;
      ops.push({ type: "del", oldLine: oldLn++, newLine: null, text: op.text });
    } else {
      added += 1;
      ops.push({ type: "add", oldLine: null, newLine: newLn++, text: op.text });
    }
  }
  for (let i = oldLines.length - suffix; i < oldLines.length; i++) {
    ops.push({ type: "equal", oldLine: oldLn++, newLine: newLn++, text: oldLines[i] });
  }

  return { ops, added, removed };
}

export function buildDiffBlocks(ops, contextLines = 3, fold = true) {
  if (!fold || !ops.length) {
    return ops.length ? [{ kind: "lines", ops }] : [];
  }

  const keep = new Array(ops.length).fill(false);
  let hasChange = false;
  for (let i = 0; i < ops.length; i++) {
    if (ops[i].type !== "equal") {
      hasChange = true;
      const start = Math.max(0, i - contextLines);
      const end = Math.min(ops.length - 1, i + contextLines);
      for (let j = start; j <= end; j++) {
        keep[j] = true;
      }
    }
  }

  if (!hasChange) {
    return [{ kind: "lines", ops }];
  }

  const blocks = [];
  let blockIndex = 0;
  let i = 0;
  while (i < ops.length) {
    if (keep[i]) {
      const start = i;
      while (i < ops.length && keep[i]) i += 1;
      blocks.push({ kind: "lines", ops: ops.slice(start, i) });
    } else {
      const start = i;
      while (i < ops.length && !keep[i]) i += 1;
      const hiddenOps = ops.slice(start, i);
      blocks.push({ kind: "collapsed", ops: hiddenOps, count: hiddenOps.length, blockIndex: blockIndex++ });
    }
  }
  return blocks;
}

export function computeInlineDiffPair(oldLine, newLine) {
  if (oldLine === newLine) return null;
  const oldStr = String(oldLine ?? "");
  const newStr = String(newLine ?? "");
  const minLen = Math.min(oldStr.length, newStr.length);

  let prefix = 0;
  while (prefix < minLen && oldStr[prefix] === newStr[prefix]) {
    prefix += 1;
  }

  let suffix = 0;
  while (suffix < minLen - prefix && oldStr[oldStr.length - 1 - suffix] === newStr[newStr.length - 1 - suffix]) {
    suffix += 1;
  }

  if (prefix === 0 && suffix === 0) return null;

  return {
    oldParts: {
      pre: oldStr.slice(0, prefix),
      mid: oldStr.slice(prefix, oldStr.length - suffix),
      post: oldStr.slice(oldStr.length - suffix),
    },
    newParts: {
      pre: newStr.slice(0, prefix),
      mid: newStr.slice(prefix, newStr.length - suffix),
      post: newStr.slice(newStr.length - suffix),
    },
  };
}
