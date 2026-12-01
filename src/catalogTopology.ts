import { supportsAossStack } from "./aossStack.ts";
import { aossVsfProfile } from "./aossVsf.ts";
import { supportsAristaMlag } from "./aristaMlag.ts";
import { supportsAsaHa } from "./asaHa.ts";
import { devices, findDevice } from "./catalog.ts";
import { catalyst1000SimProfile } from "./catalyst1000Catalog.ts";
import { supportsCatalyst1300Stack } from "./catalyst1300Catalog.ts";
import { supportsComwareIrf } from "./comwareIrf.ts";
import { deploymentLabels, managedFortiSwitchOptions, supportsFgcpFortiLink, supportsFortiGateHa, type DeploymentInput } from "./deployment.ts";
import { supportsGaiaCluster } from "./gaiaCluster.ts";
import { supportsHuaweiStack } from "./huaweiStack.ts";
import type { DeviceCatalogEntry } from "./model.ts";
import { supportsPanosHa } from "./panosHa.ts";
import { isSanDevice, sanModeOptions } from "./platforms/san.ts";
import { supportsSrxCluster } from "./srxCluster.ts";
import { stackwiseProfile } from "./stackwiseCatalog.ts";
import { stackwiseVirtualProfile } from "./stackwiseVirtualCatalog.ts";
import { supportsVirtualChassis } from "./virtualChassisCatalog.ts";
import { supportsVpc } from "./vpcCatalog.ts";
import { supportsVsf } from "./vsfCatalog.ts";
import { supportsVsx } from "./vsxCatalog.ts";

export type CatalogTopology = DeploymentInput["kind"] | "san-dual";

const { standalone: _standalone, ...pairLabels } = deploymentLabels;
export const catalogTopologyLabels: Record<CatalogTopology, string> = {
  ...pairLabels,
  "san-dual": `SAN · ${sanModeOptions.find(({ value }) => value === "dual")!.label}`,
};

const supports: Record<CatalogTopology, (device: DeviceCatalogEntry) => boolean> = {
  "fortigate-ha": supportsFortiGateHa,
  "panos-ha": supportsPanosHa,
  "asa-ha": supportsAsaHa,
  "gaia-clusterxl": supportsGaiaCluster,
  "srx-chassis-cluster": supportsSrxCluster,
  "fortilink-managed": (device) => managedFortiSwitchOptions(device).length > 0,
  "fortilink-split": (device) => managedFortiSwitchOptions(device, "split").length > 0,
  "fortilink-mclag": (device) => managedFortiSwitchOptions(device, "mclag").length > 0,
  "fgcp-fortilink": supportsFgcpFortiLink,
  "fgcp-fortilink-mclag": (device) => managedFortiSwitchOptions(device, "fgcp-mclag").length > 0,
  "cisco-stackwise": (device) => Boolean(stackwiseProfile(device)),
  "cisco-stackwise-virtual": (device) => Boolean(stackwiseVirtualProfile(device)),
  "c1000-single-ip": (device) => Boolean(catalyst1000SimProfile(device)),
  "c1300-stack": supportsCatalyst1300Stack,
  "juniper-virtual-chassis": supportsVirtualChassis,
  "aruba-vsf": supportsVsf,
  "aoss-vsf": (device) => Boolean(aossVsfProfile(device)),
  "aoss-stack": supportsAossStack,
  "huawei-stack": supportsHuaweiStack,
  "aruba-vsx": supportsVsx,
  "nexus-vpc": supportsVpc,
  "arista-mlag": supportsAristaMlag,
  "comware-irf": supportsComwareIrf,
  "san-dual": isSanDevice,
};

const catalogEntries = new Set(devices);

export function supportsCatalogTopology(device: DeviceCatalogEntry, kind: CatalogTopology): boolean {
  const entry = catalogEntries.has(device) ? device : findDevice(device);
  return Boolean(entry && supports[kind](entry));
}
