import type { GaiaClusterInput } from "./deployment.ts";
import { gaiaClusterActive, gaiaClusterStatusCommands, type GaiaClusterTarget } from "./gaiaClusterObservation.ts";
import type { Generation } from "./generate.ts";
import type { DeviceCatalogEntry, Issue, PreviewBlock, ProjectInput } from "./model.ts";
import { gaia } from "./platforms/gaia.ts";
import { portNameMap, resolvePortSelection, splitPortRow } from "./portRange.ts";
import { preflightFilename } from "./preflight.ts";
import { integerInRange, parseCidr, validHostname, type ParsedAddress } from "./validator.ts";

const installation = "https://sc1.checkpoint.com/documents/R82/WebAdminGuides/EN/CP_R82_Installation_and_Upgrade_Guide/Content/Topics-IUG/Installing-ClusterXL-Cluster.htm";
const requirements = "https://sc1.checkpoint.com/documents/R82/WebAdminGuides/EN/CP_R82_ClusterXL_AdminGuide/Content/Topics-CXLG/ClusterXL-Requirements-and-Compatibility.htm";
const bondRequirements = "https://sc1.checkpoint.com/documents/R82/WebAdminGuides/EN/CP_R82_ClusterXL_AdminGuide/Content/Topics-CXLG/Bond-Load-Sharing-Mode-in-Cluster.htm";
const maximumItems = "https://sc1.checkpoint.com/documents/R82/WebAdminGuides/EN/CP_R82_RN/Content/Topics-RN/Maximum-Supported-Items.htm";
const maxInterfaces = 1024;
const baselineFiles = { a: "01-gaia-cluster-baseline-a.cli", b: "02-gaia-cluster-baseline-b.cli" } as const;
const networkFiles = { a: "03-gaia-cluster-network-a.cli", b: "04-gaia-cluster-network-b.cli" } as const;
const activationFile = "05-gaia-cluster-activate.cli";
export const gaiaClusterNetworkFiles: readonly string[] = [networkFiles.a, networkFiles.b, activationFile];
const sides = ["a", "b"] as const;
export const gaiaClusterPreparationCommands = ["show version all", "show asset system", "show installer packages installed", "show management interface",
  "show interfaces all", "show bonding groups", "show route", "fwaccel stat"] as const;
const readOnlyChecks = [...new Set([...gaiaClusterPreparationCommands, ...gaiaClusterStatusCommands, "show cluster members interfaces all"])];

type Side = typeof sides[number];
type NetworkField = "ports" | "lags" | "vlans";
type AddressPair = { a: string; b: string; prefix: number };
type ClusterRow = AddressPair & { interface: string; vip: string; links: string[] };
type ClusterLink = { id: string; port: string; role: "Data" | "Sync" | "OOB"; endpoint: string };
type ClusterPlan = { issues: Issue[]; management?: AddressPair; sync?: AddressPair & { port: string }; rows: ClusterRow[];
  main?: ClusterRow; activation: string[]; network?: Record<Side, string>; links: ClusterLink[] };
type ClusterFile = typeof baselineFiles[Side] | typeof networkFiles[Side] | typeof activationFile;

export function supportsGaiaCluster(device?: DeviceCatalogEntry): boolean {
  return device !== undefined && gaia.devices.some(({ vendor, os, model, version, build }) =>
    device.vendor === vendor && device.os === os && device.model === model && device.version === version && device.build === build);
}

function cidrText(value: string): { parsed: ParsedAddress; prefix: number } | undefined {
  const parsed = parseCidr(value);
  const prefix = Number(value.split("/")[1]);
  if (parsed && prefix >= 2) return { parsed, prefix };
}

function sameSubnet(a: ParsedAddress, b: ParsedAddress): boolean {
  return a.first === b.first && a.last === b.last;
}

function rangesOverlap(a: ParsedAddress, b: ParsedAddress): boolean {
  return a.first <= b.last && b.first <= a.last;
}

function otherSyncAddress(a: ParsedAddress, prefix: number): string {
  if (prefix !== 30 && prefix !== 31) return "";
  const octets = a.address.split(".");
  octets[3] = String(Number(octets[3]) ^ (prefix === 30 ? 3 : 1));
  return octets.join(".");
}

