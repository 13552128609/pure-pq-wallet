// M6 end-to-end (Chrome): the native signing helper (cmd/pqwallet-host) over
// Native Messaging. The host manifest is written into the test's temporary
// Chrome profile, so the user's real browser configuration is untouched.
//
//   PQ_RPC=... PQ_HOST=.../pqwallet-host PQ_CLI=... PQ_KEYSTORE=... PQ_KEYSTORE_PASSWORD_FILE=... node test/e2e_native.mjs
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { launchBrowser } from "./browser.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const RPC = process.env.PQ_RPC ?? "http://127.0.0.1:18660";
const HOST = process.env.PQ_HOST;
const WALLET_MNEMONIC = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const HOST_MNEMONIC = "letter advice cage absurd amount doctor acoustic avoid letter advice cage above";
const PASSWORD = "correct horse battery staple";
const HOST_PASSWORD = "helper-password-1";
const RECIPIENT = "0x000000000000000000000000000000000000bEEF";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const lc = (a) => a?.toLowerCase();

let fails = 0;
const metrics = {};
function check(name, ok, detail = "") {
  console.log(`${ok ? "PASS" : "FAIL"}: ${name}${detail ? " (" + detail + ")" : ""}`);
  if (!ok) fails++;
}
async function receipt(hash) {
  for (let i = 0; i < 40; i++) {
    const r = await (await fetch(RPC, { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_getTransactionReceipt", params: [hash] }) })).json();
    if (r.result) return r.result;
    await sleep(1000);
  }
  return null;
}

// The helper's own vault, in a throwaway home directory.
const home = mkdtempSync(join(tmpdir(), "pqwallet-host-"));
writeFileSync(join(home, "m.txt"), HOST_MNEMONIC, { mode: 0o600 });
execFileSync(HOST, ["init", "--mnemonic-file", join(home, "m.txt")], { env: { ...process.env, PQWALLET_HOST_HOME: home, PQ_HOST_PASSWORD: HOST_PASSWORD }, stdio: "ignore" });
process.env.PQWALLET_HOST_HOME = home; // inherited by Chrome, hence by the host it starts

const browser = await launchBrowser("chrome");
try {
  metrics.browser = browser.product;
  console.log("browser:", browser.product);
  const base = await browser.loadExtension(process.env.PQ_EXT_DIR ?? join(ROOT, "extension"));
  const extId = new URL(base).host;
  execFileSync(HOST, ["install", "--chrome-extension-id", extId, "--manifest-dir", join(browser.profileDir, "NativeMessagingHosts")], { stdio: "ignore" });
  const ext = await browser.openPage(base + "popup.html");
  const call = async (type, params = {}) => {
    const r = await ext.evaluate(`chrome.runtime.sendMessage(${JSON.stringify({ target: "background", type, params })})`);
    if (r?.error) throw new Error(r.error);
    return r.ok;
  };
  const refused = async (type, params) => { try { await call(type, params); return false; } catch { return true; } };
  await call("createVault", { mnemonic: WALLET_MNEMONIC, password: PASSWORD });
  await call("addNetwork", { rpcUrl: RPC, name: "devnet" });

  const st0 = await call("nativeStatus");
  check("helper reachable over Native Messaging", st0.available && st0.hasVault && st0.unlocked === false, JSON.stringify(st0));
  check("helper refuses a wrong password", await refused("nativeUnlock", { password: "wrong-password" }));
  const t0 = Date.now();
  await call("nativeUnlock", { password: HOST_PASSWORD });
  metrics.helperUnlockMs = Date.now() - t0;
  const pr = await call("pairNative", { count: 3 });
  const st = await call("getState");
  const nat = st.accounts.filter((a) => a.type === "native");
  check("pairing adds 3 helper accounts", pr.added === 3 && nat.length === 3 && nat[0].path === "m/5051'/7777'/1'/0'", `fingerprint ${pr.fingerprint}`);
  const natAddr = nat[0].address;
  execFileSync(process.env.PQ_CLI, ["transfer", "--rpc", RPC, "--key", process.env.PQ_KEYSTORE, "--to", natAddr, "--value", "50", "--wait"],
    { env: { ...process.env, PQ_PASSWORD: readFileSync(process.env.PQ_KEYSTORE_PASSWORD_FILE, "utf8").trim() }, stdio: "ignore" });

  async function send(value) {
    const key = `__n${Math.random().toString(36).slice(2)}`;
    await ext.evaluate(`(window.${key} = chrome.runtime.sendMessage(${JSON.stringify({ target: "background", type: "sendTransaction", params: { to: RECIPIENT, value, from: natAddr } })}), 1)`);
    const w = await browser.waitForPage("/confirm.html");
    return { w, result: () => ext.evaluate(`window.${key}`) };
  }
  const s1 = await send((10n ** 15n).toString());
  let line = "";
  for (let i = 0; i < 300; i++) { line = await s1.w.evaluate("document.getElementById('sign').textContent"); if (/签名已就绪|失败/.test(line)) break; await sleep(100); }
  check("helper pre-signs while the confirmation is open", /签名已就绪/.test(line), line);
  metrics.helperSignMs = Number((/(\d+) ms/.exec(line) ?? [])[1]);
  const body = await s1.w.evaluate("document.getElementById('body').innerText");
  check("confirmation shows the helper account", lc(body).includes(lc(natAddr)));
  await s1.w.evaluate("(document.getElementById('btn-approve').click(), 1)").catch(() => {});
  const r1 = await s1.result();
  const rc = r1.ok && await receipt(r1.ok.hash);
  check("helper-signed transaction included", rc?.status === "0x1" && lc(r1.ok.from) === lc(natAddr), r1.error ?? `sign ${metrics.helperSignMs} ms`);

  // Locked helper: the request cannot be signed and cannot be approved.
  await call("nativeLock");
  const s2 = await send("1");
  for (let i = 0; i < 100; i++) { line = await s2.w.evaluate("document.getElementById('sign').textContent"); if (/失败/.test(line)) break; await sleep(100); }
  check("locked helper: signing fails visibly", /失败/.test(line), line);
  await s2.w.evaluate("(document.getElementById('btn-approve').click(), 1)").catch(() => {});
  const r2 = await s2.result();
  check("locked helper: nothing is sent", !!r2.error, r2.error ?? "");
} catch (e) {
  check("unexpected error", false, e.stack ?? e.message);
} finally {
  await browser.close();
}
console.log("METRICS " + JSON.stringify(metrics));
process.exit(fails ? 1 : 0);
