// Pair an offline QR signer: receive ur:pq-accounts (camera or pasted text).
import { startScanner } from "./lib/qr.js";

const $ = (id) => document.getElementById(id);
async function call(type, params) {
  const r = await chrome.runtime.sendMessage({ target: "background", type, params });
  if (!r) throw new Error("后台无响应");
  if (r.error) throw new Error(r.error);
  return r.ok;
}

let decoder = null;
let stopScan = null;
let finished = false;

async function feed(lines) {
  for (const line of lines.map((l) => l.trim()).filter(Boolean)) {
    if (finished) return;
    if (!/^ur:pq-accounts\//i.test(line)) throw new Error("这不是签名器导出的账户二维码（应以 UR:PQ-ACCOUNTS 开头）");
    decoder ??= await call("urStart", { type: "pq-accounts" });
    const r = await call("urPart", { id: decoder, part: line });
    $("status").textContent = r.done ? "已收到，正在保存…" : `已收到 ${r.solved}/${r.total} 段`;
    if (r.done) {
      finished = true;
      stopScan?.();
      const p = await call("pairAirgap", { payload: r.payload });
      $("status").textContent = `已连接签名器“${p.device}”（指纹 ${p.fingerprint}），新增 ${p.added} 个账户，链 ${p.chains.join(", ")}。可以关闭此页。`;
      $("result").dataset.added = String(p.added);
    }
  }
}

$("btn-paste").onclick = () => feed($("text").value.split(/\s+/)).catch((e) => { $("status").textContent = "错误：" + e.message; });
$("btn-scan").onclick = async () => {
  try {
    $("video").hidden = false;
    stopScan = await startScanner($("video"), (t) => feed([t]).catch((e) => { $("status").textContent = "错误：" + e.message; }));
  } catch (e) {
    $("video").hidden = true;
    $("status").textContent = "无法打开摄像头：" + e.message + "。可以改用粘贴文本。";
  }
};
