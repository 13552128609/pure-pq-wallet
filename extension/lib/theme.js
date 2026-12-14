// Light / dark theme. A classic script loaded in <head> (before the body is
// drawn, so the page never flashes in the wrong theme). The choice is "auto"
// (follow the system), "light" or "dark", kept in localStorage: all extension
// pages share one origin, and the offline signer page has its own.
(() => {
  const KEY = "pq-theme";
  const get = () => { try { return localStorage.getItem(KEY) || "auto"; } catch { return "auto"; } };
  const apply = (pref) => {
    const root = document.documentElement;
    if (pref === "light" || pref === "dark") root.dataset.theme = pref;
    else delete root.dataset.theme;
  };
  apply(get());
  // Another open page (popup, confirmation window) changed it.
  addEventListener("storage", (e) => { if (e.key === KEY) apply(e.newValue || "auto"); });
  window.pqTheme = {
    get,
    set(pref) { try { localStorage.setItem(KEY, pref); } catch { /* storage disabled */ } apply(pref); },
  };
})();
