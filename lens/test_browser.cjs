// Browser regression for the built lab, in headless Chrome over the DevTools protocol.
// No packages: needs Node 22+ and a Chrome or Chromium (set CHROME to choose one).
//   python3 build.py --episodes-dir <episodes> --out _site && node lens/test_browser.cjs _site
const assert = require("node:assert/strict");
const { spawn, spawnSync } = require("node:child_process");
const { existsSync, mkdtempSync, readFileSync, rmSync } = require("node:fs");
const { createServer } = require("node:http");
const { tmpdir } = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const site = path.resolve(process.argv[2] || "_site");
const routes = [
  "attention",
  "layers",
  "training",
  "weights",
  "geometry",
  "tokenizer",
  "position",
  "sampling",
  "lora",
  "memory",
  "quantization",
  "routing",
];
const operandRoutes = ["attention", "layers", "position", "sampling", "quantization"];

function findChrome() {
  const names = [process.env.CHROME, "google-chrome", "chromium", "chromium-browser"];
  const found = names.find((n) => n && spawnSync(n, ["--version"], { timeout: 5000, killSignal: "SIGKILL" }).status === 0);
  assert.ok(found, "No Chrome or Chromium found");
  return found;
}

async function deadline(work, ms, description) {
  let timer;
  try {
    return await Promise.race([work, new Promise((_, reject) => {
      timer = setTimeout(() => reject(Error(`Timed out: ${description}`)), ms);
    })]);
  } finally {
    clearTimeout(timer);
  }
}

function serve() {
  const server = createServer((request, response) => {
    let file = path.join(site, new URL(request.url, "http://x").pathname);
    if (file.endsWith(path.sep)) file += "index.html";
    if (!file.startsWith(site + path.sep) || !existsSync(file)) {
      response.writeHead(404).end();
      return;
    }
    if (file.endsWith(".html")) response.setHeader("content-type", "text/html; charset=utf-8");
    response.end(readFileSync(file));
  });
  return new Promise((done, fail) => {
    server.once("error", fail);
    server.listen(0, "127.0.0.1", () => done(server));
  });
}

function launch(profile) {
  const child = spawn(findChrome(), [
    "--headless=new",
    "--no-sandbox",
    "--disable-gpu",
    "--no-first-run",
    "--remote-debugging-port=0",
    `--user-data-dir=${profile}`,
    "about:blank",
  ]);
  // "exit" can precede the last profile writes from Chrome's children. Arm
  // "close" at spawn time so even an early browser exit is accounted for.
  const closed = new Promise((done) => child.once("close", done));
  const listening = new Promise((done, fail) => {
    let log = "";
    child.once("error", fail);
    child.stderr.on("data", (chunk) => {
      log = (log + chunk).slice(-16000);
      const match = /DevTools listening on (ws:\S+)/.exec(log);
      if (match) done(match[1]);
    });
    child.on("exit", () => fail(Error("Chrome exited early:\n" + log)));
  });
  return { child, closed, listening };
}

async function connect(socket) {
  await deadline(new Promise((done, fail) => {
    socket.onopen = done;
    socket.onerror = () => fail(Error("DevTools connection failed"));
  }), 10000, "DevTools handshake");
  const pending = new Map(),
    requests = [],
    exceptions = [];
  let id = 0,
    session;
  socket.onclose = () => {
    for (const [, fail] of pending.values()) fail(Error("DevTools closed"));
    pending.clear();
  };
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    if (message.id) {
      if (!pending.has(message.id)) return; // Late reply to a timed-out call.
      const [done, fail] = pending.get(message.id);
      pending.delete(message.id);
      message.error ? fail(Error(message.error.message)) : done(message.result);
    } else if (message.method === "Network.requestWillBeSent") {
      requests.push(message.params.request.url);
    } else if (message.method === "Runtime.exceptionThrown") {
      const detail = message.params.exceptionDetails;
      exceptions.push(detail.exception?.description || detail.text);
    }
  };
  const send = async (method, params = {}) => {
    const request = ++id;
    try {
      return await deadline(new Promise((done, fail) => {
        if (socket.readyState !== WebSocket.OPEN) return fail(Error("DevTools not open"));
        pending.set(request, [done, fail]);
        socket.send(JSON.stringify({ id: request, method, params, sessionId: session }));
      }), 15000, method);
    } finally {
      pending.delete(request);
    }
  };
  const { targetId } = await send("Target.createTarget", { url: "about:blank" });
  session = (await send("Target.attachToTarget", { targetId, flatten: true })).sessionId;
  for (const domain of ["Page", "Runtime", "Network"]) await send(domain + ".enable");

  const evaluate = async (expression) => {
    const out = await send("Runtime.evaluate", { expression, returnByValue: true });
    if (out.exceptionDetails)
      throw Error(out.exceptionDetails.exception?.description || out.exceptionDetails.text);
    return out.result.value;
  };
  const waitFor = async (expression, what) => {
    for (const end = Date.now() + 20000; Date.now() < end; ) {
      // Evaluation throws while a navigation is still replacing the document.
      if (await evaluate(expression).catch(() => false)) return;
      await new Promise((done) => setTimeout(done, 25));
    }
    throw Error("Timed out: " + what);
  };
  // The loading and load-failure notices are the only `p.pad[role]` paragraphs.
  const ready = (slug) =>
    waitFor(
      `names[S.page] === "${slug}" && app.children.length > 0 && !app.querySelector("p.pad[role]")`,
      "lesson " + slug,
    );
  const open = async (address, slug) => {
    await send("Page.navigate", { url: "about:blank" });
    await waitFor('location.href === "about:blank"', "blank page");
    requests.length = 0;
    await send("Page.navigate", { url: `${address}#${slug}` });
    await ready(slug);
  };
  const show = async (slug) => {
    await evaluate(`location.hash = "${slug}"`);
    await ready(slug);
  };
  // Browser.close belongs to the browser connection, not the page session.
  // Chrome may close CDP without replying. The child close event is authoritative.
  const close = () => {
    session = undefined;
    void send("Browser.close").catch(() => socket.close());
  };
  return { send, evaluate, waitFor, open, show, ready, requests, exceptions, close };
}

