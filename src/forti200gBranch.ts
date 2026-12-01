export const forti200gLegacyRelease = { version: "7.2.13", build: "6687", branchPoint: "1762" } as const;

export function forti200gBranchPoint({ model, version, build }: { model: string; version: string; build: string }) {
  if ((model === "FG-200G" || model === "FG-201G") &&
    version === forti200gLegacyRelease.version && build === forti200gLegacyRelease.build) {
    return forti200gLegacyRelease.branchPoint;
  }
}
