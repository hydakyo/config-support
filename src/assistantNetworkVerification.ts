import { fgcpReadCommands, readFgcpObservation } from './fgcpObservation.ts';
import { fortiosStatements } from './fortiShowParser.ts';
import { fortiStandaloneIdentityCommands, readFortiStandaloneCapture } from './fortiStandaloneCapture.ts';
import { devices } from './catalog.ts';
import { supportsFortiServiceDesign } from './assistantFortiServices.ts';
import { readNetworkIntent } from './assistantNetworkInput.ts';
import { prepareCatalystVerification, supportsCatalystVerification, type CatalystRepairSnapshot } from './assistantCatalystVerification.ts';
import { captureRepairSnapshot, describeRepairScope, networkRepairPackage, type NetworkRepairPackage, type NetworkRepairSnapshot,
  type ReadbackDifference } from './assistantNetworkRepair.ts';
import { networkVerificationMaxLength, networkVerificationRevision, readVerificationCapture, readVerificationConfig, type FortiReadbackNode } from './assistantVerificationCapture.ts';
import type { ExportFile } from './model.ts';

type Source = { topology?: string; files: readonly ExportFile[]; previewFiles?: readonly ExportFile[] };
export type NetworkPostcheckSnapshot = NetworkRepairSnapshot | CatalystRepairSnapshot;
type Report = { summary: string; snapshot: NetworkPostcheckSnapshot; error?: never } | { error: string; summary?: never; snapshot?: never };

export interface NetworkVerification {
  kind: 'network-verification';
  label: string;
  title: string;
  commands: readonly string[];
  maxLength: number;
  verify: (text: string) => Promise<Report>;
  repair: (snapshot: NetworkPostcheckSnapshot) => Promise<NetworkRepairPackage>;
}

const full = (table: string) => 'show full-configuration ' + table;
const healthCommand = 'diagnose sys sdwan health-check';
const unordered = new Set(['member', 'members', 'allowaccess', 'srcintf', 'dstintf', 'srcaddr', 'dstaddr', 'service']);
const activeTables = ['firewall policy', 'router static', 'router policy'] as const;

function comparable(field: string, value: string) {
  const tokens = (value.match(/"(?:[^"\\]|\\.)*"|'[^']*'|\S+/g) ?? []).map(token => token.replace(/^"([^"]*)"$|^'([^']*)'$/, '$1$2'));
  return (unordered.has(field) ? tokens.sort() : tokens).join('\0');
}

