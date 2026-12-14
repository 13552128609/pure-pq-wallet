// Screenshots for docs/使用手册.md. Drives the real (packaged) extension in
// Chrome against a running devnet, step by step as a user would.
//
//   PQ_RPC=... PQ_TOKEN=... PQ_VERIFIER=... PQ_SIGNER=... PQ_EXT_DIR=... node test/manual_shots.mjs
// Writes PNGs to docs/img/manual/.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { launchChrome, openPage } from "./cdp.mjs";
import { serveDapp } from "./serve.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = process.env.MANUAL_DIR ?? join(ROOT, "docs/img/manual");
// English UI when the browser language is English (CHROME_LANG=en-US).
const EN = /^en/i.test(process.env.CHROME_LANG ?? "");
const RPC = process.env.PQ_RPC ?? "http://127.0.0.1:18660";
const PORT = 18664;
const PASSWORD = "manual-demo-password";
const RECIPIENT = "0x000000000000000000000000000000000000bEEF";
const MNEMONIC = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const SIGNER_MNEMONIC = "legal winner thank year wave sausage worth useful legal winner thank yellow";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
mkdirSync(OUT, { recursive: true });

const server = await serveDapp({ root: ROOT, ethersFile: join(ROOT, "../pure-pq-chain/sdk/js/node_modules/ethers/dist/ethers.js"), port: PORT });
const chrome = await launchChrome();
const c = chrome;

async function shot(sessionId, name, width = 360, height = 600, { full = false } = {}) {
  await c.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 2, mobile: false }, sessionId);
  await c.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: process.env.MANUAL_SCHEME ?? "light" }] }, sessionId);
  await sleep(400);
  let opts = { format: "png" };
  if (full) {
    const m = await c.send("Page.getLayoutMetrics", {}, sessionId);
    opts = { ...opts, captureBeyondViewport: true, clip: { x: 0, y: 0, width, height: Math.ceil(m.cssContentSize.height), scale: 1 } };
  }
  const { data } = await c.send("Page.captureScreenshot", opts, sessionId);
  writeFileSync(join(OUT, name + ".png"), Buffer.from(data, "base64"));
  console.log("wrote", name);
}
const ev = (p) => (expr) => p.evaluate(expr);
async function waitFor(p, expr, ms = 20000) {
  for (let t = 0; t < ms; t += 150) { try { if (await p.evaluate(expr)) return true; } catch { /* loading */ } await sleep(150); }
  throw new Error("timeout waiting for " + expr);
}
async function nextWindow(urlPart, seen) {
  for (let i = 0; i < 200; i++) {
    const t = (await c.send("Target.getTargets")).targetInfos.find((x) => x.url.includes(urlPart) && !seen.has(x.targetId));
    if (t) {
      seen.add(t.targetId);
      const { sessionId } = await c.send("Target.attachToTarget", { targetId: t.targetId, flatten: true });
      await c.send("Runtime.enable", {}, sessionId);
      const evaluate = async (expression) => {
        const r = await c.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }, sessionId);
        if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
        return r.result.value;
      };
      return { targetId: t.targetId, sessionId, evaluate };
    }
    await sleep(100);
  }
  throw new Error("no window " + urlPart);
}
const seen = new Set();

