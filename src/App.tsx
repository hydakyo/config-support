import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ClipboardEventHandler, type Dispatch, type DragEventHandler, type ReactNode, type Ref, type RefObject, type SetStateAction } from 'react';
import { AssistantObservationContext } from './assistantObservation';
import { strToU8, zipSync } from 'fflate';
import { aossStackDefaultPriorities, aossStackTarget, supportsAossStack } from './aossStack';
import { aossStackCommands, aossStackKey, aossStackObservationMaxLength, readAossStackObservation } from './aossStackObservation';
import { aossVsfLinkFields, aossVsfLinkPorts, aossVsfMadFile, aossVsfObservationKey, aossVsfPriorities,
  aossVsfProfile, aossVsfReadbackTarget, aossVsfSetupFiles } from './aossVsf';
import { aossVsfCheckCommands, aossVsfMadCommand, aossVsfObservationMaxLength, readAossVsfObservation } from './aossVsfObservation';
import { InterfaceEntryContext, type InterfaceEditor } from './interfaceEntrySession';
import type { PanosEntryRow } from './livePanosDesign';
import { updateVsfNetwork, vsfChainFilename, vsfChainLinkFilename, vsfSplitFilename } from './arubaVsf';
import { updateVsxNetwork, vsxKeepalivePair, vsxPrimarySetupFilename, vsxSecondarySetupFilename } from './arubaVsx';
import { aristaMlagChecks, aristaMlagHardware, aristaMlagObservationMaxLength, aristaMlagSetupFiles,
  mlagAddressPair, mlagBinding, mlagLinks, mlagMaxId, mlagVerificationCommands, readAristaMlag, supportsAristaMlag,
  type AristaMlagLinkSelection } from './aristaMlag';
import { fortiDnsTransports, fortiSyslogDefaultPort, fortiSyslogFilename, fortiSyslogFormats } from './baseline';
import { fortiAdminCertFilename } from './fortiAdminCertificate';
import { forti200gBranchPoint } from './forti200gBranch';
import { devices, findDevice } from './catalog';
import { catalogTopologyLabels, supportsCatalogTopology, type CatalogTopology } from './catalogTopology';
import { catalyst1000SimProfile, catalyst1000SimVersion } from './catalyst1000Catalog';
import { catalyst1000Commands, catalyst1000ObservationMaxLength, readCatalyst1000Observation } from './catalyst1000Observation';
import { catalyst1000SetupFiles, updateCatalyst1000Network } from './catalyst1000Sim';
import { catalyst1300StackProfile, supportsCatalyst1300Stack } from './catalyst1300Catalog';
import { catalyst1300Commands, catalyst1300ObservationMaxLength, readCatalyst1300Observation } from './catalyst1300Observation';
import { catalystNativeReviewKey, catalystUplinkFields, readCatalystUplinkInventory, requiredCatalystUplinks,
  unmatchedCatalystUplinks, type CatalystUplinkObservation } from './catalystUplinks';
import { catalyst1300PrepareCommands, catalyst1300SetupFiles, updateCatalyst1300Network } from './catalyst1300Stack';
import { updateStackwiseNetwork } from './ciscoStackwise';
import { svlJoinedTarget, svlPreparationError, svlSetupFiles, updateStackwiseVirtualNetwork } from './ciscoStackwiseVirtual';
import { comwareIrfFormCommands, comwareIrfHardware, comwareIrfMadCommands, comwareIrfMadFile, comwareIrfMadPair,
  comwareIrfRenumberFile, comwareIrfSetupFiles, supportsComwareIrf } from './comwareIrf';
import CopyText, { selectCodeWithShortcut } from './CopyText';
import CliPreview, { type CliPreviewFile } from './CliPreview';
import DeviceIdentityForm from './DeviceIdentityForm';
import { canRetainDeviceDesign, deviceTarget, hasEnteredDesign, sameDeviceTarget } from './deviceIdentity';
import { asaHaLinkDesign, supportsAsaHa } from './asaHa';
import { asaHaPreparationCommands, asaHaStatusCommandsForDevice, readAsaHaPreparation, readAsaHaStatus } from './asaHaObservation';
import { asa1010Model } from './platforms/asa';
import { gaiaClusterPlan, gaiaClusterPreparationCommands, gaiaClusterTarget, supportsGaiaCluster } from './gaiaCluster';
import { gaiaClusterActive, gaiaClusterStatusCommands, readGaiaClusterStatus } from './gaiaClusterObservation';
import { huaweiStackCables, huaweiStackDadOptions, huaweiStackDadPorts, huaweiStackDadVerified, supportsHuaweiStack } from './huaweiStack';
import { huaweiStackCommands, huaweiStackDadCommands, huaweiStackKey, huaweiStackObservationMaxLength,
  readHuaweiStackDadObservation, readHuaweiStackObservation } from './huaweiStackObservation';
import type { HuaweiStackInput } from './deployment';
import { srxInterfacePlan, supportsSrx } from './platforms/srx';
import { srxClusterHardware, srxClusterObservationKey, srxClusterPreparationCommands, supportsSrxCluster, updateSrxClusterFactoryCapture, type SrxClusterFactoryReview, type SrxRethLink } from './srxCluster';
import { readSrxClusterObservation, srxClusterObservationCommands, srxClusterObservationMaxLength } from './srxClusterObservation';
import { readSrxClusterFactoryObservation, readSrxFactoryObservation, srxClusterFactoryCommands, srxFactoryCommands, srxFactoryKey,
  type SrxFactoryObservation } from './srxFactoryObservation';
import { draftFilename, draftMaxBytes, inactivePlatformFields, readWorkspaceDraft, retargetFirmwareDesign,
  serializeWorkspaceDraft, type WorkspaceDraft } from './draft';
import { deploymentLabels, directFortiLinkHardware, fortiLinkPairMode, hasStandaloneNetwork, isFgcpFortiLink, isMclagFortiLink,
  managedFortiSwitchOptions, newDeployment, resetDeploymentReview, resetFortiLinkMclagChecks,
  standaloneFortiLinkHardware, supportsFgcpFortiLink, type FgcpDesign, type FgcpSetupState,
  type FortiLinkPairInput, type MclagFortiLinkPair, type FortiLinkSplitSwitch,
  supportsFortiGateHa, type Catalyst1300StackInput, type DeploymentInput, type FortiGateHaInput, type ManagedFortiLinkInput, type NexusVpcInput, type PanosHaInput, type StackwiseInput,
  type AossStackInput, type AossVsfInput, type AristaMlagInput, type AsaHaInput, type Catalyst1000SimInput, type ComwareIrfInput, type GaiaClusterInput, type SrxClusterFactoryCapture, type SrxClusterInput, type StackwiseVirtualInput, type VirtualChassisInput, type VsfInput, type VsxInput } from './deployment';
import FactoryCleanup from './FactoryCleanup';
import FortiDiscovery from './FortiDiscovery';
import FortiGateHaPreview from './FortiGateHaPreview';
import FortiLinkNetworkPlanner from './FortiLinkNetworkPlanner';
import FortiNetworkBatch from './FortiNetworkBatch';
import { sharedHaEntries } from './sharedHaEntries';
import { switchFortiNetworkScope, type ParkedFortiNetwork } from './fortiNetworkScope';
import { fgcpConsoleCommands, fgcpConsoleMaxLength, readFgcpConsoleImport } from './fgcpConsoleImport';
import { stageFgcpConsoleProject } from './fgcpConsoleProject';
import { fgcpFortiLinkBaselineFile, fgcpFortiLinkControllerChecks, fgcpFortiLinkControllerFile, fgcpFortiLinkEnableFile,
  fgcpFortiLinkMclagActivateFile, fgcpFortiLinkMclagIclFile, fgcpFortiLinkMclagNetworkFile, fgcpFortiLinkNetworkFile } from './fgcpFortiLink';
import { fgcpFortiLinkHardware, fgcpHardware, fgcpHeartbeatDataPorts, fgcpHeartbeatOptions, fgcpSelectedHardware,
  usesLegacyFgcpGuide, type FgcpHardware } from './fgcpHardware';
import { fgcpHeartbeatPrepCommands, fgcpHeartbeatPrepMaxLength, readFgcpHeartbeatPrep } from './fgcpHeartbeatPrep';
import { fgcpObservationMaxLength, fgcpReadCommands, fgcpVmStatusCommands, readFgcpObservation, type FgcpObservation } from './fgcpObservation';
import { fgcpOobDocumented, fgcpOobPorts, type FgcpOobInput } from './fgcpOob';
import { fgcpVmDataDevice, fgcpVmHeartbeatPair, fgcpVmHeartbeatPorts, fgcpVmPlatform, fgcpVmProfile, fgcpVmReleases, fgcpVmSelectedPort } from './fgcpVmDesign';
import { fgcpVmPrepCommands, fgcpVmPrepMaxLength, readFgcpVmPreparation } from './fgcpVmPreparation';
import { evidenceMatchesPrimary, type FortiPrimaryTarget } from './fortiPrimaryCapture';
import { clearFactoryDiscovery, clearReferenceSelections, factoryFilename, factoryForTarget, initialCleanup, lanSwitchesToDelete, normalizeObservedLan,
  plannedDhcpForDeletion, planObservedCleanup, prepareObservedPortSelections } from './factory';
import { applyFortiEvidence, applyFortiReferences, invalidateFortiPortRead, invalidateFortiReferences, invalidateObservedHelpers, markFortiTargetChanged,
  requiredFortiTables, resetFortiEvidence, type SuccessfulFortiDiscovery } from './fortiEvidence';
import { generate } from './generate';
import { fgcpDataDevice, fgcpNodeFiles, fgcpPrimary, fgcpPriorityDefaults, haMonitorPorts } from './fortigateHa';
import { fgcpVmPreparationIssue, fgcpVmPrimary, readFortiGateVmHaStatus } from './fortigateVmHa';
import { fortiLinkAggregateCommand, fortiLinkConnCommand, fortiLinkObservationMaxLength, fortiLinkSplitMembers,
  readFgcpFortiLinkAggregate, readFortiLinkPair, readFortiLinkSplitAggregate, readFortiLinkDirectAggregate, readFortiLinkDirectSwitch } from './fortiLinkObservation';
import { fortiLinkMclagActivateFile, fortiLinkMclagIclFile, fortiLinkMclagNetworkFile, fortiLinkMclagPrepFile } from './fortiLinkMclag';
import { fortiLinkMclagConsistencyCommand, fortiLinkMclagIclCommand, fortiLinkMclagLagCommand, readFortiLinkMclagConsistency,
  readFortiLinkMclagIcl, readFortiLinkMclagLag } from './fortiLinkMclagObservation';
import { fortiLinkSplitCheckCommands, fortiLinkSplitControllerFile, fortiLinkSplitNetworkFile } from './fortiLinkSplit';
import { updateVirtualChassisNetwork, virtualChassisHgoeFile, virtualChassisUplinksFile } from './juniperVirtualChassis';
import { fortiInterfaceValues, invalidateLiveInterfaceReviews, planLiveInterfaces, resultWithLiveInterfaces, type LiveInterfaceDesign } from './liveInterfaceDesign';
import { switchEditorInput, type LiveSwitchFeedback } from './liveSwitchDesign';
import { fortilinkSwitchPorts } from './managedFortiLink';
import type { BaselineOverrides, DeviceCatalogEntry, DeviceInput, ExportFile, FortiEvidence, Port, ProjectInput } from './model';
import { vpcKeepaliveCable, vpcLinkCommands, vpcSetupFiles } from './nexusVpc';
import { panosBranchHaPorts, panosHaDefaultPriorities, panosHaLinkPair, panosHaPortLabel, panosHaProfile, panosHaSetupFiles, panosWebHaRows, usesPanosWebHa,
  panosHaVersions, panosPlannedDataPorts, panosVmHaPreparedPorts, readPanosVmHaPair, supportsPanosHa, usesPanosVmHa } from './panosHa';
import { panosHaObservationMaxLength, panosHaStateCommand, readPanosHaObservation } from './panosHaObservation';
import { panosVmHaCommands, panosVmHaObservationMaxLength, panosVmHaPairError, readPanosVmHaObservation } from './panosVmHaObservation';
import PairedSwitchBatchPlanner from './PairedSwitchBatchPlanner';
import PanosNetworkPlanner from './PanosNetworkPlanner';
import RoutedNetworkPlanner from './RoutedNetworkPlanner';
import { supportsRoutedDesign } from './liveRoutedDesign';
import GaiaClusterPlanner from './GaiaClusterPlanner';
import SrxClusterPlanner from './SrxClusterPlanner';
import { fortiTimezone, internalStandard, profiles, timezoneOptions } from './profiles';
import type { PlatformField } from './platform';
import { arubaChassis } from './platforms/aruba';
import { findAdapter } from './platforms/index';
import { isSanDevice, sanFabricFilePrefix, sanFabricPorts, sanFabricSides, sanFileName, sanMdsZoningModeValue, sanMirrorsPortsB, sanModeOptions, sanPortText, sanPreflight, sanZoningObservationsForDesign, sanZoningReadback, updateSanPlatform } from './platforms/san';
import { isMds9132t, sanMdsOs } from './platforms/sanMds';
import { cleanupFilename, preflightFilename } from './preflight';
import { formatPortRange, numberedPortExample, portNameMap, resolvePortSelection } from './portRange';
import ReadonlyCommands from './ReadonlyCommands';
import SanPlanner from './SanPlanner';
import SanPortControls from './SanPortControls';
import { conflictingMdsLicenseChassis, invalidateMds9132tExpansion, mergeSanPortLicenseObservation, type SanPortLicenseObservation } from './sanPortLicense';
import SanZoningCheck from './SanZoningCheck';
import { sanActiveZoningCommands, type SanZoningObservation } from './sanZoningObservation';
import { stackwiseModelProfile, stackwiseProfile, supportsStackwise } from './stackwiseCatalog';
import { catalystInventoryCommand, catalystInventoryLength, readStackwiseDeploymentObservation, stackwiseDeploymentCommands,
  stackwiseDeploymentObservationMaxLength } from './stackwiseObservation';
import { stackwiseVirtualModels, stackwiseVirtualProfile, stackwiseVirtualVersion,
  svlMaxUserPortChannel, svlMemberPort, svlPriorities, svlStandalonePorts, svlWiring } from './stackwiseVirtualCatalog';
import { readSvlJoined, readSvlStandalone, svlJoinedCommands, svlObservationMaxLength, svlPrepCommands } from './stackwiseVirtualObservation';
import { switchPortExamples } from './switchInput';
import SwitchBatchPlanner from './SwitchBatchPlanner';
import { integerInRange, validHostname } from './validator';
import { supportsVirtualChassis, virtualChassisProfile, virtualChassisWiring } from './virtualChassisCatalog';
import { readVirtualChassisObservation, virtualChassisLinksCommand, virtualChassisModeAllMembersCommand, virtualChassisObservationMaxLength, virtualChassisStatusCommand } from './virtualChassisObservation';
import { supportsVpc, vpcKeepaliveCandidates, vpcKeepalivePair, vpcLinks, vpcPeerLinkCandidates, vpcVersionsForModel,
  type VpcLinkSelection } from './vpcCatalog';
import { readVpcObservation, vpcBriefCommand, vpcObservationMaxLength } from './vpcObservation';
import { supportsVsf, vsfMadCandidates, vsfMadDesign, vsfProfile, vsfVersion } from './vsfCatalog';
import { readVsfChainProtection, readVsfObservation, readVsfProtection, vsfChainProtectionCommands,
  vsfObservationMaxLength, vsfProtectionCommands, vsfStatusCommand } from './vsfObservation';
import { supportsVsx, vsxIslCandidates, vsxKeepaliveCandidates, vsxLinks, vsxProfile, vsxVersion,
  type VsxLinkSelection } from './vsxCatalog';
import { readVsxObservation, vsxBriefCommand, vsxBriefPeerCommand, vsxObservationMaxLength } from './vsxObservation';
import './styles.css';
import './preview-state.css';
import ResizableWorkspace from './ResizableWorkspace';
import { evaluateWorkspace } from './evaluateWorkspace';
import { WorkspaceOverridesContext } from './workspaceOverrides';
import { batchReviewFields } from './switchFleet';

const steps = [
  { title: 'Thiết bị', summary: 'Model và phiên bản' },
  { title: 'Baseline', summary: 'Thiết lập quản trị' },
  { title: 'Interfaces', summary: 'Cổng, LACP và VLAN' },
  { title: 'Review & Export', summary: 'Kiểm tra và tải tệp' },
];

const statusLabels = {
  emit: 'Sẽ sinh lệnh',
  missing: 'Cần thông tin',
  manual: 'Chỉ kiểm tra thủ công',
};

const vendorLabels: Record<string, string> = {
  fortinet: 'Fortinet', paloalto: 'Palo Alto Networks', cisco: 'Cisco', aruba: 'HPE Aruba Networking', hpe: 'HPE', juniper: 'Juniper Networks', arista: 'Arista',
  brocade: 'Broadcom Brocade', dell: 'Dell Technologies', ibm: 'IBM', checkpoint: 'Check Point', huawei: 'Huawei',
};

const sections = ['physical', 'aggregates', 'vlans'] as const;
type InterfaceSection = (typeof sections)[number];
const sectionLabels = {
  physical: 'Cổng vật lý',
  aggregates: 'Aggregate LACP',
  vlans: 'VLAN',
};

type Result = ReturnType<typeof generate>;
type Issues = Result['issues'];
type Issue = Issues[number];

const issueLabels = { pending: 'Cần thực hiện', error: 'Lỗi', warning: 'Cảnh báo' };
function issueKind({ path, pending, severity }: Issue) {
  return pending || path === 'platform.factoryReviewed' ? 'pending' : severity;
}

const stepBySection: Record<Issue['section'], number> = { device: 0, baseline: 1, interfaces: 2 };

function stepForIssue(issue: Issue) {
  return issue.path === 'profile' || issue.path.startsWith('device.') || issue.path === 'deployment.kind'
    ? stepBySection.device : stepBySection[issue.section];
}

function focusIssue(issue: Issue): boolean {
  const path = issue.path === 'restore.lan' || issue.path === 'restore.fortilink' ? 'fortiDiscovery' : issue.path;
  const rowPath = /^(?:physical|aggregates|vlans)\.\d+/.exec(path)?.[0];
  const target = document.getElementById(`field-${path}`) ?? (rowPath ? document.getElementById(`field-${rowPath}`) : null);
  if (!target || target.matches(':disabled')) return false;
  for (let ancestor = target.parentElement; ancestor; ancestor = ancestor.parentElement) {
    if (ancestor instanceof HTMLDetailsElement) ancestor.open = true;
  }
  target.focus();
  if (document.activeElement !== target) return false;
  if (issue.line && target instanceof HTMLTextAreaElement) {
    let start = 0;
    for (let row = 1; row < issue.line; row += 1) {
      const newline = target.value.indexOf('\n', start);
      if (newline < 0) return true;
      start = newline + 1;
    }
    const newline = target.value.indexOf('\n', start);
    target.setSelectionRange(start, newline < 0 ? target.value.length : newline, 'forward');
    const lineHeight = Number.parseFloat(window.getComputedStyle(target).lineHeight);
    target.scrollTop = Math.max(0, (issue.line - 1) * lineHeight - (target.clientHeight - lineHeight) / 2);
  }
  return true;
}

function clearImportedState(project: ProjectInput): ProjectInput {
  return { ...project, fortilink: project.fortilink?.fromShow ? undefined : project.fortilink,
    factory: clearFactoryDiscovery(project.factory) };
}

function openFortiDiscovery(preferPlan = false) {
  const panel = document.getElementById('forti-discovery');
  if (panel instanceof HTMLDetailsElement) panel.open = true;
  const plan = preferPlan ? document.getElementById('forti-port-cleanup') : undefined;
  (plan ?? document.getElementById('field-fortiDiscovery'))?.focus();
}

function keepImportedForTarget(project: ProjectInput, previousKey: string): ProjectInput {
  if (project.fortilink?.fromShow || project.factory?.observedLan?.length || project.factory?.unresolvedLan ||
    project.factory?.fromShowDhcp?.length || project.factory?.dhcpClientEvidenceKey ||
    project.factory?.refPolicies?.length || project.factory?.refAddresses?.length || project.factory?.observedHelpers?.length) {
    if (generate(project).factoryKey !== previousKey) return clearImportedState(project);
  }
  return project;
}

const initialDevice = devices[0];
export const initialProject: ProjectInput = {
  device: {
    vendor: initialDevice.vendor,
    model: initialDevice.model,
    version: initialDevice.version,
    build: initialDevice.build,
    hostname: '',
  },
  profile: profiles[0].id,
  baseline: {},
  physical: [],
  aggregates: [],
  vlans: [],
};

function Field({ name, label, issues, hint, children, deferErrors = false }: {
  name: string;
  label: string;
  issues: Issues;
  hint?: string;
  deferErrors?: boolean;
  children: (attributes: {
    id: string;
    'aria-invalid': boolean;
    'aria-describedby'?: string;
    onPaste: ClipboardEventHandler;
    onDrop: DragEventHandler;
    onInput: () => void;
  }) => ReactNode;
}) {
  const [lineBreakRejected, setLineBreakRejected] = useState(false);
  const overrides = useContext(WorkspaceOverridesContext);
  const [interacted, setInteracted] = useState(false);
  const fieldIssues = issues.filter((issue) => issue.path === name &&
    (!deferErrors || interacted || issueKind(issue) !== 'error'));
  const id = `field-${name}`;
  const descriptionIds = [
    hint && `${id}-hint`,
    fieldIssues.length && `${id}-issues`,
    lineBreakRejected && `${id}-rejected`,
  ].filter(Boolean);

  function rejectLineBreaks(event: { preventDefault(): void }, value: string) {
    const hasLineBreaks = /[\r\n\u2028\u2029]/.test(value);
    if (hasLineBreaks) event.preventDefault();
    setLineBreakRejected(hasLineBreaks);
  }
  return (
    <div className="field" onFocusCapture={deferErrors ? () => setInteracted(true) : undefined}>
      <label htmlFor={id}>{label}</label>
      {overrides?.fields.has(name) && <button className="field-inherit" type="button" onClick={() => overrides.reset(name)}>
        Đã chỉnh riêng · Dùng mẫu
      </button>}
      {children({
        id,
        'aria-invalid': fieldIssues.some((issue) => issueKind(issue) === 'error'),
        'aria-describedby': descriptionIds.join(' ') || undefined,
        onPaste: (event) => rejectLineBreaks(event, event.clipboardData.getData('text/plain')),
        onDrop: (event) => rejectLineBreaks(event, event.dataTransfer.getData('text/plain')),
        onInput: () => setLineBreakRejected(false),
      })}
      {hint && <p className="field-hint" id={`${id}-hint`}>{hint}</p>}
      {lineBreakRejected && <p id={`${id}-rejected`} className="field-errors" role="status">
        Đã chặn nội dung có ký tự xuống dòng. Giá trị hiện tại được giữ nguyên.
      </p>}
      {fieldIssues.length > 0 && (
        <div id={`${id}-issues`}>
          {fieldIssues.map((issue, index) =>
            <p className={issueKind(issue) === 'error' ? 'field-errors' : 'field-hint'} key={index}>{issue.message}</p>)}
        </div>
      )}
    </div>
  );
}

function IssueList({ issues }: { issues: Issues }) {
  if (!issues.length) return null;
  return (
    <ul className="issues" aria-label="Kết quả kiểm tra">
      {issues.map((issue, index) => (
        <li key={index} className={issueKind(issue)}>
          <strong>{issueLabels[issueKind(issue)]}</strong> {issue.message}
        </li>
      ))}
    </ul>
  );
}

function ReviewChecks({ issues, openIssue }: { issues: Issues; openIssue: (issue: Issue) => void }) {
  if (!issues.length) return null;
  const errors = issues.filter((issue) => issueKind(issue) === 'error').length;
  const pending = issues.filter((issue) => issueKind(issue) === 'pending').length;
  const warnings = issues.length - errors - pending;
  const counts = [errors && `${errors} lỗi`, pending && `${pending} việc cần thực hiện`, warnings && `${warnings} cảnh báo`].filter(Boolean).join(' · ');
  return (
    <details className="review-checks" open={errors > 0 || pending > 0}>
      <summary>Kết quả kiểm tra <span>{counts}</span></summary>
      {steps.slice(0, 3).map(({ title }, index) => {
        const group = issues.filter((issue) => stepForIssue(issue) === index);
        if (!group.length) return null;
        return <div className="review-check-group" key={title}>
          <h3>{title}</h3>
          <ul className="issues" aria-label={`Kiểm tra ${title}`}>
            {group.map((issue, row) => <li className={issueKind(issue)} key={row}>
              <button type="button" onClick={() => openIssue(issue)}>
                <span><strong>{issueLabels[issueKind(issue)]}</strong>{issue.message}</span>
                <span className="review-jump">Đi tới <span aria-hidden="true">→</span></span>
              </button>
            </li>)}
          </ul>
        </div>;
      })}
    </details>
  );
}

function download(name: string, contents: Blob) {
  const url = URL.createObjectURL(contents);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function downloadDraft(workspace: WorkspaceDraft) {
  const text = serializeWorkspaceDraft(workspace);
  download(draftFilename(workspace.project), new Blob([text], { type: 'application/json;charset=utf-8' }));
}

function DraftControls({ workspace, openDraft }: {
  workspace: WorkspaceDraft;
  openDraft: (draft: WorkspaceDraft) => void;
}) {
  const fileInput = useRef<HTMLInputElement>(null);
  const openButton = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const request = useRef(0);
  const [feedback, setFeedback] = useState<{ message: string; error?: boolean }>();
  const [pending, setPending] = useState<WorkspaceDraft>();

  useEffect(() => {
    if (pending && dialog.current && !dialog.current.open) {
      dialog.current.returnValue = '';
      dialog.current.showModal();
    }
  }, [pending]);

  async function pickFile(file: File) {
    const id = ++request.current;
    setFeedback({ message: 'Đang đọc bản nháp…' });
    try {
      if (file.size > draftMaxBytes) throw new Error('Tệp bản nháp lớn hơn 2 MiB. Chọn tệp nhỏ hơn.');
      const bytes = await file.arrayBuffer();
      if (request.current !== id) return;
      let contents: string;
      try { contents = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
      catch { throw new Error('Tệp bản nháp phải dùng mã hóa UTF-8.'); }
      const loaded = readWorkspaceDraft(contents);
      setPending(loaded);
      setFeedback(undefined);
    } catch (error) {
      if (request.current !== id) return;
      setPending(undefined);
      setFeedback({ error: true, message: error instanceof Error ? error.message : 'Chưa đọc được tệp bản nháp.' });
    }
  }

  return (
    <section className="draft-controls" aria-label="Bản nháp cấu hình">
      <div className="draft-actions">
        <button type="button" className="button secondary" onClick={() => {
          try {
            downloadDraft(workspace);
            setFeedback({ message: 'Đã yêu cầu tải bản nháp JSON.' });
          } catch (error) {
            setFeedback({ error: true, message: error instanceof Error ? error.message : 'Chưa tải được bản nháp.' });
          }
        }}>Lưu bản nháp</button>
        <button ref={openButton} type="button" className="button secondary" onClick={() => fileInput.current?.click()}>Mở bản nháp</button>
        <input type="file" hidden ref={fileInput} aria-label="Tệp bản nháp JSON" accept=".json,application/json" onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (file) void pickFile(file);
        }} />
      </div>
      <p className={feedback?.error ? 'draft-feedback field-errors' : 'draft-feedback'} role="status">{feedback?.message}</p>
      <dialog className="draft-dialog" ref={dialog} aria-labelledby="draft-dialog-title" aria-describedby="draft-dialog-description"
        onClose={(event) => {
          setPending(undefined);
          if (event.currentTarget.returnValue !== 'open') openButton.current?.focus();
        }}>
        <h2 id="draft-dialog-title">Mở bản nháp</h2>
        {pending && <>
          <p className="draft-target">
            <strong>{pending.project.device.hostname.trim() || 'Chưa nhập hostname'}</strong>
            <span>{pending.project.device.model} · {pending.project.device.version}{pending.project.device.build && ` build ${pending.project.device.build}`}{pending.project.device.hardwareRevision && ` · ${pending.project.device.hardwareRevision}`}</span>
          </p>
          {pending.project.deployment && <p>{deploymentLabels[pending.project.deployment.kind]}</p>}
          <p id="draft-dialog-description">Bản nháp này sẽ thay dữ liệu đang nhập. Có thể hủy để lưu bản hiện tại trước. Hãy đối chiếu lại thiết bị sau khi mở.</p>
          <div className="draft-dialog-actions">
            <button type="button" className="button secondary" autoFocus onClick={() => dialog.current?.close()}>Hủy</button>
            <button type="button" className="button primary" onClick={() => {
              dialog.current?.close('open');
              openDraft(pending);
              setFeedback({ message: 'Đã mở bản nháp. Kiểm tra model và các mục cần xác nhận lại.' });
            }}>Dùng bản nháp này</button>
          </div>
        </>}
      </dialog>
    </section>
  );
}

function isLiveEntryIssue(path: string) {
  return /^live(?:Forti(?:Rows|Table)|(?:Panos|Routed|GaiaCluster|SrxCluster)Rows|Switch(?:Rows|Table)|San(?:Aliases|AliasTable|Zones))/.test(path);
}

function Preview({ project, result, step, openIssue, returnToForm, updateHostname }: {
  project: ProjectInput;
  result: Result;
  step: number;
  openIssue: (issue: Issue) => void;
  returnToForm: () => void;
  updateHostname: (hostname: string) => void;
}) {
  const [view, setView] = useState<{ snapshot: string; tab: 'ha' | 'checklist'; step: number } |
    { snapshot: string; file: string; commands: ReadonlyMap<string, string> }>();
  const [viewedName, setViewedName] = useState<string>();
  const [fabric, setFabric] = useState<'A' | 'B' | 'both'>('both');
  const [editingHostname, setEditingHostname] = useState(false);
  useEffect(() => setEditingHostname(false), [step]);
  const guideTrigger = useRef<HTMLButtonElement>(null);
  const previewBody = useRef<HTMLDivElement>(null);
  const previousPreview = useRef<{ configs: CliPreviewFile[]; commands: ReadonlyMap<string, string>;
    snapshot: string; file: string; tab: string }>(null);
  const checklist = result.files.find((file) => file.name === 'review-checklist.md');
  const inReview = step === 3;
  const checklistVisible = inReview && Boolean(checklist);
  const device = result.device;
  const dualSan = isSanDevice(device) && project.platform?.sanMode === 'dual';
  const scopedFabric = dualSan && fabric !== 'both' ? fabric : undefined;
  const ha = project.deployment?.kind === 'fortigate-ha' && device && supportsFortiGateHa(device) ? project.deployment : undefined;
  const { configs, fileCommands, snapshot } = useMemo(() => {
    const exportableFiles = new Set(result.files.map(({ name }) => name));
    const byName = new Map<string, CliPreviewFile>(result.previewBlocks.map((block) => [block.file, {
      ...block, exportable: exportableFiles.has(block.file),
    }]));
    for (const { name, text, title, detail } of result.files) {
      if (!name.endsWith('.cli')) continue;
      const planned = byName.get(name);
      byName.set(name, { file: name, title: title ?? planned?.title ?? name, cli: text, detail: detail ?? planned?.detail,
        steps: planned?.cli === text ? planned.steps : undefined, exportable: true });
    }
    const configs = [...byName.values()].filter(({ file }) => !scopedFabric || file.startsWith(sanFabricFilePrefix(scopedFabric)));
    configs.sort((a, b) => a.file.localeCompare(b.file));
    const fileCommands = new Map(configs.map(({ file, cli, steps }) =>
      [file, steps?.length ? JSON.stringify(steps.map((step) => step.cli)) : cli]));
    return { configs, fileCommands, snapshot: JSON.stringify([...fileCommands]) };
  }, [result, scopedFabric]);
  const selectedFile = view && 'file' in view ? view : undefined;
  const selectedCommands = selectedFile && fileCommands.get(selectedFile.file);
  const selectedUpdated = selectedFile && selectedCommands !== undefined && selectedCommands !== selectedFile.commands.get(selectedFile.file);
  // Keep the copy target when an existing peer's CLI changes. Reveal newly available
  // sections, or another edited section while the selected one is waiting for input.
  const revealOther = selectedFile && selectedFile.snapshot !== snapshot && Array.from(fileCommands).some(([file, commands]) =>
    file !== selectedFile.file && commands !== selectedFile.commands.get(file) &&
    (selectedCommands === undefined || !selectedFile.commands.has(file)));
  const currentFile = selectedFile && (selectedUpdated || !revealOther)
    ? selectedFile.file : '';
  const waitingForCli = Boolean(currentFile && selectedCommands === undefined);
  if (view && (view.snapshot !== snapshot || ('tab' in view && view.step !== step))) {
    setView(currentFile ? { snapshot, file: currentFile, commands: fileCommands } : undefined);
  }
  const tab = view && 'tab' in view && view.snapshot === snapshot && view.step === step ? view.tab : undefined;
  const cliCount = configs.length;
  const hasCli = cliCount > 0;
  const cliVisible = hasCli || waitingForCli || !ha;
  const defaultTab = cliVisible ? 'cli' : 'ha';
  const activeTab = (tab === 'checklist' && checklistVisible) || (tab === 'ha' && ha) ? tab : defaultTab;
  const oppositeSide = scopedFabric === 'A' ? 'B' : 'A';
  const previewIssues = scopedFabric
    ? result.issues.filter(({ path }) => !(path.startsWith('platform.san') && path.endsWith(oppositeSide)))
    : result.issues;
  const inputErrors = previewIssues.filter((issue) => issueKind(issue) === 'error');
  const liveIssue = inputErrors.find(({ path, line }) => isLiveEntryIssue(path) || line !== undefined)
    ?? inputErrors.find((issue) => stepForIssue(issue) === step);
  const nextIssue = liveIssue ?? inputErrors[0] ?? previewIssues.find((issue) => issueKind(issue) === 'pending');
  const hostnameIssue = inputErrors.find(({ path }) => path === 'device.hostname');
  const showHostname = step !== 0 && activeTab !== 'checklist' && (Boolean(hostnameIssue) || editingHostname);
  const hostnameMessage = hostnameIssue && project.device.hostname ? hostnameIssue.message : '';
  useLayoutEffect(() => {
    const before = previousPreview.current;
    previousPreview.current = { configs, commands: fileCommands, snapshot, file: currentFile, tab: activeTab };
    const body = previewBody.current;
    if (!body || !before) return;
    if (activeTab !== before.tab || currentFile !== before.file) body.scrollTop = 0;
    if (activeTab !== 'cli' || before.snapshot === snapshot) return;
    if (currentFile && currentFile === before.file && selectedCommands === before.commands.get(currentFile)) return;

    const changed = configs.find(({ file }) => (!currentFile || file === currentFile) &&
      fileCommands.get(file) !== before.commands.get(file));
    const block = Array.from(body.querySelectorAll<HTMLElement>('[data-cli-file]'))
      .find((section) => section.dataset.cliFile === changed?.file);
    if (!block || !changed) {
      body.scrollTop = 0;
      return;
    }
    const oldSteps = before.configs.find(({ file }) => file === changed.file)?.steps;
    const newSteps = changed.steps;
    const changedStep = oldSteps && newSteps && oldSteps.length === newSteps.length &&
      newSteps.every(({ title }, index) => title === oldSteps[index].title)
      ? newSteps.findIndex(({ cli }, index) => cli !== oldSteps[index].cli) : -1;
    const target = changedStep >= 0 ? block.querySelector<HTMLElement>(`[data-cli-step="${changedStep + 1}"]`) ?? block : block;

    // Move only the preview pane so the current input and page position stay intact.
    const picker = body.querySelector<HTMLElement>('.preview-file-picker');
    const gap = parseFloat(getComputedStyle(body).paddingTop);
    body.scrollTop += target.getBoundingClientRect().top - body.getBoundingClientRect().top -
      (picker?.offsetHeight ?? 0) - gap;
  }, [activeTab, configs, currentFile, fileCommands, selectedCommands, snapshot]);
  const haIssues = ha ? result.issues.filter(({ path, severity }) => severity === 'error' &&
    (path.startsWith('deployment.') || path.startsWith('device.'))) : [];
  const nextHaIssue = haIssues.find(({ pending }) => !pending) ?? haIssues[0] ?? (!hasCli ? nextIssue : undefined);
  const guides = ha ? fgcpNodeFiles.flatMap((name, index) => {
    const file = result.files.find((entry) => entry.name === name);
    return file ? [{ file, node: index === 0 ? 'A' : 'B' }] : [];
  }) : [];
  const viewedGuide = guides.find(({ file }) => file.name === viewedName)?.file;
  function issueLink(issue: Issue) {
    const label = stepForIssue(issue) === step ? 'Đi tới mục cần sửa' : `Đi tới ${steps[stepForIssue(issue)].title}`;
    return <button className="text-button" type="button" onClick={() => openIssue(issue)}>
      {label} <span aria-hidden="true">→</span>
    </button>;
  }
  return (
    <><aside className="preview" aria-label="Xem trước cấu hình" onBlurCapture={(event) => {
      if (editingHostname && !event.currentTarget.contains(event.relatedTarget)) setEditingHostname(false);
    }}>
      <div className="preview-header">
        <span className="terminal-mark" aria-hidden="true">›_</span>
        <div>
          <h2 id="cli-preview-heading" tabIndex={-1}>Xem trước</h2>
          <p>CLI tự cập nhật theo dữ liệu nhập</p>
          <button type="button" className="preview-return text-button" onClick={returnToForm}>
            <span aria-hidden="true">← </span>{inReview ? 'Trở về Review' : 'Trở về biểu mẫu'}
          </button>
        </div>
        {hasCli && <span className="preview-count">{cliCount} khối CLI</span>}
      </div>
      {(checklistVisible || (ha && cliVisible)) && (
        <div className="preview-tabs" aria-label="Nội dung xem trước" role="group">
          {ha && <button type="button" aria-pressed={activeTab === 'ha'} onClick={() => setView({ snapshot, tab: 'ha', step })}>Thiết lập HA</button>}
          {cliVisible && <button type="button" aria-pressed={activeTab === 'cli'} onClick={() => setView(undefined)}>CLI</button>}
          {checklistVisible && <button type="button" aria-pressed={activeTab === 'checklist'} onClick={() => setView({ snapshot, tab: 'checklist', step })}>Checklist</button>}
        </div>
      )}
      {dualSan && activeTab === 'cli' && <div className="preview-tabs" role="group" aria-label="Chọn fabric để xem CLI">
        {(['both', 'A', 'B'] as const).map((side) =>
          <button type="button" key={side} aria-pressed={fabric === side} onClick={() => {
            if (fabric === side) return;
            setFabric(side);
            setView(undefined);
          }}>{side === 'both' ? 'Hai fabric' : `Fabric ${side}`}</button>)}
      </div>}
      {showHostname && <div className="preview-hostname">
        <Field name="preview.hostname" label={dualSan ? 'Hostname Fabric A' : 'Hostname thiết bị'}
          issues={hostnameMessage && hostnameIssue ? [{ ...hostnameIssue, path: 'preview.hostname' }] : []}>
          {(field) => <input {...field} spellCheck={false} autoComplete="off" autoCapitalize="none"
            value={project.device.hostname} placeholder="Nhập hostname để xem CLI"
            onFocus={() => setEditingHostname(true)} onChange={(event) => updateHostname(event.target.value)} />}
        </Field>
        {hostnameIssue && issueLink(hostnameIssue)}
      </div>}
      <div className={`preview-body${activeTab === 'cli' && (!hasCli || waitingForCli) ? ' preview-body--empty' : ''}`} ref={previewBody}>
        {activeTab === 'checklist' && checklist ? (
          <pre tabIndex={0} aria-label="Nội dung checklist">{checklist.text}</pre>
        ) : activeTab === 'ha' && ha && device ? (
          <div className="ha-preview">
            <FortiGateHaPreview device={device} hostname={project.device.hostname} settings={ha} />
            {guides.length > 0 && <div className="ha-preview-guides">
              {guides.map(({ file, node }) => <button key={file.name} className="text-button" type="button" onClick={(event) => {
                guideTrigger.current = event.currentTarget;
                setViewedName(file.name);
              }}>Xem cấu hình node {node}</button>)}
            </div>}
            {nextHaIssue && !(showHostname && nextHaIssue.path === 'device.hostname') && <div className="ha-preview-next">
              <p>{nextHaIssue.message}</p>
              {issueLink(nextHaIssue)}
            </div>}
          </div>
        ) : hasCli || waitingForCli ? (
          <>
            {!waitingForCli && liveIssue && !(showHostname && liveIssue.path === 'device.hostname') && <div className="ha-preview-next cli-preview-note" role="status">
              <p>{liveIssue.message}</p>
              {issueLink(liveIssue)}
            </div>}
            {inReview && !waitingForCli && !liveIssue && nextIssue && configs.some(({ exportable }) => !exportable) &&
              <div className="ha-preview-next cli-preview-note">
                <p>{nextIssue.message}</p>
                {issueLink(nextIssue)}
              </div>}
            <CliPreview configs={configs} file={currentFile} showExportStatus={inReview} selectFile={(file) => {
              setView(file ? { snapshot, file, commands: fileCommands } : undefined);
            }} />
            {waitingForCli && !(showHostname && nextIssue?.path === 'device.hostname') && <div className="preview-empty" role="status">
              <p>{nextIssue?.message ?? 'Khối này sẽ hiện khi có đủ thông số hợp lệ.'}</p>
              {nextIssue && issueLink(nextIssue)}
            </div>}
          </>
        ) : showHostname && nextIssue?.path === 'device.hostname' ? null
          : step === 0 && nextIssue?.path === 'device.hostname' ? (
          <div className="preview-empty preview-empty--hostname">
            <h3>Chưa có cấu hình để xem</h3>
            <p>Nhập hostname ở biểu mẫu. CLI sẽ tự cập nhật khi dữ liệu hợp lệ.</p>
            <button className="button primary" type="button" onClick={() => focusIssue(nextIssue)}>Nhập hostname</button>
          </div>
        ) : (
          <div className="preview-empty">
            <p>{nextIssue?.message ?? 'CLI dự kiến sẽ hiện khi có đủ thông số hợp lệ.'}</p>
            {nextIssue && issueLink(nextIssue)}
          </div>
        )}
      </div>
      {activeTab === 'ha' && viewedGuide && <ExportFilePreview key={viewedGuide.name} file={viewedGuide}
        close={() => {
          setViewedName(undefined);
          guideTrigger.current?.focus();
        }}
        downloadFile={() => download(viewedGuide.name, new Blob([viewedGuide.text], { type: 'text/plain;charset=utf-8' }))} />}
    </aside>
    <div className="preview-shortcut">
      <a className="button secondary" href="#cli-preview-heading" onClick={() => {
        if (activeTab !== 'cli' && cliVisible) setView(undefined);
      }}>Đến phần xem trước CLI</a>
    </div></>
  );
}

function fortiModelGroup(entry: DeviceCatalogEntry): string {
  if (entry.os === 'FortiSwitchOS') return 'FortiSwitch';
  if (entry.hypervisor || entry.cloudProvider) return 'FortiGate-VM và cloud';
  if (/^FG-\d{4}/.test(entry.model)) return 'FortiGate cho trung tâm dữ liệu';
  if (/^FG-[4-9]\d{2}/.test(entry.model)) return 'FortiGate dòng 400–900';
  return 'FortiGate cho chi nhánh và văn phòng';
}

const fortiModelGroupOrder = ['FortiGate cho chi nhánh và văn phòng', 'FortiSwitch', 'FortiGate dòng 400–900',
  'FortiGate cho trung tâm dữ liệu', 'FortiGate-VM và cloud'];

const vendors = [...new Set(devices.map(({ vendor }) => vendor))];
const catalogModelGroups = vendors.flatMap((vendor) => {
  const models = [...new Map(devices.filter((entry) => entry.vendor === vendor).map((entry) => [entry.model, entry])).values()];
  if (vendor === 'fortinet') models.sort((a, b) => a.model.localeCompare(b.model, 'en', { numeric: true }));
  const groups = new Map<string, DeviceCatalogEntry[]>();
  for (const entry of models) {
    const catalyst = vendor === 'cisco' && /^(C1(?:000|200|300X?))(?:FE)?-/.exec(entry.model);
    const label = catalyst ? `Catalyst ${catalyst[1]}` : vendor === 'fortinet' ? fortiModelGroup(entry) : entry.os ?? '';
    const group = groups.get(label) ?? [];
    group.push(entry);
    groups.set(label, group);
  }
  const sorted = [...groups];
  if (vendor === 'fortinet') sorted.sort(([a], [b]) => fortiModelGroupOrder.indexOf(a) - fortiModelGroupOrder.indexOf(b));
  if (vendor === 'cisco') sorted.sort(([a], [b]) => a.localeCompare(b, 'en', { numeric: true }));
  return sorted.map(([label, entries]) => ({ vendor, label, entries }));
});

function DeviceStep({ project, deviceEntry, issues, revealHostnameIssue, parkedKinds, hasDirectRows, saveCurrentDraft,
  setDevice, setProfile, setDeployment, setPlatform, targetLocked = false, templateMode = false }: {
  project: ProjectInput;
  deviceEntry?: DeviceCatalogEntry;
  issues: Issues;
  revealHostnameIssue: boolean;
  parkedKinds: DeploymentKind[];
  hasDirectRows: boolean;
  saveCurrentDraft: () => void;
  setDevice: (patch: Partial<DeviceInput>) => void;
  setProfile: (profile: string) => void;
  setDeployment: (kind: DeploymentInput['kind'] | 'standalone') => void;
  setPlatform: (patch: Record<string, string>) => void;
  targetLocked?: boolean;
  templateMode?: boolean;
}) {
  const { device } = project;
  const [hostnameTouched, setHostnameTouched] = useState(Boolean(device.hostname));
  const [modelSearch, setModelSearch] = useState('');
  const [topologyFilter, setTopologyFilter] = useState<CatalogTopology | ''>('');
  const [targetStatus, setTargetStatus] = useState('');
  const [pendingTarget, setPendingTarget] = useState<{ device: DeviceInput; clearSearch: boolean; onApplied?: () => void }>();
  const eligible = useMemo(() => topologyFilter ? devices.filter((entry) => supportsCatalogTopology(entry, topologyFilter)) : devices, [topologyFilter]);
  const eligibleModels = useMemo(() => new Set(eligible.map((entry) => `${entry.vendor}/${entry.model}`)), [eligible]);
  const vendorDevices = devices.filter((entry) => entry.vendor === device.vendor);
  const selectedDevice = vendorDevices.find((entry) => entry.model === device.model && entry.version === device.version);
  const san = isSanDevice(selectedDevice);
  const selectedOs = selectedDevice?.os;
  const eligibleVendorDevices = eligible.filter((entry) => entry.vendor === device.vendor);
  const systems = [...new Set(eligibleVendorDevices.flatMap(({ os }) => os ? [os] : []))];
  const groups = useMemo(() => topologyFilter ? catalogModelGroups.map((group) => ({
    ...group, entries: group.entries.filter((entry) => eligibleModels.has(`${entry.vendor}/${entry.model}`)),
  })).filter(({ entries }) => entries.length) : catalogModelGroups, [topologyFilter, eligibleModels]);
  const vendorGroups = groups.filter(({ vendor }) => vendor === device.vendor);
  const catalystGroups = device.vendor === 'cisco' ? vendorGroups.filter(({ label }) => label.startsWith('Catalyst C1')) : [];
  const searchWords = modelSearch.toLowerCase().match(/[a-z0-9]+/g) ?? [];
  const requestedSku = searchWords.join('');
  const exactSku = requestedSku && groups.some(({ entries }) =>
    entries.some(({ model }) => model.toLowerCase().replace(/[^a-z0-9]/g, '') === requestedSku));
  const matchesSearch = (entry: DeviceCatalogEntry, group: string) => {
    const { model, product, os } = entry;
    const values = [model, product, vendorLabels[entry.vendor], entry.vendor, os, group, isSanDevice(entry) ? 'SAN Fibre Channel' : ''].filter(Boolean).join(' ').toLowerCase();
    const sku = model.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (exactSku) return sku === requestedSku;
    return searchWords.every((word) => word === 'c1xxx' ? group.startsWith('Catalyst C1') : values.includes(word) || sku.includes(word));
  };
  const searching = Boolean(searchWords.length || topologyFilter);
  const matchingGroups = searching ? [
    ...vendorGroups, ...groups.filter(({ vendor }) => vendor !== device.vendor),
  ].map(({ vendor, label, entries }) => ({
    label: vendor === device.vendor ? label : `${vendorLabels[vendor]} · ${label}`,
    entries: entries.filter((entry) => matchesSearch(entry, label)),
  })).filter(({ entries }) => entries.length) : vendorGroups;
  const matchingModels = matchingGroups.flatMap(({ entries }) => entries);
  const matchCount = matchingModels.length;
  const currentModel = vendorDevices.find(({ model }) => model === device.model);
  const retainCurrent = Boolean(currentModel && !matchingModels.some(({ vendor, model }) => vendor === device.vendor && model === device.model));
  const modelListRows = searching && matchCount
    ? Math.min(8, Math.max(2, matchCount + matchingGroups.length + (retainCurrent ? 2 : 0))) : undefined;
  const modelSelect = useRef<HTMLSelectElement>(null);
  const modelDevices = eligibleVendorDevices.filter((entry) => entry.model === device.model && (!selectedOs || entry.os === selectedOs));
  const versions = [...new Set(modelDevices.map((entry) => entry.version))];
  const versionEntries = modelDevices.filter((entry) => entry.version === device.version);
  const builds = [...new Set(versionEntries.map(({ build }) => build))];
  const revisions = versionEntries.filter(({ build }) => build === device.build).flatMap(({ hardwareRevision }) =>
    hardwareRevision ? [hardwareRevision] : [],
  );

  function applyTarget(next: DeviceInput, clearSearch: boolean) {
    if (clearSearch) setModelSearch('');
    setTargetStatus(!sameDeviceTarget(device, next) && canRetainDeviceDesign(project, next) && (hasDirectRows || hasEnteredDesign(project))
      ? 'Đã giữ thiết kế đã nhập. Kiểm tra các mục cần xác nhận lại tại Review & Export.' : '');
    setDevice(next);
  }

  function requestTarget(patch: Partial<DeviceInput>, clearSearch = false, onApplied?: () => void) {
    const next = { ...device, ...patch };
    if (!canRetainDeviceDesign(project, next) && (hasDirectRows || hasEnteredDesign(project) || parkedKinds.length > 0)) {
      setPendingTarget({ device: next, clearSearch, onApplied });
      return false;
    }
    applyTarget(next, clearSearch);
    onApplied?.();
    return true;
  }

  function pickModel({ vendor, model }: DeviceCatalogEntry, clearSearch = false) {
    const sameModel = vendor === device.vendor && model === device.model;
    const modelEntries = eligible.filter((entry) => entry.vendor === vendor && entry.model === model);
    if (!modelEntries.length) return false;
    const currentRelease = modelEntries.find((entry) => entry.version === device.version && entry.build === device.build &&
      (!sameModel || !device.hardwareRevision || entry.hardwareRevision === device.hardwareRevision));
    if (sameModel && (!topologyFilter || currentRelease)) return true;
    const topology = project.deployment;
    const compatible = topology ? modelEntries.filter((entry) => supportsCatalogTopology(entry, topology.kind)) : [];
    const selected = (topologyFilter ? currentRelease : undefined) ?? compatible.find(({ version, build }) => version === device.version && build === device.build) ?? compatible[0] ??
      modelEntries.find((entry) => entry.os === 'FortiOS' &&
      ((fortiModelGroup(entry) === fortiModelGroupOrder[0] && supportsFortiGateHa(entry)) || fgcpVmProfile(entry))) ??
      modelEntries.find((entry) => entry.os === selectedOs) ?? modelEntries[0];
    const hardwareRevision = sameModel && modelEntries.some((entry) => entry.version === selected.version &&
      entry.build === selected.build && entry.hardwareRevision === device.hardwareRevision) ? device.hardwareRevision : undefined;
    return requestTarget({ vendor, model, version: selected.version, build: selected.build, hardwareRevision }, clearSearch || vendor !== device.vendor);
  }

  function pickRelease(version: string, build: string) {
    const hardwareRevision = modelDevices.some((entry) => entry.version === version && entry.build === build &&
      entry.hardwareRevision === device.hardwareRevision) ? device.hardwareRevision : undefined;
    requestTarget({ version, build, hardwareRevision });
  }

  const optionValue = (entry: DeviceCatalogEntry) => entry.vendor === device.vendor ? entry.model : `${entry.vendor}/${entry.model}`;
  const modelOption = (entry: DeviceCatalogEntry) => <option key={optionValue(entry)} value={optionValue(entry)}>
    {entry.product.toLowerCase().includes(entry.model.toLowerCase()) ? entry.product : `${entry.product} (${entry.model})`}
  </option>;

  return (
    <>
      {!targetLocked && <><section className="device-model-picker" aria-label="Chọn model thiết bị">
        <div className="form-grid full-width catalog-search">
          <Field name="device.modelSearch" label="Tìm model" issues={issues}
            hint={searching ? undefined : 'Tìm trên tất cả các hãng.'}>
            {(field) => <input {...field} type="search" value={modelSearch} autoComplete="off" spellCheck={false}
              placeholder="FG-100F, C1000, Nexus, SAN…"
              aria-controls="field-device.model"
              aria-describedby={[field['aria-describedby'], 'model-search-results'].filter(Boolean).join(' ')}
              onKeyDown={(event) => {
                if (event.key !== 'Enter' || event.nativeEvent.isComposing || !searchWords.length || !matchCount) return;
                event.preventDefault();
                if (matchCount !== 1 || pickModel(matchingModels[0])) modelSelect.current?.focus();
              }}
              onChange={(event) => setModelSearch(event.target.value)} />}
          </Field>
          <Field name="device.topologyFilter" label="Lọc theo kiểu triển khai" issues={issues}>
            {(field) => <select {...field} value={topologyFilter} aria-describedby="model-search-results"
              onChange={(event) => setTopologyFilter(event.target.value as CatalogTopology | '')}>
              <option value="">Tất cả kiểu triển khai</option>
              {Object.entries(catalogTopologyLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>}
          </Field>
          <p className="field-hint full-width" id="model-search-results" role="status">{searching && (matchCount
            ? matchCount === 1 ? (searchWords.length ? '1 model phù hợp. Nhấn Enter hoặc chọn bên dưới.' : '1 model phù hợp. Chọn bên dưới.')
              : `${matchCount} model phù hợp. Chọn bên dưới.${retainCurrent ? ` Đang chọn ${device.model}.` : ''}`
            : topologyFilter ? 'Không tìm thấy model. Thử đổi từ khóa hoặc kiểu triển khai.' : 'Không tìm thấy model. Thử mã SKU hoặc tên dòng khác.')}</p>
        </div>
        <Field name="device.model" label="Model" issues={issues}>
          {(field) => (
            <select {...field} ref={modelSelect} value={device.model} size={modelListRows}
              className={modelListRows ? 'model-result-list' : undefined}
              aria-describedby={[field['aria-describedby'], searching && 'model-search-results'].filter(Boolean).join(' ') || undefined}
              onChange={(event) => {
              const selected = matchingModels.find((entry) => optionValue(entry) === event.target.value);
              if (selected) pickModel(selected);
            }}>
              {retainCurrent && currentModel && <optgroup label="Thiết bị đang chọn">{modelOption(currentModel)}</optgroup>}
              {matchingGroups.map(({ label, entries }) => <optgroup key={label} label={label}>{entries.map(modelOption)}</optgroup>)}
            </select>
          )}
        </Field>
        {catalystGroups.length > 0 && <div className="field full-width catalyst-families" role="group" aria-labelledby="catalyst-family-label">
          <span id="catalyst-family-label">Chọn nhanh dòng Catalyst C1xxx</span>
          <div className="catalyst-family-buttons">
            {catalystGroups.map(({ label, entries }) => {
              const selected = entries.some(({ model }) => model === device.model);
              return <button key={label} type="button" className="button secondary" aria-pressed={selected}
                onClick={() => {
                  if (selected) setModelSearch('');
                  else pickModel(entries[0], true);
                }}>{label}</button>;
            })}
          </div>
        </div>}
      </section>
      <div className="device-tools">
      <details className="catalog device-catalog-browse">
        <summary>Duyệt theo hãng và hệ điều hành</summary>
        <div className="form-grid">
        <Field name="device.vendor" label="Vendor" issues={issues}>
          {(field) => (
            <select {...field} value={device.vendor} onChange={(event) => {
              const vendor = event.target.value;
              const selected = eligible.find((entry) => entry.vendor === vendor);
              if (selected) requestTarget({ ...deviceTarget(selected), hardwareRevision: undefined }, true);
            }}>
              {vendors.filter((vendor) => !topologyFilter || vendor === device.vendor || groups.some((group) => group.vendor === vendor)).map((vendor) => (
                <option key={vendor} value={vendor}>{vendorLabels[vendor] ?? vendor}</option>
              ))}
            </select>
          )}
        </Field>
        {(systems.length > 1 || (selectedOs && !systems.includes(selectedOs) && systems.length > 0)) && <Field name="device.os" label="Hệ điều hành" issues={issues}>
          {(field) => <select {...field} value={selectedOs ?? ''} onChange={(event) => {
            const selected = eligibleVendorDevices.find(({ os }) => os === event.target.value);
            if (selected) requestTarget({ ...deviceTarget(selected), hardwareRevision: undefined }, true);
          }}>
            {selectedOs && !systems.includes(selectedOs) && <option value={selectedOs}>{selectedOs} · đang chọn</option>}
            {systems.map((os) => <option key={os} value={os}>{os}</option>)}
          </select>}
        </Field>}
        </div>
      </details>
      <DeviceIdentityForm device={device} os={selectedOs} choose={(entry, onApplied) => requestTarget(deviceTarget(entry), true, onApplied)} />
      </div></>}
      <div className="form-grid device-settings">
        {!templateMode && <Field name="device.hostname" label="Hostname" issues={hostnameTouched || revealHostnameIssue ? issues : []}
          hint={san ? 'Hostname của switch fabric A.'
            : project.deployment?.kind === 'fortigate-ha' || isFgcpFortiLink(project.deployment) || project.deployment?.kind === 'panos-ha' || project.deployment?.kind === 'srx-chassis-cluster'
            ? 'Tên của node A. Nhập tên node B ở bước Interfaces.'
            : project.deployment?.kind === 'aruba-vsx' ? 'Tên của Primary. Nhập hostname Secondary tại Interfaces.'
            : project.deployment?.kind === 'nexus-vpc' || project.deployment?.kind === 'arista-mlag' ? 'Hostname của peer A. Nhập hostname peer B tại Interfaces.'
              : project.deployment?.kind === 'asa-ha' ? 'Hostname chung của cặp ASA sau khi đồng bộ.'
              : project.deployment?.kind === 'gaia-clusterxl' ? 'Hostname của node A. Nhập tên node B và tên cụm ở Interfaces.'
              : project.deployment?.kind === 'comware-irf' ? 'Hostname chung của cụm IRF.'
                : project.deployment?.kind === 'aoss-vsf' || project.deployment?.kind === 'aoss-stack' || project.deployment?.kind === 'huawei-stack'
                  ? 'Hostname chung của cụm.' : undefined}>
          {(field) => (
            <input {...field} value={device.hostname} placeholder={san ? 'VD: san-a-01' : 'VD: lab-fgt-01'} spellCheck={false}
              autoComplete="off"
              onBlur={() => setHostnameTouched(true)}
              onChange={(event) => {
                setHostnameTouched(true);
                setDevice({ hostname: event.target.value });
              }} />
          )}
        </Field>}
        {!targetLocked && <><Field name="device.version" label="Firmware" issues={issues}
          hint={topologyFilter && modelDevices.length && !versions.includes(device.version)
            ? 'Chọn phiên bản khớp với thiết bị và kiểu triển khai cần tìm.' : undefined}>
          {(field) => (
            <select {...field} value={device.version} onChange={(event) => {
              const version = event.target.value;
              pickRelease(version, modelDevices.find((entry) => entry.version === version)?.build ?? '');
            }}>
              {!versions.includes(device.version) && <option value={device.version}>{device.version} · đang chọn</option>}
              {versions.map((version) => <option key={version} value={version}>{version}</option>)}
            </select>
          )}
        </Field>
        {(builds.some(Boolean) || Boolean(device.build)) && <Field name="device.build" label="Build" issues={issues}>
          {(field) => (
            <select {...field} value={device.build} onChange={(event) => pickRelease(device.version, event.target.value)}>
              {!builds.includes(device.build) && <option value={device.build}>{device.build} · đang chọn</option>}
              {builds.map((build) => <option key={build} value={build}>{build}</option>)}
            </select>
          )}
        </Field>}
        {selectedDevice?.fortios && <Field name="profile" label="Profile" issues={issues}>
          {(field) => (
            <select {...field} value={project.profile} onChange={(event) => setProfile(event.target.value)}>
              {profiles.map((profile) => <option key={profile.id} value={profile.id}>{profile.label}</option>)}
            </select>
          )}
        </Field>}
        {(revisions.length > 0 || device.hardwareRevision) && <Field name="device.hardwareRevision" label="Revision phần cứng" issues={issues}
          hint="Chạy get hardware status và đối chiếu dòng Hardware Revision hoặc Hardware Board ID.">
          {(field) => <select {...field} value={device.hardwareRevision ?? ''}
            onChange={(event) => requestTarget({ hardwareRevision: event.target.value || undefined })}>
            <option value="">Chọn revision đã đối chiếu</option>
            {device.hardwareRevision && !revisions.includes(device.hardwareRevision) && <option value={device.hardwareRevision}>{device.hardwareRevision} · đang chọn</option>}
            {revisions.map((revision) => <option key={revision} value={revision}>
              {revision}{revision === 'Rev1' ? ' · Board ID 002' : revision === 'Rev2' ? ' · Board ID 003' : ''}
            </option>)}
          </select>}
        </Field>}</>}
      </div>
      <p className="field-hint identity-status" role="status">{targetStatus}</p>
      {!targetLocked && (san ? <div className="deployment-choice">
        <Field name="platform.sanMode" label="Kiểu triển khai" issues={issues}
          hint="Mỗi fabric dùng một switch. Fabric A/B dùng cùng model và firmware, cáp FC đấu độc lập.">
          {(field) => <select {...field} value={project.platform?.sanMode || 'single'}
            onChange={(event) => setPlatform({ sanMode: event.target.value })}>
            {sanModeOptions.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
          </select>}
        </Field>
      </div> : <DeploymentChoice project={project} device={deviceEntry} issues={issues} choose={setDeployment} />)}
      {pendingTarget && <DeviceTargetDialog project={project} target={pendingTarget.device} parkedKinds={parkedKinds} saveCurrentDraft={saveCurrentDraft}
        cancel={() => setPendingTarget(undefined)}
        commit={() => {
          applyTarget(pendingTarget.device, pendingTarget.clearSearch);
          pendingTarget.onApplied?.();
          setPendingTarget(undefined);
        }} />}
    </>
  );
}

function DeviceTargetDialog({ project, target, parkedKinds, saveCurrentDraft, cancel, commit }: {
  project: ProjectInput;
  target: DeviceInput;
  parkedKinds: DeploymentKind[];
  saveCurrentDraft: () => void;
  cancel: () => void;
  commit: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [feedback, setFeedback] = useState<{ message: string; error?: boolean }>();
  useLayoutEffect(() => {
    const element = dialog.current;
    if (element && !element.open) element.showModal();
  }, []);

  function dismiss() {
    dialog.current?.close();
    cancel();
  }

  const label = (device: DeviceInput) => [device.model, device.version + (device.build ? ` build ${device.build}` : ''),
    device.hardwareRevision].filter(Boolean).join(' · ');
  return <dialog className="draft-dialog" ref={dialog} aria-labelledby="device-target-title" aria-describedby="device-target-description"
    onCancel={(event) => {
      event.preventDefault();
      dismiss();
    }}>
    <h2 id="device-target-title">Đổi thiết bị</h2>
    <p className="draft-target"><strong>Thiết bị đang làm</strong><span>{label(project.device)}</span></p>
    <p className="draft-target"><strong>Thiết bị mới</strong><span>{label(target)}</span></p>
    <div id="device-target-description" className="draft-dialog-description">
      <p>Wizard sẽ giữ hostname và mở biểu mẫu mới theo thiết bị đích. Tải bản nháp để giữ kiểu triển khai đang mở.</p>
      {parkedKinds.length > 0 && <p className="draft-target">
        <strong>Kiểu triển khai đang giữ trong phiên</strong>
        <span>{parkedKinds.map((kind) => deploymentLabels[kind]).join(', ')}. Chọn Hủy để mở lại và lưu những thiết kế cần giữ.</span>
      </p>}
    </div>
    <div className="draft-dialog-actions">
      <button type="button" className="button secondary" autoFocus onClick={dismiss}>Hủy</button>
      <button type="button" className="button secondary" onClick={() => {
        try {
          saveCurrentDraft();
          setFeedback({ message: 'Đã yêu cầu tải bản nháp hiện tại.' });
        } catch (error) {
          setFeedback({ error: true, message: error instanceof Error ? error.message : 'Chưa tải được bản nháp.' });
        }
      }}>Tải bản nháp hiện tại</button>
      <button type="button" className="button primary" onClick={() => {
        dialog.current?.close();
        commit();
      }}>Chuyển thiết bị</button>
    </div>
    <p className={feedback?.error ? 'draft-feedback field-errors' : 'draft-feedback'} role="status">{feedback?.message}</p>
  </dialog>;
}

function DeploymentChoice({ project, device, issues, choose }: {
  project: ProjectInput;
  device?: DeviceCatalogEntry;
  issues: Issues;
  choose: (kind: DeploymentInput['kind'] | 'standalone') => void;
}) {
  const kind = project.deployment?.kind ?? 'standalone';
  const ha = supportsFortiGateHa(device);
  const panHa = supportsPanosHa(device);
  const asaHa = supportsAsaHa(device);
  const gaiaCluster = supportsGaiaCluster(device);
  const srxCluster = supportsSrxCluster(device);
  const managed = managedFortiSwitchOptions(device).length > 0;
  const split = managedFortiSwitchOptions(device, 'split').length > 0;
  const fortiMclag = managedFortiSwitchOptions(device, 'mclag').length > 0;
  const fgcpSplit = supportsFgcpFortiLink(device);
  const fgcpMclag = managedFortiSwitchOptions(device, 'fgcp-mclag').length > 0;
  const stack = stackwiseProfile(device);
  const svl = stackwiseVirtualProfile(device);
  const c1000 = catalyst1000SimProfile(device);
  const c1300 = supportsCatalyst1300Stack(device) && device ? catalyst1300StackProfile(device.model, device.version) : undefined;
  const vc = supportsVirtualChassis(device);
  const vsf = supportsVsf(device);
  const wcVsf = aossVsfProfile(device);
  const wcStack = supportsAossStack(device);
  const huaweiStack = supportsHuaweiStack(device);
  const vsx = supportsVsx(device);
  const vpc = supportsVpc(device);
  const mlag = supportsAristaMlag(device);
  const irf = supportsComwareIrf(device);
  const locked = kind === 'standalone' && hasStandaloneNetwork(project);
  const vmHaPlatform = fgcpVmPlatform(device);
  const topologyNote = device?.os === 'FortiSwitchOS'
    ? 'Để cấu hình switch do FortiGate quản lý, chọn model và firmware của FortiGate làm thiết bị đích.'
    : !ha && vmHaPlatform
      ? `Chọn FortiOS có profile HA cho ${vmHaPlatform}. Các bản hỗ trợ gồm ${fgcpVmReleases.map(({ version }) => version).join(', ')}.`
    : device?.fortios && !ha && !managed && !split && !fgcpSplit
      ? 'Hồ sơ FGCP và FortiLink phụ thuộc model, revision và build. Đối chiếu firmware đang chạy với bảng hỗ trợ.'
      : !stack && device?.os === 'IOS XE' && stackwiseModelProfile(device.model)
        ? 'Kiểm tra phiên bản IOS XE đã có profile StackWise của model này.'
        : !svl && device?.model.startsWith('C9500')
          ? `StackWise Virtual có trên ${stackwiseVirtualModels.join(', ')}, IOS XE ${stackwiseVirtualVersion}.`
        : device?.model.startsWith('C9200CX-') ? 'Catalyst 9200CX chạy độc lập. Lập cấu hình riêng cho từng switch.'
        : !c1000 && device?.model.startsWith('C1000-') ? `Single IP Management trong wizard dùng các model Gigabit 24/48 cổng -4G/-4X chạy IOS ${catalyst1000SimVersion}.`
        : device?.model.startsWith('C1200-') ? 'Catalyst 1200 chạy độc lập. Lập cấu hình riêng cho từng switch.'
        : /^C1300X?-/.test(device?.model ?? '') && !c1300 ? 'Profile này dùng cho switch độc lập. Xem lựa chọn stack theo đúng model và firmware.'
      : !vc && device?.os === 'Junos OS' && virtualChassisProfile(device.model)
        ? `Profile Virtual Chassis cho hai switch cùng model này chạy Junos OS ${virtualChassisProfile(device.model)!.versions.join(' hoặc ')}.`
      : !vsf && device?.os === 'AOS-CX' && supportsVsf({ ...device, version: vsfVersion })
        ? `Profile VSF cho hai switch cùng SKU này chạy AOS-CX ${vsfVersion}.`
      : !vpc && device?.os === 'NX-OS'
        ? (vpcVersionsForModel(device.model).length
          ? `Profile vPC cho hai ${device.model} chạy cùng NX-OS ${vpcVersionsForModel(device.model).join(' hoặc ')}.`
          : 'Chọn model Nexus có profile vPC để dựng cặp.')
      : !panHa && panosHaVersions(device).length
        ? `HA Active/Passive cho hai ${device?.model} cùng PAN-OS ${panosHaVersions(device).join(' hoặc ')}.`
      : !device?.fortios && device && !stack && !svl && !c1000 && !c1300 && !vc && !vsf && !wcVsf && !wcStack && !huaweiStack && !vsx && !panHa && !asaHa && !gaiaCluster && !srxCluster && !vpc && !mlag && !irf
        ? 'Với nhiều thiết bị độc lập, dùng một bản nháp cho mỗi thiết bị.'
        : undefined;
  return (
    <div className="deployment-choice">
      <Field name="deployment.kind" label="Kiểu triển khai" issues={issues} hint={topologyNote}>
        {(field) => <select {...field} value={kind} onChange={(event) => {
          const value = event.target.value;
          if (value === 'standalone' || value === 'fortigate-ha' || value === 'panos-ha' || value === 'asa-ha' || value === 'gaia-clusterxl' || value === 'srx-chassis-cluster' || value === 'fortilink-managed' || value === 'fortilink-split' || value === 'fortilink-mclag' || value === 'fgcp-fortilink' || value === 'fgcp-fortilink-mclag' ||
              value === 'cisco-stackwise' || value === 'cisco-stackwise-virtual' || value === 'c1000-single-ip' || value === 'c1300-stack' || value === 'juniper-virtual-chassis' || value === 'aruba-vsf' ||
              value === 'aruba-vsx' || value === 'nexus-vpc' || value === 'arista-mlag' || value === 'comware-irf' || value === 'aoss-vsf' || value === 'aoss-stack' || value === 'huawei-stack') choose(value);
        }}>
          <option value="standalone">Standalone · Một thiết bị</option>
          {(ha || kind === 'fortigate-ha') && <option value="fortigate-ha" disabled={!ha}>{deploymentLabels['fortigate-ha']} · Hai node</option>}
          {(panHa || kind === 'panos-ha') && <option value="panos-ha" disabled={!panHa}>{deploymentLabels['panos-ha']} · Hai node</option>}
          {(asaHa || kind === 'asa-ha') && <option value="asa-ha" disabled={!asaHa}>{deploymentLabels['asa-ha']} · Hai node</option>}
          {(gaiaCluster || kind === 'gaia-clusterxl') && <option value="gaia-clusterxl" disabled={!gaiaCluster}>{deploymentLabels['gaia-clusterxl']} · Hai node</option>}
          {(srxCluster || kind === 'srx-chassis-cluster') && <option value="srx-chassis-cluster" disabled={!srxCluster}>{deploymentLabels['srx-chassis-cluster']} · Hai node</option>}
          {(managed || kind === 'fortilink-managed') && <option value="fortilink-managed" disabled={!managed}>{deploymentLabels['fortilink-managed']}</option>}
          {(split || kind === 'fortilink-split') && <option value="fortilink-split" disabled={!split}>{deploymentLabels['fortilink-split']}</option>}
          {(fortiMclag || kind === 'fortilink-mclag') && <option value="fortilink-mclag" disabled={!fortiMclag}>{deploymentLabels['fortilink-mclag']}</option>}
          {(fgcpSplit || kind === 'fgcp-fortilink') && <option value="fgcp-fortilink" disabled={!fgcpSplit}>{deploymentLabels['fgcp-fortilink']}</option>}
          {(fgcpMclag || kind === 'fgcp-fortilink-mclag') && <option value="fgcp-fortilink-mclag" disabled={!fgcpMclag}>{deploymentLabels['fgcp-fortilink-mclag']}</option>}
          {(stack || kind === 'cisco-stackwise') && <option value="cisco-stackwise" disabled={!stack}>{deploymentLabels['cisco-stackwise']}</option>}
          {(svl || kind === 'cisco-stackwise-virtual') && <option value="cisco-stackwise-virtual" disabled={!svl}>{deploymentLabels['cisco-stackwise-virtual']}</option>}
          {(c1000 || kind === 'c1000-single-ip') && <option value="c1000-single-ip" disabled={!c1000}>{deploymentLabels['c1000-single-ip']}</option>}
          {(c1300 || kind === 'c1300-stack') && <option value="c1300-stack" disabled={!c1300}>
            {c1300 ? `${c1300.family} Stack · Hai unit` : deploymentLabels['c1300-stack']}
          </option>}
          {(vc || kind === 'juniper-virtual-chassis') && <option value="juniper-virtual-chassis" disabled={!vc}>{deploymentLabels['juniper-virtual-chassis']}</option>}
          {(vsf || kind === 'aruba-vsf') && <option value="aruba-vsf" disabled={!vsf}>{deploymentLabels['aruba-vsf']}</option>}
          {(wcVsf || kind === 'aoss-vsf') && <option value="aoss-vsf" disabled={!wcVsf}>{deploymentLabels['aoss-vsf']}</option>}
          {(wcStack || kind === 'aoss-stack') && <option value="aoss-stack" disabled={!wcStack}>{deploymentLabels['aoss-stack']}</option>}
          {(huaweiStack || kind === 'huawei-stack') && <option value="huawei-stack" disabled={!huaweiStack}>{deploymentLabels['huawei-stack']}</option>}
          {(vsx || kind === 'aruba-vsx') && <option value="aruba-vsx" disabled={!vsx}>{deploymentLabels['aruba-vsx']}</option>}
          {(vpc || kind === 'nexus-vpc') && <option value="nexus-vpc" disabled={!vpc}>{deploymentLabels['nexus-vpc']}</option>}
          {(mlag || kind === 'arista-mlag') && <option value="arista-mlag" disabled={!mlag}>{deploymentLabels['arista-mlag']}</option>}
          {(irf || kind === 'comware-irf') && <option value="comware-irf" disabled={!irf}>{deploymentLabels['comware-irf']}</option>}
        </select>}
      </Field>
      {locked && (managed || split || fgcpSplit || (ha && device && usesLegacyFgcpGuide(device))) && <p className="field-hint">Khi chọn kiểu triển khai có thiết kế cổng riêng, wizard giữ thiết kế hiện tại trong phiên. Chọn lại Standalone để tiếp tục chỉnh sửa.</p>}
      {kind === 'fortigate-ha' && ha && <p className="field-hint">{fgcpVmProfile(device)
        ? `Hai VM cùng build trên ${device?.hypervisor}. Chọn vNIC và IP heartbeat unicast ở Interfaces.`
        : `Hai ${device?.model} cùng build và phần cứng. Điền hostname node B và nhóm HA ở Interfaces.`}</p>}
      {kind === 'panos-ha' && panHa && <p className="field-hint">Hai firewall cùng model và firmware. Khai báo địa chỉ MGT và xem sơ đồ các đường HA ở Interfaces.</p>}
      {kind === 'asa-ha' && asaHa && <p className="field-hint">Hai ASA mới cùng model và phiên bản. Chọn cổng failover và state link ở Interfaces.</p>}
      {kind === 'gaia-clusterxl' && gaiaCluster && <p className="field-hint">Hai gateway mới cùng model, Gaia R82 và hotfix. Nhập tên node B, đường Sync và IP ảo ở Interfaces.</p>}
      {kind === 'srx-chassis-cluster' && srxCluster && <p className="field-hint">Hai SRX mới cùng model và cùng build Junos. Chọn cổng fabric, địa chỉ OOB và các cặp cổng reth ở Interfaces.</p>}
      {kind === 'fortilink-managed' && managed && <p className="field-hint">Một FortiGate và một FortiSwitch nối trực tiếp. VLAN và cổng switch được cấu hình từ FortiGate.</p>}
      {kind === 'fortilink-split' && split && <p className="field-hint">Hai uplink, một link hoạt động tại một thời điểm. Hai FortiSwitch nối ISL và dùng chung một FortiGate.</p>}
      {kind === 'fortilink-mclag' && fortiMclag && <p className="field-hint">Hai FortiSwitch cùng SKU, hai đường ICL và hai uplink chạy LACP trên một FortiGate.</p>}
      {kind === 'fgcp-fortilink' && fgcpSplit && <p className="field-hint">Cặp Active/Passive và hai switch nối ISL. Hostname trên là tên FortiGate A. Wizard xác định Primary ở Interfaces.</p>}
      {kind === 'fgcp-fortilink-mclag' && fgcpMclag && <p className="field-hint">Hai FortiGate Active/Passive, bốn uplink FortiLink và hai ICL giữa hai FortiSwitch cùng SKU.</p>}
      {kind === 'cisco-stackwise' && stack && <p className="field-hint">{stack.name} cho hai switch cùng model và phiên bản. Hostname trên là tên chung của stack.</p>}
      {kind === 'cisco-stackwise-virtual' && svl && <p className="field-hint">Hai {device?.model} cùng phiên bản và dùng hostname chung. Wizard điền cổng SVL và DAD ở bước Interfaces.</p>}
      {kind === 'c1000-single-ip' && c1000 && <p className="field-hint">Hai switch cùng model và IOS, quản trị qua một hostname chung. Cổng ghép dùng quang {c1000.media} {c1000.speed}. Mỗi LACP dùng cổng trong một member.</p>}
      {kind === 'c1300-stack' && c1300 && <p className="field-hint">Hai switch cùng model và firmware. Ghép stack qua {c1300.media} số 3 và 4 ở {c1300.speed}. Hostname trên là tên chung.</p>}
      {kind === 'juniper-virtual-chassis' && vc && <p className="field-hint">Hai switch cùng model và phiên bản, dùng hostname chung. Gán serial cho member 0 và 1 tại Interfaces.</p>}
      {kind === 'aruba-vsf' && vsf && <p className="field-hint">Hai switch cùng SKU và phiên bản, dùng hostname chung. Xem cổng VSF ở Interfaces.</p>}
      {kind === 'aoss-vsf' && wcVsf && <p className="field-hint">Hai 2930F cùng SKU và firmware. Hai cáp cùng VSF Link 1, thêm một cổng MAD riêng trên mỗi member.</p>}
      {kind === 'aoss-stack' && wcStack && <p className="field-hint">Hai 2930M cùng SKU và firmware. Dùng hai module JL325A và hai cáp stack nối vòng.</p>}
      {kind === 'huawei-stack' && huaweiStack && <p className="field-hint">Hai CloudEngine cùng SKU và firmware, nối vòng bằng hai cổng stack 12GE trên mỗi switch.</p>}
      {kind === 'aruba-vsx' && vsx && <p className="field-hint">Hai switch cùng SKU và phiên bản. Mỗi peer có hostname và tệp cấu hình riêng.</p>}
      {kind === 'nexus-vpc' && vpc && <p className="field-hint">Hai Nexus cùng PID và NX-OS. Khai báo peer-link, keepalive và các cổng trong Interfaces.</p>}
      {kind === 'arista-mlag' && mlag && <p className="field-hint">Hai Arista cùng SKU và EOS. Mỗi peer có hostname, heartbeat quản trị và tệp cấu hình riêng.</p>}
      {kind === 'comware-irf' && irf && <p className="field-hint">Hai HPE cùng SKU và firmware. Cụm dùng hostname chung, hai đường IRF và một đường BFD MAD chống split-brain.</p>}
    </div>
  );
}

function DeploymentReview({ name, checked, issues, onChange, children, inputRef, disabled }: {
  name: string;
  checked: boolean;
  issues: Issues;
  onChange: (checked: boolean) => void;
  children: ReactNode;
  inputRef?: Ref<HTMLInputElement>;
  disabled?: boolean;
}) {
  const issue = issues.find(({ path }) => path === `deployment.${name}`);
  const id = `field-deployment.${name}`;
  return (
    <div className="full-width deployment-review">
      <label>
        <input id={id} ref={inputRef} type="checkbox" checked={checked} disabled={disabled} onChange={(event) => onChange(event.target.checked)}
          aria-describedby={issue ? `${id}-issue` : undefined} />
        <span>{children}</span>
      </label>
      {issue && <p className="field-hint" id={`${id}-issue`}>{issue.message}</p>}
    </div>
  );
}

function DeploymentPortField({ name, label, value, ports, issues, empty, onChange, labelPort = (name) => name }: {
  name: string;
  label: string;
  value: string;
  ports: Port[];
  issues: Issues;
  empty: string;
  onChange: (value: string) => void;
  labelPort?: (name: string) => string;
}) {
  return <Field name={`deployment.${name}`} label={label} issues={issues}>
    {(field) => <select {...field} value={value} onChange={(event) => onChange(event.target.value)} disabled={!ports.length}>
      <option value="">{empty}</option>
      {value && !ports.some(({ name }) => name === value) && <option value={value} disabled>{value} · kiểm tra lại model</option>}
      {ports.map(({ name, media }) => <option key={name} value={name}>{labelPort(name)} · {media}</option>)}
    </select>}
  </Field>;
}

function FgcpDesignFields({ settings, hardware, issues, edit }: {
  settings: FgcpDesign;
  hardware?: FgcpHardware;
  issues: Issues;
  edit: (patch: Partial<FgcpDesign>) => void;
}) {
  return <fieldset className="network-row baseline-services">
        <legend>Thiết lập cụm HA</legend>
        <div className="form-grid">
          <Field name="deployment.peerHostname" label="Hostname node B" issues={issues} deferErrors={!settings.peerHostname}>
            {(field) => <input {...field} value={settings.peerHostname} spellCheck={false} autoComplete="off"
              onChange={(event) => edit({ peerHostname: event.target.value })} />}
          </Field>
          <Field name="deployment.groupName" label="Tên nhóm HA" issues={issues} deferErrors={!settings.groupName}>
            {(field) => <input {...field} value={settings.groupName} spellCheck={false} autoComplete="off"
              onChange={(event) => edit({ groupName: event.target.value })} />}
          </Field>
          <Field name="deployment.groupId" label="Group ID" hint="0–1023. Đối chiếu với các cụm cùng miền Layer 2." issues={issues}
            deferErrors={!settings.groupId}>
            {(field) => <input {...field} value={settings.groupId} inputMode="numeric" autoComplete="off"
              onChange={(event) => edit({ groupId: event.target.value })} />}
          </Field>
          <Field name="deployment.sessionPickup" label="Đồng bộ phiên qua HA" issues={issues}>
            {(field) => <select {...field} value={settings.sessionPickup ? 'enable' : 'disable'}
              onChange={(event) => edit({ sessionPickup: event.target.value === 'enable' })}>
              <option value="enable">Bật session pickup</option>
              <option value="disable">Tắt session pickup</option>
            </select>}
          </Field>
        </div>
        {hardware && <p className="field-hint">Heartbeat nối trực tiếp giữa hai cổng cùng tên. {hardware.heartbeat.map((port, index) =>
          <span key={port}>{index > 0 && ' và '}<code>{port} ↔ {port}</code></span>)}. Nhập mật khẩu HA trên console theo hướng dẫn từng node.</p>}
      </fieldset>;
}

type FgcpConsoleAction = {
  hasDesign: boolean;
  evidence?: FortiEvidence;
  apply: (observation: FgcpObservation, evidence: SuccessfulFortiDiscovery) => string | undefined;
};

function FgcpOobFields({ device, settings, issues, change }: {
  device: DeviceCatalogEntry;
  settings: FgcpDesign & FgcpSetupState;
  issues: Issues;
  change: (oob?: FgcpOobInput) => void;
}) {
  const ports = fgcpOobPorts(device);
  const oob = settings.oob;
  const locked = Boolean(settings.haObservation || settings.oobJoined);
  if ((!ports.length || locked) && !oob) return null;
  return <details className="catalog switch-tool" open={oob ? true : undefined}>
    <summary>Quản trị OOB từng node</summary>
    <div className="switch-form">
      <p className="field-hint">{locked
        ? 'Thiết kế OOB của cặp đã xác minh. Đối chiếu địa chỉ từ console từng node.'
        : 'Dành một cổng MGMT trên từng máy và cấp hai IP riêng trước khi ghép cụm.'}</p>
      <div className="form-grid">
        <Field name="deployment.oob.port" label="Cổng quản trị OOB" issues={issues}>
          {(field) => <select {...field} value={oob?.port ?? ''} disabled={locked} onChange={(event) => {
            const port = event.target.value;
            change(port ? { addressA: '', addressB: '', gateway: '', ...oob, port } : undefined);
          }}>
            <option value="">Bỏ qua OOB</option>
            {oob && ports.every(({ name }) => name !== oob.port) && <option value={oob.port} disabled>{oob.port} · Đối chiếu lại model</option>}
            {ports.map(({ name, label }) => <option key={name} value={name}>{label}</option>)}
          </select>}
        </Field>
        {oob && ([
          ['addressA', 'IPv4/CIDR OOB node A', 'Ví dụ 192.0.2.11/24. Dùng subnet quản trị riêng.'],
          ['addressB', 'IPv4/CIDR OOB node B', 'Dùng IP khác node A trong cùng subnet.'],
          ['gateway', 'Gateway OOB (tùy chọn)', 'Để trống khi chỉ quản trị trong cùng subnet.'],
        ] as const).map(([key, label, hint]) => <Field key={key} name={`deployment.oob.${key}`} label={label} hint={hint} issues={issues}>
          {(field) => <input {...field} value={oob[key]} disabled={locked} maxLength={18} autoComplete="off" spellCheck={false}
            onChange={(event) => change({ ...oob, [key]: event.target.value })} />}
        </Field>)}
      </div>
      {oob && !locked && !fgcpOobDocumented(device, oob.port) && <p className="field-hint">
        Đọc cả hai console để xác nhận tên CLI của cổng MGMT. Wizard sẽ hiện lệnh OOB theo từng node ngay khi đối chiếu xong.
      </p>}
    </div>
  </details>;
}

type FortiGateHaStepProps = {
  device: DeviceCatalogEntry;
  hostname: string;
  settings: FortiGateHaInput;
  issues: Issues;
  files: ExportFile[];
  save: (input: DeploymentInput) => void;
  consoleImport?: FgcpConsoleAction;
};

function FortiGateHaStep({ device, hostname, settings, issues, files, save, consoleImport }: FortiGateHaStepProps) {
  const defaults = fgcpHardware(device)!;
  const hardware = fgcpSelectedHardware(device, settings);
  const legacy = usesLegacyFgcpGuide(device);
  const primary = fgcpPrimary(settings, device, hostname);
  const heartbeat = fgcpHeartbeatOptions(device);
  const ports = haMonitorPorts(device, settings);
  const branch = forti200gBranchPoint(device);
  return (
    <>
      <p className="step-description">Hai {device.model}{device.hardwareRevision && ` ${device.hardwareRevision}`} · FortiOS {device.version} build {device.build} · FGCP Active/Passive</p>
      {branch && <p className="field-hint">Đọc <code>Branch point: {branch}</code> trong <code>get system status</code> trên cả hai node trước khi ghép.</p>}
      <FgcpDesignFields settings={settings} hardware={hardware ?? defaults} issues={issues} edit={(patch) =>
        save({ ...settings, ...patch, haObservation: undefined, haPrepReviewed: undefined, reviewed: undefined })} />
      <fieldset className="network-row baseline-services">
        <legend>Cổng heartbeat và priority</legend>
        <div className="form-grid">
          {(['heartbeat1', 'heartbeat2'] as const).map((name, index) => <Field key={name} name={`deployment.${name}`}
            label={`Cổng heartbeat ${index + 1}`} issues={issues}>
            {(field) => <select {...field} value={settings[name] ?? defaults.heartbeat[index]}
              onChange={(event) => save({ ...settings, [name]: event.target.value, haNodePrep: undefined,
                haPrepReviewed: undefined, haObservation: undefined, reviewed: undefined })}>
              {heartbeat.map(({ name, mbps }) => <option key={name} value={name}
                disabled={name === (settings[index === 0 ? 'heartbeat2' : 'heartbeat1'] ?? defaults.heartbeat[1 - index])}>
                {name} · {mbps.join('/')} Mbps
              </option>)}
            </select>}
          </Field>)}
          {(['heartbeatPriority1', 'heartbeatPriority2'] as const).map((name, index) => <Field key={name} name={`deployment.${name}`}
            label={`Priority heartbeat ${index + 1}`} hint="0–512, cấu hình giống nhau trên hai node." issues={issues}>
            {(field) => <input {...field} inputMode="numeric" maxLength={3} value={settings[name] ?? String(defaults.priorities[index])}
              onChange={(event) => save({ ...settings, [name]: event.target.value, haPrepReviewed: undefined,
                haObservation: undefined, reviewed: undefined })} />}
          </Field>)}
          {(['priorityA', 'priorityB'] as const).map((name, index) => <Field key={name} name={`deployment.${name}`}
            label={`Priority node ${index === 0 ? 'A' : 'B'}`} hint="0–255. Với override tắt, uptime có thể được xét trước priority." issues={issues}>
            {(field) => <input {...field} inputMode="numeric" maxLength={3} value={settings[name] ?? (index === 0 ? '128' : '127')}
              onChange={(event) => save({ ...settings, [name]: event.target.value, haPrepReviewed: undefined,
                haObservation: undefined, reviewed: undefined })} />}
          </Field>)}
        </div>
      </fieldset>
      <FgcpOobFields device={device} settings={settings} issues={issues} change={(oob) => save({ ...settings, oob,
        haPrepReviewed: undefined, haNodePrep: settings.oob?.port === oob?.port ? settings.haNodePrep : undefined })} />
      {!legacy && hardware && <FgcpSetupEvidence device={device} hardware={hardware} hostname={hostname} settings={settings} issues={issues} files={files}
        consoleImport={consoleImport}
        edit={(patch) => save({ ...settings, ...patch, reviewed: undefined })} />}
      <fieldset className="network-row baseline-services">
        <legend>Link cần giám sát (tùy chọn)</legend>
        <div className="form-grid">
          <DeploymentPortField name="wanPort" label="Cổng WAN trên cả hai node" value={settings.wanPort}
            ports={ports.filter(({ name }) => name !== settings.lanPort)} issues={issues} empty="Chưa chọn"
            onChange={(wanPort) => save({ ...settings, wanPort, reviewed: undefined })} />
          <DeploymentPortField name="lanPort" label="Cổng LAN trên cả hai node" value={settings.lanPort}
            ports={ports.filter(({ name }) => name !== settings.wanPort)} issues={issues} empty="Chưa chọn"
            onChange={(lanPort) => save({ ...settings, lanPort, reviewed: undefined })} />
          <p className="field-hint full-width">Dùng cổng vật lý độc lập ngoài LAN switch và LAG. Kiểm tra danh sách <code>set monitor ?</code> trong <code>config system ha</code> trên Primary.</p>
        </div>
      </fieldset>
      {legacy && <DeploymentReview name="reviewed" issues={issues} checked={settings.reviewed === true}
        onChange={(checked) => save({ ...settings, reviewed: checked ? true : undefined })}>
        Đã đối chiếu hai thiết bị mới cùng model, build và phần cứng, có console và bản sao lưu. Cáp heartbeat và dữ liệu đang rời.
      </DeploymentReview>}
      {!legacy && primary && (settings.wanPort || settings.lanPort) && <DeploymentReview name="reviewed" issues={issues} checked={settings.reviewed === true}
        onChange={(checked) => save({ ...settings, reviewed: checked ? true : undefined })}>
        Các cổng đã Up trên cả hai node, có trong danh sách monitor và {primary.name} vẫn là Primary.
      </DeploymentReview>}
    </>
  );
}

function FortiGateVmHaStep({ device, hostname, settings, issues, files, save }: FortiGateHaStepProps) {
  const profile = fgcpVmProfile(device)!;
  const port = fgcpVmSelectedPort(settings.vmHeartbeatPort);
  const pair = fgcpVmHeartbeatPair(settings.vmAddressA ?? '', settings.vmAddressB);
  const automaticPair = fgcpVmHeartbeatPair(settings.vmAddressA ?? '');
  const primary = fgcpVmPrimary(settings, device, hostname);
  const prep = settings.vmPreparation;
  const prepReady = Boolean(prep?.a && prep.b && !fgcpVmPreparationIssue(prep.a, prep.b));
  const nodeNames = { a: hostname, b: settings.peerHostname };
  function editDesign(patch: Partial<FortiGateHaInput>, clearPreparation = false) {
    save({ ...settings, ...patch, haPrepReviewed: undefined, vmStatus: undefined,
      ...(clearPreparation ? { vmPreparation: undefined } : {}) });
  }
  return <>
    <p className="step-description">Hai FortiGate-VM trên {profile.platform} · FortiOS {device.version} build {device.build} · FGCP Active/Passive.</p>
    <FgcpDesignFields settings={settings} issues={issues} edit={editDesign} />
    <fieldset className="network-row baseline-services">
      <legend>Heartbeat unicast</legend>
      <div className="form-grid">
        <Field name="deployment.vmHeartbeatPort" label="vNIC heartbeat" issues={issues}
          hint="Dùng cùng tên cổng trên hai VM. port4 dành riêng giúp giữ port2 và port3 cho dữ liệu.">
          {(field) => <select {...field} value={settings.vmHeartbeatPort ?? fgcpVmHeartbeatPorts[0]}
            onChange={(event) => editDesign({ vmHeartbeatPort: event.target.value }, true)}>
            {!port && <option value="">Chọn vNIC đã gắn</option>}
            {fgcpVmHeartbeatPorts.map((name) => <option key={name}>{name}</option>)}
          </select>}
        </Field>
        <Field name="deployment.vmAddressA" label="IPv4/CIDR heartbeat node A" issues={issues}
          hint={`Dùng subnet riêng trên cùng ${profile.network} hoặc miền Layer 2 riêng.`}>
          {(field) => <input {...field} value={settings.vmAddressA ?? ''} maxLength={18} spellCheck={false} autoComplete="off"
            onChange={(event) => editDesign({ vmAddressA: event.target.value }, true)} />}
        </Field>
        <Field name="deployment.vmAddressB" label="IPv4 heartbeat node B" issues={issues}
          hint={automaticPair ? `Để trống để dùng ${automaticPair.b.address}/${automaticPair.prefix}.` : 'Dùng một IP khác cùng subnet. /30 hoặc /31 tự tính địa chỉ node B.'}>
          {(field) => <input {...field} value={settings.vmAddressB ?? ''} maxLength={15} spellCheck={false} autoComplete="off"
            placeholder={automaticPair?.b.address} onChange={(event) => editDesign({ vmAddressB: event.target.value }, true)} />}
        </Field>
      </div>
      <details className="catalog">
        <summary>Priority HA</summary>
        <div className="form-grid">
          {(['priorityA', 'priorityB'] as const).map((name, index) => <Field key={name} name={`deployment.${name}`}
            label={`Priority node ${index === 0 ? 'A' : 'B'}`} hint="0–255. Với override tắt, uptime có thể được xét trước priority." issues={issues}>
            {(field) => <input {...field} inputMode="numeric" maxLength={3} value={settings[name] ?? (index === 0 ? fgcpPriorityDefaults.a : fgcpPriorityDefaults.b)}
              onChange={(event) => editDesign({ [name]: event.target.value })} />}
          </Field>)}
          <Field name="deployment.heartbeatPriority1" label="Priority heartbeat" issues={issues} hint="0–512. Dùng cùng giá trị trên hai node.">
            {(field) => <input {...field} inputMode="numeric" maxLength={3} value={settings.heartbeatPriority1 ?? '50'}
              onChange={(event) => editDesign({ heartbeatPriority1: event.target.value })} />}
          </Field>
        </div>
      </details>
    </fieldset>
    {port && pair && !settings.vmPairRead && !settings.vmStatus?.a && !settings.vmStatus?.b &&
      <fieldset className="network-row baseline-services stackwise-evidence" key={`${port}/${pair.a.address}/${pair.b.address}/${pair.prefix}`}>
      <legend>Cấu hình từng VM</legend>
      <p className="field-hint">Dán nhóm lệnh một lần từ mỗi console. Giữ vNIC vẫn gắn trên VM, tách bootstrap và data khỏi mạng dùng chung khi dựng cặp.</p>
      {profile.hostPreparation && <p className="field-hint">{profile.hostPreparation}</p>}
      <ReadonlyCommands commands={fgcpVmPrepCommands(port)} />
      <div className="form-grid">
        {(['a', 'b'] as const).map((side) => {
          const label = side.toUpperCase();
          const observed = prep?.[side];
          return <div key={side}>
            <TopologyObservation issues={issues} label={`CLI chuẩn bị node ${label}`} readLabel={`Đọc console ${label}`}
              fieldName={`deployment.vmPreparation.${side}`} maxLength={fgcpVmPrepMaxLength} observed={Boolean(observed)}
              clearLabel={`Xóa kết quả chuẩn bị node ${label}`} clear={() => {
                if (observed) save({ ...settings, vmPreparation: { ...prep, [side]: undefined }, haPrepReviewed: undefined, vmStatus: undefined });
              }} read={(text) => {
                const parsed = readFgcpVmPreparation(text, { device, port, expected: pair[side] });
                if (parsed.error !== undefined) return parsed.error;
                const other = prep?.[side === 'a' ? 'b' : 'a'];
                const pairIssue = other && fgcpVmPreparationIssue(parsed.observation, other);
                if (pairIssue) return pairIssue;
                save({ ...settings, vmPreparation: { ...prep, [side]: parsed.observation }, haPrepReviewed: undefined, vmStatus: undefined });
              }}>
              {observed && <p role="status" className="discovery-status"><code>{observed.serial}</code> · {observed.port} · MAC <code>{observed.mac}</code></p>}
            </TopologyObservation>
          </div>;
        })}
      </div>
      {prepReady && <DeploymentReview name="haPrepReviewed" issues={issues} checked={settings.haPrepReviewed === true}
        onChange={(checked) => save({ ...settings, haPrepReviewed: checked ? true : undefined })}>
        Tôi đã đối chiếu MAC vNIC, cùng license và tài nguyên của hai VM. Có console, bản sao lưu và mạng heartbeat riêng.
      </DeploymentReview>}
      {files.some(({ name }) => name === fgcpNodeFiles[0]) && <div className="discovery-actions">
        <TopologyDownload files={files} name={fgcpNodeFiles[0]}>Tải hướng dẫn node A</TopologyDownload>
        <TopologyDownload files={files} name={fgcpNodeFiles[1]}>Tải hướng dẫn node B</TopologyDownload>
      </div>}
    </fieldset>}
    {port && pair && <fieldset className="network-row baseline-services stackwise-evidence" key={`joined/${port}/${pair.a.address}/${pair.b.address}/${pair.prefix}`}>
      <legend>Xác minh cụm FortiGate-VM</legend>
      <p className="field-hint">Sau khi hai VM đã ghép, chạy nhóm lệnh từ mỗi console. Wizard kiểm tra đúng cặp, IP heartbeat theo từng đầu và Primary. Nếu vừa failover, đọc lại cả hai.</p>
      <ReadonlyCommands commands={fgcpVmStatusCommands(port)} />
      <div className="form-grid">
        {(['a', 'b'] as const).map((side) => {
          const label = side.toUpperCase();
          const status = settings.vmStatus?.[side];
          return <div key={side}>
            <TopologyObservation issues={issues} label={`Kết quả FGCP node ${label}`} readLabel={`Đọc trạng thái node ${label}`}
              fieldName={`deployment.vmStatus.${side}`} maxLength={fgcpObservationMaxLength} observed={Boolean(status)}
              clearLabel={`Xóa trạng thái node ${label}`} clear={() => {
                if (status) save({ ...settings, vmStatus: { ...settings.vmStatus, [side]: undefined } });
              }} read={(text) => {
                const result = readFortiGateVmHaStatus(text, device, hostname, settings, side);
                if (result.error !== undefined) return result.error;
                save({ ...settings, vmStatus: { ...settings.vmStatus, [side]: result.observation }, vmPairRead: true, haPrepReviewed: undefined });
              }}>
              {status && <p role="status" className="discovery-status">Đã đọc <strong>{nodeNames[side]}</strong> · {status.primary === side ? 'Primary' : 'Secondary'}</p>}
            </TopologyObservation>
          </div>;
        })}
      </div>
      {primary && <p className="notice" role="status">Primary đã đối chiếu <strong>{primary.name}</strong> · <code>{primary.serial}</code></p>}
    </fieldset>}
  </>;
}

function ManagedFortiLinkStep({ device, hostname, settings, design = settings, issues, files, feedback, save }: {
  device: DeviceCatalogEntry;
  hostname: string;
  settings: ManagedFortiLinkInput;
  design?: ManagedFortiLinkInput;
  issues: Issues;
  files: ExportFile[];
  feedback?: LiveSwitchFeedback;
  save: (input: DeploymentInput) => void;
}) {
  const switches = managedFortiSwitchOptions(device);
  const selected = switches.find(({ model, version, build }) =>
    model === settings.switchModel && version === settings.switchVersion && build === settings.switchBuild);
  const hardware = directFortiLinkHardware(device)!;
  const strict = device.version === '7.6.8';
  const factoryHostname = device.model.replace(/^FG-/, 'FortiGate-');
  const gatePorts = device.ports.filter(({ name, physical, cliNameVerified }) =>
    physical && cliNameVerified !== false && hardware.fortiLink.some((member) => member === name));
  const switchPorts = selected ? fortilinkSwitchPorts(selected, hardware.fortiLinkMedium) : [];
  const dataPorts = selected?.ports.filter(({ name, physical, vlan, cliNameVerified }) =>
    physical && vlan && cliNameVerified !== false && name !== settings.switchPort) ?? [];
  const example = numberedPortExample(portNameMap(dataPorts));
  const [modelChange, setModelChange] = useState('');
  const review = useRef<HTMLInputElement>(null);
  const prep = useRef<HTMLInputElement>(null);

  function action(name: string, label: string) {
    const file = files.find((entry) => entry.name === name);
    return file && <button type="button" className="button secondary"
      onClick={() => download(name, new Blob([file.text], { type: 'text/plain;charset=utf-8' }))}>{label}</button>;
  }

  function editLink(patch: Partial<Pick<ManagedFortiLinkInput, 'fortigatePort' | 'switchPort'>>) {
    save({ ...settings, ...patch, aggregate: undefined, observation: undefined, linkReviewed: undefined, switchReviewed: undefined });
  }

  function editAssignments(patch: Partial<Pick<ManagedFortiLinkInput, 'vlans' | 'ports'>>) {
    save({ ...settings, ...patch, switchReviewed: undefined });
  }
  const online = strict ? Boolean(settings.observation) : settings.switchReviewed === true;
  const linkReview = <DeploymentReview name="linkReviewed" issues={issues} checked={settings.linkReviewed === true} inputRef={prep}
    onChange={(checked) => save({ ...settings, linkReviewed: checked ? true : undefined, switchReviewed: undefined })}>
    Đã đối chiếu FortiGate standalone VDOM root, switch mới và cổng đã chọn trong aggregate <code>fortilink</code> chưa quản lý switch khác. DHCP, NTP, LLDP và auto-discovery đã sẵn sàng. Hai đầu dùng media tương thích và chưa nối cáp FortiLink.
    {strict && ' Chỉ nối một dây theo sơ đồ và để các member còn lại rời.'}
  </DeploymentReview>;
  const switchReview = <DeploymentReview name="switchReviewed" issues={issues} checked={settings.switchReviewed === true} inputRef={review}
    onChange={(checked) => save({ ...settings, linkReviewed: undefined, switchReviewed: checked ? true : undefined })}>
    Đã kiểm tra đúng model và cổng hai đầu. Đây là switch duy nhất được quản lý qua FortiLink trực tiếp này. Switch đã authorize và online. Đã đối chiếu VLAN, cổng dữ liệu và các cổng cho phép tất cả VLAN.
    {selected && settings.switchId && settings.switchPort && <> Đã đối chiếu <strong>{selected.model} · {settings.switchId}</strong> bằng <code>get system status</code> trên switch và xác nhận <code>{settings.switchPort}</code> là cổng FortiLink thực tế bằng <code>execute switch-controller get-physical-conn standard fortilink</code> trên FortiGate.</>}
    {strict && ' Đã đối chiếu VLAN quarantine thực tế của các cổng sẽ gán.'}
    {/^\s*lacp,/m.test(design.ports) && ' Đã đối chiếu tên nhóm LACP còn trống, dung lượng trunk, member và tốc độ liên kết.'}
  </DeploymentReview>;

  return (
    <>
      <p className="step-description">Một FortiGate và một FortiSwitch · FortiLink trực tiếp</p>
      <fieldset className="network-row baseline-services">
        <legend>FortiLink giữa hai thiết bị</legend>
        <div className="form-grid">
          <div className="full-width">
            <Field name="deployment.switchModel" label="Model FortiSwitch" issues={issues}
              hint={switches[0] && `Dùng FortiSwitchOS ${switches[0].version} build ${switches[0].build}. Đối chiếu trước khi nối cáp.`}>
              {(field) => <select {...field} value={selected?.model ?? ''} onChange={(event) => {
                const target = switches.find(({ model }) => model === event.target.value);
                setModelChange(design.ports.trim() && target
                  ? `Đã chuyển sang ${target.model}. Rà lại các dải cổng theo model mới.` : '');
                save({ ...settings, switchModel: target?.model ?? '', switchVersion: target?.version ?? '',
                  switchBuild: target?.build ?? '',
                  fortigatePort: strict && target ? settings.fortigatePort || gatePorts[0]?.name || '' : settings.fortigatePort,
                  switchPort: strict && target ? fortilinkSwitchPorts(target, hardware.fortiLinkMedium)[0]?.name ?? '' : '',
                  switchId: '', observation: undefined, aggregate: undefined, linkReviewed: undefined, switchReviewed: undefined });
              }}>
                <option value="">Chọn model FortiSwitch</option>
                {switches.map(({ model }) => <option value={model} key={model}>{model}</option>)}
              </select>}
            </Field>
            {modelChange && <p className="field-hint" role="status">{modelChange}</p>}
          </div>
          <DeploymentPortField name="fortigatePort" label="Member FortiLink trên FortiGate" value={settings.fortigatePort}
            ports={gatePorts} issues={issues} empty="Chọn cổng"
            onChange={(fortigatePort) => editLink({ fortigatePort })} />
          <DeploymentPortField name="switchPort" label="Cổng nối FortiLink trên FortiSwitch" value={settings.switchPort}
            ports={switchPorts} issues={issues} empty="Chọn cổng"
            onChange={(switchPort) => editLink({ switchPort })} />
          {!strict && !online && linkReview}
          {online && <p className="field-hint full-width">Đang duyệt cấu hình VLAN/cổng cho switch đã online.</p>}
        </div>
        {strict && <>
          <p className="field-hint">Nếu chưa thấy menu, bật Switch Controller tại System → Feature Visibility. {gatePorts.length === 1
            ? <>Profile này dùng aggregate <code>fortilink</code> có sẵn với duy nhất member <code>{gatePorts[0].name}</code>. Đối chiếu kiểu interface, IP, DHCP và NTP tại WiFi &amp; Switch Controller → FortiLink Interface.</>
            : <>Tạo hoặc chỉnh aggregate trong WiFi &amp; Switch Controller → FortiLink Interface. Giữ IP, DHCP và NTP đã cấp cho FortiLink.</>}</p>
          {'uplinkCheck' in hardware && hardware.uplinkCheck && <p className="field-hint">{hardware.uplinkCheck}</p>}
          <TopologyObservation issues={issues} commands={[fortiLinkAggregateCommand]} label="Cấu hình aggregate FortiLink"
            maxLength={fortiLinkObservationMaxLength} fieldName="deployment.aggregate" observed={Boolean(settings.aggregate)}
            readLabel="Đọc aggregate FortiLink" clearLabel="Xóa aggregate đã đọc" nextInput={prep}
            clear={() => {
              if (settings.aggregate) save({ ...settings, aggregate: undefined, observation: undefined, linkReviewed: undefined, switchReviewed: undefined });
            }} read={(text) => {
              const parsed = readFortiLinkDirectAggregate(text, hostname, factoryHostname, settings.fortigatePort, gatePorts.length === 1);
              if (!parsed.verified) return parsed.error;
              const { ipv4, mask, directApplied, hostname: sourceHost } = parsed;
              save({ ...settings, aggregate: { port: settings.fortigatePort, ipv4, mask, directApplied, hostname: sourceHost },
                observation: undefined, linkReviewed: undefined, switchReviewed: undefined });
            }}>
            {settings.aggregate && <p className="field-hint" role="status">{settings.aggregate.hostname} · {settings.aggregate.ipv4} · {settings.aggregate.directApplied
              ? 'Split và auto-authorize đã tắt. Nếu switch đã nối, đọc trạng thái ở phần bên dưới.'
              : 'Tải cấu hình controller, nạp và đọc lại aggregate trước khi kết nối.'}</p>}
            {settings.aggregate && !online && linkReview}
          </TopologyObservation>
          <div className="discovery-actions">{action('02-fortilink-controller.cli', 'Tải cấu hình controller')}</div>
        </>}
      </fieldset>
      <fieldset className="network-row baseline-services">
        <legend>VLAN và cổng của switch đã được authorize</legend>
          <p className="field-hint">{strict
            ? 'Sau khi authorize, đọc lại aggregate và bảng kết nối từ cùng console FortiGate. Nếu đã đổi hostname, dán lại aggregate từ prompt mới.'
            : 'Nếu switch chưa kết nối, tải tệp chuẩn bị controller trước. Sau khi authorize đúng switch trên FortiGate, có thể mở lại bản nháp và xác nhận switch online tại đây.'}</p>
        <FortiLinkNetworkPlanner device={device} settings={settings} feedback={feedback} />
        <div className="form-grid deployment-assignment">
          <div className="full-width">
            <Field name="deployment.switchId" label="Serial của FortiSwitch trong bảng managed-switch"
              hint={strict ? 'Để trống để điền từ bảng kết nối. Nếu nhập trước, wizard kiểm tra bảng có đúng serial đã nhập.'
                : 'Dùng đúng khóa edit đã thấy trên FortiGate và khớp với serial trên switch.'}
              issues={issues}>
              {(field) => <input {...field} value={settings.switchId} spellCheck={false} autoComplete="off"
                onChange={(event) => save({ ...settings, switchId: event.target.value.trim().toUpperCase(), observation: undefined, switchReviewed: undefined })} />}
            </Field>
          </div>
          <div className="full-width">
            <Field name="deployment.vlans" label="VLAN trên FortiLink" hint="Mỗi dòng ID,TÊN. Ví dụ 20,USERS. Các VLAN dùng cho Layer 2." issues={issues}>
              {({ onPaste: _paste, onDrop: _drop, ...field }) => <textarea {...field} rows={3} className="cli-editor"
                value={settings.vlans} spellCheck={false} onChange={(event) => editAssignments({ vlans: event.target.value })} />}
            </Field>
          </div>
          <div className="full-width">
            <Field name="deployment.ports" label="Dải access/trunk trên FortiSwitch" issues={issues}
              hint={`Nhập một cổng hoặc dải theo model, dùng + để nối dải rời.${example ? ` Ví dụ ${example},access,20.` : ''} Với nhóm LACP, ví dụ lacp,server01,active,1+2,access,20.`}>
              {({ onPaste: _paste, onDrop: _drop, ...field }) => <textarea {...field} rows={3} className="cli-editor"
                value={settings.ports} spellCheck={false} onChange={(event) => editAssignments({ ports: event.target.value })} />}
            </Field>
          </div>
          {settings.switchPort && <p className="field-hint full-width"><code>{settings.switchPort}</code> dành cho FortiLink.</p>}
          {strict && Boolean(design.ports.trim()) && <Field name="deployment.quarantineVlan" label="VLAN quarantine hiện có" issues={issues}
            hint="Đối chiếu tên interface trên FortiGate. Để trống nếu các cổng đã chọn không dùng quarantine-by-VLAN.">
            {(field) => <input {...field} value={settings.quarantineVlan ?? 'quarantine'} spellCheck={false} autoComplete="off"
              onChange={(event) => save({ ...settings, quarantineVlan: event.target.value, switchReviewed: undefined })} />}
          </Field>}
          {!strict && Boolean(design.vlans.trim() || design.ports.trim() || settings.switchId) && switchReview}
        </div>
        {strict && <>
          <TopologyObservation issues={issues} commands={[fortiLinkConnCommand]} label="Kết quả kết nối FortiSwitch"
            maxLength={fortiLinkObservationMaxLength} fieldName="deployment.observation" observed={online}
            readLabel="Đọc trạng thái FortiSwitch" nextInput={review} clear={() => {
              if (settings.observation || settings.linkReviewed) save({ ...settings, observation: undefined, switchReviewed: undefined, linkReviewed: undefined });
            }} read={(text) => {
              if (!settings.aggregate?.directApplied) return 'Đọc aggregate đã tắt Split và auto-authorize trước.';
              if (!selected) return 'Chọn model FortiSwitch và đối chiếu firmware ở phần trên.';
              const parsed = readFortiLinkDirectSwitch(text, { hostname: settings.aggregate.hostname, switchId: settings.switchId,
                switchVersion: selected.version, switchBuild: selected.build, expectedManagement: settings.aggregate });
              if (!parsed.observation) return parsed.error;
              save({ ...settings, switchId: parsed.observation.switchId, observation: parsed.observation,
                linkReviewed: undefined, switchReviewed: undefined });
            }}>
            {online && <><p className="field-hint" role="status">{settings.switchId} · Authorized/Up.</p>{switchReview}</>}
          </TopologyObservation>
          <div className="discovery-actions">{action('03-fortilink-vlans-ports.cli', 'Tải VLAN và cổng')}</div>
        </>}
      </fieldset>
    </>
  );
}

function TopologyObservation({ issues, commands, label, readLabel, maxLength, observed, read, clear, onEdit, children,
  nextInput, fieldName = 'deployment.observation', clearLabel = 'Xóa trạng thái đã đọc' }: {
  issues: Issues;
  commands?: readonly string[];
  label: string;
  readLabel: string;
  maxLength: number;
  observed: boolean;
  read: (value: string) => string | undefined;
  clear: () => void;
  onEdit?: () => void;
  children?: ReactNode;
  nextInput?: RefObject<HTMLElement | null>;
  fieldName?: string;
  clearLabel?: string;
}) {
  const [text, setText] = useState('');
  const [readError, setReadError] = useState('');
  const captureViaChat = useContext(AssistantObservationContext);
  const output = useRef<HTMLTextAreaElement>(null);
  const captureHandler = useRef({ read, invalidate: onEdit ?? clear });
  captureHandler.current = { read, invalidate: onEdit ?? clear };
  const focusReview = useRef(false);
  useLayoutEffect(() => {
    if (focusReview.current && observed) {
      (nextInput?.current ?? output.current)?.focus();
      focusReview.current = false;
    }
  }, [observed, nextInput, text]);
  const fieldIssues = readError ? [
    { path: fieldName, message: readError, severity: 'error', section: 'interfaces' } satisfies Issue,
  ] : issues;

  return (
    <>
      {commands && <ReadonlyCommands commands={commands} />}
      <form onSubmit={(event) => {
        event.preventDefault();
        if (!text.trim()) return;
        const error = read(text);
        if (error) {
          setReadError(error);
          output.current?.focus();
          return;
        }
        setReadError('');
        setText('');
        focusReview.current = true;
      }}>
        <Field name={fieldName} label={label} issues={fieldIssues}>
          {({ onPaste: _paste, onDrop: _drop, ...field }) => <textarea {...field} ref={output} value={text} rows={4} maxLength={maxLength + 1}
            className="cli-editor" spellCheck={false} autoComplete="off" onChange={(event) => {
              setText(event.target.value);
              setReadError('');
              (onEdit ?? clear)();
            }} />}
        </Field>
        <div className="discovery-actions">
          <button className="button secondary" type="submit" disabled={!text.trim()}>{readLabel}</button>
          {captureViaChat && <button className="button secondary" type="button" onClick={() => captureViaChat({
            label, maxLength,
            read: (transcript) => {
              if (!output.current?.isConnected) return 'Mục xác minh đã đổi. Chọn lại mục cần đọc trước khi dán.';
              const { read, invalidate } = captureHandler.current;
              const error = read(transcript);
              if (error) invalidate();
              setText('');
              setReadError(error ?? '');
              return error;
            },
          })}>Dán kết quả qua chat</button>}
          {observed && <button className="button secondary" type="button" onClick={() => {
            clear();
            output.current?.focus();
          }}>{clearLabel}</button>}
        </div>
      </form>
      {children}
    </>
  );
}

function FgcpSetupEvidence({ device, hardware, hostname, settings, issues, files, edit, consoleImport }: {
  device: DeviceCatalogEntry;
  hardware: FgcpHardware;
  hostname: string;
  settings: FgcpDesign & FgcpSetupState & Pick<FortiGateHaInput, 'heartbeat1' | 'heartbeat2'>;
  issues: Issues;
  files: ExportFile[];
  edit: (patch: Partial<FgcpSetupState>) => void;
  consoleImport?: FgcpConsoleAction;
}) {
  const [includeTables, setIncludeTables] = useState<boolean>();
  const primary = fgcpPrimary(settings, device, hostname);
  const captureTables = Boolean(consoleImport && (includeTables ?? consoleImport.hasDesign));
  const evidence = consoleImport?.evidence;
  const needsHelpers = Boolean(evidence && requiredFortiTables(evidence).includes('sessionHelpers'));
  const consoleCommands = captureTables ? fgcpConsoleCommands(device.hardwareRevision, needsHelpers) : fgcpReadCommands(device.hardwareRevision);
  const hasTables = evidenceMatchesPrimary(evidence, primary);
  const [first, second] = hardware.heartbeat;
  const data = fgcpHeartbeatDataPorts(hardware);
  const oobPort = settings.oobJoined ? undefined : fgcpOobPorts(device).find(({ name }) => name === settings.oob?.port)?.name;
  const verifyNodes = device.hardwareRevision || hardware.verifyLanHeartbeat || hardware.verifyDataHeartbeat || oobPort;
  const nodeCommands = fgcpHeartbeatPrepCommands(device, hardware.heartbeat, oobPort);
  const baselineFile = files.find(({ name }) => name === fgcpFortiLinkBaselineFile);
  return <fieldset className="network-row baseline-services stackwise-evidence">
    <legend>Xác minh cặp FortiGate</legend>
    {!primary && !settings.oobJoined && <>
      {(data.length > 0 || device.hardwareRevision || oobPort) && <details className="catalog switch-tool" open={verifyNodes ? true : undefined}>
        <summary>Đọc cấu hình từng node trước khi ghép</summary>
        <p className="field-hint">Chạy đủ nhóm lệnh từ cùng console rồi dán một lượt cho mỗi node, gồm dấu nhắc cuối. Wizard so refcnt với bảng LAN ngay khi đọc và hiện khối tháo đúng member trong Xem trước. {device.hardwareRevision
          ? `Đọc cả hai máy cùng ${device.hardwareRevision} để tải hướng dẫn ghép.`
          : hardware.verifyLanHeartbeat ? 'Đọc cả hai máy trước khi tải hướng dẫn ghép. Giữ lan1 cho mạng LAN.'
          : hardware.verifyDataHeartbeat ? 'Đọc cả hai máy để đối chiếu cổng dữ liệu dành cho heartbeat trước khi tải hướng dẫn ghép.'
          : !oobPort && 'Có thể bỏ qua phần đọc nếu đã kiểm tra qua console và chuẩn bị cổng sẵn.'}
          {oobPort && <> Wizard kiểm tra thêm cổng OOB <code>{oobPort}</code> và refcnt trên cả hai máy.</>}</p>
        <ReadonlyCommands commands={nodeCommands} />
        {(['a', 'b'] as const).map((side, index) => {
          const node = side.toUpperCase();
          const proof = settings.haNodePrep?.[side];
          return <div key={side} className="deployment-assignment" role="group" aria-label={`Chuẩn bị node ${node}`}>
            <TopologyObservation issues={issues} label={`Kết quả chuẩn bị node ${node}`}
              readLabel={`Đọc cấu hình node ${node}`} maxLength={fgcpHeartbeatPrepMaxLength} fieldName={`deployment.haNodePrep.${side}`}
              observed={Boolean(proof)} clearLabel={`Xóa cấu hình đã đọc của node ${node}`} clear={() => {
                if (settings.haPrepReviewed || proof) edit({ haNodePrep: { ...settings.haNodePrep, [side]: undefined },
                  haPrepReviewed: undefined, haObservation: undefined });
              }} read={(text) => {
                const result = readFgcpHeartbeatPrep(text, device, hardware.heartbeat, oobPort);
                if (!result.checked) return result.error;
                const other = settings.haNodePrep?.[index === 0 ? 'b' : 'a'];
                if (other?.serial === result.checked.serial) return 'Serial trùng thiết bị còn lại. Lấy kết quả từ console của node này.';
                edit({ haNodePrep: { ...settings.haNodePrep, [side]: result.checked }, haPrepReviewed: undefined, haObservation: undefined });
              }}>
              {proof && <p className="field-hint" role="status">Node {node} · {proof.serial}. {proof.lan.length
                ? proof.lan.map(({ name, remove }) => `Tháo ${remove.join(', ')} khỏi ${name}`).join('. ') + '.'
                : proof.heartbeatRefsChecked ? 'Refcnt cổng dữ liệu dành cho heartbeat bằng 0.' : 'Cổng heartbeat sẵn sàng theo cấu hình đã đọc.'}
                {proof.oobPort && <> Cổng OOB <code>{proof.oobPort}</code> đã đối chiếu, refcnt bằng 0.</>}</p>}
            </TopologyObservation>
          </div>;
        })}
      </details>}
      <DeploymentReview name="haPrepReviewed" checked={settings.haPrepReviewed === true} issues={issues}
        onChange={(checked) => edit({ haPrepReviewed: checked ? true : undefined })}>
        Hai máy mới cùng {device.model}{device.hardwareRevision && ` ${device.hardwareRevision}`}, FortiOS {device.version} build {device.build}, NAT/route và VDOM root. Có console và backup. Cáp heartbeat và dữ liệu đang rời.
        {data.length > 0 && <> Đã dành riêng <code>{data.join(', ')}</code> cho heartbeat và đối chiếu các tham chiếu. Sau khi tháo member, đọc lại để xác nhận refcnt bằng 0 trước khi cấu hình HA.</>}
        {oobPort && <> Cáp OOB đang rời. Đã đối chiếu mục 1 dùng để dành <code>{oobPort}</code> và IP trên từng máy.</>}
      </DeploymentReview>
    </>}
    <div className="discovery-actions">
      {files.filter(({ name }) => name === fgcpNodeFiles[0] || name === fgcpNodeFiles[1]).map((file) => <button key={file.name} type="button" className="button secondary"
        onClick={() => download(file.name, new Blob([file.text], { type: 'text/plain;charset=utf-8' }))}>
        {file.name === fgcpNodeFiles[0] ? 'Tải hướng dẫn node A' : 'Tải hướng dẫn node B'}
      </button>)}
    </div>
    <p className="field-hint">{!settings.oobJoined && <>Sau khi cấu hình từng node, nối <code>{first}↔{first}</code> và <code>{second}↔{second}</code>. </>}
      Đối chiếu model và build trên Secondary qua console riêng. {device.hardwareRevision && <>Khi cụm đã ghép sẵn, dùng <code>get hardware status</code> trên Secondary để xác nhận {device.hardwareRevision}. </>}
      Dán kết quả theo thứ tự từ Primary hiện tại.</p>
    {consoleImport && <div className="deployment-review">
      <label><input type="checkbox" checked={captureTables} onChange={(event) => setIncludeTables(event.target.checked)} />
        Kèm bảng cổng, LAN, DHCP và NTP từ cùng console Primary
      </label>
    </div>}
    {captureTables && <p className="field-hint">Sao chép cả nhóm lệnh. Dán kết quả từ dòng lệnh đầu tiên có hostname đến dấu nhắc cuối để xác minh HA và đọc bảng cấu hình trong một lần.</p>}
    <TopologyObservation issues={issues} commands={consoleCommands} label="Kết quả trạng thái FGCP" readLabel="Xác định Primary"
      maxLength={consoleImport ? fgcpConsoleMaxLength : fgcpObservationMaxLength} fieldName="deployment.haObservation" observed={Boolean(primary)} clearLabel="Xóa kết quả FGCP"
      clear={() => {
        if (settings.haObservation || settings.haPrepReviewed) edit({ haObservation: undefined, haPrepReviewed: undefined });
      }} read={(value) => {
        const target = { hostnameA: hostname, hostnameB: settings.peerHostname, model: device.model,
          version: device.version, build: device.build, hardwareRevision: device.hardwareRevision,
          groupId: settings.groupId, groupName: settings.groupName, sessionPickup: settings.sessionPickup,
          heartbeat1: settings.heartbeat1, heartbeat2: settings.heartbeat2 };
        const parsed: ReturnType<typeof readFgcpConsoleImport> = consoleImport
          ? readFgcpConsoleImport(value, target) : readFgcpObservation(value, target);
        if (!parsed.observation) return parsed.error;
        if ((settings.haNodePrep?.a && settings.haNodePrep.a.serial !== parsed.observation.serialA) ||
          (settings.haNodePrep?.b && settings.haNodePrep.b.serial !== parsed.observation.serialB)) {
          return 'Serial khác các máy đã đọc khi chuẩn bị. Kiểm tra thiết bị hoặc xóa kết quả chuẩn bị cũ.';
        }
        if (consoleImport && parsed.evidence) return consoleImport.apply(parsed.observation, parsed.evidence);
        edit({ haObservation: parsed.observation, oobJoined: true, haPrepReviewed: undefined });
      }}>
      {primary && <p className="field-hint" role="status"><strong>Primary {primary.name}</strong> · Hai member in-sync · {first}/{second} Up.</p>}
      {hasTables && <button type="button" className="text-button" onClick={() => openFortiDiscovery(true)}>Xem dữ liệu cổng và phương án dọn</button>}
    </TopologyObservation>
    {baselineFile && <div className="discovery-actions">
      <button type="button" className="button primary" onClick={() => download(baselineFile.name, new Blob([baselineFile.text], { type: 'text/plain;charset=utf-8' }))}>
        Tải baseline trên Primary
      </button>
    </div>}
  </fieldset>;
}

function FortiLinkSplitStep({ device, hostname, settings, design = settings, issues, files, feedback, save }: {
  device: DeviceCatalogEntry;
  hostname: string;
  settings: FortiLinkPairInput;
  design?: FortiLinkPairInput;
  issues: Issues;
  files: ExportFile[];
  feedback?: LiveSwitchFeedback;
  save: (input: FortiLinkPairInput) => void;
}) {
  const ha = isFgcpFortiLink(settings) ? settings : undefined;
  const standalone = !isFgcpFortiLink(settings) ? settings : undefined;
  const mclag = isMclagFortiLink(settings) ? settings : undefined;
  const haHardware = ha ? fgcpFortiLinkHardware(device) : undefined;
  const hardware = haHardware ?? standaloneFortiLinkHardware(device);
  const primary = ha && fgcpPrimary(ha, device, hostname);
  const aggregate = primary && ha?.aggregate?.primary === primary.side ? ha.aggregate : undefined;
  const switches = managedFortiSwitchOptions(device, fortiLinkPairMode(settings));
  const [firmware] = switches;
  const factoryHostname = device.model.replace(/^FG-/, 'FortiGate-');
  const prep = useRef<HTMLInputElement>(null);
  const review = useRef<HTMLInputElement>(null);
  const [requested, setRequested] = useState('');
  const observation = settings.observation;
  const members = hardware?.fortiLink ?? fortiLinkSplitMembers;
  const medium = hardware?.fortiLinkMedium ?? 'optical';
  const speed = medium === 'optical' ? 'SFP+ 10G' : 'RJ45 1G';
  const splitApplied = ha ? Boolean(aggregate?.splitApplied && aggregate.exactMembers) : standalone?.aggregateState === 'split';
  const mclagApplied = Boolean(mclag && (ha
    ? aggregate && 'mclagApplied' in aggregate && aggregate.mclagApplied && aggregate.exactMembers
    : standalone?.aggregateState === 'mclag'));
  const bootstrapReview = !observation && standalone && <DeploymentReview name="prepReviewed"
    checked={standalone.prepReviewed === true} issues={issues} inputRef={prep}
    onChange={(checked) => save({ ...standalone, prepReviewed: checked ? true : undefined })}>
    FortiGate standalone và FortiLink chưa quản lý switch. Có IPv4, Security Fabric, VLAN 4094, DHCP đủ hai IP và NTP trên FortiLink.
    Hai switch mới có auto-discovery. Có console, backup và cáp đang rời.
  </DeploymentReview>;
  const haBootstrapReview = ha && aggregate && !observation && <DeploymentReview name="prepReviewed"
    checked={ha.prepReviewed === true} issues={issues} inputRef={prep}
    onChange={(checked) => save({ ...ha, prepReviewed: checked ? true : undefined })}>
    Đã kiểm tra {members.join('/')} chỉ thuộc FortiLink hoặc là cổng vật lý trống, không còn DHCP client hay IP trên member. FortiLink chưa quản lý switch, DHCP đủ hai IP và NTP lắng nghe.
    {!aggregate.exactMembers && aggregate.members.length > 0 && ` Các member ${aggregate.members.join(', ')} sẽ được thay. Đã đối chiếu tham chiếu trên aggregate và các VLAN con.`}
    {' '}Có bản sao cấu hình. Cáp FortiLink, {mclag ? 'ICL' : 'ISL'} và data đang rời.
  </DeploymentReview>;

  function refreshHaLink(next: NonNullable<typeof ha>) {
    const cleared = { ...next, aggregate: undefined, prepReviewed: undefined, observation: undefined, reviewed: undefined };
    save(isMclagFortiLink(cleared) ? resetFortiLinkMclagChecks(cleared) : cleared);
  }

  function action(name: string, label: string, variant: 'primary' | 'secondary') {
    const file = files.find((entry) => entry.name === name);
    return file && <button type="button" className={`button ${variant}`} onClick={() => {
      download(name, new Blob([file.text], { type: 'text/plain;charset=utf-8' }));
      setRequested(name);
    }}>{label}</button>;
  }

  function editSwitch(side: 'a' | 'b', patch: Partial<FortiLinkSplitSwitch & { secondaryUplink: string; icl2: string }>) {
    const assigningPorts = Object.hasOwn(patch, 'ports');
    const next = { ...settings, [side]: { ...settings[side], ...patch },
      ...(assigningPorts ? {} : { prepReviewed: undefined, observation: undefined }), reviewed: undefined };
    save(isMclagFortiLink(next) && !assigningPorts ? resetFortiLinkMclagChecks(next) : next);
    setRequested('');
  }

  return <>
    <p className="step-description">{ha ? `FGCP Active/Passive · FortiLink ${mclag ? 'MCLAG' : 'Split'} ${speed} giữa cặp firewall và hai switch.`
      : mclag ? `FortiLink MCLAG ${speed}. Dùng Split để onboard hai switch rồi chuyển sang LACP trên cả hai uplink sau khi ICL sẵn sàng.`
        : 'Một uplink FortiLink chuyển tiếp. ISL nối hai switch để đường còn lại có thể tiếp quản khi uplink lỗi.'}</p>
    {ha && haHardware && <>
      <FgcpDesignFields settings={ha} hardware={haHardware} issues={issues} edit={(patch) => refreshHaLink({ ...ha, ...patch,
        haPrepReviewed: undefined, haObservation: undefined })} />
      <FgcpOobFields device={device} settings={ha} issues={issues} change={(oob) => refreshHaLink({ ...ha, oob,
        haPrepReviewed: undefined, haNodePrep: ha.oob?.port === oob?.port ? ha.haNodePrep : undefined })} />
      <FgcpSetupEvidence device={device} hardware={haHardware} hostname={hostname} settings={ha} issues={issues} files={files}
        edit={(patch) => refreshHaLink({ ...ha, ...patch })} />
    </>}
    <fieldset className="network-row baseline-services stackwise-evidence">
      <legend>Chọn switch và cổng đấu dây</legend>
      {firmware && <p className="field-hint">Cả hai switch dùng FortiSwitchOS {firmware.version} build {firmware.build}. Đối chiếu trên console bằng <code>get system status</code>.</p>}
      <div className="form-grid deployment-assignment">
        {(['a', 'b'] as const).map((side, index) => {
          const group = settings[side];
          const name = `Switch ${side.toUpperCase()}`;
          const target = switches.find(({ model }) => model === group.model);
          const transportPorts = target ? fortilinkSwitchPorts(target, medium) : [];
          const secondaryUplink = ha?.[side].secondaryUplink;
          const secondIcl = mclag?.[side].icl2;
          return <div className="full-width form-grid deployment-assignment" key={side} role="group" aria-label={name}>
            {(!mclag || side === 'a') && <Field name={`deployment.${side}.model`} label={mclag ? 'Model của cặp FortiSwitch' : `Model ${name}`} issues={issues}>
              {(field) => <select {...field} value={target?.model ?? ''} onChange={(event) => {
                const next = switches.find(({ model }) => model === event.target.value);
                const [uplink, second, third, fourth] = next ? fortilinkSwitchPorts(next, medium) : [];
                if (mclag) {
                  const pair = { model: next?.model ?? '', uplink: uplink?.name ?? '', isl: (ha ? third : second)?.name ?? '',
                    icl2: (ha ? fourth : third)?.name ?? '', serial: '' };
                  const cleared = { prepReviewed: undefined, observation: undefined };
                  if (isFgcpFortiLink(mclag)) {
                    const member = { ...pair, secondaryUplink: second?.name ?? '' };
                    save(resetFortiLinkMclagChecks({ ...mclag, ...cleared, a: { ...mclag.a, ...member }, b: { ...mclag.b, ...member } }));
                  } else {
                    save(resetFortiLinkMclagChecks({ ...mclag, ...cleared, a: { ...mclag.a, ...pair }, b: { ...mclag.b, ...pair } }));
                  }
                  return;
                }
                editSwitch(side, { model: next?.model ?? '', uplink: uplink?.name ?? '', isl: (ha ? third : second)?.name ?? '',
                  ...(ha ? { secondaryUplink: second?.name ?? '' } : {}) });
              }}>
                <option value="">Chọn model</option>
                {switches.map(({ model }) => <option value={model} key={model}>{model}</option>)}
              </select>}
            </Field>}
            <Field name={`deployment.${side}.serial`} label={`Serial ${name}`} issues={issues}>
              {(field) => <input {...field} value={group.serial} autoComplete="off" spellCheck={false}
                onChange={(event) => editSwitch(side, { serial: event.target.value.trim().toUpperCase() })} />}
            </Field>
            <DeploymentPortField name={`${side}.uplink`} label={`${name} nối FortiGate ${ha ? 'A · ' : ''}${members[index]}`} value={group.uplink}
              ports={transportPorts.filter(({ name }) => name !== group.isl && name !== secondaryUplink && name !== secondIcl)} issues={issues} empty="Chọn cổng"
              onChange={(uplink) => editSwitch(side, { uplink })} />
            {ha && <DeploymentPortField name={`${side}.secondaryUplink`} label={`${name} nối FortiGate B · ${members[index]}`} value={secondaryUplink ?? ''}
              ports={transportPorts.filter(({ name }) => name !== group.uplink && name !== group.isl && name !== secondIcl)} issues={issues} empty="Chọn cổng"
              onChange={(secondaryUplink) => editSwitch(side, { secondaryUplink })} />}
            <DeploymentPortField name={`${side}.isl`} label={`Cổng ${mclag ? 'ICL-1' : 'ISL'} trên ${name}`} value={group.isl}
              ports={transportPorts.filter(({ name }) => name !== group.uplink && name !== secondaryUplink && name !== secondIcl)} issues={issues} empty="Chọn cổng"
              onChange={(isl) => editSwitch(side, { isl })} />
            {mclag && <DeploymentPortField name={`${side}.icl2`} label={`Cổng ICL-2 trên ${name}`} value={secondIcl ?? ''}
              ports={transportPorts.filter(({ name }) => name !== group.uplink && name !== group.isl && name !== secondaryUplink)} issues={issues} empty="Chọn cổng"
              onChange={(icl2) => editSwitch(side, { icl2 })} />}
          </div>;
        })}
      </div>
      {ha ? <ul className="fortilink-wiring">
        <li>Heartbeat giữa FortiGate A/B{haHardware?.heartbeat.map((port, index) =>
          <span key={port}>{index === 0 ? ' · ' : ' và '}<code>{port} ↔ {port}</code></span>)}</li>
        {(['a', 'b'] as const).map((side, index) => <li key={side}>
          Đến Switch {side.toUpperCase()} · FortiGate A <code>{members[index]} ↔ {ha[side].uplink || '…'}</code> và FortiGate B <code>{members[index]} ↔ {ha[side].secondaryUplink || '…'}</code>
        </li>)}
        <li><code>Switch A {ha.a.isl || 'TBD'} ↔ Switch B {ha.b.isl || 'TBD'}</code> · {mclag ? 'ICL-1' : 'ISL'}</li>
        {mclag && <li><code>Switch A {mclag.a.icl2 || 'TBD'} ↔ Switch B {mclag.b.icl2 || 'TBD'}</code> · ICL-2</li>}
      </ul> : <ol className="fortilink-wiring">
        <li><code>FortiGate {members[0]}</code> ↔ <code>Switch A {settings.a.uplink || 'TBD'}</code>{mclag && ' · FL-A'}</li>
        <li><code>Switch A {settings.a.isl || 'TBD'}</code> ↔ <code>Switch B {settings.b.isl || 'TBD'}</code> · {mclag ? 'ICL-1' : 'ISL'}</li>
        {mclag && <li><code>Switch A {mclag.a.icl2 || 'TBD'}</code> ↔ <code>Switch B {mclag.b.icl2 || 'TBD'}</code> · ICL-2</li>}
        <li><code>FortiGate {members[1]}</code> ↔ <code>Switch B {settings.b.uplink || 'TBD'}</code>{mclag && ' · FL-B'}</li>
      </ol>}
      <div className="discovery-actions">{action('review-checklist.md', 'Tải sơ đồ và checklist', 'secondary')}</div>
    </fieldset>
    {ha && <fieldset className="network-row baseline-services stackwise-evidence">
      <legend>Đối chiếu aggregate trên Primary</legend>
      {primary ? <>
        <p className="field-hint">Thao tác trên <strong>{primary.name}</strong>. Khi thiếu <code>fortilink</code>, bật Switch Controller rồi đọc lại. Nếu chưa có IPv4 và DHCP quản lý, tạo hoặc chỉnh aggregate từ màn hình FortiLink Interface trước khi tiếp tục.</p>
        {action(fgcpFortiLinkEnableFile, 'Tải lệnh bật Switch Controller', 'secondary')}
        <TopologyObservation issues={issues} commands={[fortiLinkAggregateCommand]} label="Cấu hình aggregate từ Primary" readLabel="Đọc aggregate trên Primary"
          fieldName="deployment.aggregate" maxLength={fortiLinkObservationMaxLength} observed={Boolean(aggregate)} nextInput={observation ? review : prep}
          clearLabel="Xóa aggregate đã đọc" clear={() => {
            if (ha.aggregate || ha.prepReviewed || ha.observation) refreshHaLink(ha);
          }} read={(value) => {
            const parsed = readFgcpFortiLinkAggregate(value, primary.name, device, mclag ? 'mclag' : undefined);
            if (!parsed.verified) return parsed.error;
            const { exactMembers, splitApplied, splitEnabled, mclagApplied, ipv4, mask, members } = parsed;
            const next = { ...ha, aggregate: { primary: primary.side, exactMembers, splitApplied, ipv4, mask, members,
              ...(splitEnabled ? { splitEnabled } : {}), ...(mclagApplied ? { mclagApplied } : {}) },
              prepReviewed: undefined, observation: undefined, reviewed: undefined };
            save(isMclagFortiLink(next) ? resetFortiLinkMclagChecks(next) : next);
          }}>
          {aggregate && <p className="field-hint" role="status"><code>{aggregate.ipv4}</code> · Member {aggregate.members.join(', ') || 'chưa gán'}.
            {' '}{mclagApplied ? 'Split đã tắt, LACP Secondary đã bật. Tiếp tục đọc hai switch.'
              : splitApplied ? 'FortiLink Split đã khớp cấu hình.'
                : mclag ? 'Aggregate chưa khớp profile Split hoặc MCLAG. Đối chiếu LACP và trạng thái Split trên Primary.'
                : aggregate.exactMembers ? 'Tiếp tục cấu hình Split.' : `Tệp Split sẽ gán ${members.join('/')} sau khi đối chiếu cổng.`}
          </p>}
          {!mclagApplied && haBootstrapReview}
        </TopologyObservation>
        {hardware && 'uplinkCheck' in hardware && hardware.uplinkCheck && <p className="field-hint">{hardware.uplinkCheck}</p>}
        <details className="catalog switch-tool"><summary>Lệnh đối chiếu cổng và dịch vụ quản lý</summary>
          <ReadonlyCommands commands={fgcpFortiLinkControllerChecks(members)} />
        </details>
        <div className="discovery-actions">{action(fgcpFortiLinkControllerFile, 'Tải cấu hình FortiLink trên Primary', 'primary')}</div>
        {splitApplied && !observation && ha.prepReviewed === true && <p className="field-hint">Nối {members[0]} của Primary đến switch A, authorize A rồi nối {mclag ? 'ICL-1' : 'ISL'} để authorize B.
          {mclag ? ' Giữ ICL-2 và ba uplink còn lại rời.' : ` Xác nhận hai switch online, đúng ISL và ${members[0]} đang chuyển tiếp trước khi nối ba uplink còn lại.`}</p>}
        {splitApplied && !observation && ha.prepReviewed !== true && <p className="field-hint">Nếu hai switch đã được authorize, chuyển đến phần đọc trạng thái hai FortiSwitch bên dưới.</p>}
      </> : <p className="field-hint">Xác định Primary và trạng thái in-sync ở phần cặp FortiGate trước.</p>}
    </fieldset>}
    {standalone && <fieldset className="network-row baseline-services stackwise-evidence">
      <legend>Đối chiếu aggregate trên FortiGate</legend>
      <p className="field-hint">Ở bước chuẩn bị, đọc aggregate khi cáp còn rời. Bật Switch Controller tại System → Feature Visibility nếu menu chưa hiện.
        Kiểm tra địa chỉ và member tại WiFi &amp; Switch Controller → FortiLink Interface. {mclag
        ? `Sau khi nạp bootstrap, nối ${members[0]} đến A rồi nối ICL-1 để authorize B. Giữ ICL-2 và ${members[1]} rời.`
        : `Sau khi nạp controller, đọc lại để xác nhận Split. Chỉ nối ${members[1]} sau khi ${members[0]} chuyển tiếp và cả hai switch online qua đúng ISL.`}</p>
      {hardware && 'uplinkCheck' in hardware && hardware.uplinkCheck && <p className="field-hint">{hardware.uplinkCheck}</p>}
      <TopologyObservation issues={issues} commands={[fortiLinkAggregateCommand]} label="Kết quả cấu hình aggregate fortilink"
        readLabel="Đối chiếu aggregate" fieldName="deployment.aggregateState" observed={Boolean(standalone.aggregateState)}
        maxLength={fortiLinkObservationMaxLength} nextInput={observation ? review : prep} clearLabel="Xóa kết quả aggregate" clear={() => {
          if (standalone.aggregateState || standalone.prepReviewed || standalone.reviewed) {
            const cleared = { ...standalone, aggregateState: undefined, management: undefined, prepReviewed: undefined, observation: undefined, reviewed: undefined };
            save(cleared.kind === 'fortilink-mclag' ? resetFortiLinkMclagChecks(cleared) : cleared);
          }
        }} read={(value) => {
          const parsed = readFortiLinkSplitAggregate(value, hostname, factoryHostname, device.version === '7.6.8' ? members : undefined);
          if (parsed.error) return parsed.error;
          const update = { management: parsed.management, prepReviewed: undefined, observation: undefined, reviewed: undefined };
          const state = parsed.splitApplied ? 'split' : 'existing';
          if (standalone.kind === 'fortilink-mclag') save(resetFortiLinkMclagChecks({ ...standalone, ...update, aggregateState: parsed.mclagApplied ? 'mclag' : state }));
          else if (standalone.kind === 'fortilink-split') save({ ...standalone, ...update, aggregateState: state });
        }}>
        {standalone.aggregateState && <>
          <p className="field-hint" role="status">Aggregate <code>fortilink</code> có hai member {members.join(', ')}. {splitApplied
            ? 'Split, LACP và chế độ phát hiện khớp với tệp controller.'
            : mclagApplied ? 'Split đã tắt. Tiếp tục kiểm tra ICL và hai uplink.' : 'Cần đọc lại sau khi nạp tệp controller.'}</p>
          {bootstrapReview && (mclagApplied
            ? <details className="catalog" open={standalone.prepReviewed || undefined}>
              <summary>Chuẩn bị Split trên thiết bị đang cô lập</summary>
              {bootstrapReview}
            </details>
            : bootstrapReview)}
        </>}
      </TopologyObservation>
      <div className="discovery-actions">
        {action('01-fgt-baseline.cli', 'Tải baseline FortiGate', 'secondary')}
        {action(mclag ? fortiLinkMclagPrepFile : fortiLinkSplitControllerFile, mclag ? 'Tải cấu hình bootstrap' : 'Tải cấu hình controller', 'primary')}
      </div>
    </fieldset>}
    <fieldset className="network-row baseline-services stackwise-evidence">
      <legend>VLAN và dải cổng theo switch</legend>
      <FortiLinkNetworkPlanner device={device} settings={settings} feedback={feedback} />
      <Field name="deployment.vlans" label={mclag ? 'VLAN chung trên FortiLink MCLAG' : 'VLAN chung trên FortiLink Split'} issues={issues}
        hint="Mỗi dòng ID,TÊN, ví dụ 20,USERS. Khai báo một lần cho cả hai switch.">
        {({ onPaste: _paste, onDrop: _drop, ...field }) => <textarea {...field} value={settings.vlans} rows={3}
          className="cli-editor" spellCheck={false} onChange={(event) => save({ ...settings, vlans: event.target.value, reviewed: undefined })} />}
      </Field>
      {(['a', 'b'] as const).map((side) => {
        const group = settings[side];
        const name = `Switch ${side.toUpperCase()}`;
        const target = switches.find(({ model }) => model === group.model);
        return <div className="deployment-assignment" key={side} role="group" aria-label={`Cổng ${name}`}>
          {target && <p className="field-hint"><strong>{target.model}</strong> · {[group.uplink, ha?.[side].secondaryUplink].filter(Boolean).join(', ')} FortiLink · {mclag
            ? `${group.isl}, ${mclag[side].icl2} ICL` : `${group.isl} ISL`}</p>}
          <Field name={`deployment.${side}.ports`} label={`Dải access/trunk ${name}`} issues={issues}
            hint={`Ví dụ 1-12,access,20 hoặc lacp,server01,active,13+14,trunk,20+30,30.${mclag ? ' Dùng mclag ở cả hai switch cho một nhóm qua A và B.' : ''}`}>
            {({ onPaste: _paste, onDrop: _drop, ...field }) => <textarea {...field} value={group.ports} rows={3} className="cli-editor"
              spellCheck={false} onChange={(event) => editSwitch(side, { ports: event.target.value })} />}
          </Field>
        </div>;
      })}
      {(design.a.ports.trim() || design.b.ports.trim()) && <Field name="deployment.quarantineVlan" label="VLAN quarantine hiện có"
        issues={issues} hint="Giữ interface quarantine thấy trong cấu hình cổng trên FortiGate. Để trống nếu các cổng đã chọn không có quarantine-by-VLAN.">
        {(field) => <input {...field} value={settings.quarantineVlan} spellCheck={false} autoComplete="off"
          onChange={(event) => save({ ...settings, quarantineVlan: event.target.value, reviewed: undefined })} />}
      </Field>}
    </fieldset>
    <fieldset className="network-row baseline-services stackwise-evidence">
      <legend>Hai switch đã được authorize</legend>
      <p className="field-hint">{mclag && ha
        ? 'Dùng console Primary hiện tại. Trong giai đoạn Split, chỉ đấu uplink từ Primary đến A và ICL-1 để authorize B. Sau failover, đọc lại HA, aggregate và trạng thái hai switch trên Primary mới.'
        : ha ? 'Sau khi thử đường dự phòng, đọc lại HA và aggregate trên Primary hiện tại rồi dán kết quả lệnh kèm prompt của Primary.'
        : mclag ? 'Dán trạng thái hai switch khi đã authorize. Trong giai đoạn Split, B được quản lý qua ICL-1 và uplink FL-B vẫn rời.'
          : 'Sau khi đấu đủ ba dây, đọc kết quả từ FortiGate. Nhập hai serial ở phần trên theo đúng vị trí A/B.'}</p>
      <TopologyObservation issues={issues} commands={[fortiLinkConnCommand]} label="Kết quả kết nối hai FortiSwitch"
        readLabel="Đọc trạng thái hai FortiSwitch" observed={Boolean(observation)} maxLength={fortiLinkObservationMaxLength}
        nextInput={review} clear={() => {
          if (settings.observation || settings.prepReviewed) {
            const cleared = { ...settings, observation: undefined, reviewed: undefined, prepReviewed: undefined };
            save(isMclagFortiLink(cleared) ? resetFortiLinkMclagChecks(cleared) : cleared);
          }
        }} read={(value) => {
          if (ha && (!primary || !aggregate || (!splitApplied && !mclagApplied))) return mclag
            ? 'Đọc trạng thái FGCP và cấu hình aggregate FortiLink hợp lệ trên Primary trước.'
            : 'Đọc trạng thái FGCP và aggregate đã bật Split trên Primary trước.';
          if (standalone && device.version === '7.6.8' && ((!splitApplied && !mclagApplied) || !standalone.management)) {
            return mclag ? 'Đọc lại trạng thái aggregate FortiLink trước.' : 'Đọc lại cấu hình aggregate đã bật Split trước.';
          }
          const target = { switchIdA: settings.a.serial, switchIdB: settings.b.serial, switchVersion: firmware.version, switchBuild: firmware.build };
          const parsed = ha && primary && aggregate ? readFortiLinkPair(value, { ...target, hostname: primary.name, haPrimary: true, expectedManagement: aggregate,
            ...(mclag ? { requireClosingPrompt: true } : {}) })
            : readFortiLinkPair(value, { ...target, hostname: standalone?.management?.hostname ?? hostname,
              factoryHostname: standalone?.management ? undefined : factoryHostname, expectedManagement: standalone?.management });
          if (!parsed.observation) return parsed.error;
          if (ha && primary) {
            const next = { ...ha, observation: { ...parsed.observation, primary: primary.side }, prepReviewed: undefined, reviewed: undefined };
            save(isMclagFortiLink(next) ? resetFortiLinkMclagChecks(next) : next);
          } else if (standalone) {
            const next = { ...standalone, observation: parsed.observation, prepReviewed: undefined, reviewed: undefined };
            save(isMclagFortiLink(next) ? resetFortiLinkMclagChecks(next) : next);
          }
        }}>
        {observation && <p className="field-hint" role="status">A · {observation.switchIdA} và B · {observation.switchIdB} đều Authorized/Up.</p>}
        <details className="catalog switch-tool">
          <summary>Lệnh kiểm tra uplink, ISL và đồng bộ</summary>
          <ReadonlyCommands commands={fortiLinkSplitCheckCommands} />
        </details>
        {!mclag && observation && splitApplied && <DeploymentReview name="reviewed" checked={settings.reviewed === true} issues={issues} inputRef={review}
          onChange={(checked) => save({ ...settings, reviewed: checked ? true : undefined })}>
          Đã đối chiếu model {settings.a.model} (A) và {settings.b.model} (B) theo serial. ISL đúng cổng, đã thử uplink dự phòng và hai switch đồng bộ.
          {ha && ` Đã thử failover FortiGate, hai node in-sync và ${primary?.name} đang là Primary.`}
          {' '}Đã rà VLAN mới, cổng static ngoài trunk quản trị và LAG, cùng VLAN quarantine trên các cổng sẽ gán.
          {[design.a.ports, design.b.ports].some((ports) => /^\s*lacp,/m.test(ports)) && ' Đã đối chiếu tên nhóm LACP còn trống, dung lượng trunk, member và tốc độ liên kết.'}
          {ha && !settings.quarantineVlan && ' Các cổng đã chọn không dùng quarantine-by-VLAN.'} Cáp dữ liệu đang rời.
        </DeploymentReview>}
      </TopologyObservation>
      {!mclag && <div className="discovery-actions">{action(ha ? fgcpFortiLinkNetworkFile : fortiLinkSplitNetworkFile, 'Tải VLAN và cổng hai switch', 'primary')}</div>}
    </fieldset>
    {mclag && ((mclag.kind === 'fgcp-fortilink-mclag' && primary && aggregate && mclag.observation?.primary === primary.side) ||
      (mclag.kind === 'fortilink-mclag' && mclag.management && observation)) &&
      <FortiLinkMclagEvidence settings={mclag} issues={issues} members={members} activeConfig={mclagApplied} primary={primary || undefined}
        hasDataLags={[design.a.ports, design.b.ports].some((ports) => /^\s*(?:lacp|mclag),/m.test(ports))}
      save={save} actions={{
        icl: action(ha ? fgcpFortiLinkMclagIclFile : fortiLinkMclagIclFile, 'Tải cấu hình cổng ICL', 'secondary'),
        activate: action(ha ? fgcpFortiLinkMclagActivateFile : fortiLinkMclagActivateFile, 'Tải lệnh tắt Split', 'primary'),
        network: action(ha ? fgcpFortiLinkMclagNetworkFile : fortiLinkMclagNetworkFile, 'Tải VLAN và cổng hai switch', 'primary'),
      }} />}
    {requested && <p className="field-hint" role="status">Đã yêu cầu tải {requested}.</p>}
  </>;
}

function FortiLinkMclagEvidence({ settings, issues, members, activeConfig, primary, save, actions, hasDataLags }: {
  settings: MclagFortiLinkPair;
  issues: Issues;
  members: readonly [string, string];
  activeConfig: boolean;
  primary?: { name: string; serial: string };
  save: (settings: MclagFortiLinkPair) => void;
  actions: { icl: ReactNode; activate: ReactNode; network: ReactNode };
  hasDataLags: boolean;
}) {
  const hostname = settings.kind === 'fortilink-mclag' ? settings.management?.hostname ?? '' : primary?.name ?? '';
  const consoleTarget = { hostname, ...(primary ? { haPrimary: true as const } : {}) };
  const target = {
    ...consoleTarget,
    a: { serial: settings.a.serial, ports: [settings.a.isl, settings.a.icl2] as const },
    b: { serial: settings.b.serial, ports: [settings.b.isl, settings.b.icl2] as const },
  };
  const clearIcl = () => {
    if (settings.iclVerified) save(resetFortiLinkMclagChecks(settings));
  };
  const clearConsistency = () => {
    if (settings.iclConsistencyVerified) save({ ...settings, iclConsistencyVerified: undefined, iclReviewed: undefined,
      lagVerified: undefined, reviewed: undefined });
  };
  const clearLag = () => {
    if (settings.lagVerified) save({ ...settings, lagVerified: undefined, reviewed: undefined });
  };
  return <fieldset className="network-row baseline-services stackwise-evidence">
    <legend>Kiểm tra ICL và hai uplink</legend>
    {!activeConfig && <p className="field-hint">Sau khi authorize cả hai switch, giữ {primary ? 'ba uplink còn lại' : 'FL-B'} và ICL-2 rời rồi nạp cấu hình ICL.
      Xác nhận ICL-1 chuyển tiếp rồi nối ICL-2. Dán hai lệnh bên dưới từ console <strong>{hostname}</strong>.</p>}
    {actions.icl && <div className="discovery-actions">{actions.icl}</div>}
    <TopologyObservation issues={issues} commands={[fortiLinkMclagIclCommand]} label="Trạng thái ICL hai switch"
      readLabel="Đọc ICL" fieldName="deployment.iclVerified" maxLength={fortiLinkObservationMaxLength}
      observed={settings.iclVerified === true} clear={clearIcl} read={(value) => {
        const parsed = readFortiLinkMclagIcl(value, target);
        if (parsed.error) return parsed.error;
        const next = { ...resetFortiLinkMclagChecks(settings), iclVerified: true as const };
        save(next.kind === 'fgcp-fortilink-mclag' ? { ...next, mclagPrimarySerial: primary?.serial } : next);
      }}>
      {settings.iclVerified && <p className="field-hint" role="status">Đúng hai serial đối tác, các cổng ICL và trạng thái trao đổi keepalive.</p>}
    </TopologyObservation>
    {settings.iclVerified && <TopologyObservation issues={issues} commands={[fortiLinkMclagConsistencyCommand]}
      label="Kết quả consistency của hai switch" readLabel="Đọc consistency"
      fieldName="deployment.iclConsistencyVerified" maxLength={fortiLinkObservationMaxLength}
      observed={settings.iclConsistencyVerified === true} clear={clearConsistency} read={(value) => {
        const parsed = readFortiLinkMclagConsistency(value, target);
        if (parsed.error) return parsed.error;
        save({ ...settings, iclConsistencyVerified: true, iclReviewed: undefined, lagVerified: undefined, reviewed: undefined });
      }}>
      {settings.iclConsistencyVerified && <DeploymentReview name="iclReviewed" issues={issues} checked={settings.iclReviewed === true}
        onChange={(checked) => save({ ...settings, iclReviewed: checked ? true : undefined, lagVerified: undefined, reviewed: undefined })}>
        Đã kiểm tra ICL <code>up(2/2)</code> trên cả hai console FortiSwitch bằng <code>diagnose switch trunk summary</code>.
        Hai đầu đúng sơ đồ, chuyển tiếp và đã bật STP trên ICL cùng <code>mclag-stp-aware</code> trên mỗi switch.
        Cả hai switch đúng SKU theo <code>get system status</code>.
        {!activeConfig && (primary ? ' Chỉ đang đấu uplink từ Primary đến A. Ba uplink còn lại và cáp dữ liệu đang rời.'
          : ` FL-B (${members[1]}) và cáp dữ liệu đang rời.`)}
      </DeploymentReview>}
    </TopologyObservation>}
    {actions.activate && <div className="discovery-actions">{actions.activate}</div>}
    {!activeConfig && settings.iclReviewed && <p className="field-hint">{primary
      ? `Sau khi tắt Split trên ${primary.name}, nối uplink từ Primary đến B rồi hai uplink của Secondary. Đọc lại trạng thái sau khi thử chuyển Primary.`
      : 'Nạp lệnh tắt Split khi FL-B còn rời. Nối FL-B sau khi tắt Split rồi đọc lại aggregate và các bảng trạng thái.'}</p>}
    {activeConfig && settings.iclReviewed && <TopologyObservation issues={issues} commands={[fortiLinkMclagLagCommand]}
      label="Trạng thái LACP hai uplink FortiLink" readLabel="Đọc LACP"
      fieldName="deployment.lagVerified" maxLength={fortiLinkObservationMaxLength}
      observed={settings.lagVerified === true} clear={clearLag} read={(value) => {
        const parsed = readFortiLinkMclagLag(value, { ...consoleTarget, members });
        if (parsed.error) return parsed.error;
        save({ ...settings, lagVerified: true, reviewed: undefined });
      }}>
      {settings.lagVerified && <DeploymentReview name="reviewed" issues={issues} checked={settings.reviewed === true}
        onChange={(checked) => save({ ...settings, reviewed: checked ? true : undefined })}>
        Đã kiểm tra đúng các nhánh FortiLink, thử từng uplink và xác nhận cả hai FortiSwitch đồng bộ.
        {primary && ` Đã thử chuyển Primary, xác nhận cả hai FortiGate in-sync và ${primary.name} đang là Primary theo lần đọc mới nhất.`}
        Đã rà cổng dữ liệu ở chế độ static, VLAN hiện có và quarantine. Cáp dữ liệu đang rời.
        {hasDataLags && ' Đã đối chiếu tên nhóm LACP/MCLAG còn trống, dung lượng trunk, member và tốc độ liên kết.'}
      </DeploymentReview>}
    </TopologyObservation>}
    {actions.network && <div className="discovery-actions">{actions.network}</div>}
  </fieldset>;
}

function StackwiseEvidence({ device, hostname, settings, issues, files, save, uplinks }: {
  device: DeviceCatalogEntry;
  hostname: string;
  settings: StackwiseInput;
  issues: Issues;
  files: ExportFile[];
  save: (input: DeploymentInput) => void;
  uplinks: ReturnType<typeof requiredCatalystUplinks>;
}) {
  const review = useRef<HTMLInputElement>(null);
  const observation = settings.observation;
  const profile = stackwiseProfile(device)!;
  const checklist = files.find(({ name }) => name === 'review-checklist.md');
  const includeInventory = uplinks.length > 0;
  const commands = includeInventory ? [...stackwiseDeploymentCommands, catalystInventoryCommand] : stackwiseDeploymentCommands;
  return (
    <fieldset className="network-row baseline-services stackwise-evidence">
      <legend>Xác minh hai member StackWise</legend>
      <p className="field-hint">StackWise-{profile.ringGbps} · {profile.kit && `${profile.kit} mỗi switch · `}Hai cáp {profile.cable}. Dán nhóm lệnh theo thứ tự từ cùng console sau khi ghép vòng.</p>
      {checklist && <div className="discovery-actions">
        <button type="button" className="button secondary" onClick={() => download(checklist.name, new Blob([checklist.text], { type: 'text/plain;charset=utf-8' }))}>
          Tải sơ đồ và checklist StackWise
        </button>
      </div>}
      <TopologyObservation key={String(includeInventory)} issues={issues} commands={commands} label="Kết quả xác minh StackWise"
        readLabel="Đọc trạng thái stack" maxLength={stackwiseDeploymentObservationMaxLength + (includeInventory ? catalystInventoryLength : 0)}
        observed={Boolean(observation)} nextInput={review}
        clear={() => {
          if (observation) save({ ...settings, observation: undefined, reviewed: undefined });
        }}
        read={(text) => {
          const result = readStackwiseDeploymentObservation(text, { model: device.model, version: device.version, ringGbps: profile.ringGbps, hostname }, includeInventory);
          if ('error' in result) return result.error;
          save({ ...settings, observation: result, reviewed: undefined });
        }}>
        {observation && <>
          <p role="status" className="field-hint">Member <strong>{observation.activeMember}</strong> Active · member <strong>{observation.standbyMember}</strong> Standby · Full {profile.ringGbps}G · SSO STANDBY HOT.</p>
          {includeInventory && uplinks.every(({ member, pid }) => observation.uplinkModules?.[member] === pid) &&
            <p role="status" className="field-hint">PID đã khớp {uplinks.map(({ member, pid }) => `member ${member} · ${pid}`).join(', ')}.</p>}
          <DeploymentReview name="reviewed" issues={issues} checked={settings.reviewed === true} inputRef={review}
            onChange={(checked) => save({ ...settings, reviewed: checked ? true : undefined })}>
            Đã đối chiếu serial, cấp license của từng member và cổng dự kiến còn trống. Đã có console và bản sao lưu. Cáp dữ liệu đang rời.
            {catalystNativeReviewKey(uplinks) && ' Các cổng QSFP trong thiết kế đang ở chế độ nguyên cổng.'}
          </DeploymentReview>
        </>}
      </TopologyObservation>
    </fieldset>
  );
}

function StackwiseVirtualSetup({ device, settings, issues, files, save }: {
  device: DeviceCatalogEntry;
  settings: StackwiseVirtualInput;
  issues: Issues;
  files: ExportFile[];
  save: (input: StackwiseVirtualInput) => void;
}) {
  const ports = svlStandalonePorts(device);
  const dadPorts = svlStandalonePorts(device, 'dad');
  const wiring = svlWiring(device, settings);
  const c9500x = stackwiseVirtualProfile(device)?.nextGeneration;
  const prep = settings.preparation;
  const prepared = prep?.a && prep.b && !svlPreparationError(device, settings);
  const joined = Boolean(settings.joinedSerials ?? settings.observation);

  function updateWiring(patch: Partial<StackwiseVirtualInput>) {
    save({ ...settings, ...patch, prepReviewed: undefined, observation: undefined, reviewed: undefined, networkReviewed: undefined });
  }

  return <fieldset className="network-row baseline-services stackwise-evidence">
    <legend>Thiết kế StackWise Virtual</legend>
    <Field name="deployment.domainId" label="Domain ID" issues={issues} hint="Nhập ID từ 1–255, duy nhất cho cặp trong mạng.">
      {(field) => <input {...field} inputMode="numeric" autoComplete="off" value={settings.domainId}
        onChange={(event) => updateWiring({ domainId: event.target.value })} />}
    </Field>
    <div className="catalog-table svl-wiring" tabIndex={0} role="region" aria-label="Sơ đồ đấu dây SVL và DAD">
      <table>
        <thead><tr><th scope="col">Đường nối</th><th scope="col">A · Member 1</th><th scope="col">B · Member 2</th></tr></thead>
        <tbody>{wiring.map((link) => <tr key={link.label}>
          <th scope="row">{link.label}</th><td><code>{link.a || '—'}</code></td><td><code>{svlMemberPort(link.b, 2) || '—'}</code></td>
        </tr>)}</tbody>
      </table>
    </div>
    <p className="field-hint">Đấu trực tiếp theo bảng. Hai dây SVL chạy cùng tốc độ. Fast Hello DAD dùng một dây riêng. Chassis B dùng tên cổng <code>1/0/…</code> cho đến khi đổi member và khởi động lại.</p>
    {c9500x && <p className="field-hint">Sơ đồ gợi ý dùng {c9500x.presetSvl} cho SVL và {c9500x.presetDad} cho DAD. Khi đổi SVL, chọn cùng loại cổng native cho hai đường.</p>}
    <details className="catalog switch-tool baseline-services">
      <summary>{joined ? 'Chỉnh sơ đồ theo cặp đang xác minh' : 'Chỉnh cổng và priority'}</summary>
      {wiring.map(({ label, fieldA, fieldB, a }) => <div className="form-grid" key={fieldA}>
        <DeploymentPortField name={fieldA} label={`${label} trên A`} value={a} ports={fieldA === 'dadA' ? dadPorts : ports} issues={issues}
          empty="Chọn cổng" onChange={(value) => updateWiring({ [fieldA]: value })} />
        <DeploymentPortField name={fieldB} label={`${label} trên B`} value={settings[fieldB] ?? ''} ports={fieldB === 'dadB' ? dadPorts : ports} issues={issues}
          empty={`Cùng số cổng với A (${svlMemberPort(a, 2) || 'chưa chọn'})`} labelPort={(name) => svlMemberPort(name, 2)}
          onChange={(value) => updateWiring({ [fieldB]: value || undefined })} />
      </div>)}
      {!joined && <div className="form-grid">
        {(['priorityA', 'priorityB'] as const).map((name, index) => <Field key={name} name={`deployment.${name}`}
          label={`Priority ${index === 0 ? 'A' : 'B'}`} issues={issues}>
          {(field) => <input {...field} inputMode="numeric" value={settings[name] ?? svlPriorities[index]} autoComplete="off"
            onChange={(event) => save({ ...settings, [name]: event.target.value, prepReviewed: undefined })} />}
        </Field>)}
      </div>}
    </details>
    <div className="discovery-actions">
      <TopologyDownload files={files} name="review-checklist.md">Tải sơ đồ và checklist StackWise Virtual</TopologyDownload>
      <button className="button secondary" type="button" onClick={() => document.getElementById('field-deployment.observation')?.focus()}>
        {joined ? 'Đến mục xác minh cặp' : 'Đã ghép cặp? Xác minh Active'}
      </button>
    </div>
    {!joined && <details className="catalog switch-tool baseline-services">
      <summary>Đọc hai console để dựng cặp mới</summary>
      <p className="field-hint">Trên từng switch độc lập, tắt phân trang với <code>terminal length 0</code> rồi chạy nhóm lệnh. Dán cả dòng lệnh đầu tiên và dấu nhắc <code>#</code> cuối cùng. Nếu đã ghép cặp, chuyển đến mục Xác minh cặp.</p>
      <ReadonlyCommands commands={svlPrepCommands} />
      {(['a', 'b'] as const).map((side) => {
        const label = side.toUpperCase();
        const observed = prep?.[side];
        return <div className="deployment-assignment" key={side}>
          <TopologyObservation issues={issues} fieldName={`deployment.preparation.${side}`} label={`CLI chuẩn bị chassis ${label}`}
            readLabel={`Đọc chassis ${label}`} maxLength={svlObservationMaxLength} observed={Boolean(observed)}
            clear={() => {
              if (observed) save({ ...settings, preparation: { ...prep, [side]: undefined }, prepReviewed: undefined });
            }}
            read={(value) => {
              const read = readSvlStandalone(value, { model: device.model, version: device.version });
              if ('error' in read) return read.error;
              const next = { ...settings, preparation: { ...prep, [side]: read }, prepReviewed: undefined };
              const problem = svlPreparationError(device, next);
              if (problem) return problem.message;
              save(next);
            }}>
            {observed && <p role="status" className="field-hint">Chassis {label} · {observed.hostname} · {observed.serial} · {observed.bootMode}</p>}
          </TopologyObservation>
        </div>;
      })}
      {prepared && c9500x && <p className="field-hint">IOS XE có thể xóa cấu hình hiện có trên cổng khi chuyển sang SVL hoặc DAD.</p>}
      {prepared && <DeploymentReview name="prepReviewed" checked={settings.prepReviewed === true} issues={issues}
        onChange={(checked) => save({ ...settings, prepReviewed: checked ? true : undefined })}>
        Đã sao lưu hai switch. Có console riêng, cổng native còn trống, optic theo sơ đồ và cáp đang rời.
      </DeploymentReview>}
      {svlSetupFiles.some((name) => files.some((file) => file.name === name)) && <div className="discovery-actions">
        <TopologyDownload files={files} name={svlSetupFiles[0]}>Tải CLI dựng chassis A</TopologyDownload>
        <TopologyDownload files={files} name={svlSetupFiles[1]}>Tải CLI dựng chassis B</TopologyDownload>
      </div>}
    </details>}
  </fieldset>;
}

function StackwiseVirtualEvidence({ device, settings, network, issues, save }: {
  device: DeviceCatalogEntry;
  settings: StackwiseVirtualInput;
  network: StackwiseVirtualInput;
  issues: Issues;
  save: (input: StackwiseVirtualInput) => void;
}) {
  const review = useRef<HTMLInputElement>(null);
  const observation = settings.observation;
  const svlStatus = stackwiseVirtualProfile(device)?.nextGeneration ? 'Up/Bundled' : 'Up/Ready';
  const validNetwork = [network.vlans, network.ports, network.lacp].some((value) => value.trim()) &&
    !issues.some(({ path, severity, section }) => (path.startsWith('platform.') || path.startsWith('liveSwitch')) &&
      severity === 'error' && section === 'interfaces');
  return <fieldset className="network-row baseline-services stackwise-evidence svl-evidence">
    <legend>Xác minh cặp StackWise Virtual</legend>
    <p className="field-hint">Trên console Active, chạy <code>terminal length 0</code> rồi chạy nhóm lệnh. Dán từ dòng lệnh đầu đến dấu nhắc <code>#</code> cuối cùng.</p>
    <TopologyObservation issues={issues} commands={svlJoinedCommands} label="CLI xác minh StackWise Virtual"
      readLabel="Đọc trạng thái StackWise Virtual" maxLength={svlObservationMaxLength} observed={Boolean(observation)} nextInput={review}
      clear={() => {
        if (observation) save({ ...settings, observation: undefined, reviewed: undefined, networkReviewed: undefined });
      }}
      read={(value) => {
        const read = readSvlJoined(value, svlJoinedTarget(device, settings));
        if ('error' in read) return read.error;
        save({ ...settings, joinedSerials: read.serials, observation: read, prepReviewed: undefined, reviewed: undefined, networkReviewed: undefined });
      }}>
      {observation && <>
        <p role="status" className="field-hint">Member {observation.activeMember} <strong>Active</strong> · member {observation.standbyMember} Standby · SVL {svlStatus} · DAD Up · SSO STANDBY HOT.</p>
        <p className="field-hint">Console {observation.hostname} · Chassis A {observation.serials.a} · Chassis B {observation.serials.b}</p>
        <DeploymentReview name="reviewed" checked={settings.reviewed === true && (!validNetwork || settings.networkReviewed === true)} issues={issues} inputRef={review}
          onChange={(checked) => save({ ...settings, reviewed: checked ? true : undefined,
            networkReviewed: checked && validNetwork ? true : undefined })}>
          Đã đối chiếu hai serial, tốc độ SVL, console và bản sao lưu. Cáp dữ liệu đang rời.
          {validNetwork && ' VLAN, cổng và nhóm LACP dự kiến đã được kiểm tra.'}
        </DeploymentReview>
      </>}
    </TopologyObservation>
  </fieldset>;
}

function Catalyst1000Setup({ device, settings, issues, files, save }: {
  device: DeviceCatalogEntry;
  settings: Catalyst1000SimInput;
  issues: Issues;
  files: ExportFile[];
  save: (input: Catalyst1000SimInput) => void;
}) {
  const profile = catalyst1000SimProfile(device)!;
  const [first] = profile.uplinks;
  return <fieldset className="network-row baseline-services">
    <legend>Chuẩn bị hai Catalyst 1000</legend>
    <p className="field-hint">Nối {first} của A với {first} của B qua một cáp quang {profile.media} {profile.speed}.
      Cisco khuyến nghị half-ring cho hai switch vì vòng hai cáp có thể nhân đôi gói tin.</p>
    {!settings.observation && <>
      <DeploymentReview name="prepReviewed" checked={settings.prepReviewed === true} issues={issues}
        onChange={(checked) => save({ ...settings, prepReviewed: checked ? true : undefined })}>
        Hai {device.model} mới cùng IOS {device.version}, còn độc lập và đều là switch 1. Có console, backup và module quang tương thích. Cáp ghép và cáp dữ liệu đang rời.
      </DeploymentReview>
      <p className="field-hint">Qua từng console, nhập CLI và xử lý từng prompt xác nhận. Lưu, reload và kiểm tra cổng đã ở chế độ Stack Port trước khi ghép.</p>
    </>}
    <div className="discovery-actions">
      <TopologyDownload files={files} name={catalyst1000SetupFiles[0]}>Tải CLI switch A</TopologyDownload>
      <TopologyDownload files={files} name={catalyst1000SetupFiles[1]}>Tải CLI switch B</TopologyDownload>
      <TopologyDownload files={files} name="review-checklist.md">Tải sơ đồ và checklist</TopologyDownload>
    </div>
  </fieldset>;
}

function Catalyst1000Evidence({ device, hostname, settings, issues, save }: {
  device: DeviceCatalogEntry;
  hostname: string;
  settings: Catalyst1000SimInput;
  issues: Issues;
  save: (input: Catalyst1000SimInput) => void;
}) {
  const review = useRef<HTMLInputElement>(null);
  const { observation } = settings;
  return <fieldset className="network-row baseline-services">
    <legend>Xác minh Catalyst 1000 Single IP Management</legend>
    <p className="field-hint">Trên Master, chạy <code>terminal length 0</code> rồi chạy ba lệnh theo thứ tự. Dán từ prompt của lệnh đầu.</p>
    <TopologyObservation key={`${device.model}|${hostname}`} issues={issues} commands={catalyst1000Commands}
      label="Kết quả xác minh Catalyst 1000" readLabel="Đọc trạng thái Catalyst 1000" maxLength={catalyst1000ObservationMaxLength}
      observed={Boolean(observation)} nextInput={review}
      clear={() => {
        if (observation) save({ ...settings, observation: undefined, prepReviewed: undefined, reviewed: undefined });
      }}
      read={(value) => {
        const result = readCatalyst1000Observation(value, device, hostname);
        if ('error' in result) return result.error;
        save({ ...settings, observation: result, prepReviewed: undefined, reviewed: undefined });
      }}>
      {observation && <>
        <p role="status" className="field-hint">Member {observation.activeMember} Master · cả hai Ready · một đường ghép đúng sơ đồ.</p>
        <DeploymentReview name="reviewed" checked={settings.reviewed === true} issues={issues} inputRef={review}
          onChange={(checked) => save({ ...settings, reviewed: checked ? true : undefined })}>
          Đã đối chiếu serial theo member và các cổng dự kiến trên Master. VLAN, cổng và ID nhóm sẵn sàng. Cáp dữ liệu đang rời.
        </DeploymentReview>
      </>}
    </TopologyObservation>
  </fieldset>;
}

function Catalyst1300Setup({ device, settings, issues, files, save }: {
  device: DeviceCatalogEntry;
  settings: Catalyst1300StackInput;
  issues: Issues;
  files: ExportFile[];
  save: (input: Catalyst1300StackInput) => void;
}) {
  const { family, media, speed } = catalyst1300StackProfile(device.model, device.version)!;
  const checklist = files.find(({ name }) => name === 'review-checklist.md');
  const setupFiles = catalyst1300SetupFiles.map((expected) => files.find(({ name }) => name === expected));
  return <fieldset className="network-row baseline-services">
    <legend>Chuẩn bị ghép hai {family}</legend>
    <p className="field-hint">Mỗi switch dùng {media} số 3 và 4 cho stack. Chuẩn bị hai cáp {speed} tương thích. Giữ các cáp rời trong lúc gán unit ID trên từng console.</p>
    {checklist && <div className="discovery-actions">
      <button type="button" className="button secondary" onClick={() => download(checklist.name, new Blob([checklist.text], { type: 'text/plain;charset=utf-8' }))}>
        Tải sơ đồ và checklist
      </button>
    </div>}
    {!settings.observation && <>
      <ReadonlyCommands commands={catalyst1300PrepareCommands} />
      <DeploymentReview name="prepReviewed" checked={settings.prepReviewed === true} issues={issues}
        onChange={(checked) => save({ ...settings, prepReviewed: checked ? true : undefined })}>
        Đã kiểm tra hai switch {device.model} độc lập, cùng firmware {device.version}, {media} số 3 và 4 còn trống. Đã sao lưu từng switch và giữ cáp rời.
        {speed === '25G' && ' Đã xác nhận tốc độ stack sau reboot là 25G trên cả hai switch.'}
      </DeploymentReview>
      {setupFiles.some(Boolean) && <div className="discovery-actions">
        {setupFiles.map((file, index) => file && <button key={file.name} type="button" className="button secondary"
          onClick={() => download(file.name, new Blob([file.text], { type: 'text/plain;charset=utf-8' }))}>
          Tải CLI cho unit {index + 1}
        </button>)}
      </div>}
      {speed === '25G' && <p className="field-hint">Xem <strong>Stack Connection Speed After Reset</strong> tại Administration → Stack Management. Nếu cần chỉnh tốc độ, thực hiện khi từng switch còn độc lập và cáp rời.</p>}
      <p className="field-hint">Nạp đúng tệp trên từng switch. Kiểm tra ID bằng <code>show stack configuration</code>, lưu và khởi động lại từng switch theo checklist. Sau đó nối {media} 3 với 3 và 4 với 4.</p>
    </>}
  </fieldset>;
}

function Catalyst1300Evidence({ device, hostname, settings, issues, save }: {
  device: DeviceCatalogEntry;
  hostname: string;
  settings: Catalyst1300StackInput;
  issues: Issues;
  save: (input: Catalyst1300StackInput) => void;
}) {
  const review = useRef<HTMLInputElement>(null);
  const { observation } = settings;
  const { family, speed } = catalyst1300StackProfile(device.model, device.version)!;
  return <fieldset className="network-row baseline-services">
    <legend>Xác minh {family} Stack</legend>
    <p className="field-hint">Sau khi ghép, chạy riêng <code>terminal datadump</code> và <code>terminal width 160</code>. Mở rộng console để bảng không bị ngắt dòng. Dán output của năm lệnh theo thứ tự, bắt đầu từ prompt của <code>show stack</code>.</p>
    <TopologyObservation issues={issues} commands={catalyst1300Commands} label={`Kết quả xác minh ${family}`}
      readLabel={`Đọc trạng thái ${family}`} maxLength={catalyst1300ObservationMaxLength} observed={Boolean(observation)} nextInput={review}
      clear={() => {
        if (settings.prepReviewed || observation) save({ ...settings, prepReviewed: undefined, observation: undefined, reviewed: undefined });
      }}
      read={(value) => {
        const result = readCatalyst1300Observation(value, { model: device.model, version: device.version, hostname });
        if ('error' in result) return result.error;
        save({ ...settings, prepReviewed: undefined, observation: result, reviewed: undefined });
      }}>
      {observation && <>
        <p role="status" className="field-hint">Unit <strong>{observation.activeMember}</strong> Active · unit <strong>{observation.standbyMember}</strong> Standby · hai đường stack {speed} Active.</p>
        <DeploymentReview name="reviewed" checked={settings.reviewed === true} issues={issues} inputRef={review}
          onChange={(checked) => save({ ...settings, reviewed: checked ? true : undefined })}>
          Đã đối chiếu serial của hai unit, bản sao lưu và cổng dữ liệu theo thiết kế. Cáp dữ liệu đang rời.
        </DeploymentReview>
      </>}
    </TopologyObservation>
  </fieldset>;
}

function VirtualChassisSetup({ device, settings, issues, files, save }: {
  device: DeviceCatalogEntry;
  settings: VirtualChassisInput;
  issues: Issues;
  files: ExportFile[];
  save: (settings: VirtualChassisInput) => void;
}) {
  const profile = virtualChassisProfile(device.model)!;
  const uplinks = profile.configurableUplinks;
  const wiring = virtualChassisWiring(profile, settings);
  const pic = profile.pic0PortCount ? 0 : 1;
  const qfx5100 = device.model.startsWith('QFX5100-');
  const selectedPorts = [settings.vcpPortA ?? profile.logicalPorts[0], settings.vcpPortB ?? profile.logicalPorts[1]];
  const [requested, setRequested] = useState('');
  function update(patch: Partial<Pick<VirtualChassisInput, 'member0Serial' | 'member1Serial' | 'splitPolicy' | 'vcpPortA' | 'vcpPortB' | 'vcpSpeed'>>) {
    setRequested('');
    save({ ...settings, ...patch, prepReviewed: undefined, observation: undefined, reviewed: undefined });
  }
  const preprovision = files.find(({ name }) => name === '01-vc-preprovision.cli');
  const hgoeSetup = files.find(({ name }) => name === virtualChassisHgoeFile);
  const conversion = files.find(({ name }) => name === virtualChassisUplinksFile);
  const checklist = files.find(({ name }) => name === 'review-checklist.md');
  function downloadFile(file: ExportFile) {
    download(file.name, new Blob([file.text], { type: 'text/plain;charset=utf-8' }));
    setRequested(file.name);
  }

  return (
    <fieldset className="network-row baseline-services stackwise-evidence">
      <legend>Gán member Virtual Chassis</legend>
      <p className="field-hint">Lấy serial chassis từ <code>show chassis hardware</code> trên từng switch. Nạp preprovision trên member 0. {profile.hgoe
        ? 'Bật HGoE và reboot từng switch khi hai cáp VCP còn rời. Hai cổng QSFP28 mặt trước nối 1/0 ↔ 1/0 và 1/1 ↔ 1/1.'
        : qfx5100
        ? 'Dùng image QFX5 chuẩn. Chọn hai cổng QSFP+ native 40G trên PIC 0 và đấu cùng số cổng ở hai đầu. Wizard dành riêng hai cổng này trên cả hai switch.'
        : profile.pic0PortCount
        ? 'Chọn hai cổng QSFP native trên PIC 0. Đấu cùng số cổng ở hai đầu. Wizard dành riêng hai cổng này trên cả hai switch.'
        : uplinks
        ? `Chuyển hai uplink SFP+ 10G trên PIC 1 ở ${profile.panel} thành VCP trên từng switch trước khi nối cáp. Đấu cùng số cổng ở hai đầu.`
        : `Dùng hai cáp ${profile.media} ${profile.physicalSpeed} trên ${profile.lanesPerCage ? 'hai cổng vật lý 0 và 1 của PIC 1' : 'VCP 0 và 1'} ở ${profile.panel}.`}</p>
      {uplinks?.length === 2 && wiring && <p className="field-hint">Hai đường VCP dùng cổng {wiring.logicalPorts.map((port) => `1/${port}`).join(' và ')} trên mỗi switch.</p>}
      {device.model === 'QFX5100-96S' && <p className="field-hint">Dùng system mode mặc định để có đủ cổng 96–103. Giữ các cổng QSFP+ ở chế độ nguyên cổng, gồm cả 96 và 100.</p>}
      {device.model === 'QFX5100-24Q' && <p className="field-hint">Profile dùng chassis với hai khe mở rộng trống.</p>}
      <div className="form-grid deployment-assignment">
        <Field name="deployment.member0Serial" label="Serial member 0" issues={issues}>
          {(field) => <input {...field} value={settings.member0Serial} maxLength={32} autoComplete="off" spellCheck={false}
            onChange={(event) => update({ member0Serial: event.target.value.trim() })} />}
        </Field>
        <Field name="deployment.member1Serial" label="Serial member 1" issues={issues}>
          {(field) => <input {...field} value={settings.member1Serial} maxLength={32} autoComplete="off" spellCheck={false}
            onChange={(event) => update({ member1Serial: event.target.value.trim() })} />}
        </Field>
        {profile.cable40g && <div className="full-width">
          <Field name="deployment.vcpSpeed" label="Tốc độ hai đường VCP" issues={issues} hint={wiring ? `Dùng hai cáp DAC ${wiring.media} ${wiring.physicalSpeed} cùng loại.` : undefined}>
            {(field) => <select {...field} value={settings.vcpSpeed ?? '100G'} onChange={(event) => {
              const value = event.target.value;
              if (value === '40G' || value === '100G') update({ vcpSpeed: value });
            }}>
              <option value="100G">100G · DAC QSFP28</option>
              <option value="40G">40G · DAC QSFP+</option>
            </select>}
          </Field>
        </div>}
        {uplinks && (uplinks.length > 2 || !wiring) && (['vcpPortA', 'vcpPortB'] as const).map((key, index) => {
          const port = selectedPorts[index];
          return <Field key={key} name={`deployment.${key}`} label={index === 0 ? 'Uplink VCP A' : 'Uplink VCP B'} issues={issues}>
            {(field) => <select {...field} value={uplinks.includes(port) ? port : ''} onChange={(event) => update({ [key]: event.target.value })}>
              <option value="" disabled>Chọn uplink PIC {pic}</option>
              {uplinks.map((name) => <option value={name} key={name} disabled={pic === 0 && name !== port && name === selectedPorts[1 - index]}>PIC {pic} / cổng {name}</option>)}
            </select>}
          </Field>;
        })}
        <div className="full-width">
          <Field name="deployment.splitPolicy" label="Khi mất toàn bộ đường VCP" issues={issues}
            hint={settings.splitPolicy === 'disable'
              ? 'Nếu cả hai switch còn nguồn, hai nhánh có thể dùng trùng IP. Cần có cách cô lập uplink dữ liệu và cổng Ethernet quản trị của một nhánh.'
              : settings.splitPolicy === 'keep' ? 'Khi tách đôi, nhánh Backup trước đó tiếp tục. Mất riêng Backup có thể làm Primary ngừng chuyển tiếp.'
                : 'Chọn theo yêu cầu chịu lỗi một member và khả năng cô lập một nhánh khi mất VCP.'}>
            {(field) => <select {...field} value={settings.splitPolicy} onChange={(event) => {
              const value = event.target.value;
              if (value === '' || value === 'keep' || value === 'disable') update({ splitPolicy: value });
            }}>
              <option value="">Chọn chế độ split detection</option>
              <option value="keep">Giữ split detection · một nhánh hoạt động</option>
              <option value="disable">Tắt split detection · chịu mất một switch</option>
            </select>}
          </Field>
        </div>
      </div>
      {!settings.observation && <DeploymentReview name="prepReviewed" issues={issues} checked={settings.prepReviewed === true}
        onChange={(checked) => save({ ...settings, prepReviewed: checked ? true : undefined })}>
        Đã kiểm tra hai {device.model} chạy Junos OS {device.version}, đúng serial và {profile.hgoe ? 'đúng cổng QSFP28 mặt trước' : uplinks ? `đúng uplink PIC ${pic}` : profile.mode}
        {qfx5100 ? ', cổng native 40G và cấu hình Layer 2 xuất xưởng trên image QFX5 chuẩn' : profile.pic0PortCount ? ', QSFP native và chế độ non-FIPS' : ''}
        {profile.qfxLicense ? ', quyền sử dụng Virtual Chassis theo tier của từng switch' : profile.requiresLicense ? ', license Virtual Chassis còn hiệu lực trên từng switch' : ''}.
        Hai switch còn độc lập, cáp VCP và cáp dữ liệu đang rời, có console và bản sao lưu.
      </DeploymentReview>}
      <div className="discovery-actions">
        {preprovision && <button className="button primary" type="button" onClick={() => downloadFile(preprovision)}>Tải tệp preprovision</button>}
        {hgoeSetup && <button className="button secondary" type="button" onClick={() => downloadFile(hgoeSetup)}>Tải CLI bật HGoE</button>}
        {conversion && <button className="button secondary" type="button" onClick={() => downloadFile(conversion)}>Tải CLI chuyển uplink thành VCP</button>}
        {checklist && <button className="button secondary" type="button" onClick={() => downloadFile(checklist)}>Tải sơ đồ đấu dây và checklist</button>}
      </div>
      {requested && <p role="status" className="field-hint">Đã yêu cầu tải {requested}.</p>}
    </fieldset>
  );
}

function VirtualChassisEvidence({ device, settings, issues, save }: {
  device: DeviceCatalogEntry;
  settings: VirtualChassisInput;
  issues: Issues;
  save: (settings: VirtualChassisInput) => void;
}) {
  const review = useRef<HTMLInputElement>(null);
  const observation = settings.observation;
  const modelProfile = virtualChassisProfile(device.model)!;
  const profile = virtualChassisWiring(modelProfile, settings) ?? modelProfile;
  const hardwareLinks = Boolean(profile.linkSpeedMbps);
  return (
    <fieldset className="network-row baseline-services stackwise-evidence">
      <legend>Xác minh sau khi ghép VCP</legend>
      <p className="field-hint">{hardwareLinks
        ? `Sau khi nối hai cáp, chạy hai lệnh theo thứ tự trên cùng console${profile.pic0PortCount ? ' Primary' : ''}. Dán kết quả từ prompt đầu tiên để wizard đối chiếu serial, hai VCP và tốc độ ${profile.physicalSpeed}.`
        : 'Dán kết quả từ console sau khi nối hai cáp VCP. Wizard đối chiếu serial và cổng VCP của từng member.'}</p>
      <TopologyObservation key={`${device.model}|${settings.member0Serial}|${settings.member1Serial}|${settings.splitPolicy}|${settings.vcpPortA ?? ''}|${settings.vcpPortB ?? ''}|${settings.vcpSpeed ?? ''}`}
        issues={issues} commands={hardwareLinks ? [virtualChassisStatusCommand, virtualChassisLinksCommand] : [virtualChassisStatusCommand]}
        label={hardwareLinks ? 'Kết quả kiểm tra Virtual Chassis và VCP' : 'Kết quả show virtual-chassis status'}
        readLabel="Đọc trạng thái Virtual Chassis" maxLength={virtualChassisObservationMaxLength}
        observed={Boolean(observation)} nextInput={review}
        clear={() => {
          if (observation || settings.prepReviewed) save({ ...settings, prepReviewed: undefined, observation: undefined, reviewed: undefined });
        }}
        read={(text) => {
          const result = readVirtualChassisObservation(text, { ...settings, model: device.model });
          if ('error' in result) return result.error;
          save({ ...settings, prepReviewed: undefined, observation: result, reviewed: undefined });
        }}>
        {observation && <>
          <p role="status" className="field-hint">Member {observation.primaryMember} Primary · member {observation.backupMember} Backup · đúng serial và đủ VCP trên hai cáp.</p>
          <DeploymentReview name="reviewed" issues={issues} checked={settings.reviewed === true} inputRef={review}
            onChange={(checked) => save({ ...settings, reviewed: checked ? true : undefined })}>
            Đã kiểm tra cả hai chạy Junos OS {device.version}, VCP đều Up {profile.logicalSpeed} {profile.hgoe
              ? `và ${virtualChassisModeAllMembersCommand} báo HGoE cho cả chế độ hiện tại lẫn sau reboot.` : device.model.startsWith('QFX5100-')
                ? 'trên đúng hai cổng PIC 0. Đã kiểm tra cấu hình Layer 2 xuất xưởng và cấu hình kế thừa của các cổng data sẽ dùng.'
                : profile.pic0PortCount
                ? 'trên đúng hai cổng PIC 0. Đã kiểm tra non-FIPS, cấu hình trực tiếp và kế thừa của các cổng data sẽ dùng.'
                : profile.requiresLicense
                ? 'và license Virtual Chassis còn hiệu lực trên từng switch.' : profile.verifyMode
                  ? `và chế độ ${profile.mode} qua ${virtualChassisModeAllMembersCommand}.` : 'trên đúng hai cổng PIC 1 theo bảng đấu cáp.'}
            Split detection khớp lựa chọn, cấu hình cổng phù hợp thiết bị mới và đã có console, bản sao lưu.
          </DeploymentReview>
        </>}
      </TopologyObservation>
    </fieldset>
  );
}

interface AossVsfStepProps {
  device: DeviceCatalogEntry;
  settings: AossVsfInput;
  issues: Issues;
  files: ExportFile[];
  save: (settings: AossVsfInput) => void;
}

function AossVsfSetup({ device, settings, issues, files, save }: AossVsfStepProps) {
  const profile = aossVsfProfile(device);
  if (!profile) return null;
  const links = aossVsfLinkPorts(device, settings);
  const priorities = aossVsfPriorities(settings);
  const uplinks = device.ports.filter(({ name }) => profile.candidates.includes(name));
  const madPorts = device.ports.filter(({ physical, role }) => physical && role === 'Downlink');
  const observed = settings.observation?.key === aossVsfObservationKey(device, settings);
  function edit(patch: Partial<AossVsfInput>) {
    save({ ...settings, ...patch, prepReviewed: undefined, observation: undefined, reviewed: undefined });
  }
  function numberField(name: 'domainId' | 'madVlan' | 'priority1' | 'priority2', label: string, value: string, hint?: string) {
    return <Field name={`deployment.${name}`} label={label} hint={hint} issues={issues}>
      {(field) => <input {...field} value={value} inputMode="numeric" maxLength={name === 'domainId' ? 10 : 4}
        autoComplete="off" onChange={(event) => edit({ [name]: event.target.value })} />}
    </Field>;
  }
  return <fieldset className="network-row baseline-services stackwise-evidence">
    <legend>Dựng cặp Aruba 2930F VSF</legend>
    <p className="field-hint">Hai {device.model} · {device.version}. Hai đường trong cùng VSF Link 1 · {profile.media}.</p>
    {numberField('domainId', 'VSF Domain ID', settings.domainId, 'Dùng một ID chung cho hai member, riêng cho cụm này.')}
    <div className="form-grid deployment-assignment">
      {aossVsfLinkFields.map(([first, second], index) => {
        const member = index + 1;
        return <fieldset className="network-row" key={first}>
          <legend>Member {member}</legend>
          <PairSetupPortField name={first} label={`Cổng VSF-1 member ${member}`} value={links[index][0]} ports={uplinks}
            issues={issues} onChange={(value) => edit({ [first]: value })} />
          <PairSetupPortField name={second} label={`Cổng VSF-2 member ${member}`} value={links[index][1]} ports={uplinks}
            issues={issues} onChange={(value) => edit({ [second]: value })} />
          {numberField(index === 0 ? 'priority1' : 'priority2', `Priority member ${member}`, priorities[index], 'Số lớn hơn được ưu tiên khi bầu Commander.')}
        </fieldset>;
      })}
    </div>
    <p className="field-hint">Nối VSF-1 với VSF-1 và VSF-2 với VSF-2 sau khi cả hai member đã bật VSF. Giữ cáp dữ liệu rời trong lúc dựng cặp.</p>
    <fieldset className="network-row">
      <legend>Đường VLAN MAD qua switch trung gian</legend>
      <p className="field-hint">Dùng một VLAN Layer 2 riêng trên switch trung gian ngoài cụm. Hai cổng MAD cùng vào VLAN này.</p>
      <div className="form-grid deployment-assignment">
        {numberField('madVlan', 'VLAN MAD', settings.madVlan)}
        <div className="full-width form-grid">
          <PairSetupPortField name="madPort1" label="Cổng MAD member 1" value={settings.madPort1} ports={madPorts}
            issues={issues} onChange={(madPort1) => edit({ madPort1 })} />
          <PairSetupPortField name="madPort2" label="Cổng MAD member 2" value={settings.madPort2} ports={madPorts}
            issues={issues} onChange={(madPort2) => edit({ madPort2 })} />
        </div>
      </div>
    </fieldset>
    {!observed && <DeploymentReview name="prepReviewed" issues={issues} checked={settings.prepReviewed === true}
      onChange={(checked) => save({ ...settings, prepReviewed: checked ? true : undefined })}>
      Đã đối chiếu hai switch xuất xưởng cùng SKU và firmware, có console và bản sao lưu. Cả hai switch đang rời cáp VSF, MAD và dữ liệu.
    </DeploymentReview>}
    <div className="discovery-actions">
      {aossVsfSetupFiles.map((name, index) =>
        <TopologyDownload files={files} key={name} name={name}>Tải chuẩn bị member {index + 1}</TopologyDownload>)}
      <TopologyDownload files={files} name="review-checklist.md">Tải checklist đấu nối</TopologyDownload>
    </div>
  </fieldset>;
}

function AossVsfEvidence({ device, settings, issues, files, save }: AossVsfStepProps) {
  const review = useRef<HTMLInputElement>(null);
  const target = aossVsfReadbackTarget(device, settings);
  const key = aossVsfObservationKey(device, settings);
  const observed = settings.observation?.key === key ? settings.observation : undefined;
  if (!target) return null;
  return <fieldset className="network-row baseline-services stackwise-evidence">
    <legend>Xác minh VSF và VLAN MAD của 2930F</legend>
    <p className="field-hint">Sau khi ghép cặp, chạy <code>no page</code> rồi dán kết quả nhóm lệnh bên dưới từ cùng console kèm dấu nhắc. Sau khi nối MAD, đọc lại cả nhóm.</p>
    <TopologyObservation key={key} issues={issues} commands={[...aossVsfCheckCommands, aossVsfMadCommand]}
      label="Kết quả kiểm tra VSF 2930F" readLabel="Đọc trạng thái VSF 2930F" maxLength={aossVsfObservationMaxLength}
      observed={Boolean(observed)} nextInput={review}
      clear={() => {
        if (observed) save({ ...settings, observation: undefined, prepReviewed: undefined, reviewed: undefined });
      }}
      read={(text) => {
        const next = readAossVsfObservation(text, target);
        if ('error' in next) return next.error;
        save({ ...settings, observation: { ...next, key }, prepReviewed: undefined, reviewed: undefined });
      }}>
      {observed && <p className="field-hint" role="status">
        Commander member {observed.commander} · Chain Active · Hai cáp VSF Up · {observed.madUp ? 'VLAN MAD Full'
        : observed.madConfigured ? 'VLAN MAD chưa Full. Kiểm tra cáp và switch trung gian.' : 'Chờ xác minh VLAN MAD'}
      </p>}
      {observed && <p className="field-hint">Serial member 1 <code>{observed.serials[0]}</code> · member 2 <code>{observed.serials[1]}</code></p>}
      <TopologyDownload files={files} name={aossVsfMadFile}>Tải cấu hình VLAN MAD</TopologyDownload>
      {observed?.madUp && <DeploymentReview name="reviewed" issues={issues} checked={settings.reviewed === true} inputRef={review}
        onChange={(checked) => save({ ...settings, reviewed: checked ? true : undefined })}>
        Đã đối chiếu đúng hai chassis, Commander, cổng dữ liệu và VLAN MAD cô lập trên switch trung gian.
      </DeploymentReview>}
    </TopologyObservation>
  </fieldset>;
}

interface AossStackStepProps {
  device: DeviceCatalogEntry;
  settings: AossStackInput;
  issues: Issues;
  save: (settings: AossStackInput) => void;
}

function AossStackSetup({ device, settings, issues, save }: AossStackStepProps) {
  const target = aossStackTarget(device, settings);
  const joined = Boolean(settings.joined || settings.observation);
  function entry(name: 'member1Mac' | 'member2Mac' | 'priority1' | 'priority2', label: string, fallback = '') {
    const priority = name.startsWith('priority');
    return <Field name={`deployment.${name}`} label={label} issues={issues}>
      {(field) => <input {...field} value={settings[name] ?? fallback} inputMode={priority ? 'numeric' : 'text'}
        maxLength={priority ? 3 : 17} autoComplete="off" spellCheck={false} onChange={(event) => save({
          ...settings, [name]: event.target.value, prepReviewed: undefined, observation: undefined, reviewed: undefined,
        })} />}
    </Field>;
  }
  return <fieldset className="network-row baseline-services stackwise-evidence">
    <legend>Dựng cặp Aruba 2930M Stack</legend>
    <p className="field-hint">Hai {device.model} · {device.version}. Dùng module JL325A ở cả hai switch và cáp J9734A, J9735A hoặc J9736A phù hợp chiều dài.</p>
    <details className="catalog">
      <summary>Lấy địa chỉ Base MAC từ console</summary>
      <p className="field-hint">Với switch đã bật stacking, dùng MAC ở hàng member trong <code>show stacking</code>, kể cả khi chưa có Stack ID. Với switch tắt stacking, dùng Base MAC từ <code>show system-information</code>. Nhập MAC của A vào member 1 và của B vào member 2.</p>
      <ReadonlyCommands commands={['show system-information', 'show version', 'show stacking']} />
    </details>
    <div className="form-grid deployment-assignment">
      {entry('member1Mac', 'Base MAC member 1')}
      {entry('member2Mac', 'Base MAC member 2')}
    </div>
    <details className="catalog switch-tool">
      <summary>Priority của từng member</summary>
      <p className="field-hint">Dùng priority từ 1 đến 255. Chọn member 1 cao hơn member 2 để ưu tiên làm Commander khi dựng cặp.</p>
      <div className="form-grid deployment-assignment">
        {entry('priority1', 'Priority member 1', aossStackDefaultPriorities[0])}
        {entry('priority2', 'Priority member 2', aossStackDefaultPriorities[1])}
      </div>
    </details>
    <div className="catalog catalog-table" role="region" aria-label="Bảng đấu cáp stack" tabIndex={0}>
      <table>
        <thead><tr><th scope="col">Mã cáp</th><th scope="col">Member 1</th><th scope="col">Member 2</th></tr></thead>
        <tbody>
          <tr><th scope="row">STACK-01</th><td>Cổng 1</td><td>Cổng 2</td></tr>
          <tr><th scope="row">STACK-02</th><td>Cổng 2</td><td>Cổng 1</td></tr>
        </tbody>
      </table>
    </div>
    {joined ? <details className="catalog">
      <summary>Cặp đã ghép</summary>
      <p className="field-hint">Đọc lại vòng stack để tải cấu hình dùng chung. Khi đã tách cặp và khôi phục từng switch để dựng mới, có thể mở lại các khối lệnh chuẩn bị.</p>
      <button type="button" className="button secondary" onClick={() => save({
        ...settings, joined: undefined, observation: undefined, prepReviewed: undefined, reviewed: undefined,
      })}>Đã tách cặp, dựng lại</button>
    </details> : <p className="field-hint">Chỉ chạy bước bật stacking trên switch độc lập khi <code>show stacking</code> báo đang tắt. Lệnh bật stacking khởi động lại switch. Khi switch A còn độc lập và chưa có Stack ID, chạy khối cấp Stack ID và khai báo member 2 qua console A.</p>}
    {target && !joined && <DeploymentReview name="prepReviewed" issues={issues} checked={settings.prepReviewed === true}
      onChange={(checked) => save({ ...settings, prepReviewed: checked ? true : undefined })}>
      Đã kiểm tra hai 2930M mới, Base MAC, firmware, module JL325A, console và bản sao lưu. Cáp stack và dữ liệu đang rời.
    </DeploymentReview>}
  </fieldset>;
}

function AossStackEvidence({ device, settings, issues, save }: AossStackStepProps) {
  const review = useRef<HTMLInputElement>(null);
  const target = aossStackTarget(device, settings);
  if (!target) return null;
  const key = aossStackKey(target);
  const observed = settings.observation?.key === key ? settings.observation : undefined;
  return <fieldset className="network-row baseline-services stackwise-evidence">
    <legend>Xác minh vòng stack 2930M</legend>
    <p className="field-hint">Sau khi ghép cặp, chạy <code>no page</code>. Dán cả hai lệnh kèm kết quả từ cùng console, giữ dấu nhắc trước mỗi lệnh và dấu nhắc cuối.</p>
    <TopologyObservation key={key} issues={issues} commands={aossStackCommands}
      label="Kết quả kiểm tra stack 2930M" readLabel="Đọc trạng thái stack 2930M" maxLength={aossStackObservationMaxLength}
      observed={Boolean(observed)} nextInput={review}
      clear={() => {
        if (observed) save({ ...settings, observation: undefined, prepReviewed: undefined, reviewed: undefined });
      }}
      read={(text) => {
        const next = readAossStackObservation(text, target);
        if ('error' in next) return next.error;
        save({ ...settings, joined: true, observation: next, prepReviewed: undefined, reviewed: undefined });
      }}>
      {observed && <>
        <p className="field-hint" role="status">Commander member {observed.commander} · Ring Active · Hai cáp stack Up</p>
        <p className="field-hint">Serial member 1 <code>{observed.serials[0]}</code> · member 2 <code>{observed.serials[1]}</code></p>
        <DeploymentReview name="reviewed" issues={issues} checked={settings.reviewed === true} inputRef={review}
          onChange={(checked) => save({ ...settings, reviewed: checked ? true : undefined })}>
          Đã đối chiếu đúng hai chassis, Commander và các cổng dữ liệu sẽ dùng. Giữ cáp dữ liệu rời lúc nạp cấu hình.
        </DeploymentReview>
      </>}
    </TopologyObservation>
  </fieldset>;
}

function HuaweiStackSetup({ device, settings, issues, save }: {
  device: DeviceCatalogEntry;
  settings: HuaweiStackInput;
  issues: Issues;
  save: (settings: HuaweiStackInput) => void;
}) {
  const dad = settings.dad;
  const ports = huaweiStackDadPorts(device, dad);
  function updateDad(value: HuaweiStackInput['dad']) {
    save({ ...settings, dad: value, dadObservation: undefined, dadReviewed: undefined, reviewed: undefined });
  }
  return <fieldset className="network-row baseline-services stackwise-evidence">
    <legend>Đấu cáp Huawei iStack</legend>
    <p className="field-hint">Hai {device.model} · {device.version}. Dùng cáp SFP+STACK-CU0M5 hoặc SFP+STACK-CU1M5 trên cặp cổng 10G[STACK] 5 và 6 cạnh console. Hai cổng chạy 12GE khi ghép bằng cáp chuyên dụng.</p>
    <div className="catalog catalog-table" role="region" aria-label="Bảng đấu cáp Huawei iStack" tabIndex={0}>
      <table>
        <thead><tr><th scope="col">Mã cáp</th><th scope="col">Switch A</th><th scope="col">Switch B</th></tr></thead>
        <tbody>{huaweiStackCables.map(({ id, a, b }) =>
          <tr key={id}><th scope="row">{id}</th><td>10G[STACK] {a}</td><td>10G[STACK] {b}</td></tr>)}</tbody>
      </table>
    </div>
    <p className="field-hint">Kiểm tra hai switch mới qua console và giữ cáp dữ liệu rời. Nối cáp stack theo bảng rồi cấp nguồn A trước để ưu tiên Master. Sau khi ghép, đối chiếu chassis thực tế của member 1 và 2.</p>
    <Field name="deployment.dad" label="Phát hiện split-brain (DAD)" issues={issues}
      hint="Nếu đổi cổng DAD đã cấu hình, tháo dây DAD cũ và kiểm tra đã gỡ DAD trên cổng cũ trước khi dùng cổng đó cho dữ liệu.">
      {(field) => <select {...field} value={dad ? 'direct' : ''}
        onChange={(event) => updateDad(event.target.value === 'direct' ? { portA: '', portB: '' } : undefined)}>
        <option value="">Theo thiết kế riêng</option>
        <option value="direct">DAD trực tiếp · Một cáp riêng</option>
      </select>}
    </Field>
    {dad && <>
      <div className="form-grid">
        {(['portA', 'portB'] as const).map((key, index) => <Field key={key} name={`deployment.dad.${key}`}
          label={`Cổng DAD member ${index + 1}`} issues={issues}>
          {(field) => <select {...field} value={dad[key]} onChange={(event) => updateDad({ ...dad, [key]: event.target.value })}>
            <option value="">Chọn cổng Layer 2</option>
            {huaweiStackDadOptions(device, index === 0 ? 1 : 2).map(({ name, media }) => <option key={name} value={name}>{name} · {media}</option>)}
          </select>}
        </Field>)}
      </div>
      <p className="field-hint">Dùng cổng cùng loại ở hai đầu. Các cổng đã chọn dành riêng cho DAD. Khi cả hai cổng hợp lệ, sao chép từng bước CLI từ Xem trước.</p>
      {ports && <div className="catalog catalog-table" role="region" aria-label="Bảng đấu cáp DAD Huawei iStack" tabIndex={0}>
        <table>
          <thead><tr><th scope="col">Mã cáp</th><th scope="col">Member 1</th><th scope="col">Member 2</th></tr></thead>
          <tbody><tr><th scope="row">DAD-01</th><td>{ports[0]}</td><td>{ports[1]}</td></tr></tbody>
        </table>
      </div>}
      <p className="field-hint">Giữ cáp DAD rời cho đến khi đã bật DAD trên cả hai cổng Layer 2 trống. Sau đó nối DAD-01 và đọc trạng thái trước khi nối uplink.</p>
    </>}
  </fieldset>;
}

function HuaweiStackEvidence({ device, hostname, settings, issues, save }: {
  device: DeviceCatalogEntry;
  hostname: string;
  settings: HuaweiStackInput;
  issues: Issues;
  save: (settings: HuaweiStackInput) => void;
}) {
  const review = useRef<HTMLInputElement>(null);
  const dadReview = useRef<HTMLInputElement>(null);
  const key = huaweiStackKey(device);
  const observed = settings.observation?.key === key ? settings.observation : undefined;
  const dadPorts = huaweiStackDadPorts(device, settings.dad);
  const dadObserved = huaweiStackDadVerified(settings, dadPorts);
  return <><fieldset className="network-row baseline-services stackwise-evidence">
    <legend>Xác minh vòng Huawei iStack</legend>
    <p className="field-hint">Dán kết quả các lệnh dưới đây từ cùng một console. Giữ dấu nhắc trước từng lệnh và sau lệnh cuối.</p>
    <TopologyObservation key={key} issues={issues} commands={huaweiStackCommands}
      label="Kết quả kiểm tra Huawei iStack" readLabel="Đọc trạng thái Huawei iStack" maxLength={huaweiStackObservationMaxLength}
      observed={Boolean(observed)} nextInput={review}
      clear={() => {
        if (observed || settings.reviewed) save({ ...settings, observation: undefined, dadObservation: undefined, dadReviewed: undefined, reviewed: undefined });
      }}
      read={(text) => {
        const { observation, error } = readHuaweiStackObservation(text, device);
        if (!observation) return error;
        save({ ...settings, observation, dadObservation: undefined, dadReviewed: undefined, reviewed: undefined });
      }}>
      {observed && <>
        <p className="field-hint" role="status">Master member {observed.master} · Ring · Hai đường stack Up</p>
        <p className="field-hint">MAC member 1 <code>{observed.macs[0]}</code> · member 2 <code>{observed.macs[1]}</code></p>
        {!settings.dad && <p className="field-hint">Đối chiếu DAD theo thiết kế trước khi nối uplink.</p>}
        <DeploymentReview name="reviewed" issues={issues} checked={settings.reviewed === true} inputRef={review}
          onChange={(checked) => save({ ...settings, reviewed: checked ? true : undefined })}>
          Đã đối chiếu MAC với hai chassis, hai cáp stack chuyên dụng và Master hiện tại. Các cổng dữ liệu đã chọn sẵn sàng, cáp dữ liệu đang rời.
        </DeploymentReview>
      </>}
    </TopologyObservation>
  </fieldset>
  {observed && dadPorts && <fieldset className="network-row baseline-services stackwise-evidence">
    <legend>Xác minh DAD trực tiếp</legend>
    <p className="field-hint">Sau khi cấu hình hai đầu và nối DAD-01, dán bốn lệnh từ cùng console, gồm dấu nhắc cuối.</p>
    <TopologyObservation key={`${key}:${dadPorts.join(':')}`} fieldName="deployment.dadObservation" issues={issues}
      commands={huaweiStackDadCommands} label="Kết quả kiểm tra DAD Huawei iStack" readLabel="Đọc trạng thái DAD"
      maxLength={huaweiStackObservationMaxLength} observed={Boolean(dadObserved)} nextInput={dadReview}
      clear={() => {
        if (settings.dadObservation || settings.dadReviewed) save({ ...settings, dadObservation: undefined, dadReviewed: undefined });
      }}
      read={(text) => {
        const { observation, error } = readHuaweiStackDadObservation(text, device, observed, dadPorts, hostname);
        if (!observation) return error;
        save({ ...settings, dadObservation: observation, dadReviewed: undefined });
      }}>
      {dadObserved && <>
        <p className="field-hint" role="status">Direct · Normal · {dadPorts.join(' và ')} đều Physical/Protocol Up.</p>
        <DeploymentReview name="dadReviewed" issues={issues} checked={settings.dadReviewed === true} inputRef={dadReview}
          onChange={(checked) => save({ ...settings, dadReviewed: checked ? true : undefined })}>
          Đã đối chiếu cáp DAD-01 nối trực tiếp {dadPorts[0]} với {dadPorts[1]} trên đúng hai chassis.
        </DeploymentReview>
      </>}
    </TopologyObservation>
  </fieldset>}</>;
}

function VsfSetup({ device, settings, issues, files, save }: {
  device: DeviceCatalogEntry;
  settings: VsfInput;
  issues: Issues;
  files: ExportFile[];
  save: (settings: VsfInput) => void;
}) {
  const [requested, setRequested] = useState(false);
  const profile = vsfProfile(device);
  if (!profile) return null;
  const chain = profile.family === '6100';
  const first = profile.lower + 1;
  const second = profile.lower;
  const checklist = files.find(({ name }) => name === 'review-checklist.md');
  const updateMad = (patch: Partial<Pick<VsfInput, 'madVlan' | 'madPort1' | 'madPort2'>>) => {
    save({ ...settings, ...patch, splitUp: undefined, reviewed: undefined });
  };

  return <>
    <fieldset className="network-row baseline-services stackwise-evidence">
      <legend>{chain ? 'Ghép cặp VSF Chain' : 'Ghép vòng VSF'}</legend>
      {chain
        ? <ol className="field-hint">
          <li>Giữ cáp rời. Trên console member 1, sao chép và nạp khối khai báo member 2 từ Xem trước. Đối chiếu đúng đích rồi xác nhận khi console hỏi.</li>
          <li>Chờ dấu nhắc trở lại, sau đó nạp khối cấu hình VSF Link 1 của member 1 trên cùng console.</li>
          <li>Dùng hai cáp cùng loại {profile.cable}. Nối <code>1/1/{first} ↔ 2/1/{second}</code> trước. Khi member 2 đã gia nhập, nối <code>1/1/{second} ↔ 2/1/{first}</code>.</li>
        </ol>
        : <p className="field-hint">Chọn switch làm member 1. Khi hai switch còn xuất xưởng, nối cổng {first} của mỗi switch sang cổng {second} của switch kia. Dùng hai cáp cùng loại {profile.cable}.</p>}
      <div className="form-grid deployment-assignment">
        {(['member1Serial', 'member2Serial'] as const).map((key, index) =>
          <Field key={key} name={`deployment.${key}`} label={`Serial member ${index + 1} (tùy chọn)`} issues={issues}>
            {(field) => <input {...field} value={settings[key]} maxLength={32} autoComplete="off" spellCheck={false}
              onChange={(event) => save({ ...settings, [key]: event.target.value.trim(), prepReviewed: undefined,
                observation: undefined, splitUp: undefined, reviewed: undefined })} />}
          </Field>,
        )}
      </div>
      {!chain && <p className="field-hint">Sao chép lệnh ghép vòng trong Xem trước. Chạy qua console của member 1 theo checklist rồi chờ cả hai switch vào stack.</p>}
      {chain && !settings.observation && <DeploymentReview name="prepReviewed" issues={issues} checked={settings.prepReviewed === true}
        onChange={(checked) => save({ ...settings, prepReviewed: checked ? true : undefined })}>
        Đã đối chiếu hai switch cùng SKU {device.model}, cùng firmware và còn xuất xưởng. Đã chuẩn bị console, bản sao lưu và giữ cáp VSF, MAD và dữ liệu rời.
      </DeploymentReview>}
      <div className="discovery-actions">
        {chain && <>
          <TopologyDownload files={files} name={vsfChainFilename}>Tải CLI khai báo member 2</TopologyDownload>
          <TopologyDownload files={files} name={vsfChainLinkFilename}>Tải CLI cấu hình link member 1</TopologyDownload>
        </>}
        {checklist && <button type="button" className="button secondary" onClick={() => {
          download(checklist.name, new Blob([checklist.text], { type: 'text/plain;charset=utf-8' }));
          setRequested(true);
        }}>Tải sơ đồ đấu dây và checklist</button>}
      </div>
      {requested && <p className="field-hint" role="status">Đã yêu cầu tải {checklist?.name}.</p>}
    </fieldset>
    {chain && <fieldset className="network-row baseline-services stackwise-evidence">
      <legend>Split detection qua MAD VLAN</legend>
      <p className="field-hint">Dành riêng một VLAN và một cổng RJ45 trên mỗi member. Hai cổng MAD nối trực tiếp bằng một dây riêng. Wizard giữ các cổng và VLAN này khỏi thiết kế dữ liệu.</p>
      <div className="form-grid deployment-assignment">
        <Field name="deployment.madVlan" label="MAD VLAN ID" issues={issues} hint="Chọn một VLAN chưa dùng, từ 2 đến 4094.">
          {(field) => <input {...field} value={settings.madVlan ?? ''} inputMode="numeric" maxLength={4} autoComplete="off"
            onChange={(event) => updateMad({ madVlan: event.target.value.trim() })} />}
        </Field>
        {([1, 2] as const).map((member) => {
          const field = member === 1 ? 'madPort1' : 'madPort2';
          return <DeploymentPortField key={field} name={field} label={`Cổng MAD của member ${member}`} value={settings[field] ?? ''}
            ports={vsfMadCandidates(device, member)} issues={issues} empty="Chọn cổng RJ45" onChange={(value) => updateMad({ [field]: value })} />;
        })}
      </div>
    </fieldset>}
  </>;
}

function VsfEvidence({ device, settings, issues, files, save }: {
  device: DeviceCatalogEntry;
  settings: VsfInput;
  issues: Issues;
  files: ExportFile[];
  save: (settings: VsfInput) => void;
}) {
  const nextInput = useRef<HTMLElement>(null);
  const review = useRef<HTMLInputElement>(null);
  const [requested, setRequested] = useState(false);
  const observation = settings.observation;
  const splitFile = files.find(({ name }) => name === vsfSplitFilename);
  const profile = vsfProfile(device);
  if (!profile) return null;
  const chain = profile.family === '6100';
  const mad = chain ? vsfMadDesign(device, settings) : undefined;
  const expected = { ...settings, model: device.model, version: device.version };

  return (
    <fieldset className="network-row baseline-services stackwise-evidence">
      <legend>{chain ? 'Xác minh VSF Chain và đường MAD' : 'Xác minh vòng VSF và đường MGMT'}</legend>
      <p className="field-hint">Dán kết quả sau khi cả hai switch đã ghép. Nếu console phân trang, chạy <code>no page</code>. Giữ dòng lệnh có hostname và dấu nhắc cuối.</p>
      <TopologyObservation key={`${device.model}|${device.version}|${settings.member1Serial}|${settings.member2Serial}`}
        issues={issues} commands={[vsfStatusCommand]} label="Kết quả show vsf detail" readLabel="Đọc trạng thái VSF"
        maxLength={vsfObservationMaxLength} observed={Boolean(observation)} nextInput={nextInput}
        onEdit={chain ? () => {
          if (settings.splitUp || settings.reviewed) save({ ...settings, splitUp: undefined, reviewed: undefined });
        } : undefined}
        clear={() => {
          if (observation) save({ ...settings, prepReviewed: undefined, observation: undefined, splitUp: undefined, reviewed: undefined });
        }}
        read={(text) => {
          const result = readVsfObservation(text, expected, true);
          if ('error' in result) return result.error;
          if (!result.consoleHost) return 'Giữ hostname của console trong dòng lệnh hoặc dấu nhắc để đối chiếu với nhóm kiểm tra cổng tiếp theo.';
          setRequested(false);
          save({ ...settings, prepReviewed: undefined, observation: result, splitUp: undefined, reviewed: undefined });
        }}>
        {observation && <p role="status" className="field-hint">
          Member {observation.conductor} Conductor · member {observation.standby} Standby · {chain ? 'VSF Link 1 Up' : 'hai link VSF Up'}.
        </p>}
        {splitFile && <div className="discovery-actions">
          <button id="field-deployment.splitUp" ref={(button) => { nextInput.current = button; }} type="button" className="button primary" onClick={() => {
            download(splitFile.name, new Blob([splitFile.text], { type: 'text/plain;charset=utf-8' }));
            setRequested(true);
          }}>Tải tệp split detection</button>
        </div>}
      </TopologyObservation>
      {requested && splitFile && <p className="field-hint" role="status">Đã yêu cầu tải {splitFile.name}.</p>}
      {observation?.splitDetection === 'none' && <p className="field-hint">
        {chain ? 'Nạp cấu hình MAD VLAN trên Conductor khi dây MAD còn rời. Sau đó nối hai cổng MAD và chạy nhóm lệnh kiểm tra.'
          : 'Nối hai cổng MGMT trực tiếp hoặc qua cùng mạng Layer 2 quản trị. Nạp tệp split detection trên Conductor rồi chạy nhóm lệnh bên dưới.'}
      </p>}
      {observation && chain && !mad &&
        <p ref={(paragraph) => { nextInput.current = paragraph; }} tabIndex={-1} className="field-hint">Chọn MAD VLAN và hai cổng MAD để mở nhóm lệnh xác minh.</p>}
      {observation && (!chain || mad) && <>
        <p ref={splitFile ? undefined : (paragraph) => { nextInput.current = paragraph; }} tabIndex={-1} className="field-hint">
          Dán đủ ba lệnh từ cùng console để kiểm tra serial của cặp, bốn đầu cáp VSF và trạng thái {chain ? 'MAD VLAN' : 'MGMT'}.
        </p>
        <TopologyObservation key={mad ? `${mad.vlan}|${mad.ports.join('|')}` : 'ring'} fieldName={splitFile ? 'deployment.protection' : 'deployment.splitUp'}
          issues={issues} commands={chain ? vsfChainProtectionCommands : vsfProtectionCommands}
          label="Kết quả VSF link và split detection" readLabel="Đọc cổng VSF và split detection"
          maxLength={vsfObservationMaxLength} observed={settings.splitUp === true} nextInput={review}
          clear={() => {
            if (settings.splitUp) save({ ...settings, splitUp: undefined, reviewed: undefined });
          }}
          read={(text) => {
            const result = mad ? readVsfChainProtection(text, expected, observation, mad) : readVsfProtection(text, expected, observation);
            if ('error' in result) return result.error;
            save({ ...settings, observation: result, splitUp: true, reviewed: undefined });
          }}>
          {settings.splitUp && <>
            <p role="status" className="field-hint">{chain ? 'Đủ hai cáp trên VSF Link 1. Split detection qua MAD VLAN đang Up.'
              : 'Hai đường VSF khớp bảng đấu dây. Split detection qua MGMT đang Up.'}</p>
            <DeploymentReview name="reviewed" issues={issues} checked={settings.reviewed === true} inputRef={review}
              onChange={(checked) => save({ ...settings, reviewed: checked ? true : undefined })}>
              Đã đối chiếu serial, tốc độ {profile.speed} và các cổng dữ liệu theo thiết kế. Có console và checkpoint.
            </DeploymentReview>
          </>}
        </TopologyObservation>
      </>}
    </fieldset>
  );
}

function PairSetupPortField({ name, label, value, ports, issues, onChange }: {
  name: string;
  label: string;
  value: string;
  ports: DeviceCatalogEntry['ports'];
  issues: Issues;
  onChange: (value: string) => void;
}) {
  return <Field name={`deployment.${name}`} label={label} issues={issues}>
    {(field) => <select {...field} value={value} onChange={(event) => onChange(event.target.value)}>
      <option value="">Chọn cổng</option>
      {value && !ports.some(({ name }) => name === value) && <option value={value}>Cổng đã lưu ngoài danh mục</option>}
      {ports.map(({ name }) => <option key={name} value={name}>{name}</option>)}
    </select>}
  </Field>;
}

function VsxSetup({ device, settings, issues, files, save }: {
  device: DeviceCatalogEntry;
  settings: VsxInput;
  issues: Issues;
  files: ExportFile[];
  save: (settings: VsxInput) => void;
}) {
  const [requested, setRequested] = useState('');
  function update(patch: VsxLinkSelection & Partial<Pick<VsxInput, 'peerHostname' | 'systemMac' | 'keepalivePrimary'>>) {
    save({ ...settings, ...patch, prepReviewed: undefined, observation: undefined, reviewed: undefined });
    setRequested('');
  }
  const pair = vsxKeepalivePair(settings.keepalivePrimary);
  const links = vsxLinks(device, settings);
  const profile = vsxProfile(device);
  const chassis = arubaChassis(device).join(' hoặc ');
  const islPorts = vsxIslCandidates(device);
  const directPorts = vsxKeepaliveCandidates(device);
  const primary = files.find(({ name }) => name === vsxPrimarySetupFilename);
  const secondary = files.find(({ name }) => name === vsxSecondarySetupFilename);
  const checklist = files.find(({ name }) => name === 'review-checklist.md');
  function downloadFile(file: ExportFile) {
    download(file.name, new Blob([file.text], { type: 'text/plain;charset=utf-8' }));
    setRequested(file.name);
  }
  return (
    <fieldset className="network-row baseline-services stackwise-evidence">
      <legend>Dựng cặp VSX</legend>
      <p className="field-hint">Chọn hai cổng {profile?.family === '6300' ? 'uplink SFP56 chạy 25 GbE' : 'native 100 GbE'} cho ISL trên mỗi peer. Nối cổng có cùng số đường theo bảng đấu dây.</p>
      {profile?.family === '6300' && <div className="field-hint">
        <strong>Cả hai switch cần chạy profile VSX.</strong> Việc đổi từ Basic sẽ xóa startup-config và khởi động lại switch.
        Chuẩn bị từng switch mới qua console theo checklist trước khi dùng CLI dựng cặp.
      </div>}
      <div className="form-grid deployment-assignment">
        <Field name="deployment.peerHostname" label="Hostname Secondary" issues={issues}>
          {(field) => <input {...field} value={settings.peerHostname} maxLength={24} autoComplete="off" spellCheck={false}
            onChange={(event) => update({ peerHostname: event.target.value })} />}
        </Field>
        <Field name="deployment.systemMac" label="System MAC của cặp VSX" issues={issues} hint="Một MAC tự quản lý duy nhất cho cả cặp.">
          {(field) => <input {...field} value={settings.systemMac} placeholder="02:00:00:00:01:00" maxLength={17}
            autoComplete="off" spellCheck={false} onChange={(event) => update({ systemMac: event.target.value.trim() })} />}
        </Field>
        <Field name="deployment.islLag" label="LAG dùng cho ISL" issues={issues} hint="Dùng cùng một ID trên hai peer.">
          {(field) => <input {...field} value={links.id} maxLength={3} inputMode="numeric" autoComplete="off"
            onChange={(event) => update({ islLag: event.target.value.trim() })} />}
        </Field>
        <Field name="deployment.keepaliveMode" label="Đường keepalive" issues={issues}>
          {(field) => <select {...field} value={links.management ? 'management' : 'direct'}
            onChange={(event) => update({ keepaliveMode: event.target.value === 'management' ? 'management' : 'direct' })}>
            <option value="direct">Nối trực tiếp qua cổng riêng</option>
            <option value="management">Qua mạng quản trị OOB</option>
          </select>}
        </Field>
        {([['Primary', 'islA1', 'islA2', 'keepalivePortA', 'oobAddressA'],
          ['Secondary', 'islB1', 'islB2', 'keepalivePortB', 'oobAddressB']] as const).map(([side, first, second, keepalive, address], index) => {
          const peer = links.peers[index];
          return <fieldset key={side} className="network-row full-width">
            <legend>Đấu nối {side}</legend>
            <div className="form-grid">
              <PairSetupPortField name={first} label={`${side} · Đường ISL 1`} value={peer.isl[0]} ports={islPorts} issues={issues}
                onChange={(value) => update({ [first]: value })} />
              <PairSetupPortField name={second} label={`${side} · Đường ISL 2`} value={peer.isl[1]} ports={islPorts} issues={issues}
                onChange={(value) => update({ [second]: value })} />
              {links.management ? <Field name={`deployment.${address}`} label={`IPv4 mgmt của ${side}`} issues={issues}>
                {(field) => <input {...field} value={settings[address] ?? ''} maxLength={15} autoComplete="off" spellCheck={false}
                  onChange={(event) => update({ [address]: event.target.value.trim() })} />}
              </Field> : <PairSetupPortField name={keepalive} label={`Cổng keepalive của ${side}`} value={peer.keepalivePort}
                ports={directPorts.filter(({ name }) => !peer.isl.includes(name))} issues={issues}
                onChange={(value) => update({ [keepalive]: value })} />}
            </div>
          </fieldset>;
        })}
        {links.management ? <p className="field-hint full-width">Nhập hai IP mgmt đã cấu hình. Hai cổng mgmt cần kết nối qua mạng OOB riêng trong VRF mgmt.</p>
        : <div className="full-width">
          <Field name="deployment.keepalivePrimary" label="IPv4/31 keepalive của Primary" issues={issues}
            hint={pair ? `Secondary dùng ${pair.secondary}/31 trên cùng liên kết.` : 'Nhập IP được duyệt. Wizard tính địa chỉ cùng /31 cho Secondary.'}>
            {(field) => <input {...field} value={settings.keepalivePrimary} maxLength={18} autoComplete="off" spellCheck={false}
              onChange={(event) => update({ keepalivePrimary: event.target.value.trim() })} />}
          </Field>
        </div>}
      </div>
      {!settings.observation && <DeploymentReview name="prepReviewed" checked={settings.prepReviewed === true} issues={issues}
        onChange={(checked) => save({ ...settings, prepReviewed: checked ? true : undefined })}>
        Đã kiểm tra hai {device.model}{chassis ? `, chassis ${chassis}` : ''}, AOS-CX {device.version}.
        {profile?.family === '8325' ? ' Hai chassis cùng profile L3-agg hoặc L3-core.' : profile?.family === '8360' ? ' Hai chassis cùng profile.'
          : profile?.family === '6300' ? ' Cả hai switch đã khởi động với profile VSX.' : ''}
        {links.management ? ' Đã đối chiếu IP mgmt, đường OOB riêng và kết nối hai chiều.'
          : ' Cổng keepalive sẵn sàng và cáp đang rời.'}
        {' Hai switch mới, cổng ISL còn trống, cáp ISL và dữ liệu đang rời, có console và bản sao lưu.'}
      </DeploymentReview>}
      <div className="discovery-actions">
        {primary && <button className="button primary" type="button" onClick={() => downloadFile(primary)}>Tải setup Primary</button>}
        {secondary && <button className="button primary" type="button" onClick={() => downloadFile(secondary)}>Tải setup Secondary</button>}
        {checklist && <button className="button secondary" type="button" onClick={() => downloadFile(checklist)}>Tải bảng đấu dây và checklist</button>}
      </div>
      {requested && <p role="status" className="field-hint">Đã yêu cầu tải {requested}.</p>}
    </fieldset>
  );
}

function VsxNetwork({ device, settings, issues, feedback, save }: {
  device: DeviceCatalogEntry;
  settings: VsxInput;
  issues: Issues;
  feedback?: LiveSwitchFeedback;
  save: (settings: VsxInput) => void;
}) {
  type FieldKey = 'vlans' | 'primaryPorts' | 'secondaryPorts' | 'lags' | 'activeGateways';
  function editor(key: FieldKey, label: string, hint: string) {
    return <Field name={`deployment.${key}`} label={label} issues={issues} hint={hint}>
      {({ onPaste: _paste, onDrop: _drop, ...field }) => <textarea {...field} value={settings[key]} className="cli-editor"
        rows={3} spellCheck={false} onChange={(event) => save(updateVsxNetwork(settings, { [key]: event.target.value }))} />}
    </Field>;
  }
  return (
    <fieldset className="network-row baseline-services stackwise-evidence">
      <legend>Thiết kế VLAN và cổng VSX</legend>
      <PairedSwitchBatchPlanner device={device} settings={settings} feedback={feedback} />
      <div className="form-grid baseline-form">
        <div className="full-width">
          {editor('vlans', 'VLAN dùng chung', 'Mỗi dòng ID và tên. Ví dụ 20 USERS. Hai peer dùng cùng danh sách VLAN.')}
        </div>
        {(['primary', 'secondary'] as const).map((role) => {
          const primary = role === 'primary';
          const roleLabel = primary ? 'Primary' : 'Secondary';
          const key = primary ? 'primaryPorts' : 'secondaryPorts';
          return <div key={role} className="full-width" role="group" aria-label={`Cổng ${roleLabel}`}>
            <p className="field-hint"><strong>{roleLabel}</strong></p>
            {editor(key, `Cổng riêng trên ${roleLabel}`, 'Ví dụ 1-12 access 20 hoặc 13-16 trunk 20 tagged 20,30. Dùng shutdown để tắt cổng đã chọn.')}
          </div>;
        })}
        <div className="full-width">
          {editor('lags', 'Multi-chassis LAG', 'Mỗi dòng ghi ID, mode, cổng Primary, cổng Secondary và VLAN. Ví dụ 10 active 1-2 3-4 trunk 20 tagged 20,30.')}
        </div>
        <div className="full-width">{editor('activeGateways', 'Active Gateway IPv4 (tùy chọn)',
          'Ví dụ 20 192.0.2.2/24 192.0.2.3/24 192.0.2.1 02:00:00:20:00:01. Các SVI định tuyến trong VRF default. Đối chiếu phân đoạn và ACL theo thiết kế.')}</div>
      </div>
    </fieldset>
  );
}

function VsxEvidence({ device, hostname, settings, issues, save }: {
  device: DeviceCatalogEntry;
  hostname: string;
  settings: VsxInput;
  issues: Issues;
  save: (settings: VsxInput) => void;
}) {
  const review = useRef<HTMLInputElement>(null);
  const observation = settings.observation;
  const blankPair = observation?.primaryLags === 0 && observation.secondaryLags === 0;
  const links = vsxLinks(device, settings);
  const profile = vsxProfile(device);
  const lagName = integerInRange(links.id, 1, 256) ? `LAG ${links.id}` : 'ISL';
  return (
    <fieldset className="network-row baseline-services stackwise-evidence">
      <legend>Xác minh hai peer VSX</legend>
      <p className="field-hint">Chạy hai lệnh từ cùng một phiên console và dán hai kết quả. Wizard kiểm tra ISL, keepalive và vai trò ở cả hai phía.</p>
      <TopologyObservation issues={issues} commands={[vsxBriefCommand, vsxBriefPeerCommand]} label="Kết quả hai lệnh show vsx brief"
        readLabel="Đọc trạng thái VSX" maxLength={vsxObservationMaxLength} observed={Boolean(observation)} nextInput={review}
        clear={() => {
          if (observation || settings.prepReviewed) save({ ...settings, observation: undefined, prepReviewed: undefined, reviewed: undefined });
        }}
        read={(text) => {
          const result = readVsxObservation(text, { primary: hostname, secondary: settings.peerHostname });
          if ('error' in result) return result.error;
          save({ ...settings, observation: result, prepReviewed: undefined, reviewed: undefined });
        }}>
        <details className="catalog">
          <summary>Lệnh đối chiếu ISL và keepalive</summary>
          <ReadonlyCommands commands={['show vsx configuration inter-switch-link', 'show vsx configuration inter-switch-link vsx-peer',
            'show vsx configuration keepalive', 'show vsx configuration keepalive vsx-peer', 'show lacp aggregates',
            ...(links.management ? ['show interface mgmt'] : [])]} />
        </details>
        {observation && <p className="field-hint" role="status">
          Cả hai peer In-Sync và Keepalive-Established · Primary có {observation.primaryLags} MC-LAG, Secondary có {observation.secondaryLags}.
        </p>}
        {blankPair && <DeploymentReview name="reviewed" issues={issues} checked={settings.reviewed === true} inputRef={review}
          onChange={(checked) => save({ ...settings, reviewed: checked ? true : undefined })}>
          Đã lấy hai kết quả từ đúng cặp và đối chiếu hai serial, hostname, phiên bản, system MAC, {lagName} và hai cổng ISL {profile?.islSpeed ?? 100}G đã chọn trên từng peer.
          {profile?.family === '8325' ? ' Hai chassis cùng profile L3-agg hoặc L3-core.' : profile?.family === '8360' ? ' Hai chassis cùng profile.'
            : profile?.family === '6300' ? ' Hai switch đang chạy profile VSX. Đã đối chiếu dung lượng MC-LAG, VLAN và SVI.' : ''}
          {' Đã so hai IPv4 keepalive trong VRF '}{links.vrf}, các cổng, LAG và SVI của thiết kế. Có console, checkpoint và cáp dữ liệu đang rời.
        </DeploymentReview>}
      </TopologyObservation>
    </fieldset>
  );
}

function NexusVpcSetup({ device, settings, issues, files, save }: {
  device: DeviceCatalogEntry;
  settings: NexusVpcInput;
  issues: Issues;
  files: ExportFile[];
  save: (settings: NexusVpcInput) => void;
}) {
  const [requested, setRequested] = useState('');
  const pair = vpcKeepalivePair(settings.keepalivePrimary);
  const links = vpcLinks(settings, device);
  const peerPorts = vpcPeerLinkCandidates(device);
  const keepalivePorts = vpcKeepaliveCandidates(device);
  const linkName = integerInRange(links.id, 1, 4096) ? `Po${links.id}` : 'peer-link';
  function edit(patch: VpcLinkSelection & Partial<Pick<NexusVpcInput, 'peerHostname' | 'domainId' | 'keepalivePrimary'>>) {
    save({ ...settings, ...patch, prepReviewed: undefined, observation: undefined, reviewed: undefined });
    setRequested('');
  }
  function portField(name: keyof VpcLinkSelection, label: string, value: string, ports: DeviceCatalogEntry['ports']) {
    return <PairSetupPortField key={name} name={name} label={label} value={value} ports={ports}
      issues={issues} onChange={(next) => edit({ [name]: next })} />;
  }
  function action(name: string, label: string, variant: 'primary' | 'secondary') {
    const file = files.find((entry) => entry.name === name);
    return file && <button key={name} type="button" className={`button ${variant}`} onClick={() => {
      download(name, new Blob([file.text], { type: 'text/plain;charset=utf-8' }));
      setRequested(name);
    }}>{label}</button>;
  }
  return (
    <fieldset className="network-row baseline-services stackwise-evidence">
      <legend>Dựng cặp Nexus vPC</legend>
      <p className="field-hint">Chọn hai cổng 100 GbE native trên mỗi peer. Nối cổng cùng số đường theo bảng đấu dây trong checklist.</p>
      <div className="form-grid deployment-assignment">
        <Field name="deployment.peerHostname" label="Hostname peer B" issues={issues}>
          {(field) => <input {...field} value={settings.peerHostname} maxLength={24} autoComplete="off" spellCheck={false}
            onChange={(event) => edit({ peerHostname: event.target.value })} />}
        </Field>
        <Field name="deployment.domainId" label="vPC Domain ID" issues={issues} hint="Từ 1 đến 1000, duy nhất trong miền Layer 2 liền kề.">
          {(field) => <input {...field} value={settings.domainId} maxLength={4} inputMode="numeric" autoComplete="off"
            onChange={(event) => edit({ domainId: event.target.value.trim() })} />}
        </Field>
        <Field name="deployment.peerLinkId" label="Port-channel của peer-link" issues={issues} hint="Dùng cùng ID trên hai peer.">
          {(field) => <input {...field} value={links.id} maxLength={4} inputMode="numeric" autoComplete="off"
            onChange={(event) => edit({ peerLinkId: event.target.value.trim() })} />}
        </Field>
        <Field name="deployment.keepaliveMode" label="Đường keepalive" issues={issues}>
          {(field) => <select {...field} value={links.management ? 'management' : 'direct'}
            onChange={(event) => edit({ keepaliveMode: event.target.value === 'management' ? 'management' : 'direct' })}>
            <option value="direct">Nối trực tiếp qua cổng riêng</option>
            <option value="management">Qua mạng quản trị OOB</option>
          </select>}
        </Field>
        {([['A', 'peerLinkA1', 'peerLinkA2', 'keepalivePortA', 'oobAddressA'],
          ['B', 'peerLinkB1', 'peerLinkB2', 'keepalivePortB', 'oobAddressB']] as const).map(([side, first, second, keepalive, address], index) => {
          const peer = links.peers[index];
          const linkChoices = (other: string) => peerPorts.filter(({ name }) => name !== other && name !== peer.keepalivePort);
          const keepaliveChoices = keepalivePorts.filter(({ name }) => !peer.linkPorts.includes(name));
          return <fieldset key={side} className="network-row full-width">
            <legend>Đấu nối peer {side}</legend>
            <div className="form-grid">
              {portField(first, `Peer ${side} · Đường peer-link 1`, peer.linkPorts[0], linkChoices(peer.linkPorts[1]))}
              {portField(second, `Peer ${side} · Đường peer-link 2`, peer.linkPorts[1], linkChoices(peer.linkPorts[0]))}
              {links.management ? <Field name={`deployment.${address}`} label={`IPv4 mgmt0 peer ${side}`} issues={issues}>
                {(field) => <input {...field} value={settings[address] ?? ''} maxLength={15} autoComplete="off" spellCheck={false}
                  onChange={(event) => edit({ [address]: event.target.value.trim() })} />}
              </Field> : portField(keepalive, `Cổng keepalive peer ${side}`, peer.keepalivePort, keepaliveChoices)}
            </div>
          </fieldset>;
        })}
        {links.management ? <p className="field-hint full-width">Dùng hai IP mgmt0 đã cấu hình. Hai peer cần kết nối qua switch OOB riêng trong VRF management.</p>
        : <div className="full-width">
          <Field name="deployment.keepalivePrimary" label="IPv4/31 keepalive của peer A" issues={issues}
            hint={pair ? `Peer B dùng ${pair.peer}/31 trên cùng liên kết.` : 'Nhập một IP được cấp. Wizard tính đầu còn lại.'}>
            {(field) => <input {...field} value={settings.keepalivePrimary} maxLength={18} autoComplete="off" spellCheck={false}
              onChange={(event) => edit({ keepalivePrimary: event.target.value.trim() })} />}
          </Field>
          <p className="field-hint">Kết nối keepalive qua {vpcKeepaliveCable(device.model)}.</p>
        </div>}
      </div>
      {!settings.observation && <DeploymentReview name="prepReviewed" issues={issues} checked={settings.prepReviewed === true}
        onChange={(checked) => save({ ...settings, prepReviewed: checked ? true : undefined })}>
        Hai switch {device.model} mới cùng NX-OS {device.version}. Cổng peer-link đã chọn sẵn sàng ở chế độ native 100G.
        {links.management ? ` ${linkName} còn trống. Đã đối chiếu IP mgmt0, đường OOB độc lập và kết nối hai chiều trong VRF management.`
          : ` Cổng keepalive, ${linkName} và VRF VPCKA còn trống. Cáp keepalive đang rời.`}
        {' Có console và checkpoint. Cáp peer-link và dữ liệu đang rời.'}
      </DeploymentReview>}
      <div className="discovery-actions">
        {action(vpcSetupFiles[0], 'Tải setup peer A', 'primary')}
        {action(vpcSetupFiles[1], 'Tải setup peer B', 'primary')}
        {action('review-checklist.md', 'Tải bảng đấu dây và checklist', 'secondary')}
      </div>
      {requested && <p role="status" className="field-hint">Đã yêu cầu tải {requested}.</p>}
    </fieldset>
  );
}

function NexusVpcNetwork({ device, settings, issues, feedback, save }: {
  device: DeviceCatalogEntry;
  settings: NexusVpcInput;
  issues: Issues;
  feedback?: LiveSwitchFeedback;
  save: (settings: NexusVpcInput) => void;
}) {
  type DesignField = 'vlans' | 'primaryPorts' | 'secondaryPorts' | 'lags' | 'gateways';
  function editor(key: DesignField, label: string, hint: string) {
    return <Field name={`deployment.${key}`} label={label} issues={issues} hint={hint}>
      {({ onPaste: _paste, onDrop: _drop, ...field }) => <textarea {...field} value={settings[key]} className="cli-editor"
        rows={3} spellCheck={false} onChange={(event) => save({ ...settings, [key]: event.target.value, reviewed: undefined })} />}
    </Field>;
  }
  return (
    <fieldset className="network-row baseline-services stackwise-evidence">
      <legend>Thiết kế VLAN và cổng vPC</legend>
      <PairedSwitchBatchPlanner device={device} settings={settings} feedback={feedback} />
      <div className="form-grid baseline-form">
        <div className="full-width">
          {editor('vlans', 'VLAN chung của cặp vPC', 'Mỗi dòng ID,TÊN. Ví dụ 20,USERS. Các VLAN này được thêm vào peer-link trên cả hai switch.')}
          <DeploymentReview name="stpRoot" issues={issues} checked={settings.stpRoot}
            onChange={(stpRoot) => save({ ...settings, stpRoot, reviewed: undefined })}>
            Đặt STP priority khi thiết kế dùng cặp này làm root. Ưu tiên peer A trước peer B.
          </DeploymentReview>
        </div>
        {([['Peer A', 'primaryPorts'], ['Peer B', 'secondaryPorts']] as const).map(([peer, portKey]) => {
          return <div key={portKey} className="full-width" role="group" aria-label={`Cổng ${peer} Nexus`}>
            <p className="field-hint"><strong>{peer}</strong></p>
            {editor(portKey, `Cổng riêng ${peer}`, 'Ví dụ 1-12,access,20 hoặc 13-16,trunk,20+30,30. Dùng 17-18,shutdown để tắt dải cổng.')}
          </div>;
        })}
        <div className="full-width">
          {editor('lags', 'Nhóm LACP qua hai peer vPC', 'Ví dụ 10,active,1-2,3-4,trunk,20+30,30. Với switch phía dưới ngoài dòng Cisco Nexus, dùng active/non-nexus.')}
        </div>
        <div className="full-width">{editor('gateways', 'Gateway IPv4 HSRPv2 (tùy chọn)',
          'Ví dụ 20,192.0.2.2/24,192.0.2.3/24,192.0.2.1. Nhập VLAN, SVI peer A, SVI peer B và IP ảo. Các SVI định tuyến trong VRF default. Đối chiếu phân đoạn theo thiết kế.')}</div>
      </div>
    </fieldset>
  );
}

function NexusVpcEvidence({ device, hostname, settings, issues, save }: {
  device: DeviceCatalogEntry;
  hostname: string;
  settings: NexusVpcInput;
  issues: Issues;
  save: (settings: NexusVpcInput) => void;
}) {
  const review = useRef<HTMLInputElement>(null);
  const links = vpcLinks(settings, device);
  const linkName = integerInRange(links.id, 1, 4096) ? `Po${links.id}` : 'peer-link';
  const observation = settings.observation;
  const empty = observation && observation.aCount === 0 && observation.bCount === 0;
  return (
    <fieldset className="network-row baseline-services stackwise-evidence">
      <legend>Xác minh cặp Nexus vPC</legend>
      <p className="field-hint">Dán hai kết quả <code>show vpc brief</code>. Khi chỉ chép phần output, dán peer A trước rồi peer B.</p>
      <TopologyObservation issues={issues} commands={[vpcBriefCommand]} label="Kết quả show vpc brief trên hai peer"
        readLabel="Đọc trạng thái Nexus vPC" maxLength={vpcObservationMaxLength} observed={Boolean(observation)} nextInput={review}
        clear={() => {
          if (observation) save({ ...settings, observation: undefined, prepReviewed: undefined, reviewed: undefined });
        }}
        read={(text) => {
          const result = readVpcObservation(text, { hostname, peerHostname: settings.peerHostname,
            domainId: settings.domainId, peerLinkId: links.id });
          if ('error' in result) return result.error;
          save({ ...settings, observation: result, prepReviewed: undefined, reviewed: undefined });
        }}>
        <details className="catalog"><summary>Lệnh đối chiếu cổng và keepalive</summary><ReadonlyCommands commands={vpcLinkCommands(settings, device)} /></details>
        {observation && <p role="status" className="field-hint">
          {linkName} Up · Primary {observation.primary === 'a' ? hostname : settings.peerHostname} · Peer A có {observation.aCount} vPC, peer B có {observation.bCount}.
        </p>}
        {empty && <DeploymentReview name="reviewed" issues={issues} checked={settings.reviewed === true} inputRef={review}
          onChange={(checked) => save({ ...settings, reviewed: checked ? true : undefined })}>
          Đã đối chiếu hai hostname, serial, NX-OS, {linkName} và hai cổng 100G đã chọn trên từng peer, trạng thái LACP (P).
          Kiểm tra hai IP keepalive, VRF {links.vrf} và {linkName} chỉ cho phép VLAN 1.
          Kiểm tra cổng, VLAN, ID port-channel và SVI dự kiến. Cáp dữ liệu đang rời.
        </DeploymentReview>}
      </TopologyObservation>
    </fieldset>
  );
}

function PanosHaSetup({ device, hostname, settings, platform, pendingRows, issues, files, setupPlanned, save }: {
  device: DeviceCatalogEntry;
  hostname: string;
  settings: PanosHaInput;
  platform: ProjectInput['platform'];
  pendingRows?: readonly PanosEntryRow[];
  issues: Issues;
  files: ExportFile[];
  setupPlanned: boolean;
  save: (settings: PanosHaInput) => void;
}) {
  const [requested, setRequested] = useState('');
  const vm = usesPanosVmHa(device);
  const web = usesPanosWebHa(device);
  const webRows = web && setupPlanned ? panosWebHaRows(device, settings) : [];
  const profile = panosHaProfile(device, settings);
  const mgtBackup = profile.links[1].addressing === 'mgt';
  const commonPorts = vm ? panosVmHaPreparedPorts(device, settings) : undefined;
  const { a, b } = settings.vmPreparation ?? {};
  const vmBeforeJoin = a?.phase === 'before-join' && !a.role && b?.phase === 'before-join' && !b.role;
  const pairObserved = Boolean(settings.observation || a?.phase === 'joined' || b?.phase === 'joined');
  const planned = profile.useManagement ? panosPlannedDataPorts(platform, pendingRows) : undefined;
  const dataPorts = vm ? device.ports.filter(({ physical }) => physical).map(({ name }) => name) : panosBranchHaPorts(device);
  type TextField = 'peerHostname' | 'groupId' | 'managementA' | 'managementB' | 'gatewayA' | 'gatewayB' |
    'ha1A' | 'ha1BackupA' | 'ha2A' | 'priorityA' | 'priorityB';
  type PortField = 'ha1BackupPort' | 'ha2Port' | 'vmHa1BackupPort' | 'vmHa2Port';
  type Editable = TextField | 'heartbeatBackup' | PortField;
  function edit(patch: Partial<Pick<PanosHaInput, Editable>>) {
    save({ ...settings, ...patch, prepReviewed: undefined, observation: undefined, reviewed: undefined });
    setRequested('');
  }
  function dataLink(name: PortField, index: 1 | 2) {
    const link = profile.links[index];
    const other = profile.links[index === 1 ? 2 : 1].port;
    return <Field key={name} name={`deployment.${name}`} label={`${vm ? 'vNIC' : 'Cổng'} ${link.name}`} issues={issues}
      hint={commonPorts ? 'Đã lọc theo cổng xuất hiện trên cả hai VM.'
        : vm ? 'Chọn theo sơ đồ. Wizard kiểm tra lại sau khi đọc hai console.' : undefined}>
      {(field) => <select {...field} value={link.port} onChange={(event) => edit({ [name]: event.target.value })}>
        <option value="">{vm ? 'Chọn vNIC' : 'Chọn cổng RJ45'}</option>
        {dataPorts.filter((port) => !commonPorts || commonPorts.has(port) || port === link.port)
          .map((port) => <option key={port} value={port} disabled={port === other || planned?.has(port) || Boolean(commonPorts && !commonPorts.has(port))}>
            {port}{planned?.has(port) ? ' · đã dùng cho dữ liệu' : commonPorts && !commonPorts.has(port) ? ' · thiếu trên một VM' : ''}
          </option>)}
      </select>}
    </Field>;
  }
  function entry(name: TextField, label: string, hint?: string, fallback = '') {
    const priority = name === 'priorityA' || name === 'priorityB';
    const numerical = name === 'groupId' || priority;
    const value = settings[name] ?? fallback;
    return <Field name={`deployment.${name}`} label={label} hint={hint} issues={issues}>
      {(field) => <input {...field} value={value} inputMode={numerical ? 'numeric' : 'text'}
        maxLength={numerical ? 3 : name === 'peerHostname' ? 24 : 18} autoComplete="off" spellCheck={false}
        readOnly={pairObserved && priority && integerInRange(value, 0, 255)}
        onChange={(event) => edit({ [name]: event.target.value.trim() })} />}
    </Field>;
  }
  function downloadAction(file: ExportFile, label: string, className: string) {
    return <button key={file.name} className={`button ${className}`} type="button" onClick={() => {
      download(file.name, new Blob([file.text], { type: 'text/plain;charset=utf-8' }));
      setRequested(file.name);
    }}>{label}</button>;
  }
  const checklist = files.find(({ name }) => name === 'review-checklist.md');
  return (
    <fieldset className="network-row baseline-services stackwise-evidence">
      <legend>Dựng cặp Palo Alto HA</legend>
      <p className="field-hint">Hai {device.model} · PAN-OS {device.version} · Node A {hostname || 'chưa đặt hostname'}</p>
      <div className="form-grid deployment-assignment">
        {entry('peerHostname', 'Hostname node B')}
        {entry('groupId', 'Group ID', 'Từ 1 đến 63. Dùng ID riêng cho cặp trong cùng miền Layer 2.')}
        {entry('managementA', 'IPv4/CIDR MGT node A', profile.opticalManagement && `Cổng MGT ${profile.opticalManagement} trên mạng OOB.`)}
        {entry('managementB', 'IPv4/CIDR MGT node B', profile.opticalManagement && `Cổng MGT ${profile.opticalManagement} trên mạng OOB.`)}
        {entry('gatewayA', 'Gateway MGT node A')}
        {entry('gatewayB', 'Gateway MGT node B', 'Để trống nếu dùng chung gateway với node A.')}
      </div>
      <p className="field-hint">{vm
        ? 'HA1 dùng MGT qua mạng OOB. Dành một mạng ảo riêng cho HA1 Backup và một miền Layer 2 riêng cho HA2.'
        : mgtBackup
        ? 'Nối trực tiếp hai cổng chuyên dụng HA1 và HA2 bằng RJ45. HA1 Backup dùng IP MGT của peer qua OOB. HA2 dùng Ethernet Layer 2.'
        : profile.useManagement
        ? web
          ? `HA1 dùng MGT qua OOB. Dùng cùng hai cổng RJ45 trên cả hai node.${device.model === 'PA-555-POE' ? ' Tắt PoE trên hai cổng HA đã chọn ở cả hai node.' : ''}`
          : 'HA1 dùng MGT qua OOB. Chọn hai cổng RJ45 nối trực tiếp, cùng số cổng ở hai node. Cổng 1–2, cổng combo và cổng PoE dành cho thiết kế mạng.'
        : profile.transport === 'ethernet'
        ? `Nhập IPv4 /30 của node A cho HA1 và HA1 Backup. Wizard tính IP node B. Nối trực tiếp HSCI ↔ HSCI bằng ${profile.links[2].cable}. HA2 dùng Ethernet.`
        : 'Nhập IPv4 host /30 của node A cho mỗi dây nối trực tiếp. Wizard tính IP đầu còn lại.'}</p>
      <div className="form-grid deployment-assignment">
        {profile.useManagement && dataLink(vm ? 'vmHa1BackupPort' : 'ha1BackupPort', 1)}
        {profile.useManagement && dataLink(vm ? 'vmHa2Port' : 'ha2Port', 2)}
        {profile.links.filter(({ addressing }) => addressing === 'pair').map(({ key, name, port, cable }) => {
          const pair = panosHaLinkPair(settings[key]);
          const label = panosHaPortLabel(port);
          return <div key={key} className="full-width">
            {entry(key, `IPv4/30 ${name} của node A`, `${label} ↔ ${label} · ${cable}${pair ? ` · Node B ${pair.peer}/30` : ''}`)}
          </div>;
        })}
      </div>
      <details key="ha-options" className="catalog switch-tool" id="panos-ha-options">
        <summary>Priority và tùy chọn HA</summary>
        <p className="field-hint">Priority dùng khi dựng cặp. Giá trị 0–255, số nhỏ hơn được ưu tiên. Preemption tắt. Wizard lấy vai trò Active từ trạng thái của cặp.</p>
        <div className="form-grid deployment-assignment">
          {entry('priorityA', 'Device Priority node A', undefined, panosHaDefaultPriorities[0])}
          {entry('priorityB', 'Device Priority node B', undefined, panosHaDefaultPriorities[1])}
        </div>
        {((!profile.useManagement && !mgtBackup) || settings.heartbeatBackup) && <DeploymentReview name="heartbeatBackup" issues={issues} checked={settings.heartbeatBackup}
          onChange={(heartbeatBackup) => edit({ heartbeatBackup })}>
          {profile.useManagement ? 'Heartbeat bổ sung qua MGT. Bỏ chọn để dùng MGT làm HA1 chính.'
            : mgtBackup ? 'Bỏ chọn heartbeat bổ sung để dùng HA1 Backup qua MGT.'
              : 'Bật heartbeat bổ sung qua MGT. Mạng OOB và danh sách IP được phép trên hai MGT cho phép ICMP và TCP/28771 giữa hai node.'}
        </DeploymentReview>}
      </details>
      {web && <div className="catalog">
        <p className="field-hint">Sao chép CLI thiết lập MGT của từng node tại Xem trước. {profile.useManagement
          ? 'Sau khi commit và kiểm tra MGT, đặt hai cổng đã chọn thành HA tại Network → Interfaces → Ethernet.'
          : 'Dùng HA1-A, HA1-B và HSCI theo sơ đồ đấu dây.'}</p>
        {webRows.length > 0 && <>
          <p className="field-hint">Nhập các giá trị bên dưới tại Device → High Availability. Bật Enable HA Pair, chọn Active Passive, bật Enable Config Sync và Enable Session Synchronization. Tắt Preemptive và đặt Heartbeat Backup theo bảng.</p>
          <div className="catalog-table" tabIndex={0} role="region" aria-label="Thông số HA trong Web UI">
            <table aria-label="Thiết lập HA theo node">
              <thead><tr><th scope="col">Trường PAN-OS</th><th scope="col">Node A</th><th scope="col">Node B</th></tr></thead>
              <tbody>{webRows.map(([label, a, b]) => <tr key={label}>
                <th scope="row">{label}</th><td><code>{a}</code></td><td><code>{b}</code></td>
              </tr>)}</tbody>
            </table>
          </div>
        </>}
      </div>}
      {vm && <PanosVmCapture key="preparation" beforeJoin device={device} hostname={hostname} settings={settings} issues={issues} save={save} />}
      {!settings.observation && (!vm || (commonPorts && vmBeforeJoin)) &&
        <DeploymentReview name="prepReviewed" issues={issues} checked={settings.prepReviewed === true}
        onChange={(checked) => save({ ...settings, prepReviewed: checked ? true : undefined })}>
        {vm ? `Hai VM mới, HA đang tắt. Đã kiểm tra cổng HA trống và đối chiếu MAC/PCI với ${device.hypervisor === 'ESXi' ? 'port group trên ESXi 8.0 (VMXNET3)' : 'bridge trên KVM RHEL 9.6 (Virtio)'}. Hai máy có cùng tài nguyên, license, content, plugin và Packet I/O mode. Đã cách ly dataplane, kiểm tra candidate và lưu snapshot riêng.`
          : <>Đã kiểm tra hai firewall mới cùng model, firmware, license và content. {profile.checkZtp && 'Khởi động Standard Mode. '}Quản lý cục bộ, một VSYS và virtual router truyền thống.
            Có console riêng, snapshot, IP MGT đã cấp và cáp HA, dataplane đang rời.
            {profile.useManagement && ` Đã kiểm tra ${profile.links[1].port} và ${profile.links[2].port} còn trống và đối chiếu kết nối giữa hai IP MGT cùng các quyền HA1 trong mạng OOB.`}
            {mgtBackup && ' Đã đối chiếu đấu nối HA1, HA2 và đường HA1 Backup giữa hai IP MGT qua OOB.'}
          </>}
      </DeploymentReview>}
      {vm && vmBeforeJoin && a && b && <p className="field-hint">
        Console A <code>{a.hostname}</code> · MGT <code>{a.managementMac}</code> → <strong>{hostname || 'Node A'}</strong><br />
        Console B <code>{b.hostname}</code> · MGT <code>{b.managementMac}</code> → <strong>{settings.peerHostname || 'Node B'}</strong>
      </p>}
      <div className="discovery-actions">
        {panosHaSetupFiles.map((name, index) => {
          const file = files.find((entry) => entry.name === name);
          return file && downloadAction(file, `Tải ${web ? 'CLI quản trị' : 'candidate'} node ${index === 0 ? 'A' : 'B'}`, 'primary');
        })}
        {checklist && downloadAction(checklist, 'Tải sơ đồ đấu dây và checklist', 'secondary')}
      </div>
      {requested && <p role="status" className="field-hint">Đã yêu cầu tải {requested}.</p>}
    </fieldset>
  );
}

function PanosVmCapture({ device, hostname, settings, issues, save, beforeJoin = false }: {
  device: DeviceCatalogEntry;
  hostname: string;
  settings: PanosHaInput;
  issues: Issues;
  save: (settings: PanosHaInput) => void;
  beforeJoin?: boolean;
}) {
  const [captures, setCaptures] = useState({ a: '', b: '' });
  const [error, setError] = useState<{ side?: 'a' | 'b'; message: string }>();
  const aField = useRef<HTMLTextAreaElement>(null);
  const bField = useRef<HTMLTextAreaElement>(null);
  const review = useRef<HTMLInputElement>(null);
  const focusNext = useRef(false);
  const { a, b } = settings.vmPreparation ?? {};
  const prepared = beforeJoin ? a && b : settings.observation?.vm;
  const activeName = settings.observation?.active === 'a' ? hostname : settings.peerHostname;
  const profile = panosHaProfile(device, settings);
  useLayoutEffect(() => {
    if (prepared && focusNext.current) {
      const target = beforeJoin ? document.getElementById('field-deployment.prepReviewed') : review.current;
      if (target) {
        target.focus();
        focusNext.current = false;
      }
    }
  }, [beforeJoin, prepared]);

  function clear() {
    setError(undefined);
    if (beforeJoin) {
      save({ ...settings, vmPreparation: undefined, prepReviewed: undefined, observation: undefined, reviewed: undefined });
    } else if (settings.observation || settings.prepReviewed) {
      save({ ...settings, prepReviewed: undefined, observation: undefined, reviewed: undefined });
    }
  }

  function read() {
    function rejected(message: string, side?: 'a' | 'b') {
      setError({ message, side });
      (side === 'b' ? bField : aField).current?.focus();
    }
    if (beforeJoin) {
      const first = readPanosVmHaObservation(captures.a, device);
      if ('error' in first) return rejected(first.error, 'a');
      const second = readPanosVmHaObservation(captures.b, device);
      if ('error' in second) return rejected(second.error, 'b');
      const problem = panosVmHaPairError(first.observation, second.observation);
      if (problem) return rejected(problem, 'b');
      if (first.observation.role || second.observation.role) {
        return rejected('Hai node đã có vai trò HA. Dùng phần xác minh cặp sau khi ghép.', first.observation.role ? 'a' : 'b');
      }
      save({ ...settings, vmPreparation: { a: first.observation, b: second.observation },
        prepReviewed: undefined, observation: undefined, reviewed: undefined });
    } else {
      const observed = readPanosVmHaPair(captures, device, settings, hostname);
      if ('error' in observed) return rejected(observed.error, observed.side);
      save({ ...settings, vmPreparation: observed.preparation, observation: observed.observation, prepReviewed: undefined, reviewed: undefined });
    }
    setCaptures({ a: '', b: '' });
    setError(undefined);
    focusNext.current = true;
  }

  return <><details className="catalog switch-tool" open={beforeJoin && !prepared && !settings.observation ? true : undefined}>
    <summary>{beforeJoin ? 'Đọc hai VM trước khi ghép' : 'Đọc trạng thái cặp VM đã ghép'}
      {beforeJoin && a && b && <small> · {a.phase === 'joined' ? 'Đã ghép' : `Đã đọc ${a.ports.length - 1} cổng dataplane mỗi VM`}</small>}</summary>
    <p className="field-hint">Chạy <code>set cli pager off</code> trên từng console. Sao chép từ dòng <code>show system info</code> đến dấu nhắc cuối.
      {!beforeJoin && ' Khi mở lại bản nháp của cặp đã ghép, dùng trực tiếp nhóm ba lệnh dưới đây.'}</p>
    <ReadonlyCommands commands={beforeJoin ? panosVmHaCommands : [...panosVmHaCommands, panosHaStateCommand]} />
    <form onSubmit={(event) => { event.preventDefault(); if (captures.a.trim() && captures.b.trim()) read(); }}>
      <div className="form-grid deployment-assignment">
        {(['a', 'b'] as const).map((side) => {
          const name = beforeJoin ? `deployment.vmPreparation.${side}` : side === 'a' ? 'deployment.observation' : 'deployment.vmJoinedB';
          const fieldIssues: Issues = error?.side === side ? [
            { path: name, message: error.message, section: 'interfaces', severity: 'error' },
          ] : issues;
          return <Field key={side} name={name} label={`Kết quả ${beforeJoin ? 'chuẩn bị' : 'HA'} node ${side.toUpperCase()}`} issues={fieldIssues}>
            {({ onPaste: _paste, onDrop: _drop, ...field }) => <textarea {...field} ref={side === 'a' ? aField : bField}
              className="cli-editor" rows={4} maxLength={panosVmHaObservationMaxLength + 1} spellCheck={false} value={captures[side]}
              onChange={(event) => {
                setCaptures((previous) => ({ ...previous, [side]: event.target.value }));
                if (prepared || (!beforeJoin && settings.prepReviewed)) clear();
                else setError(undefined);
              }} />}
          </Field>;
        })}
      </div>
      {error && !error.side && <p role="alert" className="field-errors">{error.message}</p>}
      <div className="discovery-actions">
        <button className="button secondary" type="submit" disabled={!captures.a.trim() || !captures.b.trim()}>
          {beforeJoin ? 'Đọc ánh xạ vNIC hai VM' : 'Xác minh Active và vNIC'}
        </button>
        {prepared && <button className="button secondary" type="button" onClick={() => { clear(); aField.current?.focus(); }}>
          {beforeJoin ? 'Xóa ánh xạ đã đọc' : 'Xóa xác minh Active'}
        </button>}
      </div>
    </form>
    {beforeJoin && a && b && <details className="catalog deployment-assignment">
      <summary>Xem MAC và PCI-ID của các vNIC HA</summary>
      <div className="catalog-table" tabIndex={0} role="region" aria-label="Ánh xạ vNIC HA của hai VM">
        <table>
          <thead><tr><th scope="col">Đường</th><th scope="col">Node A</th><th scope="col">Node B</th></tr></thead>
          <tbody>{profile.links.map(({ name, port }) => <tr key={name}>
            <th scope="row">{name} · <code>{port || 'chưa chọn'}</code></th>
            {[a, b].map(({ serial, ports }) => {
              const mapped = ports.find(({ name }) => name === port);
              return <td key={serial}>{mapped ? <><code>{mapped.mac}</code><br /><small>{mapped.basePort} · {mapped.pciId}</small></> : 'Chưa thấy vNIC'}</td>;
            })}
          </tr>)}</tbody>
        </table>
      </div>
    </details>}
  </details>
    {!beforeJoin && settings.observation?.vm && <>
      <p className="field-hint" role="status">Active {activeName} · Hai VM đã đồng bộ cấu hình và trạng thái qua HA2.</p>
      <DeploymentReview name="reviewed" issues={issues} checked={settings.reviewed === true} inputRef={review}
        onChange={(checked) => save({ ...settings, reviewed: checked ? true : undefined })}>
        Đã đối chiếu Dashboard HA và MAC với mạng ảo hai host, gồm HA2 keepalive Up. Cổng dữ liệu sẵn sàng, candidate sạch và đã lưu snapshot hai node. Nếu cấu hình audit, đã kiểm tra Syslog Server Profile trên cả hai.
      </DeploymentReview>
    </>}
  </>;
}

function PanosHaEvidence({ device, hostname, settings, issues, save }: {
  device: DeviceCatalogEntry;
  hostname: string;
  settings: PanosHaInput;
  issues: Issues;
  save: (settings: PanosHaInput) => void;
}) {
  const review = useRef<HTMLInputElement>(null);
  const observation = settings.observation;
  const { useManagement, links, transport } = panosHaProfile(device, settings);
  const mgtBackup = links[1].addressing === 'mgt';
  const activeName = observation?.active === 'a' ? hostname : settings.peerHostname;
  return (
    <fieldset className="network-row baseline-services stackwise-evidence">
      <legend>Xác minh cặp Palo Alto HA</legend>
      <p className="field-hint">Chạy <code>set cli pager off</code> trên từng node rồi dán hai kết quả <code>{panosHaStateCommand}</code> sau khi ghép và đồng bộ. Giữ dấu nhắc chứa hostname và phần thụt đầu dòng.</p>
      <TopologyObservation issues={issues} commands={[panosHaStateCommand]}
        label="Kết quả show high-availability all trên hai node" readLabel="Đọc trạng thái Palo Alto HA"
        maxLength={panosHaObservationMaxLength} observed={Boolean(observation)} nextInput={review}
        clear={() => {
          if (observation) save({ ...settings, observation: undefined, prepReviewed: undefined, reviewed: undefined });
        }}
        read={(text) => {
          const ha1 = mgtBackup ? panosHaLinkPair(settings.ha1A) : undefined;
          if (mgtBackup && !ha1) return 'Nhập đúng IPv4/30 cho HA1 trước khi đọc hai console.';
          const result = readPanosHaObservation(text, {
            groupId: settings.groupId, model: device.model, version: device.version,
            a: { hostname, management: settings.managementA }, b: { hostname: settings.peerHostname, management: settings.managementB },
            ...(useManagement ? { branchPorts: { backup: links[1].port, data: links[2].port } } : {}),
            ...(ha1 ? { pa800Links: { ha1: { a: ha1.address, b: ha1.peer } } } : {}),
            ha2Transport: transport,
          });
          if ('error' in result) return result.error;
          save({ ...settings, observation: result, prepReviewed: undefined, reviewed: undefined });
        }}>
        {observation && <>
          <p className="field-hint" role="status">Active {activeName} · Cấu hình đã đồng bộ. Đọc lại vai trò trước mỗi lần nạp hoặc commit.</p>
          <DeploymentReview name="reviewed" issues={issues} checked={settings.reviewed === true} inputRef={review}
            onChange={(checked) => save({ ...settings, reviewed: checked ? true : undefined })}>
            Đã đối chiếu hai hostname, serial và trạng thái kết nối cả ba đường HA trên hai node.
            {useManagement && ` Đã xác nhận HA1 qua MGT, HA1 Backup trên ${links[1].port} và HA2 Ethernet trên ${links[2].port}.`}
            {mgtBackup && ' Đã xác nhận HA1 Backup qua MGT và HA2 Ethernet trên cổng chuyên dụng.'}
            {!useManagement && !mgtBackup && transport === 'ethernet' && ' Đã xác nhận HA2 Ethernet qua HSCI và đồng bộ phiên hoàn tất.'}
            {!useManagement && transport === 'udp' && ' Đã xác nhận HA2 UDP qua HSCI và đồng bộ phiên hoàn tất.'}
            {' '}HA2 keepalive hoạt động{settings.heartbeatBackup ? ', heartbeat backup qua MGT Up' : ''}. Hai candidate sạch, có snapshot từng node.
            Đã kiểm tra cổng và phụ thuộc định dùng trên Active {activeName}. Nếu cấu hình audit, đã kiểm tra Syslog Server Profile trên cả hai.
          </DeploymentReview>
        </>}
      </TopologyObservation>
    </fieldset>
  );
}

function TopologyDownload({ files, name, children }: { files: ExportFile[]; name: string; children: ReactNode }) {
  const file = files.find((entry) => entry.name === name);
  return file ? <button type="button" className="button secondary" onClick={() =>
    download(file.name, new Blob([file.text], { type: 'text/plain;charset=utf-8' }))}>{children}</button> : null;
}

function AristaMlagStep({ device, hostname, settings, issues, files, feedback, save }: {
  device: DeviceCatalogEntry;
  hostname: string;
  settings: AristaMlagInput;
  issues: Issues;
  files: ExportFile[];
  feedback?: LiveSwitchFeedback;
  save: (settings: AristaMlagInput) => void;
}) {
  const hardware = aristaMlagHardware(device)!;
  const links = mlagLinks(settings, hardware);
  const binding = mlagBinding(device, hostname, settings);
  const lagName = integerInRange(links.id, 1, mlagMaxId) ? `Po${links.id}` : 'Port-channel của peer-link';
  const vlanName = integerInRange(links.vlan, 2, 4094) ? `VLAN ${links.vlan}` : 'VLAN điều khiển';
  const pair = mlagAddressPair(settings.peerAddress);
  const review = useRef<HTMLInputElement>(null);
  const observed = settings.observation?.binding === binding;
  type NetworkKey = 'vlans' | 'primaryPorts' | 'secondaryPorts' | 'lags';
  type SetupKey = 'peerHostname' | 'domainId' | 'peerAddress' | 'heartbeatVrf' | 'heartbeatA' | 'heartbeatB';
  function edit(patch: AristaMlagLinkSelection & Partial<Pick<AristaMlagInput, SetupKey>>) {
    save({ ...settings, ...patch, prepReviewed: undefined, observation: undefined, reviewed: undefined });
  }
  function update(key: NetworkKey, value: string) {
    save({ ...settings, [key]: value, reviewed: undefined });
  }
  function editor(key: NetworkKey, label: string, hint: string) {
    return <Field name={`deployment.${key}`} label={label} issues={issues} hint={hint}>
      {({ onPaste: _paste, onDrop: _drop, ...field }) => <textarea {...field} className="cli-editor" rows={3}
        spellCheck={false} value={settings[key]} onChange={(event) => update(key, event.target.value)} />}
    </Field>;
  }
  return <>
    <fieldset className="network-row baseline-services stackwise-evidence">
      <legend>Dựng cặp Arista MLAG</legend>
      <p className="field-hint">Chọn hai cổng native {hardware.speed} trên mỗi peer. Hai cổng cùng số đường nối với nhau theo bảng đấu dây.</p>
      <div className="form-grid deployment-assignment">
        {([
          ['peerHostname', 'Hostname peer B', 24, 'Mỗi peer có hostname riêng.'],
          ['domainId', 'MLAG Domain ID', 32, 'Cùng tên domain trên hai peer. Ví dụ ACCESS-01.'],
          ['peerAddress', 'IPv4/30 peer-link của A', 18, pair ? `Peer B dùng ${pair.b}/30.` : 'Nhập IP đã được cấp. Wizard tính IP peer B.'],
          ['heartbeatVrf', 'VRF quản trị OOB (tùy chọn)', 32, 'VRF đã cấu hình trên hai peer. Để trống nếu dùng default VRF.'],
          ['heartbeatA', 'IPv4 OOB của peer A', 15, 'Dùng địa chỉ quản trị hiện có, đi qua đường độc lập với peer-link.'],
          ['heartbeatB', 'IPv4 OOB của peer B', 15, 'Địa chỉ riêng của peer B, có đường tới peer A.'],
        ] as const).map(([key, label, maxLength, hint]) => <Field key={key} name={`deployment.${key}`} label={label} hint={hint} issues={issues}>
          {(field) => <input {...field} value={settings[key]} maxLength={maxLength} autoComplete="off" spellCheck={false}
            onChange={(event) => edit({ [key]: event.target.value })} />}
        </Field>)}
        <Field name="deployment.peerLinkId" label="Port-channel của peer-link" hint="Dùng chung một ID trên cả hai peer." issues={issues}>
          {(field) => <input {...field} value={links.id} maxLength={4} inputMode="numeric" autoComplete="off"
            onChange={(event) => edit({ peerLinkId: event.target.value.trim() })} />}
        </Field>
        <Field name="deployment.peerVlanId" label="VLAN điều khiển MLAG" hint="Dành riêng VLAN này cho peer-link." issues={issues}>
          {(field) => <input {...field} value={links.vlan} maxLength={4} inputMode="numeric" autoComplete="off"
            onChange={(event) => edit({ peerVlanId: event.target.value.trim() })} />}
        </Field>
        {([['A', 'peerLinkA1', 'peerLinkA2'], ['B', 'peerLinkB1', 'peerLinkB2']] as const).map(([side, first, second], index) => {
          const ports = links.ports[index];
          return <fieldset key={side} className="network-row full-width">
            <legend>Đấu nối peer {side}</legend>
            <div className="form-grid">
              <PairSetupPortField name={first} label={`Peer ${side} · Đường peer-link 1`} value={ports[0]} ports={hardware.candidates}
                issues={issues} onChange={(value) => edit({ [first]: value })} />
              <PairSetupPortField name={second} label={`Peer ${side} · Đường peer-link 2`} value={ports[1]} ports={hardware.candidates}
                issues={issues} onChange={(value) => edit({ [second]: value })} />
            </div>
          </fieldset>;
        })}
      </div>
      <DeploymentReview name="prepReviewed" issues={issues} checked={settings.prepReviewed === true}
        onChange={(checked) => save({ ...settings, prepReviewed: checked ? true : undefined, observation: undefined, reviewed: undefined })}>
        Đã kiểm tra hai {device.model} mới cùng EOS {device.version}, có console và backup. {lagName}, {vlanName} và cổng peer-link sẵn sàng.
        Đường OOB độc lập và chỉ cho phép heartbeat từ peer đã định. Giữ cáp peer-link và cáp dữ liệu rời khi nạp.
      </DeploymentReview>
      <div className="discovery-actions">
        <TopologyDownload files={files} name={aristaMlagSetupFiles[0]}>Tải setup MLAG peer A</TopologyDownload>
        <TopologyDownload files={files} name={aristaMlagSetupFiles[1]}>Tải setup MLAG peer B</TopologyDownload>
        <TopologyDownload files={files} name="review-checklist.md">Tải bảng đấu dây và checklist</TopologyDownload>
      </div>
    </fieldset>
    <fieldset className="network-row baseline-services stackwise-evidence">
      <legend>Thiết kế VLAN và cổng Arista MLAG</legend>
      <PairedSwitchBatchPlanner device={device} settings={settings} feedback={feedback} />
      <div className="form-grid baseline-form">
        <div className="full-width">
          {editor('vlans', 'VLAN chung của cặp MLAG', `Ví dụ 20 USERS. Wizard tạo VLAN trên cả hai peer. ${vlanName} dành riêng cho MLAG.`)}
        </div>
        {([['primaryPorts', 'Peer A'], ['secondaryPorts', 'Peer B']] as const).map(([key, label]) => {
          return <div key={key} className="full-width" role="group" aria-label={`Cổng ${label} Arista`}>
            <p className="field-hint"><strong>{label}</strong></p>
            {editor(key, `Cổng riêng ${label}`, 'Ví dụ 1-12 access 20 hoặc 13-16 trunk 20 20,30. Dùng 17-18 shutdown để giữ cổng tắt.')}
          </div>;
        })}
        <div className="full-width">
          {editor('lags', 'Nhóm LACP qua hai peer MLAG', `Ví dụ 10 active 23-24 23-24 trunk 20 20,30. ${lagName} dành cho peer-link.`)}
        </div>
      </div>
    </fieldset>
    {settings.prepReviewed && <fieldset className="network-row baseline-services stackwise-evidence">
      <legend>Xác minh cặp Arista MLAG</legend>
      <p className="field-hint">Sau khi nối peer-link, chạy hai lệnh trên từng switch. Dán cả hai kết quả của mỗi switch, gồm dòng lệnh và hostname.</p>
      <TopologyObservation key={binding}
        issues={issues} commands={mlagVerificationCommands(settings)} label="Kết quả MLAG và Port-channel trên hai peer" readLabel="Đọc trạng thái Arista MLAG"
        maxLength={aristaMlagObservationMaxLength} observed={observed} nextInput={review}
        clear={() => { if (observed) save({ ...settings, observation: undefined, reviewed: undefined }); }}
        read={(text) => {
          const next = readAristaMlag(text, device, hostname, settings);
          if ('error' in next) return next.error;
          save({ ...settings, observation: next, reviewed: undefined });
        }}>
        <details className="catalog"><summary>Lệnh kiểm tra heartbeat và LACP</summary><ReadonlyCommands commands={aristaMlagChecks} /></details>
        {observed && <p role="status" className="field-hint">Hai peer Active, Connected và có UDP heartbeat. {lagName} đang dùng đúng hai cổng đã chọn trên từng peer. System ID {settings.observation?.systemId}.</p>}
        {observed && <DeploymentReview name="reviewed" issues={issues} checked={settings.reviewed === true} inputRef={review}
          onChange={(checked) => save({ ...settings, reviewed: checked ? true : undefined })}>
          Đã đối chiếu SKU, firmware, hai member LACP trên {lagName}, VRF quản trị {settings.heartbeatVrf || 'default'} và cấu hình nhất quán.
          Các VLAN và cổng dữ liệu đã khai báo sẵn sàng.
        </DeploymentReview>}
      </TopologyObservation>
    </fieldset>}
  </>;
}

function ComwareIrfSetup({ device, settings, issues, files, save }: {
  device: DeviceCatalogEntry;
  settings: ComwareIrfInput;
  issues: Issues;
  files: ExportFile[];
  save: (settings: ComwareIrfInput) => void;
}) {
  const hardware = comwareIrfHardware(device)!;
  const pair = comwareIrfMadPair(settings.madAddress);
  const two = (port: string) => port.replace('1/0/', '2/0/');
  return <fieldset className="network-row baseline-services stackwise-evidence">
    <legend>Dựng cụm HPE Comware IRF</legend>
    <p className="field-hint">Dùng hai DAC SFP+ 10G. Sau khi cấu hình cả hai member, nối {hardware.ports[0]} ↔ {two(hardware.ports[1])} và {hardware.ports[1]} ↔ {two(hardware.ports[0])}.</p>
    <DeploymentReview name="prepReviewed" issues={issues} checked={settings.prepReviewed === true}
      onChange={(checked) => save({ ...settings, prepReviewed: checked ? true : undefined, renumbered: undefined, formed: undefined, reviewed: undefined })}>
      Đã kiểm tra hai {device.model} mới, cùng Comware {device.version} {device.build}, BootROM 151 trở lên. Có console và backup riêng. Giữ các cáp IRF, MAD và dữ liệu rời.
    </DeploymentReview>
    <div className="discovery-actions">
      <TopologyDownload files={files} name={comwareIrfRenumberFile}>Tải CLI đổi member B thành 2</TopologyDownload>
      <TopologyDownload files={files} name="review-checklist.md">Tải checklist và sơ đồ đấu dây</TopologyDownload>
    </div>
    {settings.prepReviewed && <>
      <DeploymentReview name="renumbered" issues={issues} checked={settings.renumbered === true}
        onChange={(checked) => save({ ...settings, renumbered: checked ? true : undefined, formed: undefined, reviewed: undefined })}>
        Đã đổi ID và reboot switch B qua console theo checklist. Switch A là member 1, switch B là member 2.
      </DeploymentReview>
      <div className="discovery-actions">
        <TopologyDownload files={files} name={comwareIrfSetupFiles[0]}>Tải CLI đường IRF member 1</TopologyDownload>
        <TopologyDownload files={files} name={comwareIrfSetupFiles[1]}>Tải CLI đường IRF member 2</TopologyDownload>
      </div>
    </>}
    {settings.renumbered && <>
      <details className="catalog"><summary>Lệnh kiểm tra cụm sau khi ghép</summary><ReadonlyCommands commands={comwareIrfFormCommands} /></details>
      <DeploymentReview name="formed" issues={issues} checked={settings.formed === true}
        onChange={(checked) => save({ ...settings, formed: checked ? true : undefined, reviewed: undefined })}>
        Đã lưu và kích hoạt IRF theo checklist, sau đó nối cáp. Cụm thấy member 1 và 2, cả hai đường IRF Up.
      </DeploymentReview>
    </>}
    <div className="form-grid deployment-assignment">
      <Field name="deployment.madVlan" label="VLAN dành riêng cho BFD MAD" issues={issues}
        hint={`Dùng VLAN chưa sử dụng, chạy qua ${hardware.madPort} ↔ ${two(hardware.madPort)}.`}>
        {(field) => <input {...field} value={settings.madVlan} maxLength={4} inputMode="numeric" autoComplete="off" onChange={(event) =>
          save({ ...settings, madVlan: event.target.value, reviewed: undefined })} />}
      </Field>
      <Field name="deployment.madAddress" label="IPv4/30 BFD MAD của member 1" issues={issues}
        hint={pair ? `Member 2 dùng ${pair.b}/30.` : 'Nhập IP được cấp trên subnet riêng. Wizard tính IP member 2.'}>
        {(field) => <input {...field} value={settings.madAddress} maxLength={18} autoComplete="off" spellCheck={false} onChange={(event) =>
          save({ ...settings, madAddress: event.target.value, reviewed: undefined })} />}
      </Field>
    </div>
    {settings.formed && <div className="discovery-actions">
      <TopologyDownload files={files} name={comwareIrfMadFile}>Tải CLI BFD MAD</TopologyDownload>
    </div>}
  </fieldset>;
}

function AsaHaStep({ device, settings, issues, save }: {
  device: DeviceCatalogEntry; settings: AsaHaInput; issues: Issues; save: (settings: AsaHaInput) => void;
}) {
  const [raw, setRaw] = useState<Record<string, string>>({});
  const [errors, setErrors] = useState<Record<string, string | undefined>>({});
  const { ports, links, controlIp, stateIp } = asaHaLinkDesign(settings, device);
  type DesignField = 'controlPort' | 'statePort' | 'controlAddress' | 'stateAddress' | 'controlStandby' | 'stateStandby' | 'shareState';
  function edit(key: DesignField, value: string | boolean) {
    setRaw({});
    setErrors({});
    save({ ...settings, [key]: value, prepReviewed: undefined, preparation: undefined, prepRejected: undefined, status: undefined });
  }
  function capture(phase: 'prep' | 'status', side: 'a' | 'b') {
    const key = `${phase}.${side}`;
    if (!links) return;
    let error: string | undefined;
    if (phase === 'prep') {
      const result = readAsaHaPreparation(raw[key] ?? '', device, links);
      save({ ...settings, prepReviewed: undefined, status: undefined,
        joinedNodes: result.observation ? { ...settings.joinedNodes, [side]: undefined } : settings.joinedNodes,
        preparation: result.observation ? { ...settings.preparation, [side]: result.observation } : settings.preparation,
        prepRejected: { ...settings.prepRejected, [side]: result.error ? true : undefined } });
      error = result.error;
    } else {
      const result = readAsaHaStatus(raw[key] ?? '', device, links);
      const expectedRole = side === 'a' ? 'primary' : 'secondary';
      const wrongNode = result.observation && result.observation.unit !== expectedRole;
      save({ ...settings, prepReviewed: undefined,
        joinedNodes: result.observation ? { a: true, b: true } : settings.joinedNodes,
        status: { ...settings.status, [side]: wrongNode ? undefined : result.observation } });
      error = wrongNode ? `Dán kết quả từ node ${side.toUpperCase()} · ${expectedRole}.` : result.error;
    }
    setErrors((current) => ({ ...current, [key]: error }));
    setRaw((current) => ({ ...current, [key]: '' }));
  }
  function editReadback(phase: 'prep' | 'status', side: 'a' | 'b', value: string) {
    const key = `${phase}.${side}`;
    setRaw((current) => ({ ...current, [key]: value }));
    setErrors((current) => ({ ...current, [key]: undefined }));
    if (phase === 'prep' && settings.preparation?.[side] && !settings.prepRejected?.[side]) {
      save({ ...settings, prepReviewed: undefined, status: undefined, prepRejected: { ...settings.prepRejected, [side]: true } });
    } else if (phase === 'status' && settings.status?.[side]) {
      save({ ...settings, status: { ...settings.status, [side]: undefined } });
    }
  }
  function portField(key: 'controlPort' | 'statePort', label: string, exclude?: string) {
    return <Field name={`deployment.${key}`} label={label} issues={issues}>
      {(field) => <select {...field} value={settings[key]} onChange={(event) => edit(key, event.target.value)}>
        <option value="">Chọn cổng</option>
        {ports.filter((port) => port !== exclude || port === settings[key]).map((port) => <option key={port}>{port}</option>)}
      </select>}
    </Field>;
  }
  function ipField(key: 'controlAddress' | 'stateAddress' | 'controlStandby' | 'stateStandby', label: string, placeholder?: string) {
    return <Field name={`deployment.${key}`} label={label} issues={issues}>
      {(field) => <input {...field} value={settings[key]} placeholder={placeholder} onChange={(event) => edit(key, event.target.value)} />}
    </Field>;
  }
  const pairedPrep = !settings.joinedNodes?.a && !settings.joinedNodes?.b && !settings.prepRejected?.a && !settings.prepRejected?.b && settings.preparation?.a && settings.preparation?.b &&
    settings.preparation.a.serial !== settings.preparation.b.serial;
  const is1010 = device.model === asa1010Model;
  return <div className="baseline-services">
    <fieldset className="ha-fields">
      <legend>Cổng HA và địa chỉ</legend>
      <p className="field-hint">Nối cùng số cổng giữa hai ASA. Với /30 hoặc /31, wizard tính IP Standby khi để trống.</p>
      <div className="form-grid">
        {portField('controlPort', 'Cổng failover')}
        <Field name="deployment.shareState" label="Đường đồng bộ phiên" issues={issues}>
          {(field) => <select {...field} value={settings.shareState ? 'shared' : 'dedicated'} onChange={(event) => edit('shareState', event.target.value === 'shared')}>
            <option value="dedicated">State link riêng</option>
            <option value="shared">Dùng chung cổng failover</option>
          </select>}
        </Field>
        {ipField('controlAddress', 'IPv4/CIDR Active · Failover')}
        {ipField('controlStandby', 'IPv4 Standby · Failover', controlIp?.standby)}
        {!settings.shareState && <>
          {portField('statePort', 'Cổng state link', settings.controlPort)}
          <div />
          {ipField('stateAddress', 'IPv4/CIDR Active · State link')}
          {ipField('stateStandby', 'IPv4 Standby · State link', stateIp?.standby)}
        </>}
      </div>
    </fieldset>
    {(['prep', 'status'] as const).map((phase) => <details className="catalog baseline-services" key={phase}>
      <summary>{phase === 'prep' ? 'Đối chiếu hai ASA trước khi ghép' : 'Đọc trạng thái Active/Standby'}</summary>
      {is1010 && phase === 'prep' && <p className="field-hint">Chạy riêng <code>show license all</code> trên từng node để đối chiếu Essentials, Security Plus và quyền mã hóa trước khi ghép.</p>}
      <ReadonlyCommands commands={phase === 'prep' ? asaHaPreparationCommands : asaHaStatusCommandsForDevice(device)} />
      <div className="form-grid">
        {(['a', 'b'] as const).map((side) => {
          const key = `${phase}.${side}`;
          const observation = phase === 'prep' ? settings.prepRejected?.[side] ? undefined : settings.preparation?.[side] : settings.status?.[side];
          return <div key={key}>
            <Field name={`deployment.${key}`} label={`${phase === 'prep' ? 'Console chuẩn bị' : 'Trạng thái HA'} node ${side.toUpperCase()}`} issues={issues}
              hint="Dán nguyên nhóm lệnh và dấu nhắc cuối từ cùng console.">
              {({ onPaste: _onPaste, onDrop: _onDrop, ...field }) => <textarea {...field} rows={4} spellCheck={false} value={raw[key] ?? ''}
                onChange={(event) => editReadback(phase, side, event.target.value)} />}
            </Field>
            <button type="button" className="button secondary" disabled={!links || !raw[key]?.trim()} onClick={() => capture(phase, side)}>
              Đọc {phase === 'prep' ? 'console' : 'trạng thái'} {side.toUpperCase()}
            </button>
            {errors[key] && <p role="alert" className="field-errors">{errors[key]}</p>}
            {observation && <p className="field-hint" role="status">Đã đối chiếu {observation.serial}
              {'active' in observation ? observation.active ? ' · Active' : ' · Standby Ready' : ''}.</p>}
          </div>;
        })}
      </div>
      {phase === 'prep' && <Field name="deployment.prepReviewed" label={is1010
        ? 'Đã đối chiếu hai ASA mới, console, cáp và license Security Plus' : 'Đã đối chiếu hai ASA mới, console và cáp'} issues={issues}>
        {(field) => <input {...field} type="checkbox" disabled={!pairedPrep} checked={settings.prepReviewed === true}
          onChange={(event) => save({ ...settings, prepReviewed: event.target.checked ? true : undefined })} />}
      </Field>}
    </details>)}
  </div>;
}

type PlannerRowIssues = readonly { line?: number; message: string }[];

function NetworkTextDetails({ hasText, children }: { hasText: boolean; children: ReactNode }) {
  const [initiallyOpen] = useState(hasText);
  return <details className="catalog" open={initiallyOpen || undefined}>
    <summary>Nhập cấu hình mạng theo dòng</summary>
    {children}
  </details>;
}

function GaiaClusterStep({ project, device, settings, design, rowIssues, issues, save }: {
  project: ProjectInput;
  device: DeviceCatalogEntry;
  settings: GaiaClusterInput;
  design: GaiaClusterInput;
  rowIssues: PlannerRowIssues;
  issues: Issues;
  save: (settings: GaiaClusterInput) => void;
}) {
  const [raw, setRaw] = useState<Partial<Record<'a' | 'b', string>>>({});
  const [errors, setErrors] = useState<Partial<Record<'a' | 'b', string>>>({});
  const plan = useMemo(() => gaiaClusterPlan(project, design, device), [project, design, device]);
  const target = rowIssues.length ? undefined : gaiaClusterTarget(project, design, plan);
  const active = target && gaiaClusterActive(settings.status?.a, settings.status?.b, device, target);
  type TextField = 'clusterName' | 'peerHostname' | 'managementA' | 'managementB' | 'syncAddressA' | 'syncAddressB' | 'ports' | 'lags' | 'vlans';

  function edit(patch: Partial<GaiaClusterInput>) {
    setRaw({});
    setErrors({});
    save({ ...settings, ...patch, reviewed: undefined, status: undefined });
  }

  function textField(name: TextField, label: string, hint?: string, multiline = false, placeholder?: string) {
    return <Field name={`deployment.${name}`} label={label} issues={issues} hint={hint}>
      {({ onPaste, onDrop, ...field }) => multiline
        ? <textarea {...field} className="cli-editor" value={settings[name]} rows={3} spellCheck={false}
          onChange={(event) => edit({ [name]: event.target.value })} />
        : <input {...field} onPaste={onPaste} onDrop={onDrop} autoComplete="off" spellCheck={false}
          value={settings[name]} placeholder={placeholder} onChange={(event) => edit({ [name]: event.target.value })} />}
    </Field>;
  }

  function readStatus(side: 'a' | 'b') {
    if (!target) return;
    const parsed = readGaiaClusterStatus(raw[side] ?? '', device, target);
    const expectedName = side === 'a' ? target.nameA : target.nameB;
    const observation = parsed.observation?.localName.toLowerCase() === expectedName.toLowerCase() ? parsed.observation : undefined;
    save({ ...settings, status: { ...settings.status, [side]: observation } });
    setErrors((before) => ({ ...before, [side]: parsed.error ?? (observation ? undefined : `Dán kết quả từ console của ${expectedName}.`) }));
    setRaw((before) => ({ ...before, [side]: '' }));
  }

  return <div className="baseline-services">
    <fieldset className="network-row">
      <legend>Node A/B và đường Sync</legend>
      <div className="form-grid">
        {textField('peerHostname', 'Hostname node B')}
        {textField('clusterName', 'Tên cụm trong SmartConsole')}
        {textField('managementA', 'IPv4/CIDR quản trị node A', 'Dùng cổng quản trị riêng trên mặt trước để Security Management kết nối node A.')}
        {textField('managementB', 'IPv4/CIDR quản trị node B', 'Dùng cổng quản trị riêng trên mặt trước, cùng subnet với node A.')}
        <Field name="deployment.syncPort" label="Cổng Sync trên cả hai node" issues={issues} hint="Dành một cổng onboard còn trống và nối trực tiếp giữa hai gateway.">
          {(field) => <select {...field} value={settings.syncPort} onChange={(event) => edit({ syncPort: event.target.value })}>
            <option value="">Chọn cổng</option>
            {device.ports.filter(({ physical, lacp }) => physical && lacp).map(({ name }) => <option key={name}>{name}</option>)}
          </select>}
        </Field>
        <Field name="deployment.failback" label="Khi node ưu tiên phục hồi" issues={issues}>
          {(field) => <select {...field} value={settings.failback} onChange={(event) => edit({ failback: event.target.value === 'primary-up' ? 'primary-up' : 'active-up' })}>
            <option value="active-up">Giữ node đang Active</option>
            <option value="primary-up">Chuyển về node A ưu tiên</option>
          </select>}
        </Field>
        {textField('syncAddressA', 'IPv4/CIDR Sync node A')}
        {textField('syncAddressB', 'IPv4 Sync node B', 'Với /30 hoặc /31, wizard tính IP còn lại khi để trống.', false, plan.sync?.b)}
      </div>
    </fieldset>
    <fieldset className="network-row">
      <legend>Mạng dữ liệu của cụm</legend>
      <GaiaClusterPlanner project={project} device={device} issues={rowIssues} />
      <NetworkTextDetails hasText={Boolean(settings.ports || settings.lags || settings.vlans)}>
      {textField('ports', 'Cổng Layer 3 · ClusterXL', 'Cổng, CIDR node A, IP node B, VIP. Ví dụ eth1 192.0.2.1/24 192.0.2.2 192.0.2.254.', true)}
      {textField('lags', 'Bond LACP · ClusterXL', 'ID và member, ví dụ 10 eth2-3. Với bond có IP, thêm CIDR node A, IP node B và VIP.', true)}
      {textField('vlans', 'VLAN subinterface · ClusterXL', 'Parent, VLAN ID, CIDR node A, IP node B, VIP. Ví dụ bond10 20 198.51.100.1/24 198.51.100.2 198.51.100.254.', true)}
      </NetworkTextDetails>
      <Field name="deployment.mainInterface" label="Interface dùng VIP chính của cụm" issues={issues}
        hint="Chọn VIP mà Security Management có thể truy cập theo thiết kế.">
        {(field) => <select {...field} value={settings.mainInterface} onChange={(event) => edit({ mainInterface: event.target.value })}>
          <option value="">{!rowIssues.length && plan.main ? `Dùng ${plan.main.interface} · ${plan.main.vip}` : 'Chọn sau khi khai báo dữ liệu'}</option>
          {settings.mainInterface && !plan.rows.some((row) => row.interface === settings.mainInterface) &&
            <option value={settings.mainInterface} disabled>{settings.mainInterface} · Cần chọn lại</option>}
          {!rowIssues.length && plan.rows.map((row) => <option value={row.interface} key={row.interface}>{row.interface} · {row.vip}</option>)}
        </select>}
      </Field>
    </fieldset>
    {!rowIssues.length && plan.management && plan.sync && plan.rows.length > 0 && <section className="network-row" aria-label="Thông số SmartConsole">
      <h3>Thông số SmartConsole</h3>
      {plan.main && <p>VIP chính của <strong>{settings.clusterName || 'cụm'}</strong> là <code>{plan.main.vip}</code> trên <code>{plan.main.interface}</code>.</p>}
      <div className="catalog-table" role="region" aria-label="Bảng interface ClusterXL" tabIndex={0}>
        <table>
          <thead><tr><th scope="col">Interface</th><th scope="col">Network Type</th><th scope="col">Node A</th><th scope="col">Node B</th><th scope="col">VIP</th></tr></thead>
          <tbody>
            <tr><th scope="row">OOB</th><td>Private</td><td>{plan.management.a}/{plan.management.prefix}</td><td>{plan.management.b}/{plan.management.prefix}</td><td>—</td></tr>
            <tr><th scope="row"><code>{plan.sync.port}</code></th><td>Sync</td><td>{plan.sync.a}/{plan.sync.prefix}</td><td>{plan.sync.b}/{plan.sync.prefix}</td><td>—</td></tr>
            {plan.rows.map((row) => <tr key={row.interface}>
              <th scope="row"><code>{row.interface}</code></th><td>Cluster</td><td>{row.a}/{row.prefix}</td><td>{row.b}/{row.prefix}</td><td>{row.vip}/{row.prefix}</td>
            </tr>)}
          </tbody>
        </table>
      </div>
      <p className="field-hint">Dùng Security Management riêng. Khởi tạo SIC trên Gaia Portal và SmartConsole. Với LACP, dành một nhóm riêng ở switch cho từng node. Checklist ghi đầu nối, thứ tự chuẩn bị và các bước cài policy.</p>
    </section>}
    {target && <div className="baseline-services">
      <details className="catalog">
        <summary>Lệnh kiểm tra hai gateway trước khi tải CLI</summary>
        <ReadonlyCommands commands={gaiaClusterPreparationCommands} />
      </details>
      <DeploymentReview name="reviewed" issues={issues} checked={settings.reviewed === true}
        onChange={(checked) => save({ ...settings, reviewed: checked ? true : undefined })}>
        Đã đối chiếu hai gateway mới cùng model, Gaia R82 và hotfix. Hai cổng quản trị riêng và subnet OOB nằm ngoài các cổng và subnet đã chọn cho Sync, LACP và dữ liệu. Dữ liệu đang cô lập để dựng cụm.
        {design.lags.trim() && ' Đã kiểm tra SecureXL đang bật trên cả hai gateway.'}
      </DeploymentReview>
    </div>}
    <details className="catalog baseline-services">
      <summary id="field-deployment.status">Đối chiếu vai trò và Sync sau khi ghép</summary>
      <p className="field-hint">Sau khi nạp policy, chạy nhóm lệnh trên từng console. Dán đủ kết quả cùng dấu nhắc cuối. Có thể sao chép CLI chuẩn bị ngay từ Xem trước khi thiết kế hợp lệ.</p>
      <ReadonlyCommands commands={gaiaClusterStatusCommands} />
      <div className="form-grid">
        {(['a', 'b'] as const).map((side) => <div key={side}>
          <Field name={`deployment.status.${side}`} label={`Kết quả ClusterXL node ${side.toUpperCase()}`} issues={issues}>
            {({ onPaste: _onPaste, onDrop: _onDrop, ...field }) => <textarea {...field} className="cli-editor" rows={4} spellCheck={false}
              value={raw[side] ?? ''} onChange={(event) => {
                setRaw({ ...raw, [side]: event.target.value });
                setErrors({ ...errors, [side]: undefined });
                if (settings.status?.[side]) save({ ...settings, status: { ...settings.status, [side]: undefined } });
              }} />}
          </Field>
          <button className="button secondary" type="button" disabled={!target || !raw[side]?.trim()} onClick={() => readStatus(side)}>
            Đọc trạng thái node {side.toUpperCase()}
          </button>
          {errors[side] && <p className="field-errors" role="alert">{errors[side]}</p>}
          {settings.status?.[side] && <p className="field-hint">Đã đọc {settings.status[side].localName} · {settings.status[side].active ? 'Active' : 'Standby'}.</p>}
        </div>)}
      </div>
      {active && <p className="field-hint" role="status">Hai console khớp vai trò. Node {active.toUpperCase()} đang Active và Sync báo OK.</p>}
      {settings.status?.a && settings.status.b && !active && <p className="field-errors" role="status">Hai kết quả chưa khớp vai trò, địa chỉ hoặc OS build. Đọc lại từ hai console.</p>}
    </details>
  </div>;
}

function SrxClusterFactoryPane({ node, pairMatches, device, save }: {
  node: SrxClusterFactoryReview['nodes'][number];
  pairMatches: boolean;
  device: DeviceCatalogEntry;
  save: (capture?: SrxClusterFactoryCapture) => void;
}) {
  const [raw, setRaw] = useState('');
  const [error, setError] = useState<string>();
  const side = node.side.toUpperCase();
  const field = `srx-cluster-factory-${node.side}`;
  const pinned = node.capture?.serial ?? (pairMatches ? node.reading?.serial : undefined);
  return <fieldset className="network-row">
    <legend>Node {side} · {node.target.hostname}</legend>
    <p className="field-hint">Cổng LAN cần đọc: <code>{node.target.ports.join(', ')}</code>.</p>
    <ReadonlyCommands commands={srxClusterFactoryCommands(node.target)} />
    <div className="field">
      <label htmlFor={field}>Kết quả LAN xuất xưởng node {side}</label>
      <textarea id={field} className="cli-editor" rows={4} spellCheck={false} autoComplete="off" maxLength={100_001}
        value={raw} aria-invalid={Boolean(error)} aria-describedby={error ? `${field}-error` : undefined}
        onChange={(event) => {
          const text = event.target.value;
          const read = text.trim() ? readSrxClusterFactoryObservation(text, device, node.target) : undefined;
          const moved = read?.observation && pinned && read.observation.serial !== pinned;
          setError(moved ? `Console này báo serial khác ${pinned}. Kiểm tra lại đúng node hoặc xóa kết quả để chọn thiết bị khác.` : read?.error);
          setRaw(read?.observation || text.length > 100_000 ? '' : text);
          if (text.trim() || node.capture) save({ targetKey: srxFactoryKey(device, node.target),
            reading: moved ? undefined : read?.observation, serial: pinned });
        }} />
    </div>
    {error && <p id={`${field}-error`} className="field-errors" role="alert">{error}</p>}
    {node.reading && <p className="field-hint" role="status">Serial <code>{node.reading.serial}</code> · {node.reading.junos}.
      {node.remove.length ? <> Cần tháo <code>{node.remove.join(', ')}</code> khỏi LAN xuất xưởng.</> : ' Các cổng LAN đã chọn đang trống.'}</p>}
    {node.capture && <button type="button" className="text-button" onClick={() => {
      setRaw('');
      setError(undefined);
      save();
    }}>Xóa kết quả node {side}</button>}
    <p className="field-hint">Đối chiếu riêng OOB và các cổng ngoài LAN xuất xưởng: <code>{node.manualPorts.join(', ')}</code>.</p>
  </fieldset>;
}

function SrxClusterStep({ project, device, design, settings, rowIssues, issues, rethLinks, factoryReview, save }: {
  device: DeviceCatalogEntry;
  project: ProjectInput;
  design: SrxClusterInput;
  rowIssues: PlannerRowIssues;
  settings: SrxClusterInput;
  issues: Issues;
  rethLinks?: readonly SrxRethLink[];
  factoryReview?: SrxClusterFactoryReview;
  save: (settings: SrxClusterInput) => void;
}) {
  const [raw, setRaw] = useState('');
  const [error, setError] = useState<string>();
  const hostname = project.device.hostname;
  const hardware = srxClusterHardware(device);
  if (!hardware) return null;
  const key = srxClusterObservationKey(device, hostname, settings);
  const clusterId = Number(settings.clusterId);
  const observation = settings.observation?.key === key ? settings.observation : undefined;
  const fabric = hardware.ports.find(({ id }) => id === settings.fabricPort);
  const hasDesignErrors = issues.some(({ path, section, severity, pending }) =>
    !pending && severity === 'error' && (path === 'device.hostname' || section === 'interfaces'));
  const primary = observation?.primary === 0 ? 'A' : 'B';
  const hasLacp = rethLinks?.some(({ peerLag }) => peerLag !== undefined);
  const blockedByFactory = factoryReview?.blocksSetup;

  function saveFactory(side: 'a' | 'b', capture?: SrxClusterFactoryCapture) {
    if (factoryReview) save(updateSrxClusterFactoryCapture(settings, factoryReview, side, capture));
  }

  function edit(patch: Partial<SrxClusterInput>) {
    const bootstrapChanged = ['peerHostname', 'clusterId', 'fabricPort'].some((field) => Object.hasOwn(patch, field));
    if (bootstrapChanged) {
      setRaw('');
      setError(undefined);
    }
    save({ ...settings, ...patch, fabricReviewed: undefined,
      ...(Object.hasOwn(patch, 'ports') && !observation ? { prepared: undefined, factoryPreparation: undefined } : {}),
      ...(bootstrapChanged ? { prepared: undefined, observation: undefined, factoryPreparation: undefined } : {}) });
  }

  type DesignField = 'peerHostname' | 'clusterId' | 'managementA' | 'managementB' | 'priorityA' | 'priorityB' | 'ports' | 'vlans';
  function entry(name: DesignField, label: string, hint?: string) {
    return <Field name={`deployment.${name}`} label={label} issues={issues} hint={hint}>
      {({ onPaste, onDrop, ...field }) => name === 'ports' || name === 'vlans' ? <textarea {...field} className="cli-editor" rows={3} spellCheck={false}
        value={settings[name]} onChange={(event) => edit({ [name]: event.target.value })} />
        : <input {...field} onPaste={onPaste} onDrop={onDrop} autoComplete="off" spellCheck={false} value={settings[name]}
          inputMode={['clusterId', 'priorityA', 'priorityB'].includes(name) ? 'numeric' : undefined}
          onChange={(event) => edit({ [name]: event.target.value })} />}
    </Field>;
  }

  return <div className="baseline-services">
    <fieldset className="network-row">
      <legend>Node A/B và đường HA</legend>
      <div className="form-grid">
        {entry('peerHostname', 'Hostname node B')}
        {entry('clusterId', 'Cluster ID', 'Chọn ID riêng trong miền Layer 2, từ 1 đến 255.')}
        {entry('managementA', 'IPv4/CIDR OOB node A')}
        {entry('managementB', 'IPv4/CIDR OOB node B', 'Hai địa chỉ riêng cùng subnet quản trị.')}
        {entry('priorityA', 'Priority node A', 'Nhập từ 1 đến 254. Số lớn có ưu tiên cao hơn.')}
        {entry('priorityB', 'Priority node B', 'Cụm giữ node đang Primary khi node còn lại phục hồi.')}
        <Field name="deployment.fabricPort" label="Cổng fabric trên cả hai node" issues={issues} hint="Nối trực tiếp hai cổng cùng nhãn và cùng loại media.">
          {(field) => <select {...field} value={settings.fabricPort} onChange={(event) => edit({ fabricPort: event.target.value })}>
            <option value="">Chọn cổng</option>
            {hardware.ports.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
          </select>}
        </Field>
      </div>
      <div className="catalog-table srx-wiring" role="region" aria-label="Bảng đấu cáp SRX Chassis Cluster" tabIndex={0}>
        <table>
          <thead><tr><th scope="col">Đường</th><th scope="col">Node A · node0</th><th scope="col">Node B · node1</th></tr></thead>
          <tbody>
            <tr><th scope="row">HA-CTRL</th><td><code>0/1 → fxp1</code></td><td><code>0/1 → fxp1</code></td></tr>
            <tr><th scope="row">HA-FAB</th><td>{fabric ? <code>0/{fabric.id} · ge-0/0/{fabric.id} → fab0</code> : 'TBD'}</td>
              <td>{fabric ? <code>0/{fabric.id} · ge-{hardware.nodeBSlot}/0/{fabric.id} → fab1</code> : 'TBD'}</td></tr>
            <tr><th scope="row">OOB-A</th><td><code>{hardware.managementPhysical} → fxp0</code></td><td>—</td></tr>
            <tr><th scope="row">OOB-B</th><td>—</td><td><code>{hardware.managementPhysical} → fxp0</code></td></tr>
          </tbody>
        </table>
      </div>
    </fieldset>
    <fieldset className="network-row">
      <legend>Mạng dữ liệu · RG1</legend>
      <SrxClusterPlanner project={project} device={device} issues={rowIssues} />
      <NetworkTextDetails hasText={Boolean(settings.ports || settings.vlans)}>
      {entry('ports', 'Cổng reth theo node', 'Mỗi dòng gồm reth, cổng node A, cổng node B và IPv4/CIDR dùng chung. Ví dụ reth0 3 4 192.0.2.1/24. Nhập 2–4 cổng mỗi node để bật LACP, ví dụ reth1 3-4 5+6. Với reth chỉ mang VLAN, bỏ IPv4 trên dòng này.')}
      {entry('vlans', 'VLAN trên reth', 'Mỗi dòng gồm reth, VLAN ID và IPv4/CIDR dùng chung. Ví dụ reth0 20 198.51.100.1/24.')}
      </NetworkTextDetails>
      {!!rethLinks?.length && <>
        <div className="catalog-table srx-wiring" role="region" aria-label="Bảng đấu cáp reth" tabIndex={0}>
          <table>
            <thead><tr><th scope="col">Mã link</th><th scope="col">Cổng trên SRX</th><th scope="col">reth</th><th scope="col">LAG phía switch</th></tr></thead>
            <tbody>{rethLinks.map(({ code, side, port, cliPort, reth, peerLag }) => <tr key={code}>
              <th scope="row">{code}</th><td>Node {side} · {port}<br /><code>{cliPort}</code></td><td><code>{reth}</code></td><td>{peerLag ?? '—'}</td>
            </tr>)}</tbody>
          </table>
        </div>
        {hasLacp && <p className="field-hint">Trên switch, cấu hình LAG A và LAG B riêng cho mỗi reth. Dùng cùng VLAN và tốc độ trên hai LAG. Số cổng phía switch theo sơ đồ đấu nối của dự án.</p>}
      </>}
    </fieldset>
    {factoryReview && <details className="catalog">
      <summary id="field-deployment.factoryPreparation">Đọc mặc định LAN trước khi ghép</summary>
      <p className="field-hint">Dùng console của từng SRX mới khi vẫn standalone và cáp dữ liệu đang rời. Dán trọn nhóm lệnh của từng node, kể cả dấu nhắc cuối. Khi hai serial riêng và bản Junos khớp, khối dọn cổng sẽ hiện trong Xem trước.</p>
      <div className="baseline-services">
        {factoryReview.nodes.map((node) => <SrxClusterFactoryPane key={node.target.fingerprint} node={node}
          device={device} pairMatches={factoryReview.pairMatches} save={(capture) => saveFactory(node.side, capture)} />)}
      </div>
      {factoryReview.pairIssue && <p className="field-errors" role="alert">{factoryReview.pairIssue}</p>}
      {factoryReview.pairMatches && <p className="field-hint" role="status">{factoryReview.awaitsCleanup
        ? 'Sao chép khối dọn của từng node ở Xem trước. Đọc lại sau khi commit để xác nhận các cổng đã trống.'
        : 'Hai serial riêng và bản Junos khớp. Các cổng LAN đã chọn trên cả hai node đang trống.'}</p>}
    </details>}
    {validHostname(hostname) && !hasDesignErrors && <fieldset className="network-row">
      <legend>Chuẩn bị thiết bị và đối chiếu cặp</legend>
      <details className="catalog">
        <summary>Lệnh kiểm tra trước khi ghép</summary>
        <ReadonlyCommands commands={srxClusterPreparationCommands(device, design)} />
        <p className="field-hint">Dùng console của từng SRX. Rà soát cấu hình và tham chiếu của cổng management, control, fabric và reth. Xử lý DHCP mặc định, tham chiếu zone, hostname trực tiếp và cấu hình nhóm trùng với thiết kế trước khi ghép.</p>
      </details>
      <DeploymentReview name="prepared" issues={issues} checked={settings.prepared === true} disabled={blockedByFactory}
        onChange={(checked) => {
          setRaw('');
          setError(undefined);
          save({ ...settings, prepared: checked ? true : undefined, observation: undefined, fabricReviewed: undefined, factoryPreparation: undefined });
        }}>
        Đã đối chiếu đúng cặp SRX được chuẩn bị cho đợt triển khai này. Hai node khác serial, cùng model, build, phần cứng mở rộng và license phù hợp. Hai console sẵn sàng, đã sao lưu và đã xử lý cấu hình cũ của cổng quản trị và HA. Cáp OOB và data đang rời.
      </DeploymentReview>
      <p className="field-hint">Nếu cặp đã ghép, tiếp tục từ bước đọc trạng thái Primary. Lệnh gán ID dùng ở chế độ standalone, trước khi ghép.</p>
    </fieldset>}
    {settings.prepared && <details className="catalog">
      <summary id="field-deployment.joined">Đối chiếu Primary sau khi ghép</summary>
      <p className="field-hint">Sau khi khởi động lại hai node, chạy nhóm lệnh tại console đang giữ RG0 Primary rồi dán đủ cả dấu nhắc cuối. Review &amp; Export mở tải baseline khi vai trò và đường control khớp.</p>
      <ReadonlyCommands commands={srxClusterObservationCommands} />
      <Field name="deployment.observation" label="Kết quả Chassis Cluster từ Primary" issues={error ? [
        { path: 'deployment.observation', message: error, section: 'interfaces', severity: 'error' },
      ] : issues}>
        {({ onPaste: _paste, onDrop: _drop, ...field }) => <textarea {...field} className="cli-editor" rows={4} spellCheck={false}
          autoComplete="off" maxLength={srxClusterObservationMaxLength + 1} value={raw} onChange={(event) => {
            const content = event.target.value;
            const parsed = content.trim() ? readSrxClusterObservation(content, { clusterId, key }) : undefined;
            setRaw(parsed?.observation || content.length > srxClusterObservationMaxLength ? '' : content);
            setError(parsed?.error);
            if (parsed?.observation || observation) save({ ...settings, observation: parsed?.observation, setupReadRequired: true,
              factoryPreparation: undefined, fabricReviewed: undefined });
          }} />}
      </Field>
      {observation && <p role="status" className="field-hint">Đã đối chiếu node {primary} là RG0 Primary. Đường control đang Up.</p>}
      {observation && <button type="button" className="text-button" onClick={() => save({ ...settings, observation: undefined, fabricReviewed: undefined })}>Xóa trạng thái đã đọc</button>}
    </details>}
    {observation && <fieldset className="network-row">
      <legend>Kiểm tra fabric trước khi tải CLI mạng</legend>
      <ReadonlyCommands commands={['show chassis cluster interfaces', 'show chassis cluster status', 'show chassis cluster information configuration-synchronization', 'show system commit']} />
      <DeploymentReview name="fabricReviewed" issues={issues} checked={settings.fabricReviewed === true}
        onChange={(checked) => save({ ...settings, fabricReviewed: checked ? true : undefined })}>
        Đã đối chiếu fab0 và fab1 dùng đúng cổng, control và fabric đều Up, bản commit mới đã đồng bộ và node {primary} vẫn giữ RG0 Primary. Hai địa chỉ OOB đã được kiểm tra qua console. Các cổng thành viên và reth đã chọn còn trống, cáp dữ liệu đang rời.
        {hasLacp && ' Đã đối chiếu hai LAG 802.3ad riêng cho các link từ Node A và Node B.'}
      </DeploymentReview>
    </fieldset>}
  </div>;
}

function DeploymentStep({ device, hostname, settings, resolved, issues, files, save, openDevice, consoleImport, feedback, stackUplinks }: {
  device?: DeviceCatalogEntry;
  hostname: string;
  settings: DeploymentInput;
  resolved?: DeploymentInput;
  issues: Issues;
  files: ExportFile[];
  save: (input: DeploymentInput) => void;
  openDevice: () => void;
  consoleImport?: FgcpConsoleAction;
  feedback?: LiveSwitchFeedback;
  stackUplinks: ReturnType<typeof requiredCatalystUplinks>;
}) {
  const supported = settings.kind === 'fortigate-ha' ? supportsFortiGateHa(device)
    : settings.kind === 'cisco-stackwise' ? supportsStackwise(device)
      : settings.kind === 'asa-ha' ? supportsAsaHa(device)
      : settings.kind === 'gaia-clusterxl' ? supportsGaiaCluster(device)
      : settings.kind === 'srx-chassis-cluster' ? supportsSrxCluster(device)
      : settings.kind === 'cisco-stackwise-virtual' ? Boolean(stackwiseVirtualProfile(device))
      : settings.kind === 'c1000-single-ip' ? Boolean(catalyst1000SimProfile(device))
      : settings.kind === 'c1300-stack' ? supportsCatalyst1300Stack(device)
      : settings.kind === 'comware-irf' ? supportsComwareIrf(device)
      : settings.kind === 'arista-mlag' ? supportsAristaMlag(device)
      : settings.kind === 'juniper-virtual-chassis' ? supportsVirtualChassis(device)
        : settings.kind === 'aruba-vsf' ? supportsVsf(device)
          : settings.kind === 'aoss-vsf' ? Boolean(aossVsfProfile(device))
            : settings.kind === 'aoss-stack' ? supportsAossStack(device)
            : settings.kind === 'huawei-stack' ? supportsHuaweiStack(device)
          : settings.kind === 'aruba-vsx' ? supportsVsx(device)
            : settings.kind === 'fgcp-fortilink-mclag' ? managedFortiSwitchOptions(device, 'fgcp-mclag').length > 0
              : settings.kind === 'fgcp-fortilink' ? supportsFgcpFortiLink(device)
              : settings.kind === 'fortilink-split' ? managedFortiSwitchOptions(device, 'split').length > 0
                : settings.kind === 'fortilink-mclag' ? managedFortiSwitchOptions(device, 'mclag').length > 0
                : settings.kind === 'fortilink-managed' && managedFortiSwitchOptions(device).length > 0;
  if (!supported || !device) return <p className="field-hint">
    Thiết kế {deploymentLabels[settings.kind]} vẫn nằm trong bản nháp. Chọn firmware có hỗ trợ để tiếp tục.
    {' '}<button type="button" className="text-button" onClick={openDevice}>Mở Thiết bị</button>
  </p>;
  if (settings.kind === 'cisco-stackwise') return <StackwiseEvidence device={device} hostname={hostname} settings={settings} issues={issues} files={files} save={save} uplinks={stackUplinks} />;
  if (settings.kind === 'cisco-stackwise-virtual') return <StackwiseVirtualEvidence device={device} settings={settings}
    network={resolved?.kind === 'cisco-stackwise-virtual' ? resolved : settings} issues={issues} save={save} />;
  if (settings.kind === 'c1000-single-ip') return <Catalyst1000Evidence device={device} hostname={hostname} settings={settings} issues={issues} save={save} />;
  if (settings.kind === 'c1300-stack') return <Catalyst1300Evidence device={device} hostname={hostname} settings={settings} issues={issues} save={save} />;
  if (settings.kind === 'juniper-virtual-chassis') return <VirtualChassisEvidence device={device} settings={settings} issues={issues} save={save} />;
  if (settings.kind === 'aruba-vsf') return <VsfEvidence device={device} settings={settings} issues={issues} files={files} save={save} />;
  if (settings.kind === 'aoss-vsf') return <AossVsfEvidence device={device} settings={settings} issues={issues} files={files} save={save} />;
  if (settings.kind === 'aoss-stack') return <AossStackEvidence device={device} settings={settings} issues={issues} save={save} />;
  if (settings.kind === 'huawei-stack') return <HuaweiStackEvidence device={device} hostname={hostname} settings={settings} issues={issues} save={save} />;
  if (settings.kind === 'aruba-vsx') return <VsxEvidence device={device} hostname={hostname} settings={settings} issues={issues} save={save} />;
  if (settings.kind === 'arista-mlag') return <AristaMlagStep device={device} hostname={hostname} settings={settings}
    issues={issues} files={files} feedback={feedback} save={save} />;
  if (settings.kind === 'comware-irf') return settings.formed && integerInRange(settings.madVlan, 2, 4094) && comwareIrfMadPair(settings.madAddress)
    ? <fieldset className="network-row baseline-services stackwise-evidence">
    <legend>Xác minh IRF và BFD MAD</legend>
    <ReadonlyCommands commands={comwareIrfMadCommands} />
    <DeploymentReview name="reviewed" issues={issues} checked={settings.reviewed === true}
      onChange={(checked) => save({ ...settings, reviewed: checked ? true : undefined })}>
      Đã cấu hình và nối đường MAD. Kiểm tra MAD báo Normal, không ở recovery, VLAN MAD được cô lập và cổng dữ liệu sẵn sàng theo checklist.
    </DeploymentReview>
  </fieldset> : null;
  if (settings.kind === 'fortilink-managed') return <ManagedFortiLinkStep device={device} hostname={hostname} settings={settings}
    design={resolved?.kind === 'fortilink-managed' ? resolved : settings} feedback={feedback} issues={issues} files={files} save={save} />;
  if (settings.kind === 'fortilink-split' || settings.kind === 'fortilink-mclag' || isFgcpFortiLink(settings)) return <FortiLinkSplitStep device={device} hostname={hostname} settings={settings}
    design={resolved?.kind === settings.kind ? resolved : settings} feedback={feedback} issues={issues} files={files} save={save} />;
  if (settings.kind === 'fortigate-ha' && fgcpVmProfile(device)) {
    return <FortiGateVmHaStep key={`${device.model}/${device.build}/${hostname}`} device={device} hostname={hostname}
      settings={settings} issues={issues} files={files} save={save} />;
  }
  return settings.kind === 'fortigate-ha'
    ? <FortiGateHaStep device={device} hostname={hostname} settings={settings} issues={issues} files={files} save={save} consoleImport={consoleImport} />
    : null;
}

function SanStep({ device, fields, result, project, live, section, update, saveZoning, savePortLicense }: {
  device: DeviceCatalogEntry;
  fields: PlatformField[];
  result: Result;
  project: ProjectInput;
  live: Extract<LiveInterfaceDesign, { kind: 'san' }>['san'];
  section: 'baseline' | 'interfaces';
  update: (patch: Record<string, string>) => void;
  saveZoning: (side: 'A' | 'B', observation?: SanZoningObservation) => void;
  savePortLicense: (side: 'A' | 'B', observation?: SanPortLicenseObservation) => void;
}) {
  const values = project.platform ?? {};
  const sides = sanFabricSides(values);
  const chassisConflict = sides.length === 2 && conflictingMdsLicenseChassis(project.sanPortLicenseObservations,
    device, project.device.hostname, values.sanHostnameB ?? '');
  return <>
    <p className="step-description">{device.product} · {device.os} {device.version}
      {sides.length === 2 ? ' · Fabric A và B độc lập' : ' · Fabric A'}</p>
    {section === 'interfaces' && <>
      <PortCatalog device={device} />
      <SanPlanner project={project} live={live} />
      <details className="catalog">
        <summary>Lệnh kiểm tra switch mới</summary>
        <p>Chạy trên console từng switch và giữ cáp FC rời. Quy trình nằm trong checklist.</p>
        <ReadonlyCommands commands={sanPreflight(device)} />
      </details>
    </>}
    {sides.map((side) => {
      const ports = sanFileName(side, 'ports');
      const prepared = result.files.some(({ name }) => name === ports) || result.previewBlocks.some(({ file }) => file === ports);
      const activation = result.files.some(({ name }) => name === sanFileName(side, 'activate'));
      const shownFields = fields.filter(({ key, section: fieldSection }) =>
        key.endsWith(side) && (fieldSection ?? 'baseline') === section &&
        key !== 'sanMirrorPortsB' && (key !== `sanIsolated${side}` || prepared) && (key !== `sanActive${side}` || activation));
      const hostname = side === 'A' ? project.device.hostname : values.sanHostnameB?.trim() ?? '';
      const vsan = values[`sanVsan${side}`] ?? '';
      const zoningModeValue = device.os === sanMdsOs ? sanMdsZoningModeValue(values, side) : 'basic';
      const zoningMode = zoningModeValue === 'enhanced' ? 'enhanced' : 'basic';
      const activeCommands = sanActiveZoningCommands(device.os, vsan);
      const commands = sanZoningReadback(device, vsan, zoningMode).filter((command) => !activeCommands.includes(command));
      const findings = result.sanZoningReview?.[side]?.findings;
      const licenseBlocked = result.issues.some(({ path }) => path === `platform.sanPortLicense${side}`);
      return <fieldset className="network-row baseline-services" key={side}>
        <legend>Fabric {side}{hostname ? ` · ${hostname}` : ''}</legend>
        {section === 'interfaces' && <DeviceIdentityForm device={project.device} os={device.os} fabric={side} />}
        <div className="form-grid">
          {shownFields.map(({ key, label, hint, options, multiline }) => {
            const portField = key === `sanPorts${side}`;
            const moduleField = key === `sanMdsModule${side}`;
            const zoningModeField = key === `sanMdsZoningMode${side}`;
            const mirror = side === 'B' && portField && sanMirrorsPortsB(values);
            const fieldValue = portField ? sanPortText(values, side) : zoningModeField ? zoningModeValue : values[key] ?? '';
            return <div className={multiline || options || portField ? 'full-width' : ''} key={key}>
              {side === 'B' && portField && <label className="san-port-mirror">
                <input type="checkbox" checked={mirror} onChange={(event) => update({ sanMirrorPortsB: event.target.checked ? 'yes' : '' })} />
                Dùng dải cổng của Fabric A
              </label>}
              {key === `sanActive${side}` && <>
                <SanZoningCheck key={`${device.model}/${device.version}/${hostname}/${vsan}/${zoningMode}`}
                  device={device} hostname={hostname} vsan={vsan} mode={zoningMode} side={side} findings={findings}
                  save={(observation) => saveZoning(side, observation)}
                  resetReview={() => update({ [key]: '' })} />
                {commands.length > 0 && <details className="catalog">
                  <summary>Lệnh kiểm tra cổng và zoning fabric {side}</summary>
                  <ReadonlyCommands commands={commands} />
                </details>}
              </>}
              <Field name={`platform.${key}`} label={label} hint={mirror ? 'Sửa dải cổng tại Fabric A. Kiểm tra giấy phép cổng riêng trên Fabric B.' : hint} issues={result.issues}>
                {(field) => {
                  const control = {
                    ...field, value: fieldValue,
                    onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) =>
                      update({ [key]: event.target.value }),
                  };
                  if (options) return <select {...control} disabled={key === `sanActive${side}` &&
                    (Boolean(findings?.length) || licenseBlocked || (zoningMode === 'enhanced' && !findings))}>
                    {!zoningModeField && <option value="">{moduleField ? 'Chỉ dùng cổng cố định' : 'Chưa đối chiếu'}</option>}
                    {zoningModeField && zoningModeValue !== zoningMode && <option value={zoningModeValue} disabled>Chọn lại chế độ zoning</option>}
                    {options.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
                  </select>;
                  if (multiline) {
                    const { onPaste: _onPaste, onDrop: _onDrop, ...editor } = control;
                    return <textarea {...editor} className="cli-editor" rows={3} spellCheck={false} />;
                  }
                  return <input {...control} autoComplete="off" spellCheck={false} readOnly={mirror}
                    onChange={mirror ? undefined : control.onChange} className={mirror ? 'san-mirrored-range' : undefined} />;
                }}
              </Field>
              {portField && <SanPortControls key={`${device.model}/${device.version}/${hostname}`}
                device={device} inventory={sanFabricPorts(device, values, side)} value={fieldValue} update={mirror ? undefined : (value) => update({ [key]: value })}
                hostname={hostname} summaryId={`field-platform.sanPortLicense${side}`} chassisConflict={chassisConflict}
                observation={project.sanPortLicenseObservations?.[side]}
                save={(observation) => savePortLicense(side, observation)}
                resetReview={() => update({ [`sanActive${side}`]: '' })} />}
            </div>;
          })}
        </div>
      </fieldset>;
    })}
    <IssueList issues={result.issues.filter((issue) => issue.section === section)} />
  </>;
}

function CatalystUplinkStep({ device, project, result, stacked, update, save, designOnly = false }: {
  device: DeviceCatalogEntry;
  project: ProjectInput;
  result: Result;
  stacked: boolean;
  update: (patch: Record<string, string>) => void;
  save: (observation?: CatalystUplinkObservation) => void;
  designOnly?: boolean;
}) {
  const fields = catalystUplinkFields(device).slice(0, stacked ? 2 : 1);
  if (!fields.length) return null;
  const required = requiredCatalystUplinks(device, project.platform, stacked, result.switching?.usedPorts);
  const verified = required.length > 0 && !unmatchedCatalystUplinks(project, stacked, required).length;
  const nativeReviewKey = catalystNativeReviewKey(required);
  return <fieldset className="network-row baseline-services">
    <legend>Uplink module</legend>
    <div className="form-grid">
      {fields.map(({ key, label, options }) => {
        const value = project.platform?.[key] ?? '';
        return <Field key={key} name={`platform.${key}`} label={stacked ? label : 'Module trên switch'} issues={result.issues}>
          {(field) => <select {...field} value={value} onChange={(event) => update({ [key]: event.target.value })}>
            {value && !options?.some((option) => option.value === value) && <option value={value} disabled>{value}</option>}
            {options?.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
          </select>}
        </Field>;
      })}
    </div>
    <p className="field-hint">Chọn PID theo BOM hoặc nhãn module. Cổng nguyên module xuất hiện ngay trong danh mục để cấu hình access, trunk và LACP.</p>
    {!designOnly && !stacked && required.length > 0 && <details className="catalog">
      <summary>Đối chiếu module trước khi tải CLI mạng</summary>
      <p className="field-hint">Dùng console của switch mới. Dán từ dòng lệnh đến dấu nhắc cuối.</p>
      <TopologyObservation key={JSON.stringify([project.device, required])} issues={result.issues} commands={[catalystInventoryCommand]}
        fieldName="platform.uplinkInventory" label="Kết quả show inventory của uplink module" readLabel="Đọc uplink module"
        maxLength={catalystInventoryLength} observed={verified} clearLabel="Xóa inventory đã đọc"
        clear={() => { if (project.catalystUplinkObservation) save(); }} read={(text) => {
          const parsed = readCatalystUplinkInventory(text, project, required);
          if ('error' in parsed) return parsed.error;
          save(parsed.observation);
        }}>
        {verified && <p role="status" className="field-hint">PID đã khớp {required.map(({ pid }) => pid).join(', ')}.</p>}
        {verified && nativeReviewKey && <div className="deployment-review">
          <label><input id="field-platform.uplinkNative" type="checkbox" checked={project.catalystUplinkObservation?.nativeReviewKey === nativeReviewKey}
            onChange={(event) => {
              if (project.catalystUplinkObservation) save({ ...project.catalystUplinkObservation,
                nativeReviewKey: event.target.checked ? nativeReviewKey : undefined });
            }} /> Đã đối chiếu {nativeReviewKey} ở chế độ nguyên cổng</label>
        </div>}
      </TopologyObservation>
    </details>}
  </fieldset>;
}

function SrxFactoryPanel({ project, device, save }: {
  project: ProjectInput;
  device: DeviceCatalogEntry;
  save: (observation?: SrxFactoryObservation, rejected?: true) => void;
}) {
  const [raw, setRaw] = useState('');
  const [error, setError] = useState<string>();
  const plan = useMemo(() => srxInterfacePlan(project, device), [project, device]);
  const target = plan.target;
  if (!target) return null;
  const observation = project.srxFactoryObservation;
  const current = observation && observation.targetKey === srxFactoryKey(device, target) ? observation : undefined;
  const factoryPorts = current && Object.entries(current.ports).filter(([, state]) => state === 'factory-trust').map(([port]) => port);
  return <details className="catalog baseline-services">
    <summary id="field-srxFactory">Đọc cấu hình cổng SRX từ console</summary>
    <p id="srx-factory-hint" className="field-hint">Chạy nhóm lệnh qua console của SRX mới khi cáp dữ liệu còn rời. Dán đủ kết quả, gồm dấu nhắc cuối. CLI tự cập nhật khi wizard đối chiếu được cấu hình cổng.</p>
    <ReadonlyCommands commands={srxFactoryCommands(target)} />
    <div className="field">
      <label htmlFor="srx-factory-output">Kết quả kiểm tra cấu hình SRX</label>
      <textarea id="srx-factory-output" className="cli-editor" rows={5} spellCheck={false} autoComplete="off" value={raw}
        aria-invalid={Boolean(error)} aria-describedby={error ? 'srx-factory-hint srx-factory-error' : 'srx-factory-hint'}
        onChange={(event) => {
          const text = event.target.value;
          if (!text.trim()) {
            setRaw(text);
            setError(undefined);
            if (current || project.srxFactoryRejected) save();
            return;
          }
          const read = readSrxFactoryObservation(text, device, target);
          setError(read.error);
          setRaw(read.observation || text.length > 100_000 ? '' : text);
          if (read.observation || !project.srxFactoryRejected) save(read.observation, read.error ? true : undefined);
        }} />
    </div>
    <div className="switch-form-actions">
      {(current || project.srxFactoryRejected) && <button className="text-button" type="button" onClick={() => {
        setError(undefined);
        setRaw('');
        save();
      }}>Bỏ kết quả console</button>}
    </div>
    {error && <p id="srx-factory-error" className="field-errors" role="alert">{error}</p>}
    {current && <p className="field-hint" role="status">Đã đối chiếu {target.ports.length} cổng.
      {factoryPorts?.length ? ` Khối CLI có lệnh tháo VLAN xuất xưởng trên ${factoryPorts.join(', ')}.` : ' Các cổng đã chọn đang trống.'}</p>}
  </details>;
}

function RoutedTextFields({ fields, values, issues, update }: {
  fields: PlatformField[]; values: Record<string, string>; issues: Issues; update: (patch: Record<string, string>) => void;
}) {
  return <NetworkTextDetails hasText={fields.some(({ key }) => Boolean(values[key]?.trim()))}>
    {fields.map(({ key, label, hint }) => <Field key={key} name={`platform.${key}`} label={label} hint={hint} issues={issues}>
      {({ onPaste: _paste, onDrop: _drop, ...control }) => <textarea {...control} rows={3} className="cli-editor" spellCheck={false}
        value={values[key] ?? ''} onChange={(event) => update({ [key]: event.target.value })} />}
    </Field>)}
  </NetworkTextDetails>;
}

function PlatformStep({ fields, result, baseResult, project, resolved, section, update, openDevice, feedback, rowIssues, saveUplinkObservation, saveSrxObservation, designOnly = false }: {
  fields: PlatformField[];
  result: Result;
  baseResult: Result;
  project: ProjectInput;
  resolved: ProjectInput;
  section: 'baseline' | 'interfaces';
  update: (patch: Record<string, string>) => void;
  openDevice: () => void;
  feedback?: LiveSwitchFeedback;
  rowIssues: readonly { line?: number; message: string }[];
  saveUplinkObservation: (observation?: CatalystUplinkObservation) => void;
  saveSrxObservation: (observation?: SrxFactoryObservation, rejected?: true) => void;
  designOnly?: boolean;
}) {
  const stack = project.deployment?.kind === 'cisco-stackwise' ? project.deployment : undefined;
  const svl = project.deployment?.kind === 'cisco-stackwise-virtual' ? project.deployment : undefined;
  const c1000 = project.deployment?.kind === 'c1000-single-ip' ? project.deployment : undefined;
  const c1300 = project.deployment?.kind === 'c1300-stack' ? project.deployment : undefined;
  const vc = project.deployment?.kind === 'juniper-virtual-chassis' ? project.deployment : undefined;
  const vsf = project.deployment?.kind === 'aruba-vsf' ? project.deployment : undefined;
  const irf = project.deployment?.kind === 'comware-irf' ? project.deployment : undefined;
  const pairedPanosNetwork = project.deployment?.kind === 'panos-ha' && section === 'interfaces';
  const target = result.device;
  const srxDevice = target && supportsSrx(target) && section === 'interfaces' ? target : undefined;
  const panosWebNetwork = pairedPanosNetwork && usesPanosWebHa(target);
  const vcProfile = vc && target && virtualChassisProfile(target.model);
  const vsfChain = vsf && vsfProfile(target)?.family === '6100';
  const { device, values, format, resolveSelection } = switchEditorInput(project, target, section);
  const choices = result.switching ?? baseResult.switching;
  const baseChoices = baseResult.switching;
  let portExample: string | undefined;
  let numberExample: string | undefined;
  if (format && device) {
    const names = portNameMap(device.ports);
    numberExample = stack || svl || c1000 || c1300 || vsf ? '2:1-12' : vc ? '1:0-7' : numberedPortExample(names);
    const [first, second] = names.values();
    if (first) {
      const range = formatPortRange(first, second);
      portExample = typeof resolvePortSelection(range, names) === 'string' ? first : range;
    }
  }
  const shownFields = fields.filter(({ key, section: fieldSection, visibleWhen }) =>
    !key.startsWith('uplinkModule') && (fieldSection ?? 'baseline') === section && (!visibleWhen || values[visibleWhen.key] === visibleWhen.value),
  );
  const routed = section === 'interfaces' && target && supportsRoutedDesign(project, target);
  const routedTextFields = routed ? shownFields.filter(({ key }) => ['ports', 'lags', 'vlans'].includes(key)) : [];
  const inactiveFields = target ? inactivePlatformFields(target, project.platform)
    .filter((field) => (field.section ?? 'baseline') === section) : [];

  return (
    <>
      {pairedPanosNetwork ? <p className="step-description"><strong>Mạng dùng chung của cặp HA</strong> · {panosWebNetwork
        ? 'Cấu hình các cổng dữ liệu và virtual wire trong Web UI của node Active sau khi xác minh cặp.'
        : 'Nhập một lần và nạp candidate trên node Active sau khi xác minh.'}</p>
        : <p className="step-description">{device?.product} · {device?.os ?? vendorLabels[device?.vendor ?? '']} {device?.version}
          {section === 'baseline' && <> · Baseline khuyến nghị</>}
        </p>}
      {section === 'interfaces' && target && (!project.deployment || stack) &&
        <CatalystUplinkStep device={target} project={project} result={result} stacked={Boolean(stack)}
          update={update} save={saveUplinkObservation} designOnly={designOnly} />}
      {section === 'interfaces' && device && device.ports.length > 0 && <PortCatalog device={device} />}
      {section === 'interfaces' && device?.vendor === 'paloalto' && shownFields.some(({ key }) => key === 'layer3') &&
        <PanosNetworkPlanner project={project} device={device} issues={rowIssues} />}
      {routed && target && <>
        <RoutedNetworkPlanner project={project} device={target} issues={rowIssues} />
        <RoutedTextFields fields={routedTextFields} values={values} issues={result.issues} update={update} />
      </>}
      {format && baseChoices && device && shownFields.some(({ key }) => key === 'vlans') && shownFields.some(({ key }) => key === 'ports') &&
        <SwitchBatchPlanner format={format} choices={baseChoices} ports={device.ports} os={device.os} resolveSelection={resolveSelection}
          portExample={portExample} numberExample={numberExample} lagPortGroup={c1000 ? (port) => port.name.split('/')[0].at(-1) ?? '' : undefined}
          feedback={feedback} />}
      {format && !choices && <p className="field-hint">
        Nhập hostname hợp lệ để dùng biểu mẫu chọn cổng và VLAN. <button className="text-button" type="button" onClick={openDevice}>Mở Thiết bị</button>
      </p>}
      {!shownFields.length && !panosWebNetwork && <p className="step-description">
        {section === 'interfaces' ? 'Tổ hợp này chỉ hỗ trợ xuất baseline quản trị.' : 'Chưa có trường baseline cho tổ hợp đã chọn.'}
      </p>}
      {inactiveFields.length > 0 && <details className="catalog inactive-platform">
        <summary>Thiết kế đã lưu từ firmware khác</summary>
        <p>Dữ liệu này được giữ trong thiết kế. Chọn firmware có hỗ trợ để chỉnh sửa và xuất CLI.</p>
        <button className="text-button" type="button" onClick={openDevice}>Chọn firmware</button>
        {inactiveFields.map(({ key, label }) => <div key={key}>
          <h3>{label}</h3>
          <pre id={`field-platform.${key}`} tabIndex={-1}><code>{project.platform?.[key]}</code></pre>
        </div>)}
      </details>}
      <div className="form-grid baseline-form">
        {shownFields.filter((field) => !routedTextFields.includes(field)).map(({ key, label, hint, options, multiline }) => (
          <div className={multiline || (srxDevice && key === 'factoryReviewed') ? 'full-width' : ''} key={key}>
            {srxDevice && key === 'factoryReviewed' && !rowIssues.length && <SrxFactoryPanel
              key={JSON.stringify([project.device, resolved.platform?.ports, resolved.platform?.lags, resolved.platform?.vlans])}
              project={resolved} device={srxDevice} save={saveSrxObservation} />}
            <Field name={`${irf && section === 'interfaces' ? 'deployment' : 'platform'}.${key}`} label={label} hint={key === 'ports' && portExample && format
              ? stack || svl || c1000 ? `Ghi rõ member, ví dụ 2:1-12,access,20 hoặc 1:23,trunk,20+30,30. Dùng + để ghép các dải.`
                : c1300 ? 'Ghi rõ unit, ví dụ 2:1-12,access,20 hoặc te1/0/1,trunk,20+30,30. SFP+ số 3 và 4 dùng cho stack.'
                : vc ? 'Ghi rõ member, ví dụ 1:0-5 access USERS hoặc 0:7 trunk USERS,VOICE. Dùng + để ghép các dải.'
                : vsfChain ? 'Ghi rõ member, ví dụ 2:5-8 access 20 hoặc 1:9 trunk 20 tagged 20,30. Cổng VSF và MAD dành riêng cho stack.'
                : vsf ? 'Ghi rõ member, ví dụ 2:1-12 access 20 hoặc 1:23 trunk 20 tagged 20,30. Cổng VSF dành riêng cho vòng.'
                : irf ? 'Ghi rõ member, ví dụ GigabitEthernet2/0/1-12 access 20 hoặc GigabitEthernet1/0/13-16 trunk 20 20,30.'
                : `${hint ?? ''} ${switchPortExamples(format, portExample, numberExample)}`.trim()
              : c1000 && key === 'lacp' ? 'Nhóm 1–6. Chỉ dùng cổng của một switch, ví dụ 1,active,2:21-22,trunk,20+30,30.'
              : svl && key === 'vlans' && !stackwiseVirtualProfile(target)?.nextGeneration ? `${hint ?? ''} VLAN 4094 dành cho StackWise Virtual.`
              : svl && key === 'lacp' ? `Nhóm 1–${svlMaxUserPortChannel}. Ví dụ 10,active,1:21+2:21,trunk,20+30,30. Ghép cổng qua hai member để dự phòng.`
              : stack && key === 'lacp' ? 'Ví dụ 10,active,1:11+2:11,trunk,20+30,30. Đầu đối diện dùng cùng một nhóm LACP.'
              : c1300 && key === 'lacp' ? 'Ví dụ 1,te1/0/1+te2/0/1,trunk,20+30,30. Đầu đối diện phát LACP cho cùng một nhóm.'
              : c1300 && key === 'routingIntent' ? 'IP routing bật mặc định. Khi thêm SVI, kiểm tra IP/subnet và đường đi giữa SVI với VLAN quản trị mặc định.'
              : vcProfile && key === 'lags' ? `AE từ ae0 đến ae${(vcProfile.lagGroups ?? 128) - 1}, 2–${vcProfile.lagMembers} cổng đồng tốc. Ví dụ ae0 active 0:6 1:6, rồi ae0 trunk USERS,VOICE trong ô access/trunk.`
              : vsfChain && key === 'lags' ? 'Ví dụ 10 active 1:10,2:10 trunk 20 tagged 20,30. Chọn hai cổng đồng tốc còn trống.'
              : vsf && key === 'lags' ? 'Ví dụ 10 active 1:24,2:24 trunk 20 tagged 20,30. Dùng cổng đồng tốc và cùng nhóm LACP ở đầu đối diện.'
              : irf && key === 'lacp' ? 'Ví dụ 10 GigabitEthernet1/0/23,GigabitEthernet2/0/23 trunk 20 20,30. Hai cổng thuộc cùng nhóm LACP ở đầu đối diện.'
              : hint} issues={result.issues}>
              {({ onPaste, onDrop, ...field }) => {
                const common = {
                  ...field, value: values[key] ?? '',
                  onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) =>
                    update({ [key]: event.target.value }),
                };
                if (options) return <select {...common} disabled={Boolean(srxDevice && key === 'factoryReviewed' && !project.srxFactoryObservation)}>
                  {!options.some(({ value }) => value === '') && <option value="">Chưa chọn</option>}
                  {common.value && !options.some(({ value }) => value === common.value) &&
                    <option value={common.value} disabled>Giá trị trong bản nháp chưa hợp lệ</option>}
                  {options.map(({ value, label }) => <option key={value} value={value}>
                    {c1300 && key === 'routingIntent' ? 'Cho phép định tuyến IPv4 theo thiết kế, kể cả VLAN quản trị' : label}</option>)}
                </select>;
                if (multiline) return <textarea {...common} className="cli-editor" rows={3} spellCheck={false} />;
                return <input {...common} onPaste={onPaste} onDrop={onDrop} autoComplete="off" spellCheck={false} />;
              }}
            </Field>
          </div>
        ))}
      </div>
      {section === 'baseline' && <div className="baseline-items">
        {result.baselineItems.map((item) => <article className="baseline-item" key={item.code}>
          <div className="item-heading"><h3><code>{item.code}</code> {item.label}</h3>
            <span className={`status ${item.status}`}>{statusLabels[item.status]}</span></div>
          <div className="item-value"><strong>{item.value}</strong> <span>{item.source}</span></div>
          <p>{item.criterion}</p><p>{item.evidence}</p>
          {item.url && <a href={item.url} target="_blank" rel="noreferrer">Tài liệu chính hãng</a>}
        </article>)}
      </div>}
      <IssueList issues={result.issues.filter((issue) => issue.section === section)} />
    </>
  );
}

function BaselineStep({ project, result, update }: {
  project: ProjectInput;
  result: Result;
  update: (patch: BaselineOverrides) => void;
}) {
  const { baseline } = project;
  const profile = profiles.find(({ id }) => id === project.profile);
  const defaultTls = profile?.tls === 'modern' ? 'TLS 1.2/1.3' : 'Giữ cấu hình trên thiết bị';
  const [adminCertInitiallyOpen] = useState(() => Boolean(baseline.adminCertName || baseline.adminCertHosts));
  const supportedTimezones = timezoneOptions.filter(({ value }) => value === 'manual' || fortiTimezone(project.device.version, value));
  const savedTimezone = baseline.timezone || 'manual';
  const groups = [...new Set(result.baselineItems.map(({ group }) => group))];
  const dnsTransport = fortiDnsTransports.find(({ value }) => value === baseline.dnsTransport);
  function serviceField(name: 'dnsPrimary' | 'dnsSecondary' | 'ntpPrimary' | 'ntpSecondary', label: string) {
    return <Field name={`baseline.${name}`} label={label}
      hint={name === 'ntpSecondary' ? 'Nguồn dự phòng nếu có.' : undefined} issues={result.issues}>
      {(field) => <input {...field} value={baseline[name] ?? ''} autoComplete="off" spellCheck={false}
        onChange={(event) => update({ [name]: event.target.value, ...(name.startsWith('dns') ? { syslogReviewed: undefined } : {}) })} />}
    </Field>;
  }
  return (
    <>
      <p className="step-description"><strong>{internalStandard.id} v{internalStandard.version}</strong> · {internalStandard.state}. Chọn giá trị phù hợp với thiết kế triển khai.</p>
      <div className="form-grid baseline-form">
        <Field name="baseline.idleMinutes" label="Timeout quản trị (phút)" issues={result.issues}>
          {(field) => (
            <input {...field} inputMode="numeric" placeholder={profile ? `${profile.idleMinutes} (theo baseline)` : 'Chọn profile'}
              value={baseline.idleMinutes ?? ''}
              onChange={(event) => update({ idleMinutes: event.target.value })} />
          )}
        </Field>
        <Field name="baseline.tls" label="TLS cho HTTPS quản trị" issues={result.issues}>
          {(field) => (
            <select {...field} value={baseline.tls ?? ''} onChange={(event) => update({ tls: event.target.value })}>
              <option value="">{profile ? `Theo baseline · ${defaultTls}` : 'Chọn profile'}</option>
              {baseline.tls && baseline.tls !== 'modern' && baseline.tls !== 'default' &&
                <option value={baseline.tls} disabled>Giá trị trong bản nháp chưa hợp lệ</option>}
              <option value="modern">TLS 1.2 và 1.3</option>
              <option value="default">Giữ cấu hình trên thiết bị</option>
            </select>
          )}
        </Field>
        <Field name="baseline.timezone" label="Múi giờ" issues={result.issues}
          hint="Chọn theo quy ước thời gian của hệ thống log. Mặc định giữ múi giờ trên thiết bị.">
          {(field) => <select {...field} value={savedTimezone} onChange={(event) => update({ timezone: event.target.value })}>
            {!supportedTimezones.some(({ value }) => value === savedTimezone) &&
              <option value={savedTimezone} disabled>Giá trị trong bản nháp chưa hợp lệ</option>}
            {supportedTimezones.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
          </select>}
        </Field>
      </div>
      <details className="catalog baseline-services" open={adminCertInitiallyOpen || undefined}>
        <summary>Chứng thư HTTPS quản trị (tùy chọn)</summary>
        <p>Dùng chứng thư cục bộ đã cài trên FortiGate. Kiểm tra SAN, hạn dùng và chuỗi CA cho các địa chỉ quản trị. Đổi chứng thư có thể ngắt phiên GUI.</p>
        <div className="form-grid">
          <Field name="baseline.adminCertName" label="Tên chứng thư cục bộ" issues={result.issues}>
            {(field) => <input {...field} value={baseline.adminCertName ?? ''} autoComplete="off" spellCheck={false}
              onChange={(event) => update({ adminCertName: event.target.value, adminCertReviewed: undefined })} />}
          </Field>
          <Field name="baseline.adminCertHosts" label="Tên DNS hoặc IPv4 quản trị" issues={result.issues}
            hint="Nếu có nhiều địa chỉ HTTPS, phân cách bằng dấu phẩy hoặc dấu cách.">
            {(field) => <input {...field} value={baseline.adminCertHosts ?? ''} autoComplete="off" spellCheck={false}
              onChange={(event) => update({ adminCertHosts: event.target.value, adminCertReviewed: undefined })} />}
          </Field>
        </div>
        {result.fortiAdminCert && <>
          <details className="catalog">
            <summary>Lệnh kiểm tra chứng thư</summary>
            <ReadonlyCommands commands={result.fortiAdminCert.preflight} />
          </details>
          <Field name="baseline.adminCertReviewed" label="Đối chiếu chứng thư trước khi tải" issues={result.issues}
            hint={'Đối chiếu chứng thư đã cài, SAN và chuỗi CA. Với RSA, kiểm tra khóa từ 2048 bit. Ghi lại chứng thư đang dùng và giữ console để khôi phục.' +
              (project.deployment?.kind === 'fortigate-ha' || isFgcpFortiLink(project.deployment) ? ' Kiểm tra chứng thư và đồng bộ trên cả hai node.' : '')}>
            {(field) => <input {...field} type="checkbox" className="admin-cert-checkbox" disabled={!result.fortiAdminCert?.reviewKey}
              checked={Boolean(result.fortiAdminCert?.reviewKey && baseline.adminCertReviewed === result.fortiAdminCert.reviewKey)}
              onChange={(event) => update({ adminCertReviewed: event.target.checked ? result.fortiAdminCert?.reviewKey : undefined })} />}
          </Field>
        </>}
      </details>
      <details className="catalog baseline-services">
        <summary>Máy chủ DNS và NTP (tùy chọn)</summary>
        <p>Nhập hai resolver nếu cấu hình DNS của FortiGate. Với NTP, nhập nguồn chính và nguồn dự phòng nếu có.</p>
        <div className="form-grid">
          {serviceField('dnsPrimary', 'DNS 1 (IPv4)')}
          {serviceField('dnsSecondary', 'DNS 2 (IPv4)')}
          <Field name="baseline.dnsTransport" label="Giao thức DNS" issues={result.issues}>
            {(field) => <select {...field} value={baseline.dnsTransport ?? ''}
              onChange={(event) => update({ dnsTransport: event.target.value, syslogReviewed: undefined })}>
              <option value="">Chưa chọn</option>
              {baseline.dnsTransport && !dnsTransport &&
                <option value={baseline.dnsTransport} disabled>Giá trị trong bản nháp chưa hợp lệ</option>}
              {fortiDnsTransports.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
            </select>}
          </Field>
          {dnsTransport && dnsTransport.value !== 'cleartext' && <Field name="baseline.dnsServerHostnames"
            label="Tên trên chứng thư DNS" issues={result.issues}
            hint="Nhập 1–4 FQDN cách nhau bằng dấu cách. Dùng một tên nếu chứng thư của cả hai resolver cùng khớp tên đó.">
            {(field) => <input {...field} value={baseline.dnsServerHostnames ?? ''} autoComplete="off" spellCheck={false}
              onChange={(event) => update({ dnsServerHostnames: event.target.value, syslogReviewed: undefined })} />}
          </Field>}
          {serviceField('ntpPrimary', 'NTP 1 (IPv4 hoặc FQDN)')}
          {serviceField('ntpSecondary', 'NTP 2 (IPv4 hoặc FQDN)')}
        </div>
      </details>
      <details className="catalog baseline-services">
        <summary>Chuyển log đến FortiAnalyzer (tùy chọn)</summary>
        <p>Dùng collector nội bộ có chứng thư OFTP theo serial. Rà các loại log được phép gửi theo bộ lọc FortiGate trước khi áp dụng.</p>
        <div className="form-grid">
          <Field name="baseline.fortianalyzerServer" label="FortiAnalyzer (IPv4 hoặc FQDN)" issues={result.issues}>
            {(field) => <input {...field} value={baseline.fortianalyzerServer ?? ''} autoComplete="off" spellCheck={false}
              onChange={(event) => update({ fortianalyzerServer: event.target.value })} />}
          </Field>
          <Field name="baseline.fortianalyzerSerial" label="Serial FortiAnalyzer" issues={result.issues}
            hint="Lấy serial tại Dashboard → System Information của FortiAnalyzer. Đối chiếu chứng thư OFTP trước khi nạp CLI.">
            {(field) => <input {...field} value={baseline.fortianalyzerSerial ?? ''} autoComplete="off" spellCheck={false}
              onChange={(event) => update({ fortianalyzerSerial: event.target.value })} />}
          </Field>
        </div>
      </details>
      <details className="catalog baseline-services">
        <summary>Chuyển log qua Syslog TLS (tùy chọn)</summary>
        <p>Dùng collector hỗ trợ TCP/TLS và octet-counted framing. Wizard cấu hình đích chính <code>syslogd</code>. Nếu collector yêu cầu chứng thư client, cấu hình chứng thư theo thiết kế.</p>
        <div className="form-grid">
          <Field name="baseline.syslogServer" label="Máy chủ Syslog (IPv4 hoặc FQDN)" issues={result.issues}>
            {(field) => <input {...field} value={baseline.syslogServer ?? ''} autoComplete="off" spellCheck={false}
              onChange={(event) => {
                const syslogServer = event.target.value;
                update(syslogServer ? { syslogServer, syslogReviewed: undefined }
                  : { syslogServer, syslogReviewed: undefined, syslogFormat: undefined, syslogPort: undefined });
              }} />}
          </Field>
          <Field name="baseline.syslogPort" label="Cổng TCP của Syslog" issues={result.issues}
            hint={`Để trống để dùng ${fortiSyslogDefaultPort}.`}>
            {(field) => <input {...field} inputMode="numeric" value={baseline.syslogPort ?? ''} placeholder={fortiSyslogDefaultPort}
              onChange={(event) => update({ syslogPort: event.target.value, syslogReviewed: undefined })} />}
          </Field>
          <Field name="baseline.syslogFormat" label="Định dạng Syslog" issues={result.issues}>
            {(field) => <select {...field} value={baseline.syslogFormat || 'default'}
              onChange={(event) => update({ syslogFormat: event.target.value, syslogReviewed: undefined })}>
              {baseline.syslogFormat && !fortiSyslogFormats.some(({ value }) => value === baseline.syslogFormat) &&
                <option value={baseline.syslogFormat} disabled>Định dạng trong bản nháp chưa hợp lệ</option>}
              {fortiSyslogFormats.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
            </select>}
          </Field>
          <div className="full-width">
            <Field name="baseline.syslogReviewed" label="Xác nhận collector Syslog" issues={result.issues}
              hint={`Đối chiếu listener TLS, CA ký chứng thư server và các loại log được phép gửi theo bộ lọc syslogd.${
                result.device?.hypervisor || result.device?.cloudProvider ? ' Với FortiGate-VM, kiểm tra license cho phép mức mã hóa High.' : ''}`}>
              {(field) => <select {...field} value={baseline.syslogReviewed === 'yes' ? 'yes' : ''}
                onChange={(event) => update({ syslogReviewed: event.target.value })}>
                <option value="">Chưa đối chiếu</option>
                <option value="yes">Đã đối chiếu CA, listener TLS và loại log</option>
              </select>}
            </Field>
          </div>
        </div>
      </details>
      <IssueList issues={result.issues.filter(({ section }) => section === 'baseline')} />
      <div className="baseline-items" aria-label="Trạng thái từng mục baseline">
        {groups.map((group) => {
          const items = result.baselineItems.filter((item) => item.group === group);
          return (
            <details className="catalog baseline-group" key={group}>
              <summary>{group} <span>· {items.length} mục</span></summary>
              <div className="baseline-items">
                {items.map((item) => (
                  <article key={item.id} className="baseline-item">
                    <div className="item-heading">
                      <h3><code>{item.code}</code> {item.label}</h3>
                      <span className={`status ${item.status}`}>{statusLabels[item.status]}</span>
                    </div>
                    <div className="item-value"><strong>{item.value || '—'}</strong> <span>{item.source}</span></div>
                    {item.note && <p>{item.note}</p>}
                    <details className="control-evidence">
                      <summary>Khuyến nghị và cách kiểm tra</summary>
                      <p>{item.criterion}</p><p>{item.evidence}</p>
                      {item.url && <a href={item.url} target="_blank" rel="noreferrer">Tài liệu Fortinet</a>}
                    </details>
                  </article>
                ))}
              </div>
            </details>
          );
        })}
      </div>
    </>
  );
}

function PortCatalog({ device }: { device: NonNullable<Result['device']> }) {
  const capability = (enabled: boolean) => enabled ? 'Có' : 'Chặn';
  const virtual = Boolean(device.hypervisor || device.cloudProvider);
  const san = isSanDevice(device);
  return (
    <details className="catalog">
      <summary>Danh sách cổng và khả năng cấu hình ({isMds9132t(device) ? 'tối đa ' : ''}{device.ports.length})</summary>
      <p>{san ? 'Dải cổng FC theo model. Đối chiếu license và transceiver trước khi bật cổng.'
        : virtual
        ? 'Đối chiếu tên CLI với vNIC đã gắn, ánh xạ MAC và mạng ảo trước khi áp dụng.'
        : 'Đối chiếu tên CLI, khả năng cấu hình và nguồn theo model. Kiểm tra membership và các tham chiếu trên thiết bị trước khi áp dụng.'}</p>
      <div className="catalog-table" tabIndex={0} role="region" aria-label={virtual ? 'Bảng cổng ảo' : 'Bảng cổng vật lý'}>
        <table>
          <thead>
            <tr><th>Tên CLI</th><th>Vai trò / cổng</th>
              {!san && <><th>{device.fortios ? (device.cloudProvider && device.cloudProvider !== 'OCI' ? 'Alias' : 'IPv4 / alias') : 'Cấu hình riêng'}</th>
                <th>{device.fortios ? 'VLAN parent' : 'VLAN'}</th><th>LACP member</th></>}
              <th>Xác minh</th></tr>
          </thead>
          <tbody>
            {device.ports.map((port) => (
              <tr key={port.name}>
                <th scope="row">{port.cliNameVerified === false ? 'Chưa xác minh' : <code>{port.name}</code>}</th>
                <td>{port.label} · {port.role} · {port.media}</td>
                {!san && <><td>{capability(port.physical)}</td><td>{capability(port.vlan)}</td><td>{capability(port.lacp)}</td></>}
                <td>{port.verification}{port.note && <small>{port.note}</small>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {device.sources.length > 0 && (
        <ul className="source-links">
          {device.sources.map(({ label, url }) => (
            <li key={url}><a href={url} target="_blank" rel="noreferrer">{label}</a></li>
          ))}
        </ul>
      )}
    </details>
  );
}

function PortSelectionEditor({ virtual, count, children }: { virtual: boolean; count: number; children: ReactNode }) {
  if (virtual) return <>{children}</>;
  return <details className="catalog forti-single-editor" open={count > 0 || undefined}>
    <summary>Chọn từng cổng trong danh mục{count > 0 && ` (${count})`}</summary>
    {children}
  </details>;
}

function NetworkStep({ project, design = project, liveIssues = [], tableIssues, result, initialSection, setProject, clustered = false, primary }: {
  project: ProjectInput;
  design?: ProjectInput;
  liveIssues?: Extract<LiveInterfaceDesign, { kind: 'forti' }>['issues'];
  tableIssues?: Extract<LiveInterfaceDesign, { kind: 'forti' }>['tableIssues'];
  result: Result;
  initialSection: InterfaceSection;
  setProject: Dispatch<SetStateAction<ProjectInput>>;
  clustered?: boolean;
  primary?: FortiPrimaryTarget;
}) {
  const [section, setSection] = useState(initialSection);
  const focusCleanup = useRef(false);
  const { device, issues } = result;
  useLayoutEffect(() => {
    if (!focusCleanup.current) return;
    focusCleanup.current = false;
    const paths = ['factory.dhcpClientPorts', 'factory.confirmed', 'fortilink.confirmed'];
    const pending = paths.flatMap((path) => issues.filter((issue) => issue.path === path));
    for (const issue of pending) {
      if (issue.path === 'factory.dhcpClientPorts' && document.getElementById('field-factory.dhcpClientReviewed')?.matches(':not(:checked)')) {
        document.getElementById('field-factory.dhcpClientReviewed')?.focus();
        return;
      }
      if (focusIssue(issue)) return;
    }
    document.getElementById('field-factory')?.focus();
  }, [issues]);
  if (!device) return <p className="step-description">Chọn model và build có trong catalog để cấu hình interface.</p>;
  const { cloudProvider, hypervisor } = device;
  const oci = cloudProvider === 'OCI';
  const ociStatic = oci && project.physical.some(({ cidr }) => Boolean(cidr));
  const virtual = Boolean(cloudProvider || hypervisor);
  const labels = virtual ? { ...sectionLabels, physical: 'Cổng ảo' } : sectionLabels;

  const physicalPorts = device.ports.filter((port) => port.physical);
  const memberPorts = device.ports.filter((port) => port.lacp);
  const vlanParents = [
    ...device.ports.filter((port) => port.vlan).map((port) => port.name),
    ...(virtual ? [] : design.aggregates.map(({ name }) => name).filter(Boolean)),
  ];
  const hasOptions = { physical: physicalPorts.length > 0, aggregates: memberPorts.length >= 2, vlans: vlanParents.length > 0 };
  const removableOnly = section !== 'physical' && !hasOptions[section] && virtual;
  const showTabs = !cloudProvider || project.aggregates.length > 0 || project.vlans.length > 0;

  function addRow() {
    setProject((current) => {
      const common = { alias: '', cidr: '' };
      switch (section) {
        case 'physical':
          return { ...current, physical: [...current.physical, { port: cloudProvider ? physicalPorts[0].name : '', ...common }] };
        case 'aggregates':
          return { ...current, aggregates: [...current.aggregates, { name: '', members: [], mode: '', ...common }] };
        case 'vlans':
          return { ...current, vlans: [...current.vlans, { name: '', parent: '', vlanId: '', ...common }] };
      }
    });
  }

  function updateRow<K extends InterfaceSection>(key: K, index: number, patch: Partial<ProjectInput[K][number]>) {
    setProject((current) => keepImportedForTarget({
      ...current,
      [key]: current[key].map((row, rowIndex) => rowIndex === index ? { ...row, ...patch } : row),
      ...(virtual && current.platform?.virtualPortsReviewed
        ? { platform: { ...current.platform, virtualPortsReviewed: '' } } : {}),
    }, result.factoryKey));
  }

  const rows = project[section];
  const fortilinkKey = result.fortilinkPorts.join(',');
  const fortilink = project.fortilink?.ports === fortilinkKey &&
    (!project.fortilink.fromShow || project.fortilink.targetKey === result.factoryKey) ? {
    ...project.fortilink,
    confirmed: project.fortilink.targetKey === result.factoryKey && project.fortilink.confirmed,
  } : undefined;
  const setFortilink = (mode: NonNullable<ProjectInput['fortilink']>['mode'], members = '', confirmed = false, disableNtp = false, fromShow = false, autoDelete?: true) => {
    setProject((current) => ({
      ...current,
      factory: (current.fortilink?.mode === 'delete') !== (mode === 'delete') ? clearReferenceSelections(current.factory) : current.factory,
      fortilink: { ports: fortilinkKey, mode, members, confirmed, disableNtp, targetKey: result.factoryKey, fromShow, autoDelete },
    }));
  };
  const factory = factoryForTarget(project.factory, result.factoryKey);
  const allowPortCleanup = !clustered || evidenceMatchesPrimary(project.fortiEvidence, primary);
  const evidence = allowPortCleanup && !project.fortiEvidence?.sourceChanged ? project.fortiEvidence : undefined;
  const plannedDhcp = plannedDhcpForDeletion(evidence, factory, result.usedPhysicalPorts, fortilink?.mode === 'delete');
  const restoredReview = result.restoredPortReview;
  const observedPortCleanup = planObservedCleanup(evidence, result.usedPhysicalPorts, result.lacpMembers ?? [], result.fortilinkPorts,
    device.ports, result.memberAddresses);
  const preparedCleanup = allowPortCleanup ? prepareObservedPortSelections(project, observedPortCleanup, result.factoryKey,
    result.fortilinkPorts, result.memberAddresses, primary) : project;
  function saveFactory(input: ProjectInput['factory']) {
    setProject((current) => {
      const previous = factoryForTarget(current.factory, result.factoryKey);
      const before = lanSwitchesToDelete(previous, result.usedPhysicalPorts).sort().join(',');
      const after = lanSwitchesToDelete(input, result.usedPhysicalPorts).sort().join(',');
      const addresses = new Set((input?.addressNames ?? '').split(/[ ,]+/).filter(Boolean));
      const removedAddress = (previous?.addressNames ?? '').split(/[ ,]+/).some((name) => name && !addresses.has(name));
      const prepared = before === after && !removedAddress ? input : clearReferenceSelections(input);
      const helperIds = new Set((prepared?.helperIds ?? '').split(/[ ,]+/).filter(Boolean));
      return { ...current, factory: prepared && { ...prepared, key: result.factoryKey,
        ...(prepared.observedHelpers ? { observedHelpers: prepared.observedHelpers.filter(({ id }) => helperIds.has(id)) } : {}) } };
    });
  }
  return (
    <>
      {clustered && <h3>{virtual ? 'Cổng ảo và VLAN dùng chung' : 'Cổng, LACP và VLAN dùng chung'}</h3>}
      {clustered && <p className="field-hint">{primary
        ? <>Kiểm tra và nạp các tệp mạng trên Primary <strong>{primary.name}</strong> · {primary.serial}.</>
        : 'Có thể soạn thiết kế ngay. Đọc trạng thái FGCP để xác định Primary trước khi kiểm tra cổng trên cụm.'}</p>}
      {virtual && <p className="step-description">{oci
        ? 'Sau khi gắn vNIC thứ hai và khởi động lại VM, đối chiếu MAC của port2. Có thể đặt alias và IPv4 tĩnh đúng theo private IP và subnet của vNIC trên OCI.'
        : cloudProvider
        ? `Đối chiếu port2 với NIC trên ${cloudProvider}. Wizard đặt alias cho port2 và giữ IP, DHCP, định tuyến theo cấu hình cloud.`
        : hypervisor === 'Nutanix AHV' ? 'Đối chiếu vNIC trên Nutanix AHV. Wizard cấu hình IPv4 và alias cho port2.'
        : 'Đối chiếu cổng ảo trên hypervisor. Wizard cấu hình IPv4 và VLAN cho các vNIC dữ liệu đã chọn.'}</p>}
      {!virtual && <FortiNetworkBatch project={project} design={design} device={device} issues={liveIssues} tableIssues={tableIssues} />}
      <PortSelectionEditor virtual={virtual} count={project.physical.length + project.aggregates.length + project.vlans.length}>
      {showTabs && <div className="segment" role="group" aria-label="Loại interface">
          {sections.filter((key) => key === 'physical' || project[key].length > 0 ||
            (!cloudProvider && (!hypervisor || key !== 'aggregates'))).map((key) => (
          <button id={`field-${key}`} type="button" key={key} aria-pressed={section === key} onClick={() => setSection(key)}>
            {labels[key]} <span>{project[key].length}</span>
          </button>
        ))}
      </div>}
      {rows.length === 0 && (
        <p className="network-empty">
          {hasOptions[section]
            ? 'Chưa có mục nào. Thêm cấu hình nếu cần.'
            : 'Catalog chưa có cổng hoặc parent đủ điều kiện cho mục này.'}
        </p>
      )}
      {removableOnly && rows.length > 0 && <p className="network-empty">Profile hiện tại chưa hỗ trợ mục này. Xóa các mục đã nhập để tiếp tục xuất cấu hình mạng.</p>}
      <div className="network-rows">
        {rows.map((row, index) => {
          const key = `${section}.${index}`;
          return (
            <fieldset id={`field-${key}`} tabIndex={-1} key={key} className="network-row">
              <legend>{labels[section]} {index + 1}</legend>
              {removableOnly ? <p className="field-hint">{'name' in row && row.name ? row.name : 'Chưa đặt tên'}</p> : <div className="form-grid">
                {'port' in row ? (
                    <Field name={`${key}.port`} label={labels.physical} issues={issues}>
                    {(field) => (
                      <select {...field} value={row.port}
                        onChange={(event) => updateRow('physical', index, { port: event.target.value })}>
                        <option value="">Chọn cổng</option>
                        {row.port && !physicalPorts.some(({ name }) => name === row.port) &&
                          <option value={row.port} disabled>{row.port} · không có trong danh mục</option>}
                        {physicalPorts.map(({ name, label }) => <option key={name} value={name}>{name} · {label}</option>)}
                      </select>
                    )}
                  </Field>
                ) : (
                  <Field name={`${key}.name`} label="Tên interface" issues={issues}>
                    {(field) => (
                      <input {...field} spellCheck={false} autoComplete="off" value={row.name}
                        onChange={(event) => updateRow(section, index, { name: event.target.value })} />
                    )}
                  </Field>
                )}
                {'members' in row && (
                  <>
                    <Field name={`${key}.mode`} label="Chế độ LACP" issues={issues}>
                      {(field) => (
                        <select {...field} value={row.mode}
                          onChange={(event) => updateRow('aggregates', index, { mode: event.target.value })}>
                          <option value="">Active (mặc định)</option>
                          {row.mode && row.mode !== 'active' && row.mode !== 'passive' &&
                            <option value={row.mode} disabled>Giá trị trong bản nháp chưa hợp lệ</option>}
                          <option value="active">Active</option>
                          <option value="passive">Passive</option>
                        </select>
                      )}
                    </Field>
                    <fieldset id={`field-${key}.members`} tabIndex={-1} className="member-picker full-width"
                      aria-describedby={issues.some(({ path }) => path === `${key}.members`) ? `field-${key}.members-issues` : undefined}>
                      <legend>Cổng thành viên</legend>
                      <div className="member-grid">
                        {memberPorts.map(({ name }) => (
                          <label key={name}>
                            <input type="checkbox" checked={row.members.includes(name)} onChange={(event) => {
                              const members = event.target.checked
                                ? [...row.members, name]
                                : row.members.filter((member) => member !== name);
                              updateRow('aggregates', index, { members });
                            }} /> <code>{name}</code>
                          </label>
                        ))}
                        {[...new Set(row.members.filter((name) => !memberPorts.some((port) => port.name === name)))].map((name) => (
                          <label key={name}>
                            <input type="checkbox" checked onChange={() => updateRow('aggregates', index, {
                              members: row.members.filter((member) => member !== name),
                            })} /> <code>{name || 'Chưa chọn tên cổng'}</code> · ngoài danh mục LACP
                          </label>
                        ))}
                      </div>
                      {issues.some(({ path }) => path === `${key}.members`) && <div id={`field-${key}.members-issues`}>
                        {issues.filter(({ path }) => path === `${key}.members`).map(({ message, severity }, i) =>
                          <p className={severity === 'error' ? 'field-errors' : 'field-hint'} key={i}>{message}</p>)}
                      </div>}
                    </fieldset>
                  </>
                )}
                {'parent' in row && (
                  <>
                    <Field name={`${key}.parent`} label="Parent" issues={issues}>
                      {(field) => (
                        <select {...field} value={row.parent}
                          onChange={(event) => updateRow('vlans', index, { parent: event.target.value })}>
                          <option value="">Chọn parent</option>
                          {row.parent && !vlanParents.includes(row.parent) && <option value={row.parent}>{row.parent} (không còn trong danh sách)</option>}
                          {[...new Set(vlanParents)].map((parent) => <option key={parent} value={parent}>{parent}</option>)}
                        </select>
                      )}
                    </Field>
                    <Field name={`${key}.vlanId`} label="VLAN ID" issues={issues}>
                      {(field) => (
                        <input {...field} inputMode="numeric" value={row.vlanId}
                          onChange={(event) => updateRow('vlans', index, { vlanId: event.target.value })} />
                      )}
                    </Field>
                  </>
                )}
                <Field name={`${key}.alias`} label={cloudProvider && !oci ? 'Alias' : 'Alias (tùy chọn)'} issues={issues}
                  hint="Tối đa 25 ký tự gồm chữ ASCII, số, khoảng trắng, dấu . _ -">
                  {(field) => (
                    <input {...field} value={row.alias} autoComplete="off"
                      onChange={(event) => updateRow(section, index, { alias: event.target.value })} />
                  )}
                </Field>
                {(!cloudProvider || oci || row.cidr) && <Field name={`${key}.cidr`} label="IPv4/CIDR (tùy chọn)" issues={issues}
                  hint={oci ? 'Nhập private IPv4 của vNIC đã gắn và prefix subnet trên OCI. Để trống để giữ địa chỉ hiện tại.'
                    : cloudProvider ? 'Xóa IPv4/CIDR trong bản nháp để giữ địa chỉ đã cấp trên cloud.' : undefined}>
                  {(field) => (
                    <input {...field} value={row.cidr} placeholder={oci ? 'VD: 10.0.4.2/24' : 'VD: 192.0.2.1/24'} spellCheck={false} autoComplete="off"
                      onChange={(event) => updateRow(section, index, { cidr: event.target.value })} />
                  )}
                </Field>}
              </div>}
              <button type="button" className="remove"
                aria-label={`Xóa ${labels[section]} ${index + 1}`}
                onClick={() => {
                  if (removableOnly && rows.length === 1) setSection('physical');
                  setProject((current) => keepImportedForTarget({
                    ...current,
                    [section]: current[section].filter((_, rowIndex) => rowIndex !== index),
                    ...(virtual && current.platform?.virtualPortsReviewed
                      ? { platform: { ...current.platform, virtualPortsReviewed: '' } } : {}),
                  }, result.factoryKey));
                }}>
                Xóa mục
              </button>
            </fieldset>
          );
        })}
      </div>
      {(!cloudProvider || !rows.length) && <button type="button" className="button secondary add" onClick={addRow} disabled={!hasOptions[section]}>
        + Thêm {labels[section].toLowerCase()}
      </button>}
      </PortSelectionEditor>
      <PortCatalog device={device} />
      {!virtual && !clustered && result.usedPhysicalPorts.length > 0 && <button type="button" className="button secondary add port-discovery-shortcut"
        onClick={() => openFortiDiscovery()}>Kiểm tra cổng từ CLI</button>}
      {virtual && (!clustered || primary) && result.usedPhysicalPorts.length > 0 && <Field name="platform.virtualPortsReviewed"
        label="Xác nhận ánh xạ vNIC" issues={issues}
        hint={ociStatic ? 'Đối chiếu MAC, private IP và subnet với vNIC thứ hai. Kiểm tra port2 mới hoặc đang dùng static, cùng các phụ thuộc định tuyến và đường quản trị.'
          : oci ? 'Đối chiếu MAC, subnet và tham chiếu của port2 với vNIC thứ hai. Xác nhận có đường truy cập quản trị dự phòng.'
          : cloudProvider ? `Đối chiếu MAC và subnet của port2 với NIC đã gắn trên ${cloudProvider}. Kiểm tra tham chiếu và truy cập quản trị.`
          : `Đối chiếu MAC, vai trò và mạng ảo của ${result.usedPhysicalPorts.join(', ')} ${clustered ? 'trên cả hai VM' : `qua console ${hypervisor}`}. Kiểm tra tham chiếu.${
            clustered ? ' Kiểm tra subnet và định tuyến của port1 trên Primary trước khi nối data.' : ' Giữ port1 cho quản trị.'}${
            hypervisor === 'Hyper-V' && project.vlans.length ? ' Dùng vNIC synthetic ở chế độ trunk. VLAN tag phải được phép và khác native VLAN.' : ' Kiểm tra đường đi của VLAN tag nếu có.'
          }`}>
        {(field) => <select {...field} value={project.platform?.virtualPortsReviewed ?? ''} onChange={(event) => {
          const value = event.target.value;
          setProject((current) => ({ ...current, platform: { ...current.platform, virtualPortsReviewed: value } }));
        }}>
          <option value="">Chưa đối chiếu</option>
          {ociStatic ? <option value="staticReady">Đã đối chiếu vNIC, mode IP và định tuyến</option>
            : <option value="yes">Đã đối chiếu vNIC và tham chiếu</option>}
        </select>}
      </Field>}
      {!virtual && (!clustered || primary) && <FortiDiscovery key={result.factoryKey} primary={primary}
        ports={device.ports} destination={project.device} targets={result.usedPhysicalPorts} lacpMembers={result.lacpMembers ?? []} fortilinkTargets={result.fortilinkPorts}
        observed={project.fortiEvidence} memberAddresses={result.memberAddresses}
        dhcpClientSelected={Boolean(result.memberAddresses?.evidenceKey &&
          factory?.dhcpClientEvidenceKey === result.memberAddresses.evidenceKey)}
        resetEvidence={(options) => setProject((current) => resetFortiEvidence(current, options))}
        markTargetChanged={() => setProject(markFortiTargetChanged)}
        plannedDeletes={[...lanSwitchesToDelete(factory, result.usedPhysicalPorts), ...(fortilink?.mode === 'delete' ? ['fortilink'] : [])]}
        selectedReferences={{
          policy: (factory?.policyIds ?? '').split(/[ ,]+/).filter(Boolean),
          address: (factory?.addressNames ?? '').split(/[ ,]+/).filter(Boolean),
        }}
        applyReferences={(references) => setProject((current) => applyFortiReferences(current, references))}
        invalidateReferences={(targets) => setProject((current) => invalidateFortiReferences(current, targets))}
        selectedHelpers={(factory?.helperIds ?? '').split(/[ ,]+/).filter(Boolean)}
        chooseHelper={(row, checked) => {
          const ids = (factory?.helperIds ?? '').split(/[ ,]+/).filter((id) => id && id !== row.id);
          const rows = (factory?.observedHelpers ?? []).filter(({ id }) => id !== row.id);
          if (checked) { ids.push(row.id); rows.push(row); }
          saveFactory({ ...initialCleanup, ...factory, confirmed: false, helperIds: ids.join(' '), observedHelpers: rows });
        }}
        invalidateHelpers={() => setProject(invalidateObservedHelpers)}
        invalidatePortRead={(serial, tables) => setProject((current) => invalidateFortiPortRead(current, serial, tables))}
        selectReference={(kind, id) => {
          const field = kind === 'policy' ? 'policyIds' : 'addressNames';
          const provenance = kind === 'policy' ? 'refPolicies' : 'refAddresses';
          const existing = (factory?.[field] ?? '').split(/[ ,]+/).filter(Boolean);
          if (existing.includes(id)) return;
          saveFactory({ ...initialCleanup, ...factory, confirmed: false,
            [field]: [...existing, id].join(' '), [provenance]: [...new Set([...(factory?.[provenance] ?? []), id])] });
        }}
        applyLan={(observedLan, removeEmptySwitches) => {
          if (factory?.lanMode === 'observed' && factory.fromShowLan && factory.removeEmptySwitches === removeEmptySwitches &&
            JSON.stringify(normalizeObservedLan(factory.observedLan)) === JSON.stringify(normalizeObservedLan(observedLan))) return;
          saveFactory({ ...initialCleanup, ...factory, observedLan, removeEmptySwitches, fromShowLan: true,
            lanMode: 'observed', autoLanDelete: undefined, unresolvedLan: undefined, confirmed: false });
        }}
        applyFortilink={(members, mode, disableNtp) => {
          const list = members.join(' ');
          if (fortilink?.fromShow && fortilink.mode === mode && fortilink.members === list && Boolean(fortilink.disableNtp) === disableNtp) return;
          setFortilink(mode, list, false, disableNtp, true);
        }}
        addDhcp={(id) => {
          const ids = (factory?.dhcpIds ?? '').split(/[ ,]+/).filter(Boolean);
          if (ids.includes(id)) return;
          saveFactory({ ...initialCleanup, ...factory, confirmed: false,
            fromShowDhcp: [...(factory?.fromShowDhcp ?? []), id], dhcpIds: [...ids, id].join(' ') });
        }}
        applyDhcpClients={() => {
          const review = result.memberAddresses;
          if (!review?.evidenceKey) return;
          saveFactory({ ...initialCleanup, ...factory, confirmed: false, dhcpClientPorts: review.observedDhcpPorts.join(' '),
            dhcpClientEvidenceKey: review.evidenceKey, manualDhcpClientsReviewed: undefined });
        }}
        isPortCleanupSelected={preparedCleanup === project}
        observedPortCleanup={observedPortCleanup}
        cleanupPreviewAvailable={result.previewBlocks.some(({ file }) => file === factoryFilename || file === cleanupFilename)}
        applyPortCleanup={allowPortCleanup ? () => {
          focusCleanup.current = true;
          setProject((current) => {
            if (current === project) return preparedCleanup;
            const latest = generate(current);
            if (!latest.device || latest.factoryKey !== result.factoryKey) return current;
            const ha = current.deployment?.kind === 'fortigate-ha' ? current.deployment : undefined;
            const latestPrimary = latest.verifiedFortiPrimary;
            if (clustered ? !evidenceMatchesPrimary(current.fortiEvidence, latestPrimary) : current.deployment !== undefined) return current;
            const ports = ha ? fgcpDataDevice(latest.device, ha).ports : latest.device.ports;
            const observed = current.fortiEvidence?.sourceChanged ? undefined : current.fortiEvidence;
            const plan = planObservedCleanup(observed, latest.usedPhysicalPorts,
              latest.lacpMembers ?? [], latest.fortilinkPorts, ports, latest.memberAddresses);
            return prepareObservedPortSelections(current, plan, latest.factoryKey, latest.fortilinkPorts, latest.memberAddresses, latestPrimary);
          });
        } : undefined}
        replaceEvidence={(evidence) => setProject((current) => {
          if (current !== project) return current;
          return { ...applyFortiEvidence(design, evidence, result.usedPhysicalPorts), ...fortiInterfaceValues(current) };
        })} />}
      {!virtual && (!clustered || primary) && <FactoryCleanup
        input={factory}
        lanPorts={result.lanPorts}
        ztpPorts={result.ztpPorts}
        checkDhcpPorts={result.checkDhcpPorts}
        memberAddresses={result.memberAddresses}
        usedPhysicalPorts={result.usedPhysicalPorts}
        issues={issues}
        plannedDhcp={plannedDhcp}
        openDiscovery={() => openFortiDiscovery()}
        update={saveFactory}
      />}
      {(!clustered || primary) && result.fortilinkPorts.length > 0 && (
        <fieldset className="network-row baseline-services">
          <legend>Giải phóng cổng FortiLink</legend>
          <p className="field-hint">Cổng cần dùng: <strong>{result.fortilinkPorts.join(', ')}</strong>. Qua console, chạy <code>show system interface fortilink</code> và xem dòng <code>set member</code>.</p>
          <Field name="fortilink" label="Trạng thái các cổng trên thiết bị mới" issues={issues}>
            {(field) => (
              <select {...field} value={fortilink?.mode ?? ''} onChange={(event) => {
                const mode = event.target.value;
                if (mode === 'free' || mode === 'release' || mode === 'delete') setFortilink(mode, fortilink?.members, false, false, fortilink?.fromShow);
                else setProject((current) => ({ ...current, fortilink: undefined }));
              }}>
                <option value="">Chưa đối chiếu</option>
                <option value="free">Đã xác nhận các cổng trống và sẵn sàng</option>
                <option value="release">Tháo một phần member FortiLink xuất xưởng chưa sử dụng</option>
                <option value="delete">Dọn FortiLink xuất xưởng để giải phóng hết member</option>
              </select>
            )}
          </Field>
          {fortilink && fortilink.mode !== 'free' && (
            <Field name="fortilink.members" label="Toàn bộ member hiện tại của FortiLink" issues={issues}
              hint={`Nhập tên cổng cách nhau bằng khoảng trắng. Cổng cần dùng: ${result.fortilinkPorts.join(' ')}. Chỉ tiếp tục khi FortiLink chưa dùng để quản lý FortiSwitch hay truy cập FortiGate.`}>
              {(field) => <input {...field} value={fortilink.members} spellCheck={false} autoComplete="off"
                onChange={(event) => setFortilink(fortilink.mode, event.target.value, false, false, fortilink.fromShow)} />}
            </Field>
          )}
          {fortilink?.mode === 'release' && fortilink.fromShow && <label>
              <input id="field-fortilink.confirmed" type="checkbox" checked={Boolean(fortilink.confirmed)}
              onChange={(event) => setFortilink('release', fortilink.members, event.target.checked, false, true)} />
            Tôi xác nhận FortiLink xuất xưởng chưa được sử dụng và đã đối chiếu đầy đủ member.
          </label>}
          {fortilink?.mode === 'delete' && (
            <>
              <p className="field-hint">{evidence?.hasDhcpTable ? 'DHCP server gắn với FortiLink trong bảng đã đọc được đưa vào tệp dọn cấu hình xuất xưởng.'
                : 'Nếu DHCP server dùng interface fortilink, thêm đúng ID tại phần Dọn cấu hình xuất xưởng.'} Kiểm tra <code>show system ntp</code> và các tham chiếu trước khi dọn.</p>
              <div><label>
                <input type="checkbox" checked={Boolean(fortilink.disableNtp)}
                  onChange={(event) => setFortilink('delete', fortilink.members, false, event.target.checked, fortilink.fromShow)} />
                Tắt NTP server đang chỉ phục vụ FortiLink
              </label></div>
              <label>
                <input id="field-fortilink.confirmed" type="checkbox" checked={Boolean(fortilink.confirmed)}
                  onChange={(event) => setFortilink('delete', fortilink.members, event.target.checked, fortilink.disableNtp, fortilink.fromShow, fortilink.autoDelete)} />
                Tôi xác nhận FortiLink xuất xưởng chưa dùng, có console và bản sao lưu. Đã kiểm tra NTP và DHCP cùng các tham chiếu, và xử lý hoặc chọn dọn đúng phụ thuộc.
              </label>
            </>
          )}
          {fortilink && fortilink.mode !== 'free' && result.files.some(({ name }) => name === cleanupFilename) &&
            <p className="field-hint">Tại Review &amp; Export, tải <code>{cleanupFilename}</code> để áp dụng trước tệp Interfaces.</p>}
        </fieldset>
      )}
      {restoredReview && <fieldset className="network-row baseline-services">
        <legend>Đối chiếu FortiGate trước khi xuất</legend>
        <p className="field-hint" id="restore-port-review-help">
          Hoàn tất phương án dọn ở trên nếu cần. Dùng <code>00-preflight-readonly.txt</code> để kiểm tra cổng và các tham chiếu.
          {result.usedPhysicalPorts.length > 0 && <> Cổng cần đối chiếu <strong>{result.usedPhysicalPorts.join(', ')}</strong>.</>}
        </p>
        <label><input id="field-restore.portReview" type="checkbox" aria-describedby="restore-port-review-help" checked={!restoredReview.pending}
          disabled={(clustered && !primary) || project.fortiEvidence?.sourceChanged}
          onChange={(event) => {
            const checked = event.target.checked;
            setProject((current) => ({ ...current, restoredPortReviewKey: checked ? restoredReview.key : undefined }));
          }} /> Đã đối chiếu cổng và phụ thuộc trên FortiGate đích</label>
      </fieldset>}
      <IssueList issues={issues.filter(({ section: issueSection, path }) => issueSection === 'interfaces' &&
        !path.startsWith('factory.') && (!clustered || !path.startsWith('deployment.')))} />
    </>
  );
}

const fileInfo = [
  { name: preflightFilename, detail: 'Xác nhận model và build. Khi có cấu hình mạng hợp lệ, tệp thêm lệnh kiểm tra các cổng được dùng.' },
  { name: factoryFilename, detail: 'Dọn các đối tượng xuất xưởng đã chọn. Thực hiện theo thứ tự trong checklist.' },
  { name: cleanupFilename, detail: 'Giải phóng member FortiLink đã xác nhận. Áp dụng trước 02-interfaces.cli.' },
  { name: '01-baseline.cli', detail: 'Các khối CLI theo hệ điều hành đã chọn.' },
  { name: '02-interfaces.cli', detail: 'Các nhóm cấu hình interface hợp lệ.' },
  { name: fortiSyslogFilename, detail: 'Chuyển tiếp log sau khi dịch vụ mạng và TLS đã sẵn sàng.' },
  { name: fortiAdminCertFilename, detail: 'Gán chứng thư HTTPS quản trị đã đối chiếu, dùng console để thay đổi.' },
  { name: 'review-checklist.md', detail: 'Giả định, thứ tự áp dụng, mục bỏ qua và bước xác nhận.' },
];

function ExportFilePreview({ file, close, downloadFile, openInterfaces }: {
  file: ExportFile;
  close: () => void;
  downloadFile: () => void;
  openInterfaces?: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const content = useRef<HTMLPreElement>(null);
  const [requested, setRequested] = useState(false);
  useLayoutEffect(() => {
    const element = dialog.current;
    if (element && !element.open) element.showModal();
  }, []);

  return <dialog ref={dialog} className="export-dialog" aria-labelledby="export-dialog-title"
    aria-describedby={file.detail ? 'export-dialog-detail' : undefined} onClose={close}>
    <header className="export-dialog-header">
      <div>
        <h2 id="export-dialog-title"><code>{file.name}</code></h2>
        {file.detail && <p id="export-dialog-detail">{file.detail}</p>}
      </div>
      <button type="button" className="button secondary" autoFocus onClick={() => dialog.current?.close()}>Đóng</button>
    </header>
    <pre className="export-file-content" aria-label={`Nội dung ${file.name}`} ref={content} tabIndex={0} onKeyDown={selectCodeWithShortcut}>
      <code>{file.text}</code>
    </pre>
    <div className="export-dialog-actions">
      <CopyText label={openInterfaces ? 'Sao chép lệnh đối chiếu' : file.name === preflightFilename ? 'Sao chép lệnh kiểm tra' : 'Sao chép nội dung'}
        text={file.text} content={content} />
      {openInterfaces && <button type="button" className="button secondary" onClick={openInterfaces}>Mở Interfaces</button>}
      <button type="button" className="button primary" onClick={() => {
        downloadFile();
        setRequested(true);
      }}>Tải tệp</button>
    </div>
    <p className="download-feedback" role="status">{requested && `Đã yêu cầu tải ${file.name}.`}</p>
  </dialog>;
}

function ReviewStep({ result, project, platformFields, openInterfaces, openIssue }: {
  result: Result;
  project: ProjectInput;
  platformFields: PlatformField[];
  openInterfaces: () => void;
  openIssue: (issue: Issue) => void;
}) {
  const hasNetworkInput = result.files.some(({ name }) => name === '02-interfaces.cli') || project.physical.some(({ alias, cidr }) => alias || cidr) ||
    project.aggregates.length > 0 || project.vlans.length > 0 ||
    platformFields.some(({ key, section, multiline }) => section === 'interfaces' && multiline && project.platform?.[key]?.trim()) ||
    result.issues.some(({ section }) => section === 'interfaces');
  const [downloaded, setDownloaded] = useState('');
  const [viewedName, setViewedName] = useState<string>();
  const previewTrigger = useRef<HTMLButtonElement>(null);
  const incomplete = result.issues.some(({ severity }) => severity === 'error');
  const hasCli = result.files.some(({ name }) => name.endsWith('.cli'));
  const filesReady = result.files.length;
  const viewedFile = result.files.find(({ name }) => name === viewedName);
  const topology = project.deployment?.kind;
  const san = isSanDevice(result.device);
  const auditDetail = san ? 'Chạy các lệnh kiểm tra trên console riêng của từng fabric.'
    : topology && topology !== 'cisco-stackwise-virtual'
    ? `Chọn lệnh theo giai đoạn và console ghi trong checklist.${topology === 'comware-irf' ? ''
      : ' Khi dán kết quả vào wizard, dùng nhóm lệnh cạnh ô đọc tại Interfaces.'}` : undefined;
  const openedAudit = viewedFile?.name === preflightFilename && Boolean(auditDetail);
  const evidenceIssue = result.issues.find(({ path, severity, section }) => severity === 'error' && section === 'interfaces' &&
    (path === 'srxFactory' || /^deployment\.(?:haObservation|observation|aggregateState|splitUp|iclVerified|iclConsistencyVerified|iclReviewed|lagVerified|(?:haNodePrep|vmPreparation|vmStatus|preparation|status)\.[ab])$/.test(path)));
  const displayedFiles = project.deployment || san ? result.files.map(({ name, detail }) => ({
    name, detail: (name === preflightFilename ? auditDetail : undefined) ?? detail ?? fileInfo.find((file) => file.name === name)?.detail,
  })) : fileInfo.filter(({ name }) => {
    if (name === cleanupFilename || name === factoryFilename) return result.files.some((file) => file.name === name);
    if (name === fortiSyslogFilename) return Boolean(project.baseline.syslogServer);
    if (name === fortiAdminCertFilename) return Boolean(project.baseline.adminCertName || project.baseline.adminCertHosts);
    return name !== '02-interfaces.cli' || hasNetworkInput;
  });
  function downloadFile(file: ExportFile) {
    download(file.name, new Blob([file.text], { type: 'text/plain;charset=utf-8' }));
    setDownloaded(file.name);
  }

  return (
    <>
      <p className="notice"><strong>{result.device ? `${project.device.hostname ? project.device.hostname + ' · ' : ''}${result.device.model} · ${result.device.version}${result.device.build ? ' build ' + result.device.build : ''}` : 'Thiết bị đích chưa xác định'}</strong>
        <br />Gói review. Đối chiếu thiết bị và checklist trước khi nạp cấu hình.</p>
      {filesReady > 0 && <div className="file-row export-bundle">
        <div><h3>{!hasCli ? 'Lệnh kiểm tra và hướng dẫn' : incomplete ? 'Tệp sẵn sàng cho bước hiện tại' : 'Gói cấu hình'}</h3>
          <p>{filesReady} tệp · {san
            ? (project.platform?.sanMode === 'dual' ? 'SAN Fabric A/B' : 'SAN Fabric A')
            : deploymentLabels[project.deployment?.kind ?? 'standalone']}</p>
        </div>
        <button className="button primary" type="button" onClick={() => {
          const entries = Object.fromEntries(result.files.map(({ name, text }) => [name, strToU8(text)]));
          const stem = validHostname(project.device.hostname) ? project.device.hostname : 'network';
          const name = `${stem}-${incomplete ? 'review-partial' : 'review'}.zip`;
          const bytes = zipSync(entries);
          download(name, new Blob([new Uint8Array(bytes)], { type: 'application/zip' }));
          setDownloaded(name);
        }}>Tải gói ZIP</button>
      </div>}
      <ReviewChecks issues={result.issues} openIssue={openIssue} />
      <div className="file-list">
        {displayedFiles.map(({ name, detail }) => {
          const file = result.files.find((candidate) => candidate.name === name);
          return (
            <article className="file-row" key={name}>
              <div><h3><code>{name}</code></h3><p>{file ? detail : incomplete ? 'Xem điều kiện xuất ở phần kết quả kiểm tra.' : 'Chưa có nội dung để xuất tệp này.'}</p></div>
              <div className="file-actions">
                {file && <button className="button secondary" type="button" aria-label={`Xem tệp ${name}`} onClick={(event) => {
                  previewTrigger.current = event.currentTarget;
                  setViewedName(name);
                }}>Xem tệp</button>}
                <button className="button primary" type="button" disabled={!file} aria-label={`Tải ${name}`}
                  onClick={() => { if (file) downloadFile(file); }}>Tải tệp</button>
              </div>
            </article>
          );
        })}
      </div>
      <p className="download-feedback" role="status">{downloaded && `Đã yêu cầu tải ${downloaded}.`}</p>
      {viewedFile && <ExportFilePreview key={viewedFile.name} file={{ ...viewedFile,
        detail: displayedFiles.find(({ name }) => name === viewedFile.name)?.detail }} close={() => {
        setViewedName(undefined);
        previewTrigger.current?.focus();
      }} openInterfaces={openedAudit ? () => evidenceIssue ? openIssue(evidenceIssue) : openInterfaces() : undefined}
      downloadFile={() => { downloadFile(viewedFile); }} />}
    </>
  );
}

function resetChangedInterfaceReviews(current: WorkspaceDraft, next: WorkspaceDraft,
  base = generate(current.project), before = planLiveInterfaces(current.project, base, current.values)): WorkspaceDraft {
  const nextBase = current.project === next.project ? base : generate(next.project);
  const after = planLiveInterfaces(next.project, nextBase, next.values);
  let project = invalidateLiveInterfaceReviews(next.project, nextBase.device, before, after);
  if ((before.kind === 'forti' || after.kind === 'forti') &&
    JSON.stringify(fortiInterfaceValues(before.project)) !== JSON.stringify(fortiInterfaceValues(after.project))) {
    if (generate(before.project).factoryKey !== generate(after.project).factoryKey) {
      project = clearImportedState(project);
      if (project.factory) project.factory = { ...project.factory, confirmed: false };
      if (project.fortilink) project.fortilink = { ...project.fortilink, confirmed: false };
    }
    project = { ...project, restoredPortReviewKey: undefined };
  }
  return { ...next, project };
}

type DeploymentKind = keyof typeof deploymentLabels;
type ParkedDeployment = { kind: DeploymentKind; settings?: DeploymentInput; entries?: WorkspaceDraft['values'] };

export interface WorkspaceEditorOptions {
  kind: 'template' | 'device';
  title: string;
  onBack: () => void;
  initialIssue?: Issue;
  openBatchIssue?: (issue: Issue) => void;
  preview?: { project: ProjectInput; result: Result };
  toolbar?: ReactNode;
}

export interface AppProps {
  workspace?: WorkspaceDraft;
  onWorkspaceChange?: Dispatch<SetStateAction<WorkspaceDraft>>;
  onOpenBatch?: () => void;
  onOpenAssistant?: () => void;
  startAtIssue?: Issue;
  embeddedReview?: boolean;
  editor?: WorkspaceEditorOptions;
  headerTools?: ReactNode;
}

export default function App({ workspace: suppliedWorkspace, onWorkspaceChange, onOpenBatch, onOpenAssistant, startAtIssue, embeddedReview, editor, headerTools }: AppProps = {}) {
  const [localWorkspace, setLocalWorkspace] = useState<WorkspaceDraft>(() => ({ project: initialProject, values: {} }));
  const workspace = suppliedWorkspace ?? localWorkspace;
  const setWorkspace = onWorkspaceChange ?? setLocalWorkspace;
  const templateMode = editor?.kind === 'template';
  const { project, values: interfaceEntries } = workspace;
  const setProject = useCallback<Dispatch<SetStateAction<ProjectInput>>>((action) => {
    setWorkspace((current) => {
      let next = typeof action === 'function' ? action(current.project) : action;
      if (next === current.project) return current;
      if (next.baseline.adminCertReviewed && isFgcpFortiLink(current.project.deployment) && isFgcpFortiLink(next.deployment) &&
        current.project.deployment.haObservation !== next.deployment.haObservation) {
        next = { ...next, baseline: { ...next.baseline, adminCertReviewed: undefined } };
      }
      const sameTarget = sameDeviceTarget(current.project.device, next.device);
      const sameScope = (sameTarget || canRetainDeviceDesign(current.project, next.device)) &&
        current.project.deployment?.kind === next.deployment?.kind &&
        (current.project.platform?.sanMode === 'dual') === (next.platform?.sanMode === 'dual');
      if ((next.srxFactoryObservation || next.srxFactoryRejected) &&
        (!sameTarget || !sameScope || next.device.hostname !== current.project.device.hostname)) {
        next = { ...next, srxFactoryObservation: undefined, srxFactoryRejected: undefined };
      }
      if (next.catalystUplinkObservation) {
        if (!sameTarget || !sameScope || current.project.device.hostname !== next.device.hostname ||
          ['uplinkModule1', 'uplinkModule2'].some((key) => next.platform?.[key] !== current.project.platform?.[key])) {
          next = { ...next, catalystUplinkObservation: undefined };
        }
      }
      const updated = { project: next, values: sameScope ? current.values : {} };
      return sameScope && sameTarget && Object.keys(current.values).length ? resetChangedInterfaceReviews(current, updated) : updated;
    });
  }, [setWorkspace]);
  const [parkedDeployments, setParkedDeployments] = useState<Partial<Record<DeploymentKind, ParkedDeployment>>>({});
  const [parkedFortiNetwork, setParkedFortiNetwork] = useState<ParkedFortiNetwork>();
  const [navigation, navigate] = useState<{ step: number; issue?: Issue } | undefined>(() => {
    const issue = editor?.initialIssue ?? startAtIssue;
    return issue ? { step: stepForIssue(issue), issue } : embeddedReview ? { step: 2 } : templateMode ? { step: 1 } : undefined;
  });
  const [draftRevision, setDraftRevision] = useState(0);
  const stepHeading = useRef<HTMLHeadingElement>(null);
  const lastFormControl = useRef<HTMLElement | null>(null);
  const step = navigation?.step ?? 0;
  const issue = navigation?.issue;
  const interfaceSection = issue && sections.find((section) => issue.path === section || issue.path.startsWith(`${section}.`));
  useLayoutEffect(() => {
    if (navigation && (!navigation.issue || !focusIssue(navigation.issue))) stepHeading.current?.focus();
  }, [navigation]);
  const evaluated = useMemo(() => evaluateWorkspace(templateMode ? { ...workspace,
    project: { ...project, device: { ...project.device, hostname: 'template-validation' } } } : workspace), [workspace, templateMode]);
  const { baseResult, live, resolved } = evaluated;
  const result = useMemo(() => templateMode ? { ...evaluated.result, blocks: [], files: [], previewBlocks: [],
    baselineItems: evaluated.result.baselineItems.map((item) => ({ ...item,
      value: item.value.replaceAll('template-validation', 'Hostname của từng switch') })),
    issues: evaluated.result.issues.filter(({ path }) => !batchReviewFields.has(path.replace(/^platform\./, '')) && path !== 'catalystUplinkObservation') }
    : editor?.kind === 'device' && editor.preview ? editor.preview.result : evaluated.result,
    [evaluated, templateMode, editor?.kind, editor?.preview?.result]);
  function openReviewIssue(issue: Issue) {
    if (issue.path.startsWith('batch.') && editor?.openBatchIssue) editor.openBatchIssue(issue);
    else if (templateMode) editor!.onBack();
    else goTo(stepForIssue(issue), issue);
  }
  const switchFeedback = live.kind === 'switch' ? live : undefined;
  const fortiRowIssues = live.kind === 'forti' ? live.issues : undefined;
  const fortiTableIssues = live.kind === 'forti' ? live.tableIssues : undefined;
  const rowIssues = result.issues.filter(({ path, severity }) => severity === 'error' &&
    /^live(?:Panos|Routed|GaiaCluster|SrxCluster)Rows(?:\.|$)/.test(path)).map(({ path, message }) => ({
    line: path.includes('.') ? Number(path.split('.')[1]) : undefined,
    message: message.replace(/^Dòng \d+\s*·\s*/u, ''),
  }));
  const adapter = result.device && findAdapter(result.device);
  const topology = project.deployment;
  const san = isSanDevice(result.device);
  const skipToInterfaces = step === 0 && topology && !result.issues.some(({ section }) => section === 'device');
  const sharedFortiNetwork = topology?.kind === 'fortigate-ha' && result.device &&
    supportsFortiGateHa(result.device) && !usesLegacyFgcpGuide(result.device);
  const haPrimary = sharedFortiNetwork ? result.verifiedFortiPrimary : undefined;
  const fortiVmHa = topology?.kind === 'fortigate-ha' && fgcpVmProfile(result.device);
  const c1000 = topology?.kind === 'c1000-single-ip' && Boolean(catalyst1000SimProfile(result.device));
  const svl = topology?.kind === 'cisco-stackwise-virtual' && Boolean(stackwiseVirtualProfile(result.device));
  const c1300 = topology?.kind === 'c1300-stack' && supportsCatalyst1300Stack(result.device);
  const virtualChassis = topology?.kind === 'juniper-virtual-chassis' && supportsVirtualChassis(result.device);
  const vsf = topology?.kind === 'aruba-vsf' && supportsVsf(result.device);
  const wcVsf = topology?.kind === 'aoss-vsf' && Boolean(aossVsfProfile(result.device));
  const wcStack = topology?.kind === 'aoss-stack' && supportsAossStack(result.device);
  const huaweiStack = topology?.kind === 'huawei-stack' && supportsHuaweiStack(result.device);
  const vsx = topology?.kind === 'aruba-vsx' && supportsVsx(result.device);
  const vpc = topology?.kind === 'nexus-vpc' && supportsVpc(result.device);
  const mlag = topology?.kind === 'arista-mlag' && supportsAristaMlag(result.device);
  const irf = topology?.kind === 'comware-irf' && supportsComwareIrf(result.device);
  const panHa = topology?.kind === 'panos-ha' && supportsPanosHa(result.device);
  const asaHa = topology?.kind === 'asa-ha' && supportsAsaHa(result.device);
  const gaiaCluster = topology?.kind === 'gaia-clusterxl' && supportsGaiaCluster(result.device);
  const srxCluster = topology?.kind === 'srx-chassis-cluster' && supportsSrxCluster(result.device);
  const vmPanHa = panHa && usesPanosVmHa(result.device);
  const logicalSwitch = c1000 || c1300 || svl || virtualChassis || vsf || wcVsf || wcStack || huaweiStack || irf || (topology?.kind === 'cisco-stackwise' && supportsStackwise(result.device));
  const platformFields = adapter && result.device
    ? (adapter.fieldsForDevice?.(result.device) ?? adapter.fields).filter(({ key }) =>
      (!(virtualChassis || c1000 || c1300 || irf || wcVsf || wcStack || huaweiStack) || key !== 'factoryReviewed') && (!vmPanHa || key !== 'defaults')).map((field) => {
      if (huaweiStack && field.key === 'lacp') return { ...field, hint: 'Ví dụ 10,10GE1/0/1+10GE2/0/1,trunk,20+30,20. Chọn các cổng cùng loại và tốc độ.' };
      if ((wcVsf || wcStack) && field.key === 'ports') return { ...field, hint: 'Ví dụ 1/1-12 access 20. Dùng dấu + để gộp dải trên hai member.' };
      if ((wcVsf || wcStack) && field.key === 'lags') return { ...field, hint: 'Ví dụ 10 1/23,2/23 trunk 20 30. Dùng tên cổng member/port.' };
      if (asaHa && field.key === 'ports') return { ...field, hint: 'Ví dụ 3 dmz 50 192.0.2.1/24 192.0.2.2. Cột cuối là IP Standby, để trống với /31.' };
      if (asaHa && field.key === 'lags') return { ...field, hint: 'Ví dụ 2 4-5. Với Port-channel có IP, thêm nameif, security-level, IPv4/CIDR Active và IP Standby.' };
      if (asaHa && field.key === 'vlans') return { ...field, hint: 'Ví dụ Port-channel2 20 storage 50 198.51.100.1/24 198.51.100.2. Để trống IP Standby với /31.' };
      if (asaHa && field.key === 'factoryReviewed') return { ...field, label: 'Xác nhận cổng dữ liệu trên ASA Active',
        hint: result.device?.model === asa1010Model
          ? 'Đối chiếu trên Active rằng các cổng switch đều đang tắt. Cổng dữ liệu đã chọn cần thuộc VLAN 1 mặc định hoặc là cổng routed trống.'
          : 'Đối chiếu các cổng dữ liệu còn trống, IP và Port-channel trên node đang Active trước khi tải.' };
      if (!panHa || field.key !== 'defaults') return field;
      return { ...field, hint: 'Kiểm tra trên node Active đã đồng bộ. Chỉ chọn dọn nếu candidate có đúng rule1, default-vwire, trust/untrust và ethernet1/1–2 xuất xưởng.' };
    })
    : [];
  const factoryReview = platformFields.find(({ key }) => key === 'factoryReviewed');

  function updateInterfaceEntry(editor: InterfaceEditor, update: (current: unknown) => unknown) {
    setWorkspace((current) => {
      const values = { ...current.values, [editor]: update(current.values[editor]) };
      const next = { project: current.project, values };
      return current === workspace ? resetChangedInterfaceReviews(current, next, baseResult, live) : resetChangedInterfaceReviews(current, next);
    });
  }

  function updateDevice(patch: Partial<DeviceInput>) {
    const next = { ...project.device, ...patch };
    if (!sameDeviceTarget(project.device, next) || next.hostname !== project.device.hostname) {
      if (canRetainDeviceDesign(project, next)) {
        setParkedDeployments((drafts) => Object.fromEntries(Object.entries(drafts).map(([kind, draft]) =>
          [kind, { ...draft, settings: resetDeploymentReview(draft.settings) }])));
      } else {
        setParkedDeployments({});
        setParkedFortiNetwork(undefined);
      }
    }
    setProject((current) => {
      const device = { ...current.device, ...patch };
      if (!sameDeviceTarget(current.device, device)) {
        if (canRetainDeviceDesign(current, device)) {
          const directFortiDesign = current === project && live.kind === 'forti' &&
            (resolved !== project || live.issues.length > 0 || Boolean(live.tableIssues?.length));
          return retargetFirmwareDesign(directFortiDesign ? { ...current, restoreNeedsPortReview: true } : current, device);
        }
        const kind = current.deployment?.kind;
        const deployment = kind && device.vendor === current.device.vendor && devices.some((entry) =>
          entry.vendor === device.vendor && entry.model === device.model && entry.version === device.version && entry.build === device.build &&
          (!device.hardwareRevision || entry.hardwareRevision === device.hardwareRevision) && supportsCatalogTopology(entry, kind))
          ? newDeployment(kind)
          : undefined;
        return { ...initialProject, device, deployment };
      }
      if (device.hostname === current.device.hostname) return { ...current, device };
      const platform = { ...current.platform };
      const sanZoningObservations = current.sanZoningObservations ? { ...current.sanZoningObservations } : undefined;
      const sanPortLicenseObservations = current.sanPortLicenseObservations ? { ...current.sanPortLicenseObservations } : undefined;
      if (isSanDevice(findDevice(device))) {
        delete platform.sanIsolatedA;
        delete platform.sanActiveA;
        if (sanZoningObservations) delete sanZoningObservations.A;
        if (sanPortLicenseObservations) delete sanPortLicenseObservations.A;
      }
      if (factoryReview) delete platform.factoryReviewed;
      if (current.deployment?.kind === 'c1000-single-ip' || current.deployment?.kind === 'cisco-stackwise-virtual') delete platform.ssh;
      delete platform.virtualPortsReviewed;
      if (current.deployment?.kind === 'juniper-virtual-chassis') delete platform.ztp;
      if (current.device.vendor === 'paloalto') {
        delete platform.vwireConfirmed;
        if (current.device.model.endsWith('-Azure')) {
          delete platform.defaults;
          delete platform.azureNicReviewed;
        }
      }
      const fortiEvidence = current.deployment?.kind === 'fortigate-ha'
        ? markFortiTargetChanged(current).fortiEvidence : current.fortiEvidence;
      return clearImportedState({ ...current, device, platform, baseline: { ...current.baseline, syslogReviewed: undefined, adminCertReviewed: undefined },
        deployment: current.deployment?.kind === 'cisco-stackwise-virtual' ? { ...current.deployment, reviewed: undefined, networkReviewed: undefined }
          : resetDeploymentReview(current.deployment), restoredPortReviewKey: undefined,
        restoredFortilink: undefined, restoredLan: undefined,
        fortiEvidence, sanZoningObservations, sanPortLicenseObservations });
    });
  }

  function updatePlatform(patch: Record<string, string>) {
    setProject((current) => {
      if (san) {
        const previous = Object.hasOwn(patch, 'sanMode') && (patch.sanMode === 'dual') !== (current.platform?.sanMode === 'dual') && current === project
          ? resolved.platform : current.platform;
        const platform = updateSanPlatform(previous, patch);
        const sanPortLicenseObservations = current.sanPortLicenseObservations ? { ...current.sanPortLicenseObservations } : undefined;
        const sanZoningObservations = sanZoningObservationsForDesign(current.sanZoningObservations, previous, platform);
        const changedFabricB = platform.sanHostnameB !== previous?.sanHostnameB || platform.sanMode !== previous?.sanMode;
        if (sanPortLicenseObservations) {
          if (changedFabricB) delete sanPortLicenseObservations.B;
          for (const side of ['A', 'B'] as const) {
            const observation = sanPortLicenseObservations[side];
            const field = `sanMdsModule${side}`;
            if (observation && platform[field] !== previous?.[field]) {
              sanPortLicenseObservations[side] = invalidateMds9132tExpansion(observation);
            }
          }
        }
        return { ...current, platform, sanZoningObservations, sanPortLicenseObservations };
      }
      const platform = { ...current.platform, ...patch };
      const changes = Object.keys(patch).filter((key) => patch[key] !== current.platform?.[key]);
      if (current.device.vendor === 'juniper' && (current.srxFactoryObservation || current.srxFactoryRejected) &&
        ['ports', 'lags', 'vlans'].some((key) => changes.includes(key))) {
        delete platform.factoryReviewed;
        return { ...current, platform, srxFactoryObservation: undefined, srxFactoryRejected: undefined };
      }
      if (current.device.vendor === 'paloalto' && Object.hasOwn(patch, 'defaults')) platform.vwireConfirmed = '';
      if (current.deployment?.kind === 'panos-ha' && changes.includes('defaults')) {
        return { ...current, platform, deployment: resetDeploymentReview(current.deployment) };
      }
      if (current.device.vendor === 'paloalto' && current.device.model.startsWith('VM-') &&
        ['layer3', 'subinterfaces', 'virtualRouter'].some((key) => changes.includes(key))) {
        delete platform.defaults;
        delete platform.azureNicReviewed;
      }
      if (factoryReview?.section === 'interfaces' &&
        current.platform?.factoryReviewed === 'yes' && ['vlans', 'ports', 'lacp', 'lags', 'vxlanVnis'].some((key) => changes.includes(key))) {
        platform.factoryReviewed = '';
      }
      if (current.device.vendor === 'cisco' && changes.includes('vlans')) {
        delete platform.routingIntent;
      }
      return { ...current, platform, ...((current.deployment?.kind === 'cisco-stackwise' || current.deployment?.kind === 'cisco-stackwise-virtual' || current.deployment?.kind === 'c1000-single-ip' || current.deployment?.kind === 'c1300-stack' ||
        current.deployment?.kind === 'juniper-virtual-chassis' || current.deployment?.kind === 'aruba-vsf' || current.deployment?.kind === 'aoss-vsf' || current.deployment?.kind === 'aoss-stack' ||
        current.deployment?.kind === 'huawei-stack' ||
        current.deployment?.kind === 'aruba-vsx' || current.deployment?.kind === 'panos-ha' ||
        current.deployment?.kind === 'nexus-vpc' || current.deployment?.kind === 'arista-mlag' ||
        current.deployment?.kind === 'comware-irf') && changes.length ? {
        deployment: { ...current.deployment, reviewed: undefined },
      } : {}) };
    });
  }

  function updateSwitchTopology(patch: Record<string, string>) {
    if (Object.hasOwn(patch, 'uplinkModule1') || Object.hasOwn(patch, 'uplinkModule2')) {
      updatePlatform(patch);
      return;
    }
    setProject((current) => {
      const { deployment } = current;
      if (deployment?.kind === 'cisco-stackwise') return { ...current, deployment: updateStackwiseNetwork(deployment, patch) };
      if (deployment?.kind === 'cisco-stackwise-virtual') return { ...current, deployment: updateStackwiseVirtualNetwork(deployment, patch) };
      if (deployment?.kind === 'c1000-single-ip') return { ...current, deployment: updateCatalyst1000Network(deployment, patch) };
      if (deployment?.kind === 'c1300-stack') return { ...current, deployment: updateCatalyst1300Network(deployment, patch) };
      if (deployment?.kind === 'juniper-virtual-chassis') return { ...current, deployment: updateVirtualChassisNetwork(deployment, patch) };
      if (deployment?.kind === 'aruba-vsf') return { ...current, deployment: updateVsfNetwork(deployment, patch) };
      if (deployment?.kind === 'comware-irf' || deployment?.kind === 'aoss-vsf' || deployment?.kind === 'aoss-stack' || deployment?.kind === 'huawei-stack') {
        return { ...current, deployment: { ...deployment, ...patch, reviewed: undefined } };
      }
      return current;
    });
  }

  function saveSanZoning(side: 'A' | 'B', observation?: SanZoningObservation) {
    setProject((current) => {
      const saved = { ...current.sanZoningObservations };
      if (JSON.stringify(saved[side]) === JSON.stringify(observation)) return current;
      if (observation) saved[side] = observation;
      else delete saved[side];
      return { ...current, sanZoningObservations: saved,
        platform: { ...current.platform, [`sanActive${side}`]: '' } };
    });
  }

  function saveSanPortLicense(side: 'A' | 'B', observation?: SanPortLicenseObservation) {
    setProject((current) => {
      const saved = { ...current.sanPortLicenseObservations };
      const previousSerial = saved[side]?.chassisSerial;
      if (observation) saved[side] = mergeSanPortLicenseObservation(saved[side], observation);
      else delete saved[side];
      const platform = { ...current.platform, [`sanActive${side}`]: '' };
      const device = findDevice(current.device);
      if (device && platform.sanMode === 'dual' && conflictingMdsLicenseChassis(saved, device,
        current.device.hostname, platform.sanHostnameB ?? '')) {
        platform.sanActiveA = '';
        platform.sanActiveB = '';
      }
      const chassisChanged = previousSerial && observation?.chassisSerial && previousSerial !== observation.chassisSerial;
      if (chassisChanged || (!observation && previousSerial)) {
        delete platform[`sanIsolated${side}`];
        const zoning = { ...current.sanZoningObservations };
        delete zoning[side];
        return { ...current, platform, sanPortLicenseObservations: saved, sanZoningObservations: zoning };
      }
      return { ...current, platform, sanPortLicenseObservations: saved };
    });
  }

  function chooseDeployment(kind: DeploymentKind) {
    const oldKind = project.deployment?.kind ?? 'standalone';
    if (oldKind === kind) return;
    const shared = sharedHaEntries(oldKind, kind, result.device, interfaceEntries);
    const fortiScope = switchFortiNetworkScope(workspace, result.device, oldKind, kind, parkedFortiNetwork);
    if (fortiScope) setParkedFortiNetwork(fortiScope.parked);
    const scopedEntries: WorkspaceDraft['values'] = {};
    for (const key of ['switch-rows', 'routed-rows', 'gaia-cluster-rows', 'srx-cluster-rows', 'switch-table'] as const) {
      const value = interfaceEntries[key];
      if (Array.isArray(value) ? value.length : typeof value === 'string' && value.trim()) Object.assign(scopedEntries, { [key]: value });
    }
    const hasScopedEntries = Object.keys(scopedEntries).length > 0;
    const source = hasScopedEntries || shared || fortiScope ? project : resolved;
    const saved = source.deployment?.kind === 'cisco-stackwise-virtual'
      ? { ...source.deployment, prepReviewed: undefined, observation: undefined, reviewed: undefined, networkReviewed: undefined }
      : resetDeploymentReview(source.deployment);
    setParkedDeployments((drafts) => {
      const next = { ...drafts };
      delete next[kind];
      if (saved || hasScopedEntries) next[oldKind] = { kind: oldKind, settings: saved, entries: scopedEntries };
      else delete next[oldKind];
      return next;
    });
    const stackTargetChanged = (project.deployment?.kind === 'cisco-stackwise') !== (kind === 'cisco-stackwise');
    const vcTargetChanged = (project.deployment?.kind === 'juniper-virtual-chassis') !== (kind === 'juniper-virtual-chassis');
    const panHaTargetChanged = (project.deployment?.kind === 'panos-ha') !== (kind === 'panos-ha');
    const vpcTargetChanged = (project.deployment?.kind === 'nexus-vpc') !== (kind === 'nexus-vpc');
    const platform = { ...source.platform };
    if (oldKind === 'fortigate-ha' || kind === 'fortigate-ha' || fortiScope) delete platform.virtualPortsReviewed;
    if (stackTargetChanged || oldKind === 'cisco-stackwise-virtual' || kind === 'cisco-stackwise-virtual' || oldKind === 'c1000-single-ip' || kind === 'c1000-single-ip') delete platform.ssh;
    if (oldKind === 'c1300-stack' || kind === 'c1300-stack' || oldKind === 'c1000-single-ip' || kind === 'c1000-single-ip') delete platform.factoryReviewed;
    if (vcTargetChanged) {
      delete platform.ztp;
      delete platform.factoryReviewed;
    }
    if (panHaTargetChanged) {
      delete platform.defaults;
      delete platform.vwireConfirmed;
    }
    if (vpcTargetChanged || oldKind === 'arista-mlag' || kind === 'arista-mlag' || oldKind === 'comware-irf' || kind === 'comware-irf' ||
      oldKind === 'aoss-vsf' || kind === 'aoss-vsf' || oldKind === 'aoss-stack' || kind === 'aoss-stack' || oldKind === 'asa-ha' || kind === 'asa-ha' ||
      oldKind === 'gaia-clusterxl' || kind === 'gaia-clusterxl' || oldKind === 'srx-chassis-cluster' || kind === 'srx-chassis-cluster' ||
      oldKind === 'huawei-stack' || kind === 'huawei-stack') {
      delete platform.factoryReviewed;
    }
    const parked = parkedDeployments[kind];
    const nextDeployment = kind === 'standalone' ? undefined : parked?.settings ?? newDeployment(kind);
    const oobJoined = [project.deployment, ...Object.values(parkedDeployments).map(({ settings }) => settings)]
      .some((settings) => (settings?.kind === 'fortigate-ha' || isFgcpFortiLink(settings)) && settings.oobJoined);
    const deployment = oobJoined && (nextDeployment?.kind === 'fortigate-ha' || isFgcpFortiLink(nextDeployment))
      ? { ...nextDeployment, oobJoined: true as const } : nextDeployment;
    setWorkspace((current) => {
      const updated = { ...(current === workspace ? source : current.project), platform, deployment, catalystUplinkObservation: undefined,
        ...(oldKind === 'srx-chassis-cluster' || kind === 'srx-chassis-cluster' ? { srxFactoryObservation: undefined, srxFactoryRejected: undefined } : {}),
        baseline: { ...current.project.baseline, syslogReviewed: undefined, adminCertReviewed: undefined } };
      const target = fortiScope ? { ...updated, ...fortiScope.network } : oldKind === 'fortigate-ha' || kind === 'fortigate-ha'
        ? resetFortiEvidence({ ...updated, fortiEvidence: markFortiTargetChanged(source).fortiEvidence }, { allowDifferentSource: true }) : updated;
      return { project: target, values: { ...parked?.entries, ...shared, ...fortiScope?.entries } };
    });
  }

  function saveFortiHa(deployment: FortiGateHaInput) {
    setProject((current) => {
      const previous = current.deployment?.kind === 'fortigate-ha' ? current.deployment : undefined;
      const updated = { ...current, deployment };
      if (fgcpVmProfile(result.device) && (previous?.vmStatus !== deployment.vmStatus ||
        previous?.vmHeartbeatPort !== deployment.vmHeartbeatPort || previous?.vmAddressA !== deployment.vmAddressA ||
        previous?.vmAddressB !== deployment.vmAddressB)) {
        const platform = { ...current.platform };
        delete platform.virtualPortsReviewed;
        return { ...updated, platform, baseline: { ...current.baseline, syslogReviewed: undefined, adminCertReviewed: undefined } };
      }
      if (previous?.haObservation === deployment.haObservation &&
        previous?.heartbeat1 === deployment.heartbeat1 && previous?.heartbeat2 === deployment.heartbeat2) return updated;
      const recheck = { ...updated, baseline: { ...current.baseline, syslogReviewed: undefined, adminCertReviewed: undefined } };
      if (previous?.haObservation && !deployment.haObservation) {
        const marked = markFortiTargetChanged(recheck);
        if (marked !== recheck) return marked;
      }
      return resetFortiEvidence(recheck);
    });
  }

  function applyFgcpConsole(observation: FgcpObservation, evidence: SuccessfulFortiDiscovery) {
    const staged = stageFgcpConsoleProject(resolved, observation, evidence);
    if ('error' in staged) return staged.error;
    setProject((current) => current === project ? { ...staged.project, ...fortiInterfaceValues(current),
      baseline: { ...staged.project.baseline, adminCertReviewed: undefined } } : current);
  }

  function savePanosHa(deployment: PanosHaInput) {
    setProject((current) => {
      const platform = { ...current.platform };
      if (deployment.observation !== (current.deployment?.kind === 'panos-ha' ? current.deployment.observation : undefined)) {
        delete platform.vwireConfirmed;
      }
      return { ...current, deployment, platform };
    });
  }

  function saveAsaHa(deployment: AsaHaInput) {
    setProject((current) => {
      const previous = current.deployment;
      if (previous?.kind !== 'asa-ha') return current;
      const platform = { ...current.platform };
      if (previous.status !== deployment.status || previous.controlPort !== deployment.controlPort || previous.statePort !== deployment.statePort ||
        previous.shareState !== deployment.shareState || previous.controlAddress !== deployment.controlAddress ||
        previous.controlStandby !== deployment.controlStandby || previous.stateAddress !== deployment.stateAddress ||
        previous.stateStandby !== deployment.stateStandby) delete platform.factoryReviewed;
      return { ...current, deployment, platform };
    });
  }

  function saveCatalyst1000(deployment: Catalyst1000SimInput) {
    setProject((current) => {
      const previous = current.deployment?.kind === 'c1000-single-ip' ? current.deployment : undefined;
      const platform = { ...current.platform };
      if (previous?.observation !== deployment.observation) delete platform.ssh;
      return { ...current, deployment, platform };
    });
  }

  function saveStackwiseVirtual(deployment: StackwiseVirtualInput) {
    setProject((current) => {
      const platform = { ...current.platform };
      const previous = current.deployment?.kind === 'cisco-stackwise-virtual' ? current.deployment.observation : undefined;
      if (previous !== deployment.observation) delete platform.ssh;
      return { ...current, deployment, platform };
    });
  }

  function goTo(next: number, issue?: Issue) {
    lastFormControl.current = null;
    navigate({ step: next, issue });
  }

  function returnToForm() {
    const control = lastFormControl.current;
    if (control?.isConnected && control.getClientRects().length) {
      control.focus();
      if (document.activeElement === control) return;
    }
    stepHeading.current?.focus();
  }

  function openDraft(loaded: WorkspaceDraft) {
    setWorkspace(loaded);
    setParkedDeployments({});
    setParkedFortiNetwork(undefined);
    setDraftRevision((revision) => revision + 1);
    goTo(0);
  }

  const stepContent = (
    <div className="step-content" key={draftRevision} onFocusCapture={({ target }) => {
      if (target instanceof HTMLElement && target.matches('input, select, textarea, button, summary, a[href]') &&
        !target.closest('dialog')) lastFormControl.current = target;
    }}>
      <h2 id="step-heading" tabIndex={-1} ref={stepHeading}>{step === 2 && result.device?.fortios && !topology ? 'Cổng và kết nối' : steps[step].title}</h2>
      {step === 0 && (
        <DeviceStep project={resolved} deviceEntry={result.device} issues={result.issues} revealHostnameIssue={issue?.path === 'device.hostname'}
          targetLocked={Boolean(editor)} templateMode={templateMode}
          hasDirectRows={Object.values(interfaceEntries).some((value) =>
            Array.isArray(value) ? value.length > 0 : typeof value === 'string' && Boolean(value.trim()))}
          saveCurrentDraft={() => downloadDraft(workspace)}
          parkedKinds={[...new Set([...Object.values(parkedDeployments).map(({ kind }) => kind),
            ...(parkedFortiNetwork ? [parkedFortiNetwork.mode] : [])])]}
          setDevice={updateDevice}
          setDeployment={chooseDeployment}
          setPlatform={updatePlatform}
          setProfile={(profile) => setProject((current) => ({ ...current, profile }))} />
      )}
      {step === 1 && !adapter && (
        <BaselineStep project={project} result={result}
          update={(patch) => setProject((current) => ({ ...current, baseline: { ...current.baseline, ...patch } }))} />
      )}
      {step === 2 && !topology && !adapter && <NetworkStep project={project} design={resolved} liveIssues={fortiRowIssues} tableIssues={fortiTableIssues}
        result={result} initialSection={interfaceSection ?? 'physical'} setProject={setProject} />}
      {step === 2 && svl && topology?.kind === 'cisco-stackwise-virtual' && result.device &&
        <StackwiseVirtualSetup device={result.device} settings={topology} issues={result.issues} files={result.files} save={saveStackwiseVirtual} />}
      {step === 2 && c1000 && topology?.kind === 'c1000-single-ip' && result.device &&
        <Catalyst1000Setup device={result.device} settings={topology} issues={result.issues} files={result.files}
          save={saveCatalyst1000} />}
      {step === 2 && c1300 && topology?.kind === 'c1300-stack' && result.device &&
        <Catalyst1300Setup device={result.device} settings={topology} issues={result.issues} files={result.files}
          save={(deployment) => setProject((current) => ({ ...current, deployment }))} />}
      {step === 2 && virtualChassis && topology?.kind === 'juniper-virtual-chassis' && result.device &&
        <VirtualChassisSetup device={result.device} settings={topology} issues={result.issues} files={result.files}
          save={(deployment) => setProject((current) => ({ ...current, deployment }))} />}
      {step === 2 && vsf && topology?.kind === 'aruba-vsf' && result.device &&
        <VsfSetup device={result.device} settings={topology} issues={result.issues} files={result.files}
          save={(deployment) => setProject((current) => ({ ...current, deployment }))} />}
      {step === 2 && wcVsf && topology?.kind === 'aoss-vsf' && result.device &&
        <AossVsfSetup device={result.device} settings={topology} issues={result.issues} files={result.files}
          save={(deployment) => setProject((current) => ({ ...current, deployment }))} />}
      {step === 2 && wcStack && topology?.kind === 'aoss-stack' && result.device &&
        <AossStackSetup device={result.device} settings={topology} issues={result.issues}
          save={(deployment) => setProject((current) => ({ ...current, deployment }))} />}
      {step === 2 && huaweiStack && topology.kind === 'huawei-stack' && result.device &&
        <HuaweiStackSetup device={result.device} settings={topology} issues={result.issues}
          save={(deployment) => setProject((current) => ({ ...current, deployment }))} />}
      {step === 2 && vsx && topology?.kind === 'aruba-vsx' && result.device && <>
        <VsxSetup device={result.device} settings={topology} issues={result.issues} files={result.files}
          save={(deployment) => setProject((current) => ({ ...current, deployment }))} />
        <VsxNetwork device={result.device} settings={topology}
          issues={result.issues} feedback={switchFeedback}
          save={(deployment) => setProject((current) => ({ ...current, deployment }))} />
      </>}
      {step === 2 && vpc && topology?.kind === 'nexus-vpc' && result.device && <>
        <NexusVpcSetup device={result.device} settings={topology} issues={result.issues} files={result.files}
          save={(deployment) => setProject((current) => ({ ...current, deployment }))} />
        <NexusVpcNetwork device={result.device} settings={topology}
          issues={result.issues} feedback={switchFeedback}
          save={(deployment) => setProject((current) => ({ ...current, deployment }))} />
        <NexusVpcEvidence device={result.device} hostname={project.device.hostname} settings={topology} issues={result.issues}
          save={(deployment) => setProject((current) => ({ ...current, deployment }))} />
      </>}
      {step === 2 && irf && topology?.kind === 'comware-irf' && result.device &&
        <ComwareIrfSetup device={result.device} settings={topology} issues={result.issues} files={result.files}
          save={(deployment) => setProject((current) => ({ ...current, deployment }))} />}
      {step === 2 && panHa && topology?.kind === 'panos-ha' && result.device &&
        <PanosHaSetup key={JSON.stringify(project.device)} device={result.device} hostname={project.device.hostname} settings={topology}
          platform={resolved.platform} pendingRows={interfaceEntries['panos-rows'] as PanosEntryRow[] | undefined}
          setupPlanned={result.previewBlocks.some(({ file }) => file === panosHaSetupFiles[0])}
          issues={result.issues} files={result.files} save={savePanosHa} />}
      {live.kind === 'san' && result.device && (step === 1 || step === 2) && <SanStep device={result.device} fields={platformFields} result={result}
        project={project} live={live.san} section={step === 1 ? 'baseline' : 'interfaces'} update={updatePlatform}
        saveZoning={saveSanZoning} savePortLicense={saveSanPortLicense} />}
      {step === 2 && asaHa && topology?.kind === 'asa-ha' && result.device &&
        <AsaHaStep key={JSON.stringify(project.device)} device={result.device} settings={topology} issues={result.issues} save={saveAsaHa} />}
      {step === 2 && gaiaCluster && topology?.kind === 'gaia-clusterxl' && resolved.deployment?.kind === topology.kind && result.device &&
        <GaiaClusterStep key={JSON.stringify(project.device)} device={result.device} project={project} settings={topology}
          design={resolved.deployment} rowIssues={rowIssues}
          issues={result.issues} save={(deployment) => setProject((current) => ({ ...current, deployment }))} />}
      {step === 2 && srxCluster && topology?.kind === 'srx-chassis-cluster' && resolved.deployment?.kind === topology.kind && result.device &&
        <SrxClusterStep key={JSON.stringify(project.device)} device={result.device} project={project} settings={topology}
          design={resolved.deployment} rowIssues={rowIssues} issues={result.issues} rethLinks={result.srxRethLinks}
          factoryReview={result.srxClusterFactoryReview} save={(deployment) => setProject((current) => ({ ...current, deployment }))} />}
      {!san && (!topology || logicalSwitch || panHa || asaHa || (step === 1 && (vsx || vpc || mlag || gaiaCluster || srxCluster))) && adapter && (step === 1 || step === 2) && <PlatformStep
        fields={templateMode ? platformFields.filter(({ key }) => !batchReviewFields.has(key)) : platformFields}
        designOnly={templateMode}
        result={result} baseResult={baseResult} feedback={switchFeedback} rowIssues={rowIssues}
        project={project} resolved={resolved}
        section={step === 1 ? 'baseline' : 'interfaces'}
        update={logicalSwitch && step === 2 ? updateSwitchTopology : updatePlatform}
        saveUplinkObservation={(catalystUplinkObservation) => setProject((current) => ({ ...current, catalystUplinkObservation }))}
        saveSrxObservation={(srxFactoryObservation, srxFactoryRejected) => setProject((current) => {
          const platform = { ...current.platform };
          delete platform.factoryReviewed;
          return { ...current, platform, srxFactoryObservation, srxFactoryRejected };
        })}
        openDevice={() => goTo(0)}
      />}
      {step === 2 && panHa && topology?.kind === 'panos-ha' && result.device &&
        (vmPanHa ? <PanosVmCapture key={`joined-${JSON.stringify(project.device)}`} device={result.device} hostname={project.device.hostname} settings={topology} issues={result.issues} save={savePanosHa} />
          : <PanosHaEvidence device={result.device} hostname={project.device.hostname} settings={topology} issues={result.issues} save={savePanosHa} />)}
      {step === 2 && topology && !panHa && !vpc && !asaHa && !gaiaCluster && !srxCluster && <DeploymentStep device={result.device} hostname={project.device.hostname} settings={topology}
        resolved={resolved.deployment} feedback={switchFeedback} issues={result.issues} files={result.files}
        stackUplinks={topology.kind === 'cisco-stackwise' && result.device
          ? requiredCatalystUplinks(result.device, resolved.platform, true, result.switching?.usedPorts) : []}
        consoleImport={sharedFortiNetwork && !fortiVmHa ? {
          hasDesign: hasStandaloneNetwork(resolved), evidence: project.fortiEvidence, apply: applyFgcpConsole,
        } : undefined}
        save={(deployment) => deployment.kind === 'c1000-single-ip' ? saveCatalyst1000(deployment)
          : deployment.kind === 'fortigate-ha' ? saveFortiHa(deployment)
            : deployment.kind === 'cisco-stackwise-virtual' ? saveStackwiseVirtual(deployment)
              : setProject((current) => ({ ...current, deployment }))} openDevice={() => goTo(0)} />}
      {step === 2 && sharedFortiNetwork && result.device && topology?.kind === 'fortigate-ha' && <>
        <NetworkStep project={project} design={resolved} liveIssues={fortiRowIssues} tableIssues={fortiTableIssues} result={{ ...result, device: fortiVmHa
          ? fgcpVmDataDevice(result.device, fgcpVmSelectedPort(topology.vmHeartbeatPort)) : fgcpDataDevice(result.device, topology) }}
          initialSection={interfaceSection ?? 'physical'}
          setProject={setProject} clustered primary={haPrimary || undefined} />
        {!fortiVmHa && resolved.aggregates.length > 0 && <Field name="deployment.lacpSecondary" label="LACP trên Secondary" issues={result.issues}
          hint="Dùng một LAG riêng cho mỗi FortiGate ở switch đối tác. Chỉ bật trên Secondary khi switch hỗ trợ hai LAG cùng MAC ảo FGCP.">
          {(field) => <select {...field} value={topology.lacpSecondary ?? ''} onChange={(event) => {
            const value = event.target.value;
            saveFortiHa({ ...topology, lacpSecondary: value === 'enable' || value === 'disable' ? value : undefined });
          }}>
            <option value="">Chọn theo switch đối tác</option>
            <option value="disable">Tắt · Secondary đàm phán khi lên Primary</option>
            <option value="enable">Bật · Switch hỗ trợ MAC ảo trên hai LAG</option>
          </select>}
        </Field>}
      </>}
      {step === 1 && topology && !logicalSwitch && !vsx && !panHa && !asaHa && !vpc && !mlag && !gaiaCluster && adapter && <p className="field-hint">Chọn đúng kiểu triển khai và thiết bị tại bước Thiết bị.</p>}
      {step === 3 && !templateMode && <ReviewStep result={result} project={resolved} platformFields={platformFields}
        openInterfaces={() => goTo(2)} openIssue={openReviewIssue} />}
    </div>
  );

  if (embeddedReview) return (
    <InterfaceEntryContext.Provider value={{ values: interfaceEntries, update: updateInterfaceEntry }}>
      <section className="assistant-embedded-editor" aria-label="Biểu mẫu rà soát">
        <div className="assistant-embedded-nav" role="group" aria-label="Mục rà soát">
          {steps.slice(0, 3).map(({ title }, index) => <button type="button" key={title}
            aria-pressed={index === step} onClick={() => goTo(index)}>{title}</button>)}
        </div>
        {stepContent}
      </section>
    </InterfaceEntryContext.Provider>
  );

  return (
    <InterfaceEntryContext.Provider value={{ values: interfaceEntries, update: updateInterfaceEntry }}>
      <header className="topbar">
        <div className="topbar-inner">
          <span className="app-mark" aria-hidden="true"><i /><i /></span>
          <span className="app-name">Network Baseline</span>
          <span className="app-section">Trình soạn cấu hình</span>
          {onOpenAssistant && <button type="button" className="mode-switch" onClick={onOpenAssistant}>Network Assistant</button>}
          {onOpenBatch && <button type="button" className="mode-switch" onClick={onOpenBatch}>Hàng loạt</button>}
          {editor && <button type="button" className="mode-switch" onClick={editor.onBack}>← Bảng thiết bị</button>}
          <span className="offline"><span aria-hidden="true" /> Offline</span>
        </div>
      </header>
      <main className="workspace">
        <div className="intro">
          <div className="device-heading">
            <h1>{editor?.title ?? result.device?.product ?? project.device.model}</h1>
            <p className="device-context">
              {project.device.hostname && <code>{project.device.hostname}</code>}
              <span>{[result.device?.os, project.device.version].filter(Boolean).join(' ')}</span>
              <span>{san ? (project.platform?.sanMode === 'dual' ? 'SAN Fabric A/B' : 'SAN Fabric A')
                : topology ? deploymentLabels[topology.kind] : 'Standalone'}</span>
            </p>
          </div>
          {headerTools ?? <DraftControls workspace={workspace} openDraft={openDraft} />}
        </div>
        {editor?.toolbar}
        <nav className={`step-nav${templateMode ? ' step-nav--template' : ''}`} aria-label="Các bước cấu hình">
          <ol>
            {steps.map(({ title, summary }, index) => (!templateMode || (index > 0 && index < 3)) && (
              <li key={title}>
                <button type="button" aria-current={index === step ? 'step' : undefined} onClick={() => goTo(index)}>
                  <span className="step-number" aria-hidden="true">{index + 1}</span>
                  <span><strong>{title}</strong><small>{index === 2 && san ? 'Cổng FC và zoning' : topology && index === 2 ? 'Kết nối và vai trò' : summary}</small></span>
                </button>
              </li>
            ))}
          </ol>
        </nav>
        <ResizableWorkspace>
          <section id="workspace-form" className="step-panel" aria-labelledby="step-heading">
            {stepContent}
            <div className="step-footer">
              {templateMode ? <>
                <button type="button" className="button secondary" onClick={editor!.onBack}>Về bảng thiết bị</button>
                <button type="button" className="button primary" onClick={() => step === 1 ? goTo(2) : editor!.onBack()}>
                  {step === 1 ? 'Cổng và VLAN →' : 'Hoàn tất mẫu'}
                </button>
              </> : <>
              {step > 0 && <button type="button" className="button secondary" onClick={() => goTo(step - 1)}>Quay lại</button>}
              {step < 3 && (
                <div className="step-actions">
                  {step < 2 && <button type="button" className="button secondary" onClick={() => goTo(skipToInterfaces ? 2 : 3)}>
                    {skipToInterfaces ? 'Đến Interfaces' : 'Đến Review'}
                  </button>}
                  <button type="button" className="button primary" onClick={() => goTo(step + 1)}>
                    {step === 2 ? 'Đến Review' : 'Tiếp tục'} <span aria-hidden="true">→</span>
                  </button>
                </div>
              )}
              </>}
            </div>
          </section>
          {templateMode && (!editor?.preview || !validHostname(editor.preview.project.device.hostname)) ? <aside className="preview" aria-label="Xem trước cấu hình">
            <div className="preview-header"><span className="terminal-mark" aria-hidden="true">›_</span><div><h2>Xem trước mẫu</h2><p>CLI theo thiết bị thực tế</p></div></div>
            <div className="preview-body"><div className="preview-empty preview-empty--hostname"><h3>Chọn switch để xem CLI</h3>
              <p>Thêm switch vào bảng và nhập hostname để xem cấu hình từ mẫu này.</p>
              <button type="button" className="button primary" onClick={editor!.onBack}>Về bảng thiết bị</button>
            </div></div>
          </aside> : <Preview key={JSON.stringify([draftRevision, project.device.vendor, project.device.model, project.device.version,
            project.device.build, project.device.hardwareRevision, topology?.kind, san && project.platform?.sanMode === 'dual'])}
            project={editor?.preview?.project ?? resolved} result={editor?.preview?.result ?? result} step={step}
            returnToForm={returnToForm} openIssue={openReviewIssue}
            updateHostname={(hostname) => updateDevice({ hostname })} />}
        </ResizableWorkspace>
      </main>
    </InterfaceEntryContext.Provider>
  );
}
