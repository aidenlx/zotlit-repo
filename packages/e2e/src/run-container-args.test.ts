import { describe, expect, it } from "vitest";

import { GPU_RENDER_NODE } from "./gpu-mode.ts";
import type { RunContainerInput } from "./run-container-args.ts";
import { runContainerArgs } from "./run-container-args.ts";

const workspaceRoot = "/home/me/worktree";
const results = "/home/me/worktree/.scratch/e2e-results/run";
const imageTag = "zotlit-e2e:image";

const base: RunContainerInput = {
  uid: 501,
  gid: 20,
  worktree: "0123456789abcdef",
  ownerPid: 42,
  workspaceRoot,
  results,
  arch: "arm64",
  worktreeVolume: "zotlit-e2e-worktree-arm64-u501-0123456789ab",
  repeat: 3,
  hostEnv: { WALK_SECRET_TOKEN: "x", HOME: "/home/me", DISPLAY: ":0" },
  vnc: undefined,
  cpus: 4,
  imageTag,
  vitestArgs: ["--project=desktop", "-v", "/tmp/.X11-unix:/x", "-p", "1:1"],
};

/** Each mount and publish request in the docker options, in all the forms docker accepts. */
function hostAccess(args: string[]) {
  expect(args[0]).toBe("run");
  const options = args.slice(1, args.indexOf(imageTag));
  const mounts: { flag: string; value: string }[] = [];
  const publish: { flag: string; value: string }[] = [];
  const flags: string[] = [];
  for (let index = 0; index < options.length; index++) {
    const option = options[index]!;
    if (!option.startsWith("-")) continue;
    const equals = option.indexOf("=");
    const [flag, inline] = option.startsWith("--")
      ? equals < 0
        ? [option, undefined]
        : [option.slice(0, equals), option.slice(equals + 1)]
      : [option.slice(0, 2), option.slice(2).replace(/^=/u, "") || undefined];
    const take = () => inline ?? options[++index] ?? "";
    flags.push(flag);
    if (["-v", "--volume", "--mount", "--volumes-from"].includes(flag))
      mounts.push({ flag, value: take() });
    else if (["-p", "--publish"].includes(flag))
      publish.push({ flag, value: take() });
    else if (["-P", "--publish-all"].includes(flag))
      publish.push({ flag, value: inline ?? "" });
    else if (["--network", "--net"].includes(flag)) {
      const value = take();
      if (value === "host") publish.push({ flag, value });
    }
  }
  return { mounts, publish, flags };
}

/** The host path or volume that a mount reads, whether it is a host path, and whether the guest can write it. */
function mountSource({ flag, value }: { flag: string; value: string }) {
  if (flag === "--mount") {
    const fields = new Map(
      value.split(",").map((field) => {
        const [key, ...rest] = field.split("=");
        return [key!, rest.join("=")] as const;
      }),
    );
    const type = fields.get("type") ?? "volume";
    const source = fields.get("source") ?? fields.get("src") ?? "";
    const options = [...fields.keys()].filter((key) =>
      key.startsWith("volume-"),
    );
    const readonly = ["readonly", "ro"].some(
      (key) => fields.has(key) && !["false", "0"].includes(fields.get(key)!),
    );
    return { host: type !== "volume" || options.length > 0, source, readonly };
  }
  if (flag === "--volumes-from")
    return { host: true, source: value, readonly: value.endsWith(":ro") };
  const parts = value.split(":");
  if (parts.length === 1) return { host: false, source: "", readonly: false };
  return {
    host: !/^[\w][\w.-]*$/u.test(parts[0]!),
    source: parts[0]!,
    readonly: (parts[2] ?? "").split(",").includes("ro"),
  };
}

/** The docker run options whose effect stays inside the container. */
const CONTAINED_OPTIONS = [
  "--rm",
  "--init",
  "--user",
  "--group-add",
  "--interactive",
  "--memory",
  "--cpus",
  "--shm-size",
  "--name",
  "--label",
  "--mount",
  "--env",
  "--publish",
];

const withVnc: RunContainerInput = { ...base, vnc: "5901" };
const isolationCases = [withVnc, { ...base, worktreeVolume: undefined }];

describe("runContainerArgs", () => {
  it.each(isolationCases)(
    "binds only the worktree and the evidence folder from the host (vnc $vnc, volume $worktreeVolume)",
    (input) => {
      const mounts = hostAccess(runContainerArgs(input)).mounts.map(
        (mount) => ({
          ...mountSource(mount),
          shown: `${mount.flag} ${mount.value}`,
        }),
      );
      expect(
        mounts
          .filter(
            ({ host, source }) =>
              host && ![workspaceRoot, results].includes(source),
          )
          .map(({ shown }) => shown),
        "the Run Container takes no host X socket, host fonts or clipboard, so it binds only the worktree and the evidence folder",
      ).toEqual([]);
      expect(
        mounts
          .filter(
            ({ host, source }) =>
              !host && source !== "" && !source.startsWith("zotlit-e2e-"),
          )
          .map(({ shown }) => shown),
        "the Run Container mounts only its own zotlit-e2e- volumes",
      ).toEqual([]);
    },
  );

  it.each(isolationCases)(
    "lets root in the guest change only the container (vnc $vnc, volume $worktreeVolume)",
    (input) => {
      const args = runContainerArgs(input);
      const { mounts, flags } = hostAccess(args);
      expect(
        flags.filter((flag) => !CONTAINED_OPTIONS.includes(flag)),
        "an option outside CONTAINED_OPTIONS can let root in the guest change the host (--privileged, --cap-add, --device, --pid=host); confirm that its effect stays in the container, then add it to the list",
      ).toEqual([]);
      expect(
        mounts
          .map((mount) => ({
            ...mountSource(mount),
            shown: `${mount.flag} ${mount.value}`,
          }))
          .filter(
            ({ host, source, readonly }) =>
              host && source !== results && !readonly,
          )
          .map(({ shown }) => shown),
        "the guest writes only the evidence folder of the host; bind the worktree readonly",
      ).toEqual([]);
    },
  );

  it("gives the guest the render node of the GPU only when the run asks for it", () => {
    const devices = (hostEnv: RunContainerInput["hostEnv"]) => {
      const args = runContainerArgs({ ...base, hostEnv });
      return args.filter((_, index) => args[index - 1] === "--device");
    };
    expect(devices({})).toEqual([]);
    expect(devices({ ZOTLIT_E2E_GPU: "1" })).toEqual([GPU_RENDER_NODE]);
  });

  it("limits the CPUs of the container, except in a performance run", () => {
    expect(runContainerArgs(base)).toContain("--cpus=4");
    expect(
      runContainerArgs({ ...base, cpus: undefined }).filter((arg) =>
        arg.startsWith("--cpus"),
      ),
    ).toEqual([]);
  });

  it.each([base, withVnc])(
    "publishes only the opt-in VNC port, on 127.0.0.1 (vnc $vnc)",
    (input) => {
      const { publish } = hostAccess(runContainerArgs(input));
      expect(
        publish.map(({ flag, value }) => `${flag} ${value}`),
        "the Run Container publishes no host port except the opt-in VNC port on 127.0.0.1",
      ).toEqual(input.vnc ? [`--publish 127.0.0.1:${input.vnc}:5900`] : []);
    },
  );
});
