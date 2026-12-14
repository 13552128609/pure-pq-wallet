// Chinese / English user interface.
//
// The Chinese text is the key: t("已复制地址 {0}", addr) returns the Chinese
// as is, or its English entry from i18n_en.js with {0}, {1}… filled in. A
// missing English entry falls back to the Chinese.
//
// Static HTML needs no markup: translateDOM() replaces every text node and
// placeholder / title / aria-label / alt attribute whose text is a key.
//
// The choice is stored as `lang` ("auto" | "zh" | "en"): in
// chrome.storage.local in the extension, in localStorage on the signer page.
// "auto" follows the browser language (zh* → Chinese, anything else → English).
import { EN } from "./i18n_en.js";

const hasChromeStorage = typeof chrome !== "undefined" && chrome.storage?.local;
let lang = fromBrowser();

function fromBrowser() {
  const l = (typeof navigator !== "undefined" && (navigator.languages?.[0] || navigator.language)) || "zh";
  return /^zh\b/i.test(l) ? "zh" : "en";
}
function resolve(pref) { return pref === "zh" || pref === "en" ? pref : fromBrowser(); }

export function t(zh, ...args) {
  const s = lang === "en" ? (EN[zh] ?? zh) : zh;
  return args.length ? s.replace(/\{(\d+)\}/g, (m, i) => (args[i] ?? m)) : s;
}
export const getLang = () => lang;

// The stored preference: "auto" (default), "zh" or "en".
export async function getLangPref() {
  if (hasChromeStorage) return (await chrome.storage.local.get("lang")).lang ?? "auto";
  try { return localStorage.getItem("pq-lang") ?? "auto"; } catch { return "auto"; }
}
export async function setLangPref(pref) {
  if (hasChromeStorage) await chrome.storage.local.set({ lang: pref });
  else try { localStorage.setItem("pq-lang", pref); } catch { /* private mode */ }
  lang = resolve(pref);
}

// Load the stored choice; afterwards follow changes made in other pages.
export const ready = (async () => {
  lang = resolve(await getLangPref().catch(() => "auto"));
  if (hasChromeStorage) chrome.storage.onChanged.addListener((c, area) => { if (area === "local" && c.lang) lang = resolve(c.lang.newValue); });
})();

const ATTRS = ["placeholder", "title", "aria-label", "alt"];

// translateDOM(root): translate the static text under root (idempotent: the
// Chinese original is remembered, so switching back and forth works).
export function translateDOM(root = document.body) {
  if (typeof document === "undefined") return;
  document.documentElement.lang = lang === "en" ? "en" : "zh-CN";
  const titleKey = document.__pqTitle ??= document.title.trim();
  document.title = t(titleKey);
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (n.parentElement?.closest("script, style, code, textarea, [data-no-i18n]")) continue;
    const key = n.__pqKey ?? n.nodeValue.trim();
    if (!key || !(key in EN)) continue;
    n.__pqKey = key;
    const lead = n.nodeValue.match(/^\s*/)[0], tail = n.nodeValue.match(/\s*$/)[0];
    n.nodeValue = lead + t(key) + tail;
  }
  for (const el of root.querySelectorAll(ATTRS.map((a) => `[${a}]`).join(","))) {
    el.__pqAttr ??= {};
    for (const a of ATTRS) {
      if (!el.hasAttribute(a)) continue;
      const key = el.__pqAttr[a] ?? el.getAttribute(a);
      if (!(key in EN)) continue;
      el.__pqAttr[a] = key;
      el.setAttribute(a, t(key));
    }
  }
}
