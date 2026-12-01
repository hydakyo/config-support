import type { DeploymentOutput, FortiGateHaInput } from "./deployment.ts";
import { fgcpObservationCommands, fgcpVmStatusCommands, readFgcpVmNode } from "./fgcpObservation.ts";
import { fgcpVmHeartbeatPair, fgcpVmProfile, fgcpVmSelectedPort, type FgcpVmHeartbeatPort } from "./fgcpVmDesign.ts";
import { fgcpVmPrepCommands, type FgcpVmPreparation, type FgcpVmResources } from "./fgcpVmPreparation.ts";
import { fgcpDesignIssues, fgcpNodeFiles, fgcpNodePreview, fgcpPriorityDefaults } from "./fortigateHa.ts";
import type { DeviceCatalogEntry, Issue } from "./model.ts";
import { preflightFilename } from "./preflight.ts";
import { integerInRange, parseCidr } from "./validator.ts";

type Side = "a" | "b";
type Pair = NonNullable<ReturnType<typeof fgcpVmHeartbeatPair>>;

const sides = ["a", "b"] as const;
const fortiosDocs = "https://docs.fortinet.com/document/fortigate";
const unicastGuide = (version: string) => `${fortiosDocs}/${version}/administration-guide/871027`;

function identity(device: DeviceCatalogEntry, hostname: string, input: FortiGateHaInput) {
  const { model, version, build } = device;
  return { hostnameA: hostname, hostnameB: input.peerHostname, model, version, build,
    groupName: input.groupName, groupId: input.groupId, sessionPickup: input.sessionPickup };
}

export function readFortiGateVmHaStatus(text: string, device: DeviceCatalogEntry, hostname: string, input: FortiGateHaInput, side: Side) {
  const port = fgcpVmSelectedPort(input.vmHeartbeatPort);
  const pair = fgcpVmHeartbeatPair(input.vmAddressA ?? "", input.vmAddressB);
  if (!port || !pair || !fgcpVmProfile(device)) return { error: "Chọn vNIC và hoàn tất IPv4 heartbeat trước khi đọc trạng thái cụm." } as const;
  const result = readFgcpVmNode(text, identity(device, hostname, input), {
    port, addressA: pair.a.address, addressB: pair.b.address, mask: pair.a.mask, side,
  });
  if (result.observation) {
    const { serialA, serialB } = result.observation;
    if (serialA.slice(0, 6) !== serialB.slice(0, 6)) return { error: "Hai VM cần cùng loại license triển khai." } as const;
    if ((input.vmPreparation?.a && input.vmPreparation.a.serial !== serialA) || (input.vmPreparation?.b && input.vmPreparation.b.serial !== serialB)) {
      return { error: "Serial thành viên khác với console đã đọc khi chuẩn bị. Kiểm tra đúng cặp VM rồi đọc lại." } as const;
    }
  }
  return result;
}

function currentPreparation(row: FgcpVmPreparation | undefined, device: DeviceCatalogEntry,
  port: FgcpVmHeartbeatPort, address: Pair[Side]): row is FgcpVmPreparation {
  return Boolean(row && row.model === device.model && row.version === device.version && row.build === device.build && row.port === port &&
    /^FGVM[A-Z0-9]{12}$/.test(row.serial) && !/^FGVM(?:00|EV)/.test(row.serial) && /^(?:[0-9a-f]{2}:){5}[0-9a-f]{2}$/.test(row.mac) &&
    (!row.address || (row.address.address === address.address && row.address.mask === address.mask)));
}

export function fgcpVmPreparationIssue(a: FgcpVmPreparation, b: FgcpVmPreparation): string | undefined {
  if (a.serial === b.serial) return "Hai VM cần serial khác nhau. Dán console của node còn lại.";
  if (a.mac === b.mac) return "Hai vNIC heartbeat có MAC trùng. Kiểm tra cách tạo bản sao VM và cấu hình trên hypervisor.";
  if (a.serial.slice(0, 6) !== b.serial.slice(0, 6)) return "Hai VM cần cùng loại license triển khai.";
  if (differentVcpu(a.resources, b.resources)) {
    return "Số vCPU được cấp hoặc giới hạn license của hai VM khác nhau. Đối chiếu VM Resources và license.";
  }
}

