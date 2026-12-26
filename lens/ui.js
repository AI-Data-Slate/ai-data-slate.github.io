// Only fixed labels and measured numbers enter markup. User text in the BPE lab is escaped before rendering.
const $ = (id) => document.getElementById(id),
  app = $("app"),
  G = "#77f69e",
  A = "#ffbc60",
  M = "#a1beaa",
  D = "#23412f";
const labs = [
  [
    "Attention",
    "What does 99.6% mean?",
    "One head puts almost all its weight on 42. Does that mean the model will get 17 + 42 right?",
    "Live inference",
  ],
  [
    "Layers",
    "Where does the answer change?",
    "Read the same position after each addition to the residual stream. Try both checkpoints.",
    "Live inference",
  ],
  [
    "Training",
    "When does 59 win?",
    "Play back the training run. The pair 17 + 42 was kept out of every training batch.",
    "Recorded · 93 samples",
  ],
  [
    "Weights",
    "What moves in one update?",
    "Inspect a stored parameter, then follow one of four tracked cells through an AdamW update.",
    "FP32 weights + log",
  ],
  [
    "Geometry",
    "Did it learn a circle?",
    "Change the projection before you trust the picture. Each dot is one of the 97 number tokens.",
    "Recorded · 6 snapshots",
  ],
  [
    "Tokenizer",
    "How many tokens in 17?",
    "The answer depends on the vocabulary. Compare our arithmetic IDs with a byte-pair tokenizer you train here.",
    "Live byte pairs",
  ],
];
const S = {
  page: 0,
  a: 17,
  b: 42,
  t: 275,
  block: 0,
  h: 0,
  q: 3,
  muted: false,
  layer: 2,
  plane: 0,
  pos: 3,
  measure: log.steps.findIndex((x) => x.step === 275),
  param: 0,
  row: 17,
  col: 0,
  reg: 0,
  upd: 1,
  geo: 5,
  proj: 0,
  text: "17 + 42 = 59\n17 + 42 = 59\n17 + 42 = ?",
  merges: 3,
};
const weights = {},
  model = (n) => weights[n];
let timer = null,
  cache = {},
  trace;
function sim() {
  let key = [S.t, S.a, S.b].join("/");
  if (cache.key !== key) cache = { key, raw: run(model(S.t), S.a, S.b) };
  const m = S.muted ? S.block * 4 + S.h : -1;
  if (m >= 0 && !cache[m]) cache[m] = run(model(S.t), S.a, S.b, m);
  return m < 0 ? cache.raw : cache[m];
}
const tok = (n) => (n === 97 ? "+" : n === 98 ? "=" : String(n)),
  target = () => (S.a + S.b) % 97;
const pct = (p) =>
  p === 0
    ? "0%"
    : p === 1
      ? "100%"
      : p < 0.00001
        ? "<0.001%"
        : p > 0.99995
          ? ">99.995%"
          : (p * 100).toFixed(p < 0.01 ? 3 : 2) + "%";
const f = (x, d = 4) => Number(x).toFixed(d),
  fmt = (x) => (x === 0 ? "0" : Math.abs(x) < 1e-5 ? x.toExponential(4) : x.toFixed(8)),
  flag = (x, y) => (x === y ? "green" : "hot");
const esc = (x) =>
  String(x)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
const text = (x, y, t, size = 16, fill = M, align = "middle") =>
  `<text x="${x}" y="${y}" fill="${fill}" text-anchor="${align}" font-size="${size}">${esc(t)}</text>`;
const ln = (x, y, a, b, color = D, w = 1) =>
  `<path d="M${x},${y}L${a},${b}" stroke="${color}" stroke-width="${w}"/>`;
const svg = (w, h, html, desc) =>
  `<svg viewBox="0 0 ${w} ${h}" role="img" aria-label="${esc(desc)}">${html}</svg>`;
const btn = (k, v, label, extra = "") =>
  `<button type="button" data-k="${k}" data-v="${v}" aria-pressed="${S[k] === v}" ${extra}>${label}</button>`;
const choose = (k, options, name = "") =>
  `<div class="switch" role="group" aria-label="${name || k}">${name ? `<span class="cap">${name}</span>` : ""}${options.map((x, i) => (Array.isArray(x) ? btn(k, ...x) : btn(k, i, x))).join("")}</div>`;
const range = (k, low, high, label) =>
  `<input type="range" id="${k}" aria-label="${label}" min="${low}" max="${high}" value="${S[k]}" data-range="${k}">`;
const info = (label, v, c = "") =>
  `<div><span class="cap">${label}</span><b class="${c}">${v}</b></div>`;
