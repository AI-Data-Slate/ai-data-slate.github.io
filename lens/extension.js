labs.push(
  [
    "Position",
    "Can a token turn without stretching?",
    "Hold the query fixed. Slide its position, then compare the fastest pair with the slowest.",
    "Live · rotary coordinates",
  ],
  [
    "Sampling",
    "Why did the same model pick a different answer?",
    "Freeze a prediction. Change only the sampling rule or the random draw, not the weights.",
    "Live · output scores",
  ],
  [
    "LoRA",
    "Can one correction teach addition?",
    "Fit a rank-one adapter to the wrong answer at step 275. Test it on the same sum in reverse.",
    "Live · one-example training",
  ],
  [
    "KV cache",
    "How much does one more token cost?",
    "Keep the weights fixed and double the context. Only count stored keys and values.",
    "Calculated · tensor sizes",
  ],
  [
    "Precision",
    "How far does rounding move the answer?",
    "Round every parameter array to a signed grid, reconstruct it and rerun the unchanged prompt.",
    "Live · simulated precision",
  ],
  [
    "Experts",
    "Which experts get to run?",
    "Move a point across a routing boundary. Four hand-written experts show how a sparse mixture works.",
    "Separate · teaching model",
  ],
);
Object.assign(S, {
  temp: 100,
  cut: 99,
  mass: 100,
  draw: 50,
  adaptSteps: 0,
  context: 2,
  width: 4,
  batch: 1,
  bits: 4,
  rx: 70,
  ry: 35,
  experts: 2,
});
const slider = (key, label, min, max, display) =>
  `<label>${label} <b>${display}</b>${range(key, min, max, label)}</label>`;
const reading = (key, v, c = "green") =>
  `<div><div class="cap">${key}</div><div class="cell ${c}">${v}</div></div>`;
