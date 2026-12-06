// Popup UI. It talks only to the service worker; it never sees keys.
const $ = (id) => document.getElementById(id);

async function call(type, params) {
  const r = await chrome.runtime.sendMessage({ target: "background", type, params });
  if (!r) throw new Error("no response");
  if (r.error) throw new Error(r.error);
  return r.ok;
}

function status(text) { $("status").textContent = text; }

async function busy(btn, label, fn) {
  btn.disabled = true;
  status(label);
  try { await fn(); } catch (e) { status("错误：" + e.message); } finally { btn.disabled = false; }
}

function show(view) {
  for (const v of ["setup", "locked", "main"]) $("v-" + v).hidden = v !== view;
}

async function render() {
  const s = await call("getState");
  $("net").textContent = s.network.chainId ? `${s.network.name} · chainId ${s.network.chainId}` : "未连接网络";
  if (!s.hasVault) return show("setup");
  if (!s.unlocked) return show("locked");
  show("main");
  $("rpc").value = s.network.rpcUrl;
  const box = $("accounts");
  box.replaceChildren();
  for (const [i, a] of s.accounts.entries()) {
    const div = document.createElement("div");
    div.className = "acct" + (i === s.selected ? " sel" : "");
    div.textContent = `#${a.index} ${a.address} · ${a.algName}`;
    div.title = a.path;
    div.onclick = async () => { await call("selectAccount", { index: i }); render(); };
    const bal = document.createElement("div");
    bal.className = "muted";
    call("getBalance", { address: a.address }).then((b) => { bal.textContent = `余额 ${b} wei`; }, () => {});
    div.append(bal);
    box.append(div);
  }
}

$("btn-new").onclick = () => busy($("btn-new"), "生成中…", async () => {
  $("mnemonic").value = await call("generateMnemonic", { words: 24 });
  status("");
});

$("btn-create").onclick = () => busy($("btn-create"), "正在加密钱包（Argon2id）…", async () => {
  const r = await call("createVault", { mnemonic: $("mnemonic").value, passphrase: $("passphrase").value, password: $("password").value });
  $("mnemonic").value = ""; $("passphrase").value = ""; $("password").value = "";
  status(`已创建，解锁耗时 ${r.unlockMs} ms`);
  await render();
});

$("btn-unlock").onclick = () => busy($("btn-unlock"), "解锁中…", async () => {
  const r = await call("unlock", { password: $("unlock-password").value });
  $("unlock-password").value = "";
  status(`已解锁（${r.unlockMs} ms）`);
  await render();
});

$("btn-net").onclick = () => busy($("btn-net"), "连接中…", async () => {
  const n = await call("setNetwork", { rpcUrl: $("rpc").value.trim() });
  status(`已连接 chainId ${n.chainId}`);
  await render();
});

$("btn-add").onclick = () => busy($("btn-add"), "派生账户中…", async () => { await call("addAccount"); await render(); status(""); });

$("btn-send").onclick = () => busy($("btn-send"), "签名中（SLH-DSA 约 2–4 秒）…", async () => {
  const r = await call("sendTransaction", { to: $("to").value.trim(), value: $("value").value.trim() });
  status(`已发送 ${r.hash}\n签名 ${r.signMs} ms，交易 ${r.size} 字节`);
});

$("btn-lock").onclick = () => busy($("btn-lock"), "", async () => { await call("lock"); await render(); });

render().catch((e) => status("错误：" + e.message));
