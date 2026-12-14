// M5 end-to-end: the wallet signs through an offline QR signer.
//   - pairing with the command-line signer (cmd/pqsigner)
//   - a transfer from a QR account: request shown as animated QR (decoded back
//     from the canvas with jsQR), signed by pqsigner, answer pasted, broadcast
//   - a signature for another request is refused
//   - the offline signer web page (signer/) signs a second transfer
//   - a DApp message signed offline is verified on chain by PQVerify
//
//   BROWSER=chrome|firefox PQ_RPC=... PQ_KEYSTORE=... PQ_KEYSTORE_PASSWORD_FILE=... PQ_CLI=... PQ_SIGNER=... PQ_VERIFIER=... node test/e2e_airgap.mjs
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { launchBrowser } from "./browser.mjs";
import { serveDapp } from "./serve.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const RPC = process.env.PQ_RPC ?? "http://127.0.0.1:18660";
const PORT = Number(process.env.PQ_DAPP_PORT ?? 18663);
const ETHERS = process.env.PQ_ETHERS_BROWSER ?? join(ROOT, "../pure-pq-chain/sdk/js/node_modules/ethers/dist/ethers.js");
const WALLET_MNEMONIC = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const SIGNER_MNEMONIC = "legal winner thank year wave sausage worth useful legal winner thank yellow";
const PASSWORD = "correct horse battery staple";
const RECIPIENT = "0x000000000000000000000000000000000000bEEF";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const lc = (a) => a?.toLowerCase();

let fails = 0;
const metrics = {};
function check(name, ok, detail = "") {
  console.log(`${ok ? "PASS" : "FAIL"}: ${name}${detail ? " (" + detail + ")" : ""}`);
  if (!ok) fails++;
}
async function rpc(method, params = []) {
  const r = await (await fetch(RPC, { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) })).json();
  if (r.error) throw new Error(r.error.message);
  return r.result;
}
async function receipt(hash) {
  for (let i = 0; i < 40; i++) { const r = await rpc("eth_getTransactionReceipt", [hash]); if (r) return r; await sleep(1000); }
  return null;
}

const dir = mkdtempSync(join(tmpdir(), "pqsigner-"));
const mfile = join(dir, "mnemonic.txt");
writeFileSync(mfile, SIGNER_MNEMONIC, { mode: 0o600 });
// The signer keeps its mnemonic in an encrypted vault (pqsigner init); the
// password comes from the environment because there is no terminal here.
const signerEnv = { ...process.env, PQSIGNER_HOME: join(dir, "home"), PQ_SIGNER_PASSWORD: "signer-pass-1" };
const signerCLI = (args, input) => execFileSync(process.env.PQ_SIGNER, args, { input, env: signerEnv, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] });
signerCLI(["init", "--mnemonic-file", mfile]);
rmSync(mfile);