function differentVcpu(a?: FgcpVmResources, b?: FgcpVmResources) {
  return Boolean(a && b && (a.vcpu !== b.vcpu || a.vcpuLimit !== b.vcpuLimit));
}

export function fgcpVmPrimary(input: FortiGateHaInput, device: DeviceCatalogEntry, hostname: string) {
  const port = fgcpVmSelectedPort(input.vmHeartbeatPort);
  const pair = fgcpVmHeartbeatPair(input.vmAddressA ?? "", input.vmAddressB);
  const a = input.vmStatus?.a;
  const b = input.vmStatus?.b;
  if (!fgcpVmProfile(device) || !port || !pair || !a || !b || fgcpDesignIssues(input, hostname).length ||
    !integerInRange(input.priorityA ?? fgcpPriorityDefaults.a, 0, 255) || !integerInRange(input.priorityB ?? fgcpPriorityDefaults.b, 0, 255) ||
    !integerInRange(input.heartbeatPriority1 ?? "50", 0, 512)) return;
  const design = identity(device, hostname, input);
  if ((a.primary !== "a" && a.primary !== "b") ||
    Object.entries(design).some(([key, value]) => a[key as keyof typeof design] !== value || b[key as keyof typeof design] !== value) ||
    a.port !== port || b.port !== port || a.addressA !== pair.a.address || b.addressA !== pair.a.address ||
    a.addressB !== pair.b.address || b.addressB !== pair.b.address || a.mask !== pair.a.mask || b.mask !== pair.b.mask || a.primary !== b.primary ||
    a.serialA !== b.serialA || a.serialB !== b.serialB || a.serialA === a.serialB || differentVcpu(a.resources, b.resources) ||
    ![a.serialA, a.serialB].every((serial) => /^FGVM(?!00|EV)[A-Z0-9]{12}$/.test(serial)) || a.serialA.slice(0, 6) !== a.serialB.slice(0, 6) ||
    (input.vmPreparation?.a && input.vmPreparation.a.serial !== a.serialA) ||
    (input.vmPreparation?.b && input.vmPreparation.b.serial !== a.serialB)) return;
  return { side: a.primary, name: a.primary === "a" ? hostname : input.peerHostname, serial: a.primary === "a" ? a.serialA : a.serialB,
    model: device.model, version: device.version, build: device.build };
}

function nodeCommands(side: Side, hostname: string, input: FortiGateHaInput, port: FgcpVmHeartbeatPort, pair: Pair) {
  const local = pair[side];
  const peer = pair[side === "a" ? "b" : "a"];
  const priority = side === "a" ? input.priorityA ?? fgcpPriorityDefaults.a : input.priorityB ?? fgcpPriorityDefaults.b;
  return {
    system: ["config system interface", `    edit "${port}"`, "        set mode static", `        set ip ${local.address} ${local.mask}`,
      "        unset allowaccess", "        set ip-managed-by-fortiipam disable", "    next", "end",
      "config system global", `    set hostname "${hostname}"`, "end"],
    mode: ["config system ha", "    set mode a-p"],
    settings: [`    set group-id ${input.groupId}`, `    set group-name "${input.groupName}"`,
      `    set hbdev "${port}" ${input.heartbeatPriority1 ?? "50"}`, `    set priority ${priority}`, "    set override disable",
      `    set session-pickup ${input.sessionPickup ? "enable" : "disable"}`, "    set unicast-hb enable", `    set unicast-hb-peerip ${peer.address}`, "end"],
  };
}

