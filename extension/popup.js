// Popup UI. It talks only to the service worker and never holds keys. The
// mnemonic appears here only while the user creates a wallet or explicitly
// reveals it for backup.
import { parseRpcUrl } from "./lib/rpcurl.js";
import { drawQR } from "./lib/qr.js";
import { t, ready as i18nReady, translateDOM, getLangPref, setLangPref } from "./lib/i18n.js";
import { parseUnits, formatUnits } from "./lib/erc20.js";

const $ = (id) => document.getElementById(id);

async function call(type, params) {
  const r = await chrome.runtime.sendMessage({ target: "background", type, params });
  if (!r) throw new Error(t("后台无响应"));
  if (r.error) throw new Error(r.error);
  return r.ok;
}

function status(text, isError = false, working = false) {
  $("status").textContent = text;
  $("status").classList.toggle("error", isError);
  $("status").classList.toggle("working", working && !!text);
}
const statusError = (e) => status(t("错误：{0}", e.message), true);

// busy(btn, label, fn): run fn with the button disabled and spinning, the
// label shown as an in-progress status until fn reports its own result.
async function busy(btn, label, fn) {
  btn.disabled = true;
  btn.classList.add("busy");
  status(label, false, true);
  try { await fn(); } catch (e) { statusError(e); } finally {
    btn.disabled = false;
    btn.classList.remove("busy");
    $("status").classList.remove("working");
  }
}

function show(view) {
  for (const v of ["setup", "locked", "main"]) $("v-" + v).hidden = v !== view;
}

// PQC has 18 decimals.
function parseCoin(s) {
  const m = /^\s*(\d+)(?:\.(\d{0,18}))?\s*$/.exec(s);
  if (!m) throw new Error(t("金额格式不正确"));
  return (BigInt(m[1]) * 10n ** 18n + BigInt((m[2] ?? "").padEnd(18, "0") || "0")).toString();
}
function formatCoin(wei) {
  const w = BigInt(wei);
  const whole = w / 10n ** 18n;
  const frac = (w % 10n ** 18n).toString().padStart(18, "0").replace(/0+$/, "");
  return frac ? `${whole}.${frac.slice(0, 6)}` : `${whole}`;
}
function short(a) { return a.slice(0, 8) + "…" + a.slice(-6); }

function setTab(group, name) {
  for (const b of document.querySelectorAll(`[data-${group}]`)) b.classList.toggle("on", b.dataset[group] === name);
}

// ------------------------------------------------------------------ setup --

let mode = "new";
let newWords = [];
let confirmIndex = 0;

for (const b of document.querySelectorAll("[data-mode]")) {
  b.onclick = () => {
    mode = b.dataset.mode;
    setTab("mode", mode);
    $("setup-new").hidden = mode !== "new";
    $("setup-restore").hidden = mode !== "restore";
    $("btn-create").textContent = mode === "new" ? t("创建钱包") : t("恢复钱包");
  };
}

function renderWords(ol, words) {
  ol.replaceChildren(...words.map((w) => Object.assign(document.createElement("li"), { textContent: w })));
}

$("btn-gen").onclick = () => busy($("btn-gen"), t("生成中…"), async () => {
  newWords = (await call("generateMnemonic", { words: 24 })).split(" ");
  renderWords($("words"), newWords);
  confirmIndex = 1 + Math.floor(Math.random() * newWords.length);
  $("confirm-n").textContent = confirmIndex;
  $("confirm-label").hidden = false;
  status("");
});

$("btn-create").onclick = () => busy($("btn-create"), t("正在加密钱包（Argon2id 64 MiB）…"), async () => {
  if ($("password").value !== $("password2").value) throw new Error(t("两次输入的密码不一致"));
  let mnemonic;
  if (mode === "new") {
    if (!newWords.length) throw new Error(t("请先生成助记词"));
    if ($("confirm-word").value.trim().toLowerCase() !== newWords[confirmIndex - 1]) {
      throw new Error(t("第 {0} 个词不对，请核对抄写的助记词", confirmIndex));
    }
    mnemonic = newWords.join(" ");
  } else {
    mnemonic = $("restore-mnemonic").value;
  }
  const r = await call("createVault", {
    mnemonic, passphrase: $("passphrase").value, password: $("password").value, restore: mode === "restore",
  });
  for (const id of ["password", "password2", "passphrase", "restore-mnemonic", "confirm-word"]) $(id).value = "";
  newWords = [];
  $("words").replaceChildren();
  status(t("钱包已创建（解锁 {0} ms）", r.unlockMs) + (r.discovered != null ? t("，发现 {0} 个账户", r.discovered) : ""));
  await render();
});

