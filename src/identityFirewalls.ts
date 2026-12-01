import type { IdentityParse, ObservedDevice } from "./deviceIdentityTypes.ts";
import { forti200gBranchPoint } from "./forti200gBranch.ts";

function fields(lines: readonly string[], name: string): string[] {
  return lines.flatMap((line) => {
    const separator = line.indexOf(":");
    if (separator < 0 || line.slice(0, separator).trim().toLowerCase() !== name) return [];
    return [line.slice(separator + 1).trim()];
  });
}

const fortinetVersion = /^(FortiGate|FortiSwitch)-([a-z0-9]+(?:-[a-z0-9]+)*)[ \t]+v(\d+\.\d+\.\d+)(?:[ \t]*,[ \t]*|[ \t]+)build[ \t]*(\d{4,6})(?:[ \t]*,[ \t]*\d{6})?(?:[ \t]*\(([^()]+)\))?$/i;
const fortinetPrompt = /^(?:([a-z0-9_.-]+)(?:[ \t]*\([^()]*\))*[ \t]*)?#[ \t]*get[ \t]+(sys(?:tem)?|hardware)[ \t]+stat(?:us)?\b/i;
const repeatedFortinetOutput = "Có nhiều kết quả Fortinet. Dán một kết quả của mỗi lệnh từ cùng một thiết bị.";

function fortinetScopeIssue(lines: readonly string[], channel: string | undefined): string | undefined {
  if (channel && !/^ga(?:\.[mf])?$/i.test(channel.trim())) {
    return "Profile Fortinet yêu cầu bản phát hành GA đã đối chiếu.";
  }
  if (fields(lines, "current ha mode").some((mode) => /^(?:a-[ap]|active[- ](?:active|passive))\b/i.test(mode))) {
    return "Profile Fortinet dành cho thiết bị standalone. Kết quả cho thấy HA đang hoạt động.";
  }
  if (fields(lines, "operation mode").some((mode) => /^(?:transparent|tp)\b/i.test(mode))) {
    return "Profile FortiGate yêu cầu chế độ NAT. Kết quả cho thấy thiết bị đang chạy Transparent.";
  }
  if (
    fields(lines, "virtual domain configuration").some((mode) => /^(?:enable(?:d)?|multiple|multi-vdom|split-task)$/i.test(mode)) ||
    fields(lines, "current virtual domain").some((domain) => domain && !/^root$/i.test(domain)) ||
    fields(lines, "virtual domains status").some((value) => {
      const count = /^(\d+)\s+in NAT mode,\s*(\d+)\s+in TP mode$/i.exec(value);
      return count && (Number(count[1]) > 1 || Number(count[2]) > 0);
    })
  ) {
    return "Profile FortiGate yêu cầu VDOM root và chế độ VDOM tắt. Kiểm tra trạng thái VDOM trên thiết bị.";
  }
}

