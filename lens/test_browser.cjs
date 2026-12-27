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
  const found = names.find((n) => n && spawnSync(n, ["--version"]).status === 0);
  assert.ok(found, "No Chrome or Chromium found");
  return found;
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
  return new Promise((done) => server.listen(0, "127.0.0.1", () => done(server)));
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
  return new Promise((done, fail) => {
    let log = "";
    child.stderr.on("data", (chunk) => {
      log += chunk;
      const match = /DevTools listening on (ws:\S+)/.exec(log);
      if (match) done({ child, closed, url: match[1] });
    });
    child.on("exit", () => fail(Error("Chrome exited early:\n" + log)));
  });
}

async function connect(url) {
  const socket = new WebSocket(url);
  await new Promise((done, fail) => {
    socket.onopen = done;
    socket.onerror = () => fail(Error("DevTools connection failed"));
  });
  const pending = new Map(),
    requests = [],
    exceptions = [];
  let id = 0,
    session;
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    if (message.id) {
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
  const send = (method, params = {}) =>
    new Promise((done, fail) => {
      pending.set(++id, [done, fail]);
      socket.send(JSON.stringify({ id, method, params, sessionId: session }));
    });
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
    await click(page, '[data-action="skirmish"]');
    await click(page, '[data-action="compare"]');
    assert.equal(await page.evaluate('document.querySelectorAll(".file-hero .unit-paint").length'), 2);
    await click(page, 'dialog [data-action="close"]');
    await click(page, '[data-action="launch"]');
    await click(page, '[data-action="deploy-plan"][data-value="left"]');
    await click(page, '[data-action="start"]');
    await page.waitFor('!!document.querySelector("#field") && !!document.querySelector("[data-action=order]")', "first orders");
    assert.deepEqual(page.requests.filter((u) => u !== url && !u.startsWith("data:")), [], "unexpected game requests");
  }
}

async function main() {
  const profile = mkdtempSync(path.join(tmpdir(), "slate-lens-"));
  const server = await serve();
  const address = `http://127.0.0.1:${server.address().port}/lens/index.html`;
  const chrome = await launch(profile);
  const failures = [];
  let page;
  try {
    page = await connect(chrome.url);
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
    const fallback = setTimeout(() => chrome.child.kill(), 5000);
    try {
      if (page) page.close();
      else chrome.child.kill();
      await chrome.closed;
    } finally {
      clearTimeout(fallback);
      server.close();
      rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    }
  }
  if (failures.length) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
