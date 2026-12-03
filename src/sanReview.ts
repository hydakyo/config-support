import type { DeviceCatalogEntry, ProjectInput } from './model.ts';
import { isMds9132t, isMds9132tExpansionPort, isMdsMultiservice } from './platforms/sanMds.ts';
import { portNameMap } from './portRange.ts';
import { conflictingMdsLicenseChassis, mdsBoundLicenseCommands, mergeSanPortLicenseObservation, readMds9132tExpansion,
  readMdsMultiserviceLicense, readSanPortLicense, sanPortLicenseCommand, sanPortLicenseTargetKey, type SanPortLicenseObservation } from './sanPortLicense.ts';
import type { SanZoningObservation } from './sanZoningObservation.ts';

export function sanLicenseReview(device: DeviceCatalogEntry, hostname: string, selected: readonly string[]) {
  const expansion = isMds9132t(device) && selected.some(isMds9132tExpansionPort);
  const multiservice = isMdsMultiservice(device);
  return {
    expansion,
    commands: expansion || multiservice ? mdsBoundLicenseCommands : [sanPortLicenseCommand(device.os)],
    read(text: string): { observation: SanPortLicenseObservation } | { error: string } {
      const checked = expansion ? readMds9132tExpansion(text, device, hostname)
        : multiservice ? readMdsMultiserviceLicense(text, device, hostname) : readSanPortLicense(text, device.os, hostname);
      if ('error' in checked) return checked;
      const names = portNameMap(device.ports, false);
      const unexpected = [...checked.states.keys()].find(name => names.get(name) !== name);
      if (unexpected !== undefined) return { error: `Bảng giấy phép có cổng ${unexpected} ngoài danh mục ${device.model}. Đối chiếu lại console.` };
      return { observation: { ...checked, targetKey: sanPortLicenseTargetKey(device, hostname) } };
    },
  };
}

export function applySanZoningObservation(project: ProjectInput, side: 'A' | 'B', observation?: SanZoningObservation): ProjectInput {
  const saved = { ...project.sanZoningObservations };
  if (JSON.stringify(saved[side]) === JSON.stringify(observation)) return project;
  if (observation) saved[side] = observation;
  else delete saved[side];
  return { ...project, sanZoningObservations: saved, platform: { ...project.platform, [`sanActive${side}`]: '' } };
}

export function applySanLicenseObservation(project: ProjectInput, device: DeviceCatalogEntry | undefined,
  side: 'A' | 'B', observation?: SanPortLicenseObservation): ProjectInput {
  const saved = { ...project.sanPortLicenseObservations };
  const previousSerial = saved[side]?.chassisSerial;
  if (observation) saved[side] = mergeSanPortLicenseObservation(saved[side], observation);
  else delete saved[side];
  const platform = { ...project.platform, [`sanActive${side}`]: '' };
  if (device && platform.sanMode === 'dual' && conflictingMdsLicenseChassis(saved, device, project.device.hostname, platform.sanHostnameB ?? '')) {
    platform.sanActiveA = '';
    platform.sanActiveB = '';
  }
  const chassisChanged = previousSerial && observation?.chassisSerial && previousSerial !== observation.chassisSerial;
  if (chassisChanged || (!observation && previousSerial)) {
    delete platform[`sanIsolated${side}`];
    const zoning = { ...project.sanZoningObservations };
    delete zoning[side];
    return { ...project, platform, sanPortLicenseObservations: saved, sanZoningObservations: zoning };
  }
  return { ...project, platform, sanPortLicenseObservations: saved };
}