const snapshots = (page) =>
  page.requests.filter((u) => u.endsWith(".f32")).map((u) => u.split("/").pop());
const click = (page, selector) => page.evaluate(`document.querySelector('${selector}').click()`);
const type = (page, id, value) =>
  page.evaluate(
    `$("${id}").value = ${JSON.stringify(value)};` +
      `$("${id}").dispatchEvent(new Event("input", { bubbles: true }))`,
  );

async function offlineStartup(page) {
  await page.send("Network.emulateNetworkConditions", {
    offline: true,
    latency: 0,
    downloadThroughput: 0,
    uploadThroughput: 0,
  });
  const file = pathToFileURL(path.join(site, "lens", "Slate-Lens.html")).href;
  await page.open(file, "attention");
  for (const slug of routes) await page.show(slug);
  const outside = page.requests.filter((u) => !u.startsWith(file));
  assert.deepEqual(outside, [], "the offline edition made requests");
  await page.send("Network.emulateNetworkConditions", {
    offline: false,
    latency: 0,
    downloadThroughput: -1,
    uploadThroughput: -1,
  });
}

async function lazyCheckpoints(page, address) {
  await page.open(address, "training");
  for (const slug of ["geometry", "tokenizer", "memory", "routing"]) await page.show(slug);
  assert.deepEqual(snapshots(page), [], "checkpoint-free lessons fetched weights");
  await page.show("attention");
  assert.deepEqual(snapshots(page), ["275.f32"]);
  await click(page, '[data-k="t"][data-v="1500"]');
  await page.ready("attention");
  assert.deepEqual(snapshots(page), ["275.f32", "1500.f32"]);
  await page.open(address, "weights");
  assert.deepEqual(snapshots(page).sort(), ["1500.f32", "275.f32"]);
}

async function operands(page, address) {
  await page.open(address, "attention");
  for (const slug of operandRoutes) {
    await page.show(slug);
    for (const id of ["a", "b"]) {
      for (const bad of ["17.00000001", "41.99999999", "0.5", "97", "-1", ""]) {
        const before = await page.evaluate("[S.a, S.b]");
        await type(page, id, bad);
        const label = `${slug} #${id}=${JSON.stringify(bad)}`;
        assert.deepEqual(await page.evaluate("[S.a, S.b]"), before, label + " reached the model");
        assert.ok(await page.evaluate('$("bad").textContent'), label + " showed no message");
        assert.ok(!(await page.evaluate("app.textContent.includes('NaN')")), label + " shows NaN");
      }
      await type(page, id, "5");
      assert.equal(await page.evaluate(`S.${id}`), 5, `${slug} rejected a whole number`);
      assert.equal(await page.evaluate('$("bad").textContent'), "");
    }
    await click(page, '[data-act="reset"]');
  }
}

async function tokenizerNewlines(page, address) {
  await page.open(address, "tokenizer");
  for (const corpus of ["\nabc abc", "\n\nabc abc"]) {
    const check = async (step) => {
      assert.equal(await page.evaluate('$("sample").value'), corpus, "editor changed after " + step);
    };
    await type(page, "sample", corpus);
    for (const action of ["merge", "undo", "merge", "zero"]) {
      await click(page, `[data-act="${action}"]`);
      await check(action);
    }
    await page.show("training");
    await page.show("tokenizer");
    await check("returning to the lesson");
  }
}

