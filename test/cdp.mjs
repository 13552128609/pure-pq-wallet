// Minimal Chrome DevTools Protocol client over --remote-debugging-pipe.
// Branded Chrome 137+ ignores --load-extension; with a debugging pipe and
// --enable-unsafe-extension-debugging an unpacked extension can be loaded
// through Extensions.loadUnpacked instead.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export async function launchChrome({ executable = process.env.CHROME ?? "google-chrome", headless = true, lang = process.env.CHROME_LANG ?? "zh-CN" } = {}) {
  const profile = mkdtempSync(join(tmpdir(), "pqwallet-chrome-"));
  const args = [
    "--remote-debugging-pipe",
    "--enable-unsafe-extension-debugging",
    `--user-data-dir=${profile}`,
    "--no-first-run", "--no-default-browser-check", "--disable-sync",
    "--disable-features=Translate,MediaRouter",
    ...(headless ? ["--headless=new"] : []),
    ...(lang ? [`--lang=${lang}`] : []),
    "about:blank",
  ];
  // Headless Chrome ignores --lang for navigator.language on Linux; LANGUAGE sets it.
  const env = lang ? { ...process.env, LANGUAGE: lang.replace("-", "_") } : process.env;
  const proc = spawn(executable, args, { env, stdio: ["ignore", "ignore", "pipe", "pipe", "pipe"] });
  let stderr = "";
  proc.stderr.on("data", (d) => { stderr += d; });
  const out = proc.stdio[3];
  const inp = proc.stdio[4];

  let id = 0;
  const waiting = new Map();
  const listeners = [];
  let buf = "";
  inp.on("data", (chunk) => {
    buf += chunk.toString("utf8");
    let i;
    while ((i = buf.indexOf("\0")) >= 0) {
      const msg = JSON.parse(buf.slice(0, i));
      buf = buf.slice(i + 1);
      if (msg.id && waiting.has(msg.id)) {
        const { resolve, reject } = waiting.get(msg.id);
        waiting.delete(msg.id);
        msg.error ? reject(new Error(`${msg.error.message} (${msg.error.code})`)) : resolve(msg.result);
      } else if (msg.method) {
        for (const l of listeners) l(msg);
      }
    }
  });

  function send(method, params = {}, sessionId) {
    const msg = { id: ++id, method, params };
    if (sessionId) msg.sessionId = sessionId;
    out.write(JSON.stringify(msg) + "\0");
    return new Promise((resolve, reject) => waiting.set(msg.id, { resolve, reject }));
  }

  const version = await Promise.race([
    send("Browser.getVersion"),
    new Promise((_, rej) => setTimeout(() => rej(new Error("chrome did not start: " + stderr.slice(-2000))), 20000)),
  ]);

  return {
    version,
    profile,
    send,
    on(fn) { listeners.push(fn); },
    async close() {
      try { await send("Browser.close"); } catch { /* already gone */ }
      await new Promise((r) => { proc.exitCode !== null ? r() : proc.on("exit", r); setTimeout(r, 5000); });
      rmSync(profile, { recursive: true, force: true });
    },
  };
}

// Open url in a new tab and return an evaluate(expr) helper bound to it.
export async function openPage(chrome, url) {
  const { targetId } = await chrome.send("Target.createTarget", { url });
  const { sessionId } = await chrome.send("Target.attachToTarget", { targetId, flatten: true });
  await chrome.send("Runtime.enable", {}, sessionId);
  async function evaluate(expression) {
    const r = await chrome.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }, sessionId);
    if (r.exceptionDetails) {
      throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    }
    return r.result.value;
  }
  // wait until the document has loaded
  for (let i = 0; i < 100; i++) {
    try { if (await evaluate("document.readyState") === "complete") break; } catch { /* navigating */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  return { targetId, sessionId, evaluate };
}
