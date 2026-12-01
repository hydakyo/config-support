import type { DeviceCatalogEntry } from './model';
import { aristaMlagHardware, mlagLinks, mlagMaxId } from './aristaMlag';
import type { LiveSwitchFeedback } from './liveSwitchDesign';
import {
  inspectPairedSwitchDesign, pairedSwitchBatchHeader, pairedSwitchDataPorts, type PairedSwitchSettings,
} from './pairedSwitchBatch';
import SwitchDesignTable, { SwitchDesignPaste } from './SwitchDesignTable';
import { switchInputFormat } from './switchInput';
import { vpcLinks, vpcMaxDownstreamGroups, vpcMaxPeerMembers } from './vpcCatalog';
import { vsxLinks, vsxMaxLagId, vsxMaxPeerLagMembers, vsxProfile } from './vsxCatalog';

const lagLimits = {
  'nexus-vpc': { minId: 1, maxId: 4096, maxMembers: vpcMaxPeerMembers },
  'aruba-vsx': { minId: 1, maxId: vsxMaxLagId, maxMembers: vsxMaxPeerLagMembers },
  'arista-mlag': { minId: 1, maxId: mlagMaxId },
};

export default function PairedSwitchBatchPlanner({ device, settings, feedback }: {
  device: DeviceCatalogEntry;
  settings: PairedSwitchSettings;
  feedback?: LiveSwitchFeedback;
}) {
  const format = switchInputFormat(device.os);
  if (!format) return null;
  const ports = pairedSwitchDataPorts(device, settings, 0);
  const secondaryPorts = pairedSwitchDataPorts(device, settings, 1);
  if (!ports.length || !secondaryPorts.length) return null;
  const { vlans, usedPrimaryPorts, usedSecondaryPorts, lagIds } = inspectPairedSwitchDesign(device, settings);
  const mlag = settings.kind === 'arista-mlag' ? aristaMlagHardware(device) : undefined;
  const limits = { ...lagLimits[settings.kind], groups: lagIds,
    ...(settings.kind === 'nexus-vpc' ? { reservedIds: [vpcLinks(settings, device).id], maxGroups: vpcMaxDownstreamGroups(device) } : {}),
    ...(settings.kind === 'aruba-vsx' ? { reservedIds: [vsxLinks(device, settings).id], maxGroups: vsxProfile(device)?.maxDownstreamLags } : {}),
    ...(settings.kind === 'arista-mlag' && mlag ? { reservedIds: [mlagLinks(settings, mlag).id], maxGroups: mlag.maxGroups, maxMembers: mlag.maxMembers } : {}) };

  return <details className="catalog switch-tool" open>
    <summary id="field-liveSwitchRows">Thêm nhiều VLAN, cổng và LACP cho cặp switch</summary>
    <p>Điền cổng riêng cho từng peer. Một dòng LACP dùng cùng ID trên cả hai peer.
      {settings.kind === 'aruba-vsx' && ' Peer A là Primary, peer B là Secondary.'}</p>
    <SwitchDesignTable kind={settings.kind} format={format} vlans={vlans} ports={ports} secondaryPorts={secondaryPorts} os={device.os}
      usedPrimaryPorts={usedPrimaryPorts} usedSecondaryPorts={usedSecondaryPorts} shutdown lagLimits={limits} feedback={feedback} />
    <SwitchDesignPaste label="Bảng thiết kế cho hai peer" columns={pairedSwitchBatchHeader} feedback={feedback} />
  </details>;
}
