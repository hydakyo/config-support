import type { ComwareIrfInput } from "./deployment.ts";
import type { Generation } from "./generate.ts";
import type { Block, DeviceCatalogEntry, Issue, ProjectInput } from "./model.ts";
import { comware, configureComwareNetwork } from "./platforms/comware.ts";
import { preflightFilename } from "./preflight.ts";
import { integerInRange, parseCidr, validHostname } from "./validator.ts";

export const comwareIrfRenumberFile = "01-irf-member-b-renumber.cli";
export const comwareIrfSetupFiles = ["02-irf-member-a-links.cli", "03-irf-member-b-links.cli"] as const;
export const comwareIrfMadFile = "04-irf-bfd-mad.cli";
const baselineName = "05-irf-baseline.cli";
const interfacesName = "06-irf-interfaces.cli";
const docs = "https://arubanetworking.hpe.com/techdocs/Switches/FlexNetwork/5140-EI";
const guide = `${docs}/5200-7784.pdf`;
const commands = `${docs}/5200-7798.pdf`;

export const comwareIrfFormCommands = ["display irf", "display irf topology", "display irf link", "display irf configuration"] as const;
export const comwareIrfMadCommands = ["display mad verbose", "display bfd session"] as const;

export function comwareIrfHardware(device?: DeviceCatalogEntry) {
  if (device?.os !== "Comware 7" || device.vendor !== "hpe" || device.version !== "7.1.070" || device.build !== "R6351P02-US") return;
  const copper = device.model === "JL828A" ? 24 : device.model === "JL829A" ? 48 : undefined;
  if (copper === undefined) return;
  return {
    ports: [`Ten-GigabitEthernet1/0/${copper + 3}`, `Ten-GigabitEthernet1/0/${copper + 4}`] as const,
    madPort: `GigabitEthernet1/0/${copper}`,
  };
}

export function supportsComwareIrf(device?: DeviceCatalogEntry): boolean {
  return Boolean(comwareIrfHardware(device));
}

const memberPort = (port: string, member: 1 | 2) => port.replace("1/0/", `${member}/0/`);
const cliPort = (port: string) => port.replace(/([A-Za-z])(\d)/, "$1 $2");
const cli = (lines: string[]) => ["system-view", ...lines, "return", ""].join("\n");
const linkCable = "HPE X240 10G SFP+ DAC JD095C, JD096C, JD097C hoặc JG081C";

export function comwareIrfNetworkDevice(device: DeviceCatalogEntry): DeviceCatalogEntry {
  const hardware = comwareIrfHardware(device);
  if (!hardware) return { ...device, ports: [] };
  const reserved = new Set<string>([...hardware.ports, hardware.madPort]);
  const ports = device.ports.filter(({ name }) => !reserved.has(name));
  return {
    ...device, ports: ([1, 2] as const).flatMap((member) => ports.map((port) => ({
      ...port, name: memberPort(port.name, member), label: `${member}/0/${port.label}`,
      verification: `Cổng dữ liệu member ${member} sau khi cụm IRF đã ghép.`,
    }))),
  };
}

export function comwareIrfMadPair(value: string) {
  const subnet = value.endsWith("/30") ? parseCidr(value) : undefined;
  if (!subnet || subnet.address.startsWith("169.254.")) return;
  const octets = subnet.address.split(".");
  const last = Number(octets[3]);
  octets[3] = String(last % 4 === 1 ? last + 1 : last - 1);
  return { a: subnet.address, b: octets.join("."), subnet };
}

export function planComwareIrfNetwork(device: DeviceCatalogEntry, settings: ComwareIrfInput) {
  const issues: Issue[] = [];
  function report(field: string, message: string, line?: number) {
    issues.push({ path: `deployment.${field}`, section: "interfaces", severity: "error", message, ...(line === undefined ? {} : { line }) });
  }
  const { madVlan, madAddress, vlans, ports, lacp } = settings;
  const network = configureComwareNetwork({ vlans, ports, lacp }, comwareIrfNetworkDevice(device), report,
    { madVlan, madSubnet: comwareIrfMadPair(madAddress)?.subnet });
  return { lines: network.lines, choices: network.switching, issues };
}

function setupLines(portNames: readonly [string, string], member: 1 | 2): string[] {
  const ports = portNames.map((port) => cliPort(memberPort(port, member)));
  return [
    `irf member ${member} priority ${member === 1 ? 32 : 1}`,
    ...ports.flatMap((port) => [`interface ${port}`, " shutdown", " quit"]),
    ...ports.flatMap((port, index) => [`irf-port ${member}/${index + 1}`, ` port group interface ${port}`, " quit"]),
    ...ports.flatMap((port) => [`interface ${port}`, " undo shutdown", " quit"]),
  ];
}

