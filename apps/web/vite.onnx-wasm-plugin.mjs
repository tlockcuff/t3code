import * as Fs from "node:fs";
import { createRequire } from "node:module";
import * as Path from "node:path";

const ONNX_WASM_PUBLIC_DIR = "onnx";
const ONNX_WASM_FILES = ["ort-wasm-simd-threaded.jsep.mjs", "ort-wasm-simd-threaded.jsep.wasm"];

function transformersOnnxDistDir() {
  // Resolve through kokoro-js (a direct web dependency). Transformers does
  // not export package.json, so we take dirname of its published entry.
  const packageJsonCandidates = [
    Path.join(process.cwd(), "package.json"),
    Path.join(process.cwd(), "apps/web/package.json"),
  ];
  let lastError;
  for (const packageJson of packageJsonCandidates) {
    try {
      const requireFromApp = createRequire(packageJson);
      const fromKokoro = createRequire(requireFromApp.resolve("kokoro-js"));
      return Path.dirname(fromKokoro.resolve("@huggingface/transformers"));
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError ?? new Error("Could not resolve @huggingface/transformers.");
}

export function serveOnnxWasmPlugin() {
  const allowed = new Set(ONNX_WASM_FILES);
  return {
    name: "t3-onnx-wasm-assets",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const urlPath = req.url?.split("?")[0] ?? "";
        const prefix = `/${ONNX_WASM_PUBLIC_DIR}/`;
        if (!urlPath.startsWith(prefix)) {
          next();
          return;
        }
        const name = Path.posix.basename(urlPath);
        if (!allowed.has(name)) {
          next();
          return;
        }
        const filePath = Path.join(transformersOnnxDistDir(), name);
        res.setHeader(
          "Content-Type",
          name.endsWith(".wasm") ? "application/wasm" : "text/javascript; charset=utf-8",
        );
        Fs.createReadStream(filePath)
          .on("error", () => {
            res.statusCode = 404;
            res.end();
          })
          .pipe(res);
      });
    },
    generateBundle() {
      const distDir = transformersOnnxDistDir();
      for (const name of ONNX_WASM_FILES) {
        this.emitFile({
          type: "asset",
          fileName: `${ONNX_WASM_PUBLIC_DIR}/${name}`,
          source: Fs.readFileSync(Path.join(distDir, name)),
        });
      }
    },
  };
}