function nodeGuide(side: Side, hostname: string, input: FortiGateHaInput, port: FgcpVmHeartbeatPort, pair: Pair,
  preparation: FgcpVmPreparation, hostPreparation?: string) {
  const commands = nodeCommands(side, hostname, input, port, pair);
  return [
    `# FortiGate-VM HA · Node ${side.toUpperCase()} · ${hostname}`, "",
    `Đích nạp serial \`${preparation.serial}\`, vNIC \`${port}\`, MAC \`${preparation.mac}\` khi đọc. Xác nhận serial và MAC trên đúng VM trước khi tiếp tục. Giữ hai console hypervisor sẵn sàng. Cô lập bootstrap, data và heartbeat của từng VM khi chuẩn bị.`, "",
    ...(hostPreparation ? [hostPreparation, ""] : []),
    "1. Qua console, chạy lại nhóm lệnh chuẩn bị để kiểm tra vNIC, IP và refcnt. So subnet dự kiến với port1 và các mạng đã gắn. Chỉ tiếp tục khi cổng và các phụ thuộc còn đúng, có bản sao lưu. Dừng nếu một lệnh nạp báo lỗi.", "",
    "```text", ...fgcpVmPrepCommands(port), "```", "",
    "Nạp khối đặt địa chỉ heartbeat và hostname.", "",
    "```text", ...commands.system, "```", "",
    "2. Kiểm tra IP, VRF 0 và cổng đứng riêng. Vào ngữ cảnh HA qua console rồi chọn Active/Passive. Giữ nguyên ngữ cảnh.", "",
    "```text", ...commands.mode, "```", "",
    `3. Kiểm tra \`${port}\` xuất hiện khi dùng \`set hbdev ?\`. Trong cùng ngữ cảnh, nhập riêng \`set password\` với mật khẩu HA của đơn vị trên console. Hai node dùng cùng mật khẩu. Sau khi thiết bị chấp nhận, nhập các dòng sau.`, "",
    "```text", ...commands.settings, "```", "",
    `4. Kiểm tra \`get system ha status\` trên console. Sau khi cả hai node đã dựng đúng, chỉ nối hai \`${port}\` vào cùng mạng heartbeat riêng. Giữ bootstrap và data cách ly. Dán trạng thái của cả hai console vào wizard để xác nhận đồng bộ và chọn đúng Primary.`, "",
    `[Fortinet · Unicast HA](${unicastGuide(preparation.version)})`, "",
  ].join("\n");
}

