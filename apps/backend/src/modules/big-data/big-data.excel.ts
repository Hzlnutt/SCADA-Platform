import ExcelJS from "exceljs";
import { getBigDataDashboardPayload } from "./big-data.service";

const MONTH_NAMES = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December"
];

const THIN_BORDER: Partial<ExcelJS.Borders> = {
  top: { style: "thin", color: { argb: "FF808080" } },
  left: { style: "thin", color: { argb: "FF808080" } },
  bottom: { style: "thin", color: { argb: "FF808080" } },
  right: { style: "thin", color: { argb: "FF808080" } }
};

const BLACK_BORDER: Partial<ExcelJS.Borders> = {
  top: { style: "thin", color: { argb: "FF333333" } },
  left: { style: "thin", color: { argb: "FF333333" } },
  bottom: { style: "thin", color: { argb: "FF333333" } },
  right: { style: "thin", color: { argb: "FF333333" } }
};

const MEDIUM_BOX: Partial<ExcelJS.Borders> = {
  top: { style: "medium", color: { argb: "FF334155" } },
  left: { style: "medium", color: { argb: "FF334155" } },
  bottom: { style: "medium", color: { argb: "FF334155" } },
  right: { style: "medium", color: { argb: "FF334155" } }
};

function solidFill(argb: string): ExcelJS.Fill {
  return { type: "pattern", pattern: "solid", fgColor: { argb } };
}

function estimateWrappedLines(text: string, charsPerLine: number): number {
  if (!text) return 1;
  return text
    .split(/\r?\n/)
    .reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / charsPerLine)), 0);
}

function applyBanner(ws: ExcelJS.Worksheet, lastCol: string, selectedYear: number | null, badgeColor: string) {
  ws.mergeCells(`B1:${lastCol}2`);
  const banner = ws.getCell("B1");
  banner.value = selectedYear
    ? `DASHBOARD DATA KONSUMSI LISTRIK, GAS & AIR  —  TAHUN ${selectedYear}`
    : "DASHBOARD DATA KONSUMSI LISTRIK, GAS & AIR";
  banner.font = { name: "Calibri", size: 18, bold: true, color: { argb: "FFFFFFFF" } };
  banner.fill = solidFill("FF404040");
  banner.alignment = { vertical: "middle", horizontal: "left", indent: 1 };
  ws.getRow(1).height = 22;
  ws.getRow(2).height = 22;

  // Thin crimson divider bar (row 3) matching original Excel dashboard
  ws.mergeCells(`B3:${lastCol}3`);
  ws.getCell("B3").fill = solidFill(badgeColor);
  ws.getRow(3).height = 5;
}

/**
 * Generates a richly styled multi-sheet Excel workbook matching the original BIG DATA.xlsx:
 *   1. DASHBOARD-1 (red tab)
 *   2. DASHBOARD-2 (pink tab)
 *   3. PROGRAM CEP (yellow tab)
 *   4. INPUT DATA  (green tab — 2-row merged colored headers, ~69 exact columns, formulas, freeze panes)
 *   5. Pivot DB-1  (dark tab)
 *   6. Pivot DB-2  (dark tab)
 */
