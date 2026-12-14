// End-to-end test of the wallet in a real browser against a running devnet.
//
//   BROWSER=chrome|firefox PQ_RPC=http://127.0.0.1:18660 PQ_KEYSTORE=... PQ_KEYSTORE_PASSWORD_FILE=... node test/e2e_wallet.mjs
//
// Preconditions (test/e2e.sh): accounts #0 and #2 of the "abandon ... about"
// mnemonic are funded; PQ_KEYSTORE is a funded pqwallet keystore.
// Prints PASS/FAIL lines and a METRICS json line; exits non-zero on failure.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { launchBrowser } from "./browser.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const RPC = process.env.PQ_RPC ?? "http://127.0.0.1:18660";
const RPC_ALT = RPC.replace("127.0.0.1", "localhost");
const MNEMONIC = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const PASSWORD = "correct horse battery staple";
const RECIPIENT = "0x000000000000000000000000000000000000bEEF";
const AMOUNT = 10n ** 15n;
const vectors = JSON.parse(readFileSync(join(ROOT, "pqhd/testdata/pqhd-v1.json"), "utf8"));
const vec = (name) => vectors.find((v) => v.name === name).address;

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
const lc = (a) => a?.toLowerCase();

const browser = await launchBrowser();
try {
  console.log("browser:", browser.product);
  metrics.browser = browser.product;
  const base = await browser.loadExtension(process.env.PQ_EXT_DIR ?? join(ROOT, "extension"));
  check("extension loads", !!base, base);
  const page = await browser.openPage(base + "popup.html");
  const call = async (type, params = {}) => {
    const r = await page.evaluate(`chrome.runtime.sendMessage(${JSON.stringify({ target: "background", type, params })})`);
    if (r?.error) throw new Error(r.error);
    return r.ok;
  };
  const refused = async (type, params) => { try { await call(type, params); return false; } catch { return true; } };
  // Popup sends open the confirmation window (fee, nonce); approve it like a user.
  let sendNo = 0;
  const sentViews = [];
  const sendApproved = async (params, type = "sendTransaction") => {
    const k = `__send${sendNo++}`;
    await page.evaluate(`(window.${k} = chrome.runtime.sendMessage(${JSON.stringify({ target: "background", type, params })}), 1)`);
    const w = await browser.waitForPage("/confirm.html");
    for (let i = 0; i < 100; i++) { if (await w.evaluate("/签名已就绪/.test(document.getElementById('sign').textContent)")) break; await new Promise((r) => setTimeout(r, 100)); }
    const shown = await w.evaluate("document.getElementById('body').innerText");
    await w.evaluate("(document.getElementById('btn-approve').click(), 1)").catch(() => {});
    const r = await page.evaluate(`window.${k}`);
    if (r?.error) throw new Error(r.error);
    // The window stays open and says the transaction was sent, with its hash.
    let after = "";
    for (let i = 0; i < 50; i++) {
      after = await w.evaluate("document.getElementById('sent').hidden ? '' : document.getElementById('sent').innerText").catch(() => "");
      if (after) break;
      await new Promise((res) => setTimeout(res, 100));
    }
    sentViews.push(/交易已(发送|完成)/.test(after) && after.includes(r.ok.hash));
    await w.evaluate("(document.getElementById('btn-approve').click(), 1)").catch(() => {}); // 关闭
    return { ...r.ok, shown };
  };
  const storage = () => page.evaluate("chrome.storage.local.get(null)");

  // ---- signing core
  const ping = await call("coreInfo");
  metrics.wasmLoadMs = Math.round(ping.loadMs);
  check("WASM signing core loads in offscreen Worker", ping.loadMs > 0, `${metrics.wasmLoadMs} ms`);

  // ---- restore from mnemonic (production Argon2id parameters)
  check("short password refused", await refused("createVault", { mnemonic: MNEMONIC, password: "short", restore: true }));
  check("invalid mnemonic refused", await refused("createVault", { mnemonic: MNEMONIC.replace("about", "abandon"), password: PASSWORD }));
  const created = await call("createVault", { mnemonic: MNEMONIC, password: PASSWORD, restore: true });
  metrics.unlockMs = created.unlockMs;
  check("wallet restored and unlocked", created.unlockMs > 0, `unlock ${created.unlockMs} ms`);
  check("second wallet refused", await refused("createVault", { mnemonic: MNEMONIC, password: PASSWORD }));

  // ---- network + account discovery
  let t0 = Date.now();
  const net = await call("addNetwork", { rpcUrl: RPC, name: "devnet" });
  metrics.discoveryMs = Date.now() - t0;
  check("network handshake", net.chainId === 7777 && /^0x[0-9a-f]{64}$/.test(net.genesisHash), `chainId ${net.chainId}`);
  let st = await call("getState");
  const hd = st.accounts.filter((a) => a.type === "hd");
  check("discovery finds #0..#2 across unused #1 (gap limit 5)",
    hd.length === 3 && lc(hd[0].address) === vec("abandon-128s-acct0") && lc(hd[1].address) === vec("abandon-128s-acct1")
      && lc(hd[2].address) === vec("abandon-128s-acct2"), `${hd.length} accounts, ${metrics.discoveryMs} ms incl. 8 derivations`);
  check("stored vault holds no plaintext mnemonic", !JSON.stringify(await storage()).includes("abandon"));

  // ---- transfer from HD account #2
  const from2 = hd[2].address;
  await call("selectAccount", { address: from2 });
  const before = BigInt(await rpc("eth_getBalance", [RECIPIENT, "latest"]));
  const sent = await sendApproved({ to: RECIPIENT, value: AMOUNT.toString() });
  check("popup send shows fee and nonce before signing", /最高手续费/.test(sent.shown) && /Nonce/.test(sent.shown));
  metrics.signMs = sent.signMs;
  metrics.txSize = sent.size;
  check("send from selected account #2", lc(sent.from) === lc(from2), `sign ${sent.signMs} ms, ${sent.size} bytes`);
  check("confirm window shows the transaction as sent, with its hash", sentViews[0] === true);
  let receipt = null;
  for (let i = 0; i < 30 && !receipt; i++) { await new Promise((r) => setTimeout(r, 1000)); receipt = await call("getReceipt", { hash: sent.hash }); }
  check("included with status 1", receipt?.status === "0x1");
  const after = BigInt(await rpc("eth_getBalance", [RECIPIENT, "latest"]));
  check("recipient balance increased", after - before === AMOUNT);

  // ---- import a pqwallet keystore and send from it
  const ks = readFileSync(process.env.PQ_KEYSTORE, "utf8");
  const ksPass = readFileSync(process.env.PQ_KEYSTORE_PASSWORD_FILE, "utf8").trim();
  check("import with wrong keystore password refused", await refused("importKeystore", { keystore: ks, keystorePassword: "x", password: PASSWORD }));
  check("import with wrong wallet password refused", await refused("importKeystore", { keystore: ks, keystorePassword: ksPass, password: "wrong" }));
  t0 = Date.now();
  const imp = await call("importKeystore", { keystore: ks, keystorePassword: ksPass, password: PASSWORD });
  metrics.importMs = Date.now() - t0;
  check("keystore imported", lc(imp.address) === lc("0x" + JSON.parse(ks).address.replace(/^0x/, "")), `${imp.address}, ${metrics.importMs} ms`);
  check("duplicate import refused", await refused("importKeystore", { keystore: ks, keystorePassword: ksPass, password: PASSWORD }));
  const sent2 = await sendApproved({ to: RECIPIENT, value: "1", from: imp.address });
  receipt = null;
  for (let i = 0; i < 30 && !receipt; i++) { await new Promise((r) => setTimeout(r, 1000)); receipt = await call("getReceipt", { hash: sent2.hash }); }
  check("send from imported account", receipt?.status === "0x1" && lc(sent2.from) === lc(imp.address));

  // imported key survives lock/unlock (it lives in the re-encrypted vault)
  await call("lock");
  await call("unlock", { password: PASSWORD });
  st = await call("getState");
  check("imported account persists across lock/unlock", st.accounts.some((a) => a.type === "imported" && lc(a.address) === lc(imp.address)));

  // ---- export keystore of HD #0; the chain CLI reads it
  check("export with wrong wallet password refused", await refused("exportKeystore", { address: hd[0].address, password: "wrong", exportPassword: "x" }));
  const exported = await call("exportKeystore", { address: hd[0].address, password: PASSWORD, exportPassword: "export-pw" });
  const dir = mkdtempSync(join(tmpdir(), "pqw-export-"));
  writeFileSync(join(dir, "k.json"), exported);
  const cliAddr = execFileSync(process.env.PQ_CLI, ["address", "--key", join(dir, "k.json")], { encoding: "utf8" }).trim();
  check("exported keystore is readable by pqwallet CLI", lc(cliAddr).includes(vec("abandon-128s-acct0").slice(2)), cliAddr);

  // ---- backup
  check("reveal with wrong password refused", await refused("revealMnemonic", { password: "wrong" }));
  const rev = await call("revealMnemonic", { password: PASSWORD });
  check("reveal mnemonic", rev.mnemonic === MNEMONIC && rev.hasPassphrase === false);

  // ---- networks: second entry, switch, genesis check
  const net2 = await call("addNetwork", { rpcUrl: RPC_ALT, name: "devnet (localhost)" });
  st = await call("getState");
  check("second network added and selected", st.networks.length >= 2 && st.network.id === net2.id);
  await call("switchNetwork", { id: net.id });
  st = await call("getState");
  check("switch network", st.network.id === net.id);
  await page.evaluate(`chrome.storage.local.get("networks").then(({networks}) => {
    networks.find(n => n.id === ${JSON.stringify(net2.id)}).genesisHash = "0x" + "11".repeat(32);
    return chrome.storage.local.set({networks});
  })`);
  check("switch to a node with a different genesis is refused", await refused("switchNetwork", { id: net2.id }));
  await call("removeNetwork", { id: net2.id });
  check("remove network", (await call("getState")).networks.every((n) => n.id !== net2.id));

  // ---- add network from the popup form: empty field, address without scheme
  const addFromForm = async (rpcText) => {
    await page.evaluate(`(document.getElementById('net-name').value = "form", document.getElementById('net-rpc').value = ${JSON.stringify(rpcText)}, document.getElementById('btn-net-add').click(), 1)`);
    for (let i = 0; i < 100; i++) {
      const s = await page.evaluate("document.getElementById('status').textContent");
      if (/^(错误|已连接)/.test(s)) return s;
      await new Promise((r) => setTimeout(r, 100));
    }
    return page.evaluate("document.getElementById('status').textContent");
  };
  let msg = await addFromForm("");
  check("popup: empty RPC address gives a clear error", /请填写节点 RPC 地址/.test(msg) && !/Invalid URL/.test(msg), msg);
  msg = await addFromForm(RPC_ALT.replace(/^http:\/\//, ""));
  st = await call("getState");
  const formNet = st.networks.find((n) => n.name === "form");
  check("popup: address without http:// is accepted", /^已连接/.test(msg) && formNet?.rpcUrl === new URL(RPC_ALT).href, `${msg} ${formNet?.rpcUrl}`);
  await call("switchNetwork", { id: net.id });
  if (formNet) await call("removeNetwork", { id: formNet.id });

  // ---- copy address button in the account list
  await page.evaluate("location.reload(), 1");
  await new Promise((r) => setTimeout(r, 1500));
  st = await call("getState");
  await page.click("#accounts button.copy");
  let copied = "";
  for (let i = 0; i < 50 && !copied; i++) {
    copied = await page.evaluate("document.getElementById('status').textContent");
    if (!/^(已复制|错误)/.test(copied)) { copied = ""; await new Promise((r) => setTimeout(r, 100)); }
  }
  check("popup: copy button copies the full address", copied === `已复制地址 ${st.accounts[0].address}`, copied);

  // ---- remove imported, lock behaviour
  await call("removeImported", { address: imp.address, password: PASSWORD });
  st = await call("getState");
  check("remove imported account", !st.accounts.some((a) => a.type === "imported"));

  // ---- import from the page UI. The toolbar popup closes when the file dialog
  // opens, so it sends the user to popup.html?tab=settings#import in a tab.
  {
    const tab = await browser.openPage(base + "popup.html?tab=settings#import");
    const waitStatus = async () => {
      for (let i = 0; i < 300; i++) {
        const s = await tab.evaluate("document.getElementById('status').textContent");
        if (/^(错误|已导入)/.test(s)) return s;
        await new Promise((r) => setTimeout(r, 100));
      }
      return tab.evaluate("document.getElementById('status').textContent");
    };
    let shown = false;
    for (let i = 0; i < 50 && !shown; i++) { shown = await tab.evaluate("!document.getElementById('t-settings').hidden"); if (!shown) await new Promise((r) => setTimeout(r, 100)); }
    check("import page opens on the settings tab", shown);
    check("file chooser is not redirected outside the toolbar popup", await tab.evaluate("document.getElementById('ks-tab-note').hidden"));
    const fill = (extra) => tab.evaluate(`(document.getElementById('ks-password').value = ${JSON.stringify(ksPass)}, document.getElementById('ks-wallet-password').value = ${JSON.stringify(PASSWORD)}, ${extra}, 1)`);
    await tab.setFile("#ks-file", process.env.PQ_KEYSTORE);
    await fill("0");
    await tab.click("#btn-import");
    let s = await waitStatus();
    check("import keystore by choosing the file", /^已导入/.test(s) && (await call("getState")).accounts.some((a) => a.type === "imported"), s);
    await call("removeImported", { address: imp.address, password: PASSWORD });
    await tab.evaluate("(document.getElementById('status').textContent = '', 1)");
    await fill(`document.getElementById('ks-text').value = ${JSON.stringify(ks)}`);
    await tab.click("#btn-import");
    s = await waitStatus();
    check("import keystore by pasting its JSON", /^已导入/.test(s) && (await call("getState")).accounts.some((a) => a.type === "imported"), s);
    await call("removeImported", { address: imp.address, password: PASSWORD });
    await browser.closePage(tab);
  }
  await call("lock");
  check("signing refused while locked", await refused("sendTransaction", { to: RECIPIENT, value: "1" }));
  check("wrong password refused", await refused("unlock", { password: "wrong" }));
  const again = await call("unlock", { password: PASSWORD });
  metrics.unlockAgainMs = again.unlockMs;
  check("unlock again keeps 3 discovered accounts", (await call("getState")).accounts.length === 3, `${again.unlockMs} ms`);

  // ---- ERC-20 tokens: import qUSDT by contract address, balance, send
  const QUSDT = process.env.PQ_QUSDT;
  if (QUSDT) {
    const err = async (type, params) => call(type, params).then(() => "", (e) => e.message);
    check("token import: bad address refused", /格式不正确/.test(await err("addToken", { address: "0x1234" })));
    check("token import: address without a contract refused", /没有合约/.test(await err("addToken", { address: RECIPIENT })));
    const info = await call("addToken", { address: QUSDT });
    check("token import reads symbol and decimals", info.symbol === "qUSDT" && info.decimals === 18 && info.name === "Quantum USDT", JSON.stringify(info));
    check("token import: duplicate refused", /已在列表中/.test(await err("addToken", { address: QUSDT.toUpperCase().replace("0X", "0x") })));
    const bal = async (owner) => BigInt((await call("tokenBalances", { owner })).find((x) => x.symbol === "qUSDT").balance);
    const before = await bal(hd[0].address), rBefore = await bal(RECIPIENT);
    check("token balance shown for the account", before > 0n && before <= 500n * 10n ** 18n, String(before));
    const tsent = await sendApproved({ token: QUSDT, to: RECIPIENT, amount: (25n * 10n ** 17n).toString(), from: hd[0].address }, "sendToken");
    check("token transfer confirmation names the token and amount", /qUSDT/.test(tsent.shown) && /2\.5 qUSDT/.test(tsent.shown), tsent.shown.replace(/\s+/g, " ").slice(0, 200));
    let rc = null;
    for (let i = 0; i < 30 && !rc; i++) { await new Promise((r) => setTimeout(r, 1000)); rc = await call("getReceipt", { hash: tsent.hash }); }
    check("token transfer included; balances move by 2.5 qUSDT", rc?.status === "0x1" && await bal(hd[0].address) === before - 25n * 10n ** 17n && await bal(RECIPIENT) === rBefore + 25n * 10n ** 17n);
    check("token transfer: zero amount refused", /大于 0/.test(await err("sendToken", { token: QUSDT, to: RECIPIENT, amount: "0", from: hd[0].address })));
  }

  // ---- popup renders the account list
  await call("selectAccount", { address: hd[0].address });
  const popup = await browser.openPage(base + "popup.html");
  await new Promise((r) => setTimeout(r, 1500));
  check("popup lists accounts", await popup.evaluate(`[...document.querySelectorAll("#accounts .row")].some(r => r.title.includes(${JSON.stringify(hd[0].address)}))`));
  if (QUSDT) {
    const want = BigInt((await call("tokenBalances", { owner: hd[0].address })).find((x) => x.symbol === "qUSDT").balance);
    const frac = (want % 10n ** 18n).toString().padStart(18, "0").slice(0, 6).replace(/0+$/, "");
    const wantText = `${want / 10n ** 18n}${frac ? "." + frac : ""} qUSDT`;
    const tokensText = await popup.evaluate(`document.getElementById("tokens").textContent`);
    check("popup lists qUSDT with its balance", tokensText.includes(wantText), `${tokensText} / want ${wantText}`);
    check("send page offers qUSDT", await popup.evaluate(`[...document.getElementById("send-asset").options].some(o => o.textContent === "qUSDT")`));
  }

  // ---- built-in ABIs: PQ-Chain contract methods are decoded with names and values, on any address
  {
    const W = (h) => h.padStart(64, "0");
    const str = (txt) => { const h = Buffer.from(txt).toString("hex"); return W((h.length / 2).toString(16)) + h.padEnd(Math.ceil(h.length / 64) * 64, "0"); };
    const shownFor = async (data) => {
      const k = `__abi${sendNo++}`;
      await page.evaluate(`(window.${k} = chrome.runtime.sendMessage(${JSON.stringify({ target: "background", type: "sendTransaction", params: { to: RECIPIENT, data, from: hd[0].address } })}), 1)`);
      const w = await browser.waitForPage("/confirm.html");
      let text = "";
      for (let i = 0; i < 100 && !/调用/.test(text); i++) { text = await w.evaluate("document.getElementById('body').innerText").catch(() => ""); await new Promise((r) => setTimeout(r, 100)); }
      await w.evaluate("(document.getElementById('btn-reject').click(), 1)").catch(() => {});
      const r = await page.evaluate(`window.${k}`);
      return { text, rejected: !!r?.error };
    };
    // TokenFactory.createToken("Moon Coin", "MOON", 1000)
    const create = await shownFor("0x5b060530" + W("60") + W("a0") + W((1000).toString(16)) + str("Moon Coin") + str("MOON"));
    check("built-in ABI decodes TokenFactory.createToken with names and values",
      create.text.includes("createToken(string,string,uint256)") && create.text.includes('"Moon Coin"') && create.text.includes('"MOON"')
      && /supply（uint256）\s*1000/.test(create.text) && !/未知合约方法/.test(create.text) && create.rejected, create.text.replace(/\s+/g, " ").slice(0, 400));
    // ERC-721 setApprovalForAll(operator, true) is decoded and warned about
    const all = await shownFor("0xa22cb465" + W(RECIPIENT.slice(2).toLowerCase()) + W("1"));
    check("setApprovalForAll(true) is decoded with a warning", /setApprovalForAll\(address,bool\)/.test(all.text) && /approved（bool）\s*true/.test(all.text) && /全部 NFT/.test(all.text), all.text.replace(/\s+/g, " ").slice(0, 300));
    const unknown = await shownFor("0xdeadbeef" + W("1"));
    check("a method outside the built-in ABIs is still flagged as unknown", /未知合约方法/.test(unknown.text), unknown.text.replace(/\s+/g, " ").slice(-120));
  }

  // ---- a network that was never connected (like the built-in local devnet) connects on demand
  {
    const RPC_URL = process.env.PQ_RPC;
    const { networks } = await page.evaluate(`chrome.storage.local.get("networks")`);
    await page.evaluate(`chrome.storage.local.set({ networks: ${JSON.stringify([...networks, { id: "fresh", name: "fresh", rpcUrl: RPC_URL }])} })`);
    const n = await call("connectNetwork", { id: "fresh" });
    check("connectNetwork records chainId and genesis of a never-connected network", n.chainId === 7777 && /^0x[0-9a-f]{64}$/.test(n.genesisHash ?? ""), JSON.stringify(n).slice(0, 120));
    await page.evaluate(`chrome.storage.local.set({ networks: ${JSON.stringify([...networks, { id: "dead", name: "dead", rpcUrl: "http://127.0.0.1:9/" }])} })`);
    const why = await call("connectNetwork", { id: "dead" }).then(() => "", (e) => e.message);
    check("connectNetwork explains an unreachable node", /^无法连接 http:\/\/127\.0\.0\.1:9\//.test(why), why);
    await page.evaluate(`chrome.storage.local.set({ networks: ${JSON.stringify(networks)} })`);
  }
  // ---- Tab fills the suggested value into an empty field
  await popup.evaluate(`(document.querySelector("[data-tab=network]").click(), 1)`);
  const tabbed = await popup.evaluate(`(() => {
    const f = document.getElementById("net-name"), r = document.getElementById("net-rpc");
    f.value = ""; r.value = "";
    for (const el of [f, r]) el.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }));
    const out = [f.value, r.value];
    f.value = "keep"; f.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }));
    out.push(f.value); f.value = ""; r.value = "";
    return out;
  })()`);
  check("Tab in an empty field fills in the suggestion, typed text is kept", tabbed[0] === "PQ-Chain 测试网" && tabbed[1] === "http://127.0.0.1:8545" && tabbed[2] === "keep", JSON.stringify(tabbed));

  // ---- language: the browser here is Chinese ("auto"); switch to English and back
  check("UI follows the browser language (Chinese)", await popup.evaluate(`document.documentElement.lang === "zh-CN" && /发送/.test(document.querySelector('[data-tab=send]').textContent)`));
  await call("lock");
  await page.evaluate(`chrome.storage.local.set({ lang: "en" })`);
  const en = await browser.openPage(base + "popup.html");
  await new Promise((r) => setTimeout(r, 800));
  // Every static and generated string of the popup, hidden tabs included;
  // user-chosen network names may stay Chinese.
  const netNames = (await call("getState")).networks.map((n) => n.name).filter((n) => n !== "本地 devnet");
  const leftover = await en.evaluate(`(() => {
    let s = document.body.textContent;
    for (const n of ${JSON.stringify(netNames)}) s = s.split(n).join("");
    for (const el of document.querySelectorAll("[placeholder],[title],[aria-label],[alt]"))
      for (const a of ["placeholder", "title", "aria-label", "alt"]) s += " " + (el.getAttribute(a) ?? "");
    return (s.replace("中文", "").replace("语言 / Language", "").match(/[\\u4e00-\\u9fff][^\\n]{0,30}/g) ?? []).slice(0, 5);
  })()`);
  check("English UI: no Chinese text left in the popup", leftover.length === 0 && await en.evaluate(`document.documentElement.lang === "en" && document.querySelector('[data-tab=send]').textContent.includes("Send")`), JSON.stringify(leftover));
  const enErr = await call("addNetwork", { name: "x", rpcUrl: "" }).then(() => "", (e) => e.message);
  check("English UI: background errors in English", /^Enter the node's RPC address/.test(enErr), enErr);
  await page.evaluate(`chrome.storage.local.set({ lang: "zh" })`);
  const zhErr = await call("addNetwork", { name: "x", rpcUrl: "" }).then(() => "", (e) => e.message);
  check("switching back to Chinese", /^请填写节点 RPC 地址/.test(zhErr), zhErr);
  // ---- theme: 跟随系统 / 浅色 / 深色, applied to every open extension page
  const bg = (pg) => pg.evaluate(`getComputedStyle(document.documentElement).getPropertyValue("--bg").trim()`);
  await en.evaluate(`(document.getElementById("theme-select").value = "dark", document.getElementById("theme-select").dispatchEvent(new Event("change")), 1)`);
  await new Promise((r) => setTimeout(r, 300));
  const darkHere = await bg(en), darkOther = await bg(popup);
  await en.evaluate(`(document.getElementById("theme-select").value = "light", document.getElementById("theme-select").dispatchEvent(new Event("change")), 1)`);
  await new Promise((r) => setTimeout(r, 300));
  const light = await bg(popup);
  check("theme: dark and light can be chosen, other open pages follow", darkHere === "#1b1e29" && darkOther === "#1b1e29" && light === "#f2f4f7", `${darkHere} ${darkOther} ${light}`);
  await en.evaluate(`(window.pqTheme.set("auto"), 1)`);
  await browser.closePage(en);
  await call("unlock", { password: PASSWORD });

  // ---- delete wallet
  check("reset with wrong password refused", await refused("resetWallet", { password: "wrong" }));
  await call("resetWallet", { password: PASSWORD });
  st = await call("getState");
  const left = await storage();
  check("reset removes vault and accounts", !st.hasVault && !left.vault && !left.accounts && !left.imported);
} catch (e) {
  check("unexpected error", false, e.stack ?? e.message);
} finally {
  await browser.close();
}
console.log("METRICS " + JSON.stringify(metrics));
process.exit(fails ? 1 : 0);
