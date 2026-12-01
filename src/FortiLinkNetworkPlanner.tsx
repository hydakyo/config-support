import { fortiLinkEditorInput, type FortiLinkDeployment } from './liveFortiLinkDesign';
import type { LiveSwitchFeedback } from './liveSwitchDesign';
import { fortiLinkLagMaxMembers } from './managedFortiLink';
import type { DeviceCatalogEntry } from './model';
import SwitchDesignTable from './SwitchDesignTable';

export default function FortiLinkNetworkPlanner({ device, settings, feedback }: {
  device: DeviceCatalogEntry;
  settings: FortiLinkDeployment;
  feedback?: LiveSwitchFeedback;
}) {
  const { format, vlans, ports, usedPorts } = fortiLinkEditorInput(device, settings);
  const paired = settings.kind !== 'fortilink-managed';
  const mclag = settings.kind === 'fortilink-mclag' || settings.kind === 'fgcp-fortilink-mclag';

  return <details className="catalog switch-tool" open>
    <summary id="field-liveSwitchRows">Nhập VLAN và cổng FortiLink</summary>
    {paired && <p className="field-hint">Khai báo VLAN một lần. Điền dải cổng riêng cho từng switch khi dùng cùng VLAN và chế độ.</p>}
    {mclag && <p className="field-hint">Trong dòng LACP, chọn nhóm MCLAG qua cả hai switch hoặc LACP trên riêng một switch.</p>}
    {paired && !mclag && <p className="field-hint">Mỗi switch chạy LACP riêng. Chọn topology FortiLink MCLAG cho thiết bị đối tác nối một nhóm qua cả hai switch.</p>}
    <SwitchDesignTable kind={mclag ? 'fortilink-mclag' : paired ? 'fortilink-split' : 'fortilink-direct'} format={format} os="FortiSwitchOS"
      vlans={Array.from(vlans, ([id, name]) => ({ id, name }))}
      ports={ports.a} usedPrimaryPorts={usedPorts.a} secondaryPorts={ports.b} usedSecondaryPorts={usedPorts.b}
      shutdown={false} lagLimits={{ groups: new Set(), maxMembers: fortiLinkLagMaxMembers }} feedback={feedback} />
  </details>;
}