export function parseFortinetIdentity(text: string): IdentityParse {
  const lines = text.split(/\r\n?|\n/);
  const versions = fields(lines, "version").filter((value) => /^Forti(?:Gate|Switch)\b/i.test(value));
  const hardwareModels = fields(lines, "model name");
  if (!versions.length && !hardwareModels.some((value) => /^FortiGate-/i.test(value))) return;

  const version = fortinetVersion.exec(versions[0] ?? "");
  if (versions.length > 1 || hardwareModels.length > 1) {
    return { error: repeatedFortinetOutput };
  }
  if (!version) {
    return { error: "Dán dòng Version từ get system status có đầy đủ model, phiên bản và build." };
  }
  const printedHosts = fields(lines, "hostname").filter((value) => /^[a-z0-9_.-]+$/i.test(value));
  const commands = new Set<string>();
  for (const line of lines) {
    const prompt = fortinetPrompt.exec(line.trim());
    if (!prompt) continue;
    const [, host, command] = prompt;
    const table = /^sys/i.test(command) ? "system" : "hardware";
    if (commands.has(table)) {
      return { error: repeatedFortinetOutput };
    }
    commands.add(table);
    if (host) printedHosts.push(host);
  }
  if (new Set(printedHosts.map((host) => host.toLowerCase())).size > 1) {
    return { error: "Kết quả Fortinet có nhiều hostname. Dán lại các lệnh từ cùng một thiết bị." };
  }

  const [, family, suffix, firmware, build, channel] = version;
  const isSwitch = /^FortiSwitch$/i.test(family);
  const model = `${isSwitch ? "FS" : "FG"}-${suffix.toUpperCase()}`;
  if (hardwareModels.length && hardwareModels[0].toUpperCase() !== `${family}-${suffix}`.toUpperCase()) {
    return { error: "Model từ get hardware status khác model từ get system status. Dán lại hai kết quả từ cùng một thiết bị." };
  }

  const identity: ObservedDevice = { os: isSwitch ? "FortiSwitchOS" : "FortiOS", model, version: firmware, build };
  const branch = forti200gBranchPoint({ model, version: firmware, build });
  if (branch) {
    const branchPoints = fields(lines, "branch point");
    if (branchPoints.length !== 1 || branchPoints[0] !== branch) {
      return { error: `Dán đầy đủ get system status có Branch point: ${branch} để xác minh ${model} build ${build}.` };
    }
  }
  if (model === "FG-90G" || model === "FG-91G") {
    const revisions = fields(lines, "hardware revision");
    const boardIds = fields(lines, "hardware board id");
    if (revisions.length || boardIds.length) {
      const revision = /^rev([12])$/i.exec(revisions[0] ?? "")?.[1];
      const boardRevision = boardIds[0] === "002" ? "1" : boardIds[0] === "003" ? "2" : undefined;
      const provenRevision = revision ?? boardRevision;
      if (
        !provenRevision || hardwareModels.length !== 1 || revisions.length > 1 || boardIds.length > 1 ||
        (revisions.length && !revision) || (boardIds.length && !boardRevision) ||
        (revision && boardRevision && revision !== boardRevision)
      ) {
        return { error: "Kiểm tra Model name, Hardware Revision và Hardware Board ID trong get hardware status của cùng FortiGate 90G/91G." };
      }
      identity.hardwareRevision = `Rev${provenRevision}`;
    }
  }
  if (model === "FG-VM64-KVM" || model === "FG-VM64-KVM-AHV") {
    identity.candidates = ["FG-VM64-KVM", "FG-VM64-KVM-AHV"];
  }
  const scopeIssue = fortinetScopeIssue(lines, channel);
  if (scopeIssue) identity.scopeIssue = scopeIssue;
  return { identity };
}

