import type { DeviceInput } from "../model.ts";
import type { PlatformAdapter } from "../platform.ts";
import { juniper } from "./juniper.ts";
import { cisco } from "./cisco.ts";
import { catalystSmart } from "./catalystSmart.ts";
import { paloalto } from "./paloalto.ts";
import { aruba } from "./aruba.ts";
import { aosswitch } from "./aosswitch.ts";
import { comware } from "./comware.ts";
import { nxos } from "./nxos.ts";
import { arista } from "./arista.ts";
import { fortiswitch } from "./fortiswitch.ts";
import { san } from "./san.ts";
import { asa } from "./asa.ts";
import { gaia } from "./gaia.ts";
import { srx } from "./srx.ts";
import { huawei } from "./huawei.ts";

export const adapters: PlatformAdapter[] = [paloalto, cisco, catalystSmart, nxos, aruba, aosswitch, comware, juniper, arista, fortiswitch, san, asa, gaia, srx, huawei];

export function findAdapter(device: Pick<DeviceInput, "vendor" | "model" | "version" | "build">) {
  return adapters.find((adapter) => adapter.devices.some((entry) =>
    entry.vendor === device.vendor && entry.model === device.model &&
    entry.version === device.version && entry.build === device.build,
  ));
}
