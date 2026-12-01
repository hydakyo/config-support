export interface ObservedDevice {
  os: string;
  model: string;
  version: string;
  build?: string;
  /** OS build displayed separately when the adapter matches the product release. */
  observedOsBuild?: string;
  hardwareRevision?: string;
  /** Catalog profiles that share the identity reported by the device. */
  candidates?: readonly string[];
  scopeIssue?: string;
}

export type IdentityParse = { identity: ObservedDevice } | { error: string } | undefined;
