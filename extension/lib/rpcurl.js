// Parse a node RPC address. Used by the popup (what the user typed) and by the
// background (anything that reaches addNetwork, including sites).
//
// guessScheme: the user may type "127.0.0.1:8545" without a scheme. Note that
// new URL("localhost:8545") does not throw: it parses "localhost:" as the
// scheme, so the scheme check below looks for "://".
import { t } from "./i18n.js";

const example = () => t("例如 http://127.0.0.1:8545 或 https://rpc.example.org");

export function isLocalHost(hostname) {
  return hostname === "127.0.0.1" || hostname === "localhost";
}

export function parseRpcUrl(input, { guessScheme = false } = {}) {
  let s = String(input ?? "").trim();
  if (!s) throw new Error(t("请填写节点 RPC 地址，{0}", example()));
  if (guessScheme && !/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) {
    const host = s.split(/[/:?#]/)[0].toLowerCase();
    s = (isLocalHost(host) ? "http://" : "https://") + s;
  }
  let url;
  try { url = new URL(s); } catch { throw new Error(t("RPC 地址无效：“{0}”，{1}", String(input).trim(), example())); }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error(t("RPC 地址必须以 http:// 或 https:// 开头，{0}", example()));
  }
  if (url.protocol !== "https:" && !isLocalHost(url.hostname)) throw new Error(t("非本机节点必须使用 HTTPS"));
  return url;
}
