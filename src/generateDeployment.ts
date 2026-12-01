import { generateAossStack } from "./aossStack.ts";
import { generateAossVsf } from "./aossVsf.ts";
import { generateAsaHa } from "./asaHa.ts";
import { fortiSyslogFilename, fortiSyslogPreflight, prepareBaseline } from "./baseline.ts";
import { dnsTlsBaselineDetail, dnsTlsReviewSteps, syslogReviewSteps } from "./checklist.ts";
import { generateVsf } from "./arubaVsf.ts";
import { generateAristaMlag } from "./aristaMlag.ts";
import { generateComwareIrf } from "./comwareIrf.ts";
import { generateVsx } from "./arubaVsx.ts";
import { generateStackwise } from "./ciscoStackwise.ts";
import { generateStackwiseVirtual } from "./ciscoStackwiseVirtual.ts";
import { generateCatalyst1300Stack } from "./catalyst1300Stack.ts";
import { generateCatalyst1000Sim } from "./catalyst1000Sim.ts";
import { fortiLinkPairMode, hasStandaloneNetwork, isFgcpFortiLink, managedFortiSwitchOptions, supportsFortiGateHa } from "./deployment.ts";
import { fgcpFortiLinkBaselineFile, renderFgcpFortiLink } from "./fgcpFortiLink.ts";
import { fgcpDataDevice, fgcpPrimary, renderFortiGateHa } from "./fortigateHa.ts";
import { evidenceMatchesPrimary } from "./fortiPrimaryCapture.ts";
import { addFortiAdminCertificate } from "./fortiAdminCertificate.ts";
import { renderFortiLinkSplit } from "./fortiLinkSplit.ts";
import { renderFortiLinkMclag } from "./fortiLinkMclag.ts";
import { fortios as renderer } from "./fortios.ts";
import { generate, type Generation } from "./generate.ts";
import { generateGaiaCluster } from "./gaiaCluster.ts";
import { generateSrxCluster } from "./srxCluster.ts";
import { generateHuaweiStack } from "./huaweiStack.ts";
import { usesLegacyFgcpGuide } from "./fgcpHardware.ts";
import { fgcpVmDataDevice, fgcpVmHeartbeatPair, fgcpVmProfile, fgcpVmSelectedPort } from "./fgcpVmDesign.ts";
import { fgcpVmPrimary, renderFortiGateVmHa } from "./fortigateVmHa.ts";
import { completeSessionHelper, factoryFilename, factoryForTarget } from "./factory.ts";
import { renderManagedFortiLink } from "./managedFortiLink.ts";
import type { ProjectInput } from "./model.ts";
import { generateVpc } from "./nexusVpc.ts";
import { generatePanosHa } from "./panosHa.ts";
import { cleanupFilename, preflightFilename } from "./preflight.ts";
import { internalStandard } from "./profiles.ts";
import { generateVirtualChassis } from "./juniperVirtualChassis.ts";
import { parseCidr } from "./validator.ts";

