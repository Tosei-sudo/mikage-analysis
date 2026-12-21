// GPU の名前から、WebGL を CPU で代わりに描いているか（Canvas より遅いので使わない）を見分ける。
import { describe, expect, it } from "vitest";
import { isRealGpu, shortGpu } from "../../src/map/gpu";

const REAL = [
  "ANGLE (Intel, Intel(R) UHD Graphics 620 (0x00005917) Direct3D11 vs_5_0 ps_5_0, D3D11)",
  "ANGLE (NVIDIA, NVIDIA RTX A2000 (0x00002531) Direct3D11 vs_5_0 ps_5_0, D3D11)",
  "ANGLE (AMD, AMD Radeon(TM) Graphics (0x00001638) Direct3D11 vs_5_0 ps_5_0, D3D11)",
];
const FAKE = [
  "",
  "ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)",
  "ANGLE (Microsoft, Microsoft Basic Render Driver (0x0000008C) Direct3D11 vs_5_0 ps_5_0, D3D11)",
  "ANGLE (VMware, Inc., VMware SVGA 3D (0x00000405) Direct3D11 vs_5_0 ps_5_0, D3D11)",
  "llvmpipe (LLVM 15.0.7, 256 bits)",
];

describe("GPU の見分け", () => {
  it("本物の GPU だけ WebGL を使う", () => {
    expect(REAL.map(isRealGpu)).toEqual(REAL.map(() => true));
    expect(FAKE.map(isRealGpu)).toEqual(FAKE.map(() => false));
  });
  it("「このツールについて」に出す名前", () => {
    expect(REAL.map(shortGpu)).toEqual(["Intel(R) UHD Graphics 620", "NVIDIA RTX A2000", "AMD Radeon(TM) Graphics"]);
    expect(shortGpu(FAKE[2])).toBe("Microsoft Basic Render Driver");
  });
});
