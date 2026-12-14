// Confirmation window for DApp requests. Shows exactly what will be signed;
// for transactions the signature is computed in the background while the user
// reads (pre-signing) and is discarded on reject.
import { animateQR, startScanner } from "./lib/qr.js";

const $ = (id) => document.getElementById(id);
const id = new URLSearchParams(location.search).get("id");
let req = null;
let chosen = null;
let submitted = false; // the polling re-render must not re-enable the buttons

async function call(type, params) {
  const r = await chrome.runtime.sendMessage({ target: "background", type, params });
  if (!r) throw new Error("后台无响应");
  if (r.error) throw new Error(r.error);
  return r.ok;
}

const KIND = { connect: "连接网站", tx: "发送交易", signTx: "签名交易（不广播）", message: "签名消息", switch: "切换网络", addChain: "添加网络" };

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
  anim = animateQR($("qr-canvas"), parts, { fps: 5, onFrame: (i, n) => { $("qr-frame").textContent = `第 ${i + 1}/${parts.length} 帧`; } });
  $("qr-request").value = parts.join("\n");
}

async function submitParts(lines) {
  let r = null;
  for (const line of lines.map((l) => l.trim()).filter(Boolean)) {
    r = await call("qrSubmit", { id, part: line });
    $("qr-progress").textContent = r.done ? "已收到完整签名，签名有效" : `已收到 ${r.solved}/${r.total} 段`;
    if (r.done) break;
  }
  if (r?.done) { stopScan?.(); stopScan = null; $("qr-video").hidden = true; await refresh(); }
  return r;
}

