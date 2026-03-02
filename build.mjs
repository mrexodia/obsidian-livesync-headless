import esbuild from "esbuild";
import { resolve, dirname } from "path";
import { existsSync } from "fs";
import { fileURLToPath } from "url";

const __dirname = dirname(fileURLToPath(import.meta.url));

/**
 * Try resolving a path that may or may not have a file extension.
 * The livesync-commonlib uses a mix of:
 *   - Paths with .ts extension: from "../common/types.ts"
 *   - Paths without extension:  from "@lib/common/types"
 */
function resolveWithExtensions(basePath) {
  if (existsSync(basePath)) return basePath;
  for (const ext of [".ts", ".js", "/index.ts", "/index.js"]) {
    const withExt = basePath + ext;
    if (existsSync(withExt)) return withExt;
  }
  return basePath; // let esbuild report the error
}

/**
 * Plugin to resolve livesync-commonlib paths and provide necessary mocks.
 *
 * Handles:
 * 1. @lib/* -> lib/src/* (tsconfig paths equivalent)
 * 2. bgWorker.ts -> bgWorker.mock.ts (no Web Workers in Node.js)
 * 3. @/* stubs (obsidian-livesync main app imports we don't have)
 */
const livesyncPlugin = {
  name: "livesync-resolver",
  setup(build) {
    // Mock the Web Worker module - use the mock that runs everything synchronously
    // (same approach as livesync-bridge's deno.jsonc import map)
    build.onResolve({ filter: /bgWorker\.ts$/ }, (args) => {
      if (args.path.includes("bgWorker.mock")) return; // don't intercept the mock itself
      const mockPath = resolve(__dirname, "lib", "src", "worker", "bgWorker.mock.ts");
      return { path: mockPath };
    });

    // Redirect pouchdb-browser.ts to pouchdb-http.ts (no browser storage in headless)
    // This prevents PouchDB plugins being loaded twice
    build.onResolve({ filter: /pouchdb-browser\.ts$/ }, () => {
      return { path: resolve(__dirname, "lib", "src", "pouchdb", "pouchdb-http.ts") };
    });

    // Resolve @lib/* imports to lib/src/* (with extension fallback)
    build.onResolve({ filter: /^@lib\// }, (args) => {
      const relativePath = args.path.replace(/^@lib\//, "");
      const resolved = resolveWithExtensions(resolve(__dirname, "lib", "src", relativePath));
      return { path: resolved };
    });

    // @/lib/src/* imports → resolve to actual lib files (some files use this path)
    build.onResolve({ filter: /^@\/lib\/src\// }, (args) => {
      const relativePath = args.path.replace(/^@\/lib\/src\//, "");
      const resolved = resolveWithExtensions(resolve(__dirname, "lib", "src", relativePath));
      return { path: resolved };
    });

    // Stub remaining @/* imports (obsidian-livesync main app - we don't have these)
    build.onResolve({ filter: /^@\// }, (args) => {
      return { path: args.path, namespace: "stub" };
    });
    // Return a permissive stub that won't fail on named imports
    build.onLoad({ filter: /.*/, namespace: "stub" }, () => {
      return {
        contents: `
          const noop = () => {};
          const noopAsync = () => Promise.resolve();
          const handler = { get: (_, prop) => prop === 'then' ? undefined : noop };
          const proxy = new Proxy(noop, handler);
          export default proxy;
          export const eventHub = { emitEvent: noop, on: noop };
          export const EVENT_ON_UNRESOLVED_ERROR = "EVENT_ON_UNRESOLVED_ERROR";
          export const EVENT_REQUEST_RELOAD_SETTING_TAB = "EVENT_REQUEST_RELOAD_SETTING_TAB";
          export const EVENT_PLUGIN_UNLOADED = "EVENT_PLUGIN_UNLOADED";
          export const OpenKeyValueDatabase = noopAsync;
          export const getContext = noop;
          export const mount = noop;
          export const setContext = noop;
          export const unmount = noop;
          export const LOG_LEVEL_NOTICE = 2;
          export const Logger = noop;
        `,
        loader: "js",
      };
    });

    // Stub svelte imports (UI framework not needed in headless mode)
    build.onResolve({ filter: /^svelte/ }, (args) => {
      return { path: args.path, namespace: "stub" };
    });

    // Stub browser PouchDB adapters (we only need HTTP)
    build.onResolve({ filter: /pouchdb-adapter-idb|pouchdb-adapter-indexeddb|pouchdb-adapter-memory/ }, () => {
      return { path: "pouchdb-adapter-stub", namespace: "stub" };
    });

    // Stub trystero (P2P/WebRTC - not needed for headless)
    build.onResolve({ filter: /^trystero/ }, () => {
      return { path: "trystero", namespace: "stub" };
    });

    // Stub qrcode-generator
    build.onResolve({ filter: /^qrcode-generator/ }, () => {
      return { path: "qrcode-generator", namespace: "stub" };
    });

    // Stub idb (IndexedDB for browser)
    build.onResolve({ filter: /^idb$/ }, () => {
      return { path: "idb", namespace: "stub" };
    });
  },
};

const isWatch = process.argv.includes("--watch");

const buildOptions = {
  entryPoints: ["src/cli.ts"],
  bundle: true,
  platform: "node",
  target: "node22",
  format: "esm",
  outfile: "dist/cli.mjs",
  sourcemap: true,
  plugins: [livesyncPlugin],
  // Mark packages external that don't bundle well or have CJS issues
  external: [
    // Node builtins
    "node:*",
    // PouchDB ecosystem (CJS, plugins conflict when bundled)
    "pouchdb-core",
    "pouchdb-adapter-http",
    "pouchdb-replication",
    "pouchdb-find",
    "pouchdb-mapreduce",
    "pouchdb-merge",
    "pouchdb-utils",
    "pouchdb-errors",
    "transform-pouch",
    // AWS SDK (large, CJS/ESM interop issues)
    "@aws-sdk/*",
    "@smithy/*",
    // CLI dependencies
    "@inquirer/prompts",
    "commander",
    "chalk",
    "ora",
    "chokidar",
  ],
  logLevel: "warning",
  banner: {
    js: [
      "import { createRequire as _createRequire } from 'module';",
      "const require = _createRequire(import.meta.url);",
    ].join("\n"),
  },
};

if (isWatch) {
  const ctx = await esbuild.context(buildOptions);
  await ctx.watch();
  console.log("Watching for changes...");
} else {
  await esbuild.build(buildOptions);
  console.log("Build complete: dist/cli.mjs");
}
