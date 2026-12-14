// PQ offline signer page. Runs the same signing core (worker.js + wallet.wasm)
// as the extension, on a device that is never online. Its vault is stored in
// this page's localStorage, encrypted exactly like the extension's.
import { animateQR, startScanner } from "../extension/lib/qr.js";
import { t, ready as i18nReady, translateDOM, getLangPref, setLangPref } from "../extension/lib/i18n.js";

const $ = (id) => document.getElementById(id);
const VAULT_KEY = "pqsigner.vault";
const worker = new Worker(new URL(document.querySelector('meta[name="pq-worker"]').content, location.href));
const waiting = new Map();
let nextId = 1;
worker.onmessage = (e) => { const p = waiting.get(e.data.id); if (p) { waiting.delete(e.data.id); p(e.data.result); } };
async function core(method, params = {}) {
  const id = nextId++;
  const r = await new Promise((resolve) => { waiting.set(id, resolve); worker.postMessage({ id, method, params }); });
  if ("error" in r) throw new Error(r.error);
  return r.ok;
}
const status = (text) => { $("status").textContent = text; };
async function busy(btn, label, fn) {
  btn.disabled = true; btn.classList.add("busy"); status(label); $("status").classList.toggle("working", !!label);
  try { await fn(); } catch (e) { status(t("错误：{0}", e.message)); } finally {
    btn.disabled = false; btn.classList.remove("busy"); $("status").classList.remove("working");
  }
}
const vault = () => { try { return localStorage.getItem(VAULT_KEY); } catch { return null; } };
function show(v) { for (const x of ["setup", "locked", "main"]) $("v-" + x).hidden = x !== v; }

function netState() {
  $("online-warning").hidden = !navigator.onLine;
  $("net-state").textContent = navigator.onLine ? t("联网") : t("离线");
}
addEventListener("online", netState);
addEventListener("offline", netState);
netState();

async function render() {
  if (!vault()) return show("setup");
  if (!(await core("status")).unlocked) return show("locked");
  show("main");
}

for (const b of document.querySelectorAll("[data-tab]")) {
  b.onclick = () => {
    for (const x of document.querySelectorAll("[data-tab]")) x.classList.toggle("on", x === b);
    for (const t of ["sign", "export", "settings"]) $("t-" + t).hidden = t !== b.dataset.tab;
  };
}

$("btn-gen").onclick = () => busy($("btn-gen"), "", async () => { $("mnemonic").value = await core("generateMnemonic", { words: 24 }); });
$("btn-create").onclick = () => busy($("btn-create"), t("加密中…"), async () => {
  if ($("password").value.length < 8) throw new Error(t("密码至少 8 个字符"));
  const v = await core("createVault", { mnemonic: $("mnemonic").value, passphrase: $("passphrase").value, password: $("password").value });
  localStorage.setItem(VAULT_KEY, v);
  await core("unlock", { vault: v, password: $("password").value });
  for (const id of ["mnemonic", "passphrase", "password"]) $(id).value = "";
  status("");
  await render();
});
$("btn-unlock").onclick = () => busy($("btn-unlock"), t("解锁中…"), async () => {
  await core("unlock", { vault: vault(), password: $("unlock-password").value });
  $("unlock-password").value = "";
  status("");
  await render();
});
$("btn-lock").onclick = () => busy($("btn-lock"), "", async () => { await core("lock"); await render(); });
$("btn-reset").onclick = () => busy($("btn-reset"), "", async () => { await core("lock"); localStorage.removeItem(VAULT_KEY); await render(); });

// ---- export accounts (pairing)
let exAnim = null;
$("btn-export").onclick = () => busy($("btn-export"), t("派生账户中…"), async () => {
  const r = await core("airgapExport", { chainId: Number($("ex-chain").value), from: 0, count: Number($("ex-count").value), device: "PQ 离线签名器" });
  exAnim?.stop();
  $("ex-canvas").hidden = false; $("ex-text").hidden = false;
  exAnim = animateQR($("ex-canvas"), r.parts, { fps: 4 });
  $("ex-text").value = r.parts.join("\n");
  status(t("在钱包的“连接二维码签名器”页面扫描此二维码（{0} 帧）", r.parts.length));
});

// ---- sign a request
let decoder = null;
let request = null; // {payload, view}
let stopScan = null;
let sigAnim = null;