// ----------------------------------------------------------------- locked --

$("btn-unlock").onclick = () => busy($("btn-unlock"), t("解锁中…"), async () => {
  const r = await call("unlock", { password: $("unlock-password").value });
  $("unlock-password").value = "";
  status(t("已解锁（{0} ms）", r.unlockMs) + (r.discovered != null ? t("，发现 {0} 个账户", r.discovered) : ""));
  await render();
});
$("unlock-password").onkeydown = (e) => { if (e.key === "Enter") $("btn-unlock").click(); };

// ------------------------------------------------------------------- main --

for (const b of document.querySelectorAll("[data-tab]")) {
  b.onclick = () => {
    setTab("tab", b.dataset.tab);
    status("");
    for (const t of ["accounts", "send", "receive", "network", "settings"]) $("t-" + t).hidden = t !== b.dataset.tab;
    if (b.dataset.tab === "receive") renderReceive();
  };
}

let state = null;

async function render() {
  state = await call("getState");
  const sel = $("net-select");
  sel.hidden = !state.hasVault;
  sel.replaceChildren(...state.networks.map((n) => Object.assign(document.createElement("option"), {
    value: n.id, textContent: n.chainId ? `${t(n.name)} · ${n.chainId}` : t("{0}（未连接）", t(n.name)), selected: n.id === state.network.id,
  })));
  if (!state.hasVault) return show("setup");
  if (!state.unlocked) return show("locked");
  show("main");
  autoConnect();
  renderAccounts();
  renderTokens();
  renderNetworks();
  renderSites();
  renderDash();
}

// ---- tokens (ERC-20) of the current network, balances of the selected account
let tokenList = []; // [{address, symbol, name, decimals, balance}]

async function renderTokens() {
  const box = $("tokens");
  const cur = state.accounts.find((a) => a.address === state.selected);
  if (!state.network.chainId || !cur) { box.textContent = t("尚未连接网络"); tokenList = []; renderSendAssets(); return; }
  tokenList = await call("tokenBalances", { owner: cur.address }).catch(() => []);
  renderSendAssets();
  if (!tokenList.length) { box.replaceChildren(Object.assign(document.createElement("p"), { className: "muted", textContent: t("还没有代币。在下方输入代币合约地址导入。") })); return; }
  box.replaceChildren(...tokenList.map((tk) => {
    const row = document.createElement("div");
    row.className = "row token";
    row.title = `${tk.name || tk.symbol}\n${tk.address}`;
    const icon = Object.assign(document.createElement("span"), { className: "token-icon", textContent: tk.symbol.slice(0, 1).toUpperCase() });
    const info = Object.assign(document.createElement("div"), { className: "grow acct-info" });
    const l1 = Object.assign(document.createElement("div"), { className: "acct-line" });
    l1.append(Object.assign(document.createElement("span"), { className: "acct-name", textContent: tk.symbol }),
      Object.assign(document.createElement("span"), { className: "bal", textContent: tk.balance == null ? "?" : `${formatUnits(tk.balance, tk.decimals)} ${tk.symbol}` }));
    const l2 = Object.assign(document.createElement("div"), { className: "acct-line" });
    const sub = Object.assign(document.createElement("span"), { className: "acct-namebox" });
    sub.append(Object.assign(document.createElement("span"), { className: "addr", textContent: short(tk.address) }));
    const del = iconButton("del", t("移除此代币"), ICON_REMOVE);
    del.onclick = () => busy(del, "", async () => { await call("removeToken", { address: tk.address }); await renderTokens(); });
    l2.append(sub, del);
    info.append(l1, l2);
    row.append(icon, info);
    return row;
  }));
}

// Send page: PQC or one of the tokens.
function renderSendAssets() {
  const sel = $("send-asset"), keep = sel.value;
  sel.replaceChildren(Object.assign(document.createElement("option"), { value: "", textContent: "PQC" }),
    ...tokenList.map((tk) => Object.assign(document.createElement("option"), { value: tk.address, textContent: tk.symbol })));
  if ([...sel.options].some((o) => o.value === keep)) sel.value = keep;
  updateSendAsset();
}
function updateSendAsset() {
  const tk = tokenList.find((x) => x.address === $("send-asset").value);
  $("amount-label").textContent = t("金额（{0}）", tk ? tk.symbol : "PQC");
  $("send-balance").textContent = tk && tk.balance != null ? t("可用：{0} {1}", formatUnits(tk.balance, tk.decimals, tk.decimals), tk.symbol) : "";
}
$("send-asset").onchange = updateSendAsset;

