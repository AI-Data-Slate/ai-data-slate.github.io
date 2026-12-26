// Each section owns a stable, portable fragment. Switching lessons never sends
// user-entered text to the server. Numeric controls are bounded by the UI.
const panels = [
  attention,
  layers,
  training,
  weightsPage,
  geometry,
  tokenizer,
  positionPage,
  sampling,
  adapterPage,
  memoryPage,
  precisionPage,
  routingPage,
];
const nav = [...$("nav").querySelectorAll("a")],
  names = nav.map((a) => a.hash.slice(1));
const picker = $("picker");
for (const a of nav) picker.add(new Option(a.textContent, a.hash));
picker.addEventListener("change", () => {
  location.hash = picker.value;
});
const inFlight = new Map();
let revision = 0;
function fetchWeights(step) {
  if (inFlight.has(step)) return inFlight.get(step);
  const p = (async () => {
    let bytes = encoded[step];
    if (!bytes) {
      const response = await fetch(`${step}.f32`);
      if (!response.ok) throw Error("Unavailable checkpoint");
      bytes = new Uint8Array(await response.arrayBuffer());
      if (globalThis.crypto?.subtle) {
        const digest = await crypto.subtle.digest("SHA-256", bytes);
        const hex = Array.from(new Uint8Array(digest), (n) => n.toString(16).padStart(2, "0")).join(
          "",
        );
        if (hex !== meta.sha256[step]) throw Error("Checkpoint mismatch");
      }
    }
    weights[step] = decode(bytes, meta.layout);
  })();
  inFlight.set(step, p);
  p.finally(() => inFlight.delete(step)).catch(() => {});
  return p;
}
function required() {
  switch (names[S.page]) {
    case "weights":
      return [275, 1500];
    case "lora":
      return [275];
    case "attention":
    case "layers":
    case "position":
    case "sampling":
    case "quantization":
      return [S.t];
    default:
      return [];
  }
}
function heading() {
  let [name, title, intro, mode] = labs[S.page];
  if (S.page === 0 && !(S.a === 17 && S.b === 42 && S.t === 275 && !S.block && !S.h && S.q === 3)) {
    title = "Where does attention go?";
    intro =
      "Change a number or the selected head. Compare the attention weights with the probability of the correct answer.";
  }
  if (S.muted && ["sampling", "position"].includes(names[S.page]))
    mode += ` · B${S.block + 1} H${S.h + 1} muted`;
  picker.selectedIndex = S.page;
  document.title = `${name} · Slate Lens · AI Data Slate`;
  $("title").textContent = title;
  $("intro").textContent = intro;
  $("mode").textContent = mode;
  nav.forEach((a, i) => {
    if (i === S.page) a.setAttribute("aria-current", "page");
    else a.removeAttribute("aria-current");
  });
}
async function draw() {
  const version = ++revision,
    focus = document.activeElement;
  const opened = [...app.querySelectorAll("details[open]")].map((d) => d.id);
  heading();
  const missing = required().filter((n) => !weights[n]);
  if (missing.length) {
    app.innerHTML = '<p class="pad" role="status">Loading the selected model snapshot…</p>';
    try {
      await Promise.all(missing.map(fetchWeights));
    } catch {
      if (version === revision)
        app.innerHTML =
          '<p class="pad" role="alert">Could not load this checkpoint. Retry, or use the offline edition. Training and Tokenizer work without a checkpoint.</p>' +
          act("retry", "Retry");
      return;
    }
    if (version !== revision) return;
  }
  // Markup contains constants, numbers and escaped byte labels only.
  app.innerHTML = panels[S.page]();
  // Set as a property: the HTML parser drops a textarea's leading newline.
  if ($("sample")) $("sample").value = S.text;
  buttons();
  for (let id of opened) {
    let d = $(id);
    if (d) d.open = true;
  }
  if (focus && !focus.isConnected) {
    const { k, v, act: action } = focus.dataset;
    const dest = k
      ? app.querySelector(`[data-k="${k}"][data-v="${v}"]`)
      : action
        ? app.querySelector(`[data-act="${action}"]`)
        : $(focus.id);
    dest?.focus({ preventScroll: true });
  }
}
function resetProbe() {
  Object.assign(S, {
    a: 17,
    b: 42,
    muted: false,
    block: 0,
    h: 0,
    q: 3,
    t: 275,
    layer: 2,
    plane: 0,
    pos: 3,
  });
}
function go() {
  const [slug, preset] = location.hash.slice(1).split("/");
  set("page", Math.max(0, names.indexOf(slug)));
  if (slug === "attention" && ["wrong", "final", "muted"].includes(preset)) {
    resetProbe();
    S.t = preset === "wrong" ? 275 : 1500;
    S.muted = preset === "muted";
  }
  if (slug === "training" && preset === "winner")
    S.measure = log.steps.findIndex((x) => x.step === 550);
  scrollTo(0, 0);
  draw();
}
window.addEventListener("hashchange", go);
$("film").addEventListener("click", (event) => {
  const link = event.target.closest("a");
  if (link && link.hash === location.hash) go();
});
function play() {
  if (timer) {
    stop();
    return;
  }
  if (S.measure === log.steps.length - 1) S.measure = 0;
  timer = setInterval(() => {
    S.measure++;
    if (S.measure === log.steps.length - 1) stop();
    draw();
  }, 180);
}
app.addEventListener("click", (event) => {
  const el = event.target.closest("button");
  if (!el) return;
  const { k, v, act: action } = el.dataset;
  if (k === "page") {
    location.hash = names[Number(v)];
    return;
  }
  if (k) set(k, Number(v));
  switch (action) {
    case "reset":
      resetProbe();
      break;
    case "mute":
      S.muted = !S.muted;
      break;
    case "jump":
      resetProbe();
      S.t = log.steps[S.measure].step;
      location.hash = "attention";
      return;
    case "play":
      play();
      break;
    case "merge":
      S.merges++;
      break;
    case "undo":
      S.merges = Math.max(0, S.merges - 1);
      break;
    case "zero":
      S.merges = 0;
      break;
    case "demo":
      S.text = "café café ☕";
      S.merges = 0;
      break;
  }
  draw();
});
function replaceParts(selectors) {
  const temp = document.createElement("div");
  temp.innerHTML = panels[S.page]();
  for (let selector of selectors)
    app.querySelector(selector).replaceWith(temp.querySelector(selector));
}
app.addEventListener("input", (event) => {
  const x = event.target;
  if (x.dataset.range) {
    set(x.dataset.range, Number(x.value));
    switch (x.id) {
      case "col":
      case "row":
        matrixRead();
        break;
      case "upd":
        $("update").innerHTML = registerRead();
        break;
      case "measure":
        replaceParts([".controls", ".aside", ".scope svg", ".figtop", ".readout"]);
        break;
      default: {
        const temp = document.createElement("div");
        temp.innerHTML = panels[S.page]();
        x.parentNode.querySelector("b").textContent = temp
          .querySelector(`#${x.id}`)
          .parentNode.querySelector("b").textContent;
        $("calc").replaceWith(temp.querySelector("#calc"));
      }
    }
    return;
  }
  if (x.id === "sample") {
    S.text = x.value;
    S.merges = 0;
    updateBpe();
    return;
  }
  if (x.id === "a" || x.id === "b") {
    // step="1" tolerates tiny fractions, so check the parsed numbers themselves.
    const [a, b] = ["a", "b"].map((id) => ($(id).value === "" ? NaN : Number($(id).value)));
    const valid = [a, b].every((n) => Number.isInteger(n) && n >= 0 && n <= 96);
    $("bad").textContent = valid
      ? ""
      : "Use two whole numbers from 0 to 96. The last valid result is still shown.";
    if (!valid) return;
    set("a", a);
    set("b", b);
    const temp = document.createElement("div");
    temp.innerHTML = panels[S.page]();
    const opened = [...app.querySelectorAll("details[open]")].map((d) => d.id);
    while ($("bad").nextSibling) $("bad").nextSibling.remove();
    app.append(...Array.from(temp.children).slice(2));
    for (let id of opened) {
      let d = $(id);
      if (d) d.open = true;
    }
    heading();
  }
});
app.addEventListener("change", (event) => {
  let x = event.target;
  if (x.dataset.sel) {
    set(x.dataset.sel, Number(x.value));
    draw();
  }
});
go();
