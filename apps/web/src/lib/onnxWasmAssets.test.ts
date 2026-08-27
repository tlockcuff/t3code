import { describe, expect, it } from "vite-plus/test";

import { resolveOnnxWasmBaseUrl } from "./onnxWasmAssets";

describe("resolveOnnxWasmBaseUrl", () => {
  it("resolves against the page origin", () => {
    expect(resolveOnnxWasmBaseUrl("https://app.t3.codes/thread/abc")).toBe(
      "https://app.t3.codes/onnx/",
    );
  });

  it("keeps the desktop custom protocol", () => {
    expect(resolveOnnxWasmBaseUrl("t3code://app/index.html")).toBe("t3code://app/onnx/");
  });

  it("honours a nested base path", () => {
    expect(resolveOnnxWasmBaseUrl("http://localhost:5733/preview/", "/preview/")).toBe(
      "http://localhost:5733/preview/onnx/",
    );
  });
});