const server = await serveDapp({ root: ROOT, ethersFile: ETHERS, port: PORT });
const browser = await launchBrowser();
try {
  console.log("browser:", browser.product);
  metrics.browser = browser.product;
  const base = await browser.loadExtension(process.env.PQ_EXT_DIR ?? join(ROOT, "extension"));
  const ext = await browser.openPage(base + "popup.html");
  const call = async (type, params = {}) => {
    const r = await ext.evaluate(`chrome.runtime.sendMessage(${JSON.stringify({ target: "background", type, params })})`);
    if (r?.error) throw new Error(r.error);
    return r.ok;
  };
  await call("createVault", { mnemonic: WALLET_MNEMONIC, password: PASSWORD });
  await call("addNetwork", { rpcUrl: RPC, name: "devnet" });

  // ---- pairing with the CLI signer
  const pairText = signerCLI(["accounts", "--chain", "7777", "--count", "2"]);
  metrics.pairingFrames = pairText.trim().split("\n").length;
  const pair = await browser.openPage(base + "pair.html");
  await pair.evaluate(`(document.getElementById("text").value = ${JSON.stringify(pairText)}, document.getElementById("btn-paste").click(), 1)`);
  for (let i = 0; i < 50; i++) { if (await pair.evaluate("document.getElementById('result').dataset.added")) break; await sleep(100); }
  check("pairing adds 2 QR accounts", await pair.evaluate("document.getElementById('result').dataset.added") === "2",
    await pair.evaluate("document.getElementById('status').textContent"));
  let st = await call("getState");
  const qr = st.accounts.filter((a) => a.type === "qr");
  check("QR accounts listed with paths", qr.length === 2 && qr[0].path === "m/5051'/7777'/1'/0'" && !JSON.stringify(st).includes("legal"));
  const qrAddr = qr[0].address;
  execFileSync(process.env.PQ_CLI, ["transfer", "--rpc", RPC, "--key", process.env.PQ_KEYSTORE, "--to", qrAddr, "--value", "100", "--wait"],
    { env: { ...process.env, PQ_PASSWORD: readFileSync(process.env.PQ_KEYSTORE_PASSWORD_FILE, "utf8").trim() }, stdio: "ignore" });

  // helper: start a popup-style send and return the confirmation window
  let k = 0;
  async function startSend(value) {
    const key = `__s${k++}`;
    await ext.evaluate(`(window.${key} = chrome.runtime.sendMessage(${JSON.stringify({ target: "background", type: "sendTransaction", params: { to: RECIPIENT, value, from: qrAddr } })}), 1)`);
    const w = await browser.waitForPage("/confirm.html");
    for (let i = 0; i < 100; i++) { if (await w.evaluate("document.getElementById('qr-request').value.length > 0")) break; await sleep(100); }
    return { w, result: () => ext.evaluate(`window.${key}`) };
  }
  const paste = async (w, text) => {
    await w.evaluate(`(document.getElementById("qr-answer").value = ${JSON.stringify(text)}, document.getElementById("btn-paste").click(), 1)`);
    for (let i = 0; i < 100; i++) {
      const s = await w.evaluate("document.getElementById('qr-progress').textContent + '|' + document.getElementById('status').textContent");
      if (/完整签名|错误/.test(s)) return s;
      await sleep(100);
    }
    return "timeout";
  };

  // ---- transfer through the CLI signer
  const s1 = await startSend((10n ** 15n).toString());
  const view = await s1.w.evaluate(`({ qr: !document.getElementById("qr").hidden, req: document.getElementById("qr-request").value,
    approve: document.getElementById("btn-approve").disabled, sign: document.getElementById("sign").textContent })`);
  check("confirmation shows a QR request and waits for the signer", view.qr && view.req.startsWith("UR:PQ-SIGN-REQUEST/") && view.approve, view.sign);
  metrics.requestFrames = view.req.split("\n").length;
  // The canvas really encodes the request: read it back with jsQR.
  const decoded = await s1.w.evaluate(`(() => { const c = document.getElementById("qr-canvas"); const d = c.getContext("2d").getImageData(0, 0, c.width, c.height);
    const r = jsQR(d.data, d.width, d.height); return r && r.data; })()`);
  check("QR on screen decodes to the request", !!decoded && view.req.split("\n").includes(decoded), decoded?.slice(0, 40));
  const t0 = Date.now();
  const sigText = signerCLI(["sign", "--yes"], view.req);
  metrics.cliSignMs = Date.now() - t0;
  metrics.signatureFrames = sigText.trim().split("\n").length;
  const ps = await paste(s1.w, sigText);
  check("signature accepted and verified", ps.includes("完整签名"), ps);
  await s1.w.evaluate("(document.getElementById('btn-approve').click(), 1)").catch(() => {});
  const r1 = await s1.result();
  const rc1 = r1.ok && await receipt(r1.ok.hash);
  check("QR-signed transaction included", rc1?.status === "0x1" && lc(r1.ok.from) === lc(qrAddr), r1.error ?? `${metrics.signatureFrames} signature frames`);

  // ---- a signature for a different request is refused
  const s2 = await startSend("1");
  const bad = await paste(s2.w, sigText);
  check("signature answering another request is refused", bad.includes("错误") && await s2.w.evaluate("document.getElementById('btn-approve').disabled"), bad);
  await s2.w.evaluate("(document.getElementById('btn-reject').click(), 1)").catch(() => {});
  await s2.result();

  // ---- the offline signer web page
  const sp = await browser.openPage(`http://127.0.0.1:${PORT}/signer/index.html`);
  await sp.evaluate(`(document.getElementById("mnemonic").value = ${JSON.stringify(SIGNER_MNEMONIC)}, document.getElementById("password").value = ${JSON.stringify(PASSWORD)}, document.getElementById("btn-create").click(), 1)`);
  for (let i = 0; i < 100; i++) { if (!(await sp.evaluate("document.getElementById('v-main').hidden"))) break; await sleep(100); }
  check("signer page: wallet created and unlocked", !(await sp.evaluate("document.getElementById('v-main').hidden")));
  await sp.evaluate(`(document.querySelector("[data-tab=export]").click(), document.getElementById("ex-count").value = "2", document.getElementById("btn-export").click(), 1)`);
  for (let i = 0; i < 100; i++) { if (await sp.evaluate("document.getElementById('ex-text').value.length > 0")) break; await sleep(100); }
  const pair2 = await browser.openPage(base + "pair.html");
  await pair2.evaluate(`(document.getElementById("text").value = ${JSON.stringify(await sp.evaluate("document.getElementById('ex-text').value"))}, document.getElementById("btn-paste").click(), 1)`);
  for (let i = 0; i < 50; i++) { if (await pair2.evaluate("document.getElementById('result').dataset.added")) break; await sleep(100); }
  check("signer page exports the same accounts (nothing new to add)", await pair2.evaluate("document.getElementById('result').dataset.added") === "0");

  const s3 = await startSend((2n * 10n ** 15n).toString());
  const req3 = await s3.w.evaluate("document.getElementById('qr-request').value");
  await sp.evaluate(`(document.querySelector("[data-tab=sign]").click(), document.getElementById("req-text").value = ${JSON.stringify(req3)}, document.getElementById("btn-req").click(), 1)`);
  for (let i = 0; i < 100; i++) { if (!(await sp.evaluate("document.getElementById('btn-sign').hidden"))) break; await sleep(100); }
  const shown = await sp.evaluate("document.getElementById('req-view').innerText");
  check("signer page shows recipient, amount and fee before signing",
    lc(shown).includes(lc(RECIPIENT)) && shown.includes("0.002 PQC") && shown.includes("最高手续费") && lc(shown).includes(lc(qrAddr)));
  await sp.evaluate("(document.getElementById('btn-sign').click(), 1)");
  for (let i = 0; i < 200; i++) { if (await sp.evaluate("document.getElementById('sig-text').value.length > 0")) break; await sleep(100); }
  const sig3 = await sp.evaluate("document.getElementById('sig-text').value");
  const ok3 = sig3 && (await paste(s3.w, sig3)).includes("完整签名");
  check("signature accepted from the signer page", ok3);
  // Without a signature, reject so the pending send does not wait forever.
  await s3.w.evaluate(`(document.getElementById(${JSON.stringify(ok3 ? "btn-approve" : "btn-reject")}).click(), 1)`).catch(() => {});
  const r3 = await s3.result();
  const rc3 = r3.ok && await receipt(r3.ok.hash);
  check("transaction signed on the signer page included", rc3?.status === "0x1", r3.error ?? "");

  // ---- DApp: connect the QR account, sign a message offline, verify on chain
  if (process.env.PQ_VERIFIER) {
    const page = await browser.openPage(`http://127.0.0.1:${PORT}/`);
    for (let i = 0; i < 100; i++) { if (await page.evaluate("typeof window.app === 'object'")) break; await sleep(100); }
    await page.evaluate("(window.pc = app.connect().then(v => ({ ok: v }), e => ({ err: e.message })), 1)");
    const cw = await browser.waitForPage("/confirm.html");
    for (let i = 0; i < 50; i++) { if (await cw.evaluate(`!!document.querySelector('input[value="${qrAddr}"]')`)) break; await sleep(100); }
    await cw.evaluate(`(document.querySelector('input[value="${qrAddr}"]').click(), document.getElementById("btn-approve").click(), 1)`).catch(() => {});
    const conn = await page.evaluate("window.pc");
    check("DApp connected to the QR account", lc(conn.ok) === lc(qrAddr), JSON.stringify(conn));
    await page.evaluate(`(window.pm = app.signAndVerify("Sign in · offline signer", ${JSON.stringify(process.env.PQ_VERIFIER)}).then(v => ({ ok: v }), e => ({ err: e.message })), 1)`);
    const mw = await browser.waitForPage("/confirm.html");
    for (let i = 0; i < 100; i++) { if (await mw.evaluate("document.getElementById('qr-request').value.length > 0")) break; await sleep(100); }
    const mreq = await mw.evaluate("document.getElementById('qr-request').value");
    const msig = signerCLI(["sign", "--yes"], mreq);
    check("message signature accepted", (await paste(mw, msig)).includes("完整签名"));
    await mw.evaluate("(document.getElementById('btn-approve').click(), 1)").catch(() => {});
    const m = await page.evaluate("window.pm");
    check("offline message signature verified by the contract", m.ok?.ok === true && m.ok?.bad === false && lc(m.ok?.address) === lc(qrAddr), JSON.stringify(m.err ?? ""));
  }
} catch (e) {
  check("unexpected error", false, e.stack ?? e.message);
} finally {
  await browser.close();
  server.close();
}
console.log("METRICS " + JSON.stringify(metrics));
process.exit(fails ? 1 : 0);
