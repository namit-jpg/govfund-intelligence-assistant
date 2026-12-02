// Copies web/ to dist/ with content-hashed CSS/JS names so browsers never serve a stale portal after a deploy.
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";

const src = new URL("../web/", import.meta.url);
const out = new URL("../dist/", import.meta.url);
rmSync(out, { recursive: true, force: true });
mkdirSync(new URL("assets/", out), { recursive: true });

let html = readFileSync(new URL("index.html", src), "utf8");
for (const [file, ext] of [["styles.css", "css"], ["app.js", "js"]]) {
  const body = readFileSync(new URL(file, src));
  const hash = createHash("sha256").update(body).digest("hex").slice(0, 10);
  const name = `assets/${file.replace(`.${ext}`, "")}.${hash}.${ext}`;
  writeFileSync(new URL(name, out), body);
  html = html.replace(`/${file}`, `/${name}`);
}
writeFileSync(new URL("index.html", out), html);
console.log("Built dist/:", html.match(/\/assets\/[^"]+/g).join(", "));