const panosVmLicenses = ["VM-50", "VM-100", "VM-300", "VM-500", "VM-700"];
const panosPrivatePlatforms = ["ESXi", "KVM", "Hyper-V"];
const panosCloudPlatforms = ["AWS", "OCI", "GCP", "Azure"];
const panosVmModes = new Map([
  ["vmware esxi", "ESXi"],
  ["kvm", "KVM"],
  ["amazon aws", "AWS"],
  ["microsoft azure", "Azure"],
  ["gce", "GCP"],
]);
const panosPrompt = /^(?:(?<user>[\w.-]+)@)?(?<host>[\w.-]+)(?:\((?<state>[a-z-]+)\))?[>#]\s*(?<command>.*)$/i;
const panosInfoCommand = /^show[ \t]+system[ \t]+info\b/i;
const panosHaState = /^(?:active|passive|active-primary|active-secondary|suspended|non-functional|initial|tentative)$/i;
const panosEnabled = /^(?:on|yes|enable(?:d)?)$/i;

function panosVmIdentity(lines: readonly string[], identity: ObservedDevice): IdentityParse {
  const licenses = fields(lines, "vm-license");
  const modes = fields(lines, "vm-mode");
  const cloudModes = fields(lines, "cloud-mode");
  if (licenses.length > 1 || modes.length > 1 || cloudModes.length > 1) {
    return { error: "Có nhiều trường nhận diện VM-Series. Dán một kết quả show system info cho một thiết bị." };
  }
  const license = licenses[0]?.toUpperCase();
  const cloud = cloudModes[0]?.toLowerCase();
  const platform = panosVmModes.get(modes[0]?.toLowerCase() ?? "");
  const fixedLicense = license && panosVmLicenses.includes(license) ? license : undefined;
  if (license && /^VM-\d/.test(license) && !fixedLicense) {
    return { error: "License VM-Series trong kết quả chưa có profile tương ứng." };
  }
  if (platform && platform !== "KVM" && (
    (cloud === "cloud" && panosPrivatePlatforms.includes(platform)) ||
    (cloud === "non-cloud" && panosCloudPlatforms.includes(platform))
  )) {
    return { error: "vm-mode và cloud-mode không thống nhất. Chạy lại show system info trên một VM-Series." };
  }
  // PAN-OS uses the KVM base image on more than one hypervisor, including Nutanix AHV.
  const compatiblePlatform = platform === "KVM" && cloud === "cloud" ? undefined : platform;
  if (!fixedLicense && !compatiblePlatform) {
    return { error: "Chưa đủ thông tin chọn VM-Series. Đối chiếu vm-license, vm-mode và cloud-mode trong show system info." };
  }
  let platforms = [...panosPrivatePlatforms, ...panosCloudPlatforms];
  if (compatiblePlatform) platforms = [compatiblePlatform];
  else if (cloud === "cloud") platforms = panosCloudPlatforms;
  else if (cloud === "non-cloud") platforms = panosPrivatePlatforms;
  const candidates = (fixedLicense ? [fixedLicense] : panosVmLicenses).flatMap((capacity) =>
    platforms.filter((target) => capacity !== "VM-50" || panosPrivatePlatforms.includes(target))
      .map((target) => `${capacity}-${target}`),
  );
  if (!candidates.length) return { error: "Danh mục chưa có profile VM-Series cho license và nền tảng đã nhận diện." };
  if (fixedLicense && compatiblePlatform && compatiblePlatform !== "KVM") {
    return { identity: { ...identity, model: candidates[0] } };
  }
  return { identity: { ...identity, candidates } };
}

export function parsePanosIdentity(text: string): IdentityParse {
  const lines = text.split(/\r\n?|\n/);
  const models = fields(lines, "model");
  const versions = fields(lines, "sw-version");
  const panosModel = /^PA-(?:VM|\d+[a-z0-9]*(?:-[a-z0-9]+)*)$/i;
  if (!versions.length && !models.some((model) => panosModel.test(model))) return;
  const prompts = lines.flatMap((line) => {
    const prompt = panosPrompt.exec(line.trim())?.groups;
    return prompt && (prompt.user || panosInfoCommand.test(prompt.command)) ? [prompt] : [];
  });
  const commands = prompts.filter((prompt) => panosInfoCommand.test(prompt.command));
  const hosts = new Set(prompts.map((prompt) => prompt.host.toLowerCase()));
  if (models.length > 1 || versions.length > 1 || commands.length > 1 || hosts.size > 1) {
    return { error: "Có nhiều kết quả PAN-OS. Dán một kết quả show system info cho một thiết bị." };
  }
  const model = models[0]?.toUpperCase();
  const version = versions[0]?.toLowerCase();
  if (!model || !panosModel.test(model) || !version || !/^\d+\.\d+\.\d+(?:-h\d+)?$/.test(version)) {
    return { error: "Dán model của firewall Palo Alto và sw-version đầy đủ từ show system info, gồm hậu tố hotfix nếu có." };
  }
  const identity: ObservedDevice = { os: "PAN-OS", model, version };
  if (fields(lines, "multi-vsys").some((value) => panosEnabled.test(value))) {
    identity.scopeIssue = "Profile PAN-OS dành cho firewall một VSYS. Kết quả cho thấy multi-vsys đang bật.";
  } else if (fields(lines, "advanced-routing").some((value) => panosEnabled.test(value))) {
    identity.scopeIssue = "Profile PAN-OS dùng virtual router truyền thống. Kết quả cho thấy Advanced Routing đang bật.";
  } else if (prompts.some((prompt) => panosHaState.test(prompt.state ?? ""))) {
    identity.scopeIssue = "Profile PAN-OS dành cho thiết bị standalone. Console cho thấy thiết bị thuộc HA.";
  }
  return model === "PA-VM" ? panosVmIdentity(lines, identity) : { identity };
}