$("btn-paste").onclick = async () => {
  try { await submitParts($("qr-answer").value.split(/\s+/)); $("qr-answer").value = ""; }
  catch (e) { $("status").textContent = "错误：" + e.message; }
};
$("btn-scan").onclick = async () => {
  if (stopScan) { stopScan(); stopScan = null; $("qr-video").hidden = true; return; }
  try {
    $("qr-video").hidden = false;
    stopScan = await startScanner($("qr-video"), (text) => {
      if (/^ur:pq-signature\//i.test(text)) submitParts([text]).catch((e) => { $("status").textContent = "错误：" + e.message; });
    });
  } catch (e) {
    $("qr-video").hidden = true;
    $("status").textContent = "无法打开摄像头：" + e.message + "。可以改用粘贴签名文本。";
  }
};

function render() {
  $("kind").textContent = KIND[req.kind] ?? req.kind;
  $("origin").textContent = req.origin;
  $("unlock").hidden = req.unlocked;
  const body = $("body");
  body.replaceChildren();
  const v = req.view;
  if (req.kind === "connect") {
    if (!req.unlocked) { body.textContent = "解锁后选择要连接的账户。"; }
    else {
      body.append(Object.assign(document.createElement("p"), { textContent: "该网站将能看到你选择的账户地址和余额，并能请求你签名。它不能在未经你确认的情况下转账。" }));
      chosen ??= v.selected ?? v.accounts?.[0]?.address;
      for (const a of v.accounts ?? []) {
        const row = document.createElement("label");
        row.className = "acct-opt";
        const r = Object.assign(document.createElement("input"), { type: "radio", name: "acct", value: a.address, checked: a.address === chosen });
        r.onchange = () => { chosen = a.address; };
        const text = document.createElement("span");
        text.append(Object.assign(document.createElement("span"), { className: "tag", textContent: a.type === "imported" ? "导入" : `#${a.index}` }), document.createElement("br"), a.address);
        row.append(r, text);
        body.append(row);
      }
    }
  } else if (req.kind === "tx" || req.kind === "signTx") {
    const t = v.tx;
    if (!t) { body.textContent = req.unlocked ? "正在准备交易…" : "解锁后显示交易详情。"; }
    else {
      body.append(dl([
        ["网络", `${v.network.name}（chainId ${v.network.chainId}）`],
        ["发送方", t.from],
        [t.create ? "操作" : t.dataBytes ? "合约" : "接收方", t.create ? "部署新合约" : t.to],
        ["金额", coin(t.value)],
        ["调用", t.call ?? (t.dataBytes ? `${t.selector ?? ""}（${t.dataBytes} 字节数据）` : null)],
        ...(t.args ?? []),
        ["Gas 上限", t.gas],
        ["Gas 价格", `${t.gasPrice} wei`],
        ["最高手续费", coin(t.maxFee)],
        ["Nonce", String(t.nonce)],
        ["签名算法", "SLH-DSA-SHAKE-128s（约 8 KB）"],
      ]));
      if (t.warning) body.append(warn(t.warning));
      if (req.kind === "signTx") body.append(warn("签名后的交易会交给网站，网站可以在任何时候广播它。"));
    }
  } else if (req.kind === "message") {
    if (v.msgKind === "hash") {
      body.append(warn("盲签：网站要求签名一个 32 字节哈希，钱包无法显示它代表什么。只有在完全信任该网站时才确认。"));
      body.append(Object.assign(document.createElement("div"), { className: "msg", textContent: v.message }));
    } else {
      body.append(Object.assign(document.createElement("p"), { textContent: "网站请求你签名以下文本（不会产生交易，也不花费手续费）：" }));
      body.append(Object.assign(document.createElement("div"), { className: "msg", textContent: v.message }));
    }
    body.append(dl([["签名账户", v.from ?? "解锁后确定"], ["网络", v.network ? `${v.network.name}（chainId ${v.network.chainId}）` : null]]));
  } else if (req.kind === "switch") {
    body.append(dl([["当前网络", v.from], ["切换到", `${v.to}（chainId ${v.chainId}）`]]));
  } else if (req.kind === "addChain") {
    body.append(dl([["名称", v.name], ["chainId", String(v.chainId)], ["RPC", v.rpcUrl]]));
    body.append(warn("钱包会先连接该节点，确认它是 PQ-Chain 且 chainId 一致后才添加。只添加你信任的节点。"));
  }
  renderQR();
  const s = req.sign;
  $("sign").textContent = s.state === "qr" ? "等待二维码签名器的签名" + (s.progress ? `（${s.progress[0]}/${s.progress[1]} 段）` : "")
    : s.state === "signing" ? "正在后台预签名…（可以先阅读交易内容）"
    : s.state === "done" ? `签名已就绪（${s.ms} ms），确认后立即发送`
    : s.state === "error" ? "签名失败：" + s.error : "";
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
  catch (e) { $("status").textContent = "错误：" + e.message; }
  finally { $("btn-unlock").disabled = false; }
};
$("password").onkeydown = (e) => { if (e.key === "Enter") $("btn-unlock").click(); };

$("btn-approve").onclick = async () => {
  if (submitted) return;
  submitted = true;
  $("btn-approve").disabled = true;
  $("btn-reject").disabled = true;
  $("status").textContent = req.sign?.state === "signing" ? "等待签名完成后发送…" : "处理中…";
  try {
    const r = await call("resolvePending", { id, approve: true, account: chosen });
    finished = true;
    if (r?.sent) showSent(r); else window.close();
  } catch (e) {
    finished = true;
    $("status").textContent = "错误：" + e.message;
    // The request is over (nothing was sent); leave only a way out.
    $("btn-reject").hidden = true;
    $("btn-approve").textContent = "关闭";
    $("btn-approve").disabled = false;
    $("btn-approve").onclick = () => window.close();
  }
};

// The transaction is on the network: say so, then follow it into a block.
function showSent({ hash, network }) {
  document.body.classList.add("done");
  $("kind").textContent = "交易已发送";
  $("sent").hidden = false;
  $("sent-title").textContent = "交易已发送";
  $("sent-hash").textContent = hash;
  $("status").textContent = "";
  $("sign").textContent = network ? `已广播到 ${network}` : "";
  $("btn-copy-hash").onclick = async () => {
    await navigator.clipboard.writeText(hash);
    $("btn-copy-hash").textContent = "已复制";
  };
  const close = $("btn-approve");
  close.textContent = "关闭";
  close.disabled = false;
  close.onclick = () => window.close();
  close.focus();
  let tries = 0;
  const poll = async () => {
    try {
      const rc = await call("getReceipt", { hash });
      if (rc) {
        const ok = rc.status === "0x1", block = Number(rc.blockNumber);
        $("sent-state").textContent = ok ? `已打包进区块 #${block}` : `交易执行失败（区块 #${block}）`;
        $("sent-title").textContent = $("kind").textContent = ok ? "交易已完成" : "交易执行失败";
        $("sent").classList.toggle("failed", !ok);
        return;
      }
    } catch { /* node busy: keep trying */ }
    if (++tries < 120) setTimeout(poll, 1000);
    else $("sent-state").textContent = "两分钟内未打包，可稍后在账户中查看";
  };
  poll();
}
$("btn-reject").onclick = async () => {
  try { await call("resolvePending", { id, approve: false }); } finally { window.close(); }
};

await refresh();
// Polling also keeps the service worker alive while this window is open.
setInterval(refresh, 700);
