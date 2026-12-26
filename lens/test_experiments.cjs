// Focused experiments using real tensors plus explicitly separate arithmetic examples.
const assert = require("node:assert/strict");
const { sample, clampWeights, cacheBytes, adapt, route } = require("./experiments.js");
const nearly = (a, b) => assert.ok(Math.abs(a - b) < 1e-8, `${a} vs ${b}`);
const base = [Math.log(0.55), Math.log(0.35), Math.log(0.1)];
let cold = sample(base, 0.3, 3, 1, 0.1);
assert.ok(cold.p[0] > 0.55);
assert.equal(sample(base, 1, 3, 1, 0.6).choice, 1);
assert.equal(sample(base, 1, 1, 1, 0.99).choice, 0);
assert.equal(sample(base, 1, 3, 0.89, 0.99).choice, 1);
assert.equal(sample(base, 1, 3, 0.3, 0.99).p[0], 1);
assert.equal(cacheBytes(1, 2, 4, 48, 4, 4), 12288);
assert.equal(cacheBytes(1, 2, 4, 48, 4, 4), 2 * cacheBytes(1, 2, 4, 48, 2, 4));
const w = { m: new Float32Array([-7, -1.2, 0, 1.2, 7]), n: new Float32Array(3) };
const q = clampWeights(w, 4);
assert.deepEqual([...q.m], [-7, -1, 0, 1, 7]);
assert.equal(q.n[0], 0);
assert.notEqual(q.m[1], w.m[1]);
const x = [1, 0, 1],
  scores = [1, 0, 0];
const ad = adapt(x, scores, 2, 12);
assert.ok(ad.project(x, scores)[2] > scores[2]);
assert.deepEqual(ad.project([0, 0, 0], scores), scores);
assert.deepEqual(scores, [1, 0, 0]);
const routed = route(0.8, -0.4, 2);
assert.equal(routed.chosen.length, 2);
nearly(
  routed.chosen.reduce((s, v) => s + v.weight, 0),
  1,
);
assert.ok(route(-0.8, 0.4, 1).chosen[0].i !== routed.chosen[0].i);
console.log("Sampling, adapter, cache, rounding and routing: pass");
