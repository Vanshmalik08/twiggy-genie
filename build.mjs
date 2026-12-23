import { build } from "esbuild";
import { cp, mkdir, copyFile } from "node:fs/promises";
await mkdir("dist", { recursive: true });
await cp("public", "dist", { recursive: true });
await copyFile("web/index.html", "dist/index.html");
await build({
  entryPoints: ["web/app.ts", "web/style.css"],
  bundle: true,
  external: ["/orbit.svg"],
  minify: true,
  outdir: "dist",
  loader: { ".woff2": "file" },
});
