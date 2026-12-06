// Confirmation window for DApp requests. Shows exactly what will be signed;
// for transactions the signature is computed in the background while the user
// reads (pre-signing) and is discarded on reject.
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
        row.append(r, document.createTextNode(`${a.address}${a.type === "imported" ? "（导入）" : ` #${a.index}`}`));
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
        [t.create ? "操作" : "接收方", t.create ? "部署新合约" : t.to],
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
  const s = req.sign;
  $("sign").textContent = s.state === "signing" ? "正在后台预签名…（可以先阅读交易内容）"
    : s.state === "done" ? `签名已就绪（${s.ms} ms），确认后立即发送`
    : s.state === "error" ? "签名失败：" + s.error : "";
  $("btn-approve").disabled = submitted || !req.unlocked;
  $("btn-reject").disabled = submitted;
}

async function refresh() {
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
  try { await call("resolvePending", { id, approve: true, account: chosen }); window.close(); }
  catch (e) { $("status").textContent = "错误：" + e.message; }
};
$("btn-reject").onclick = async () => {
  try { await call("resolvePending", { id, approve: false }); } finally { window.close(); }
};

await refresh();
// Polling also keeps the service worker alive while this window is open.
setInterval(refresh, 700);