function coin(wei) {
  const w = BigInt(wei);
  const frac = (w % 10n ** 18n).toString().padStart(18, "0").replace(/0+$/, "");
  return `${w / 10n ** 18n}${frac ? "." + frac : ""} PQC`;
}
function dl(rows) {
  const d = document.createElement("dl");
  for (const [k, v] of rows) if (v != null) d.append(Object.assign(document.createElement("dt"), { textContent: k }), Object.assign(document.createElement("dd"), { textContent: v }));
  return d;
}

function showRequest(v) {
  const box = $("req-view");
  box.replaceChildren();
  const rows = [[t("请求来自"), v.origin], [t("签名账户"), v.address], [t("路径"), v.path]];
  if (v.kind === "tx") {
    const tx = v.tx;
    rows.push([t("网络 chainId"), tx.chainId], [tx.to ? t("接收方") : t("操作"), tx.to || t("部署新合约")], [t("金额"), coin(tx.value)],
      [t("最高手续费"), coin(tx.maxFee)], ["Nonce", String(tx.nonce)], [t("数据"), tx.dataBytes ? t("{0} 字节，方法 {1}", tx.dataBytes, tx.selector) : t("无")]);
  }
  box.append(dl(rows));
  if (v.kind === "msg") {
    if (v.msgKind === "hash") box.append(Object.assign(document.createElement("div"), { className: "warn", textContent: t("盲签：要求签名一个 32 字节哈希，无法显示其含义。") }));
    box.append(Object.assign(document.createElement("div"), { className: "msg", textContent: v.message }));
  }
  $("btn-sign").hidden = false; $("btn-reject").hidden = false;
}

async function feed(lines) {
  for (const line of lines.map((l) => l.trim()).filter(Boolean)) {
    if (request) return;
    if (!/^ur:pq-sign-request\//i.test(line)) throw new Error(t("这不是签名请求（应以 UR:PQ-SIGN-REQUEST 开头）"));
    decoder ??= await core("urDecoderNew", { type: "pq-sign-request" });
    const r = await core("urReceive", { id: decoder, part: line });
    status(r.done ? "" : t("已收到 {0}/{1} 段", r.solved, r.total));
    if (r.done) {
      decoder = null;
      stopScan?.(); stopScan = null; $("video").hidden = true;
      const view = await core("airgapInspect", { payload: r.payload });
      request = { payload: r.payload, view };
      showRequest(view);
    }
  }
}
function resetRequest() {
  request = null; decoder = null;
  $("req-view").replaceChildren(); $("btn-sign").hidden = true; $("btn-reject").hidden = true;
}

$("btn-req").onclick = () => busy($("btn-req"), "", async () => { resetRequest(); sigAnim?.stop(); $("sig-out").hidden = true; await feed($("req-text").value.split(/\s+/)); $("req-text").value = ""; });
$("btn-scan").onclick = async () => {
  if (stopScan) { stopScan(); stopScan = null; $("video").hidden = true; return; }
  resetRequest(); sigAnim?.stop(); $("sig-out").hidden = true;
  try {
    $("video").hidden = false;
    stopScan = await startScanner($("video"), (txt) => feed([txt]).catch((e) => status(t("错误：{0}", e.message))));
  } catch (e) { $("video").hidden = true; status(t("无法打开摄像头：{0}", e.message)); }
};
$("btn-reject").onclick = () => { resetRequest(); status(t("已拒绝")); };
$("btn-sign").onclick = () => busy($("btn-sign"), t("签名中（SLH-DSA 约 2–5 秒）…"), async () => {
  const r = await core("airgapSign", { payload: request.payload });
  resetRequest();
  $("sig-out").hidden = false;
  sigAnim?.stop();
  sigAnim = animateQR($("sig-canvas"), r.parts, { fps: 5, onFrame: (i) => { $("sig-frame").textContent = t("第 {0}/{1} 帧", i + 1, r.parts.length); } });
  $("sig-text").value = r.parts.join("\n");
  status("");
});

getLangPref().then((p) => { $("lang-select").value = p; });
$("lang-select").onchange = async () => { await setLangPref($("lang-select").value); location.reload(); };
// Theme: 跟随系统 / 浅色 / 深色 (lib/theme.js applies it to every open page).
$("theme-select").value = window.pqTheme?.get() ?? "auto";
$("theme-select").onchange = () => window.pqTheme?.set($("theme-select").value);
await i18nReady;
translateDOM();
render().catch((e) => status(t("错误：{0}", e.message)));
