// Confirmation window for DApp requests. Shows exactly what will be signed;
// for transactions the signature is computed in the background while the user
// reads (pre-signing) and is discarded on reject.
import { animateQR, startScanner } from "./lib/qr.js";
import { t, ready as i18nReady, translateDOM } from "./lib/i18n.js";

const $ = (id) => document.getElementById(id);
const id = new URLSearchParams(location.search).get("id");
let req = null;
let chosen = null;
let submitted = false; // the polling re-render must not re-enable the buttons

async function call(type, params) {
  const r = await chrome.runtime.sendMessage({ target: "background", type, params });
  if (!r) throw new Error(t("后台无响应"));
  if (r.error) throw new Error(r.error);
  return r.ok;
}

const KIND = { connect: "连接网站", tx: "发送交易", signTx: "签名交易（不广播）", message: "签名消息", switch: "切换网络", addChain: "添加网络" };
const err = (e) => t("错误：{0}", e.message);
// A centred spinner with a line of text, while data is on its way.
function loading(text) {
  const d = Object.assign(document.createElement("div"), { className: "loading" });
  d.append(Object.assign(document.createElement("span"), { className: "spinner" }), Object.assign(document.createElement("span"), { textContent: text }));
  return d;
}

function coin(wei) {
  const w = BigInt(wei);
  const frac = (w % 10n ** 18n).toString().padStart(18, "0").replace(/0+$/, "");
  return `${w / 10n ** 18n}${frac ? "." + frac : ""} PQC`;
}
function dl(rows) {
  const d = document.createElement("dl");
  for (const [k, v] of rows) {
    if (v == null) continue;
    d.append(Object.assign(document.createElement("dt"), { textContent: k }), Object.assign(document.createElement("dd"), { textContent: v }));
  }
  return d;
}
function warn(text) { return Object.assign(document.createElement("div"), { className: "warn", textContent: text }); }

// ---- offline QR signer ----
let anim = null;
let stopScan = null;
let qrShown = null;

function renderQR() {
  const parts = req.view.qrParts;
  $("qr").hidden = !parts;
  if (!parts || qrShown === parts) return;
  qrShown = parts;
  anim?.stop();
  anim = animateQR($("qr-canvas"), parts, { fps: 5, onFrame: (i, n) => { $("qr-frame").textContent = t("第 {0}/{1} 帧", i + 1, parts.length); } });
  $("qr-request").value = parts.join("\n");
}

async function submitParts(lines) {
  let r = null;
  for (const line of lines.map((l) => l.trim()).filter(Boolean)) {
    r = await call("qrSubmit", { id, part: line });
    $("qr-progress").textContent = r.done ? t("已收到完整签名，签名有效") : t("已收到 {0}/{1} 段", r.solved, r.total);
    $("qr-progress").classList.toggle("working", !r.done);
    if (r.done) break;
  }
  if (r?.done) { stopScan?.(); stopScan = null; $("qr-video").hidden = true; await refresh(); }
  return r;
}