// Drive the public controls and observe the referee's state, never a fixture.
const saveExpr = 'localStorage.getItem("voidhold.orison.2")';
const gameControls = (page) => (command, value) =>
  click(page, `[data-action="${command}"]` + (value ? `[data-value="${value}"]` : ""));

async function skirmish(page) {
  const play = gameControls(page);
  const forecast = async () => {
    await play("compare");
    const odds = await page.evaluate(`Array.from(document.querySelectorAll(".live-odds tbody tr"), r => r.cells[1].textContent)`);
    assert.equal(odds.length, 2, "compare both formations");
    await click(page, 'dialog [data-action="close"]');
    return odds;
  };
  await play("skirmish");
  await play("compare");
  // Two primary portraits plus a separate badge for the attached officer.
  const prints = '.file-hero .open-print .unit-paint';
  const pair = await page.evaluate(`Array.from(document.querySelectorAll("${prints}"), n => n.dataset.print)`);
  assert.deepEqual(pair, ["sl_tactical", "xb_drones"]);
  const guidePrint = 'document.querySelector("#guide[open] .guide-print .unit-paint")?.dataset.print';
  await click(page, '.file-hero .chief-print');
  assert.equal(await page.evaluate(guidePrint), "sl_captain");
  await click(page, '#guide [data-guide="close"]');
  await click(page, '.file-hero .open-print');
  assert.equal(await page.evaluate(guidePrint), pair[0]);
  const moving = '#guide [data-guide="motion"]';
  const canvas = 'document.querySelector("#guide .guide-print canvas")';
  assert.equal(await page.evaluate(`!!${canvas}`), false, "motion starts off");
  const motion = (value) => page.send("Emulation.setEmulatedMedia", {
    features: value ? [{ name: "prefers-reduced-motion", value }] : [],
  });
  const sample = `(() => {
    const c = ${canvas};
    if (!c) return null;
    const d = c.getContext("2d").getImageData(125, 101, 144, 108).data;
    let n = 0;
    for (let i = 0; i < d.length; i += 19) n = (31 * n + d[i]) >>> 0;
    return n;
  })()`;
  const expectMotion = async () => {
    await page.waitFor(`${canvas}?.width === 384`, "living portrait");
    const start = await page.evaluate(sample);
    assert.notEqual(start, null);
    await page.waitFor(`!!${canvas} && ${sample} !== ${start}`, "new portrait pixels");
  };
  try {
    await motion("no-preference");
    await page.waitFor(`!document.querySelector('${moving}').disabled`, "motion enabled");
    await click(page, moving);
    await expectMotion();
    // The close event is queued: open a fresh study before the old event arrives.
    await page.evaluate(`(() => {
      document.querySelector('#guide [data-guide="close"]').click();
      document.querySelector('.file-hero .open-print').click();
      document.querySelector('${moving}').click();
    })()`);
    await expectMotion();
    await motion("reduce");
    await page.waitFor(`document.querySelector('${moving}').disabled && !${canvas}`, "reduced motion restores still");
    await click(page, moving);
    assert.equal(await page.evaluate(`!!${canvas}`), false);
    await motion("no-preference");
    await page.waitFor(`!document.querySelector('${moving}').disabled`, "motion available again");
    assert.equal(await page.evaluate(`!!${canvas}`), false, "do not autoplay");
    await click(page, moving);
    await expectMotion();
    await click(page, moving);
    assert.equal(await page.evaluate(`!!${canvas}`), false, "stop restores the original");
    await click(page, '#guide [data-guide="close"]');
    await click(page, '.file-hero .chief-print');
    assert.equal(await page.evaluate(guidePrint), "sl_captain");
    assert.equal(await page.evaluate('document.querySelector(".guide-art figcaption [data-key]").dataset.key'), "sl_tactical");
    assert.equal(await page.evaluate(`!!${canvas}`), false, "officer starts still");
    assert.equal(await page.evaluate(`!!document.querySelector('${moving}')`), true, "officer can play");
    await click(page, moving);
    await expectMotion();
    await click(page, '#guide [data-guide="close"]');
    await click(page, '.file-hero .open-print');
    assert.equal(await page.evaluate(`!!${canvas}`), false, "officer loop ended");
  } finally {
    await motion(null);
  }
  await click(page, '#guide [data-guide="switch"]');
  assert.equal(await page.evaluate('!!document.querySelector("#guide .guide-print .battle-print")'), true);
  await click(page, '#guide [data-guide="close"]');
  assert.deepEqual(await page.evaluate(`Array.from(document.querySelectorAll("#modal[open] ${prints}"), n => n.dataset.print)`), pair);
  await click(page, 'dialog [data-action="close"]');
  await play("launch");
  await play("deploy-plan", "spear");
  await play("start");
  await page.waitFor('!!document.querySelector("#field") && !!document.querySelector("[data-action=order]")', "first orders");
  await play("order", "mark");
  await page.waitFor('!!document.querySelector("[data-action=approach]")', "formation activation");
  const before = await forecast();
  await play("approach", "1");
  const after = await forecast();
  assert.notEqual(after[0], before[0], "draft should bring the rifles into rapid fire");
  assert.notEqual(after[1], before[1], "draft should expose the formation to enemy fire");
  assert.match(await page.evaluate('document.querySelector(".cmd").textContent'), /Move only/);
  await play("aim");
  await page.waitFor('!!document.querySelector(".forecast")', "fire preview");
  await play("commit");
  await page.waitFor('!!document.querySelector(".battlefeed .d6")', "recorded volley");
  await play("withdraw");
  await play("confirm");
  await play("home");
  assert.equal(await page.evaluate(saveExpr), null, "skirmishes must not write a campaign save");
}

