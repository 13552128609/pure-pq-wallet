// Static server for the example DApp: /, /sdk/*, /vendor/ethers.js.
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";

const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".json": "application/json",
  ".css": "text/css; charset=utf-8", ".wasm": "application/wasm" };

export function serveDapp({ root, ethersFile, port }) {
  const routes = [["/sdk/", join(root, "sdk")], ["/signer/", join(root, "signer")], ["/extension/", join(root, "extension")],
    ["/", join(root, "examples/dapp")]];
  const server = createServer(async (req, res) => {
    try {
      const path = decodeURIComponent(new URL(req.url, "http://x").pathname);
      let file;
      if (path === "/vendor/ethers.js") file = ethersFile;
      else {
        const [prefix, dir] = routes.find(([p]) => path.startsWith(p));
        const rel = normalize(path.slice(prefix.length) || "index.html");
        if (rel.startsWith("..")) throw new Error("bad path");
        file = join(dir, rel);
      }
      const body = await readFile(file);
      res.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream" });
      res.end(body);
    } catch {
      res.writeHead(404); res.end("not found");
    }
  });
  return new Promise((resolve) => server.listen(port, "127.0.0.1", () => resolve(server)));
}