function display(value: string | undefined) {
  if (value === undefined) return 'TBD';
  return /^[\p{L}\d ._"'/:+-]{1,96}$/u.test(value) ? value : 'giá trị khác';
}

function compareReadback(expected: FortiReadbackNode, actual: FortiReadbackNode | undefined, path: readonly string[], findings: string[],
  differences: ReadbackDifference[]): number {
  const location = path.join(' / ');
  if (!actual) { findings.push(`${location} · Thiếu đối tượng.`); return 0; }
  let matched = 0;
  for (const [field, value] of expected.fields) {
    const observed = actual.fields.get(field);
    if (observed !== undefined && comparable(field, observed) === comparable(field, value)) matched++;
    else {
      differences.push({ path, field, observed });
      findings.push(`${location} · ${field} · Thiết kế ${display(value)} · Đọc được ${display(observed)}.`);
    }
  }
  for (const [name, table] of expected.tables) matched += compareReadback(table, actual.tables.get(name), [...path, name], findings, differences);
  for (const [id, row] of expected.entries) matched += compareReadback(row, actual.entries.get(id), [...path, id], findings, differences);
  return matched;
}

function checkActiveEntries(expected: FortiReadbackNode | undefined, actual: FortiReadbackNode | undefined, location: string,
  findings: string[], ordered = false) {
  if (!actual) return;
  const extra = [...actual.entries].filter(([id, entry]) => !expected?.entries.has(id) && entry.fields.get('status') !== 'disable');
  if (extra.length) findings.push(`${location} · Có ${extra.length} mục hoạt động ngoài thiết kế. ID ${extra.slice(0, 8).map(([id]) => display(id)).join(', ')}.`);
  const planned = [...expected?.entries.keys() ?? []].filter(id => actual.entries.has(id));
  const observed = [...actual.entries.keys()].filter(id => expected?.entries.has(id));
  if (ordered && planned.some((id, i) => id !== observed[i])) findings.push(`${location} · Thứ tự ghi nhận ${observed.join(', ')} · Thiết kế ${planned.join(', ')}.`);
}

function activeDefaults(expected: ReadonlyMap<string, FortiReadbackNode>) {
  for (const table of ['router static', 'firewall policy']) {
    for (const row of expected.get(table)?.entries.values() ?? []) row.fields.set('status', 'enable');
  }
  for (const row of expected.get('firewall policy')?.entries.values() ?? []) {
    if (row.fields.get('nat') === 'enable') row.fields.set('ippool', 'disable');
  }
  for (const row of expected.get('system interface')?.entries.values() ?? []) {
    row.fields.set('status', 'up');
    row.fields.set('vrf', '0');
  }
}

function checkPolicyModifiers(expected: FortiReadbackNode | undefined, actual: FortiReadbackNode | undefined, findings: string[]) {
  const modifiers = ['internet-service', 'internet-service-src', 'srcaddr-negate', 'dstaddr-negate', 'service-negate'];
  for (const id of expected?.entries.keys() ?? []) {
    const fields = actual?.entries.get(id)?.fields;
    const enabled = modifiers.filter(key => fields?.get(key) === 'enable');
    if (enabled.length) findings.push(`firewall policy / ${id} · Có điều kiện match ngoài thiết kế. ${enabled.join(', ')}.`);
  }
}

function sdwanHealth(expected: FortiReadbackNode | undefined, evidence: readonly string[]) {
  const health = expected?.tables.get('health-check');
  const members = expected?.tables.get('members');
  if (!health || !members) return [];
  const byName = new Map<string, Map<string, string>>();
  let readings: Map<string, string> | undefined;
  for (const line of evidence) {
    const name = /^Health Check\(([^)]+)\)\s*:$/i.exec(line)?.[1];
    if (name) {
      if (byName.has(name)) throw Error('Kết quả SD-WAN lặp health-check. Chỉ dán một lần đọc.');
      readings = new Map();
      byName.set(name, readings);
    } else if (readings) {
      const row = /^Seq\((\d+)\s+([a-z\d_.-]+)\)\s*:\s*state\((alive|dead)\)(?:,|$)/i.exec(line);
      if (!row) continue;
      const key = `${row[1]} ${row[2]}`;
      if (readings.has(key)) throw Error('Kết quả SD-WAN lặp trạng thái member.');
      readings.set(key, row[3].toLowerCase());
    }
  }
  return [...health.entries].map(([name, entry]) => {
    const ids = entry.fields.get('members')?.split(/\s+/) ?? [];
    const rows = ids.map(id => {
      const port = display(members.entries.get(id)?.fields.get('interface')).replace(/"/g, '');
      return port + ' ' + (byName.get(name)?.get(`${id} ${port}`) ?? 'TBD');
    });
    return `Health-check ${name} · ${rows.join(', ')}.`;
  });
}

export function prepareNetworkVerification(source: Source | undefined, hostname: string): NetworkVerification | undefined {
  if (!source?.topology) return;
  const intent = readNetworkIntent(source.topology);
  const target = intent.nodes.find(row => row.hostname.toLowerCase() === hostname.toLowerCase());
  if (!target) throw Error(`Không tìm thấy ${hostname} trong topology hiện tại.`);
  const host = target.hostname;
  const candidates = devices.filter(entry => entry.model.toLowerCase() === target.model.toLowerCase() && entry.version.toLowerCase() === target.version.toLowerCase() &&
    (target.build === undefined || entry.build === target.build) &&
    (target.hardwareRevision === undefined || entry.hardwareRevision?.toLowerCase() === target.hardwareRevision.toLowerCase()));
  const [device] = candidates;
  if (candidates.length !== 1) throw Error('Cần SKU và firmware khớp duy nhất một thiết bị trong danh mục.');
  const pair = intent.ha.find(row => row.a === host || row.b === host);
  const directory = pair ? `clusters/${pair.a}--${pair.b}/` : `devices/${host}/`;
  const files = [...source.files, ...source.previewFiles ?? []].filter(file => file.name.startsWith(directory));
  const interfaces = files.find(file => file.name.endsWith('/02-interfaces.cli'));
  const services = files.find(file => file.name.endsWith('-services.cli'));
  if (!interfaces) throw Error('Cần CLI interfaces của thiết kế đang mở để đối chiếu.');
  if (!pair && supportsCatalystVerification(device)) return prepareCatalystVerification(host, device, source.topology, interfaces.text);
  if (!supportsFortiServiceDesign(device)) throw Error('Hậu kiểm hỗ trợ Catalyst C1000, C9200, C9300 standalone và FortiGate vật lý chạy FortiOS 7.6.7 build 3704.');
  const identityCommands = pair ? fgcpReadCommands(device.hardwareRevision) : fortiStandaloneIdentityCommands(device.hardwareRevision);
  const expectedCli = [interfaces.text, services?.text ?? ''].join('\n');
  const expected = readVerificationConfig(fortiosStatements(expectedCli) ?? [], true);
  activeDefaults(expected);
  expected.set('system settings', readVerificationConfig(['config system settings', 'set ngfw-mode profile-based', 'set central-nat disable', 'end']).get('system settings')!);
  const tables = [...new Set([...expected.keys(), ...activeTables])];
  const sdwan = expected.get('system sdwan');
  const health = Boolean(sdwan?.tables.get('health-check')?.entries.size);
  const commands = [...identityCommands, ...tables.map(full), ...(health ? [healthCommand] : [])];
  const topology = source.topology;
  const designRevision = () => networkVerificationRevision(host, topology, expectedCli);

  return {
    kind: 'network-verification', label: `Kết quả sau triển khai · ${host}`, title: `Lệnh đối chiếu sau triển khai · ${host}`,
    commands, maxLength: networkVerificationMaxLength,
    async repair(snapshot) {
      if ('platform' in snapshot) throw Error('Đọc hậu kiểm của đúng firewall và bản thiết kế đang mở.');
      return networkRepairPackage(expected, snapshot, host, await designRevision(), commands, pair ? [pair.a, pair.b] : undefined);
    },
    async verify(text) {
      try {
        const { sections, closingPrompt } = readVerificationCapture(text, host, commands);
        const identityLength = identityCommands.length + Number(!pair);
        const identity = [...sections.slice(0, identityLength).flatMap(section => [section.prompt, ...section.body]), closingPrompt].join('\n');
        let serial: string;
        if (pair) {
          const result = readFgcpObservation(identity, { hostnameA: pair.a, hostnameB: pair.b, model: device.model,
            version: device.version, build: device.build!, hardwareRevision: device.hardwareRevision, ...pair });
          if (result.error !== undefined) throw Error(result.error);
          const primary = result.observation.primary === 'a';
          if ((primary ? pair.a : pair.b) !== host) throw Error('Đọc kết quả trên Primary hiện tại của đúng cụm trong topology.');
          serial = primary ? result.observation.serialA : result.observation.serialB;
        } else {
          const result = readFortiStandaloneCapture(identity, { ...device, hostname: host }, networkVerificationMaxLength, 'show');
          if ('error' in result) throw Error(result.error);
          if (!result.identity) throw Error('Thiếu định danh từ get system status.');
          serial = result.identity.sourceSerial;
        }
        const actual = new Map<string, FortiReadbackNode>();
        for (const [index, table] of tables.entries()) {
          const section = sections[identityCommands.length + index];
          const read = readVerificationConfig(section.body);
          if (read.size !== 1 || !read.has(table)) throw Error(`Kết quả của ${section.command} cần đúng bảng ${table}.`);
          actual.set(table, read.get(table)!);
        }
        const findings: string[] = [];
        const differences: ReadbackDifference[] = [];
        let matched = 0;
        for (const [table, spec] of expected) matched += compareReadback(spec, actual.get(table), [table], findings, differences);
        for (const table of activeTables) checkActiveEntries(expected.get(table), actual.get(table), table, findings, table === 'firewall policy');
        checkPolicyModifiers(expected.get('firewall policy'), actual.get('firewall policy'), findings);
        if (sdwan) for (const name of ['members', 'health-check', 'service']) {
          const intended = sdwan.tables.get(name), observed = actual.get('system sdwan')?.tables.get(name);
          checkActiveEntries(intended, observed, `system sdwan / ${name}`, findings, name === 'service');
          for (const id of intended?.entries.keys() ?? []) {
            if (observed?.entries.get(id)?.fields.get('status') === 'disable') findings.push(`system sdwan / ${name} / ${id} · Mục đang bị tắt.`);
          }
        }
        const healthRows = health ? sdwanHealth(sdwan, sections.at(-1)!.body) : [];
        const revision = await designRevision();
        const snapshot = captureRepairSnapshot({ hostname: host, serial, designRevision: revision }, expected, actual, differences, findings.length - differences.length);
        const lines = [`Đối chiếu sau triển khai · ${host} · ${device.model} ${device.version} build ${device.build} · serial …${serial.slice(-4)}.`,
          `Thiết kế ${revision.slice(0, 12)} · ${matched} trường khớp${findings.length ? ` · ${findings.length} mục lệch hoặc cần rà` : ''}.`,
          ...findings.slice(0, 16), ...(findings.length > 16 ? [`Còn ${findings.length - 16} mục cần đối chiếu trong các bảng đã đọc.`] : []), ...healthRows,
          'Phạm vi gồm interfaces và các bảng route, policy, SNAT của gói. Trạng thái WAN lấy từ health-check trong transcript.', describeRepairScope(snapshot)];
        return { summary: lines.join('\n'), snapshot };
      } catch (error) {
        return { error: error instanceof Error ? error.message : 'Chưa đối chiếu được kết quả console.' };
      }
    },
  };
}