async function campaign(page) {
  const play = gameControls(page);
  const read = () => page.evaluate(saveExpr);
  const jump = async () => {
    const current = await read();
    await play("jump");
    assert.equal(await read(), current, "review is noncommitting");
    await play("confirm");
  };
  await play("new");
  await page.evaluate(`(() => { const seed = document.querySelector("#seed"); seed.value = "301"; seed.dispatchEvent(new Event("input", {bubbles: true})); })()`);
  await play("launch");
  await jump();
  await click(page, '[data-action="choice"]:not(:disabled)');
  await jump();
  const start = JSON.parse(await read());
  assert.equal(start.run.seed, 301);
  const centres = ({ units }) => units.filter((u) => u.side === 0).map((u) => u.x);
  await play("deploy-plan", "left");
  const placed = JSON.parse(await read());
  assert.ok(placed.battle.rev > start.battle.rev);
  assert.ok(Math.max(...centres(placed.battle)) < Math.max(...centres(start.battle)), "left wing actually moved");
  assert.deepEqual(placed.battle.units.filter((u) => u.side === 1), start.battle.units.filter((u) => u.side === 1));
  // Simulate one interrupted checkpoint in this disposable profile. The prior
  // real save must still load, and reissuing the same plan must reproduce it.
  assert.deepEqual(JSON.parse(await page.evaluate('localStorage.getItem("voidhold.orison.2.prev")')), start);
  await page.evaluate(`(() => {
    const checkpoint = JSON.parse(${saveExpr});
    delete checkpoint.battle.terrain;
    localStorage.setItem("voidhold.orison.2", JSON.stringify(checkpoint));
  })()`);
  await page.send("Page.reload", { ignoreCache: true });
  await page.waitFor('!!document.querySelector("[data-action=resume]")', "backup on interrupted write");
  await play("resume");
  await play("deploy-plan", "left");
  assert.deepEqual(JSON.parse(await read()), placed, "recovered battle and replay after redeployment");
  await play("start");
  await play("order", "mark");
  await page.waitFor('!!document.querySelector("[data-action=approach]")', "live campaign orders");
  const checkpoint = await read();
  assert.equal(JSON.parse(checkpoint).battle.units[0].order, "mark");
  await play("approach", "1");
  await play("compare");
  assert.match(await page.evaluate('document.querySelector(".live-odds").textContent'), /Planned move/);
  await click(page, 'dialog [data-action="close"]');
  assert.equal(await read(), checkpoint, "draft and forecast must not commit");
  await page.send("Page.reload", { ignoreCache: true });
  await page.waitFor('!!document.querySelector("[data-action=resume]")', "resumable campaign");
  await play("resume");
  await page.waitFor('!!document.querySelector("#field")', "resumed field");
  assert.equal(await read(), checkpoint, "same confirmed orders after reload");
  // Issue no command by inspection; then delegate one real formation. Keeping
  // the others on Manual must stop the line, not hand away the entire battle.
  const phase = JSON.parse(checkpoint).battle;
  assert.ok(await page.evaluate('!!document.querySelector("[data-action=field-orders]")'), "formation command table missing");
  // A battle dialog pauses a transmission. Escape must reclaim the line,
  // not re-arm the pending shot when the browser dismisses the dialog.
  await play("field-orders");
  await play("front-preset", "hold");
  await play("review-front");
  await play("send-front");
  await play("history");
  assert.ok(await page.evaluate('!!document.querySelector("dialog[open] .ledger")'));
  for (const type of ["keyDown", "keyUp"]) {
    await page.send("Input.dispatchKeyEvent", {type, key:"Escape", code:"Escape", windowsVirtualKeyCode:27});
  }
  await page.waitFor('!document.querySelector("dialog[open]")', "closed dice log");
  assert.ok(await page.evaluate('!!document.querySelector("[data-action=field-orders]")'), "Escape must stop the transmission");
  assert.equal(await read(), checkpoint, "no orders while inspecting or cancelling");
  await play("field-orders");
  await play("front-preset", "hold");
  const friends = phase.units.filter((u) => u.side === 0 && u.hp > 0 && !u.done);
  for (const u of friends.slice(1)) await play("front-goal", `${u.id}:direct`);
  assert.equal(await page.evaluate('document.querySelector(".front-send .primary").innerText'), "Review 1 order");
  await play("review-front");
  assert.equal(await page.evaluate('document.querySelectorAll(".dispatch-row").length'), friends.length);
  assert.equal(await page.evaluate('document.querySelector(".front-send .primary").innerText'), "Send 1 order");
  assert.equal(await read(), checkpoint, "assignments are noncommitting");
  await play("send-front");
  await page.waitFor(`JSON.parse(${saveExpr}).battle.rev > ${phase.rev} && !!document.querySelector("[data-action=field-orders]")`, "return to manual control");
  const after = JSON.parse(await read()).battle;
  const sent = after.tape.commands.slice(phase.rev).filter((entry) => entry.side === 0);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].action.unit, friends[0].id);
  assert.equal(sent[0].action.type, "act");
  assert.equal(sent[0].action.p, undefined, "hold must not move");
  assert.equal(after.cp[0], phase.cp[0]);
  assert.equal(after.support, phase.support);
  assert.equal(after.turn, phase.turn);
}