try {
  const { id } = await c.send("Extensions.loadUnpacked", { path: process.env.PQ_EXT_DIR ?? join(ROOT, "extension") });
  await sleep(800);

  // 01: chrome://extensions with the extension loaded
  const ext = await openPage(c, "chrome://extensions/");
  await sleep(1500);
  await ext.evaluate(`(() => { const m = document.querySelector("extensions-manager"); const t = m?.shadowRoot?.querySelector("extensions-toolbar");
    const toggle = t?.shadowRoot?.querySelector("#devMode"); if (toggle && !toggle.checked) toggle.click(); return 1; })()`).catch(() => {});
  await sleep(800);
  await shot(ext.sessionId, "01-extensions-page", 1100, 620);

  // 02-04: create a wallet
  const p = await openPage(c, `chrome-extension://${id}/popup.html`);
  const e = ev(p);
  await shot(p.sessionId, "02-welcome");
  await e("(document.getElementById('btn-gen').click(), 1)");
  await waitFor(p, "document.querySelectorAll('#words li').length === 24");
  await shot(p.sessionId, "03-new-mnemonic", 360, 760);
  // Fill the check word and passwords the way a user would.
  await e(`(() => { const n = Number(document.getElementById('confirm-n').textContent);
    document.getElementById('confirm-word').value = document.querySelectorAll('#words li')[n - 1].textContent;
    document.getElementById('password').value = ${JSON.stringify(PASSWORD)}; document.getElementById('password2').value = ${JSON.stringify(PASSWORD)}; return 1; })()`);
  await e("(document.getElementById('confirm-label').scrollIntoView(), 1)");
  await shot(p.sessionId, "04-confirm-word-password", 360, 760);

  // The demo continues with the funded "abandon … about" wallet: restore it.
  await p.evaluate(`chrome.runtime.sendMessage({ target: "background", type: "resetWallet", params: { password: ${JSON.stringify(PASSWORD)} } }).catch(() => 0)`);
  await p.evaluate("location.reload()").catch(() => {});
  await sleep(1200);
  await e("(document.querySelector('[data-mode=restore]').click(), 1)");
  await e(`(document.getElementById('restore-mnemonic').value = ${JSON.stringify(MNEMONIC)}, document.getElementById('password').value = ${JSON.stringify(PASSWORD)}, document.getElementById('password2').value = ${JSON.stringify(PASSWORD)}, 1)`);
  await shot(p.sessionId, "05-restore", 360, 640);
  await e("(document.getElementById('btn-create').click(), 1)");
  await waitFor(p, "!document.getElementById('v-main').hidden");

  // 06-07: add the network
  await e("(document.querySelector('[data-tab=network]').click(), 1)");
  await e(`(document.getElementById('net-name').value = ${JSON.stringify(EN ? "PQ-Chain testnet" : "PQ-Chain 测试网")}, document.getElementById('net-rpc').value = ${JSON.stringify(RPC)}, 1)`);
  await shot(p.sessionId, "06-add-network");
  await e("(document.getElementById('btn-net-add').click(), 1)");
  await waitFor(p, "/已连接|Connected/.test(document.getElementById('status').textContent)", 60000);
  await shot(p.sessionId, "07-network-added");

  // 08: accounts
  await e("(document.querySelector('[data-tab=accounts]').click(), 1)");
  await sleep(1500);
  await shot(p.sessionId, "08-accounts");
  await e("(document.getElementById('btn-add').click(), 1)");
  await waitFor(p, "document.querySelectorAll('#accounts .row').length >= 2", 30000);
  await sleep(1000);
  const first = await e("document.querySelector('#accounts .row').title.split('\\n')[0]");
  await p.evaluate(`chrome.runtime.sendMessage({ target: "background", type: "selectAccount", params: { address: ${JSON.stringify(first)} } })`);
  await p.evaluate("location.reload()").catch(() => {});
  await sleep(1500);
  await shot(p.sessionId, "09-two-accounts");
  await e("(document.querySelector('[data-tab=receive]').click(), 1)");
  await sleep(300);
  await shot(p.sessionId, "28-receive");

  // 30-31: import qUSDT by its contract address; send page with qUSDT
  if (process.env.PQ_QUSDT) {
    await e("(document.querySelector('[data-tab=accounts]').click(), 1)");
    await e(`(document.getElementById('token-import').open = true, document.getElementById('token-addr').value = ${JSON.stringify(process.env.PQ_QUSDT)}, 1)`);
    await e("(document.getElementById('btn-token-add').click(), 1)");
    await waitFor(p, "/qUSDT/.test(document.getElementById('tokens').textContent)", 30000);
    await e("(document.getElementById('tokens').scrollIntoView(), 1)");
    await sleep(500);
    await shot(p.sessionId, "30-tokens", 360, 1000);
    await e("(document.querySelector('[data-tab=send]').click(), 1)");
    await e(`(document.getElementById('send-asset').value = ${JSON.stringify(process.env.PQ_QUSDT.toLowerCase())}, document.getElementById('send-asset').dispatchEvent(new Event('change')), document.getElementById('to').value = ${JSON.stringify(RECIPIENT)}, document.getElementById('amount').value = "10", 1)`);
    await shot(p.sessionId, "31-send-token");
    await e("(document.getElementById('send-asset').value = '', document.getElementById('send-asset').dispatchEvent(new Event('change')), 1)");
  }

  // 10-13: send a transaction from the popup
  await e("(document.querySelector('[data-tab=send]').click(), 1)");
  await e(`(document.getElementById('to').value = ${JSON.stringify(RECIPIENT)}, document.getElementById('amount').value = "1.5", 1)`);
  await shot(p.sessionId, "10-send-form");
  await e("(document.getElementById('btn-send').click(), 1)");
  const cw = await nextWindow("/confirm.html", seen);
  await sleep(1200);
  await shot(cw.sessionId, "11-confirm-signing", 420, 640);
  await waitFor({ evaluate: cw.evaluate }, "/签名已就绪|Signature ready/.test(document.getElementById('sign').textContent)", 30000);
  await shot(cw.sessionId, "12-confirm-ready", 420, 640);
  await cw.evaluate("(document.getElementById('btn-approve').click(), 1)").catch(() => {});
  await waitFor(p, "/已发送|Transaction sent/.test(document.getElementById('status').textContent)", 30000);
  await shot(p.sessionId, "13-sent");
  await waitFor({ evaluate: cw.evaluate }, "/已打包进区块|Included in block/.test(document.getElementById('sent-state').textContent)", 30000);
  await shot(cw.sessionId, "29-confirm-sent", 420, 640);
  await cw.evaluate("(document.getElementById('btn-approve').click(), 1)").catch(() => {});

  // 14-15: settings and backup
  await e("(document.querySelector('[data-tab=settings]').click(), 1)");
  await shot(p.sessionId, "14-settings", 360, 1100);
  await e(`(document.getElementById('reveal-password').value = ${JSON.stringify(PASSWORD)}, document.getElementById('btn-reveal').click(), 1)`);
  await waitFor(p, "document.querySelectorAll('#reveal-words li').length === 12");
  await e("(document.getElementById('reveal-words').scrollIntoView(), 1)");
  await shot(p.sessionId, "15-reveal-mnemonic", 360, 520);

  // 16-21: a DApp
  const d = await openPage(c, `http://127.0.0.1:${PORT}/`);
  await waitFor(d, "typeof window.app === 'object'");
  await d.evaluate(`(document.getElementById('to').value = ${JSON.stringify(RECIPIENT)}, document.getElementById('token').value = ${JSON.stringify(process.env.PQ_TOKEN ?? "")},
    document.getElementById('tto').value = ${JSON.stringify(RECIPIENT)}, document.getElementById('verifier').value = ${JSON.stringify(process.env.PQ_VERIFIER ?? "")}, 1)`);
  await shot(d.sessionId, "16-dapp", 900, 760);
  await d.evaluate("(document.getElementById('connect').click(), 1)");
  const conn = await nextWindow("/confirm.html", seen);
  await sleep(1200);
  await shot(conn.sessionId, "17-connect", 420, 520);
  await conn.evaluate("(document.getElementById('btn-approve').click(), 1)").catch(() => {});
  await waitFor(d, "document.getElementById('who').textContent.length > 0");
  await d.evaluate("(document.getElementById('tsend').click(), 1)");
  const tw = await nextWindow("/confirm.html", seen);
  await waitFor({ evaluate: tw.evaluate }, "/签名已就绪|Signature ready/.test(document.getElementById('sign').textContent)", 30000);
  await shot(tw.sessionId, "18-dapp-token-transfer", 420, 720);
  await tw.evaluate("(document.getElementById('btn-approve').click(), 1)").catch(() => {});
  await waitFor(d, "/token transfer/.test(document.getElementById('log').textContent)", 60000);
  await d.evaluate("(document.getElementById('sign').click(), 1)");
  const mw = await nextWindow("/confirm.html", seen);
  await sleep(1200);
  await shot(mw.sessionId, "19-sign-message", 420, 560);
  await mw.evaluate("(document.getElementById('btn-approve').click(), 1)").catch(() => {});
  await waitFor(d, "/contract check/.test(document.getElementById('log').textContent)", 60000);
  await shot(d.sessionId, "20-dapp-result", 900, 760, { full: true });

  // 21-24: offline QR signer
  const dir = mkdtempSync(join(tmpdir(), "manual-signer-"));
  writeFileSync(join(dir, "m.txt"), SIGNER_MNEMONIC, { mode: 0o600 });
  const pairText = execFileSync(process.env.PQ_SIGNER, ["accounts", "--mnemonic-file", join(dir, "m.txt"), "--chain", "7777", "--count", "2"], { encoding: "utf8" });
  const sp = await openPage(c, `http://127.0.0.1:${PORT}/signer/index.html`);
  await waitFor(sp, "!document.getElementById('v-setup').hidden");
  await sp.evaluate(`(document.getElementById("mnemonic").value = ${JSON.stringify(SIGNER_MNEMONIC)}, document.getElementById("password").value = ${JSON.stringify(PASSWORD)}, document.getElementById("btn-create").click(), 1)`);
  await waitFor(sp, "!document.getElementById('v-main').hidden", 30000);
  await sp.evaluate(`(document.querySelector("[data-tab=export]").click(), document.getElementById("ex-count").value = "2", document.getElementById("btn-export").click(), 1)`);
  await waitFor(sp, "document.getElementById('ex-text').value.length > 0", 30000);
  await shot(sp.sessionId, "21-signer-export", 420, 760);
  const pair = await openPage(c, `chrome-extension://${id}/pair.html`);
  await pair.evaluate(`(document.getElementById("text").value = ${JSON.stringify(pairText)}, document.getElementById("btn-paste").click(), 1)`);
  await waitFor(pair, "!!document.getElementById('result').dataset.added", 30000);
  await shot(pair.sessionId, "22-pair-done", 480, 520);
  const qrAddr = (await p.evaluate(`chrome.runtime.sendMessage({ target: "background", type: "getState" })`)).ok.accounts.find((a) => a.type === "qr").address;
  execFileSync(process.env.PQ_CLI, ["transfer", "--rpc", RPC, "--key", process.env.PQ_KEYSTORE, "--to", qrAddr, "--value", "10", "--wait"],
    { env: { ...process.env, PQ_PASSWORD: process.env.PQ_KEYSTORE_PASSWORD }, stdio: "ignore" });
  await p.evaluate(`(window.__qs = chrome.runtime.sendMessage({ target: "background", type: "sendTransaction", params: { to: ${JSON.stringify(RECIPIENT)}, value: "100000000000000000", from: ${JSON.stringify(qrAddr)} } }), 1)`);
  const qw = await nextWindow("/confirm.html", seen);
  await waitFor({ evaluate: qw.evaluate }, "document.getElementById('qr-request').value.length > 0", 30000);
  await qw.evaluate("(document.getElementById('qr').scrollIntoView(), 1)");
  await shot(qw.sessionId, "23-qr-request", 420, 760);
  const req = await qw.evaluate("document.getElementById('qr-request').value");
  await sp.evaluate(`(document.querySelector("[data-tab=sign]").click(), document.getElementById("req-text").value = ${JSON.stringify(req)}, document.getElementById("btn-req").click(), 1)`);
  await waitFor(sp, "!document.getElementById('btn-sign').hidden", 30000);
  await shot(sp.sessionId, "24-signer-review", 420, 760);
  await sp.evaluate("(document.getElementById('btn-sign').click(), 1)");
  await waitFor(sp, "document.getElementById('sig-text').value.length > 0", 60000);
  await shot(sp.sessionId, "25-signer-signature", 420, 900);
  const sig = await sp.evaluate("document.getElementById('sig-text').value");
  await qw.evaluate(`(document.getElementById("qr-answer").value = ${JSON.stringify(sig)}, document.getElementById("btn-paste").click(), 1)`);
  await waitFor({ evaluate: qw.evaluate }, "/完整签名|Complete signature/.test(document.getElementById('qr-progress').textContent)", 30000);
  await qw.evaluate("(document.getElementById('sign').scrollIntoView(), 1)");
  await shot(qw.sessionId, "26-qr-signature-received", 420, 760);
  await qw.evaluate("(document.getElementById('btn-approve').click(), 1)").catch(() => {});
  await p.evaluate("window.__qs");

  // 27: locked screen
  await p.evaluate(`chrome.runtime.sendMessage({ target: "background", type: "lock" })`);
  await p.evaluate("location.reload()").catch(() => {});
  await sleep(1200);
  await shot(p.sessionId, "27-locked", 360, 360);
} finally {
  await chrome.close();
  server.close();
}
