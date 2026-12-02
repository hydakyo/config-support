import type { NetworkVerification } from './assistantNetworkVerification.ts';
import { catalystInterfaceResolver, catalystVlanSet, readCatalystChannels, readCatalystDesign, readCatalystLacp,
  readCatalystSvis, readCatalystSwitchports, readCatalystVlans } from './assistantCatalystReadback.ts';
import { networkVerificationMaxLength, networkVerificationRevision } from './assistantVerificationCapture.ts';
import { parseCiscoIdentity } from './identityCisco.ts';
import { ciscoSwitchMemberHeader, readCiscoShowCapture } from './stackwiseObservation.ts';
import type { DeviceCatalogEntry } from './model.ts';
import { integerInRange, isUnicastIpv4 } from './validator.ts';

type CatalystChange = { port: string; field: 'access' | 'allowed'; before: string };
export interface CatalystRepairSnapshot {
  platform: 'catalyst';
  hostname: string;
  serial: string;
  designRevision: string;
  capturedAt: number;
  changes: CatalystChange[];
  blocked: number;
}

const commandFields = { access: 'switchport access vlan', allowed: 'switchport trunk allowed vlan' } as const;

export function supportsCatalystVerification(device: DeviceCatalogEntry) {
  return (device.os === 'IOS' && /^C1000(?:FE)?-/.test(device.model)) ||
    (device.os === 'IOS XE' && /^C(?:9200|9300)[A-Z0-9]*-/.test(device.model));
}

function lookupVlan(field: string | undefined) {
  const id = /^(\d{1,4})(?:\s|$)/.exec(field ?? '')?.[1];
  if (id && integerInRange(id, 1, 4094)) return id;
}

function repairScope(snapshot: CatalystRepairSnapshot) {
  if (snapshot.blocked) return `Cần rà ${snapshot.blocked} mục nhận diện, VLAN hoặc cấu trúc link trước khi tạo gói sửa.`;
  if (!snapshot.changes.length) return 'Các trường access/trunk trong phạm vi đã khớp thiết kế.';
  return `Có ${snapshot.changes.length} trường đủ dữ liệu. Nhắn “Tạo CLI sửa phần lệch vừa đọc”.`;
}

