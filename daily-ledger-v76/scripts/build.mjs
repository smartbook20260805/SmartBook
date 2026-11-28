import fs from "node:fs";
import path from "node:path";

const root = process.cwd();
const dist = path.join(root, "dist");
const publicDir = path.join(root, "public");

fs.rmSync(dist, { recursive: true, force: true });
fs.mkdirSync(path.join(dist, "server"), { recursive: true });
fs.mkdirSync(path.join(dist, ".openai"), { recursive: true });
fs.cpSync(publicDir, path.join(dist, "client"), { recursive: true });
fs.copyFileSync(
  path.join(root, ".openai", "hosting.json"),
  path.join(dist, ".openai", "hosting.json")
);
if (fs.existsSync(path.join(root, "drizzle"))) {
  fs.cpSync(path.join(root, "drizzle"), path.join(dist, ".openai", "drizzle"), { recursive: true });
}

const files = {
  "/": ["public/ledger.html", "text/html; charset=utf-8"],
  "/ledger.html": ["public/ledger.html", "text/html; charset=utf-8"],
  "/manifest.webmanifest": ["public/manifest.webmanifest", "application/manifest+json; charset=utf-8"],
  "/manifest-local.webmanifest": ["public/manifest-local.webmanifest", "application/manifest+json; charset=utf-8"],
  "/robots.txt": ["public/robots.txt", "text/plain; charset=utf-8"],
  "/sitemap.xml": ["public/sitemap.xml", "application/xml; charset=utf-8"],
  "/assets/app-icon-180.png": ["public/assets/app-icon-180.png", "image/png", true],
  "/assets/app-icon-192.png": ["public/assets/app-icon-192.png", "image/png", true],
  "/assets/app-icon-512.png": ["public/assets/app-icon-512.png", "image/png", true],
  "/css/style.css": ["public/css/style.css", "text/css; charset=utf-8"],
  "/js/app.js": ["public/js/app.js", "text/javascript; charset=utf-8"]
};

const assets = Object.fromEntries(
  Object.entries(files).map(([url, [file, type, binary = false]]) => [
    url,
    {
      body: binary
        ? fs.readFileSync(path.join(root, file)).toString("base64")
        : fs.readFileSync(path.join(root, file), "utf8"),
      type,
      binary
    }
  ])
);

const worker = `const __ASSETS__=${JSON.stringify(assets)};\n${fs.readFileSync(path.join(root, "server", "worker.js"), "utf8")}`;

fs.writeFileSync(path.join(dist, "server", "index.js"), worker);
