// One small interface over two automation protocols, so the same end-to-end
// tests run in Chrome (CDP over a pipe) and Firefox (WebDriver via geckodriver).
//
//   const b = await launchBrowser("chrome" | "firefox");
//   const base = await b.loadExtension(dir);        // "chrome-extension://id/" | "moz-extension://uuid/"
//   const page = await b.openPage(base + "popup.html");
//   await page.evaluate("1 + 1");                    // awaits promises, returns JSON values
//   const w = await b.waitForPage("/confirm.html");  // a window the extension opened
//   await b.closePage(w);  await b.close();
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { launchChrome } from "./cdp.mjs";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function launchBrowser(kind = process.env.BROWSER ?? "chrome", opts = {}) {
  return kind === "firefox" ? launchFirefox(opts) : launchChromeDriver(opts);
}

// ------------------------------------------------------------------ Chrome --

async function launchChromeDriver({ headless = process.env.HEADFUL !== "1" } = {}) {
  const c = await launchChrome({ headless });
  const seen = new Set();
  async function attach(targetId) {
    const { sessionId } = await c.send("Target.attachToTarget", { targetId, flatten: true });
    await c.send("Runtime.enable", {}, sessionId);
    const evaluate = async (expression) => {
      const r = await c.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }, sessionId);
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
      return r.result.value;
    };
    // click(selector): a click with user activation, like a real user's
    // (needed for APIs such as the clipboard). evaluate() clicks have none.
    const click = async (selector) => {
      const r = await c.send("Runtime.evaluate", { expression: `(document.querySelector(${JSON.stringify(selector)}).click(), 1)`, userGesture: true, returnByValue: true }, sessionId);
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    };
    // setFile(selector, path): choose a file in an <input type=file>.
    const setFile = async (selector, path) => {
      const { root } = await c.send("DOM.getDocument", {}, sessionId);
      const { nodeId } = await c.send("DOM.querySelector", { nodeId: root.nodeId, selector }, sessionId);
      await c.send("DOM.setFileInputFiles", { nodeId, files: [path] }, sessionId);
    };
    return { id: targetId, sessionId, evaluate, click, setFile };
  }
  // A new target starts as about:blank, which is already "complete": wait for
  // the requested URL to be the one that finished loading.
  async function waitLoaded(p, url = null) {
    for (let i = 0; i < 150; i++) {
      try {
        const st = await p.evaluate("[document.readyState, location.href]");
        if (st[0] === "complete" && (!url || url === "about:blank" || st[1] !== "about:blank")) return p;
      } catch { /* navigating */ }
      await sleep(100);
    }
    return p;
  }
  return {
    kind: "chrome",
    product: c.version.product,
    profileDir: c.profile,
    cdp: c,
    async loadExtension(path) {
      const { id } = await c.send("Extensions.loadUnpacked", { path });
      await sleep(500);
      return `chrome-extension://${id}/`;
    },
    async openPage(url) {
      const { targetId } = await c.send("Target.createTarget", { url });
      seen.add(targetId);
      return waitLoaded(await attach(targetId), url);
    },
    async waitForPage(urlPart, timeoutMs = 20000) {
      for (let t = 0; t < timeoutMs; t += 100) {
        const { targetInfos } = await c.send("Target.getTargets");
        const hit = targetInfos.find((x) => x.url.includes(urlPart) && !seen.has(x.targetId));
        if (hit) { seen.add(hit.targetId); return waitLoaded(await attach(hit.targetId)); }
        await sleep(100);
      }
      throw new Error(`no page matching ${urlPart}`);
    },
    async closePage(p) { await c.send("Target.closeTarget", { targetId: p.id }); },
    close: () => c.close(),
  };
}

// ----------------------------------------------------------------- Firefox --

const GECKO_ID = "pqwallet@wanchain.org"; // manifest browser_specific_settings.gecko.id

