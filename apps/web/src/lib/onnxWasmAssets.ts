export const ONNX_WASM_PUBLIC_DIR = "onnx";

/**
 * ONNX Runtime's WebGPU backend is the JSEP build: it still loads this WASM
 * glue module to host the GPU execution provider. Serving both files ourselves
 * keeps the runtime same-origin instead of falling back to a public CDN, which
 * fails offline, behind a strict CSP, and under the desktop app's custom
 * protocol.
 */
export const ONNX_WASM_FILES = [
  "ort-wasm-simd-threaded.jsep.mjs",
  "ort-wasm-simd-threaded.jsep.wasm",
] as const;

/** Same-origin directory that hosts ONNX Runtime WASM, including Electron custom protocols. */
export function resolveOnnxWasmBaseUrl(pageHref: string, baseUrl = "/"): string {
  const normalizedBase = baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`;
  return new URL(`${normalizedBase}${ONNX_WASM_PUBLIC_DIR}/`, pageHref).href;
}
