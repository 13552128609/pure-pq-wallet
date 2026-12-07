// M3 end-to-end: a web page (examples/dapp) uses the wallet through
// window.pqchain / EIP-6963, ethers v6 BrowserProvider and sdk/pqbrowser.js.
// Confirmation windows are approved or rejected over CDP like a user would.
//
//   BROWSER=chrome|firefox PQ_RPC=... PQ_TOKEN=0x.. PQ_VERIFIER=0x.. node test/e2e_dapp.mjs
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { launchBrowser } from "./browser.mjs";
import { serveDapp } from "./serve.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const RPC = process.env.PQ_RPC ?? "http://127.0.0.1:18660";
const DAPP_PORT = Number(process.env.PQ_DAPP_PORT ?? 18661);
const ETHERS = process.env.PQ_ETHERS_BROWSER ?? join(ROOT, "../pure-pq-chain/sdk/js/node_modules/ethers/dist/ethers.js");
const TOKEN = process.env.PQ_TOKEN;
const VERIFIER = process.env.PQ_VERIFIER;
const MNEMONIC = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const PASSWORD = "correct horse battery staple";
const RECIPIENT = "0x000000000000000000000000000000000000bEEF";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let fails = 0;
const metrics = {};
function check(name, ok, detail = "") {
  console.log(`${ok ? "PASS" : "FAIL"}: ${name}${detail ? " (" + detail + ")" : ""}`);
  if (!ok) fails++;
}

const server = await serveDapp({ root: ROOT, ethersFile: ETHERS, port: DAPP_PORT });
const browser = await launchBrowser();

// Wait for the next confirmation window, then act on it like a user.
async function confirmWindow({ approve = true, waitMs = 0, password = null, expectKind = null } = {}) {
  const ev = (await browser.waitForPage("/confirm.html")).evaluate;
  for (let i = 0; i < 100; i++) {
    try { if (await ev("document.getElementById('kind').textContent") !== "") break; } catch { /* loading */ }
    await sleep(100);
  }
  const view = await ev(`({ kind: document.getElementById('kind').textContent, origin: document.getElementById('origin').textContent,
    body: document.getElementById('body').innerText, locked: !document.getElementById('unlock').hidden })`);
  if (expectKind && view.kind !== expectKind) throw new Error(`expected ${expectKind}, got ${view.kind}`);
  if (password) {
    await ev(`(document.getElementById('password').value = ${JSON.stringify(password)}, document.getElementById('btn-unlock').click(), 1)`);
    for (let i = 0; i < 300; i++) { // unlock (Argon2id 64 MiB) + preparing the tx can take seconds under load
      const done = await ev("document.getElementById('unlock').hidden && !/解锁后|正在准备/.test(document.getElementById('body').innerText)");
      if (done) break;
      await sleep(100);
    }
    view.afterUnlock = await ev("document.getElementById('body').innerText");
  }
  if (waitMs) await sleep(waitMs);
  view.signLine = await ev("document.getElementById('sign').textContent");
  const t0 = Date.now();
  await ev(`(document.getElementById(${JSON.stringify(approve ? "btn-approve" : "btn-reject")}).click(), 1)`).catch(() => {});
  view.clickedAt = t0;
  return view;
}

