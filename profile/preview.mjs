// Local preview: serves this repo and shows README.md in light and dark at GitHub's README width.
//   node profile/preview.mjs   then open http://localhost:4321
// Trial styles rendered with `node profile/render.mjs --style=NAME --out=.preview/NAME` show at /?style=NAME.
import { createServer } from "node:http";
import { readFile, readdir } from "node:fs/promises";
import { extname, normalize, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const port = Number(process.env.PORT) || 4321;
const types = { ".svg": "image/svg+xml", ".html": "text/html; charset=utf-8", ".png": "image/png", ".jpg": "image/jpeg", ".md": "text/plain; charset=utf-8" };

// GitHub chooses the <picture> source from the viewer's theme. Here each column is pinned to one theme.
function column(readme, mode) {
  let html = readme.replace(/<source[^>]*>/g, "");
  if (mode === "dark") html = html.replace(/-light\.svg/g, "-dark.svg");
  return html;
}

async function page(style) {
  const trials = await readdir(join(root, ".preview")).catch(() => []);
  const chosen = style && trials.includes(style) ? style : null;
  const readme = await readFile(join(root, chosen ? `.preview/${chosen}/README.md` : "README.md"), "utf8");
  const tab = (href, label, on) => `<a href="${href}"${on ? ' class="on"' : ""}>${label}</a>`;
  const nav = [tab("/", "README (current)", !chosen), ...trials.map((t) => tab(`/?style=${t}`, t, t === chosen))].join("");
  return `<!doctype html><meta charset="utf-8"><title>Profile preview</title>
<style>
  body{margin:0;font:14px -apple-system,BlinkMacSystemFont,"Segoe UI",Helvetica,Arial,sans-serif;background:#e9eaec}
  .cols{display:flex;flex-wrap:wrap;gap:24px;justify-content:center;padding:24px}
  .col{width:838px;box-sizing:border-box;border-radius:8px;padding:24px}
  .light{background:#fff;border:1px solid #d0d7de;color:#1f2328}
  .dark{background:#0d1117;border:1px solid #30363d;color:#e6edf3}
  h2{margin:0 0 16px;font-size:13px;font-weight:600;opacity:.7}
  p{margin:0 0 16px}
  img{max-width:100%;vertical-align:middle}
  a{text-decoration:none}
  nav{display:flex;gap:8px;justify-content:center;padding:20px 24px 0}
  nav a{padding:6px 14px;border-radius:999px;border:1px solid #c7c9ce;color:#1f2328;background:#fff;font-weight:500}
  nav a.on{background:#1f2328;color:#fff;border-color:#1f2328}
</style>
<nav>${nav}</nav>
<div class="cols">
  <section class="col light"><h2>Light, at GitHub's README width</h2>${column(readme, "light")}</section>
  <section class="col dark"><h2>Dark, at GitHub's README width</h2>${column(readme, "dark")}</section>
</div>`;
}

createServer(async (req, res) => {
  try {
    const path = decodeURIComponent(new URL(req.url, "http://x").pathname);
    if (path === "/" || path === "/preview") {
      res.writeHead(200, { "Content-Type": types[".html"], "Cache-Control": "no-store" });
      return res.end(await page(new URL(req.url, "http://x").searchParams.get("style")));
    }
    const file = normalize(join(root, path));
    if (!file.startsWith(root) || file.includes("node_modules")) throw new Error("outside");
    const body = await readFile(file);
    res.writeHead(200, { "Content-Type": types[extname(file)] ?? "application/octet-stream", "Cache-Control": "no-store" });
    res.end(body);
  } catch {
    res.writeHead(404).end("Not found");
  }
}).listen(port, "127.0.0.1", () => console.log(`preview: http://localhost:${port}`));
