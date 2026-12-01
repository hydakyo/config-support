export const cx6300fModels = [
  { model: "JL668A", downlinks: 24, poe: 0 },
  { model: "JL667A", downlinks: 48, poe: 0 },
  { model: "JL666A", downlinks: 24, poe: 370 },
  { model: "JL665A", downlinks: 48, poe: 740 },
] as const;

export const cx6300mModels = [
  { model: "JL658A", downlinks: 24, media: "1/10 GbE SFP/SFP+", layout: "24SFP+ 4SFP56" },
  { model: "JL659A", downlinks: 48, media: "1/2.5/5 GbE Smart Rate RJ45", layout: "48SR Class 6 PoE 4SFP56", poe: true },
  { model: "JL660A", downlinks: 24, media: "1/2.5/5 GbE Smart Rate RJ45", layout: "24SR Class 6 PoE 4SFP56", poe: true },
  { model: "JL661A", downlinks: 48, media: "1 GbE RJ45", layout: "48G Class 4 PoE 4SFP56", poe: true },
  { model: "JL662A", downlinks: 24, media: "1 GbE RJ45", layout: "24G Class 4 PoE 4SFP56", poe: true },
  { model: "JL663A", downlinks: 48, media: "1 GbE RJ45", layout: "48G 4SFP56" },
  { model: "JL664A", downlinks: 24, media: "1 GbE RJ45", layout: "24G 4SFP56" },
  { model: "JL762A", downlinks: 48, media: "1 GbE RJ45", layout: "48G 4SFP56 Power-to-Port" },
] as const;