async function warfront(page) {
  const play = gameControls(page);
  const archive = 'localStorage.getItem("voidhold.saltwake.1")';
  const story = await page.evaluate(saveExpr);
  await play("menu");
  await play("home");
  await play("warfront");
  assert.equal(await page.evaluate('document.querySelectorAll(".landmark").length'), 3);
  // Seed 301 starts with a raid on the bridge. Inspecting either opening
  // must not consume the turn or replace a campaign.
  assert.equal(await page.evaluate('document.querySelector(".landmark:has(.raid-mark)").dataset.value'), "1");
  await play("war-choose", "1");
  await play("war-station", "screen");
  await play("war-review");
  assert.match(await page.evaluate('document.querySelector(".dispatch51").textContent'), /Raid blocked/);
  assert.equal(await page.evaluate(archive), null);
  await play("war-edit");
  await play("war-choose", "2");
  await play("war-plan", "centre");
  await play("war-station", "screen");
  await play("war-review");
  assert.equal(await page.evaluate(archive), null, "preview only");
  await play("war-commit");
  const stamp = await page.evaluate(archive);
  const {orders, format} = JSON.parse(stamp);
  assert.equal(format, 2);
  assert.equal(orders.length, 1);
  assert.equal(orders[0].station, 2);
  assert.equal(orders[0].sortie, "screen");
  assert.equal(orders[0].plans[2], "centre");
  await play("war-film");
  await page.waitFor('Number(document.querySelector("#seek")?.max) > 2', "front replay");
  await play("rewind");
  await play("last-frame");
  await click(page, 'dialog [data-action="close"]');
  await page.send("Page.reload", {ignoreCache:true});
  await page.waitFor('!!document.querySelector("[data-action=warfront]")', "Warfront menu");
  await play("warfront");
  await page.waitFor(`!!document.querySelector('.salt[data-turn="2"]')`, "restored operation");
  assert.equal(await page.evaluate(archive), stamp, "resume the resolved turn");
  assert.equal(await page.evaluate(saveExpr), story, "the original campaign must be untouched");
  // An untouched First light route exercises a kill, retargeted guns,
  // skipped initiative and an opening which ends before the first order.
  await play("war-muster");
  await play("war-scenario", "0");
  await play("confirm");
  for (let t = 1; t <= 5; t++) {
    const before = await page.evaluate(archive);
    if (t === 3 || t === 5) {
      await play("war-choose", "2");
      const label = t === 3 ? "You first" : "Barrage ends front";
      assert.ok((await page.evaluate('document.querySelector(".salvo-key").innerText')).includes(label));
      assert.ok((await page.evaluate('document.querySelectorAll(".landmark")[2].getAttribute("aria-label")')).includes(label));
    }
    await play("war-review");
    const lines = await page.evaluate('Array.from(document.querySelectorAll(".dispatch51 section"), s => s.innerText)');
    assert.equal(lines.length, 3);
    if (t === 1) {
      assert.match(lines[1], /Strike: enemy Renders\s*−4/);
      assert.match(lines[1], /Raid: your Breacher\s*−2/);
    }
    if (t === 3) {
      assert.match(lines[1], /Strike: enemy Renders\s*−1/);
      assert.match(lines[1], /Rime Pass guns: enemy Scythe Runners\s*−2/);
      assert.match(lines[1], /Cinderworks guns: enemy Scythe Runners\s*−2/);
      assert.match(lines[2], /You first/);
      assert.doesNotMatch(lines[2], /Enemy first/);
    }
    if (t === 5) {
      assert.match(lines[2], /Barrage ends front/);
      assert.doesNotMatch(lines[2], / first/);
    }
    assert.equal(await page.evaluate(archive), before);
    await play("war-commit");
    assert.equal(JSON.parse(await page.evaluate(archive)).orders.length, t);
  }
  assert.equal(JSON.parse(await page.evaluate(archive)).stamp[2][5].reason, "Barrage");
  // Rehearse the other wing order at the bridge. A different result and
  // a watchable trial film must not change either real save.
  const signed = await page.evaluate(archive);
  await play("war-study");
  await click(page, '.second [data-study="wing"][data-n="1"][data-choice="screen"]');
  const scores = await page.evaluate('document.querySelector(".alt-score").innerText');
  assert.match(scores, /Victory 2–1/i);
  assert.match(scores, /Victory 3–0/i);
  await click(page, '.alt-result [data-study="film"][data-n="1"]');
  await page.waitFor('Number(document.querySelector("#seek")?.max) > 2', "trial replay");
  assert.match(await page.evaluate('document.getElementById("trial-title").textContent'), /Trial/);
  await play("rewind");
  assert.equal(await page.evaluate('document.getElementById("seek").value'), "0");
  await play("last-frame");
  assert.ok(await page.evaluate('document.getElementById("seek").matches(":enabled") && '
    + 'document.getElementById("seek").value === document.getElementById("seek").max'));
  await click(page, 'button[aria-label="Return to comparison"]');
  await page.waitFor('!document.getElementById("trial-title")', "return to comparison");
  await click(page, '.alt-result [data-action="close"]');
  assert.equal(await page.evaluate(archive), signed, "keep the real ending");
  // Same scenario, stronger raids only if requested. A screen still works.
  await play("war-muster");
  await page.evaluate('document.getElementById("salt-rule").value = "counterfire"');
  await play("war-scenario", "0");
  assert.equal(await page.evaluate(archive), signed, "confirmation still pending");
  await play("confirm");
  assert.equal(await page.evaluate('document.querySelector(".raid-mark").textContent'), "Raid 4");
  await play("war-review");
  assert.match(await page.evaluate('document.querySelector(".dispatch51").textContent'), /Raid: your Breacher\s*−4/);
  await play("war-edit");
  await play("war-station", "screen");
  await play("war-review");
  assert.match(await page.evaluate('document.querySelector(".dispatch51").textContent'), /Raid blocked/);
  await play("war-commit");
  assert.equal(JSON.parse(await page.evaluate(archive)).counterfire, true);
  await reliefWing(page, archive);
  assert.equal(await page.evaluate(saveExpr), story, "crossing exercises must leave the convoy intact");
}