async function launchFirefox({ headless = process.env.HEADFUL !== "1", port = Number(process.env.GECKODRIVER_PORT ?? 4445) } = {}) {
  const uuid = randomUUID();
  const base = `http://127.0.0.1:${port}`;
  let log = "";
  // Reuse a geckodriver already listening on the port (it serves one session at
  // a time). --allow-system-access lets the test open moz-extension:// pages
  // from the chrome context. The snap-confined geckodriver cannot be signalled from here, so a
  // started one is left running for the next test run instead of being killed.
  const alive = await fetch(base + "/status").then((r) => r.ok, () => false);
  if (!alive) {
    const gd = spawn(process.env.GECKODRIVER ?? "geckodriver", ["--port", String(port), "--allow-system-access"], { stdio: "ignore", detached: true });
    gd.unref();
  }
  async function wd(method, path, body) {
    const res = await fetch(base + path, { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
    const j = await res.json();
    if (j.value?.error) throw new Error(`${j.value.error}: ${j.value.message}`);
    return j.value;
  }
  for (let i = 0; i < 100; i++) {
    try { await wd("GET", "/status"); break; } catch { await sleep(100); }
  }
  const caps = await wd("POST", "/session", { capabilities: { alwaysMatch: {
    browserName: "firefox",
    "moz:firefoxOptions": {
      args: headless ? ["-headless"] : [],
      prefs: {
        // Fixed internal UUID so the test knows the moz-extension:// origin.
        "extensions.webextensions.uuids": JSON.stringify({ [GECKO_ID]: uuid }),
        "ui.prefersReducedMotion": 1,
        // The UI follows the browser language; the checks read Chinese text.
        "intl.accept_languages": process.env.FIREFOX_LANG ?? "zh-CN",
        "intl.locale.requested": process.env.FIREFOX_LANG ?? "zh-CN",
      },
    },
  } } }).catch((e) => { throw new Error(e.message + "\n" + log.slice(-2000)); });
  const sid = caps.sessionId;
  const S = (p) => `/session/${sid}${p}`;
  let current = await wd("GET", S("/window"));
  const known = new Set([current]);
  async function use(handle) { if (handle !== current) { await wd("POST", S("/window"), { handle }); current = handle; } }

  // Serialize all WebDriver commands: one session, one current window.
  let chain = Promise.resolve();
  const serial = (fn) => { const r = chain.then(fn); chain = r.catch(() => {}); return r; };

  function pageFor(handle) {
    const evaluate = (expression) => serial(async () => {
      await use(handle);
      const script = `const done = arguments[arguments.length - 1];
        Promise.resolve().then(() => (${expression}))
          .then((v) => done({ ok: v === undefined ? null : v }), (e) => done({ err: String((e && e.stack) || e) }));`;
      const r = await wd("POST", S("/execute/async"), { script, args: [] });
      if (r && "err" in r) throw new Error(r.err);
      return r?.ok;
    });
    // click(selector): a WebDriver element click is real input, so the page
    // gets user activation (needed for APIs such as the clipboard).
    const click = (selector) => serial(async () => {
      await use(handle);
      const el = await wd("POST", S("/element"), { using: "css selector", value: selector });
      await wd("POST", S(`/element/${Object.values(el)[0]}/click`), {});
    });
    const setFile = (selector, path) => serial(async () => {
      await use(handle);
      const el = await wd("POST", S("/element"), { using: "css selector", value: selector });
      await wd("POST", S(`/element/${Object.values(el)[0]}/value`), { text: path });
    });
    return { id: handle, evaluate, click, setFile };
  }
  // New tabs start as about:blank (already "complete"): wait for the real page.
  async function waitLoaded(p, url = null) {
    for (let i = 0; i < 150; i++) {
      try {
        const st = await p.evaluate("[document.readyState, location.href]");
        if (st[0] === "complete" && (!url || st[1] !== "about:blank")) return p;
      } catch { /* loading */ }
      await sleep(100);
    }
    return p;
  }
  await wd("POST", S("/timeouts"), { script: 120000 });

  return {
    kind: "firefox",
    product: `Firefox/${caps.capabilities.browserVersion}`,
    async loadExtension(path) {
      await wd("POST", S("/moz/addon/install"), { path, temporary: true });
      await sleep(1000);
      return `moz-extension://${uuid}/`;
    },
    openPage: (url) => serial(async () => {
      if (url.startsWith("moz-extension://")) {
        // WebDriver may not navigate content to extension pages; open the tab
        // from the privileged chrome context instead.
        const before = new Set(await wd("GET", S("/window/handles")));
        await wd("POST", S("/moz/context"), { context: "chrome" });
        await wd("POST", S("/execute/sync"), { args: [url], script: `
          const win = Services.wm.getMostRecentWindow("navigator:browser");
          const tab = win.gBrowser.addTab(arguments[0], { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
          win.gBrowser.selectedTab = tab;` });
        await wd("POST", S("/moz/context"), { context: "content" });
        for (let i = 0; i < 100; i++) {
          const h = (await wd("GET", S("/window/handles"))).find((x) => !before.has(x));
          if (h) { known.add(h); await use(h); return h; }
          await sleep(100);
        }
        throw new Error("extension tab did not open");
      }
      const { handle } = await wd("POST", S("/window/new"), { type: "tab" });
      known.add(handle);
      await use(handle);
      await wd("POST", S("/url"), { url });
      return handle;
    }).then((h) => waitLoaded(pageFor(h), url)),
    async waitForPage(urlPart, timeoutMs = 20000) {
      for (let t = 0; t < timeoutMs; t += 150) {
        const found = await serial(async () => {
          const handles = await wd("GET", S("/window/handles"));
          for (const h of handles) {
            if (known.has(h)) continue;
            await use(h);
            const url = await wd("GET", S("/url"));
            if (url.includes(urlPart)) { known.add(h); return h; }
          }
          return null;
        });
        if (found) return waitLoaded(pageFor(found));
        await sleep(150);
      }
      throw new Error(`no page matching ${urlPart}`);
    },
    closePage: (p) => serial(async () => {
      await use(p.id);
      await wd("DELETE", S("/window"));
      const handles = await wd("GET", S("/window/handles"));
      current = null;
      if (handles.length) await use(handles[0]);
    }),
    async close() {
      try { await wd("DELETE", S("")); } catch { /* gone */ }
    },
  };
}