export async function buildBigDataExcelWorkbook(requestedYear?: number): Promise<{
  buffer: Buffer;
  filename: string;
}> {
  const data = await getBigDataDashboardPayload();
  const yearly = data.yearly ?? [];
  const monthlyByYear = data.monthlyByYear ?? {};
  const cepItems = data.cepItems ?? [];

  const allMonthly = Object.values(monthlyByYear)
    .flat()
    .sort((a: any, b: any) => (a.year !== b.year ? a.year - b.year : a.monthIndex - b.monthIndex));

  const activeYear: number | null =
    requestedYear && yearly.some((y) => y.year === requestedYear)
      ? requestedYear
      : yearly.length > 0
        ? yearly[yearly.length - 1].year
        : null;

  const activeYearRow = activeYear !== null ? yearly.find((y) => y.year === activeYear) ?? null : null;
  const activeMonthly: any[] = activeYear !== null ? monthlyByYear[activeYear] ?? [] : [];
  const monthlyByIdx = new Map<number, any>();
  for (const m of activeMonthly) monthlyByIdx.set(m.monthIndex, m);

  const wb = new ExcelJS.Workbook();
  wb.creator = "WidatraOne SCADA Platform";
  wb.created = new Date();
  wb.modified = new Date();

  // =========================================================================
  // SHEET 1: DASHBOARD-1 (Red tab)
  // =========================================================================
  const ws1 = wb.addWorksheet("DASHBOARD-1", {
    properties: { tabColor: { argb: "FFDC2626" } },
    views: [{ showGridLines: true }]
  });
  ws1.getColumn(1).width = 2.5;
  const ws1Widths = [10, 17, 15, 16, 16, 16, 13, 12, 12, 15, 15, 14, 16, 19, 17, 19, 17];
  ws1Widths.forEach((w, i) => {
    ws1.getColumn(i + 2).width = w;
  });

  applyBanner(ws1, "R", activeYear, "FFDC2626");
  ws1.getRow(4).height = 10;

  // 4 Top KPI Cards
  const kpiCards1: Array<{ cols: [string, string]; title: string; val: number | string; fmt?: string; bg: string }> = [
    {
      cols: ["B", "E"],
      title: `Bottle Finish Good${activeYear ? ` (${activeYear})` : ""}`,
      val: activeYearRow ? activeYearRow.productionBottle : "-",
      fmt: "#,##0",
      bg: "FFDDEBF7"
    },
    {
      cols: ["F", "I"],
      title: `Cost - Total (IDR)${activeYear ? ` (${activeYear})` : ""}`,
      val: activeYearRow ? activeYearRow.totalCostIdr : "-",
      fmt: "#,##0",
      bg: "FFFCE4D6"
    },
    {
      cols: ["J", "M"],
      title: "Cost per Bottle (IDR)",
      val: activeYearRow ? activeYearRow.costPerBottle : "-",
      fmt: "#,##0.00",
      bg: "FFEDEDED"
    },
    {
      cols: ["N", "R"],
      title: `ton CO2${activeYearRow ? ` (${activeYearRow.co2Pct}%)` : ""}`,
      val: activeYearRow ? activeYearRow.tonCo2 : "-",
      fmt: "#,##0",
      bg: "FFFFF2CC"
    }
  ];

  ws1.getRow(5).height = 20;
  ws1.getRow(6).height = 30;
  for (const c of kpiCards1) {
    ws1.mergeCells(`${c.cols[0]}5:${c.cols[1]}5`);
    ws1.mergeCells(`${c.cols[0]}6:${c.cols[1]}6`);
    const tCell = ws1.getCell(`${c.cols[0]}5`);
    tCell.value = c.title;
    tCell.font = { name: "Calibri", size: 10, bold: true, color: { argb: "FF1E293B" } };
    tCell.fill = solidFill(c.bg);
    tCell.alignment = { vertical: "middle", horizontal: "center" };
    tCell.border = { top: MEDIUM_BOX.top, left: MEDIUM_BOX.left, right: MEDIUM_BOX.right };

    const vCell = ws1.getCell(`${c.cols[0]}6`);
    vCell.value = c.val;
    if (typeof c.val === "number" && c.fmt) vCell.numFmt = c.fmt;
    vCell.font = { name: "Calibri", size: 16, bold: true, color: { argb: "FF000000" } };
    vCell.fill = solidFill(c.bg);
    vCell.alignment = { vertical: "middle", horizontal: "center" };
    vCell.border = { bottom: MEDIUM_BOX.bottom, left: MEDIUM_BOX.left, right: MEDIUM_BOX.right };
  }

  ws1.getRow(7).height = 10;

  // 4 Utility Color Cards (PLN Blue, Gas Amber, Water Green, Solar Gray)
  const utilCards: Array<{
    cols: [string, string];
    header: string;
    bg: string;
    fg: string;
    rows: Array<[string, number | null, string]>;
  }> = [
    {
      cols: ["B", "E"],
      header: "ELECTRICITY PLN",
      bg: "FF00B0F0",
      fg: "FF000000",
      rows: [
        ["Total Consumption PLN - kWh", activeYearRow?.plnKwh ?? null, "#,##0"],
        ["Total Cost - IDR", activeYearRow?.plnCostIdr ?? null, "#,##0"],
        ["Cost per Bottle - IDR", activeYearRow?.plnCostPerBottle ?? null, "#,##0.00"],
        ["Cost per kWh - IDR", activeYearRow?.costPerKwhPln ?? null, "#,##0.00"]
      ]
    },
    {
      cols: ["F", "I"],
      header: "NATURAL GAS",
      bg: "FFFFC000",
      fg: "FF000000",
      rows: [
        ["Total Consumption Gas - MMBTu", activeYearRow?.gasMmbtu ?? null, "#,##0"],
        ["Total Cost - IDR", activeYearRow?.gasCostIdr ?? null, "#,##0"],
        ["Cost per Bottle - IDR", activeYearRow?.gasCostPerBottle ?? null, "#,##0.00"],
        ["Cost per MMBTu - IDR", activeYearRow?.costPerMmbtu ?? null, "#,##0.00"]
      ]
    },
    {
      cols: ["J", "M"],
      header: "WATER (DEEPWELL)",
      bg: "FF00B050",
      fg: "FFFFFFFF",
      rows: [
        ["Total Consumption Water - m3", activeYearRow?.waterM3 ?? null, "#,##0"],
        ["Total Cost - IDR", activeYearRow?.waterCostIdr ?? null, "#,##0"],
        ["Cost per Bottle - IDR", activeYearRow?.waterCostPerBottle ?? null, "#,##0.00"],
        ["Cost per m3 - IDR", activeYearRow?.costPerM3 ?? null, "#,##0.00"]
      ]
    },
    {
      cols: ["N", "R"],
      header: "SOLAR PANEL (PV)",
      bg: "FF808080",
      fg: "FFFFFFFF",
      rows: [
        ["Total Consumption PV - kWh", activeYearRow?.pvKwh ?? null, "#,##0"],
        ["Total Cost - IDR", activeYearRow?.pvCostIdr ?? null, "#,##0"],
        ["Cost per kWh PV - IDR", activeYearRow?.costPerKwhPv ?? null, "#,##0.00"],
        ["Estimated Saving Cost - IDR", activeYearRow?.estimatedSavingCostIdr ?? null, "#,##0"]
      ]
    }
  ];

  ws1.getRow(8).height = 22;
  for (const uc of utilCards) {
    ws1.mergeCells(`${uc.cols[0]}8:${uc.cols[1]}8`);
    const hc = ws1.getCell(`${uc.cols[0]}8`);
    hc.value = uc.header;
    hc.font = { name: "Calibri", size: 11, bold: true, color: { argb: uc.fg } };
    hc.fill = solidFill(uc.bg);
    hc.alignment = { vertical: "middle", horizontal: "center" };
    hc.border = BLACK_BORDER;

    const startColNum = ws1.getColumn(uc.cols[0]).number;
    const endColNum = ws1.getColumn(uc.cols[1]).number;
    const midColNum = startColNum + 1;

    uc.rows.forEach(([lbl, val, fmt], rIdx) => {
      const rowNum = 9 + rIdx;
      ws1.getRow(rowNum).height = 20;
      ws1.mergeCells(rowNum, startColNum, rowNum, midColNum);
      ws1.mergeCells(rowNum, midColNum + 1, rowNum, endColNum);

      const lc = ws1.getCell(rowNum, startColNum);
      lc.value = lbl;
      lc.font = { name: "Calibri", size: 9.5, bold: true };
      lc.fill = solidFill("FFF8FAFC");
      lc.alignment = { vertical: "middle", horizontal: "left", indent: 1 };
      lc.border = THIN_BORDER;

      const vc = ws1.getCell(rowNum, midColNum + 1);
      vc.value = val !== null && val !== undefined ? val : "-";
      if (typeof vc.value === "number") vc.numFmt = fmt;
      vc.font = { name: "Calibri", size: 10.5, bold: true };
      vc.fill = solidFill("FFFFFFFF");
      vc.alignment = { vertical: "middle", horizontal: "right" };
      vc.border = THIN_BORDER;
    });
  }

  ws1.getRow(13).height = 12;

  // Yearly Trend Table in DASHBOARD-1
  ws1.mergeCells("B14:R14");
  const s1Title = ws1.getCell("B14");
  s1Title.value = "RINGKASAN TREN MULTI-TAHUN (BIAYA, INTENSITAS ENERGI GJ/BOTOL, EMISI CO2 & HARGA SATUAN)";
  s1Title.font = { name: "Calibri", size: 11, bold: true, color: { argb: "FFFFFFFF" } };
  s1Title.fill = solidFill("FF1F4E78");
  s1Title.alignment = { vertical: "middle", horizontal: "left", indent: 1 };
  ws1.getRow(14).height = 23;

  const d1Headers = [
    "Year", "Production Bottle", "Cost_per_Bottle", "GJ Elec/Bottle", "GJ Gas/Bottle",
    "Total GJ/Bottle", "ton CO2", "% ton_CO2", "Target CO2 %",
    "Cost/kWh PLN", "Cost/kWh PV", "Cost/m3", "Cost/MMBTu",
    "Electric_PLN_Cost", "Electric_PV_Cost", "Gas_Cost_IDR", "Water_Cost_IDR"
  ];
  ws1.getRow(15).height = 28;
  d1Headers.forEach((h, i) => {
    const cell = ws1.getCell(15, i + 2);
    cell.value = h;
    cell.font = { name: "Calibri", size: 9.5, bold: true, color: { argb: "FF0F172A" } };
    cell.fill = solidFill("FFD9E1F2");
    cell.alignment = { vertical: "middle", horizontal: "center", wrapText: true };
    cell.border = BLACK_BORDER;
  });

  if (yearly.length === 0) {
    ws1.mergeCells("B16:R16");
    const empty = ws1.getCell("B16");
    empty.value = "Belum ada data tahunan di database.";
    empty.alignment = { vertical: "middle", horizontal: "center" };
    empty.font = { name: "Calibri", size: 10, italic: true, color: { argb: "FF64748B" } };
    empty.border = THIN_BORDER;
    ws1.getRow(16).height = 22;
  } else {
    yearly.forEach((r, idx) => {
      const rn = 16 + idx;
      ws1.getRow(rn).height = 19;
      const vals: Array<[any, string?, ("center" | "right")?]> = [
        [r.year, "0", "center"],
        [r.productionBottle, "#,##0"],
        [r.costPerBottle, "#,##0.00"],
        [r.gjElectricityPerBottle, "0.00000"],
        [r.gjGasPerBottle, "0.00000"],
        [r.totalGjPerBottle, "0.00000"],
        [r.tonCo2, "#,##0"],
        [r.co2Pct / 100, "0%"],
        [r.targetCo2Pct / 100, "0%"],
        [r.costPerKwhPln ?? null, "#,##0.00"],
        [r.costPerKwhPv ?? null, "#,##0.00"],
        [r.costPerM3 ?? null, "#,##0.00"],
        [r.costPerMmbtu ?? null, "#,##0.00"],
        [r.plnCostIdr, "#,##0"],
        [r.pvCostIdr ?? 0, "#,##0"],
        [r.gasCostIdr, "#,##0"],
        [r.waterCostIdr, "#,##0"]
      ];
      const bg = r.year === activeYear ? "FFFFF2CC" : idx % 2 === 0 ? "FFFFFFFF" : "FFF8FAFC";
      vals.forEach(([v, fmt, align], ci) => {
        const cell = ws1.getCell(rn, ci + 2);
        cell.value = v === null || v === undefined ? "-" : v;
        if (typeof cell.value === "number" && fmt) cell.numFmt = fmt;
        cell.font = { name: "Calibri", size: 9.5, bold: ci === 0 || r.year === activeYear };
        cell.fill = solidFill(bg);
        cell.alignment = { vertical: "middle", horizontal: align ?? "right" };
        cell.border = THIN_BORDER;
      });
    });
  }

  // Monthly Section in DASHBOARD-1
  const d1mStart = 16 + Math.max(1, yearly.length) + 2;
  ws1.mergeCells(`B${d1mStart}:I${d1mStart}`);
  const m1Title = ws1.getCell(`B${d1mStart}`);
  m1Title.value = `DETAIL BULANAN DASHBOARD 1${activeYear ? ` (${activeYear})` : ""}`;
  m1Title.font = { name: "Calibri", size: 10.5, bold: true, color: { argb: "FFFFFFFF" } };
  m1Title.fill = solidFill("FF548235");
  m1Title.alignment = { vertical: "middle", horizontal: "left", indent: 1 };
  ws1.getRow(d1mStart).height = 22;

  const d1mHeaders = [
    "No", "Month", "Production Bottle", "Cost_per_Bottle",
    "Cost/kWh PLN", "Cost/kWh PV", "Cost/m3 Field", "Cost/MMBTu"
  ];
  ws1.getRow(d1mStart + 1).height = 24;
  d1mHeaders.forEach((h, i) => {
    const cell = ws1.getCell(d1mStart + 1, i + 2);
    cell.value = h;
    cell.font = { name: "Calibri", size: 9.5, bold: true };
    cell.fill = solidFill("FFE2EFDA");
    cell.alignment = { vertical: "middle", horizontal: "center", wrapText: true };
    cell.border = BLACK_BORDER;
  });

  MONTH_NAMES.forEach((mName, idx) => {
    const rn = d1mStart + 2 + idx;
    const m = monthlyByIdx.get(idx + 1);
    ws1.getRow(rn).height = 18;
    const rowVals: Array<[any, string?, ("center" | "left" | "right")?]> = [
      [idx + 1, "0", "center"],
      [mName, undefined, "left"],
      [m?.productionBottle ?? null, "#,##0"],
      [m?.costPerBottle ?? null, "#,##0.00"],
      [m?.costPerKwhPln ?? null, "#,##0.00"],
      [m?.costPerKwhPv ?? null, "#,##0.00"],
      [m?.costPerM3 ?? null, "#,##0.00"],
      [m?.costPerMmbtu ?? null, "#,##0.00"]
    ];
    rowVals.forEach(([v, fmt, align], ci) => {
      const cell = ws1.getCell(rn, ci + 2);
      cell.value = v === null || v === undefined ? "-" : v;
      if (typeof cell.value === "number" && fmt) cell.numFmt = fmt;
      cell.font = { name: "Calibri", size: 9.5 };
      cell.fill = solidFill(idx % 2 === 0 ? "FFFFFFFF" : "FFF8FAFC");
      cell.alignment = { vertical: "middle", horizontal: align ?? "right" };
      cell.border = THIN_BORDER;
    });
  });

  // =========================================================================
  // SHEET 2: DASHBOARD-2 (Pink/Salmon tab — exact 11-col Pivot + Index table)
  // =========================================================================
  const ws2 = wb.addWorksheet("DASHBOARD-2", {
    properties: { tabColor: { argb: "FFF4B6C2" } },
    views: [{ showGridLines: true }]
  });
  ws2.getColumn(1).width = 2.5;
  ws2.getColumn(2).width = 14;
  ws2.getColumn(3).width = 14;
  ws2.getColumn(4).width = 2.5;
  const p2Widths = [10, 17, 15, 14, 15, 14, 14, 20, 18, 20, 18];
  p2Widths.forEach((w, i) => {
    ws2.getColumn(i + 5).width = w;
  });

  applyBanner(ws2, "O", activeYear, "FFDC2626");
  ws2.getRow(4).height = 10;

  // 3 Stacked KPI Cards (Cols B–C)
  const d2Cards: Array<{ r1: number; r2: number; title: string; val: number | string; fmt: string; bg: string }> = [
    {
      r1: 5, r2: 7,
      title: `Bottle Finish Good${activeYear ? ` (${activeYear})` : ""}`,
      val: activeYearRow ? activeYearRow.productionBottle : "-",
      fmt: "#,##0",
      bg: "FFDDEBF7"
    },
    {
      r1: 9, r2: 11,
      title: `Cost - Total${activeYear ? ` (${activeYear})` : ""}`,
      val: activeYearRow ? activeYearRow.totalCostIdr : "-",
      fmt: "#,##0",
      bg: "FFFCE4D6"
    },
    {
      r1: 13, r2: 15,
      title: "Cost per Bottle",
      val: activeYearRow ? activeYearRow.costPerBottle : "-",
      fmt: "#,##0.00",
      bg: "FFEDEDED"
    }
  ];

  for (const c of d2Cards) {
    ws2.mergeCells(`B${c.r1}:C${c.r1}`);
    ws2.mergeCells(`B${c.r1 + 1}:C${c.r2}`);
    const tc = ws2.getCell(`B${c.r1}`);
    tc.value = c.title;
    tc.font = { name: "Calibri", size: 10, bold: true };
    tc.fill = solidFill(c.bg);
    tc.alignment = { vertical: "middle", horizontal: "center" };
    tc.border = { top: MEDIUM_BOX.top, left: MEDIUM_BOX.left, right: MEDIUM_BOX.right };

    const vc = ws2.getCell(`B${c.r1 + 1}`);
    vc.value = c.val;
    if (typeof c.val === "number") vc.numFmt = c.fmt;
    vc.font = { name: "Calibri", size: 15, bold: true };
    vc.fill = solidFill(c.bg);
    vc.alignment = { vertical: "middle", horizontal: "center" };
    vc.border = { bottom: MEDIUM_BOX.bottom, left: MEDIUM_BOX.left, right: MEDIUM_BOX.right };
  }

  // Exact 11-column Pivot Table (Cols E..O, starting row 5)
  const p2Headers = [
    "Year", "Production Bottle", "PLN_Total_kWh", "PV_Total_kWh",
    "Gas MMBTu_PGN", "Gas MMBTu_CNG", "Water Total_m3",
    "Electric PLN_Cost_IDR", "Electric PV_Cost_IDR", "Natural Gas_Cost_IDR", "DW Water_Cost_IDR"
  ];
  ws2.getRow(5).height = 24;
  p2Headers.forEach((h, i) => {
    const cell = ws2.getCell(5, i + 5);
    cell.value = h;
    cell.font = { name: "Calibri", size: 9.5, bold: true, color: { argb: "FF0F172A" } };
    cell.fill = solidFill("FFD9E1F2");
    cell.alignment = { vertical: "middle", horizontal: i === 0 ? "center" : "right", wrapText: true };
    cell.border = BLACK_BORDER;
  });

  if (yearly.length === 0) {
    ws2.mergeCells("E6:O6");
    const ec = ws2.getCell("E6");
    ec.value = "Belum ada data di database.";
    ec.font = { name: "Calibri", size: 10, italic: true, color: { argb: "FF64748B" } };
    ec.alignment = { vertical: "middle", horizontal: "center" };
    ec.border = THIN_BORDER;
  } else {
    yearly.forEach((r, idx) => {
      const rn = 6 + idx;
      ws2.getRow(rn).height = 19;
      const isRecent = r.year >= 2024;
      const rowFill = r.year === activeYear ? "FFE2EFDA" : idx % 2 === 0 ? "FFFCE4D6" : "FFFFFFFF";
      const vals = [
        r.year,
        r.productionBottle,
        r.plnKwh ?? 0,
        r.pvKwh ?? 0,
        r.gasMmbtuPgn,
        r.gasMmbtuCng,
        r.waterM3 ?? 0,
        r.plnCostIdr,
        r.pvCostIdr ?? 0,
        r.gasCostIdr,
        r.waterCostIdr
      ];
      vals.forEach((v, ci) => {
        const cell = ws2.getCell(rn, ci + 5);
        cell.value = v;
        cell.numFmt = ci === 0 ? "0" : '#,##0;(#,##0);"-"';
        cell.font = {
          name: "Calibri",
          size: 9.5,
          bold: ci === 0 || r.year === activeYear,
          color: { argb: isRecent ? "FF0070C0" : "FF000000" }
        };
        cell.fill = solidFill(rowFill);
        cell.alignment = { vertical: "middle", horizontal: ci === 0 ? "center" : "right" };
        cell.border = THIN_BORDER;
      });
    });

    const gtRow = 6 + yearly.length;
    ws2.getRow(gtRow).height = 22;
    const gtLabel = ws2.getCell(gtRow, 5);
    gtLabel.value = "Grand Total";
    gtLabel.font = { name: "Calibri", size: 9.5, bold: true };
    gtLabel.fill = solidFill("FFD9E1F2");
    gtLabel.alignment = { vertical: "middle", horizontal: "center" };
    gtLabel.border = BLACK_BORDER;

    for (let ci = 1; ci < p2Headers.length; ci++) {
      const colLetter = ws2.getColumn(ci + 5).letter;
      const cell = ws2.getCell(gtRow, ci + 5);
      cell.value = { formula: `SUM(${colLetter}6:${colLetter}${gtRow - 1})` };
      cell.numFmt = '#,##0;(#,##0);"-"';
      cell.font = { name: "Calibri", size: 9.5, bold: true };
      cell.fill = solidFill("FFD9E1F2");
      cell.alignment = { vertical: "middle", horizontal: "right" };
      cell.border = BLACK_BORDER;
    }
  }

  // Index kWh, MMBTu & m3 Water per Bottle Table
  const idxStart = Math.max(17, 6 + Math.max(1, yearly.length) + 3);
  ws2.mergeCells(`B${idxStart}:G${idxStart}`);
  const idxBanner = ws2.getCell(`B${idxStart}`);
  idxBanner.value = "Index kWh, MMBTu & m3 Water per Bottle";
  idxBanner.font = { name: "Calibri", size: 12, bold: true, color: { argb: "FFFFFFFF" } };
  idxBanner.fill = solidFill("FF8497B0");
  idxBanner.alignment = { vertical: "middle", horizontal: "center" };
  idxBanner.border = BLACK_BORDER;
  ws2.getRow(idxStart).height = 24;

  const idxCols = ["Year", "Product Bottle", "", "index_kWh", "Index_MMBTu", "Index_m3"];
  ws2.getRow(idxStart + 1).height = 21;
  [
    [2, "Year", "center"],
    [3, "Product Bottle", "right"],
    [4, "", "center"],
    [5, "index_kWh", "right"],
    [6, "Index_MMBTu", "right"],
    [7, "Index_m3", "right"]
  ].forEach(([col, title, align]) => {
    const c = ws2.getCell(idxStart + 1, col as number);
    c.value = title as string;
    c.font = { name: "Calibri", size: 9.5, bold: true };
    c.fill = solidFill("FFD9E1F2");
    c.alignment = { vertical: "middle", horizontal: align as "center" | "right" };
    c.border = BLACK_BORDER;
  });
  ws2.mergeCells(idxStart + 1, 3, idxStart + 1, 4);
  void idxCols;

  if (yearly.length === 0) {
    ws2.mergeCells(`B${idxStart + 2}:G${idxStart + 2}`);
    const ec = ws2.getCell(`B${idxStart + 2}`);
    ec.value = "Belum ada data indeks.";
    ec.alignment = { vertical: "middle", horizontal: "center" };
    ec.font = { name: "Calibri", size: 9.5, italic: true, color: { argb: "FF64748B" } };
    ec.border = THIN_BORDER;
  } else {
    yearly.forEach((r, i) => {
      const rn = idxStart + 2 + i;
      const pRow = 6 + i;
      ws2.getRow(rn).height = 19;
      ws2.mergeCells(rn, 3, rn, 4);
      const isRecent = r.year >= 2024;
      const bg = r.year === activeYear ? "FFE2EFDA" : i % 2 === 0 ? "FFFFFFFF" : "FFF8FAFC";

      const cy = ws2.getCell(rn, 2);
      cy.value = r.year;
      cy.numFmt = "0";
      cy.alignment = { vertical: "middle", horizontal: "center" };

      const cb = ws2.getCell(rn, 3);
      cb.value = { formula: `F${pRow}` };
      cb.numFmt = "#,##0";
      cb.alignment = { vertical: "middle", horizontal: "right" };

      const ck = ws2.getCell(rn, 5);
      ck.value = { formula: `IF(F${pRow}>0,(G${pRow}+H${pRow})/F${pRow},0)` };
      ck.numFmt = "0.000";
      ck.alignment = { vertical: "middle", horizontal: "right" };

      const cg = ws2.getCell(rn, 6);
      cg.value = { formula: `IF(F${pRow}>0,(I${pRow}+J${pRow})/F${pRow},0)` };
      cg.numFmt = "0.00000";
      cg.alignment = { vertical: "middle", horizontal: "right" };

      const cw = ws2.getCell(rn, 7);
      cw.value = { formula: `IF(F${pRow}>0,K${pRow}/F${pRow},0)` };
      cw.numFmt = "0.00000";
      cw.alignment = { vertical: "middle", horizontal: "right" };

      [cy, cb, ck, cg, cw].forEach((c, idxCell) => {
        c.font = {
          name: "Calibri",
          size: 9.5,
          bold: idxCell === 0 || r.year === activeYear,
          color: { argb: isRecent ? "FF0070C0" : "FF000000" }
        };
        c.fill = solidFill(bg);
        c.border = THIN_BORDER;
      });
    });

    const gtIdx = idxStart + 2 + yearly.length;
    const pGt = 6 + yearly.length;
    ws2.mergeCells(gtIdx, 3, gtIdx, 4);
    ws2.getRow(gtIdx).height = 21;
    const gCells: Array<[number, any, string, "center" | "right"]> = [
      [2, "Grand Total", "@", "center"],
      [3, { formula: `F${pGt}` }, "#,##0", "right"],
      [5, { formula: `IF(F${pGt}>0,(G${pGt}+H${pGt})/F${pGt},0)` }, "0.000", "right"],
      [6, { formula: `IF(F${pGt}>0,(I${pGt}+J${pGt})/F${pGt},0)` }, "0.00000", "right"],
      [7, { formula: `IF(F${pGt}>0,K${pGt}/F${pGt},0)` }, "0.00000", "right"]
    ];
    for (const [col, val, fmt, align] of gCells) {
      const c = ws2.getCell(gtIdx, col);
      c.value = val;
      if (fmt !== "@") c.numFmt = fmt;
      c.font = { name: "Calibri", size: 9.5, bold: true };
      c.fill = solidFill("FFD9E1F2");
      c.alignment = { vertical: "middle", horizontal: align };
      c.border = BLACK_BORDER;
    }
  }

  // Monthly Consumption & Index table on right side of Index Table (Cols I..O)
  ws2.mergeCells(`I${idxStart}:O${idxStart}`);
  const m2Banner = ws2.getCell(`I${idxStart}`);
  m2Banner.value = `Konsumsi & Indeks Bulanan${activeYear ? ` (${activeYear})` : ""}`;
  m2Banner.font = { name: "Calibri", size: 11, bold: true, color: { argb: "FFFFFFFF" } };
  m2Banner.fill = solidFill("FF0070C0");
  m2Banner.alignment = { vertical: "middle", horizontal: "center" };
  m2Banner.border = BLACK_BORDER;

  const m2Headers = ["Month", "Bottle", "Total kWh", "Total MMBTu", "Total m3", "index_kWh", "Index_m3"];
  m2Headers.forEach((h, i) => {
    const c = ws2.getCell(idxStart + 1, i + 9);
    c.value = h;
    c.font = { name: "Calibri", size: 9.5, bold: true };
    c.fill = solidFill("FFDDEBF7");
    c.alignment = { vertical: "middle", horizontal: i === 0 ? "left" : "right" };
    c.border = BLACK_BORDER;
  });

  MONTH_NAMES.forEach((mName, i) => {
    const rn = idxStart + 2 + i;
    const m = monthlyByIdx.get(i + 1);
    const vals: Array<[any, string?, ("left" | "right")?]> = [
      [mName, undefined, "left"],
      [m?.productionBottle ?? null, "#,##0"],
      [m?.totalKwh ?? null, "#,##0"],
      [m?.gasMmbtu ?? null, "#,##0.00"],
      [m?.waterM3 ?? null, "#,##0"],
      [m?.indexKwh ?? null, "0.000"],
      [m?.indexM3 ?? null, "0.00000"]
    ];
    vals.forEach(([v, fmt, align], ci) => {
      const c = ws2.getCell(rn, ci + 9);
      c.value = v === null || v === undefined ? "-" : v;
      if (typeof c.value === "number" && fmt) c.numFmt = fmt;
      c.font = { name: "Calibri", size: 9.5 };
      c.fill = solidFill(i % 2 === 0 ? "FFFFFFFF" : "FFF8FAFC");
      c.alignment = { vertical: "middle", horizontal: align ?? "right" };
      c.border = THIN_BORDER;
    });
  });

  // =========================================================================
  // SHEET 3: PROGRAM CEP (Yellow tab — exact orange/peach header #F4B084)
  // =========================================================================
  const wsCep = wb.addWorksheet("PROGRAM CEP", {
    properties: { tabColor: { argb: "FFFFFF00" } },
    views: [{ state: "frozen", ySplit: 2, showGridLines: true }]
  });
  wsCep.getColumn(1).width = 2.5;
  wsCep.getColumn(2).width = 11; // Tahun
  wsCep.getColumn(3).width = 28; // Mesin
  wsCep.getColumn(4).width = 56; // Before
  wsCep.getColumn(5).width = 60; // After
  wsCep.getColumn(6).width = 34; // Hasil

  wsCep.getRow(1).height = 8;
  wsCep.getRow(2).height = 28;

  ["Tahun", "Mesin", "Before", "After", "Hasil"].forEach((h, i) => {
    const c = wsCep.getCell(2, i + 2);
    c.value = h;
    c.font = { name: "Calibri", size: 12, bold: true, color: { argb: "FF000000" } };
    c.fill = solidFill("FFF4B084");
    c.alignment = { vertical: "middle", horizontal: "center" };
    c.border = BLACK_BORDER;
  });

  cepItems.forEach((item: any, idx: number) => {
    const rn = 3 + idx;
    const cYear = wsCep.getCell(rn, 2);
    cYear.value = item.year ?? "";
    if (typeof item.year === "number") cYear.numFmt = "0";
    cYear.alignment = { vertical: "middle", horizontal: "center" };

    const cMachine = wsCep.getCell(rn, 3);
    cMachine.value = item.machine ?? "";
    cMachine.alignment = { vertical: "middle", horizontal: "left", wrapText: true };

    const cBefore = wsCep.getCell(rn, 4);
    cBefore.value = item.beforeText ?? "";
    cBefore.alignment = { vertical: "middle", horizontal: "left", wrapText: true };

    const cAfter = wsCep.getCell(rn, 5);
    cAfter.value = item.afterText ?? "";
    cAfter.alignment = { vertical: "middle", horizontal: "left", wrapText: true };

    const cResult = wsCep.getCell(rn, 6);
    cResult.value = item.resultText ?? "";
    cResult.alignment = { vertical: "middle", horizontal: "center", wrapText: true };

    const cepFieldKeys = ["year", "machine", "beforeText", "afterText", "resultText"] as const;
    const itemStyles = item.cellStyles && typeof item.cellStyles === "object" ? item.cellStyles : {};
    [cYear, cMachine, cBefore, cAfter, cResult].forEach((c, ci) => {
      const st = itemStyles[cepFieldKeys[ci]];
      const fgArgb = st?.fg && /^#[0-9a-fA-F]{6}$/.test(st.fg) ? `FF${st.fg.slice(1).toUpperCase()}` : "FF000000";
      const bgArgb = st?.bg && /^#[0-9a-fA-F]{6}$/.test(st.bg) ? `FF${st.bg.slice(1).toUpperCase()}` : "FFFFFFFF";
      c.font = { name: "Calibri", size: 10, bold: Boolean(st?.bold), color: { argb: fgArgb } };
      c.fill = solidFill(bgArgb);
      c.border = BLACK_BORDER;
    });

    const maxLines = Math.max(
      1,
      estimateWrappedLines(String(item.machine ?? ""), 24),
      estimateWrappedLines(String(item.beforeText ?? ""), 52),
      estimateWrappedLines(String(item.afterText ?? ""), 56),
      estimateWrappedLines(String(item.resultText ?? ""), 30)
    );
    wsCep.getRow(rn).height = Math.max(22, maxLines * 14.5 + 6);
  });

  // Apply persisted cell merges (rowSpan / colSpan) on PROGRAM CEP so exported Excel matches UI & BIG_DATA.xlsx
  const cepFieldKeysAll = ["year", "machine", "beforeText", "afterText", "resultText"] as const;
  const mergedCoords = new Set<string>();
  cepItems.forEach((item: any, idx: number) => {
    const itemStyles = item.cellStyles && typeof item.cellStyles === "object" ? item.cellStyles : {};
    cepFieldKeysAll.forEach((fieldKey, ci) => {
      const st = itemStyles[fieldKey];
      const rs = typeof st?.rowSpan === "number" && st.rowSpan > 1 ? Math.min(Math.round(st.rowSpan), cepItems.length - idx) : 1;
      const cs = typeof st?.colSpan === "number" && st.colSpan > 1 ? Math.min(Math.round(st.colSpan), cepFieldKeysAll.length - ci) : 1;
      if (rs <= 1 && cs <= 1) return;

      const startRow = 3 + idx;
      const startCol = 2 + ci;
      const endRow = startRow + rs - 1;
      const endCol = startCol + cs - 1;

      let overlaps = false;
      for (let rr = startRow; rr <= endRow && !overlaps; rr++) {
        for (let cc = startCol; cc <= endCol; cc++) {
          if (mergedCoords.has(`${rr}:${cc}`)) {
            overlaps = true;
            break;
          }
        }
      }
      if (overlaps) return;

      for (let rr = startRow; rr <= endRow; rr++) {
        for (let cc = startCol; cc <= endCol; cc++) {
          mergedCoords.add(`${rr}:${cc}`);
        }
      }
      wsCep.mergeCells(startRow, startCol, endRow, endCol);
      const masterCell = wsCep.getCell(startRow, startCol);
      masterCell.alignment = {
        ...masterCell.alignment,
        vertical: "middle",
        horizontal: cs > 1 || ci === 0 || ci === 4 ? "center" : masterCell.alignment?.horizontal ?? "left",
        wrapText: true
      };
    });
  });

  // =========================================================================
  // SHEET 4: INPUT DATA (Green tab — exact 2-row colored headers, ~70 cols)
  // =========================================================================
  const wsIn = wb.addWorksheet("INPUT DATA", {
    properties: { tabColor: { argb: "FF00B050" } },
    views: [{ state: "frozen", xSplit: 4, ySplit: 2, showGridLines: true }]
  });

  type ColSpec = {
    header: string;
    bg: string;
    fg?: string;
    width?: number;
    fmt?: string;
    redFont?: boolean;
    bold?: boolean;
    align?: "left" | "center" | "right";
  };

  const groups: Array<{ title: string; span: number; bg: string; fg: string }> = [
    { title: "", span: 4, bg: "FFFFFFFF", fg: "FF000000" },
    { title: "ELECTRICITY PLN", span: 12, bg: "FF0070C0", fg: "FFFFFFFF" },
    { title: "ELECTRICITY PV", span: 10, bg: "FF2F75B5", fg: "FFFFFFFF" },
    { title: "", span: 2, bg: "FFFFFFFF", fg: "FF000000" },
    { title: "NATURAL GAS", span: 10, bg: "FFBF8F00", fg: "FFFFFFFF" },
    { title: "WATER (DEEPWELL)", span: 10, bg: "FF375623", fg: "FFFFFFFF" },
    { title: "INDEX", span: 3, bg: "FF808080", fg: "FFFFFFFF" },
    { title: "GJ", span: 7, bg: "FF00B0F0", fg: "FFFFFFFF" },
    { title: "COST", span: 5, bg: "FFFFF2CC", fg: "FF000000" },
    { title: "Ton CO2e", span: 6, bg: "FFE2EFDA", fg: "FF000000" },
    { title: "", span: 2, bg: "FFFFFFFF", fg: "FF000000" }
  ];

  const FMT_INT = '#,##0;(#,##0);"-"';
  const FMT_DEC2 = '#,##0.00;(#,##0.00);"-"';
  const FMT_DEC3 = '#,##0.000;(#,##0.000);"-"';
  const FMT_DEC4 = '#,##0.0000;(#,##0.0000);"-"';
  const FMT_DEC5 = '#,##0.00000;(#,##0.00000);"-"';
  const FMT_DEC6 = '#,##0.000000;(#,##0.000000);"-"';

  const cols: ColSpec[] = [
    // Identitas (1..4)
    { header: "Year", bg: "FFFFC000", width: 8, fmt: "0", bold: true, align: "center" },
    { header: "Month_No", bg: "FFFFC000", width: 10, fmt: "0", align: "center" },
    { header: "Month", bg: "FFFFC000", width: 12, align: "left" },
    { header: "Production_Bottle", bg: "FFFFC000", width: 16, fmt: FMT_INT, bold: true },
    // ELECTRICITY PLN (5..16)
    { header: "Electricity_LWBP_kWh", bg: "FFBDD7EE", width: 15, fmt: FMT_INT },
    { header: "Electricity_WBP_kWh", bg: "FFBDD7EE", width: 15, fmt: FMT_INT },
    { header: "Electricity_PLN_Total_kWh", bg: "FFFF0000", fg: "FFFFFFFF", width: 16, fmt: FMT_INT, bold: true },
    { header: "PF_Penalty_kVArh", bg: "FFBDD7EE", width: 14, fmt: FMT_INT },
    { header: "Tarif_LWBP", bg: "FFDDEBF7", width: 12, fmt: FMT_DEC2, redFont: true },
    { header: "Tarif_WBP", bg: "FFDDEBF7", width: 12, fmt: FMT_DEC2, redFont: true },
    { header: "Tarif_kVArh", bg: "FFDDEBF7", width: 12, fmt: FMT_DEC2, redFont: true },
    { header: "Cost_LWBP", bg: "FFBDD7EE", width: 17, fmt: FMT_INT },
    { header: "Cost_WBP", bg: "FFBDD7EE", width: 17, fmt: FMT_INT },
    { header: "Cost_PF", bg: "FFBDD7EE", width: 14, fmt: FMT_INT },
    { header: "Pajak_3%", bg: "FFBDD7EE", width: 16, fmt: FMT_INT },
    { header: "Electricity_PLN_Cost_IDR", bg: "FFFF0000", fg: "FFFFFFFF", width: 19, fmt: FMT_INT, bold: true },
    // ELECTRICITY PV (17..26)
    { header: "PV_POI1_kWh", bg: "FFD9E1F2", width: 13, fmt: FMT_INT },
    { header: "PV_POI2_kWh", bg: "FFD9E1F2", width: 13, fmt: FMT_INT },
    { header: "Electricity_PV_Total_kWh", bg: "FFFF0000", fg: "FFFFFFFF", width: 16, fmt: FMT_DEC2, bold: true },
    { header: "Lama Pemakaian\n(Jam)", bg: "FF92D050", width: 14, fmt: FMT_DEC3 },
    { header: "Tarif_PV", bg: "FFD9E1F2", width: 10, fmt: FMT_INT, redFont: true },
    { header: "Cost_PV_POI1", bg: "FFD9E1F2", width: 15, fmt: FMT_INT },
    { header: "Cost_PV_POI2", bg: "FFD9E1F2", width: 15, fmt: FMT_INT },
    { header: "Total_PV_Cost", bg: "FFD9E1F2", width: 15, fmt: FMT_INT },
    { header: "pph 2%", bg: "FFD9E1F2", width: 13, fmt: FMT_INT },
    { header: "Electricity_PV_Cost_IDR", bg: "FFFF0000", fg: "FFFFFFFF", width: 17, fmt: FMT_INT, bold: true },
    // TOTAL LISTRIK (27..28)
    { header: "Total_kWh", bg: "FFED7D31", fg: "FFFFFFFF", width: 15, fmt: FMT_INT, bold: true },
    { header: "Electricity_Total_Cost", bg: "FF4472C4", fg: "FFFFFFFF", width: 19, fmt: FMT_INT, bold: true },
    // NATURAL GAS (29..38)
    { header: "Gas_MMBTu_PGN", bg: "FFFFF2CC", width: 15, fmt: FMT_DEC4 },
    { header: "Gas_MMBTu_CNG", bg: "FFFFF2CC", width: 15, fmt: FMT_DEC4 },
    { header: "Gas_Total_MMBTu", bg: "FFFF0000", fg: "FFFFFFFF", width: 15, fmt: FMT_DEC4, bold: true },
    { header: "Penalty_MMBTu_PGN", bg: "FFFFF2CC", width: 15, fmt: FMT_DEC4 },
    { header: "Cost_$_MMBTu_PGN", bg: "FFFFE699", width: 14, fmt: FMT_DEC2 },
    { header: "Cost_$_Penalty_MMBTu_PGN", bg: "FFFFE699", width: 15, fmt: FMT_DEC2 },
    { header: "Cost_$_MMBTu_CNG", bg: "FFFFE699", width: 14, fmt: FMT_DEC2 },
    { header: "Gas_Cost_$", bg: "FFFFF2CC", width: 15, fmt: FMT_DEC2 },
    { header: "Gas_Cost_IDR", bg: "FFFF0000", fg: "FFFFFFFF", width: 19, fmt: FMT_INT, bold: true },
    { header: "Exchange_Rate_$_to_IDR", bg: "FFFFD966", width: 15, fmt: FMT_DEC2 },
    // WATER DEEPWELL (39..48)
    { header: "Water_m3_DW1", bg: "FFE2EFDA", width: 13, fmt: FMT_INT },
    { header: "Water_m3_DW2", bg: "FFE2EFDA", width: 13, fmt: FMT_INT },
    { header: "Water_m3_DW3", bg: "FFE2EFDA", width: 13, fmt: FMT_INT },
    { header: "Water_m3_DW4", bg: "FFE2EFDA", width: 13, fmt: FMT_INT },
    { header: "Water_Total_m3", bg: "FFFF0000", fg: "FFFFFFFF", width: 14, fmt: FMT_INT, bold: true },
    { header: "Cost_DW1", bg: "FFE2EFDA", width: 15, fmt: FMT_INT },
    { header: "Cost_DW2", bg: "FFE2EFDA", width: 15, fmt: FMT_INT },
    { header: "Cost_DW3", bg: "FFE2EFDA", width: 15, fmt: FMT_INT },
    { header: "Cost_DW4", bg: "FFE2EFDA", width: 15, fmt: FMT_INT },
    { header: "Water_Cost_IDR", bg: "FFFF0000", fg: "FFFFFFFF", width: 17, fmt: FMT_INT, bold: true },
    // INDEX (49..51)
    { header: "Index_kWh_per_Bottle", bg: "FF9BC2E6", width: 14, fmt: FMT_DEC2 },
    { header: "Index_MMBTu_per_Bottle", bg: "FFFFE699", width: 14, fmt: FMT_DEC4 },
    { header: "Index_m3_per_Bottle", bg: "FFA9D08E", width: 14, fmt: FMT_DEC4 },
    // GJ (52..58)
    { header: "Faktor_Electricity_GJ", bg: "FFEDEDED", width: 13, fmt: FMT_DEC4, redFont: true },
    { header: "GJ_Energy_Electricity", bg: "FF00B0F0", fg: "FFFFFFFF", width: 15, fmt: FMT_DEC2 },
    { header: "Factor_Gas_GJ", bg: "FFEDEDED", width: 13, fmt: FMT_DEC6, redFont: true },
    { header: "GJ_Energy_Gas", bg: "FFFFD966", width: 15, fmt: FMT_DEC2 },
    { header: "GJ_Total", bg: "FFFF0000", fg: "FFFFFFFF", width: 14, fmt: FMT_DEC2, bold: true },
    { header: "GJ_per_Bottle", bg: "FFEDEDED", width: 13, fmt: FMT_DEC4 },
    { header: "GJ_per_1juta_Bottle", bg: "FFEDEDED", width: 14, fmt: FMT_DEC2 },
    // COST (59..63)
    { header: "Cost_Electricity_per_Bottle2", bg: "FF9BC2E6", width: 15, fmt: FMT_DEC2 },
    { header: "Cost_GAS_per_Bottle", bg: "FFFFE699", width: 14, fmt: FMT_DEC2 },
    { header: "Cost_Water_per_Bottle", bg: "FFA9D08E", width: 14, fmt: FMT_DEC2 },
    { header: "Cost_Total_per_Bottle", bg: "FFBDD7EE", width: 14, fmt: FMT_DEC2, bold: true },
    { header: "Total_Cost_IDR", bg: "FFFF0000", fg: "FFFFFFFF", width: 19, fmt: FMT_INT, bold: true },
    // Ton CO2e (64..69) & PV Saving (70..71)
    { header: "Factor_Emisi_Electricity_JAMALI", bg: "FFDDEBF7", width: 15, fmt: FMT_DEC5, redFont: true },
    { header: "Ton_CO2e_Electricity", bg: "FF5B9BD5", fg: "FFFFFFFF", width: 14, fmt: FMT_DEC2 },
    { header: "Factor_Emisi_Gas_MMBTu", bg: "FFFFF2CC", width: 14, fmt: FMT_DEC5, redFont: true },
    { header: "Ton_CO2e_Gas", bg: "FFFFD966", width: 14, fmt: FMT_DEC2 },
    { header: "Total_tCO2e", bg: "FFFF0000", fg: "FFFFFFFF", width: 14, fmt: FMT_DEC2, bold: true },
    { header: "Reduce_tonCO2", bg: "FFD9D9D9", width: 14, fmt: FMT_DEC2 },
    { header: "Tarif_Saving_PV", bg: "FFEDEDED", width: 13, fmt: FMT_DEC2, redFont: true },
    { header: "Est_Saving_Cost_PV", bg: "FF00B0F0", fg: "FFFFFFFF", width: 17, fmt: FMT_DEC2 }
  ];

  // Row 1: Group Banners
  wsIn.getRow(1).height = 24;
  let gCursor = 1;
  for (const g of groups) {
    wsIn.mergeCells(1, gCursor, 1, gCursor + g.span - 1);
    const cell = wsIn.getCell(1, gCursor);
    cell.value = g.title;
    cell.font = { name: "Calibri", size: 10.5, bold: true, color: { argb: g.fg } };
    cell.fill = solidFill(g.bg);
    cell.alignment = { vertical: "middle", horizontal: "center" };
    cell.border = BLACK_BORDER;
    gCursor += g.span;
  }

  // Row 2: Column Headers
  wsIn.getRow(2).height = 34;
  cols.forEach((col, i) => {
    const colIdx = i + 1;
    wsIn.getColumn(colIdx).width = col.width ?? 14;
    const cell = wsIn.getCell(2, colIdx);
    cell.value = col.header;
    cell.font = { name: "Calibri", size: 8.5, bold: true, color: { argb: col.fg ?? "FF000000" } };
    cell.fill = solidFill(col.bg);
    cell.alignment = { vertical: "middle", horizontal: "center", wrapText: true };
    cell.border = BLACK_BORDER;
  });

  wsIn.autoFilter = {
    from: { row: 2, column: 1 },
    to: { row: Math.max(2, 2 + allMonthly.length), column: cols.length }
  };

  allMonthly.forEach((m: any, idx: number) => {
    const rn = 3 + idx;
    wsIn.getRow(rn).height = 18;
    const ex = m.extraFields ?? {};
    const fElecGj = ex.faktorElectricityGj ?? 0.0036;
    const fGasGj = ex.factorGasGj ?? 1.055056;
    const fEmElec = ex.factorEmisiElectricity ?? 0.00087;
    const fEmGas = ex.factorEmisiGas ?? 0.05919;

    const plnTotalVal =
      ex.plnLwbpKwh != null || ex.plnWbpKwh != null
        ? { formula: `E${rn}+F${rn}`, result: m.plnKwh ?? (ex.plnLwbpKwh ?? 0) + (ex.plnWbpKwh ?? 0) }
        : m.plnKwh ?? null;
    const plnCostVal =
      ex.costLwbp != null || ex.costWbp != null
        ? { formula: `L${rn}+M${rn}+N${rn}+O${rn}`, result: m.plnCostIdr ?? 0 }
        : m.plnCostIdr ?? null;
    const pvTotalVal =
      ex.pvPoi1Kwh != null || ex.pvPoi2Kwh != null
        ? { formula: `Q${rn}+R${rn}`, result: m.pvKwh ?? (ex.pvPoi1Kwh ?? 0) + (ex.pvPoi2Kwh ?? 0) }
        : m.pvKwh ?? null;
    const pvCostVal =
      ex.totalPvCostBeforeTax != null
        ? { formula: `X${rn}+Y${rn}`, result: m.pvCostIdr ?? 0 }
        : m.pvCostIdr ?? null;
    const gasTotalVal =
      m.gasMmbtuPgn != null || m.gasMmbtuCng != null
        ? { formula: `AC${rn}+AD${rn}`, result: m.gasMmbtu ?? (m.gasMmbtuPgn ?? 0) + (m.gasMmbtuCng ?? 0) }
        : m.gasMmbtu ?? null;
    const waterTotalVal =
      m.waterM3Dw1 != null || m.waterM3Dw2 != null || m.waterM3Dw3 != null || m.waterM3Dw4 != null
        ? { formula: `SUM(AM${rn}:AP${rn})`, result: m.waterM3 ?? 0 }
        : m.waterM3 ?? null;
    const waterCostVal =
      ex.costDw1 != null || ex.costDw2 != null || ex.costDw3 != null || ex.costDw4 != null
        ? { formula: `SUM(AR${rn}:AU${rn})`, result: m.waterCostIdr ?? 0 }
        : m.waterCostIdr ?? null;

    const rowValues: any[] = [
      m.year,
      m.monthIndex,
      m.monthLabel,
      m.productionBottle ?? null,
      // PLN
      ex.plnLwbpKwh ?? null,
      ex.plnWbpKwh ?? null,
      plnTotalVal,
      ex.pfPenaltyKvarh ?? null,
      ex.tarifLwbp ?? null,
      ex.tarifWbp ?? null,
      ex.tarifKvarh ?? null,
      ex.costLwbp ?? null,
      ex.costWbp ?? null,
      ex.costPf ?? null,
      ex.pajakPln ?? null,
      plnCostVal,
      // PV
      ex.pvPoi1Kwh ?? null,
      ex.pvPoi2Kwh ?? null,
      pvTotalVal,
      ex.pvUsageHours ?? null,
      ex.tarifPv ?? null,
      ex.costPvPoi1 ?? null,
      ex.costPvPoi2 ?? null,
      ex.totalPvCostBeforeTax ?? null,
      ex.pvTaxIdr ?? null,
      pvCostVal,
      // TOTAL LISTRIK (AA=27, AB=28)
      { formula: `IF(OR(ISNUMBER(G${rn}),ISNUMBER(S${rn})),N(G${rn})+N(S${rn}),"")`, result: m.totalKwh ?? "" },
      { formula: `IF(OR(ISNUMBER(P${rn}),ISNUMBER(Z${rn})),N(P${rn})+N(Z${rn}),"")`, result: (m.plnCostIdr ?? 0) + (m.pvCostIdr ?? 0) },
      // GAS (AC=29..AL=38)
      m.gasMmbtuPgn ?? null,
      m.gasMmbtuCng ?? null,
      gasTotalVal,
      ex.penaltyMmbtuPgn ?? null,
      ex.costUsdMmbtuPgn ?? null,
      ex.costUsdPenaltyPgn ?? null,
      ex.costUsdMmbtuCng ?? null,
      ex.gasCostUsd ?? null,
      m.gasCostIdr ?? null,
      ex.exchangeRateUsdToIdr ?? null,
      // WATER (AM=39..AV=48)
      m.waterM3Dw1 ?? null,
      m.waterM3Dw2 ?? null,
      m.waterM3Dw3 ?? null,
      m.waterM3Dw4 ?? null,
      waterTotalVal,
      ex.costDw1 ?? null,
      ex.costDw2 ?? null,
      ex.costDw3 ?? null,
      ex.costDw4 ?? null,
      waterCostVal,
      // INDEX (AW=49..AY=51)
      { formula: `IF(AND(D${rn}>0,ISNUMBER(AA${rn})),AA${rn}/D${rn},"")`, result: m.indexKwh ?? "" },
      { formula: `IF(AND(D${rn}>0,ISNUMBER(AE${rn})),AE${rn}/D${rn},"")`, result: m.indexMmbtu ?? "" },
      { formula: `IF(AND(D${rn}>0,ISNUMBER(AQ${rn})),AQ${rn}/D${rn},"")`, result: m.indexM3 ?? "" },
      // GJ (AZ=52..BF=58)
      fElecGj,
      { formula: `IF(ISNUMBER(AA${rn}),AA${rn}*AZ${rn},"")`, result: m.totalKwh != null ? +(m.totalKwh * fElecGj).toFixed(2) : "" },
      fGasGj,
      { formula: `IF(ISNUMBER(AE${rn}),AE${rn}*BB${rn},"")`, result: m.gasMmbtu != null ? +(m.gasMmbtu * fGasGj).toFixed(2) : "" },
      { formula: `IF(OR(ISNUMBER(BA${rn}),ISNUMBER(BC${rn})),N(BA${rn})+N(BC${rn}),"")`, result: "" },
      { formula: `IF(AND(D${rn}>0,ISNUMBER(BD${rn})),BD${rn}/D${rn},"")`, result: "" },
      { formula: `IF(AND(D${rn}>0,ISNUMBER(BD${rn})),(BD${rn}/D${rn})*1000000,"")`, result: "" },
      // COST (BG=59..BK=63)
      { formula: `IF(AND(D${rn}>0,ISNUMBER(AB${rn})),AB${rn}/D${rn},"")`, result: "" },
      { formula: `IF(AND(D${rn}>0,ISNUMBER(AK${rn})),AK${rn}/D${rn},"")`, result: "" },
      { formula: `IF(AND(D${rn}>0,ISNUMBER(AV${rn})),AV${rn}/D${rn},"")`, result: "" },
      { formula: `IF(AND(D${rn}>0,ISNUMBER(BK${rn})),BK${rn}/D${rn},"")`, result: m.costPerBottle ?? "" },
      { formula: `IF(OR(ISNUMBER(AB${rn}),ISNUMBER(AK${rn}),ISNUMBER(AV${rn})),N(AB${rn})+N(AK${rn})+N(AV${rn}),"")`, result: m.totalCostIdr ?? "" },
      // CO2 & PV SAVING (BL=64..BS=71)
      fEmElec,
      { formula: `IF(ISNUMBER(G${rn}),G${rn}*BL${rn},"")`, result: m.plnKwh != null ? +(m.plnKwh * fEmElec).toFixed(2) : "" },
      fEmGas,
      { formula: `IF(ISNUMBER(AE${rn}),AE${rn}*BN${rn},"")`, result: m.gasMmbtu != null ? +(m.gasMmbtu * fEmGas).toFixed(2) : "" },
      m.tonCo2 ?? { formula: `IF(OR(ISNUMBER(BM${rn}),ISNUMBER(BO${rn})),N(BM${rn})+N(BO${rn}),"")`, result: "" },
      ex.reduceTonCo2 ?? (m.pvKwh != null ? +(m.pvKwh * fEmElec).toFixed(2) : null),
      ex.tarifSavingPv ?? null,
      m.estimatedSavingCostIdr ?? null
    ];

    const inputColIds = [
      "year", "monthIndex", "monthLabel", "productionBottle",
      "plnLwbpKwh", "plnWbpKwh", "plnKwh", "pfPenaltyKvarh", "tarifLwbp", "tarifWbp", "tarifKvarh", "costLwbp", "costWbp", "costPf", "pajakPln", "plnCostIdr",
      "pvPoi1Kwh", "pvPoi2Kwh", "pvKwh", "pvUsageHours", "tarifPv", "costPvPoi1", "costPvPoi2", "totalPvCostBeforeTax", "pvTaxIdr", "pvCostIdr",
      "totalKwh", "elecTotalCost",
      "gasMmbtuPgn", "gasMmbtuCng", "gasTotalMmbtu", "penaltyMmbtuPgn", "costUsdMmbtuPgn", "costUsdPenaltyPgn", "costUsdMmbtuCng", "gasCostUsd", "gasCostIdr", "exchangeRateUsdToIdr",
      "waterM3Dw1", "waterM3Dw2", "waterM3Dw3", "waterM3Dw4", "waterM3", "costDw1", "costDw2", "costDw3", "costDw4", "waterCostIdr",
      "idxKwh", "idxMmbtu", "idxM3",
      "faktorElectricityGj", "gjElec", "factorGasGj", "gjGas", "gjTot", "gjPerBtl", "gjPerM",
      "costElecBtl", "costGasBtl", "costWaterBtl", "costTotBtl", "totCostIdr",
      "factorEmisiElectricity", "co2Elec", "factorEmisiGas", "co2Gas", "tonCo2", "reduceTonCo2", "tarifSavingPv", "estimatedSavingCostIdr"
    ];
    const rowStyles = m.cellStyles && typeof m.cellStyles === "object" ? m.cellStyles : {};

    rowValues.forEach((v, ci) => {
      const spec = cols[ci];
      const st = rowStyles[inputColIds[ci]];
      const cell = wsIn.getCell(rn, ci + 1);
      cell.value = v === undefined ? null : v;
      if (spec.fmt) cell.numFmt = spec.fmt;
      const customFg = st?.fg && /^#[0-9a-fA-F]{6}$/.test(st.fg) ? `FF${st.fg.slice(1).toUpperCase()}` : null;
      const customBg = st?.bg && /^#[0-9a-fA-F]{6}$/.test(st.bg) ? `FF${st.bg.slice(1).toUpperCase()}` : null;
      cell.font = {
        name: "Calibri",
        size: 9,
        bold: st?.bold ? true : Boolean(spec.bold),
        color: { argb: customFg ?? (spec.redFont ? "FFC00000" : "FF000000") }
      };
      if (customBg) {
        cell.fill = solidFill(customBg);
      }
      cell.alignment = { vertical: "middle", horizontal: spec.align ?? "right" };
      cell.border = THIN_BORDER;
    });
  });

  // =========================================================================
  // SHEET 5 & 6: Pivot DB-1 & Pivot DB-2 (Dark tabs — matching Excel workbook)
  // =========================================================================
  const wsP1 = wb.addWorksheet("Pivot DB-1", {
    properties: { tabColor: { argb: "FF1F2937" } },
    views: [{ state: "frozen", ySplit: 2, showGridLines: true }]
  });
  wsP1.mergeCells("A1:K1");
  const p1Title = wsP1.getCell("A1");
  p1Title.value = "PIVOT DB-1 — AGREGAT TAHUNAN DASHBOARD 1";
  p1Title.font = { name: "Calibri", size: 11, bold: true, color: { argb: "FFFFFFFF" } };
  p1Title.fill = solidFill("FF1F2937");
  p1Title.alignment = { vertical: "middle", horizontal: "left", indent: 1 };
  wsP1.getRow(1).height = 22;

  const p1Cols = [
    "Year", "Production Bottle", "Total Cost (IDR)", "Cost/Bottle",
    "GJ Elec/Bottle", "GJ Gas/Bottle", "Total GJ/Bottle",
    "ton CO2", "% ton_CO2", "Cost/kWh PLN", "Cost/MMBTu"
  ];
  wsP1.getRow(2).height = 22;
  p1Cols.forEach((h, i) => {
    wsP1.getColumn(i + 1).width = i === 0 ? 10 : 17;
    const c = wsP1.getCell(2, i + 1);
    c.value = h;
    c.font = { name: "Calibri", size: 9.5, bold: true };
    c.fill = solidFill("FFD9E1F2");
    c.alignment = { vertical: "middle", horizontal: i === 0 ? "center" : "right" };
    c.border = BLACK_BORDER;
  });
  yearly.forEach((r, idx) => {
    const rn = 3 + idx;
    const vals: Array<[any, string]> = [
      [r.year, "0"],
      [r.productionBottle, "#,##0"],
      [r.totalCostIdr, "#,##0"],
      [r.costPerBottle, "#,##0.00"],
      [r.gjElectricityPerBottle, "0.00000"],
      [r.gjGasPerBottle, "0.00000"],
      [r.totalGjPerBottle, "0.00000"],
      [r.tonCo2, "#,##0"],
      [r.co2Pct / 100, "0%"],
      [r.costPerKwhPln ?? 0, "#,##0.00"],
      [r.costPerMmbtu ?? 0, "#,##0.00"]
    ];
    vals.forEach(([v, fmt], ci) => {
      const c = wsP1.getCell(rn, ci + 1);
      c.value = v;
      c.numFmt = fmt;
      c.font = { name: "Calibri", size: 9.5, bold: ci === 0 };
      c.alignment = { vertical: "middle", horizontal: ci === 0 ? "center" : "right" };
      c.border = THIN_BORDER;
    });
  });

  const wsP2 = wb.addWorksheet("Pivot DB-2", {
    properties: { tabColor: { argb: "FF1F2937" } },
    views: [{ state: "frozen", ySplit: 2, showGridLines: true }]
  });
  wsP2.mergeCells("A1:N1");
  const p2Title = wsP2.getCell("A1");
  p2Title.value = "PIVOT DB-2 — AGREGAT KONSUMSI & INDEKS TAHUNAN DASHBOARD 2";
  p2Title.font = { name: "Calibri", size: 11, bold: true, color: { argb: "FFFFFFFF" } };
  p2Title.fill = solidFill("FF1F2937");
  p2Title.alignment = { vertical: "middle", horizontal: "left", indent: 1 };
  wsP2.getRow(1).height = 22;

  const p2PivotCols = [
    ...p2Headers,
    "index_kWh",
    "Index_MMBTu",
    "Index_m3"
  ];
  wsP2.getRow(2).height = 22;
  p2PivotCols.forEach((h, i) => {
    wsP2.getColumn(i + 1).width = i === 0 ? 10 : 17;
    const c = wsP2.getCell(2, i + 1);
    c.value = h;
    c.font = { name: "Calibri", size: 9.5, bold: true };
    c.fill = solidFill("FFD9E1F2");
    c.alignment = { vertical: "middle", horizontal: i === 0 ? "center" : "right" };
    c.border = BLACK_BORDER;
  });
  yearly.forEach((r, idx) => {
    const rn = 3 + idx;
    const vals: Array<[any, string]> = [
      [r.year, "0"],
      [r.productionBottle, "#,##0"],
      [r.plnKwh ?? 0, "#,##0"],
      [r.pvKwh ?? 0, "#,##0"],
      [r.gasMmbtuPgn, "#,##0"],
      [r.gasMmbtuCng, "#,##0"],
      [r.waterM3 ?? 0, "#,##0"],
      [r.plnCostIdr, "#,##0"],
      [r.pvCostIdr ?? 0, "#,##0"],
      [r.gasCostIdr, "#,##0"],
      [r.waterCostIdr, "#,##0"],
      [r.indexKwh, "0.000"],
      [r.indexMmbtu, "0.00000"],
      [r.indexM3, "0.00000"]
    ];
    vals.forEach(([v, fmt], ci) => {
      const c = wsP2.getCell(rn, ci + 1);
      c.value = v;
      c.numFmt = fmt;
      c.font = { name: "Calibri", size: 9.5, bold: ci === 0 };
      c.alignment = { vertical: "middle", horizontal: ci === 0 ? "center" : "right" };
      c.border = THIN_BORDER;
    });
  });

  const rawBuf = await wb.xlsx.writeBuffer();
  const buffer = Buffer.isBuffer(rawBuf) ? rawBuf : Buffer.from(rawBuf);
  const stamp = new Date().toISOString().slice(0, 10);
  const filename = `BIG_DATA_Utilitas_${activeYear ?? "All"}_${stamp}.xlsx`;
  return { buffer, filename };
}