// Exercise the current standalone file in both delivery modes. Never create
// checkpoints from a fixture or invoke game internals through the browser.
async function reliefWing(page, archive) {
  const play = gameControls(page);
  const snapshot = () => page.evaluate(archive);
  const text = (selector) => page.evaluate(`document.querySelector('${selector}').innerText`);
  const close = () => click(page, '#modal > .spread [data-action="close"]');
  const resume = async () => {
    const before = await snapshot();
    await page.send("Page.reload", {ignoreCache: true});
    await page.waitFor('!!document.querySelector("[data-action=warfront]")', "return to game");
    await play("warfront");
    assert.equal(await snapshot(), before, "reload must reproduce the checkpoint");
  };
  const commit = async (turns) => {
    for (let i = 0; i < turns; i++) {
      await play("war-review");
      await play("war-commit");
    }
  };
  await play("war-muster");
  await play("war-scenario", "0");
  await play("confirm");
  const fresh = await snapshot();
  await play("war-choose", "2");
  await play("war-plan", "hold");
  await play("war-choose", "1");
  await play("war-review");
  assert.equal(await page.evaluate('!!document.querySelector("[data-action=war-wing]")'), true, "air wing is reachable");
  await play("war-wing");
  assert.match(await text(".air-desk"), /Block 4 W/);
  await click(page, '[data-flight="1:screen"] .air-print');
  assert.equal(await page.evaluate('document.querySelector(".guide-folio").dataset.current'), "sl_breacher");
  assert.equal(await page.evaluate('!!document.querySelector("[data-guide=motion]")'), true);
  await click(page, '#guide [data-guide="close"]');
  // Make a real change, then reverse it. A no-op flight handler must fail
  // even when the final order matches the suggested sortie.
  await play("war-flight", "1:screen");
  const screened = await text(".dispatch51");
  assert.match(screened, /Raid blocked/i);
  assert.match(screened, /Hold & fire/i);
  assert.equal(await snapshot(), fresh, "screen remains a draft");
  await play("war-wing");
  await play("war-flight", "1:strike");
  assert.match(await text(".dispatch51"), /Raid: your Breacher\s*−4/i);
  assert.equal(await snapshot(), fresh, "a preview is not a turn");
  await play("war-commit");
  const sent = JSON.parse(await snapshot()).orders;
  assert.equal(sent.length, 1);
  assert.deepEqual([sent[0].station, sent[0].sortie, sent[0].plans[2]], [1, "strike", "hold"]);
  await resume();
  await play("war-film");
  await page.waitFor('Number(document.querySelector("#seek")?.max) > 2', "opening replay");
  await play("rewind");
  await play("next-frame");
  await play("next-frame");
  assert.match(await text("#playback-info"), /Raid → your Breacher · 4 W/);
  await close();

  await play("war-muster");
  await page.evaluate('document.getElementById("salt-flank").value = "works"');
  await click(page, '.salt-custom summary');
  await play("war-relief");
  await play("war-swap");
  assert.equal(await page.evaluate('document.querySelector(".wing-pair .unit-paint").dataset.print'), "dc_cabal_lord");
  await play("war-swap");
  await play("war-change");
  await play("confirm");
  await commit(1);
  await resume();
  assert.equal(await page.evaluate('document.querySelector(".landmark.flying").dataset.value'), "2");
  await commit(4);
  const saved = await snapshot();
  assert.deepEqual(JSON.parse(saved).orders.map((o) => o.station), [1, 2, 1, 0, 1]);
  await play("war-study");
  await click(page, '[data-study="turn"][data-n="2"]');
  await click(page, '[data-study="wing"][data-n="0"][data-choice="strike"]');
  assert.match(await text(".alt-score"), /Victory 2–1.*Defeat 1–2/is);
  assert.match(await text(".alt-changed"), /Cinderworks/);
  await close();
  assert.equal(await snapshot(), saved);

  for (const [seed, turns] of [[293, 4], [301, 5]]) {
    await play("war-muster");
    await click(page, '.salt-custom summary');
    await page.evaluate(`(() => {
      document.getElementById("salt-our").value = "XB";
      document.getElementById("salt-their").value = "SL";
      document.getElementById("salt-seed").value = "${seed}";
      document.getElementById("salt-flank").value = "pass";
    })()`);
    await play("war-change");
    await play("confirm");
    await commit(turns);
    const record = await snapshot();
    await play("war-study");
    if (seed === 293) {
      await click(page, '[data-study="wing"][data-n="0"][data-choice="strike"]');
      assert.match(await text(".alt-result .alt-method"), /T2: wing rested.*T5: extra turn/s);
    } else {
      await click(page, '[data-study="plan"][data-n="1"][data-choice="hold"]');
      assert.match(await text(".alt-result .alt-method"), /Trial ended on turn 4/);
    }
    await close();
    assert.equal(await snapshot(), record, "rehearsal is read-only");
  }
}