function nodeProject(input: ProjectInput, hostname: string, plan?: Record<NetworkField, string>): ProjectInput {
  const { inactivityTimeout, ntpPrimary, ntpSecondary } = input.platform ?? {};
  return { ...input, device: { ...input.device, hostname }, deployment: undefined,
    platform: { ...(inactivityTimeout && { inactivityTimeout }), ...(ntpPrimary && { ntpPrimary }), ...(ntpSecondary && { ntpSecondary }), ...plan } };
}

export function gaiaClusterPlan(input: ProjectInput, settings: GaiaClusterInput, device: DeviceCatalogEntry): ClusterPlan {
  const issues: Issue[] = [];
  const rows: ClusterRow[] = [];
  const links: ClusterLink[] = [];
  const activation: string[] = [];
  const report = (field: string, message: string, line?: number) => issues.push({ path: `deployment.${field}`,
    section: "interfaces", severity: "error", message: line === undefined ? message : `Dòng ${line} · ${message}`, line });
  if (!supportsGaiaCluster(device)) {
    issues.push({ path: "deployment.kind", section: "device", severity: "error", message: "Chọn hai Quantum 6200, 6400 hoặc 6600 cùng model chạy Gaia R82." });
    return { issues, rows, links, activation };
  }

  const hostnameA = input.device.hostname;
  const hostnameB = settings.peerHostname;
  if (!validHostname(hostnameB) || hostnameA.toLowerCase() === hostnameB.toLowerCase()) {
    report("peerHostname", "Nhập hostname node B hợp lệ, khác node A.");
  }
  if (!validHostname(settings.clusterName) || [hostnameA, hostnameB].some((host) => host.toLowerCase() === settings.clusterName.toLowerCase())) {
    report("clusterName", "Nhập tên đối tượng cluster hợp lệ, khác tên hai node.");
  }
  if (settings.failback !== "active-up" && settings.failback !== "primary-up") report("failback", "Chọn cách phục hồi vai trò Active.");

  const physical = portNameMap(device.ports);
  const lacp = portNameMap(device.ports.filter(({ lacp }) => lacp));
  const syncPort = physical.get(settings.syncPort.toLowerCase());
  if (!syncPort) report("syncPort", "Chọn cổng vật lý onboard dành riêng cho Sync.");

  const managementA = cidrText(settings.managementA);
  const managementB = cidrText(settings.managementB);
  let management: AddressPair | undefined;
  if (!managementA) report("managementA", "Nhập IPv4/CIDR quản trị đã chọn khi khởi tạo Gaia của node A.");
  if (!managementB || (managementA && (!sameSubnet(managementA.parsed, managementB.parsed) ||
    managementB.parsed.address === managementA.parsed.address))) {
    report("managementB", "Nhập IP quản trị node B khác node A và cùng subnet quản trị, gồm cả prefix.");
  } else if (managementA) {
    management = { a: managementA.parsed.address, b: managementB.parsed.address, prefix: managementA.prefix };
    for (const side of sides) links.push({ id: `OOB-${side.toUpperCase()}`, port: "Management mặt trước · tên CLI TBD", role: "OOB",
      endpoint: `Node ${side.toUpperCase()} → Switch OOB · TBD` });
  }

  const syncA = cidrText(settings.syncAddressA);
  let sync: ClusterPlan["sync"];
  if (!syncA || syncA.prefix === 32) {
    report("syncAddressA", "Nhập IPv4/CIDR cho Sync node A. Dùng prefix /2 đến /31.");
  } else {
    const b = settings.syncAddressB || otherSyncAddress(syncA.parsed, syncA.prefix);
    const syncB = b.includes("/") ? cidrText(b)?.parsed : parseCidr(`${b}/${syncA.prefix}`);
    if (!syncB || !sameSubnet(syncA.parsed, syncB) || syncB.address === syncA.parsed.address) {
      report("syncAddressB", "Nhập IP Sync node B khác node A và cùng subnet. /30 hoặc /31 có thể để wizard tính.");
    } else if ([managementA, managementB].some((address) => address && rangesOverlap(address.parsed, syncA.parsed))) {
      report("syncAddressA", "Subnet Sync chồng lấn với subnet quản trị OOB.");
    } else if (syncPort) {
      sync = { port: syncPort, a: syncA.parsed.address, b: syncB.address, prefix: syncA.prefix };
      links.push({ id: "SYNC-01", port: syncPort, role: "Sync", endpoint: `Node A ${syncPort} ↔ Node B ${syncPort}` });
    }
  }

  const nodeLines: Record<Side, Record<NetworkField, string[]>> = { a: { ports: [], lags: [], vlans: [] }, b: { ports: [], lags: [], vlans: [] } };
  const routed = new Set<string>();
  const membership = new Set<string>();
  const bonds = new Map<string, string[]>();
  const physicalParents = new Set<string>();
  const tagged = new Set<string>();
  const claims = [managementA?.parsed, managementB?.parsed, syncA?.parsed].filter((entry): entry is ParsedAddress => entry !== undefined);
  const linkIds = new Map<string, string[]>();

  function dataLinks(port: string): string[] {
    const current = linkIds.get(port);
    if (current) return current;
    const index = String(linkIds.size + 1).padStart(2, "0");
    const ids = sides.map((side) => {
      const id = `DATA-${side.toUpperCase()}${index}`;
      links.push({ id, port, role: "Data", endpoint: `Node ${side.toUpperCase()} → Switch dữ liệu · TBD` });
      return id;
    });
    linkIds.set(port, ids);
    return ids;
  }

  function traffic(values: string[], fail: (message: string) => void): Omit<ClusterRow, "interface" | "links"> | undefined {
    const a = cidrText(values[0] ?? "");
    if (values.length !== 3 || !a || a.prefix > 29) {
      fail("Nhập IPv4/CIDR của A, IP của B và VIP. Subnet Cluster cần đủ ba IP khả dụng, từ /2 đến /29.");
      return;
    }
    const b = parseCidr(`${values[1]}/${a.prefix}`);
    const vip = parseCidr(`${values[2]}/${a.prefix}`);
    if (!b || !vip || !sameSubnet(a.parsed, b) || !sameSubnet(a.parsed, vip) || new Set([a.parsed.address, b.address, vip.address]).size !== 3) {
      fail("Ba địa chỉ A, B và VIP phải là IP khả dụng, khác nhau và cùng subnet.");
      return;
    }
    if (claims.some((claim) => rangesOverlap(a.parsed, claim))) {
      fail("Subnet Cluster chồng lấn với quản trị, Sync hoặc interface dữ liệu khác.");
      return;
    }
    claims.push(a.parsed);
    return { a: a.parsed.address, b: b.address, vip: vip.address, prefix: a.prefix };
  }

  function enter(field: NetworkField, parse: (tokens: string[], fail: (message: string) => void) => Record<Side, string> | undefined) {
    const source = settings[field];
    for (const [index, line] of source.split(/\r?\n/).entries()) {
      const fail = (message: string) => report(field, message, index + 1);
      let prepared: Record<Side, string> | undefined;
      if (/[\x00-\x08\x0a-\x1f\x7f-\x9f\u2028\u2029]|\p{Cf}/u.test(line)) {
        fail("Dòng có ký tự điều khiển. Nhập lại thiết kế interface.");
      } else if (line.trim()) {
        prepared = parse(splitPortRow(line), fail);
      }
      for (const side of sides) nodeLines[side][field].push(prepared?.[side] ?? "");
    }
  }

  enter("ports", ([raw = "", ...values], fail) => {
    const port = physical.get(raw.toLowerCase());
    if (!port || port === syncPort || routed.has(port)) {
      fail("Chọn cổng onboard chưa dùng và khác cổng Sync.");
      return;
    }
    const addresses = traffic(values, fail);
    if (!addresses) return;
    routed.add(port);
    rows.push({ interface: port, ...addresses, links: dataLinks(port) });
    return { a: `${port} ${addresses.a}/${addresses.prefix}`, b: `${port} ${addresses.b}/${addresses.prefix}` };
  });

  enter("lags", ([id = "", selection = "", ...values], fail) => {
    const name = `bond${id}`;
    if (!integerInRange(id, 0, 1024) || bonds.has(name) || (values.length && values.length !== 3)) {
      fail("Dùng ID bond duy nhất từ 0 đến 1024, member và tùy chọn ba địa chỉ A/B/VIP.");
      return;
    }
    const members = resolvePortSelection(selection, lacp);
    if (typeof members === "string") { fail(members); return; }
    if (members.names.length < 2 || members.names.some((port) => port === syncPort || routed.has(port) || membership.has(port))) {
      fail("Mỗi bond cần ít nhất hai cổng chưa gán và khác cổng Sync.");
      return;
    }
    const addresses = values.length ? traffic(values, fail) : undefined;
    if (values.length && !addresses) return;
    const ids = members.names.flatMap(dataLinks);
    bonds.set(name, members.names);
    members.names.forEach((port) => membership.add(port));
    const common = `${id} ${members.names.join("+")}`;
    if (!addresses) return { a: common, b: common };
    routed.add(name);
    rows.push({ interface: name, ...addresses, links: ids });
    return { a: `${common} ${addresses.a}/${addresses.prefix}`, b: `${common} ${addresses.b}/${addresses.prefix}` };
  });

  enter("vlans", ([rawParent = "", tag = "", ...values], fail) => {
    const key = rawParent.toLowerCase();
    const parent = physical.get(key) ?? (bonds.has(key) ? key : undefined);
    const unit = `${parent}.${tag}`;
    if (!parent || parent === syncPort || routed.has(parent) || membership.has(parent) ||
      !integerInRange(tag, 2, 4094) || tagged.has(unit)) {
      fail("Chọn parent chưa có IP, khác Sync và không phải member của bond. VLAN ID duy nhất trên parent, từ 2 đến 4094.");
      return;
    }
    const addresses = traffic(values, fail);
    if (!addresses) return;
    tagged.add(unit);
    const members = bonds.get(parent);
    if (!members) physicalParents.add(parent);
    rows.push({ interface: unit, ...addresses, links: members ? members.flatMap(dataLinks) : dataLinks(parent) });
    return { a: `${parent} ${tag} ${addresses.a}/${addresses.prefix}`, b: `${parent} ${tag} ${addresses.b}/${addresses.prefix}` };
  });

  const interfaceCount = device.ports.length + bonds.size + tagged.size;
  if (interfaceCount > maxInterfaces) {
    report("vlans", `Thiết kế có ${interfaceCount} interface trên mỗi node, vượt giới hạn ${maxInterfaces} của R82 non-VSX. Tính cả cổng trong danh mục, bond và VLAN.`);
  }
  if (!rows.length && !issues.some(({ path }) => ["deployment.ports", "deployment.lags", "deployment.vlans"].includes(path))) {
    report("ports", "Khai báo ít nhất một interface Cluster có IP từng node và VIP.");
  }
  const main = settings.mainInterface ? rows.find((row) => row.interface === settings.mainInterface.toLowerCase()) : rows[0];
  if (settings.mainInterface && !main) report("mainInterface", "Chọn interface Cluster đã khai báo để dùng VIP chính trong SmartConsole.");

  const plan: ClusterPlan = { issues, management, sync, rows, main, activation, links };
  if (!issues.length && validHostname(hostnameA) && sync && main) {
    const network: Record<Side, string> = { a: "", b: "" };
    for (const side of sides) {
      nodeLines[side].ports.push(`${sync.port} ${sync[side]}/${sync.prefix}`);
      const inputFields = nodeLines[side];
      const output = gaia.generate(nodeProject(input, side === "a" ? hostnameA : hostnameB,
        { ports: inputFields.ports.join("\n"), lags: inputFields.lags.join("\n"), vlans: inputFields.vlans.join("\n") }), device);
      for (const issue of output.issues) {
        if (issue.section === "interfaces" && !issue.pending && !issues.some(({ path, line }) => path === issue.path.replace("platform.", "deployment.") && line === issue.line)) {
          issues.push({ ...issue, path: issue.path.replace("platform.", "deployment.") });
        }
      }
      network[side] = output.previewBlocks?.find(({ file }) => file === "02-interfaces.cli")?.cli ?? "";
    }
    if (!issues.length && network.a && network.b) {
      plan.network = network;
      activation.push(...[sync.port, ...physicalParents, ...[...routed].filter((port) => !bonds.has(port)), ...tagged]
        .map((port) => `set interface ${port} state on`));
    }
  }
  return plan;
}

