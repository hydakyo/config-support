import { mkdir, writeFile } from "node:fs/promises";
import { build } from "esbuild";

await mkdir("dist", { recursive: true });

const result = await build({
  entryPoints: ["src/main.tsx"],
  outfile: "dist/app.js",
  bundle: true,
  write: false,
  format: "iife",
  target: "es2022",
  minify: true,
  legalComments: "inline",
  define: { "process.env.NODE_ENV": '"production"' },
});

await build({
  entryPoints: ["src/assistantWorker.ts"],
  outfile: "dist/_worker.js",
  bundle: true,
  format: "esm",
  platform: "browser",
  target: "es2022",
  minify: true,
  legalComments: "inline",
  define: { "process.env.NODE_ENV": '"production"' },
});

const js = result.outputFiles.find(({ path }) => path.endsWith(".js")).text;
const css = result.outputFiles.find(({ path }) => path.endsWith(".css")).text;
const csp = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src blob:; worker-src blob:; connect-src 'self'; base-uri 'none'; form-action 'none'";
const html = `<!doctype html>
<html lang="vi">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="${csp}">
  <title>Network Config Assistant</title>
  <style>${css}</style>
</head>
<body>
  <div id="app"></div>
  <noscript>Bật JavaScript để tạo cấu hình ngay trong trình duyệt.</noscript>
  <script>${js.replace(/<\/script/gi, "<\\/script")}</script>
</body>
</html>
`;

await writeFile("dist/index.html", html, "utf8");
await writeFile("dist/_routes.json", JSON.stringify({ version: 1, include: ["/*"], exclude: [] }) + '\n', "utf8");
await writeFile("dist/_headers", [
  '/*',
  `  Content-Security-Policy: ${csp}; frame-ancestors 'none'`,
  '  X-Content-Type-Options: nosniff',
  '  Referrer-Policy: no-referrer',
  '  X-Frame-Options: DENY',
  '',
].join('\n'), "utf8");
console.log("Assistant bundle: dist/index.html + dist/_worker.js");
