import type { ProjectInput } from "./model.ts";
import type { PastedRow } from "./pasteTable.ts";
import { parseSanWwpnTable, planSanWwpnRows, planSanZone, planSanZoneBatch, sanFabricSides, sanZonePlannerOptions,
  type SanZoneLayout, type SanZoneScope } from "./platforms/san.ts";

export interface SanAliasEntry {
  id: number;
  name: string;
  role: string;
  a: string;
  b: string;
}

export interface SanZoneDraft {
  id: number;
  requestedScope: SanZoneScope;
  initiator: string;
  targets: string[];
  name?: string;
  batch?: { initiators: string[]; layout: SanZoneLayout };
}

type SanSide = "A" | "B";

export interface LiveSanDesign {
  project: ProjectInput;
  aliasProject: ProjectInput;
  aliasMessage?: string;
  tableMessage?: string;
  zoneMessages: Readonly<Record<number, string>>;
  zoneOptions: Readonly<Record<number, ReturnType<typeof sanZonePlannerOptions>>>;
  zoneCounts: Readonly<Record<number, number>>;
  blockedSides: readonly SanSide[];
}

function appendAliases(project: ProjectInput, rows: readonly PastedRow[], sides: readonly SanSide[]) {
  if (!rows.length) return { project, blocked: [] };

  const plan = planSanWwpnRows(project, rows);
  if ("patch" in plan) return {
    project: Object.keys(plan.patch).length ? { ...project, platform: { ...project.platform, ...plan.patch } } : project,
    blocked: [],
  };
  if (sides.length === 1 || rows.some(({ cells }) => cells.length > 4 || (!cells[2]?.trim() && !cells[3]?.trim()))) {
    return { project, message: plan.error, blocked: sides };
  }

  // Isolate side-specific errors using the same validator. If both sides pass
  // individually, the failure comes from validating their entries together.
  const patch: Record<string, string> = {};
  const blocked: SanSide[] = [];
  for (const side of sides) {
    const index = side === "A" ? 2 : 3;
    const scopedRows = rows.filter(({ cells }) => cells[index]?.trim()).map(({ cells, line }) => ({
      line, cells: [cells[0], cells[1], side === "A" ? cells[2] : "", side === "B" ? cells[3] : ""],
    }));
    if (!scopedRows.length) continue;
    const scoped = planSanWwpnRows(project, scopedRows);
    if ("error" in scoped) blocked.push(side);
    else Object.assign(patch, scoped.patch);
  }
  if (!blocked.length) return { project, message: plan.error, blocked: sides };
  return { project: Object.keys(patch).length ? { ...project, platform: { ...project.platform, ...patch } } : project,
    message: plan.error, blocked };
}

export function planLiveSan(project: ProjectInput, aliases: readonly SanAliasEntry[], zones: readonly SanZoneDraft[], table = ""): LiveSanDesign {
  const sides = sanFabricSides(project.platform);
  const rows = aliases.map(({ name, role, a, b }, index) => ({
    line: index + 1, cells: sides.length === 2 ? [name, role, a, b] : [name, role, a],
  })).filter(({ cells }) => cells.some((cell) => cell.trim()));
  const aliasPlan = appendAliases(project, rows, sides);
  const parsed = table.trim() ? parseSanWwpnTable(table) : { rows: [] };
  const pasted = "error" in parsed ? { project: aliasPlan.project, message: parsed.error, blocked: sides }
    : appendAliases(aliasPlan.project, parsed.rows, sides);
  const aliasProject = pasted.project;
  let design = aliasProject;
  const blocked = new Set<SanSide>([...aliasPlan.blocked, ...pasted.blocked]);
  const zoneOptions: Record<number, ReturnType<typeof sanZonePlannerOptions>> = {};
  const zoneMessages: Record<number, string> = {};
  const zoneCounts: Record<number, number> = {};
  for (const { id, requestedScope, initiator, targets, name, batch } of zones) {
    const scope = sides.length === 2 ? requestedScope : "A";
    const options = sanZonePlannerOptions(design, scope, initiator);
    zoneOptions[id] = options;
    if (!initiator && !targets.length && !name?.trim() && !batch?.initiators.length) continue;

    const zoneName = name ?? options.suggestion;
    const planned = batch ? planSanZoneBatch(design, scope, batch.layout, batch.initiators, targets)
      : !initiator ? { error: "Chọn alias initiator của zone." }
        : !targets.length ? { error: "Chọn ít nhất một alias target." }
        : planSanZone(design, scope, zoneName, initiator, targets);
    if ("error" in planned) {
      zoneMessages[id] = planned.error;
      for (const side of sides) {
        if (scope === "both" || scope === side) blocked.add(side);
      }
    } else {
      if ("count" in planned && typeof planned.count === "number") zoneCounts[id] = planned.count;
      design = { ...design, platform: { ...design.platform, ...planned.patch } };
    }
  }
  return { project: design, aliasProject, aliasMessage: aliasPlan.message, tableMessage: pasted.message, zoneMessages, zoneOptions, zoneCounts,
    blockedSides: sides.filter((side) => blocked.has(side)) };
}
