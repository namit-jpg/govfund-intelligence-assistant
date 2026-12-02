// Small replacements for the rapidfuzz functions the Python backend used.

function lcsLength(a: string, b: string): number {
  if (!a.length || !b.length) return 0;
  let prev = new Array<number>(b.length + 1).fill(0);
  let curr = new Array<number>(b.length + 1).fill(0);
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      curr[j] = a[i - 1] === b[j - 1] ? prev[j - 1] + 1 : Math.max(prev[j], curr[j - 1]);
    }
    [prev, curr] = [curr, prev];
    curr.fill(0);
  }
  return prev[b.length];
}

/** rapidfuzz.fuzz.ratio: normalized Indel similarity, 0-100. */
export function ratio(a: string, b: string): number {
  const total = a.length + b.length;
  if (total === 0) return 100;
  const distance = total - 2 * lcsLength(a, b);
  return (1 - distance / total) * 100;
}

/** rapidfuzz.fuzz.token_set_ratio (classic formulation), 0-100. */
export function tokenSetRatio(s1: string, s2: string): number {
  const t1 = new Set(s1.split(/\s+/).filter(Boolean));
  const t2 = new Set(s2.split(/\s+/).filter(Boolean));
  if (!t1.size || !t2.size) return 0;
  const intersection = [...t1].filter((t) => t2.has(t)).sort();
  const diff12 = [...t1].filter((t) => !t2.has(t)).sort();
  const diff21 = [...t2].filter((t) => !t1.has(t)).sort();
  if (intersection.length && (!diff12.length || !diff21.length)) return 100;
  const sect = intersection.join(" ");
  const combined12 = [sect, diff12.join(" ")].filter(Boolean).join(" ");
  const combined21 = [sect, diff21.join(" ")].filter(Boolean).join(" ");
  const scores = [ratio(combined12, combined21)];
  if (sect) scores.push(ratio(sect, combined12), ratio(sect, combined21));
  return Math.max(...scores);
}
