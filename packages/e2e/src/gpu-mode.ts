export const GPU_ENV = "ZOTLIT_E2E_GPU";
export const GPU_RENDER_NODE = "/dev/dri/renderD128";

type Env = Readonly<Record<string, string | undefined>>;

export function gpuRequested(env: Env): boolean {
  return env[GPU_ENV] === "1";
}

export function renderingNotice(env: Env): string {
  return gpuRequested(env)
    ? "Rendering: Obsidian draws on the GPU of this Mac, with WebGL. WebGPU has no adapter. CI and the default run draw in software."
    : `Rendering: software, as in CI, so WebGL is off. Set ${GPU_ENV}=1 to test WebGL or to profile drawing on the GPU of this Mac.`;
}

export const GPU_LAUNCH = {
  args: [
    "--ignore-gpu-blocklist",
    "--use-gl=angle",
    "--use-angle=vulkan",
    "--enable-features=Vulkan,DefaultANGLEVulkan,VulkanFromANGLE",
  ],
  env: {
    // Venus only: Chromium also reports "enabled" on lavapipe, the software driver of the same package.
    VK_DRIVER_FILES: "/usr/share/vulkan/icd.d/virtio_icd.json",
    // Xvfb has no DRI3, which Mesa needs to present without this.
    MESA_VK_WSI_DEBUG: "sw",
  },
} as const;

const GPU_FEATURES = ["gpu_compositing", "webgl"] as const;
export type GpuFeatureStatus = {
  readonly [Feature in (typeof GPU_FEATURES)[number]]?: string;
};

export function featuresOffGpu(status: GpuFeatureStatus): string[] {
  return GPU_FEATURES.filter(
    (feature) => !status[feature]?.startsWith("enabled"),
  ).map((feature) => `${feature}: ${status[feature] ?? "absent"}`);
}