function positionPage() {
  trace = sim();
  return (
    inputs() +
    `<div class="between pad">${choose("block", ["1", "2"], "Block")}${choose("h", ["1", "2", "3", "4"], "Head")}</div><div class="between controls">${choose("pos", ["0", "1", "2", "3"], "Rotate to")} <label>Plane <select id="plane" data-sel="plane">${Array.from({ length: 24 }, (_, i) => `<option value="${i}" ${S.plane === i ? "selected" : ""}>${i}</option>`).join("")}</select></label></div>` +
    dial() +
    `<div class="statement">The query is from position ${S.q} (${tok(trace.tokens[S.q])}). The radius stays fixed. Attention compares this rotated query with rotated keys, so their relative position matters.</div>`
  );
}
function sampling() {
  const r = sim(),
    x = sample(r.logits, S.temp / 100, S.cut, S.mass / 100, S.draw / 1000),
    g = target();
  return (
    inputs() +
    `<div class="sampler">${slider("temp", "Temperature", 10, 300, f(S.temp / 100, 2))}${slider("cut", "Top-k", 1, 99, S.cut)}${slider("mass", "Top-p", 1, 100, S.mass + "%")}${slider("draw", "Draw", 0, 999, f(S.draw / 1000, 3))}</div><div id="calc"><div class="grid2"><div class="scope"><h3>Original · top token ${tok(r.guess)}</h3>${distribution(r.p, g)}</div><div class="scope"><h3>Filtered · sampled ${tok(x.choice)}</h3>${distribution(x.p, g)}</div></div><div class="statement"><em>${x.kept.length} IDs kept.</em> Draw ${f(S.draw / 1000, 3)} selects <b>${tok(x.choice)}</b>. The correct answer is ${g}. Change the draw: the right-hand bars stay put.</div><p class="note">Both charts show the top three and the target if outside them. Divide all logits by temperature and apply softmax. Keep the shortest descending prefix reaching top-p, capped at k, renormalize, then use the draw in rank order. This demonstration samples instead of always taking the largest score.</p></div>`
  );
}
function adapterPage() {
  const w = model(275),
    pairs = [
      [17, 42],
      [42, 17],
      [17, 43],
      [96, 1],
    ];
  const probes = pairs.map(([a, b]) => {
    let r = run(w, a, b);
    return { ...r, x: norm(r.stream[4][3], w["final_norm.weight"]) };
  });
  const ad = adapt(probes[0].x, probes[0].logits, 59, S.adaptSteps);
  const rows = pairs
    .map(([a, b], i) => {
      let base = probes[i],
        p = soft(ad.project(base.x, base.logits)),
        answer = (a + b) % 97;
      return `<tr><td>${a} + ${b}${i === 0 ? " *" : ""}</td><td>${answer}</td><td>${pct(base.p[answer])}</td><td>${pct(p[answer])}</td><td>${tok(p.indexOf(Math.max(...p)))}</td></tr>`;
    })
    .join("");
  return `<div class="pad">${slider("adaptSteps", "SGD steps", 0, 20, S.adaptSteps)}</div><div id="calc"><div class="scope"><div class="figtop">Probability of the correct answer <span>* training example</span></div><div style="overflow-x:auto"><table><tr><th>Sum</th><th>Target</th><th>Frozen</th><th>Adapted</th><th>Top ID</th></tr>${rows}</table></div><div class="reading">${reading("Entries in output matrix", 99 * 192)}${reading("Trainable adapter entries", ad.a.length + ad.b.length, "hot")}</div></div><div class="statement">One example changes the prediction for other inputs too. Correcting this sum does not demonstrate that the model learned the rule.</div><p class="note">ΔW = b aᵀ. Start a along the normalized feature of 17 + 42, b at zero. Train both on cross-entropy with learning rate 0.015 while freezing the whole base model. This now uses the formerly held-out example as training data. The other pairs check side effects, not validation accuracy. Each slider position reruns from step zero.</p></div>`;
}
function memoryPage() {
  const positions = 2 ** S.context,
    per = cacheBytes(S.batch, 2, 4, 48, 1, S.width),
    size = per * positions;
  const pretty = (b) => (b >= 1048576 ? f(b / 1048576, 3) + " MiB" : f(b / 1024, 2) + " KiB");
  let fig = "";
  for (let i = 0; i < 7; i++) {
    let v = 2 ** (i - 6),
      x = 64 + i * 72;
    fig +=
      `<rect x="${x - 24}" y="${188 - 164 * v}" width="48" height="${164 * v}" fill="${i === 6 ? A : G}"/>` +
      text(x, 216, "×" + 2 ** i, 16);
  }
  return `<div class="between controls">${choose(
    "width",
    [
      [4, "FP32"],
      [2, "FP16"],
    ],
    "Storage",
  )}${choose(
    "batch",
    [
      [1, "1"],
      [4, "4"],
      [8, "8"],
    ],
    "Batch",
  )}</div>${slider("context", "Context · tokens", 0, 17, positions.toLocaleString("en-US"))}<div id="calc"><div class="stage"><div class="scope"><div class="figtop">If context keeps doubling <span>×1 to ×64</span></div>${svg(568, 236, fig, "Six doublings of the current cache payload")}<div class="readout">${info("Current", pretty(size), "green")}${info("At ×64", pretty(64 * size), "hot")}</div></div><div class="aside"><div class="cap">Each additional position · whole batch</div><div class="cell">${per.toLocaleString("en-US")} bytes</div><p class="formula">K and V × batch × blocks × KV heads × head width × bytes<br>2 × ${S.batch} × 2 × 4 × 48 × ${S.width}</p><p>${positions} positions × ${per} = ${size.toLocaleString("en-US")} bytes</p></div></div><p class="note">A hypothetical dense cache with our model’s dimensions. The actual lab runs a four-token prompt without a cache. Longer contexts and storage types here are arithmetic extrapolations, not measured allocations. Excludes weights, allocator overhead, attention workspace and other activations.</p></div>`;
}
function precisionPage() {
  const w = model(S.t),
    original = run(w, S.a, S.b),
    rounded = clampWeights(w, S.bits),
    r = run(rounded, S.a, S.b),
    g = target();
  let delta = 0,
    n = 0;
  for (const [name, arr] of Object.entries(w)) {
    n += arr.length;
    for (let i = 0; i < arr.length; i++) delta += Math.abs(arr[i] - rounded[name][i]);
  }
  return (
    inputs() +
    `<div class="between pad">${choose(
      "bits",
      [
        [8, "8 bits"],
        [4, "4 bits"],
        [3, "3 bits"],
        [2, "2 bits"],
      ],
      "Grid",
    )}</div><div class="grid2"><div class="scope"><h3>FP32 · top ${tok(original.guess)}</h3>${distribution(original.p, g)}</div><div class="scope"><h3>${S.bits}-bit grid · top ${tok(r.guess)}</h3>${distribution(r.p, g)}</div></div><div class="reading">${reading("Mean absolute weight error", f(delta / n, 6))}${reading("Ideal packed bytes", Math.ceil((n * S.bits) / 8).toLocaleString("en-US"), "hot")}</div><div class="statement">For this sum the top ID ${r.guess === original.guess ? "stays the same" : "changes"}. P(${g}) goes from ${pct(original.p[g])} to ${pct(r.p[g])}.</div><p class="note">One symmetric scale per array, including normalization weights. Divide its peak absolute value by ${2 ** (S.bits - 1) - 1}, round on that grid and expand back to FP32. Ideal packing excludes scales. This is not a memory or speed benchmark. The head-muting switch does not apply to this comparison.</p>`
  );
}
function routingPage() {
  let x = S.rx / 100,
    y = S.ry / 100,
    r = route(x, y, S.experts);
  let chart =
    ln(20, 150, 280, 150) + ln(150, 20, 150, 280) + ln(30, 30, 270, 270) + ln(30, 270, 270, 30);
  [
    [275, 142],
    [150, 18],
    [24, 142],
    [150, 292],
  ].forEach(([a, b], i) => {
    chart += text(a, b, "E" + (i + 1), 16, r.chosen.some((t) => t.i === i) ? A : M);
  });
  chart += `<circle cx="${150 + 115 * x}" cy="${150 - 115 * y}" r="6" fill="${G}" class="flare"/>`;
  return `<div class="sampler">${slider("rx", "Input x", -100, 100, f(x, 2))}${slider("ry", "Input y", -100, 100, f(y, 2))}${choose(
    "experts",
    [
      [1, "1"],
      [2, "2"],
    ],
    "Active",
  )}</div><div id="calc"><div class="grid2"><div class="scope">${svg(300, 306, chart, "Routing regions for four experts")}</div><div class="aside"><table><tr><th>Expert</th><th>Score</th><th>Value</th><th>Mix</th></tr>${[
    "x+y",
    "x−y",
    "−x−y",
    "y−x",
  ]
    .map((fn, i) => {
      let slot = r.chosen.find((c) => c.i === i);
      return `<tr class="${slot ? "hot" : ""}"><td>E${i + 1}: ${fn}</td><td>${f(r.scores[i], 2)}</td><td>${f(r.outputs[i], 2)}</td><td>${slot ? pct(slot.weight) : "off"}</td></tr>`;
    })
    .join(
      "",
    )}</table><div class="cell">Output ${f(r.result, 4)}</div><p class="note">The router scores [x, y, −x, −y]. Keep the highest ${S.experts}, breaking ties by lower expert number. Apply softmax to the selected scores and mix just those outputs.</p></div></div><p class="note">This is a hand-set teaching example, not an observed routing trace. The diagram shows first-choice regions. All values are displayed for comparison. Our addition model uses dense feed-forward layers, not experts.</p></div>`;
}
