const { readFileSync } = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const { run, decode } = require("./forward.js");
const refs = require("./data/reference.json"),
  log = require("./data/readings.json");
let count = 0,
  max = 0;
for (const step of [275, 1500]) {
  const bytes = readFileSync(path.join(__dirname, "data", step + ".f32"));
  const w = decode(new Uint8Array(bytes), log.layout);
  for (const [a, b, mute, winner, prob, attention] of refs[step]) {
    const r = run(w, a, b, mute);
    assert.equal(r.guess, winner);
    const e = Math.max(
      Math.abs(r.p[(a + b) % 97] - prob),
      Math.abs(r.layers[0].heads[0].probs[3][2] - attention),
    );
    assert.ok(e < 0.00001, `${step} ${a}+${b} mute=${mute}: ${e}`);
    max = Math.max(max, e);
    for (const layer of r.layers)
      for (const head of layer.heads)
        head.probs.forEach((row, t) => {
          assert.ok(Math.abs(row.reduce((a, b) => a + b) - 1) < 1e-12);
          assert.ok(row.slice(t + 1).every((v) => v === 0));
        });
    count++;
  }
}
assert.equal(count, 108);
console.log("PyTorch parity: %d cases, worst target/attention probability error %s", count, max);