// The Pyre Tank and its friendly screen leave a very narrow approach beside a
// bunker. The path must work in a real campaign without spending on preview.
async function beaconApproach(page, mode) {
  const play = gameControls(page);
  const read = () => page.evaluate(saveExpr);
  const war = 'localStorage.getItem("voidhold.saltwake.1")';
  const crossing = await page.evaluate(war);
  await play("home");
  await play("new");
  await play("faction", "CR");
  await page.evaluate(`(() => { const seed = document.querySelector("#seed"); seed.value = "10"; seed.dispatchEvent(new Event("input", {bubbles: true})); })()`);
  await play("launch");
  await play("confirm"); // Replace the disposable convoy, not the separate Warfront save.
  await play("tab", "yard");
  await play("install", "thruster");
  await play("tab", "map");
  await play("jump");
  await play("confirm");
  await play("choice", "0");
  await play("jump");
  await play("confirm");
  await play("deploy-plan", "left");
  await play("start");
  await play("order", "mark");
  await page.waitFor('!!document.querySelector("[data-action=approach]")', "Floodplain activation");
  const prior = await read();
  const {battle} = JSON.parse(prior);
  assert.equal(battle.biome, "moss");
  const tank = battle.units.find(u => u.key === "cr_pyre_tank" && !u.side);
  assert.deepEqual([tank.x, tank.y], [28, 105]);
  if (mode === "field") {
    await play("field-orders");
    for (const u of battle.units.filter(u => !u.side && u.hp > 0 && !u.done)) {
      await play("front-goal", `${u.id}:${u.id === tank.id ? "A" : "direct"}`);
    }
    const cost = /Move 9″ · costs 9\.3″/;
    const assignment = `[data-action="front-goal"][data-value="${tank.id}:A"][aria-pressed="true"]`;
    assert.match(await page.evaluate(`document.querySelector('${assignment}').closest('.front-row').innerText`), cost, "tank assignment");
    assert.equal(await read(), prior, "assignment must not spend the activation");
    await play("review-front");
    const sent = await page.evaluate('Array.from(document.querySelectorAll(".dispatch-row:not(.personal)"), row => row.innerText)');
    assert.equal(sent.length, 1);
    assert.match(sent[0], /Beacon A/);
    assert.match(sent[0], cost, "tank review");
    assert.equal(await read(), prior, "review must not spend the activation");
    await play("send-front");
    await page.waitFor(`JSON.parse(${saveExpr}).battle.rev > ${battle.rev} && !!document.querySelector("[data-action=field-orders]")`, "tank returns control");
  } else {
    await play("unit", String(tank.id));
    await play("approach", "0");
    assert.match(await page.evaluate('document.querySelector(".cmd").textContent'), /Move only/, "draft a legal approach beside the bunker");
    assert.equal(await read(), prior, "approach must not spend the activation");
    await play("commit");
  }
  const next = JSON.parse(await read()).battle;
  const actions = next.tape.commands.slice(battle.rev).filter(c => !c.side).map(c => c.action);
  assert.equal(actions.length, 1, "only the tank should act");
  assert.equal(actions[0].unit, tank.id);
  assert.deepEqual(actions[0].p, { x: 118, y: 105 });
  assert.equal(next.units[tank.id].y, 105);
  assert.ok(next.units[tank.id].x > 100 && next.units[tank.id].done);
  assert.equal(await page.evaluate(war), crossing);
}