$("btn-token-add").onclick = () => busy($("btn-token-add"), t("读取代币信息…"), async () => {
  const info = await call("addToken", { address: $("token-addr").value.trim() });
  $("token-addr").value = "";
  $("token-import").open = false;
  await renderTokens();
  status(t("已导入代币 {0}（{1}，{2} 位小数）", info.symbol, info.name || info.symbol, info.decimals));
});

function accountName(a) {
  return a.type === "imported" ? t("导入账户") : a.type === "qr" ? t("二维码账户 #{0}", a.index) : a.type === "native" ? t("本机助手 #{0}", a.index) : t("账户 #{0}", a.index);
}

// A small deterministic avatar: two hues taken from the address bytes.
function avatar(address) {
  const h1 = parseInt(address.slice(2, 6), 16) % 360, h2 = parseInt(address.slice(-4), 16) % 360;
  const el = document.createElement("span");
  el.className = "avatar";
  el.style.background = `linear-gradient(135deg, hsl(${h1} 70% 62%), hsl(${h2} 65% 48%))`;
  return el;
}

function renderDash() {
  const cur = state.accounts.find((a) => a.address === state.selected);
  $("send-from").textContent = cur ? short(cur.address) : t("（请先连接网络）");
  $("cur-name").textContent = cur ? accountName(cur) + " · " : "";
  $("cur-addr").textContent = cur ? short(cur.address) : t("尚未连接网络");
  $("btn-copy-cur").hidden = !cur;
  $("cur-balance").textContent = "—";
  if (cur) {
    call("getBalance", { address: cur.address }).then((b) => {
      $("cur-balance").replaceChildren(formatCoin(b), Object.assign(document.createElement("small"), { textContent: "PQC" }));
    }, () => {});
  }
  if (!$("t-receive").hidden) renderReceive();
}

function renderReceive() {
  const addr = state?.selected;
  $("receive-addr").textContent = addr ?? t("尚未连接网络");
  $("btn-copy-receive").disabled = !addr;
  $("receive-qr").hidden = !addr;
  if (addr) drawQR($("receive-qr"), addr, { size: 180 });
  $("receive-net").textContent = state?.network?.chainId
    ? t("只用于接收 {0}（chainId {1}）上的 PQC 和代币。", state.network.name, state.network.chainId) : "";
}

function copyAddress(address) {
  copyText(address).then(() => status(t("已复制地址 {0}", address)), (err) => status(t("错误：复制失败：{0}", err.message), true));
}
$("btn-copy-cur").onclick = () => state?.selected && copyAddress(state.selected);
$("btn-copy-receive").onclick = () => state?.selected && copyAddress(state.selected);

// navigator.clipboard needs a focused page and a user gesture (both true for a
// click in the popup); execCommand is the fallback for browsers that refuse it.
async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return; } catch {}
  const ta = Object.assign(document.createElement("textarea"), { value: text });
  ta.style.position = "fixed"; ta.style.opacity = "0";
  document.body.append(ta); ta.select();
  const ok = document.execCommand("copy");
  ta.remove();
  if (!ok) throw new Error(t("浏览器不允许写入剪贴板"));
}

const ICON_COPY = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/></svg>';
const ICON_REMOVE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg>';
function iconButton(cls, label, svg) {
  const b = document.createElement("button");
  b.className = "icon " + cls;
  b.title = label;
  b.setAttribute("aria-label", label);
  b.innerHTML = svg;
  return b;
}