export function prepareCatalystVerification(host: string, device: DeviceCatalogEntry, topology: string, cli: string): NetworkVerification {
  const resolve = catalystInterfaceResolver(device);
  const expected = readCatalystDesign(cli, resolve);
  const channels = new Map<string, string[]>();
  for (const [port, row] of expected.ports) if (row.group) {
    const list = channels.get(row.group) ?? [];
    channels.set(row.group, [...list, port]);
  }
  const commands = ['show version', 'show vlan brief', 'show interfaces switchport', 'show etherchannel summary', 'show ip interface brief',
    ...(channels.size ? ['show lacp internal'] : [])];
  const revision = () => networkVerificationRevision(host, topology, cli);
  return {
    kind: 'network-verification', label: `Kết quả sau triển khai · ${host}`, title: `Lệnh đối chiếu Catalyst · ${host}`,
    commands, maxLength: networkVerificationMaxLength,
    async verify(text) {
      try {
        const hint = `Dán nguyên nhóm lệnh và prompt cuối của ${host}. Bỏ lọc và phân trang.`;
        const capture = readCiscoShowCapture(text, commands, { maxLength: networkVerificationMaxLength, hint,
          isTableHeader: line => ciscoSwitchMemberHeader.test(line), requireClosingPrompt: true });
        if ('error' in capture) throw Error(capture.error);
        if (capture.hostname.toLowerCase() !== host.toLowerCase()) throw Error(`Đọc kết quả trên đúng console ${host}.`);
        const [version, vlanRows, switchportRows, channelRows, ipRows, lacpRows] = capture.sections;
        const identified = parseCiscoIdentity(version.join('\n'));
        if (!identified) throw Error('Kết quả show version chưa đủ để nhận diện switch.');
        if ('error' in identified) throw Error(identified.error);
        const identity = identified.identity;
        if (identity.model !== device.model || identity.os !== device.os || identity.version !== device.version) {
          throw Error(`Đã đọc ${identity.model} ${identity.os} ${identity.version}. Thiết kế cần ${device.model} ${device.os} ${device.version}.`);
        }
        const serialValues = (pattern: RegExp) => version.flatMap(line => pattern.exec(line)?.[1] ?? []);
        const system = serialValues(/^System serial number\s*:\s*([a-z0-9]+)$/i);
        const board = system.length ? system : serialValues(/^Processor board ID\s+([a-z0-9]+)$/i);
        if (board.length !== 1 || !/^[A-Z0-9]{8,20}$/i.test(board[0])) throw Error('Cần serial duy nhất trong show version của switch độc lập.');
        const vlans = readCatalystVlans(vlanRows), ports = readCatalystSwitchports(switchportRows, resolve);
        const groups = readCatalystChannels(channelRows, resolve);
        const svis = readCatalystSvis(ipRows), roles = lacpRows ? readCatalystLacp(lacpRows, resolve) : new Map<string, 'active' | 'passive'>();
        const memberships = new Map([...groups].flatMap(([id, group]) => [...group.members].map(([port]) => [port, id] as const)));
        const notes: string[] = [], findings: string[] = [], changes: CatalystChange[] = [];
        let matched = 0, blocked = 0;
        function check(matches: boolean, message: string) {
          if (matches) matched++;
          else { findings.push(message); blocked++; }
        }
        for (const [id, name] of expected.vlans) {
          const live = vlans.get(id);
          check(live?.name === name && live.active, `VLAN ${id} · Cần ${name} ở trạng thái active.`);
        }
        for (const [name, address] of expected.svis) {
          const live = svis.get(name);
          check(live?.address === address && live.status !== 'administratively down', `${name} · Cần địa chỉ ${address} và SVI được bật.`);
        }
        for (const [id, members] of channels) {
          const group = groups.get(id);
          check(Boolean(group?.flags.includes('S') && group.protocol.toUpperCase() === 'LACP' && group.members.size === members.length &&
            members.every(member => group.members.has(member))), `Port-channel${id} · Cần LACP Layer 2 với đúng các cổng ${members.join(', ')}.`);
          if (group) notes.push(`Port-channel${id} · ${group.flags.includes('U') ? 'in use' : 'chưa in use'} · ${members.filter(port => group.members.get(port) === 'P').length}/${members.length} member bundled.`);
        }
        const protectedVlans = [...svis].flatMap(([name, row]) => isUnicastIpv4(row.address) ? [Number(name.slice(4))] : []);
        for (const [name, port] of expected.ports) {
          const live = ports.get(name);
          if (!live) { check(false, `${name} · Thiếu bảng switchport.`); continue; }
          const mode = live.get('administrative mode')?.toLowerCase();
          check(live.get('switchport')?.toLowerCase() === 'enabled' && mode === (port.mode === 'access' ? 'static access' : 'trunk'),
            `${name} · Mode cấu hình cần ${port.mode}.`);
          if (port.nonegotiate) check(live.get('negotiation of trunking')?.toLowerCase() === 'off', `${name} · Cần tắt thương lượng DTP theo thiết kế.`);
          if (!name.startsWith('Port-channel')) check(memberships.get(name) === port.group, `${name} · Thành viên EtherChannel khác thiết kế.`);
          if (port.group) check(roles.get(`${port.group}/${name}`) === port.lacp, `${name} · Cần LACP ${port.lacp} trong nhóm ${port.group}.`);
          if (port.mode === 'trunk') check(lookupVlan(live.get('trunking native mode vlan')) === port.native, `${name} · Native VLAN cần ${port.native}.`);
          const field = port.mode === 'access' ? 'access' : 'allowed';
          const key = field === 'access' ? 'access mode vlan' : 'trunking vlans enabled';
          const after = port[field]!;
          const before = field === 'access' ? lookupVlan(live.get(key)) : catalystVlanSet(live.get(key))?.cli;
          if (port.group) {
            const logical = 'Port-channel' + port.group;
            const other = ports.get(logical)?.get(key);
            const current = field === 'access' ? lookupVlan(other) : catalystVlanSet(other)?.cli;
            check(Boolean(before && current === before && expected.ports.get(logical)?.[field] === after),
              `${name} · Đối chiếu ${field === 'access' ? 'Access VLAN' : 'Allowed VLAN'} giữa member và ${logical}.`);
          }
          if (before === after) { matched++; continue; }
          findings.push(`${name} · ${field === 'access' ? 'Access VLAN' : 'Allowed VLAN'} · Thiết kế ${after} · Đọc được ${before ?? 'TBD'}.`);
          if (port.group) continue;
          if (field === 'access' && (!before || !vlans.get(before)?.active || !vlans.get(after)?.active)) {
            blocked++;
            continue;
          }
          if (field === 'allowed') {
            const old = catalystVlanSet(before), next = catalystVlanSet(after);
            if (!old || !next) { blocked++; continue; }
            const lost = protectedVlans.filter(id => old.includes(id) && !next.includes(id));
            if (lost.length) {
              findings.push(`${name} · Đối chiếu đường quản trị trước khi bỏ VLAN ${lost.join(', ')} đang có SVI IPv4.`);
              blocked++;
              continue;
            }
          }
          if (before !== undefined) changes.push({ port: name, field, before });
        }
        const designRevision = await revision();
        const snapshot: CatalystRepairSnapshot = { platform: 'catalyst', hostname: host, serial: board[0], capturedAt: Date.now(), designRevision, changes, blocked };
        const summary = [`Đối chiếu sau triển khai · ${host} · ${device.model} ${device.version} · serial …${snapshot.serial.slice(-4)}.`,
          `Thiết kế ${designRevision.slice(0, 12)} · ${matched} dữ kiện khớp${findings.length ? ` · ${findings.length} mục cần rà` : ''}.`,
          ...findings.slice(0, 16), ...(findings.length > 16 ? [`Còn ${findings.length - 16} mục trong các bảng console.`] : []), ...notes,
          repairScope(snapshot)].join('\n');
        return { summary, snapshot };
      } catch (error) { return { error: error instanceof Error ? error.message : 'Chưa đối chiếu được kết quả switch.' }; }
    },
    async repair(snapshot) {
      const id = await revision();
      if (!('platform' in snapshot) || snapshot.platform !== 'catalyst' || snapshot.hostname !== host || snapshot.designRevision !== id ||
          !/^[A-Z0-9]{8,20}(?![\s\S])/i.test(snapshot.serial) || !Number.isFinite(snapshot.capturedAt)) {
        throw Error('Đọc hậu kiểm của đúng switch và bản thiết kế đang mở.');
      }
      if (snapshot.blocked || !snapshot.changes?.length) throw Error(repairScope(snapshot));
      const used = new Set<string>();
      const changes = snapshot.changes.map(change => {
        const port = expected.ports.get(change.port);
        const field = port?.mode === 'access' ? 'access' : 'allowed';
        const after = port?.[field];
        const before = field === 'access' ? (integerInRange(change.before, 1, 4094) ? change.before : undefined) : catalystVlanSet(change.before)?.cli;
        if (!port || change.port !== resolve(change.port) || port.group || field !== change.field || !before || !after || before === after || used.has(change.port)) {
          throw Error('Đọc lại kết quả switchport của cổng cần sửa.');
        }
        used.add(change.port);
        return { ...change, before, after };
      });
      const render = (rollback: boolean) => ['configure terminal', ...(rollback ? changes.toReversed() : changes).flatMap(change => [
        `interface ${change.port}`, ` ${commandFields[change.field]} ${rollback ? change.before : change.after}`, ' exit',
      ]), 'end', ''].join('\n');
      const summary = `Gói sửa ${host} · ${changes.length} trường · thiết kế ${id.slice(0, 12)}.`;
      return { hostname: host, summary, files: [
        { name: '01-sua-lech.cli', title: 'CLI sửa phần lệch', text: render(false) },
        { name: '02-rollback.cli', title: 'CLI khôi phục giá trị đã đọc', text: render(true) },
        { name: '00-doi-chieu-truoc-khi-nap.txt', title: 'Lệnh kiểm tra trước khi nạp', text: commands.join('\n') + '\n' },
        { name: 'review.md', title: 'Phạm vi và giá trị trước, sau', text: [
          '# ' + summary, '', `${device.model} ${device.version} · serial ${snapshot.serial} · đọc lúc ${new Date(snapshot.capturedAt).toISOString()}.`,
          '', '| Interface | Trường | Trước | Thiết kế |', '| --- | --- | --- | --- |',
          ...changes.map(change => `| ${change.port} | ${commandFields[change.field]} | ${change.before} | ${change.after} |`), '',
          'Sao lưu, đọc lại console đúng serial và đối chiếu hai đầu trunk trước khi nạp. Kiểm tra SVI và đường quản trị.',
          'Sau khi nạp, chạy lại hậu kiểm. Khi cần rollback, kiểm tra lại các giá trị hiện tại trên đúng switch.',
        ].join('\n') },
      ] };
    },
  };
}