// Reuse the same disposable browser for the game's public route and saved file.
async function voidhold(page, address) {
  const web = new URL("/voidhold/", address).href;
  const file = pathToFileURL(path.join(site, "voidhold", "index.html")).href;
  for (const url of [web, file]) {
    await page.send("Page.navigate", { url: "about:blank" });
    await page.waitFor('location.href === "about:blank"', "blank page");
    page.requests.length = 0;
    await page.send("Page.navigate", { url });
    await page.waitFor('!!document.querySelector(".launch-title")', "VOIDHOLD title");
    await skirmish(page);
    await campaign(page);
    await warfront(page);
    await beaconApproach(page, "field");
    await gameControls(page)("menu");
    await beaconApproach(page, "manual");
    assert.deepEqual(page.requests.filter((u) => u !== url && !u.startsWith("data:")), [], "unexpected game requests");
  }
}

async function main() {
  const profile = mkdtempSync(path.join(tmpdir(), "slate-lens-"));
  const failures = [];
  let server, chrome, socket, page;
  try {
    server = await deadline(serve(), 10000, "site startup");
    const address = `http://127.0.0.1:${server.address().port}/lens/index.html`;
    chrome = launch(profile);
    const url = await deadline(chrome.listening, 20000, "Chrome startup");
    socket = new WebSocket(url);
    page = await connect(socket);
    for (const test of [offlineStartup, lazyCheckpoints, operands, tokenizerNewlines, voidhold]) {
      page.exceptions.length = 0;
      try {
        await test(page, address);
        assert.deepEqual(page.exceptions, [], "uncaught page errors");
        console.log("pass", test.name);
      } catch (error) {
        failures.push(test.name);
        console.error("FAIL", test.name, "-", error.message);
      }
    }
  } finally {
    const term = setTimeout(() => chrome?.child.kill("SIGTERM"), 4000);
    const kill = setTimeout(() => chrome?.child.kill("SIGKILL"), 8000);
    try {
      if (page) page.close();
      else chrome?.child.kill();
      if (chrome) await deadline(chrome.closed, 12000, "Chrome shutdown");
    } finally {
      clearTimeout(term);
      clearTimeout(kill);
      socket?.close();
      server?.close();
      server?.closeAllConnections();
      rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    }
  }
  if (failures.length) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