function renderAccounts() {
  const box = $("accounts");
  if (!state.network.chainId) {
    box.textContent = t("尚未连接网络：请在“网络”页添加 RPC 地址。");
    return;
  }
  box.replaceChildren(...state.accounts.map((a) => {
    // Two fixed lines, whatever the account type or balance:
    //   [avatar]  账户 #0 [tag]              999.98 PQC
    //             0xf9D1…1F38 [copy]                [remove]
    const row = document.createElement("div");
    row.className = "row acct" + (a.address === state.selected ? " sel" : "");
    row.title = `${a.address}\n${a.path ?? t("导入的 keystore 账户")}`;
    const info = Object.assign(document.createElement("div"), { className: "grow acct-info" });
    const l1 = Object.assign(document.createElement("div"), { className: "acct-line" });
    const name = Object.assign(document.createElement("span"), { className: "acct-name", textContent: a.type === "imported" ? t("导入账户") : t("账户 #{0}", a.index) });
    const kind = { imported: t("已导入"), qr: t("二维码"), native: t("本机助手") }[a.type];
    const nameBox = Object.assign(document.createElement("span"), { className: "acct-namebox" });
    nameBox.append(name);
    if (kind && a.type !== "imported") nameBox.append(Object.assign(document.createElement("span"), { className: "tag", textContent: kind }));
    const bal = Object.assign(document.createElement("span"), { className: "bal", textContent: "…" });
    call("getBalance", { address: a.address }).then((b) => { bal.textContent = `${formatCoin(b)} PQC`; }, () => { bal.textContent = ""; });
    l1.append(nameBox, bal);
    const l2 = Object.assign(document.createElement("div"), { className: "acct-line" });
    const addrBox = Object.assign(document.createElement("span"), { className: "acct-namebox" });
    const addr = Object.assign(document.createElement("span"), { className: "addr", textContent: short(a.address) });
    const copy = iconButton("copy", t("复制地址"), ICON_COPY);
    copy.onclick = (e) => { e.stopPropagation(); copyAddress(a.address); };
    addrBox.append(addr, copy);
    l2.append(addrBox);
    if (a.type === "qr" || a.type === "native") {
      const del = iconButton("del", t("移除此账户"), ICON_REMOVE);
      del.onclick = (e) => { e.stopPropagation(); busy(del, "", async () => { await call("removeQRAccount", { address: a.address }); await render(); }); };
      l2.append(del);
    }
    if (a.type === "imported") {
      const del = iconButton("del", t("移除此账户"), ICON_REMOVE);
      del.onclick = (e) => {
        e.stopPropagation();
        const password = prompt(t("移除导入账户需要钱包密码。移除后只能用原 keystore 再导入。"));
        if (password) busy(del, t("移除中…"), async () => { await call("removeImported", { address: a.address, password }); await render(); status(t("已移除")); });
      };
      l2.append(del);
    }
    info.append(l1, l2);
    row.append(avatar(a.address), info);
    row.onclick = async () => { await call("selectAccount", { address: a.address }); await render(); };
    return row;
  }));
}

// A network without a chainId (the built-in local devnet) has never been
// reached: try it once per popup opening; on failure show why and offer 连接.
const netError = {};
let autoTried = false;
function autoConnect() {
  if (autoTried || state.network.chainId) return;
  autoTried = true;
  connectNet(state.network.id, false);
}
async function connectNet(id, report) {
  try {
    await call("connectNetwork", { id });
    delete netError[id];
    await render();
    if (report) status(t("已连接 {0}（chainId {1}）", t(state.network.name), state.network.chainId));
  } catch (e) {
    netError[id] = e.message;
    renderNetworks();
    if (report) statusError(e);
  }
}

function renderNetworks() {
  $("networks").replaceChildren(...state.networks.map((n) => {
    const row = document.createElement("div");
    row.className = "row net" + (n.id === state.network.id ? " cur" : "") + (n.chainId ? "" : " off");
    const main = document.createElement("div");
    main.className = "grow";
    main.append(Object.assign(document.createElement("div"), { textContent: t(n.name) }));
    const sub = document.createElement("div");
    sub.className = "muted";
    sub.textContent = n.chainId ? `chainId ${n.chainId} · ${n.rpcUrl}` : t("{0}（未连接）", n.rpcUrl);
    main.append(sub);
    if (!n.chainId && netError[n.id]) main.append(Object.assign(document.createElement("div"), { className: "net-error", textContent: netError[n.id] }));
    row.append(Object.assign(document.createElement("span"), { className: "dot" }), main);
    if (!n.chainId) {
      const go = Object.assign(document.createElement("button"), { className: "small", textContent: t("连接") });
      go.onclick = () => busy(go, t("连接中…"), () => connectNet(n.id, true));
      row.append(go);
    }
    if (state.networks.length > 1) {
      const del = Object.assign(document.createElement("button"), { className: "small secondary", textContent: t("删除") });
      del.onclick = () => busy(del, "", async () => { await call("removeNetwork", { id: n.id }); await render(); });
      row.append(del);
    }
    return row;
  }));
}