export function renderFortiGateVmHa(input: FortiGateHaInput, device: DeviceCatalogEntry, hostname: string, networkRequested: boolean): DeploymentOutput {
  const output: DeploymentOutput = { designReady: false, ready: false, issues: [], files: [], blocks: [] };
  const profile = fgcpVmProfile(device);
  if (!profile) return output;
  const report = (field: string, message: string, pending = false) => {
    output.issues.push({ path: `deployment.${field}`, section: "interfaces", severity: "error", message, ...(pending ? { pending: true } : {}) });
  };
  output.issues.push(...fgcpDesignIssues(input, hostname));
  const port = fgcpVmSelectedPort(input.vmHeartbeatPort);
  if (!port) report("vmHeartbeatPort", "Chọn vNIC heartbeat từ port2 đến port4 đã gắn trên cả hai VM.");
  const pair = fgcpVmHeartbeatPair(input.vmAddressA ?? "", input.vmAddressB);
  const addressA = parseCidr(input.vmAddressA ?? "");
  if (!addressA || addressA.first === addressA.last) report("vmAddressA", "Nhập địa chỉ host IPv4/CIDR của node A trên subnet heartbeat riêng có ít nhất hai địa chỉ.");
  else if (!pair) report("vmAddressB", "Nhập IP host khác cùng subnet cho node B. Với /30 hoặc /31, wizard tự điền địa chỉ còn lại.");
  for (const key of ["priorityA", "priorityB"] as const) {
    if (input[key] !== undefined && !integerInRange(input[key], 0, 255)) report(key, "Nhập priority từ 0 đến 255.");
  }
  if (input.heartbeatPriority1 !== undefined && !integerInRange(input.heartbeatPriority1, 0, 512)) {
    report("heartbeatPriority1", "Nhập priority heartbeat từ 0 đến 512.");
  }
  const designReady = !output.issues.length;
  output.designReady = designReady;
  if (designReady && pair && port) {
    output.previewBlocks = sides.map((side, index) => {
      const name = side === "a" ? hostname : input.peerHostname;
      const commands = nodeCommands(side, name, input, port, pair);
      return fgcpNodePreview(fgcpNodeFiles[index], `FortiGate-VM · HA node ${side.toUpperCase()} · ${name}`,
        `Dùng console của ${name}. Đối chiếu vNIC ${port} và địa chỉ heartbeat. Cô lập bootstrap, dữ liệu và heartbeat trong lúc chuẩn bị.`,
        commands, { verifyHeartbeatIp: true });
    });
  }
  const primary = designReady ? fgcpVmPrimary(input, device, hostname) : undefined;
  if (primary) output.verifiedPrimary = primary;
  const pairRead = Boolean(input.vmPairRead || input.vmStatus?.a || input.vmStatus?.b);
  const prepA = input.vmPreparation?.a;
  const prepB = input.vmPreparation?.b;
  if (designReady && pair && port && !pairRead) {
    if (!currentPreparation(prepA, device, port, pair.a)) report("vmPreparation.a", "Đọc console node A để xác nhận vNIC heartbeat và license.", true);
    if (!currentPreparation(prepB, device, port, pair.b)) report("vmPreparation.b", "Đọc console node B để xác nhận vNIC heartbeat và license.", true);
    if (prepA && prepB) {
      const issue = fgcpVmPreparationIssue(prepA, prepB);
      if (issue) report("vmPreparation.b", issue);
    }
    if (!output.issues.length) {
      if (input.haPrepReviewed === true && prepA && prepB) {
        for (const [index, side] of sides.entries()) {
          const name = side === "a" ? hostname : input.peerHostname;
          output.files.push({ name: fgcpNodeFiles[index],
            text: nodeGuide(side, name, input, port, pair, side === "a" ? prepA : prepB, profile.hostPreparation),
            detail: `Chuẩn bị và cấu hình qua console của ${name}.` });
        }
      } else report("haPrepReviewed", "Đối chiếu MAC, license, tài nguyên, console, bản sao lưu và mạng ảo trước khi xuất hướng dẫn.", true);
    }
  }
  if (!primary) {
    for (const side of sides.filter((side) => !input.vmStatus?.[side])) {
      report(`vmStatus.${side}`, `Đọc trạng thái đã ghép từ console node ${side.toUpperCase()}.`, true);
    }
    if (designReady && input.vmStatus?.a && input.vmStatus.b) {
      report("vmStatus.b", differentVcpu(input.vmStatus.a.resources, input.vmStatus.b.resources)
        ? "Hai console báo khác số vCPU được cấp hoặc giới hạn license. Kiểm tra VM Resources và đọc lại."
        : "Hai console chưa cho cùng cặp, cổng/IP heartbeat hoặc Primary. Chạy lại liên tiếp trên hai node.");
    }
  }
  output.ready = Boolean(primary);
  const checks = [...new Set([...(port ? fgcpVmPrepCommands(port) : ["get system status"]), ...(port ? fgcpVmStatusCommands(port) : fgcpObservationCommands),
    "diagnose sys ha checksum cluster", ...(networkRequested ? ["get system interface physical", "show system interface port1", "get router info routing-table all"] : [])])];
  output.files.push({ name: preflightFilename, text: [...checks, ""].join("\n"), detail: "Lệnh chỉ đọc theo từng giai đoạn. Sao chép đúng nhóm lệnh trong wizard để dán kết quả." });
  output.files.push({ name: "review-checklist.md", detail: "Trình tự nạp, quản trị qua hypervisor và kiểm thử failover.", text: [
    "# Review FortiGate-VM HA Active/Passive", "",
    `- ${device.model} · ${profile.platform} · FortiOS ${device.version} build ${device.build} · hai VM mới, NAT, VDOM root.`,
    ...(pair && port ? [`- Heartbeat qua \`${port}\` trên cùng ${profile.network} riêng. Node A \`${pair.a.address}/${pair.prefix}\`, node B \`${pair.b.address}/${pair.prefix}\`.`] : []),
    ...(primary ? [`- Primary từ kết quả đã đọc là \`${primary.name}\` · serial \`${primary.serial}\`. Kiểm tra lại vai trò nếu vừa failover.`] : []), "",
    "## Chuẩn bị và ghép cụm", "",
    "1. Kích hoạt license riêng cho từng VM trước khi cô lập mạng. Đối chiếu cùng loại license, entitlement, vCPU, RAM, driver và thứ tự vNIC trên hypervisor. Xác nhận cùng phiên bản, cùng model, backup và hai console. Triển khai trên hai máy chủ vật lý nếu cần chịu lỗi cả máy chủ.",
    ...(profile.hostPreparation ? [`   ${profile.hostPreparation}`] : []),
    `2. Dành ${profile.network} hoặc VLAN riêng chỉ nối vNIC heartbeat của cặp. Kiểm tra IP không trùng, VRF 0, FortiIPAM không tự gán IP và tách khỏi mạng quản trị/dữ liệu. Nếu có lọc nội bộ, kiểm tra UDP/730, TCP/703 và UDP/703 hai chiều giữa hai VM. Giữ vNIC bootstrap và data tách khỏi mạng dùng chung trong lúc dựng cặp.`,
    primary ? "3. Cặp đã được đối chiếu từ hai console. Đọc lại trạng thái nếu thay đổi mạng heartbeat hoặc vừa chuyển Primary."
      : pairRead ? "3. Hoàn tất đọc lại trạng thái của cả hai console để kiểm tra cùng cặp và Primary."
        : `3. Khi dựng hai VM standalone, làm theo \`${fgcpNodeFiles[0]}\` trên node A và \`${fgcpNodeFiles[1]}\` trên node B. Chỉ kết nối heartbeat khi hai cấu hình sẵn sàng. Dán kết quả hai console để kiểm tra đúng hai serial, IP unicast, vai trò, heartbeat Up và trạng thái in-sync.`,
    "4. Ngay trước khi nạp cấu hình chung, chạy lại `get system ha status` và đối chiếu hai serial in-sync cùng Primary. Nạp qua console của Primary hiện tại. Đối chiếu checksum sau khi nạp. Cấu hình bootstrap trên port1 có thể đồng bộ từ Primary. Rà lại IP, gateway, mạng quản trị và đường liên lạc cấp phép trước khi nối lại. Dùng thiết kế quản trị riêng nếu cần địa chỉ khác nhau cho từng node.",
    "5. Đối chiếu ánh xạ vNIC và VLAN trên cả hai hypervisor. Kiểm tra ARP và lưu lượng khi chuyển node. Thiết kế giám sát riêng cho lỗi đường dữ liệu khi vNIC vẫn báo Up. Thử sự cố heartbeat trong lab với data cách ly để quan sát tình trạng cả hai node cùng active. Khi cần hoàn tác, cách ly node cần tách rồi dùng console và bản sao lưu.", "",
    ...(output.issues.length ? ["## Mục cần hoàn thành trong wizard", "", ...output.issues.map(({ message }) => `- [ ] ${message}`), ""] : []),
    `- [Fortinet · ${profile.platform}](${profile.guide})`,
    `- [Fortinet · Ma trận hypervisor](${fortiosDocs}/${device.version}/fortios-release-notes/157310/virtualization-environments)`,
    `- [Fortinet · Unicast HA](${unicastGuide(device.version)})`,
    `- [Fortinet · Kiểm tra đồng bộ](${fortiosDocs}/${device.version}/administration-guide/63913/check-ha-synchronization-status)`,
    ...(profile.platform === "Hyper-V" ? ["- [Microsoft · Mạng ảo Hyper-V](https://learn.microsoft.com/en-us/windows-server/virtualization/hyper-v/plan/plan-hyper-v-networking-in-windows-server)"] : []),
    "- [Fortinet · Lỗi đường dữ liệu trong cụm VM](https://community.fortinet.com/fortigate-3/technical-tip-fortigate-vm-ha-failover-is-not-triggering-as-expected-213713)", "",
  ].join("\n") });
  return output;
}