export function generateComwareIrf(input: ProjectInput, settings: ComwareIrfInput, result: Generation): Generation {
  const { device, issues, files, blocks, previewBlocks } = result;
  const hardware = comwareIrfHardware(device);
  if (!device || !hardware) {
    issues.push({ path: "deployment.kind", section: "device", severity: "error",
      message: "IRF dành cho hai HPE 5140 EI cùng SKU JL828A hoặc JL829A và Comware 7.1.070 R6351P02-US." });
    return result;
  }
  const { hostname } = input.device;
  const { madVlan, madAddress } = settings;
  const pair = comwareIrfMadPair(madAddress);
  const validVlan = integerInRange(madVlan, 2, 4094);
  const validTarget = validHostname(hostname);
  const renumbered = settings.prepReviewed === true && settings.renumbered === true;
  const formed = renumbered && settings.formed === true;
  const protectedFabric = formed && validVlan && Boolean(pair) && settings.reviewed === true;
  function report(field: string, message: string, pending = false) {
    issues.push({ path: `deployment.${field}`, section: "interfaces", severity: "error", message, ...(pending ? { pending: true } : {}) });
  }

  if (settings.prepReviewed !== true) report("prepReviewed", "Đối chiếu hai switch mới, serial, firmware, member ID và giữ cáp rời trước khi bắt đầu.", true);
  else if (!renumbered) report("renumbered", "Xác nhận switch B khởi động lại và display irf đã báo member 2.", true);
  else if (!formed) report("formed", "Xác nhận đúng hai member và hai đường vòng IRF đều Up trước khi cấu hình BFD MAD.", true);
  else if (validVlan && pair && !protectedFabric) report("reviewed", "Đối chiếu BFD MAD Normal trên cả hai member và xác nhận cổng dữ liệu còn rời.", true);
  if (!validVlan) report("madVlan", "Nhập VLAN ID từ 2 đến 4094 dành riêng cho BFD MAD.");
  if (!pair) report("madAddress", "Nhập IPv4/30 của member 1 thuộc subnet dành riêng cho BFD MAD. Wizard tính IP còn lại cho member 2.");

  const baseline = comware.generate({ ...input, platform: { idle: input.platform?.idle ?? "",
    dns: input.platform?.dns ?? "", sntp: input.platform?.sntp ?? "" } }, device);
  const network = planComwareIrfNetwork(device, settings);
  issues.push(...baseline.issues.filter(({ path }) => path !== "device.hostname"), ...network.issues);
  result.switching = network.choices;
  const baselineBlock = baseline.blocks.find(({ file }) => file === "01-baseline.cli");
  result.baselineItems = (baseline.controls ?? []).map((item) =>
    item.status === "emit" && !protectedFabric ? { ...item, status: "missing" } : item);
  result.baselineItems.push({
    id: "irf-bfd-mad", code: "CW-IRF-01", group: "IRF", label: "BFD MAD qua đường riêng",
    value: validVlan && pair ? `VLAN ${madVlan} · ${pair.a}/30 và ${pair.b}/30` : "Cần VLAN và một IPv4/30",
    status: protectedFabric ? "manual" : validTarget && formed && validVlan && pair ? "emit" : "missing",
    source: "Baseline khuyến nghị", criterion: "Phát hiện hai phần IRF còn hoạt động khi mất toàn bộ đường ghép.",
    evidence: "display mad verbose", url: guide,
  });

  function addCandidate(name: NonNullable<Block["file"]>, title: string, text: string, detail: string, ready: boolean) {
    previewBlocks.push({ file: name, title, cli: text, detail });
    if (ready) {
      files.push({ name, text, detail });
      blocks.push({ title, cli: text, file: name });
    }
  }
  if (validTarget) {
    if (!renumbered) {
      addCandidate(comwareIrfRenumberFile, "IRF · Đổi member ID của switch B", "system-view\nirf member 1 renumber 2\n",
        "Chỉ nạp trên switch B đang độc lập. Xử lý xác nhận renumber và reboot qua console.", settings.prepReviewed === true);
    }
    if (!formed) {
      for (const member of [1, 2] as const) {
        const target = member === 1 ? "switch A" : "switch B";
        addCandidate(comwareIrfSetupFiles[member - 1], `IRF · Cổng ghép vòng cho ${target}`, cli(setupLines(hardware.ports, member)),
          `Nạp trên ${target} còn độc lập. Lưu cấu hình rồi kích hoạt IRF qua console theo checklist.`, renumbered);
      }
    }
    if (validVlan && pair && !protectedFabric) {
      const madPorts = ([1, 2] as const).map((member) => cliPort(memberPort(hardware.madPort, member)));
      addCandidate(comwareIrfMadFile, "IRF · Cấu hình đường BFD MAD", cli([
        `vlan ${madVlan}`, " quit",
        ...madPorts.flatMap((port) => [
          `interface ${port}`, " port link-type access", ` port access vlan ${madVlan}`, " undo stp enable", " quit",
        ]),
        `interface vlan-interface ${madVlan}`, " mad bfd enable", ` mad ip address ${pair.a} 30 member 1`,
        ` mad ip address ${pair.b} 30 member 2`, " quit",
      ]), "Nạp một lần qua console Master. Nối dây BFD MAD sau khi kiểm tra VLAN và hai cổng.", formed);
    }
  }
  if (validTarget && validVlan && pair) {
    if (baselineBlock) addCandidate(baselineName, "IRF · Baseline quản trị chung", baselineBlock.cli,
      "Nạp một lần qua console Master hiện tại. Xác nhận truy cập quản trị.", protectedFabric);
    if (network.lines.length && network.issues.length === 0) {
      addCandidate(interfacesName, "IRF · VLAN, SVI, cổng và LACP", cli(network.lines),
        "Nạp một lần qua console Master. Kiểm tra STP toàn cục đã bật trước khi nối cáp dữ liệu của hai member.", protectedFabric);
    }
  }

  files.unshift({ name: preflightFilename, detail: "Đối chiếu model, member, liên kết IRF, BFD MAD và cấu hình mạng.", text: [
    ...new Set(["display version", "display device manuinfo", ...comwareIrfFormCommands, ...comwareIrfMadCommands,
      "display transceiver interface", "display startup", "display port trunk", ...baseline.preflight]),
  ].join("\n") + "\n" });
  const [near, far] = hardware.ports;
  files.push({ name: "review-checklist.md", detail: "Sơ đồ ghép vòng, thứ tự dựng IRF, kiểm tra MAD và nghiệm thu.",
    text: [
      "# Review triển khai HPE Comware IRF", "",
      `- Hai switch mới cùng SKU ${device.model} · Comware ${device.version} ${device.build}. Tệp dùng để review.`,
      ...(validTarget ? [`- Hostname dùng chung sau khi ghép: ${hostname}.`] : []), "",
      "## Chuẩn bị hai switch và ghép vòng", "",
      "- [ ] Dán nhãn A/B theo serial, chuẩn bị console riêng và sao lưu riêng từng thiết bị. Qua display version và display device manuinfo, kiểm tra SKU, hai image cùng release -US, BootROM từ 151 và CLI non-FIPS. Hai switch còn độc lập, ID 1, không có cấu hình IRF hoặc MAD cũ. Giữ toàn bộ cáp mạng rời.",
      `- [ ] Nạp ${comwareIrfRenumberFile} từ user view qua console switch B. Xác nhận prompt renumber tại chỗ, dùng quit để về user view, rồi chạy reboot và xác nhận khởi động lại. Bước chỉ đổi ID này có thể thực hiện mà không cần save. Việc đổi ID có thể xóa cấu hình gắn với cổng của ID cũ. Đối chiếu display irf và display interface brief sau khi B lên lại.`,
      `- [ ] Nạp ${comwareIrfSetupFiles[0]} từ user view trên A (ID 1) và ${comwareIrfSetupFiles[1]} trên B (ID 2) khi cả hai switch còn đứng riêng. Đối chiếu binding, chạy save để lưu startup riêng trên từng switch và xử lý prompt. Trên từng máy, vào system-view rồi chạy irf-port-configuration active, sau đó dùng return để về user view. Dừng nếu gặp lỗi CLI.`,
      "- [ ] Nối riêng hai dây IRF theo bảng. B sẽ khởi động lại nếu A thắng bầu chọn; quá trình ghép đồng bộ cấu hình từ Master và có thể thay tệp startup của Subordinate. Dùng display irf kiểm tra vai trò thật, không suy ra Master chỉ từ ID.", "",
      "| Đường | Switch A (member 1) | Switch B (member 2) | Cáp |",
      "| --- | --- | --- | --- |",
      `| IRF A/1 ↔ B/2 | ${near} | ${memberPort(far, 2)} | 10G SFP+ DAC |`,
      `| IRF A/2 ↔ B/1 | ${far} | ${memberPort(near, 2)} | 10G SFP+ DAC |`,
      `| BFD MAD | ${hardware.madPort} | ${memberPort(hardware.madPort, 2)} | Cat5e/Cat6 RJ45 |`, "",
      `- [ ] Hai cáp IRF chạy 10 Gb/s và có mã hỗ trợ trên đúng SKU. Ví dụ ${linkCable}. Đọc display irf topology để xác nhận đúng hai member cùng Master CPU MAC, cả hai cổng logic báo UP và trỏ đúng member đối diện. Đối chiếu đường vật lý qua display irf link.`,
      "", "## Chống split-brain qua BFD MAD", "",
      ...(validVlan && pair ? [`- [ ] Xác nhận VLAN ${madVlan} trống, dùng riêng cho BFD MAD và IP ${pair.a}/30 – ${pair.b}/30 đã được cấp, không chồng lấn SVI.`]
        : ["- [ ] Điền VLAN và subnet riêng để wizard sinh tệp BFD MAD."]),
      `- [ ] Khi cụm đã ghép, nạp ${comwareIrfMadFile} một lần qua Master. Kiểm tra VLAN MAD chỉ có hai cổng access nêu trong bảng, STP tắt riêng trên hai cổng này và không có trunk cho VLAN MAD. Chỉ nối dây MAD sau khi hoàn thành bước này.`,
      "- [ ] Đọc display mad verbose. Xác nhận Multi-active recovery state là No, MAD BFD đúng VLAN và báo Normal. Dòng member 1 có Neighbor 2, dòng member 2 có Neighbor 1; kiểm tra IP và trạng thái Normal trên cả hai dòng. Khi cụm nguyên vẹn, phiên BFD MAD từ display bfd session ở trạng thái Down. Dùng display mad verbose để xác định tình trạng đường chống split.",
      "", "## Nạp cấu hình chung và nghiệm thu", "",
      ...(files.some(({ name }) => name === baselineName) ? [`- [ ] Nạp ${baselineName} một lần trên Master hiện tại. Đối chiếu SSH/AAA, DNS, SNTP và STP toàn cục.`] : []),
      ...(files.some(({ name }) => name === interfacesName) ? [`- [ ] Nạp ${interfacesName} trên cùng Master khi cáp dữ liệu chưa cắm. Đối chiếu VLAN, SVI, PVID, đường STP và trạng thái Selected cùng peer LACP sau khi kết nối đầu đối diện.`] : []),
      "- [ ] Nếu dùng SVI quản trị in-band, cấp VLAN, IP và đường đi riêng theo thiết kế. VLAN-interface MAD dành riêng cho chống split và chỉ có địa chỉ MAD theo member.",
      "- [ ] Khi thiết bị phía dưới có hai đường đến hai member, cấu hình chúng trong cùng một LAG LACP ở đầu đối diện và cùng VLAN/tốc độ. Xác minh đường quản trị qua console/OOB hoặc in-band đã thiết kế, sau đó mới kết nối mạng dữ liệu.",
      "- [ ] Trong lab, thử mất từng cáp IRF và từng member. Thử mất cả hai cáp IRF khi đường BFD MAD còn hoạt động và mạng dữ liệu được cô lập; xác nhận phần Recovery đã hạ cổng dữ liệu. Khôi phục vòng và kiểm tra lại Master, MAD, STP và LACP trước khi lưu cấu hình trên cụm.",
      "- [ ] Nếu phải tách cụm, cô lập cả cáp dữ liệu và MAD trước. Đối chiếu serial và khôi phục cấu hình riêng từ console từng switch theo quy trình HPE. Khôi phục cấu hình thông thường không phục hồi mọi thiết lập IRF.",
      ...(issues.length ? ["", "## Mục cần xử lý trong wizard", "", ...issues.map(({ message }) => `- ${message}`)] : []),
      "", "## Tài liệu HPE", "",
      `- [Hướng dẫn cài đặt 5140 EI và DAC tương thích](${docs}/5200-7780.pdf)`,
      `- [Hướng dẫn IRF và BFD MAD](${guide})`,
      `- [Tham chiếu lệnh IRF](${commands})`,
      ...device.sources.filter(({ label }) => label.includes("Release Notes")).map(({ label, url }) => `- [${label}](${url})`), "",
    ].join("\n") });
  return result;
}
