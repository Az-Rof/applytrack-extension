import { cp, lstat, mkdtemp, readFile, readdir, realpath, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import postcss from "postcss";
import tailwind from "@tailwindcss/postcss";

const root = await realpath(fileURLToPath(new URL("../", import.meta.url)));
const source = join(root, "src");
const output = join(root, "dist");
const staging = await mkdtemp(join(root, ".extension-build-"));

async function copy(from, to = from) {
  const destination = join(staging, to);
  await cp(join(source, from), destination, { recursive: true });
}

try {
  const manifest = JSON.parse(await readFile(join(source, "manifest.json"), "utf8"));
  const target = "chrome" + manifest.minimum_chrome_version;
  const { version } = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
  const chromeVersion = version.replace(/^(\d+\.\d+\.\d+)-(\d+)$/, "$1.$2");
  if (manifest.version !== chromeVersion) throw new Error("Manifest and package versions must match.");

  await Promise.all([
    copy("manifest.json"),
    copy("worker.mjs"),
    cp(join(root, "LICENSE"), join(staging, "LICENSE")),
    copy("assets/icons", "icons"),
    copy("job-boards/content", "adapters"),
    copy("background"),
    copy("vault"),
    copy("applications/model.mjs"),
    copy("reminders"),
    ...["board-readers.mjs", "capture.mjs", "indeed-posting.mjs", "jobstreet-posting.mjs", "platforms.mjs", "readers.mjs"]
      .map((name) => copy("job-boards/" + name)),
    ...["dashboard.html", "popup.html", "capture-panel.html", "vault.html", "style.css"].map((name) => copy("ui/" + name, name)),
    copy("ui/interface.mjs"),
    ...["inter-latin.woff2", "inter-OFL.txt"].map((name) => copy("assets/" + name, "ui/" + name)),
    ...["legacy/build/pdf.worker.min.mjs", "cmaps", "standard_fonts", "LICENSE"].map((name) =>
      cp(join(root, "node_modules", "pdfjs-dist", name), join(staging, "ui", "pdfjs", name.split("/").at(-1)), { recursive: true })),
  ]);

  const bundleOptions = {
    absWorkingDir: root,
    bundle: true,
    platform: "browser",
    format: "esm",
    target,
  };
  await Promise.allSettled([
    build({
      ...bundleOptions,
      format: "iife",
      entryPoints: ["src/job-boards/content/content.js", "src/job-boards/content/jobstreet.js"],
      outdir: join(staging, "adapters"),
    }),
    build({
      ...bundleOptions,
      entryPoints: { dashboard: "src/ui/dashboard.jsx", popup: "src/ui/popup.mjs", "capture-panel": "src/ui/capture-panel.mjs" },
      outdir: join(staging, "ui"),
      splitting: true,
      chunkNames: "chunks/[name]-[hash]",
      minify: true,
      legalComments: "linked",
      jsx: "automatic",
    }),
    build({
      ...bundleOptions,
      entryPoints: ["src/job-boards/platform-sync.mjs"],
      outfile: join(staging, "job-boards", "platform-sync.mjs"),
      external: ["../applications/model.mjs", "./platforms.mjs"],
    }),
  ]).then((results) => {
    for (const result of results) {
      if (result.status === "rejected") throw result.reason;
    }
  });

  const stylesheet = join(source, "ui", "dashboard.css");
  const styles = await postcss([tailwind({ base: root, optimize: true })])
    .process(await readFile(stylesheet, "utf8"), { from: stylesheet });
  const font = '@font-face{font-family:Inter;src:url("./inter-latin.woff2") format("woff2");font-weight:100 900;font-display:swap}:root{--font-inter:Inter}';
  await writeFile(join(staging, "ui", "dashboard.css"),
    font + "\n" + styles.css + "\nbody{font-family:var(--font-sans);font-size:inherit}\n");

  const previous = await lstat(output).catch((error) => {
    if (error.code !== "ENOENT") throw error;
    return null;
  });
  if (previous) {
    if (!previous.isDirectory() || previous.isSymbolicLink() || await realpath(output) !== output) {
      throw new Error("Build output must be a directory inside the project.");
    }
    if (!(await readdir(output)).includes("manifest.json")) {
      throw new Error("Move existing files out of dist before building.");
    }
    await rm(output, { recursive: true });
  }
  await rename(staging, output);
} finally {
  await rm(staging, { recursive: true, force: true });
}
