// Small pure experiments, shared by the online & portable slates and Node checks.
const probsOf = typeof module === "undefined" ? soft : require("./forward.js").soft;
function sample(scores, temp, k, threshold, draw) {
  const p = probsOf(Array.from(scores, (s) => s / temp));
  const rank = p.map((_, i) => i).sort((a, b) => p[b] - p[a]);
  let mass = 0,
    kept = [];
  // Use the intersection of the two filters on the original tempered distribution.
  for (let id of rank) {
    kept.push(id);
    mass += p[id];
    if (kept.length >= k || mass >= threshold) break;
  }
  const filtered = p.map((x, i) => (kept.includes(i) ? x / mass : 0));
  let rest = draw,
    choice = kept.at(-1);
  for (let i of kept) {
    rest -= filtered[i];
    if (rest < 0) {
      choice = i;
      break;
    }
  }
  return { choice, p: filtered, kept };
}
function cacheBytes(batch, layers, heads, dim, positions, width) {
  return 2 * batch * layers * heads * dim * positions * width;
}
function clampWeights(w, bits) {
  const out = {},
    maxInt = 2 ** (bits - 1) - 1;
  for (const [name, values] of Object.entries(w)) {
    const max = values.reduce((m, v) => Math.max(m, Math.abs(v)), 0),
      scale = max / maxInt;
    out[name] = max === 0 ? values.slice() : values.map((v) => Math.round(v / scale) * scale);
  }
  return out;
}
const dot = (v, w) => v.reduce((a, b, i) => a + b * w[i], 0);
function adapt(vec, logits, target, steps) {
  // ΔW = b aᵀ. A unit feature-aligned initialization and zero B give an exact
  // baseline. Take simultaneous SGD updates for cross-entropy on one example.
  const len = Math.hypot(...vec) || 1;
  let a = Array.from(vec, (v) => v / len),
    b = Array(logits.length).fill(0);
  const project = (v, s) => {
    let z = dot(a, v);
    return Array.from(s, (x, i) => x + b[i] * z);
  };
  for (let step = 0; step < steps; step++) {
    const grad = probsOf(project(vec, logits));
    grad[target] -= 1;
    const da = dot(b, grad),
      db = dot(a, vec);
    a = a.map((x, i) => x - 0.015 * da * vec[i]);
    b = b.map((x, j) => x - 0.015 * db * grad[j]);
  }
  return { project, a, b };
}
function route(x, y, num) {
  // Deliberately transparent, hand-set router & four scalar experts; not the decoder.
  const scores = [x, y, -x, -y],
    outputs = [x + y, x - y, -x - y, y - x];
  const rank = [0, 1, 2, 3].sort((a, b) => scores[b] - scores[a]).slice(0, num);
  const p = probsOf(rank.map((i) => scores[i]));
  const chosen = rank.map((i, j) => ({ i, weight: p[j] }));
  return {
    chosen,
    scores,
    outputs,
    result: chosen.reduce((v, c) => v + c.weight * outputs[c.i], 0),
  };
}
if (typeof module !== "undefined")
  module.exports = { sample, adapt, cacheBytes, clampWeights, route };
