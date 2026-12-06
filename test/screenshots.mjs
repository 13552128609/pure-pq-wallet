// Visual check: renders the popup (setup, accounts, settings) and the
// confirmation window (connect, transaction) to PNGs in $SHOTS_DIR.
//   PQ_RPC=... SHOTS_DIR=test/.work/shots node test/screenshots.mjs
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { launchChrome, openPage } from "./cdp.mjs";
import { serveDapp } from "./serve.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = process.env.SHOTS_DIR ?? join(ROOT, "test/.work/shots");
const RPC = process.env.PQ_RPC ?? "http://127.0.0.1:18660";
const PORT = 18662;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
mkdirSync(OUT, { recursive: true });

const server = await serveDapp({ root: ROOT, ethersFile: join(ROOT, "../pure-pq-chain/sdk/js/node_modules/ethers/dist/ethers.js"), port: PORT });
const chrome = await launchChrome();
async function shot(sessionId, name, width = 360, height = 640, dark = false) {
  await chrome.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false }, sessionId);
  await chrome.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: dark ? "dark" : "light" }] }, sessionId);
  await sleep(300);
  const { data } = await chrome.send("Page.captureScreenshot", { format: "png" }, sessionId);
  writeFileSync(join(OUT, name + ".png"), Buffer.from(data, "base64"));
  console.log("wrote", name);
}
try {
  const { id } = await chrome.send("Extensions.loadUnpacked", { path: process.env.PQ_EXT_DIR ?? join(ROOT, "extension") });
  await sleep(500);
  const p = await openPage(chrome, `chrome-extension://${id}/popup.html`);
  const call = async (type, params = {}) => {
    const r = await p.evaluate(`chrome.runtime.sendMessage(${JSON.stringify({ target: "background", type, params })})`);
    if (r?.error) throw new Error(r.error);
    return r.ok;
  };
  await p.evaluate("document.getElementById('btn-gen').click(); new Promise(r => setTimeout(r, 800))");
  await shot(p.sessionId, "1-setup-new");
  await shot(p.sessionId, "1-setup-new-dark", 360, 640, true);
  await call("createVault", { mnemonic: "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about", password: "correct horse battery staple" });
  await call("addNetwork", { rpcUrl: RPC, name: "devnet" });
  const first = (await call("getState")).accounts[0].address;
  await call("addAccount");
  await call("selectAccount", { address: first });
  await p.evaluate("location.reload()").catch(() => {});
  await sleep(2000);
  await shot(p.sessionId, "2-accounts");
  await p.evaluate("(document.querySelector('[data-tab=settings]').click(), 1)");
  await shot(p.sessionId, "3-settings", 360, 900);

  const d = await openPage(chrome, `http://127.0.0.1:${PORT}/`);
  await d.evaluate("(window.pc = app.connect(), 1)");
  let t;
  for (let i = 0; i < 100 && !t; i++) { t = (await chrome.send("Target.getTargets")).targetInfos.find((x) => x.url.includes("confirm.html")); await sleep(100); }
  const { sessionId: cs } = await chrome.send("Target.attachToTarget", { targetId: t.targetId, flatten: true });
  await sleep(1200);
  await shot(cs, "4-confirm-connect", 420, 560);
  await chrome.send("Runtime.evaluate", { expression: "document.getElementById('btn-approve').click()" }, cs);
  await d.evaluate("window.pc");
  await d.evaluate("(window.ps = app.send('0x000000000000000000000000000000000000bEEF', '0.25'), 1)");
  let t2;
  for (let i = 0; i < 100 && !t2; i++) { t2 = (await chrome.send("Target.getTargets")).targetInfos.find((x) => x.url.includes("confirm.html") && x.targetId !== t.targetId); await sleep(100); }
  const { sessionId: cs2 } = await chrome.send("Target.attachToTarget", { targetId: t2.targetId, flatten: true });
  await sleep(1200);
  await shot(cs2, "5-confirm-tx-signing", 420, 680);
  await sleep(5000);
  await shot(cs2, "6-confirm-tx-ready", 420, 680, true);
  await chrome.send("Runtime.evaluate", { expression: "document.getElementById('btn-reject').click()" }, cs2);
} finally {
  await chrome.close();
  server.close();
}
