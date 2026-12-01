import type { Port } from './model';
import type { SwitchChoices } from './platform';
import type { LiveSwitchFeedback } from './liveSwitchDesign';
import { supportsSwitchBatchShutdown, switchBatchHeader, type SwitchPortResolver } from './switchBatch';
import SwitchDesignTable, { SwitchDesignPaste } from './SwitchDesignTable';
import type { SwitchInputFormat } from './switchInput';

export default function SwitchBatchPlanner({ format, choices, ports, os, resolveSelection, portExample, numberExample,
  lagPortGroup, feedback }: {
  format: SwitchInputFormat;
  choices: SwitchChoices;
  ports: Port[];
  os?: string;
  resolveSelection?: SwitchPortResolver;
  portExample?: string;
  numberExample?: string;
  lagPortGroup?: (port: Port) => string;
  feedback?: LiveSwitchFeedback;
}) {
  return <details className="catalog switch-tool" open>
    <summary id="field-liveSwitchRows">Thêm nhiều VLAN, cổng và LACP</summary>
    <SwitchDesignTable kind="single" format={format} vlans={choices.vlans} ports={ports}
      usedPrimaryPorts={choices.usedPorts} os={os} resolveSelection={resolveSelection} portExample={portExample} numberExample={numberExample}
      shutdown={supportsSwitchBatchShutdown(os)} lagLimits={choices.lag} lagPortGroup={lagPortGroup} feedback={feedback} />
    <SwitchDesignPaste label="Bảng thiết kế Ethernet" columns={switchBatchHeader} feedback={feedback} />
  </details>;
}