async function renderSites() {
  const sites = await call("connectedSites");
  const box = $("sites");
  if (!sites.length) { box.textContent = t("没有网站连接到钱包。"); return; }
  box.replaceChildren(...sites.map((s) => {
    const row = document.createElement("div");
    row.className = "row";
    const main = Object.assign(document.createElement("div"), { className: "grow", textContent: `${s.origin} · ${s.accounts.map(short).join(", ")}` });
    const del = Object.assign(document.createElement("button"), { className: "small secondary", textContent: t("断开") });
    del.onclick = () => busy(del, "", async () => { await call("disconnectSite", { origin: s.origin }); await renderSites(); });
    row.append(main, del);
    return row;
  }));
}

$("net-select").onchange = () => busy($("net-select"), t("切换网络并核对创世区块…"), async () => {
  await call("switchNetwork", { id: $("net-select").value });
  await render();
  status("");
});

$("btn-net-add").onclick = () => busy($("btn-net-add"), t("连接中…"), async () => {
  const url = parseRpcUrl($("net-rpc").value, { guessScheme: true });
  const rpcUrl = url.href, origin = url.origin;
  if (!/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(origin)) {
    // Remote nodes need a host permission; Chrome only grants it from a user gesture.
    const ok = await chrome.permissions.request({ origins: [origin + "/*"] });
    if (!ok) throw new Error(t("未授予访问该节点的权限"));
  }
  const n = await call("addNetwork", { name: $("net-name").value.trim(), rpcUrl });
  $("net-name").value = ""; $("net-rpc").value = "";
  status(t("已连接 {0}（chainId {1}）", n.name, n.chainId));
  await render();
});

$("btn-add").onclick = () => busy($("btn-add"), t("派生账户中…"), async () => { await call("addAccount"); await render(); status(""); });
$("btn-discover").onclick = () => busy($("btn-discover"), t("扫描中（每个账户约 0.7 秒）…"), async () => {
  const list = await call("rediscover");
  await render();
  status(t("共 {0} 个派生账户", list.length));
});

$("btn-send").onclick = () => busy($("btn-send"), t("请在弹出的确认窗口中核对手续费后确认…"), async () => {
  const to = $("to").value.trim();
  if (!/^0x[0-9a-fA-F]{40}$/.test(to)) throw new Error(t("收款地址格式不正确"));
  const tk = tokenList.find((x) => x.address === $("send-asset").value);
  if (tk) {
    let amount;
    try { amount = parseUnits($("amount").value, tk.decimals); } catch { throw new Error(t("金额格式不正确")); }
    const r = await call("sendToken", { token: tk.address, to, amount: amount.toString() });
    status(t("交易已发送：{0}\n签名 {1} ms，交易 {2} 字节", r.hash, r.signMs, r.size));
    renderTokens();
    return;
  }
  const r = await call("sendTransaction", { to, value: parseCoin($("amount").value) });
  status(t("交易已发送：{0}\n签名 {1} ms，交易 {2} 字节", r.hash, r.signMs, r.size));
});

$("btn-reveal").onclick = () => busy($("btn-reveal"), t("验证密码…"), async () => {
  const r = await call("revealMnemonic", { password: $("reveal-password").value });
  $("reveal-password").value = "";
  renderWords($("reveal-words"), r.mnemonic.split(" "));
  status(r.hasPassphrase ? t("此钱包还设置了 BIP39 口令，恢复时同样需要。") : "");
  setTimeout(() => $("reveal-words").replaceChildren(), 60_000);
});

// The toolbar popup closes as soon as it loses focus, and a native file dialog
// takes the focus (always on Linux, often elsewhere): the chosen file never
// reaches the page. In the popup, choosing a file therefore opens this page in
// a normal tab at the import section instead. Pasting the JSON works anywhere.
const inToolbarPopup = (() => {
  try { return chrome.extension.getViews({ type: "popup" }).includes(window); } catch { return false; }
})();
if (inToolbarPopup) {
  $("ks-tab-note").hidden = false;
  $("ks-file").addEventListener("click", (e) => {
    e.preventDefault();
    chrome.tabs.create({ url: chrome.runtime.getURL("popup.html?tab=settings#import") });
    window.close();
  });
} else {
  document.body.classList.add("in-tab");
}
// Expand: open the wallet in a normal browser tab (more room; dialogs work).
$("btn-expand").hidden = !inToolbarPopup;
$("btn-expand").onclick = () => {
  chrome.tabs.create({ url: chrome.runtime.getURL("popup.html") });
  window.close();
};