export function gaiaClusterTarget(input: ProjectInput, settings: GaiaClusterInput, plan: ClusterPlan): GaiaClusterTarget | undefined {
  if (!plan.network || !plan.sync || !plan.main) return;
  return { clusterName: settings.clusterName, failback: settings.failback, nameA: input.device.hostname, nameB: settings.peerHostname,
    syncPort: plan.sync.port, syncA: plan.sync.a, syncB: plan.sync.b, addresses: plan.rows.map(({ a, b }) => ({ a, b })),
    fingerprint: JSON.stringify([plan.management, plan.sync.prefix, plan.rows, plan.main.interface, plan.links, plan.network]) };
}

function checklist(input: ProjectInput, settings: GaiaClusterInput, device: DeviceCatalogEntry, plan: ClusterPlan, active?: Side): string {
  const { management, sync, rows, main, links } = plan;
  const hostnameA = validHostname(input.device.hostname) ? input.device.hostname : "TBD";
  const hostnameB = validHostname(settings.peerHostname) ? settings.peerHostname : "TBD";
  const clusterName = validHostname(settings.clusterName) ? settings.clusterName : "TBD";
  const valid = plan.network !== undefined;
  const address = (pair: AddressPair | undefined, side: Side) => pair ? `${pair[side]}/${pair.prefix}` : "TBD";
  return [
    "# ClusterXL High Availability", "", `Hai Check Point ${device.product} chạy Gaia ${device.version}.`,
    `- Đối tượng ClusterXL ${clusterName} dùng VIP chính ${valid && main ? `${main.vip} trên ${main.interface}` : "TBD"}.`,
    `- Node A ${hostnameA} dùng OOB ${address(management, "a")}. Node B ${hostnameB} dùng OOB ${address(management, "b")}.`,
    `- Khi node ưu tiên phục hồi, chọn ${settings.failback === "primary-up" ? "Switch to higher priority Cluster Member. Đưa node A lên đầu danh sách." : "Maintain current active Cluster Member."}`,
    "", "## Bảng đấu cáp", "", "| Mã link | Vai trò | Cổng | Đầu nối |", "|---|---|---|---|",
    ...links.map(({ id, role, port, endpoint }) => `| ${id} | ${role} | ${port} | ${endpoint} |`),
    "", "## SmartConsole · Network Management", "", "| Interface | Network Type | Node A | Node B | VIP | Link |", "|---|---|---|---|---|---|",
    `| Quản trị Gaia · cổng Management mặt trước, tên CLI TBD | Private | ${address(management, "a")} | ${address(management, "b")} | — | OOB-A, OOB-B |`,
    `| ${sync?.port ?? "TBD"} | Sync | ${address(sync, "a")} | ${address(sync, "b")} | — | SYNC-01 |`,
    ...rows.map((row) => `| ${row.interface} | Cluster | ${address(row, "a")} | ${address(row, "b")} | ${row.vip}/${row.prefix} | ${row.links.join(", ")} |`),
    "", "## Trình tự thao tác", "",
    "1. Chuẩn bị hai gateway mới chuyên dụng cùng model, CPU, phiên bản Gaia, OS build và hotfix. Đối chiếu cùng Software Blades, cấu hình định tuyến động, số CoreXL Firewall instance và trạng thái SecureXL. Chuẩn bị console, giấy phép, đồng bộ giờ và backup. Giữ đường dữ liệu cách ly khỏi mạng đang chạy.",
    "2. Trong Gaia First Time Configuration Wizard, chọn Security Gateway, Unit is a part of a cluster và ClusterXL cho từng node. Dùng cổng Management chuyên dụng trên mặt trước và IP quản trị theo bảng. Nhập mỗi khóa SIC trực tiếp vào Gaia Portal và SmartConsole. Dùng cùng hostname Gaia và tên Cluster Member object trong thiết kế.",
    `3. Dùng show management interface và show interfaces all trên cả hai console để xác nhận OOB chạy trên cổng Management chuyên dụng. Giữ cổng quản trị, IP/subnet quản trị và mọi alias giữ lại ngoài cấu hình Sync, bond và dữ liệu. Đối chiếu cổng rảnh, các tuyến liên quan và tổng interface thực tế không vượt ${maxInterfaces} trên mỗi node. Tính thêm card hoặc interface logic đang có ngoài danh mục trước khi chạy baseline và khối mạng riêng từng node.`,
    ...(settings.lags.trim() ? ["   - Với bond 802.3ad, dùng fwaccel stat để xác nhận SecureXL đang bật trên cả hai node. Nối mọi member của một bond vào cùng một switch logic hỗ trợ và đã cấu hình 802.3ad. Dùng một nhóm LACP ở phía switch cho mỗi bond của từng node."] : []),
    "4. Nối Sync trực tiếp theo bảng và chuẩn bị VLAN trên các đoạn mạng cách ly. Bật đúng các interface đã chuẩn bị trên cả hai node bằng khối kích hoạt riêng, vẫn giữ cách ly khỏi lưu lượng thật. Đối chiếu link và IP qua console rồi lưu bằng save config theo quy trình.",
    "5. Trong SmartConsole, mở Objects Pane → New → More → Network Object → Gateways and Servers → Cluster → Cluster. Chọn Wizard Mode, Check Point ClusterXL và High Availability. Dùng VIP chính và xác nhận Security Management Server có thể kết nối các địa chỉ cần thiết. Thêm cả hai Cluster Member theo IP quản trị, khởi tạo SIC và đợi Trust established.",
    "6. Tại Cluster Topology, chọn Private use of each member cho OOB, Cluster Synchronization → Primary only cho Sync, và Representing a cluster interface cho mỗi mạng dữ liệu. Nhập từng VIP và subnet mask theo bảng. Chọn Edit Cluster’s Properties khi kết thúc wizard. Trong Network Management, đối chiếu lại vai trò Private, Sync và Cluster. Bật Use State Synchronization, đặt failback như trên. Kiểm tra External/Internal, topology, anti-spoofing, VIP, VLAN và định tuyến theo thiết kế đã duyệt.",
    "7. Publish và cài Access Control Policy đã duyệt đến cluster trong môi trường cách ly. Đọc lại show cluster state, show cluster members interfaces all và show cluster statistics sync trên hai node. So khớp tên, role, VIP từng cổng và hotfix đang chạy trước khi thử failover theo kế hoạch rồi kết nối lưu lượng thật.",
    ...(valid && plan.activation.length ? ["", "Khối bật interface sau khi đối chiếu đấu cáp, dùng trên hai node:", "", "```text", ...plan.activation, "```"] : []),
    "", "## Kết quả đối chiếu", "",
    active ? `- Hai console khớp vai trò. Node ${active.toUpperCase()} Active tại thời điểm đọc. Đối chiếu các VIP, trạng thái đường cáp, hotfix và failover thực tế theo bước 7.`
      : "- Chờ hai kết quả console khớp design và vai trò Active/Standby.",
    "", `[Check Point · Triển khai ClusterXL R82](${installation})`, `[Check Point · Điều kiện ClusterXL](${requirements})`,
    `[Check Point · Giới hạn interface R82](${maximumItems})`,
    ...(settings.lags.trim() ? [`[Check Point · Điều kiện bond Load Sharing](${bondRequirements})`] : []), "",
  ].join("\n");
}

