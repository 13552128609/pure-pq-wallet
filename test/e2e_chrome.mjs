// End-to-end test of the extension in real Chrome against a running devnet.
//
//   PQ_RPC=http://127.0.0.1:18660 node test/e2e_chrome.mjs
//
// The account at m/5051'/7777'/1'/0' of the "abandon ... about" mnemonic must
// already be funded (test/e2e.sh does this). Prints PASS/FAIL lines and a
// METRICS json line; exits non-zero on any failure.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { launchChrome, openPage } from "./cdp.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const RPC = process.env.PQ_RPC ?? "http://127.0.0.1:18660";
const MNEMONIC = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const PASSWORD = "correct horse battery staple";
const RECIPIENT = "0x000000000000000000000000000000000000bEEF";
const AMOUNT = 10n ** 15n;
const vectors = JSON.parse(readFileSync(join(ROOT, "pqhd/testdata/pqhd-v1.json"), "utf8"));
const vec = (name) => vectors.find((v) => v.name === name);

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

const chrome = await launchChrome({ headless: process.env.HEADFUL !== "1" });
try {
  console.log("browser:", chrome.version.product);
  metrics.browser = chrome.version.product;
  const { id } = await chrome.send("Extensions.loadUnpacked", { path: join(ROOT, "extension") });
  check("extension loads", !!id, id);
  await new Promise((r) => setTimeout(r, 500));
  const page = await openPage(chrome, `chrome-extension://${id}/popup.html`);
  const call = async (type, params = {}) => {
    const r = await page.evaluate(`chrome.runtime.sendMessage(${JSON.stringify({ target: "background", type, params })})`);
    if (r?.error) throw new Error(r.error);
    return r.ok;
  };
  const fails_ = async (type, params) => { try { await call(type, params); return false; } catch { return true; } };

  // 1. signing core boots inside the offscreen document's Worker
  const ping = await call("coreInfo");
  metrics.wasmLoadMs = Math.round(ping.loadMs);
  check("WASM signing core loads in offscreen Worker", ping.loadMs > 0, `${metrics.wasmLoadMs} ms`);

  // 2. create the vault with the production Argon2id parameters (64 MiB)
  let t0 = Date.now();
  const created = await call("createVault", { mnemonic: MNEMONIC, password: PASSWORD });
  metrics.createVaultTotalMs = Date.now() - t0;
  metrics.unlockMs = created.unlockMs;
  check("vault created and unlocked", created.unlockMs > 0, `unlock ${created.unlockMs} ms (Argon2id t=3, 64 MiB)`);
  check("second wallet is refused", await fails_("createVault", { mnemonic: MNEMONIC, password: "x" }));

  // 3. pq_chainInfo handshake
  const net = await call("setNetwork", { rpcUrl: RPC, name: "devnet" });
  check("network handshake (pq_chainInfo)", net.chainId === 7777, `chainId ${net.chainId}`);

  // 4. derivation in the browser equals the Go reference vectors
  let st = await call("getState");
  check("account 0 matches PQHD vector", st.accounts[0]?.address.toLowerCase() === vec("abandon-128s-acct0").address,
    st.accounts[0]?.address);
  t0 = Date.now();
  const acc1 = await call("addAccount");
  metrics.deriveAccountMs = Date.now() - t0;
  check("account 1 matches PQHD vector", acc1.address.toLowerCase() === vec("abandon-128s-acct1").address,
    `${acc1.address}, ${metrics.deriveAccountMs} ms`);
  check("stored vault holds no plaintext mnemonic", !(await page.evaluate(
    "chrome.storage.local.get(null).then(s => JSON.stringify(s))")).includes("abandon"));

  // 5. sign in the Worker, broadcast, wait for inclusion
  const from = st.accounts[0].address;
  const before = BigInt(await rpc("eth_getBalance", [RECIPIENT, "latest"]));
  const sent = await call("sendTransaction", { to: RECIPIENT, value: AMOUNT.toString(), from });
  metrics.signMs = sent.signMs;
  metrics.txSize = sent.size;
  check("transaction signed and accepted by node", /^0x[0-9a-f]{64}$/.test(sent.hash),
    `sign ${sent.signMs} ms, ${sent.size} bytes`);
  let receipt = null;
  for (let i = 0; i < 30 && !receipt; i++) {
    await new Promise((r) => setTimeout(r, 1000));
    receipt = await call("getReceipt", { hash: sent.hash });
  }
  check("transaction included with status 1", receipt?.status === "0x1", `block ${receipt && Number(receipt.blockNumber)}`);
  const after = BigInt(await rpc("eth_getBalance", [RECIPIENT, "latest"]));
  check("recipient balance increased by amount", after - before === AMOUNT, `${after - before}`);
  const tx = await rpc("eth_getTransactionByHash", [sent.hash]);
  check("on-chain sender is the derived account", tx?.from?.toLowerCase() === from.toLowerCase());

  // 6. lock: the Worker (and its memory) is destroyed
  await call("lock");
  st = await call("getState");
  check("lock", st.unlocked === false);
  check("signing refused while locked", await fails_("sendTransaction", { to: RECIPIENT, value: "1", from }));
  check("wrong password refused", await fails_("unlock", { password: "wrong" }));
  const again = await call("unlock", { password: PASSWORD });
  metrics.unlockAgainMs = again.unlockMs;
  st = await call("getState");
  check("unlock again", st.unlocked === true && st.accounts.length === 2, `${again.unlockMs} ms`);

  // 7. the popup page renders
  const popup = await openPage(chrome, `chrome-extension://${id}/popup.html`);
  await new Promise((r) => setTimeout(r, 1500));
  const text = await popup.evaluate("document.getElementById('accounts').textContent");
  check("popup lists accounts", text.includes(from));
} catch (e) {
  check("unexpected error", false, e.stack ?? e.message);
} finally {
  await chrome.close();
}
console.log("METRICS " + JSON.stringify(metrics));
process.exit(fails ? 1 : 0);
