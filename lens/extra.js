// HTML templates only interpolate lab numbers and fixed labels. Free text is escaped or assigned via .value.
function weightView() {
  let [name, shape] = meta.layout[S.param],
    n = shape.at(-1),
    i = S.row * n + S.col,
    a = model(275)[name][i],
    b = model(1500)[name][i];
  let plot = "",
    start = Math.max(0, Math.min(n - 32, S.col - 16));
  let ar = Array.from({ length: 32 }, (_, j) => [
    model(275)[name][S.row * n + start + j],
    model(1500)[name][S.row * n + start + j],
  ]);
  let max = Math.max(...ar.flat().map(Math.abs)) || 1;
  plot += ln(12, 95, 556, 95, "#57725f");
  ar.forEach(([x, y], j) => {
    let X = 20 + j * 17;
    if (start + j === S.col)
      plot += `<rect x="${X - 8}" y="4" width="16" height="182" stroke="#efedda" fill="none"/>`;
    plot +=
      ln(X - 3, 95, X - 3, 95 - (x / max) * 84, G, 4) +
      ln(X + 3, 95, X + 3, 95 - (y / max) * 84, A, 4);
  });
  plot += text(12, 209, start, 17, M, "start") + text(554, 209, start + 31, 17, M, "end");
  return `<div class="figtop">${shape.length === 2 ? "Row " + S.row + " · " : ""}Column ${S.col}<span>32 nearby cells</span></div>${svg(568, 220, plot, "Two checkpoints side by side, selected cell boxed")}<div class="readout">${info("275", fmt(a), "green")}${info("1,500", fmt(b), "hot")}${info("Difference", fmt(b - a))}</div>`;
}
function matrixRead() {
  $("wplot").innerHTML = weightView();
  $("colText").textContent = S.col;
  if ($("rowText")) $("rowText").textContent = S.row;
}
function registerRead() {
  const s = log.steps[S.upd],
    v = s.registers[S.reg],
    d = log.sgd_vs_adamw_step0;
  return `<div class="cap">Step ${s.step} · ${v.reg}</div><div class="data">${v.param} [${v.index.join(", ")}]</div><div class="grid2 divider"><div><h3>Gradient after clipping</h3><div class="cell">${fmt(v.grad)}</div><p class="note">AdamW uses moving averages. Bias-corrected first moment: <b>${fmt(v.m_hat)}</b>. Second: <b>${fmt(v.v_hat)}</b>.</p></div><div><div class="formula">w′ = w − ηλw − ηm̂ / (√v̂ + ε)</div><table>${[
    ["Previous weight", v.w_before],
    ["Decay", v.decay_delta],
    ["Gradient term", v.grad_delta],
    ["New weight", v.w_after],
  ]
    .map(([label, x]) => `<tr><td>${label}</td><td class="green">${fmt(x)}</td></tr>`)
    .join(
      "",
    )}</table></div></div><p class="note">This is the single update ending at step ${s.step}, not the difference between two logged rows. η = 0.001, λ = 1, ε = 10⁻⁸. The display rounds values.</p>${s.step === 1 ? `<div class="statement">Same starting cell and batch, different optimizers: SGD ends at <em>${fmt(d.sgd.registers[S.reg].w_after)}</em>; AdamW at <b>${fmt(d.adamw.registers[S.reg].w_after)}</b>.</div>` : ""}`;
}
function weightsPage() {
  let [, shape] = meta.layout[S.param];
  return `<div class="pad"><label>Parameter array · ${shape.join(" × ")}<br><select data-sel="param" id="param">${meta.layout.map(([k], i) => `<option value="${i}" ${i === S.param ? "selected" : ""}>${k}</option>`).join("")}</select></label></div><div class="stage"><div class="scope" id="wplot">${weightView()}</div><div class="aside">${shape.length === 2 ? `<label for="row">Row <b id="rowText">${S.row}</b></label>${range("row", 0, shape[0] - 1, "Matrix row")}` : ""}<label for="col">Column <b id="colText">${S.col}</b></label>${range("col", 0, shape.at(-1) - 1, "Column")}<p class="note">Row and column numbers start at zero. The outlined pair shows the same cell at two checkpoints. The vertical scale fits this window.</p></div></div><div class="between divider"><h2>One optimizer step</h2>${choose("reg", ["R0", "R1", "R2", "R3"])}</div><label for="upd">Move through the logged updates. Only these four cells have gradient history.</label>${range("upd", 1, log.steps.length - 1, "Update sample")}<div id="update">${registerRead()}</div>`;
}
function cloud(s, title) {
  let plane = s.tok_emb_fourier_plane,
    pts = S.proj ? s.tok_emb_svd2d : plane.xy;
  let m = Math.max(...pts.flat().map(Math.abs)),
    scale = 130 / m,
    marks = ln(22, 155, 340, 155) + ln(181, 8, 181, 303);
  for (let i = 0; i < 97; i++) {
    let [x, y] = pts[i],
      on = i === 17 || i === 42;
    marks += `<circle class="${on ? "flare" : ""}" cx="${181 + x * scale}" cy="${155 - y * scale}" r="${on ? 5.1 : 2.6}" fill="${on ? A : G}" fill-opacity="${on ? 1 : 0.78}"><title>Token ${i} · ${x}, ${y}</title></circle>`;
  }
  let energy = s.tok_emb_fourier_spectrum
    .slice()
    .sort((a, b) => b - a)
    .slice(0, 5)
    .reduce((a, b) => a + b);
  let rs = pts.map(([x, y]) => Math.hypot(x, y)),
    avg = rs.reduce((x, y) => x + y) / 97,
    cv = S.proj
      ? Math.sqrt(rs.reduce((z, y) => z + (y - avg) ** 2, 0) / 97) / avg
      : plane.radius_cv;
  return `<div class="scope"><div class="figtop">${title} · step ${s.step}<span>${S.proj ? "SVD" : "k = " + plane.freq}</span></div>${svg(362, 310, marks, "Number embedding projection, step " + s.step)}<div class="readout">${info("Radius CV", f(cv, 3))}${info("Top 5 energy", pct(energy), "green")}</div></div>`;
}
function geometry() {
  let g = log.snapshots.items;
  return `<div class="between controls">${choose("proj", ["Fitted plane", "Top 2 SVD"])}<label>Compare to <select data-sel="geo" id="geo">${g.map((s, i) => `<option value="${i}" ${S.geo === i ? "selected" : ""}>Step ${s.step}</option>`).join("")}</select></label></div><div class="grid2">${cloud(g[0], "Initial")}${cloud(g[S.geo], "Selected")}</div><div class="statement">${S.proj ? "The two directions with the most variance do not have to show a ring. The underlying weights did not change when you switched views." : "Even random embeddings can look circular in this fitted plane. Lower radius variation means a tighter ring, not proof of a particular algorithm."}</div><p class="note">Amber: 17 and 42. Plots are centered and scaled separately. The fitted plane uses frequency 48, chosen from the final model, with axes fitted anew at each step. SVD uses the top two singular directions instead. Radius CV is the standard deviation of radius divided by its mean. Top 5 energy is the share of nonzero Fourier energy in the five strongest frequencies over all 192 dimensions, independent of this view.</p>`;
}
function bpe(text) {
  let ids = Array.from(new TextEncoder().encode(text)),
    vocab = Array.from({ length: 256 }, (_, i) => [i]),
    history = [ids],
    rules = [];
  for (let n = 0; n < 64; n++) {
    let counts = new Map();
    for (let j = 1; j < ids.length; j++) {
      let k = ids[j - 1] + ":" + ids[j];
      counts.set(k, (counts.get(k) || 0) + 1);
    }
    let best = null,
      amount = 1;
    for (let [pair, count] of counts)
      if (count > amount) {
        best = pair;
        amount = count;
      }
    if (!best) break;
    let [a, b] = best.split(":").map(Number),
      m = vocab.length;
    vocab.push([...vocab[a], ...vocab[b]]);
    let next = [];
    for (let i = 0; i < ids.length; i++) {
      if (ids[i] === a && ids[i + 1] === b) {
        next.push(m);
        i++;
      } else next.push(ids[i]);
    }
    rules.push({ a, b, m, amount });
    ids = next;
    history.push(ids);
  }
  return { vocab, history, rules };
}
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
function bytesLabel(bs) {
  try {
    return esc(
      utf8
        .decode(new Uint8Array(bs))
        .replaceAll(" ", "␠")
        .replaceAll("\n", "↵")
        .replaceAll("\t", "⇥"),
    );
  } catch {
    return bs
      .map((n) => n.toString(16).padStart(2, "0"))
      .join(" ")
      .toUpperCase();
  }
}
function pieces() {
  let { vocab, history, rules } = bpe(S.text);
  S.merges = Math.min(rules.length, S.merges);
  const n = S.merges,
    ids = history[n],
    r = rules[n],
    prev = rules[n - 1];
  let joined = ids.flatMap((v) => vocab[v]);
  if (!joined.every((v, i) => v === history[0][i]) || joined.length !== history[0].length)
    throw Error("Byte round trip failed");
  return `<div class="figtop">${joined.length} bytes · ${ids.length} tokens <span>Merge ${n} / ${rules.length}</span></div><div class="reel">${ids.map((i) => `<span class="tok ${i === prev?.m ? "new" : ""}">${bytesLabel(vocab[i])}<small>${i}</small></span>`).join("") || '<span class="hint">Enter some text above.</span>'}</div><div class="row">${act("undo", "← Undo")}${act("zero", "Bytes")}${act("merge", "Merge next →", "action")}${act("demo", "Try UTF-8")}</div><div class="statement">${r ? `Next: IDs ${r.a} + ${r.b} → <em>${r.m}</em> (${bytesLabel(vocab[r.m])}). This pair occurs ${r.amount} times.` : n === 64 ? "Reached the 64-merge classroom limit." : "No adjacent pair repeats. Try repeating a word."}</div><p class="note">␠ = space, ↵ = newline. Incomplete UTF-8 sequences appear as hex. Token IDs below 256 are bytes. New IDs are assigned in merge order. Rejoining the pieces recovers the same bytes.</p>`;
}
function updateBpe() {
  let node = $("pieces");
  if (!node) return;
  node.innerHTML = pieces();
  buttons();
}
function buttons() {
  if (S.page === 5) {
    document.querySelector('[data-act="undo"]').disabled = !S.merges;
    document.querySelector('[data-act="merge"]').disabled = S.merges === bpe(S.text).rules.length;
  }
}
function tokenizer() {
  return `<div class="pad"><h3>Addition model · fixed vocabulary</h3><div class="reel">${[17, 97, 42, 98].map((n) => `<span class="tok">${tok(n)}<small>ID ${n}</small></span>`).join("")}</div><p>Each integer from 0 to 96 gets a single ID. The plus sign is 97 and the equals sign is 98. This model never sees the digits of 17 separately.</p></div><div class="divider"><h3>Byte-pair lab · separate from Addition model</h3><label for="sample">Edit this tiny training corpus. Repeat a phrase to create frequent pairs.</label><textarea id="sample" maxlength="160" rows="3" spellcheck="false">${esc(S.text)}</textarea></div><div class="scope" id="pieces">${pieces()}</div><p class="note">At each step count adjacent pairs, including overlaps. Break ties by first occurrence, replace left to right without overlap, then recount. There are no word boundaries in this toy trainer. It does not reproduce GPT-2’s tokenizer or feed the addition model.</p>`;
}