export function generateGaiaCluster(input: ProjectInput, settings: GaiaClusterInput, result: Generation): Generation {
  const { device, issues, blocks, files, previewBlocks } = result;
  if (!device || !supportsGaiaCluster(device)) {
    issues.push({ path: "deployment.kind", section: "device", severity: "error", message: "Chọn hai Quantum 6200, 6400 hoặc 6600 cùng model chạy Gaia R82." });
    return result;
  }
  const plan = gaiaClusterPlan(input, settings, device);
  issues.push(...plan.issues);
  const target = gaiaClusterTarget(input, settings, plan);
  const reviewed = target !== undefined && settings.reviewed === true;
  const active = target ? gaiaClusterActive(settings.status?.a, settings.status?.b, device, target) : undefined;

  function include(file: ClusterFile, { title, cli, detail }: Omit<PreviewBlock, "file">, ready: boolean) {
    previewBlocks.push({ file, title, cli, detail });
    if (ready) {
      blocks.push({ file, title, cli });
      files.push({ name: file, text: cli, detail });
    }
  }

  const hostnames = { a: input.device.hostname, b: settings.peerHostname };
  const differentHosts = hostnames.a.toLowerCase() !== hostnames.b.toLowerCase();
  for (const side of sides) {
    const hostname = hostnames[side];
    if (!validHostname(hostname) || (side === "b" && !differentHosts)) continue;
    const output = gaia.generate(nodeProject(input, hostname), device);
    if (side === "a" || !validHostname(hostnames.a)) {
      result.baselineItems = output.controls ?? [];
      issues.push(...output.issues);
    }
    const baseline = output.blocks.find(({ file }) => file === "01-baseline.cli");
    if (baseline && !output.issues.some(({ section, severity }) => section === "baseline" && severity === "error")) include(baselineFiles[side], { title: `ClusterXL · Baseline node ${side.toUpperCase()}`, cli: baseline.cli,
      detail: `Console Gaia Clish của ${hostname}. Đặt hostname trước khi đưa node vào SmartConsole. Dùng cổng Management chuyên dụng cho OOB.` }, reviewed);
  }
  if (plan.network) {
    const checkBond = settings.lags.trim() ? " Với bond, xác nhận SecureXL bật trên cả hai bằng fwaccel stat trước khi nạp." : "";
    for (const side of sides) include(networkFiles[side], { title: `ClusterXL · Chuẩn bị mạng node ${side.toUpperCase()}`, cli: plan.network[side],
      detail: `Console của ${hostnames[side]}. Dùng cổng Management chuyên dụng cho OOB. Đối chiếu cổng, IP/subnet quản trị và alias giữ lại nằm ngoài khối lệnh. Giữ cáp dữ liệu rời hoặc ở mạng cách ly.${checkBond}` }, reviewed);
    if (plan.activation.length) include(activationFile, { title: "ClusterXL · Bật interface trên từng node", cli: plan.activation.join("\n") + "\n",
      detail: "Dùng trên hai console Gaia sau khối chuẩn bị. Giữ cổng OOB ngoài khối lệnh, đối chiếu đấu cáp và giữ dữ liệu cách ly trước khi cài policy." }, reviewed);
  }
  if (target && !settings.reviewed) issues.push({ path: "deployment.reviewed", section: "interfaces", severity: "error", pending: true,
    message: "Xác nhận hai gateway mới, OOB trên cổng Management chuyên dụng và cổng rảnh để tải tệp chuẩn bị ClusterXL." });
  if (target && !active) {
    const bothRead = settings.status?.a && settings.status.b;
    for (const side of sides) {
      if (!bothRead && settings.status?.[side]) continue;
      issues.push({ path: `deployment.status.${side}`, section: "interfaces", severity: "error", pending: true,
        message: bothRead ? "Hai kết quả chưa khớp vai trò hoặc thông số của cặp. Đọc lại cả hai console."
          : `Đọc trạng thái node ${side.toUpperCase()} sau khi dựng cặp và cài policy.` });
    }
  }
  files.unshift({ name: preflightFilename, text: readOnlyChecks.join("\n") + "\n", detail: "Chạy từng nhóm kiểm tra trên console riêng của mỗi node." });
  files.push({ name: "review-checklist.md", text: checklist(input, settings, device, plan, active) });
  return result;
}
