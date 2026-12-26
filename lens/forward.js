// FP32 checkpoint storage, float64 arithmetic. Wire format is named PyTorch row-major parameters.
function decode(bytes, layout) {
  const raw =
      typeof bytes === "string" ? Uint8Array.from(atob(bytes), (c) => c.charCodeAt(0)) : bytes,
    w = {};
  let at = 0;
  for (const [key, dims] of layout) {
    let n = dims.reduce((x, y) => x * y);
    w[key] = new Float32Array(raw.buffer, at, n);
    at += n * 4;
  }
  if (at !== raw.byteLength) throw Error("Checkpoint size mismatch");
  return w;
}
function mat(W, x) {
  const n = x.length,
    y = new Float64Array(W.length / n);
  for (let i = 0, m = 0; i < y.length; i++) {
    let v = 0;
    for (let j = 0; j < n; j++) v += W[m++] * x[j];
    y[i] = v;
  }
  return y;
}
function norm(x, w) {
  let r = 1 / Math.sqrt(x.reduce((s, v) => s + v * v, 0) / x.length + 1e-6);
  return x.map((v, i) => v * r * w[i]);
}
function rotate(x, t) {
  const y = x.slice();
  for (let j = 0; j < x.length; j += 2) {
    let a = t * 10000 ** (-(j % 48) / 48),
      c = Math.cos(a),
      s = Math.sin(a);
    y[j] = x[j] * c - x[j + 1] * s;
    y[j + 1] = x[j] * s + x[j + 1] * c;
  }
  return y;
}
function soft(scores) {
  let m = Math.max(...scores),
    a = Array.from(scores, (v) => Math.exp(v - m)),
    s = a.reduce((a, b) => a + b);
  return a.map((x) => x / s);
}
const plus = (x, y) => x.map((v, i) => v + y[i]);
function run(w, a, b, mute = -1) {
  const tokens = [a, 97, b, 98];
  let x = tokens.map((k) =>
    Float64Array.from(w["tok_emb.weight"].subarray(k * 192, k * 192 + 192)),
  );
  const read = (x) => mat(w["lm_head.weight"], norm(x[3], w["final_norm.weight"]));
  let stream = [x],
    lens = [read(x)],
    layers = [];
  for (let l = 0; l < 2; l++) {
    const W = (s) => w["blocks." + l + "." + s + ".weight"],
      h = x.map((v) => norm(v, W("attn_norm")));
    const proj = (k) => h.map((z) => mat(W("attn.W_" + k), z)),
      qu = proj("Q"),
      ke = proj("K"),
      q = qu.map(rotate),
      k = ke.map(rotate),
      v = proj("V");
    let heads = [],
      out = x.map(() => new Float64Array(192));
    for (let i = 0; i < 4; i++) {
      const start = 48 * i;
      let scores = q.map((u) =>
        k.map((r) => {
          let s = 0;
          for (let j = start; j < start + 48; j++) s += u[j] * r[j];
          return s / Math.sqrt(48);
        }),
      );
      let probs = scores.map((row, t) => soft(row.map((z, j) => (j <= t ? z : -Infinity))));
      if (mute !== 4 * l + i)
        for (let t = 0; t < 4; t++)
          for (let j = 0; j <= t; j++)
            for (let z = start; z < start + 48; z++) out[t][z] += probs[t][j] * v[j][z];
      heads.push({ scores, probs });
    }
    const attn = out.map((z) => mat(W("attn.W_O"), z));
    x = x.map((z, i) => plus(z, attn[i]));
    stream.push(x);
    lens.push(read(x));
    let hidden = [];
    const mlp = x.map((z) => {
      let r = norm(z, W("mlp_norm")),
        g = mat(W("mlp.W_gate"), r),
        u = mat(W("mlp.W_up"), r),
        y = g.map((v, j) => (v / (1 + Math.exp(-v))) * u[j]);
      hidden.push(y);
      return mat(W("mlp.W_down"), y);
    });
    x = x.map((z, i) => plus(z, mlp[i]));
    stream.push(x);
    lens.push(read(x));
    layers.push({ q, k, v, qu, ke, out, heads, attn, mlp, hidden });
  }
  const logits = lens.at(-1),
    p = soft(logits),
    guess = p.indexOf(Math.max(...p));
  return { tokens, stream, lens, layers, logits, p, guess };
}
if (typeof module !== "undefined") module.exports = { run, decode, soft };
