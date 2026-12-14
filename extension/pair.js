// Pair an offline QR signer: receive ur:pq-accounts (camera or pasted text).
import { startScanner } from "./lib/qr.js";
import { t, ready as i18nReady, translateDOM } from "./lib/i18n.js";

i18nReady.then(() => translateDOM());

const $ = (id) => document.getElementById(id);
async function call(type, params) {
  const r = await chrome.runtime.sendMessage({ target: "background", type, params });
  if (!r) throw new Error(t("后台无响应"));
  if (r.error) throw new Error(r.error);
  return r.ok;
}

let decoder = null;
let stopScan = null;
let finished = false;

async function feed(lines) {
  for (const line of lines.map((l) => l.trim()).filter(Boolean)) {
    if (finished) return;
    if (!/^ur:pq-accounts\//i.test(line)) throw new Error(t("这不是签名器导出的账户二维码（应以 UR:PQ-ACCOUNTS 开头）"));
    decoder ??= await call("urStart", { type: "pq-accounts" });
    const r = await call("urPart", { id: decoder, part: line });
    $("status").textContent = r.done ? t("已收到，正在保存…") : t("已收到 {0}/{1} 段", r.solved, r.total);
    $("status").classList.add("working");
    if (r.done) {
      finished = true;
      stopScan?.();
      const p = await call("pairAirgap", { payload: r.payload });
      $("status").classList.remove("working");
      $("status").textContent = t("已连接签名器“{0}”（指纹 {1}），新增 {2} 个账户，链 {3}。可以关闭此页。", p.device, p.fingerprint, p.added, p.chains.join(", "));
      $("result").dataset.added = String(p.added);
    }
  }
}

$("btn-paste").onclick = () => feed($("text").value.split(/\s+/)).catch((e) => { $("status").classList.remove("working"); $("status").textContent = t("错误：{0}", e.message); });
$("btn-scan").onclick = async () => {
  try {
    $("video").hidden = false;
    stopScan = await startScanner($("video"), (txt) => feed([txt]).catch((e) => { $("status").classList.remove("working"); $("status").textContent = t("错误：{0}", e.message); }));
  } catch (e) {
    $("video").hidden = true;
    $("status").textContent = t("无法打开摄像头：{0}。可以改用粘贴文本。", e.message);
  }
};