const act = (k, s, cls = "") =>
  `<button type="button" data-act="${k}" class="${cls}">${s}</button>`;
function inputs() {
  return `<div class="between controls"><div class="row"><input id="a" min="0" max="96" step="1" aria-label="First number" type="number" value="${S.a}"><span class="op">+</span><input id="b" aria-label="Second number" min="0" max="96" step="1" type="number" value="${S.b}"><span class="cap">mod 97</span>${act("reset", "Reset")}</div>${choose(
    "t",
    [
      [275, "275"],
      [1500, "1,500"],
    ],
    "Training step",
  )}</div><div id="bad" class="hot" role="status"></div>`;
}
function distribution(p, goal) {
  let ids = p.map((v, i) => i).sort((a, b) => p[b] - p[a]);
  let top = ids.slice(0, 3);
  if (!top.includes(goal)) top.push(goal);
  return `<div aria-label="Output probabilities">${top.map((i) => `<div class="prob ${i === goal ? "green" : i === top[0] ? "hot" : ""}"><span>${tok(i)}</span><div class="track"><i style="width:${p[i] * 100}%"></i></div><span>${pct(p[i])}</span></div>`).join("")}</div>`;
}
function arcDiagram(r, head) {
  let y = 166,
    xx = [67, 215, 363, 511],
    row = head.probs[S.q],
    max = row.indexOf(Math.max(...row)),
    a = "";
  for (let i = 0; i <= 22; i++) a += ln(i * 26, 12, i * 26, 248, "#0e2217", 0.65);
  for (let i = 1; i < 10; i++) a += ln(6, i * 26, 572, i * 26, "#0e2217", 0.65);
  let start = xx[S.q];
  for (let j = 0; j <= S.q; j++) {
    const v = row[j],
      end = xx[j],
      hi = j === max,
      curve =
        j === S.q
          ? `M${start - 12},${y - 3} c-67,-72 67,-72 24,0`
          : `M${start},${y - 3} C${start},${y - 60 - (S.q - j) * 41} ${end},${y - 60 - (S.q - j) * 41} ${end},${y - 3}`;
    a += `<path d="${curve}" pathLength="1" class="trace ${hi ? "flare" : ""}" stroke="${hi ? A : G}" stroke-opacity="${0.58 + 0.42 * Math.sqrt(v)}" fill="none" stroke-width="${1.7 + 6.3 * Math.sqrt(v)}"/>`;
  }
  a += text(10, 30, "QUERY: " + tok(r.tokens[S.q]) + "   /   POSITION " + S.q, 19, M, "start");
  for (let j = 0; j < 4; j++) {
    let x = xx[j],
      hi = j === max,
      mask = j > S.q,
      c = mask ? "#62786a" : hi ? A : G;
    a +=
      `<rect x="${x - 55}" y="${y}" width="110" height="56" rx="6" fill="${hi ? "#342612" : "#081b10"}" stroke="${c}" stroke-width="${hi ? 2 : 1}"/>` +
      text(x, y + 37, tok(r.tokens[j]), 30, c) +
      text(x, y + 87, mask ? "masked" : pct(row[j]), 25, c) +
      text(x, 282, "ID " + r.tokens[j], 22, M);
    if (S.q === j)
      a += `<path d="M${x - 8} ${y - 15}l8 11 8-11" fill="none" stroke="${G}" stroke-width="3"/>`;
  }
  return svg(
    578,
    304,
    a,
    `Attention row at position ${S.q}. ${row.map((p, j) => tok(r.tokens[j]) + " " + pct(p)).join("; ")}`,
  );
}
function attention() {
  const r = (trace = sim()),
    L = r.layers[S.block],
    H = L.heads[S.h],
    row = H.probs[S.q],
    j = row.indexOf(Math.max(...row)),
    goal = target(),
    base = cache.raw,
    off = S.h * 48;
  const eq = `<div class="sum">${S.a} + ${S.b} = <strong class="${flag(r.guess, goal)}">${tok(r.guess)}</strong></div>`;
  const recap = S.muted
    ? `<b>Head muted.</b> The top answer ${base.guess === r.guess ? "stays " + tok(r.guess) : "changes from " + tok(base.guess) + " to " + tok(r.guess)}. P(${goal}) moves from ${pct(base.p[goal])} to ${pct(r.p[goal])}.`
    : `<em>${pct(row[j])}</em> is the share this head gives position ${j} (${tok(r.tokens[j])}). <b>${pct(r.p[goal])}</b> is the model’s probability for the correct answer, ${goal}.`;
  return (
    inputs() +
    `<div class="stage"><div class="scope"><div class="figtop"><span>01 / Attention weights</span><span class="${S.muted ? "hot" : ""}">${S.muted ? "OUTPUT MUTED" : "Q · K / √48 → SOFTMAX"}</span></div>${arcDiagram(r, H)}<div class="compactAnswer">Model: <b class="${flag(r.guess, goal)}">${tok(r.guess)}</b> · Correct: ${goal} · P(${goal}) = <b>${pct(r.p[goal])}</b></div><div class="hint">Amber = largest share · curves connect the query to its keys</div><div class="readout">${choose("block", ["1", "2"], "Block")}${choose("h", ["1", "2", "3", "4"], "Head")}</div></div><div class="aside"><div class="cap">02 / Predicted answer</div>${eq}<p>Correct answer: <b>${goal}</b> ${S.a + S.b >= 97 ? " · subtract 97 once" : ""}</p>${distribution(r.p, goal)}<div class="hint">Top three plus the correct answer if it ranks lower</div>${act("mute", S.muted ? "Restore this head" : "Mute this head", S.muted ? "action isoff" : "action")}<p class="note">Zero this head’s output at all four positions before the output projection. Its own attention weights stay visible.</p></div></div><div class="statement" aria-live="polite">${recap}</div>
 <div class="between pad"><span class="cap">Choose a query position</span>${choose(
   "q",
   r.tokens.map((n, i) => [i, `${i} : ${tok(n)}`]),
 )}</div>
 ${rotor()}<details id="math"><summary>Follow Q, K and V through one coordinate</summary><p>The query (Q) at the selected position is compared with each allowed key (K). Values (V) carry the information to mix. First rotate pairs of query and key coordinates for position. Take a 48-coordinate dot product, divide by √48, mask future positions, then apply softmax. Each weight multiplies a value vector.</p><p class="formula">Q[0:2] · position ${S.q} &nbsp; (${f(L.qu[S.q][off])}, ${f(L.qu[S.q][off + 1])}) → (${f(L.q[S.q][off])}, ${f(L.q[S.q][off + 1])})<br>K[0:2] · position ${j} &nbsp; (${f(L.ke[j][off])}, ${f(L.ke[j][off + 1])}) → (${f(L.k[j][off])}, ${f(L.k[j][off + 1])})</p><table><tr><th>Key</th><th>Score</th><th>Weight</th><th>V₀</th><th>Weight × V₀</th></tr>${row.map((p, i) => `<tr><td>${i} : ${tok(r.tokens[i])}</td><td>${i > S.q ? "−∞" : f(H.scores[S.q][i], 3)}</td><td>${pct(p)}</td><td>${f(L.v[i][off], 3)}</td><td>${f(p * L.v[i][off])}</td></tr>`).join("")}</table><div class="statement">Head coordinate 0 = <b>${f(
   row.reduce((v, p, k) => v + p * L.v[k][off], 0),
   6,
 )}</b>${S.muted ? " → set to 0 before Wₒ" : ""}</div></details>
 <div class="between pad"><p class="note">Try step 1,500. Does the top answer survive muting the same head?</p>${btn("page", 1, "Inspect the layers →")}</div>`
  );
}
function strip(v) {
  let max = Math.max(...v.map(Math.abs)) || 1;
  return svg(
    576,
    186,
    ln(0, 90, 576, 90, "#51745a") +
      Array.from(v, (z, i) =>
        ln(i * 3 + 1.5, 90, i * 3 + 1.5, 90 - (z / max) * 82, z >= 0 ? G : A, 2),
      ).join(""),
    "Residual stream at the equals sign, 192 signed coordinates",
  );
}
function layers() {
  let r = (trace = sim()),
    names = ["Input", "Attn 1", "MLP 1", "Attn 2", "MLP 2"],
    ps = r.lens.map((z) => soft(z)),
    p = ps[S.layer],
    v = r.stream[S.layer][3],
    goal = target();
  let winner = (p) => p.indexOf(Math.max(...p));
  return (
    inputs() +
    `<div class="figtop">Leading token after each stage · equals position${S.muted ? `<span class="hot">B${S.block + 1} H${S.h + 1} muted</span>` : ""}</div><div class="strip">${names.map((s, i) => btn("layer", i, `${s}<strong>${tok(winner(ps[i]))}</strong>${pct(ps[i][winner(ps[i])])}`)).join("")}</div><div class="stage"><div class="scope"><div class="figtop">${names[S.layer]} / 192 coordinates <span>+ green <em>− amber</em></span></div>${strip(v)}<div class="readout">${info("Norm", f(Math.hypot(...v), 3))}${info("x[0]", f(v[0]))}${info("Peak |x|", f(Math.max(...v.map(Math.abs)), 3))}</div></div><div class="aside"><div class="cap">${S.layer === 4 ? "Final output" : "Intermediate projection"}</div><h2>${names[S.layer]} → ${tok(winner(p))}</h2>${distribution(p, goal)}<p class="note">P(${goal}) = ${pct(p[goal])}. Each chart rescales to its own peak.</p></div></div><div class="statement">${S.layer === 0 ? "The equals sign has an embedding but no context yet." : `x[0] = ${f(r.stream[S.layer - 1][3][0], 6)} + (${f(v[0] - r.stream[S.layer - 1][3][0], 6)}) ≈ <b>${f(v[0], 6)}</b>. ${S.layer % 2 ? "Attention mixes information across positions." : "The SwiGLU network acts separately at each position."}`}</div><p class="note">The logit lens applies final RMSNorm and the same 99-way output matrix at every stop. Intermediate results are probes, not separate decisions. Only the last readout is the model’s prediction.</p><div class="between pad"><div class="formula">ID lookup → [attention + skip → MLP + skip] × 2 → scores</div>${S.muted ? act("mute", `Restore B${S.block + 1} H${S.h + 1}`) : btn("page", 3, "Inspect weights →")}</div>`
  );
}
function training() {
  let steps = log.steps,
    s = steps[S.measure],
    X = (t) => 50 + (490 * t) / 1500,
    Y = (v) => 240 - v * 207,
    lines = [
      ["train_acc", G],
      ["val_acc", "#b8d7ff"],
      ["probe_target_prob", A],
    ];
  let pic = "";
  for (let n of [0, 0.25, 0.5, 0.75, 1])
    pic += ln(50, Y(n), 540, Y(n)) + text(44, Y(n) + 5, n * 100, 20, M, "end");
  for (let n of [0, 275, 550, 1000, 1500]) pic += ln(X(n), 33, X(n), 240) + text(X(n), 267, n, 20);
  for (let [k, c] of lines)
    pic += `<polyline points="${steps.map((u) => X(u.step) + "," + Y(u[k])).join(" ")}" stroke="${c}" stroke-width="2.6" fill="none"/>`;
  pic += ln(X(s.step), 20, X(s.step), 241, "#f0ebca", 1.4);
  for (let [k, c] of lines)
    pic += `<circle cx="${X(s.step)}" cy="${Y(s[k])}" r="5" stroke="#030b05" fill="${c}"/>`;
  return `<div class="between controls">${choose(
    "measure",
    [0, 275, 550, 625, 1500].map((v) => [steps.findIndex((q) => q.step === v), v]),
    "Step",
  )}${act("play", timer ? "Pause" : "Play log", "action")}</div><div class="stage"><div class="scope"><div class="figtop">Percent <span>Training step ${s.step}</span></div>${svg(578, 283, pic, "Training, held-out accuracy and probability of 59 against training step")}${range("measure", 0, steps.length - 1, "Logged sample")}<div class="readout">${info("Train acc.", pct(s.train_acc), "green")}${info("Held out", `<span style="color:#b8d7ff">${pct(s.val_acc)}</span>`)}${info("P(59)", pct(s.probe_target_prob), "hot")}</div></div><div class="aside"><div class="cap">Held-out pair · step ${s.step}</div><div class="sum">17 + 42 = <strong class="${flag(s.probe_pred_token, 59)}">${tok(s.probe_pred_token)}</strong></div><p>${s.step === 550 ? "First logged win for 59. It beats every other individual choice without reaching 50%." : s.step === 275 ? "The model clears 95% on its training set and still picks 63." : s.step === 625 ? "First logged sample above 95% on the held-out set. Getting one sum right came earlier." : s.step === 1500 ? "All held-out pairs are correct at this checkpoint. That says nothing about other tasks." : "Accuracy counts winners across a set. The amber line measures probability on just this sum."}</p><div class="formula">Train loss &nbsp; ${f(s.train_loss, 5)}<br>Held-out loss ${f(s.val_loss, 5)}</div>${[275, 1500].includes(s.step) ? act("jump", "Try this checkpoint →") : ""}</div></div><p class="note">Playback uses recorded samples, not live optimization. Points are joined for readability. The slider moves by sample, not by equal intervals of training time. Nothing between measurements is treated as an observation.</p>`;
}
function set(k, v) {
  S[k] = v;
  if (k === "param") {
    S.row = 0;
    S.col = 0;
  }
  if (k === "page" || k === "measure") stop();
  if (["a", "b", "t"].includes(k)) cache = {};
}
function stop() {
  clearInterval(timer);
  timer = null;
}