try {
  metrics.browser = browser.product;
  console.log("browser:", browser.product);
  const base = await browser.loadExtension(process.env.PQ_EXT_DIR ?? join(ROOT, "extension"));
  const ext = await browser.openPage(base + "popup.html");
  const call = async (type, params = {}) => {
    const r = await ext.evaluate(`chrome.runtime.sendMessage(${JSON.stringify({ target: "background", type, params })})`);
    if (r?.error) throw new Error(r.error);
    return r.ok;
  };
  await call("createVault", { mnemonic: MNEMONIC, password: PASSWORD, restore: false });
  await call("addNetwork", { rpcUrl: RPC, name: "devnet" });
  const st = await call("getState");
  const acct0 = st.accounts[0].address;

  const page = await browser.openPage(`http://127.0.0.1:${DAPP_PORT}/`);
  const dapp = page.evaluate;
  for (let i = 0; i < 100; i++) { if (await dapp("typeof window.app === 'object'")) break; await sleep(100); }
  // run(expr) starts a promise in the page without blocking; result(name) awaits it.
  const run = (name, expr) => dapp(`(window.${name} = (${expr}).then(v => ({ ok: v }), e => ({ err: { message: e.message, code: e.code, shortMessage: e.shortMessage, info: e.info?.error ?? e.error ?? null } })), 1)`);
  const result = (name) => dapp(`window.${name}`);

  // ---- discovery and read-only access
  const info = await dapp("app.discover()");
  check("EIP-6963 announces PQ Wallet", info?.name === "PQ Wallet" && info.rdns === "org.wanchain.pqwallet");
  check("window.pqchain is the provider", await dapp("window.pqchain.isPQWallet === true && Object.isFrozen(window.pqchain)"));
  check("eth_chainId without connecting", await dapp("app.raw('eth_chainId')") === "0x1e61");
  check("eth_accounts is empty before connecting", (await dapp("app.raw('eth_accounts')")).length === 0);
  const r0 = await dapp("app.raw('eth_sendTransaction', [{to: '0x000000000000000000000000000000000000bEEF'}]).catch(e => e.code)");
  check("unconnected site cannot request a transaction", r0 === 4100, `code ${r0}`);
  const r1 = await dapp("app.raw('personal_sign', ['0x00', '0x00']).catch(e => e.code)");
  const rr = await dapp("app.raw('eth_blockNumber').catch(e => e.code)");
  check("unconnected site cannot use the wallet's node (4100)", rr === 4100, `code ${rr}`);
  check("personal_sign is unsupported (4200)", r1 === 4200);

  // ---- connect
  await run("pConnect", "app.connect()");
  const cv = await confirmWindow({ expectKind: "连接网站" });
  check("connect confirmation shows the site origin", cv.origin === `http://127.0.0.1:${DAPP_PORT}`, cv.origin);
  const conn = await result("pConnect");
  check("connected account is the selected one", conn.ok === acct0, conn.ok ?? JSON.stringify(conn.err));

  // ---- review regressions (M4 security review)
  const nets0 = (await call("getState")).networks.length;
  await run("pAdd", `app.raw('wallet_addEthereumChain', [{ chainId: '0x3e7', chainName: '本地 devnet', rpcUrls: [${JSON.stringify(RPC.replace("127.0.0.1", "localhost"))}] }])`);
  await confirmWindow({ expectKind: "添加网络" });
  const add = await result("pAdd");
  const stA = await call("getState");
  check("addEthereumChain whose node reports another chainId is not saved and does not switch",
    !!add.err && stA.networks.length === nets0 && stA.network.chainId === 7777, add.err?.message ?? "");
  const badData = await dapp(`app.raw('eth_sendTransaction', [{ to: ${JSON.stringify(RECIPIENT)}, data: 'a9059cbb' }]).catch(e => e.code)`);
  check("data without 0x prefix is refused (-32602)", badData === -32602);
  await run("pBusy", `app.send(${JSON.stringify(RECIPIENT)}, "0.0001")`);
  const busyWin = await browser.waitForPage("/confirm.html"); // the first request now holds the site's slot
  const busy = await dapp(`Promise.race([app.raw('eth_sendTransaction', [{ to: ${JSON.stringify(RECIPIENT)} }]).catch(e => e.code),
    new Promise(r => setTimeout(() => r("timeout"), 10000))])`);
  check("second request while one is pending is refused (-32002)", busy === -32002, `code ${busy}`);
  await busyWin.evaluate("(document.getElementById('btn-reject').click(), 1)").catch(() => {});
  await result("pBusy");
  const word = (h) => h.replace(/^0x/, "").toLowerCase().padStart(64, "0");
  const tfData = "0x23b872dd" + word(acct0) + word(RECIPIENT) + word((5n).toString(16));
  await run("pTF", `app.raw('pq_signTransaction', [{ from: ${JSON.stringify(acct0)}, to: ${JSON.stringify(TOKEN ?? RECIPIENT)}, data: ${JSON.stringify(tfData)}, gas: '0x30000' }])`);
  const tf = await confirmWindow({ approve: false });
  check("transferFrom shows from, to and amount", tf.body.includes("转出方") && tf.body.toLowerCase().includes(RECIPIENT.toLowerCase()) && tf.body.includes("5（最小单位）"));
  await result("pTF");

  // ---- native transfer with pre-signing: the user reads for 6 s, then approves
  await run("pSend", `app.send(${JSON.stringify(RECIPIENT)}, "0.001")`);
  const sv = await confirmWindow({ waitMs: 6000, expectKind: "发送交易" });
  check("transaction confirmation shows amount and recipient", sv.body.includes("0.001 PQC") && sv.body.toLowerCase().includes(RECIPIENT.toLowerCase()));
  check("signature ready before the user approved (pre-signed)", sv.signLine.includes("签名已就绪"), sv.signLine);
  const sent = await result("pSend");
  check("ethers sendTransaction + wait() succeed", sent.ok?.status === 1, JSON.stringify(sent.err ?? sent.ok?.block));
  const ps = await call("lastPresign");
  metrics.presign = ps;
  check("after approve nothing waits for signing", ps.waitedAfterApproveMs === 0, `sign ${ps.signMs} ms, approve→signed ${ps.approveToSignedMs} ms`);

  // approve immediately: the remaining signing time is waited for, then sent
  await run("pSend2", `app.send(${JSON.stringify(RECIPIENT)}, "0.002")`);
  await confirmWindow({ waitMs: 0 });
  const sent2 = await result("pSend2");
  const ps2 = await call("lastPresign");
  check("immediate approve waits for the signature, then sends", sent2.ok?.status === 1, `waited ${ps2.waitedAfterApproveMs} ms after approve`);

  // ---- reject
  await run("pRej", `app.send(${JSON.stringify(RECIPIENT)}, "1")`);
  await confirmWindow({ approve: false });
  const rej = await result("pRej");
  const rejCode = rej.err?.info?.code ?? rej.err?.code;
  check("rejected transaction returns 4001", rejCode === 4001 || rej.err?.code === "ACTION_REJECTED", `${rej.err?.code} / ${rejCode}`);

  // ---- ERC-20 transfer via ethers.Contract
  if (TOKEN) {
    const before = BigInt(await dapp(`app.tokenBalance(${JSON.stringify(TOKEN)}, ${JSON.stringify(RECIPIENT)})`));
    await run("pTok", `app.tokenTransfer(${JSON.stringify(TOKEN)}, ${JSON.stringify(RECIPIENT)}, "2.5")`);
    const tv = await confirmWindow({});
    check("token transfer is decoded in the confirmation", tv.body.includes("transfer(address,uint256)"), "");
    const tok = await result("pTok");
    const after = BigInt(await dapp(`app.tokenBalance(${JSON.stringify(TOKEN)}, ${JSON.stringify(RECIPIENT)})`));
    check("ERC-20 transfer through the wallet", tok.ok?.status === 1 && after - before === 25n * 10n ** 17n, `${after - before}`);
  } else check("ERC-20 transfer (PQ_TOKEN not set)", false);

  // ---- PQ message signature verified by a contract through the 0x…0901 precompile
  if (VERIFIER) {
    await run("pMsg", `app.signAndVerify("登录 PQ DApp 示例 · nonce 42", ${JSON.stringify(VERIFIER)})`);
    const mv = await confirmWindow({ expectKind: "签名消息" });
    check("message shown as text", mv.body.includes("登录 PQ DApp 示例 · nonce 42"));
    const m = await result("pMsg");
    check("contract verifies the PQ message signature", m.ok?.ok === true && m.ok?.bad === false && m.ok?.sameHash === true,
      JSON.stringify(m.ok ?? m.err));
  } else check("message verification (PQ_VERIFIER not set)", false);

  // blind hash signing shows a warning
  await run("pHash", `app.raw('pq_signMessage', [{ message: '0x' + '11'.repeat(32), kind: 'hash' }])`);
  const hv = await confirmWindow({ approve: false });
  check("blind hash signing is flagged", hv.body.includes("盲签"));
  await result("pHash");

  // ---- sign without broadcasting, then the DApp broadcasts
  await run("pSignOnly", `app.signTxOnly(${JSON.stringify(RECIPIENT)}, "0.003")`);
  await confirmWindow({ expectKind: "签名交易（不广播）" });
  const so = await result("pSignOnly");
  check("pq_signTransaction returns a signed raw tx", /^0x[0-9a-f]+$/.test(so.ok?.raw ?? "") && so.ok.size > 7856, `${so.ok?.size} bytes`);
  const bh = await dapp(`app.raw('eth_sendRawTransaction', [${JSON.stringify(so.ok?.raw)}])`);
  check("DApp can broadcast it", bh?.toLowerCase() === so.ok?.hash?.toLowerCase());

  // ---- capabilities / public key
  const caps = await dapp("app.raw('pq_getCapabilities')");
  check("pq_getCapabilities", caps.algorithms?.[0] === "SLH-DSA-SHAKE-128s" && caps.methods.includes("pq_signMessage"));
  const pk = await dapp(`app.raw('pq_getPublicKey', [${JSON.stringify(acct0)}])`);
  check("pq_getPublicKey", pk.publicKey?.length === 66 && pk.address === acct0);
  const sw = await dapp("app.raw('wallet_switchEthereumChain', [{ chainId: '0x1' }]).catch(e => e.code)");
  check("switch to an unknown chain returns 4902", sw === 4902);

  // ---- locked wallet: events, unlock from the confirmation window
  await call("lock");
  await sleep(500);
  check("eth_accounts is empty while locked", (await dapp("app.raw('eth_accounts')")).length === 0);
  check("site got accountsChanged([]) on lock", await dapp("app.events.some(e => e.accountsChanged && e.accountsChanged.length === 0)"));
  await run("pLocked", `app.send(${JSON.stringify(RECIPIENT)}, "0.004")`);
  const lv = await confirmWindow({ password: PASSWORD, waitMs: 5000 });
  check("confirmation asks to unlock, then shows the transaction", lv.locked && lv.afterUnlock.toLowerCase().includes(RECIPIENT.toLowerCase()));
  const lr = await result("pLocked");
  check("transaction after unlock-in-confirmation succeeds", lr.ok?.status === 1, JSON.stringify(lr.err ?? ""));

  // ---- closing the window rejects
  await run("pClose", `app.send(${JSON.stringify(RECIPIENT)}, "5")`);
  await browser.closePage(await browser.waitForPage("/confirm.html"));
  const cl = await result("pClose");
  check("closing the confirmation window rejects", (cl.err?.info?.code ?? cl.err?.code) === 4001 || cl.err?.code === "ACTION_REJECTED");

  // ---- disconnect the site from the wallet
  const sites = await call("connectedSites");
  check("connected sites list", sites.length === 1 && sites[0].origin === `http://127.0.0.1:${DAPP_PORT}`);
  await call("disconnectSite", { origin: sites[0].origin });
  check("after disconnect eth_accounts is empty", (await dapp("app.raw('eth_accounts')")).length === 0);
} catch (e) {
  check("unexpected error", false, e.stack ?? e.message);
} finally {
  await browser.close();
  server.close();
}
console.log("METRICS " + JSON.stringify(metrics));
process.exit(fails ? 1 : 0);