export function generateDeployment(input: ProjectInput, result: Generation): Generation {
  const { device, issues, files, blocks, previewBlocks } = result;
  const { deployment, device: { hostname, version } } = input;
  if (!deployment || !device) return result;
  if (deployment.kind === "cisco-stackwise") return generateStackwise(input, deployment, result);
  if (deployment.kind === "cisco-stackwise-virtual") return generateStackwiseVirtual(input, deployment, result);
  if (deployment.kind === "c1300-stack") return generateCatalyst1300Stack(input, deployment, result);
  if (deployment.kind === "c1000-single-ip") return generateCatalyst1000Sim(input, deployment, result);
  if (deployment.kind === "juniper-virtual-chassis") return generateVirtualChassis(input, deployment, result);
  if (deployment.kind === "aruba-vsf") return generateVsf(input, deployment, result);
  if (deployment.kind === "aoss-vsf") return generateAossVsf(input, deployment, result);
  if (deployment.kind === "aoss-stack") return generateAossStack(input, deployment, result);
  if (deployment.kind === "huawei-stack") return generateHuaweiStack(input, deployment, result);
  if (deployment.kind === "aruba-vsx") return generateVsx(input, deployment, result);
  if (deployment.kind === "panos-ha") return generatePanosHa(input, deployment, result);
  if (deployment.kind === "asa-ha") return generateAsaHa(input, deployment, result);
  if (deployment.kind === "gaia-clusterxl") return generateGaiaCluster(input, deployment, result);
  if (deployment.kind === "srx-chassis-cluster") return generateSrxCluster(input, deployment, result);
  if (deployment.kind === "nexus-vpc") return generateVpc(input, deployment, result);
  if (deployment.kind === "arista-mlag") return generateAristaMlag(input, deployment, result);
  if (deployment.kind === "comware-irf") return generateComwareIrf(input, deployment, result);
  if (!device.fortios) {
    issues.push({ path: "deployment.kind", section: "device", severity: "error",
      message: "Kiểu triển khai này chưa có cấu hình xuất theo model và firmware đã chọn." });
    return result;
  }

  const { logStorage } = device.fortios;
  const baseline = prepareBaseline(input, true, !issues.some(({ path }) => path === "device.hostname"), logStorage);
  issues.push(...baseline.issues);
  const ha = deployment.kind === "fortigate-ha" || isFgcpFortiLink(deployment);
  const vmHa = deployment.kind === "fortigate-ha" && Boolean(fgcpVmProfile(device));
  const currentPrimary = vmHa ? fgcpVmPrimary(deployment, device, hostname) : ha ? fgcpPrimary(deployment, device, hostname) : undefined;
  const switchOnline = deployment.kind === "fortilink-managed"
    ? (device.version === "7.6.8" ? Boolean(deployment.observation) : deployment.switchReviewed === true)
    : (deployment.kind === "fortilink-split" || deployment.kind === "fortilink-mclag" || isFgcpFortiLink(deployment)) && Boolean(deployment.observation);
  const standaloneHa = deployment.kind === "fortigate-ha" && !usesLegacyFgcpGuide(device);
  const monitorConflict = deployment.kind === "fortigate-ha" && !vmHa && input.aggregates.some(({ members }) =>
    members.includes(deployment.wanPort) || members.includes(deployment.lanPort));
  if (monitorConflict) issues.push({ path: "deployment.wanPort", section: "interfaces", severity: "error",
    message: "Cổng giám sát HA phải độc lập. Bỏ chọn cổng đang thuộc nhóm LACP." });
  const oobDataSubnets = deployment.kind === "fortigate-ha" && deployment.oob && !vmHa
    ? [...input.physical, ...input.aggregates, ...input.vlans].flatMap(({ cidr }) => {
      const subnet = parseCidr(cidr);
      return subnet ? [subnet] : [];
    }) : [];
  const output = vmHa ? renderFortiGateVmHa(deployment, device, hostname, hasStandaloneNetwork(input))
    : deployment.kind === "fortigate-ha" ? renderFortiGateHa(
    monitorConflict ? { ...deployment, wanPort: "", lanPort: "" } : deployment, device, hostname, oobDataSubnets)
    : deployment.kind === "fortilink-split" ? renderFortiLinkSplit(deployment, device, hostname)
      : deployment.kind === "fortilink-mclag" ? renderFortiLinkMclag(deployment, device, hostname)
      : isFgcpFortiLink(deployment) ? renderFgcpFortiLink(deployment, device, hostname)
        : renderManagedFortiLink(deployment, device, hostname);
  const alreadyReported = new Set(issues.map(({ path }) => path));
  issues.push(...output.issues.filter(({ path }) => !alreadyReported.has(path)));
  if (!standaloneHa && hasStandaloneNetwork(input)) {
    issues.push({ path: "deployment.kind", section: "device", severity: "error",
      message: "Bản nháp đang giữ cấu hình Interfaces của luồng độc lập. Quay về Thiết bị độc lập để dọn các khai báo cũ trước khi xuất topology." });
    files.push(...output.files.filter(({ name }) => name === preflightFilename));
    return result;
  }
  previewBlocks.push(...output.previewBlocks ?? []);
  if (output.verifiedPrimary) result.verifiedFortiPrimary = output.verifiedPrimary;
  const canPreviewTarget = output.designReady || output.ready;

  function previewSharedNetwork(network: Generation) {
    const file = "02-interfaces.cli";
    const planned = network.previewBlocks.find((item) => item.file === file);
    const cli = planned?.cli ?? network.files.find(({ name }) => name === file)?.text;
    if (cli) previewBlocks.push({ file, title: "FortiGate HA · Interfaces dùng chung", cli,
      detail: ["Dùng trên Primary sau khi đối chiếu cổng và các phụ thuộc.", planned?.detail].filter(Boolean).join(" ") });
  }

  let network: Generation | undefined;
  if (vmHa && hasStandaloneNetwork(input)) {
    const heartbeat = fgcpVmSelectedPort(deployment.vmHeartbeatPort);
    const pair = fgcpVmHeartbeatPair(deployment.vmAddressA ?? "", deployment.vmAddressB);
    let overlapsHeartbeat = false;
    for (const [kind, rows] of [["physical", input.physical], ["vlans", input.vlans]] as const) {
      for (const [index, row] of rows.entries()) {
        const subnet = parseCidr(row.cidr);
        if (!pair || !subnet || subnet.first > pair.a.last || pair.a.first > subnet.last) continue;
        overlapsHeartbeat = true;
        issues.push({ path: `${kind}.${index}.cidr`, section: "interfaces", severity: "error", message: "Subnet này chồng lấn với mạng heartbeat của FortiGate-VM." });
      }
    }
    const extraCleanup = Boolean(input.factory || input.fortilink);
    if (extraCleanup) issues.push({ path: "deployment.kind", section: "device", severity: "error",
      message: "Bản nháp còn đối tượng dọn xuất xưởng. Dùng thiết kế FortiGate-VM với cổng ảo và VLAN." });
    network = generate({ ...input, deployment: undefined, baseline: {}, factory: undefined, fortilink: undefined, fortiEvidence: undefined },
      { device: fgcpVmDataDevice(device, heartbeat), primarySerial: currentPrimary?.serial ?? "" });
    const { issues: networkIssues, files: networkFiles, blocks: networkBlocks, previewBlocks: _preview,
      baselineItems: _baseline, device: _device, ...state } = network;
    Object.assign(result, state);
    issues.push(...networkIssues.filter(({ section }) => section === "interfaces"));
    if (canPreviewTarget && !overlapsHeartbeat && !extraCleanup) previewSharedNetwork(network);
    const networkFile = networkFiles.find(({ name }) => name === "02-interfaces.cli");
    if (output.ready && currentPrimary && networkFile && !overlapsHeartbeat && !extraCleanup) {
      files.push({ ...networkFile, detail: `Nạp một lần trên Primary ${currentPrimary.name} sau khi hai VM in-sync và đã đối chiếu vNIC.` });
      const block = networkBlocks.find(({ cli }) => cli === networkFile.text);
      if (block) blocks.push(block);
    }
  } else if (deployment.kind === "fortigate-ha" && standaloneHa && output.files.length && hasStandaloneNetwork(input)) {
    const primary = output.verifiedPrimary;
    const evidence = input.fortiEvidence;
    const trustedEvidence = evidenceMatchesPrimary(evidence, primary);
    const lacpSecondary = deployment.lacpSecondary;
    const hasLacpDecision = lacpSecondary === "enable" || lacpSecondary === "disable";
    network = generate({ ...input, deployment: undefined, baseline: {},
      device: { ...input.device, hostname: primary?.name ?? hostname },
      restoreNeedsPortReview: true, fortiEvidence: evidence?.sourceChanged ? evidence
        : trustedEvidence ? { ...evidence, references: evidence?.references ?? {} } : undefined,
    }, { device: fgcpDataDevice(device, deployment), primarySerial: primary?.serial ?? "", lacpSecondary });
    const { issues: networkIssues, files: networkFiles, blocks: networkBlocks, previewBlocks: _preview,
      baselineItems: _baseline, device: _networkDevice, ...networkState } = network;
    Object.assign(result, networkState);
    issues.push(...networkIssues.filter(({ section }) => section === "interfaces"));
    const cleaning = networkFiles.some(({ name }) => name === factoryFilename || name === cleanupFilename);
    const factory = factoryForTarget(input.factory, network.factoryKey);
    const tokens = (value = "") => value.split(/[ ,]+/).filter(Boolean);
    const lanChanging = factory?.confirmed && ["release", "delete", "observed"].includes(factory.lanMode);
    const fortiLinkChanging = networkFiles.some(({ name }) => name === cleanupFilename);
    const membershipsRead = (!lanChanging || (factory.fromShowLan && evidence?.hasBothLanTables)) &&
      (!fortiLinkChanging || (input.fortilink?.fromShow && input.fortilink.confirmed && evidence?.fortilink?.active));
    const evidencedIds = !factory?.confirmed || (
      tokens(factory.policyIds).every((id) => Object.values(evidence?.references ?? {}).some((rows) =>
        rows?.some((row) => row.kind === "policy" && row.id === id))) &&
      tokens(factory.dhcpIds).every((id) => evidence?.hasDhcpTable && evidence.dhcp?.some((row) => row.id === id)) &&
      tokens(factory.helperIds).every((id) => completeSessionHelper(evidence?.sessionHelpers?.find((row) => row.id === id)))
    );
    if (primary && cleaning && !trustedEvidence) issues.push({ path: "fortiDiscovery", section: "interfaces", severity: "error",
      message: "Dán kết quả show từ Primary hiện tại trước khi xuất tệp dọn cấu hình." });
    if (primary && cleaning && trustedEvidence && !evidencedIds) issues.push({ path: "fortiDiscovery", section: "interfaces", severity: "error",
      message: "Đối chiếu từng ID cần dọn với bảng DHCP, session helper hoặc refcnt của đối tượng trên Primary." });
    if (primary && cleaning && trustedEvidence && !membershipsRead) issues.push({ path: "fortiDiscovery", section: "interfaces", severity: "error",
      message: "Đọc membership LAN hoặc FortiLink trên Primary và chọn phương án dọn từ kết quả đã đọc." });
    if (input.aggregates.length && !hasLacpDecision) issues.push({ path: "deployment.lacpSecondary", section: "interfaces", severity: "error",
      message: "Chọn cách Secondary đàm phán LACP theo khả năng switch đối tác." });
    if (canPreviewTarget && !monitorConflict && (!input.aggregates.length || hasLacpDecision)) previewSharedNetwork(network);
    if (primary && trustedEvidence && !monitorConflict && (!input.aggregates.length || hasLacpDecision)) {
      for (const block of network.previewBlocks.filter(({ file }) => file === factoryFilename || file === cleanupFilename)) {
        previewBlocks.push({ ...block, detail: `Dùng trên Primary ${primary.name}. ${block.detail ?? ""}`.trim() });
      }
    }
    if (output.ready && primary && (!cleaning || (trustedEvidence && evidencedIds && membershipsRead)) &&
        !monitorConflict && (!input.aggregates.length || hasLacpDecision)) {
      const networkNames = [factoryFilename, cleanupFilename, "02-interfaces.cli"];
      for (const file of networkFiles.filter(({ name }) => networkNames.includes(name))) {
        files.push({ ...file, detail: `Nạp trên Primary ${primary.name} sau khi xác minh hai node in-sync.` });
        const block = networkBlocks.find(({ cli }) => cli === file.text);
        if (block) blocks.push(block);
      }
    }
  }

  const baselineValues = baseline.values;
  const encryptedDns = Boolean(baselineValues?.dns?.hostnames.length);
  const baselineReady = output.ready && Boolean(baselineValues);
  // FortiGate management commands are independent of the switch and link design.
  const canPreviewBaseline = canPreviewTarget || (deployment.kind === "fortigate-ha" ? supportsFortiGateHa(device)
    : managedFortiSwitchOptions(device, deployment.kind === "fortilink-managed" ? "direct" : fortiLinkPairMode(deployment)).length > 0);
  const syslogReady = canPreviewBaseline && output.ready && Boolean(baseline.syslog);
  result.baselineItems = baseline.items.map((item) => {
    const url = item.url?.replace("/7.6.7/", `/${version}/`);
    if (ha && item.id === "hostname") {
      return { ...item, url, value: `${hostname || "Node A"} / ${deployment.peerHostname || "Node B"}`,
        criterion: "Đặt tên riêng qua console khi chuẩn bị từng node.", status: "manual" };
    }
    const ready = item.id === "syslog" ? syslogReady : baselineReady;
    return { ...item, url, status: item.status === "emit" && !ready ? switchOnline ? "manual" : "missing" : item.status };
  });
  let baselineFile: string | undefined;
  if (canPreviewBaseline && baselineValues) {
    const name = ha ? fgcpFortiLinkBaselineFile : "01-fgt-baseline.cli";
    const baselineBlocks = renderer.baseline(baselineValues, logStorage, { includeHostname: !ha });
    const cli = baselineBlocks.map((block) => block.cli).join("\n");
    if (baselineReady) {
      baselineFile = name;
      files.push({ name, text: cli,
        detail: [
          ha ? `Nạp một lần trên Primary${currentPrimary ? ` ${currentPrimary.name}` : " đã xác minh"} sau khi hai node báo in-sync.`
            : `Nạp qua console của FortiGate ${hostname} trước khi thiết lập FortiLink.`,
          ...(encryptedDns ? [dnsTlsBaselineDetail] : []),
        ].join(" ") });
      blocks.push(...baselineBlocks.map(({ title, ...block }) =>
        ({ ...block, title: `${ha ? "Nạp sau khi cụm đồng bộ" : "FortiGate"} · ${title}` })));
    } else {
      const detail = [
        ha ? "Dùng một lần trên Primary sau khi xác minh cụm đã đồng bộ." : undefined,
        encryptedDns ? dnsTlsBaselineDetail : undefined,
      ].filter(Boolean).join(" ");
      previewBlocks.push({ file: name, title: ha ? "FortiGate HA · Baseline dùng chung" : "FortiGate · Baseline quản trị", cli,
        detail: detail || undefined });
    }
  }
  if (syslogReady && baseline.syslog) {
    const block = renderer.syslog(baseline.syslog);
    blocks.push(block);
    files.push({ name: fortiSyslogFilename, text: block.cli,
      detail: ha ? "Nạp trên Primary đã xác minh, sau khi kiểm tra đường tới collector và CA."
        : "Nạp trên FortiGate sau khi kiểm tra đường tới collector và CA." });
  } else if (canPreviewBaseline && baseline.syslogPreview) {
    previewBlocks.push({ ...renderer.syslog(baseline.syslogPreview), file: fortiSyslogFilename,
      detail: ha ? "Nạp trên Primary sau khi xác minh cụm đã đồng bộ, đường tới collector, DNS nếu dùng FQDN, thời gian và CA."
        : "Trước khi nạp trên FortiGate, kiểm tra đường tới collector, DNS nếu dùng FQDN, thời gian và CA." });
  }
  const peerIdentity = ha && (vmHa ? deployment.vmStatus?.a : deployment.haObservation);
  const certPrimary = output.verifiedPrimary;
  const certTargetChanged = input.fortiEvidence?.sourceChanged && !input.fortiEvidence.networkRecheckOnly;
  const certReviewScope = ha
    ? certPrimary && peerIdentity ? [certPrimary.serial, peerIdentity.serialA, peerIdentity.serialB] : undefined
    : certTargetChanged ? undefined : [];
  addFortiAdminCertificate(result, input, { canPreview: canPreviewBaseline && Boolean(baseline.profile) &&
    !issues.some(({ path }) => path === "device.hostname"), reviewScope: certReviewScope,
    cluster: ha, primaryName: certPrimary?.name,
    reviewUnavailable: ha && usesLegacyFgcpGuide(device) ? "Profile FG-1800F HA trên FortiOS 7.6.6 chỉ có xem trước CLI HTTPS. Wizard chưa có bước đọc Primary cho profile này." : undefined });
  blocks.push(...output.blocks);
  files.push(...output.files.map((file) => {
    if (file.name === preflightFilename && (baselineValues?.dns || input.baseline.syslogServer || network || result.fortiAdminCert?.preflight.length)) {
      const dataChecks = network?.files.find(({ name }) => name === preflightFilename)?.text.trimEnd().split("\n") ?? [];
      return { ...file, text: [...new Set([...file.text.trimEnd().split("\n"), ...dataChecks,
        ...(baselineValues?.dns ? [encryptedDns ? "show full-configuration system dns" : "show system dns"] : []),
        ...(input.baseline.syslogServer ? fortiSyslogPreflight : []),
        ...(result.fortiAdminCert?.preflight ?? [])])].join("\n") + "\n" };
    }
    if (file.name !== "review-checklist.md") return file;
    const baselineHeading = ["", "## Baseline quản trị", "", `- Profile ${internalStandard.id} v${internalStandard.version} · ${internalStandard.state}.`,
      baselineFile ? `- [ ] Review và áp dụng \`${baselineFile}\` theo đích nạp đã ghi. Kiểm tra lại truy cập quản trị và nhật ký.`
        : switchOnline ? "- Baseline quản trị của FortiGate đang quản lý switch được xử lý theo quy trình quản trị riêng."
        : "- Baseline quản trị đang chờ hoàn thành cấu hình và xác nhận kiểu triển khai.",
      ...(baselineFile && encryptedDns ? dnsTlsReviewSteps(ha) : []),
      ...(syslogReady ? syslogReviewSteps(device, ha) : []),
      ...baseline.issues.filter(({ severity }) => severity === "error").map(({ message }) => `- ${message}`), "",
      ...(result.fortiAdminCert?.checklist ?? []),
    ].join("\n");
    const vmNetworkSteps = vmHa && network ? ["", "## Cấu hình mạng dùng chung", "",
      "- [ ] Đối chiếu MAC và mạng ảo của mọi cổng dữ liệu trên cả hai VM. Kiểm tra bảng IPv4, subnet quản trị port1 và route trước khi kết nối data.",
      ...(files.some(({ name }) => name === "02-interfaces.cli")
        ? ["- [ ] Nạp `02-interfaces.cli` trên Primary. Kiểm tra VLAN, trạng thái cụm, checksum và đường quản trị trước khi nối lại data."]
        : ["- Cấu hình mạng dùng chung đang chờ kiểm tra trong wizard."]), "",
    ].join("\n") : "";
    const networkSteps = network && !vmHa ? [
      "- [ ] Trên console Primary vừa xác minh, đối chiếu tên cổng, phụ thuộc và sao lưu trước khi áp dụng.",
      ...[factoryFilename, cleanupFilename, "02-interfaces.cli"].filter((name) => files.some((item) => item.name === name))
        .map((name) => `- [ ] Nạp \`${name}\` trên Primary theo thứ tự này. Dừng nếu CLI báo lỗi.`),
      ...(input.aggregates.length ? [
        "- [ ] Dùng một LAG riêng cho mỗi FortiGate ở switch đối tác. Chỉ cho Secondary đàm phán khi đối tác hỗ trợ hai LAG cùng MAC ảo FGCP. Nếu tắt, đo thời gian đàm phán lại khi failover.",
        "- [Fortinet · LACP trong cụm HA](https://community.fortinet.com/fortigate-3/technical-tip-fortigate-ha-a-p-active-passive-cluster-connected-to-a-l2-switch-with-lacp-802-3ad-96660)",
        ...(version === "7.6.7" ? ["- [ ] Với FortiOS 7.6.7, đối chiếu lỗi NP7 khi mất một member LAG và thử đúng model trong lab. [Fortinet · Traffic loss on LAG member down](https://community.fortinet.com/fortigate-3/troubleshooting-tip-fortios-v7-6-7-traffic-loss-when-a-lag-member-interface-goes-down-230035)"] : []),
      ] : []),
      "- [ ] Kiểm tra cấu hình và checksum trên cả hai node trước khi nối cáp data.",
    ].join("\n") : "";
    return { ...file, text: (networkSteps ? file.text.replace("\n5. Nối WAN/LAN", "\n\n" + networkSteps + "\n\n5. Nối WAN/LAN") : file.text) + baselineHeading + vmNetworkSteps };
  }));
  files.sort((a, b) => a.name.localeCompare(b.name));
  return result;
}