$("btn-paste").onclick = async () => {
  try { await submitParts($("qr-answer").value.split(/\s+/)); $("qr-answer").value = ""; }
  catch (e) { $("status").textContent = err(e); }
};
$("btn-scan").onclick = async () => {
  if (stopScan) { stopScan(); stopScan = null; $("qr-video").hidden = true; return; }
  try {
    $("qr-video").hidden = false;
    stopScan = await startScanner($("qr-video"), (text) => {
      if (/^ur:pq-signature\//i.test(text)) submitParts([text]).catch((e) => { $("status").textContent = err(e); });
    });
  } catch (e) {
    $("qr-video").hidden = true;
    $("status").textContent = t("无法打开摄像头：{0}。可以改用粘贴签名文本。", e.message);
  }
};

function render() {
  $("kind").textContent = t(KIND[req.kind] ?? req.kind);
  $("origin").textContent = t(req.origin);
  $("unlock").hidden = req.unlocked;
  const body = $("body");
  body.replaceChildren();
  const v = req.view;
  if (req.kind === "connect") {
    if (!req.unlocked) { body.textContent = t("解锁后选择要连接的账户。"); }
    else {
      body.append(Object.assign(document.createElement("p"), { textContent: t("该网站将能看到你选择的账户地址和余额，并能请求你签名。它不能在未经你确认的情况下转账。") }));
      chosen ??= v.selected ?? v.accounts?.[0]?.address;
      for (const a of v.accounts ?? []) {
        const row = document.createElement("label");
        row.className = "acct-opt";
        const r = Object.assign(document.createElement("input"), { type: "radio", name: "acct", value: a.address, checked: a.address === chosen });
        r.onchange = () => { chosen = a.address; };
        const text = document.createElement("span");
        text.append(Object.assign(document.createElement("span"), { className: "tag", textContent: a.type === "imported" ? t("已导入") : `#${a.index}` }), document.createElement("br"), a.address);
        row.append(r, text);
        body.append(row);
      }
    }
  } else if (req.kind === "tx" || req.kind === "signTx") {
    const tx = v.tx;
    if (!tx) { if (req.unlocked) body.append(loading(t("正在准备交易…"))); else body.textContent = t("解锁后显示交易详情。"); }
    else {
      body.append(dl([
        [t("网络"), t("{0}（chainId {1}）", v.network.name, v.network.chainId)],
        [t("发送方"), tx.from],
        tx.token ? [t("代币合约"), `${tx.token.symbol}（${tx.token.address}）`]
          : [t(tx.create ? "操作" : tx.dataBytes ? "合约" : "接收方"), tx.create ? t("部署新合约") : tx.to],
        ...(tx.token && tx.value === "0" ? [] : [[t("金额"), coin(tx.value)]]),
        [t("调用"), tx.call ?? (tx.dataBytes ? t("{0}（{1} 字节数据）", tx.selector ?? "", tx.dataBytes) : null)],
        ...(tx.args ?? []).map(([k, val]) => [t(k), val]),
        [t("Gas 上限"), tx.gas],
        [t("Gas 价格"), `${tx.gasPrice} wei`],
        [t("最高手续费"), coin(tx.maxFee)],
        ["Nonce", String(tx.nonce)],
        [t("签名算法"), t("SLH-DSA-SHAKE-128s（约 8 KB）")],
      ]));
      if (tx.warning) body.append(warn(tx.warning));
      if (req.kind === "signTx") body.append(warn(t("签名后的交易会交给网站，网站可以在任何时候广播它。")));
    }
  } else if (req.kind === "message") {
    if (v.msgKind === "hash") {
      body.append(warn(t("盲签：网站要求签名一个 32 字节哈希，钱包无法显示它代表什么。只有在完全信任该网站时才确认。")));
      body.append(Object.assign(document.createElement("div"), { className: "msg", textContent: v.message }));
    } else {
      body.append(Object.assign(document.createElement("p"), { textContent: t("网站请求你签名以下文本（不会产生交易，也不花费手续费）：") }));
      body.append(Object.assign(document.createElement("div"), { className: "msg", textContent: v.message }));
    }
    body.append(dl([[t("签名账户"), v.from ?? t("解锁后确定")], [t("网络"), v.network ? t("{0}（chainId {1}）", v.network.name, v.network.chainId) : null]]));
  } else if (req.kind === "switch") {
    body.append(dl([[t("当前网络"), v.from], [t("切换到"), t("{0}（chainId {1}）", v.to, v.chainId)]]));
  } else if (req.kind === "addChain") {
    body.append(dl([[t("名称"), v.name], ["chainId", String(v.chainId)], ["RPC", v.rpcUrl]]));
    body.append(warn(t("钱包会先连接该节点，确认它是 PQ-Chain 且 chainId 一致后才添加。只添加你信任的节点。")));
  }
  renderQR();
  const s = req.sign;
  $("sign").textContent = s.state === "qr" ? t("等待二维码签名器的签名") + (s.progress ? t("（{0}/{1} 段）", s.progress[0], s.progress[1]) : "")
    : s.state === "signing" ? t("正在后台预签名…（可以先阅读交易内容）")
    : s.state === "done" ? t("签名已就绪（{0} ms），确认后立即发送", s.ms)
    : s.state === "error" ? t("签名失败：{0}", s.error) : "";
  $("sign").classList.toggle("working", s.state === "qr" || s.state === "signing");
  $("sign").classList.toggle("ready", s.state === "done");
  $("sign").classList.toggle("failed", s.state === "error");
  $("btn-approve").disabled = submitted || !req.unlocked || (req.view.qrParts && s.state !== "done");
  $("btn-reject").disabled = submitted;
}

let finished = false; // approved: the window now shows the outcome
async function refresh() {
  if (finished) return;
  try { req = await call("getPending", { id }); render(); }
  catch (e) { $("status").textContent = e.message; $("btn-approve").disabled = true; }
}

$("btn-unlock").onclick = async () => {
  $("btn-unlock").disabled = true;
  try { await call("unlockPending", { id, password: $("password").value }); $("password").value = ""; await refresh(); }
  catch (e) { $("status").textContent = err(e); }
  finally { $("btn-unlock").disabled = false; }
};
$("password").onkeydown = (e) => { if (e.key === "Enter") $("btn-unlock").click(); };

$("btn-approve").onclick = async () => {
  if (submitted) return;
  submitted = true;
  $("btn-approve").disabled = true;
  $("btn-reject").disabled = true;
  $("status").textContent = req.sign?.state === "signing" ? t("等待签名完成后发送…") : t("处理中…");
  $("status").classList.add("working");
  $("btn-approve").classList.add("busy");
  try {
    const r = await call("resolvePending", { id, approve: true, account: chosen });
    finished = true;
    $("status").classList.remove("working");
    $("btn-approve").classList.remove("busy");
    if (r?.sent) showSent(r); else window.close();
  } catch (e) {
    finished = true;
    $("status").classList.remove("working");
    $("btn-approve").classList.remove("busy");
    $("status").textContent = err(e);
    // The request is over (nothing was sent); leave only a way out.
    $("btn-reject").hidden = true;
    $("btn-approve").textContent = t("关闭");
    $("btn-approve").disabled = false;
    $("btn-approve").onclick = () => window.close();
  }
};

// The transaction is on the network: say so, then follow it into a block.
function showSent({ hash, network }) {
  document.body.classList.add("done");
  $("kind").textContent = t("交易已发送");
  $("sent").hidden = false;
  $("sent-title").textContent = t("交易已发送");
  $("sent-hash").textContent = hash;
  $("status").textContent = "";
  $("sign").textContent = network ? t("已广播到 {0}", network) : "";
  $("btn-copy-hash").onclick = async () => {
    await navigator.clipboard.writeText(hash);
    $("btn-copy-hash").textContent = t("已复制");
  };
  const close = $("btn-approve");
  close.textContent = t("关闭");
  close.disabled = false;
  close.onclick = () => window.close();
  close.focus();
  let tries = 0;
  const poll = async () => {
    try {
      const rc = await call("getReceipt", { hash });
      if (rc) {
        const ok = rc.status === "0x1", block = Number(rc.blockNumber);
        $("sent-state").textContent = ok ? t("已打包进区块 #{0}", block) : t("交易执行失败（区块 #{0}）", block);
        $("sent-state").classList.remove("working");
        $("sent-title").textContent = $("kind").textContent = ok ? t("交易已完成") : t("交易执行失败");
        $("sent").classList.toggle("failed", !ok);
        return;
      }
    } catch { /* node busy: keep trying */ }
    if (++tries < 120) setTimeout(poll, 1000);
    else { $("sent-state").textContent = t("两分钟内未打包，可稍后在账户中查看"); $("sent-state").classList.remove("working"); }
  };
  poll();
}
$("btn-reject").onclick = async () => {
  try { await call("resolvePending", { id, approve: false }); } finally { window.close(); }
};

await i18nReady;
translateDOM();
await refresh();
// Polling also keeps the service worker alive while this window is open.
setInterval(refresh, 700);