$("btn-import").onclick = () => busy($("btn-import"), t("导入中…"), async () => {
  const file = $("ks-file").files[0];
  const pasted = $("ks-text").value.trim();
  if (!file && !pasted) throw new Error(t("请选择 keystore 文件，或粘贴 keystore 内容"));
  const acc = await call("importKeystore", {
    keystore: file ? await file.text() : pasted, keystorePassword: $("ks-password").value, password: $("ks-wallet-password").value,
  });
  $("ks-password").value = ""; $("ks-wallet-password").value = ""; $("ks-file").value = ""; $("ks-text").value = "";
  status(t("已导入 {0}", acc.address));
  await render();
});

$("btn-export").onclick = () => busy($("btn-export"), t("导出中（Argon2id）…"), async () => {
  const ks = await call("exportKeystore", {
    address: state.selected, password: $("ex-wallet-password").value, exportPassword: $("ex-password").value,
  });
  $("ex-wallet-password").value = ""; $("ex-password").value = "";
  const url = URL.createObjectURL(new Blob([ks], { type: "application/json" }));
  const a = Object.assign(document.createElement("a"), { href: url, download: `pqwallet-${state.selected}.json` });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  status(t("已生成 keystore 文件"));
});

$("btn-native").onclick = () => busy($("btn-native"), t("连接本机签名助手…"), async () => {
  const st = await call("nativeStatus");
  if (!st.available) throw new Error(t("找不到本机签名助手（{0}）。请先安装 pqwallet-host，见使用手册。", st.error));
  if (!st.hasVault) throw new Error(t("本机签名助手还没有钱包：请先运行 pqwallet-host init"));
  if (!st.unlocked) {
    if ($("native-pw-label").hidden) { $("native-pw-label").hidden = false; status(t("请输入本机签名助手的密码后再点一次")); return; }
    await call("nativeUnlock", { password: $("native-password").value });
    $("native-password").value = "";
    $("native-pw-label").hidden = true;
  }
  const r = await call("pairNative", { count: 3 });
  $("native-state").textContent = t("已连接（指纹 {0}），新增 {1} 个账户", r.fingerprint, r.added);
  await render();
  status("");
});

$("btn-pair").onclick = () => chrome.tabs.create({ url: chrome.runtime.getURL("pair.html") });

$("btn-lock").onclick = () => busy($("btn-lock"), "", async () => { await call("lock"); await render(); });
$("btn-lock-top").onclick = () => busy($("btn-lock-top"), "", async () => { await call("lock"); await render(); });

$("btn-reset").onclick = () => busy($("btn-reset"), t("删除中…"), async () => {
  await call("resetWallet", { password: $("reset-password").value });
  $("reset-password").value = "";
  await render();
  status(t("钱包已从本浏览器删除"));
});

// Fields with a suggestion (data-suggest, shown in the placeholder): Tab in
// the empty field fills it in; a second Tab moves on as usual.
for (const el of document.querySelectorAll("input[data-suggest]")) {
  el.addEventListener("keydown", (e) => {
    if (e.key !== "Tab" || e.shiftKey || el.value) return;
    e.preventDefault();
    el.value = t(el.dataset.suggest);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

// Language: 跟随浏览器 / 中文 / English (Settings). Changing it reloads the page.
getLangPref().then((p) => { $("lang-select").value = p; });
$("lang-select").onchange = async () => { await setLangPref($("lang-select").value); location.reload(); };
// Theme: 跟随系统 / 浅色 / 深色 (lib/theme.js applies it to every open page).
$("theme-select").value = window.pqTheme?.get() ?? "auto";
$("theme-select").onchange = () => window.pqTheme?.set($("theme-select").value);

await i18nReady;
translateDOM();
render().then(() => {
  // popup.html?tab=settings#import, opened from the popup for keystore import.
  const tab = new URLSearchParams(location.search).get("tab");
  const btn = tab && document.querySelector(`[data-tab="${CSS.escape(tab)}"]`);
  if (btn) { btn.click(); if (location.hash) document.querySelector(location.hash)?.scrollIntoView(); }
}).catch(statusError);
