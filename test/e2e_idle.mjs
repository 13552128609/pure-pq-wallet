import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { launchBrowser } from "./browser.mjs";
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
let fails = 0;
const check = (n, ok, d = "") => { console.log(`${ok ? "PASS" : "FAIL"}: ${n}${d ? " (" + d + ")" : ""}`); if (!ok) fails++; };
// The wallet must stay unlocked while idle (until the 15-minute auto-lock):
// Chrome keeps the offscreen document, Firefox needs the keep-alive.
const b = await launchBrowser();
try {
  const base = await b.loadExtension(process.env.PQ_EXT_DIR ?? join(ROOT, "extension"));
  const p = await b.openPage(base + "popup.html");
  const call = (type, params = {}) => p.evaluate(`chrome.runtime.sendMessage(${JSON.stringify({ target: "background", type, params })})`);
  await call("createVault", { mnemonic: "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about", password: "correct horse battery staple", kdf: "light" });
  check("unlocked", (await call("getState")).ok.unlocked === true);
  // close the extension tab so nothing keeps the background busy
  await b.closePage(p);
  const q = await b.openPage("about:blank");
  await new Promise((r) => setTimeout(r, 75000));
  const p2 = await b.openPage(base + "popup.html");
  const call2 = (type, params = {}) => p2.evaluate(`chrome.runtime.sendMessage(${JSON.stringify({ target: "background", type, params })})`);
  check(`still unlocked after 75 s idle (${b.product})`, (await call2("getState")).ok.unlocked === true);
} catch (e) { check("unexpected error", false, e.message); } finally { await b.close(); }
process.exit(fails ? 1 : 0);
