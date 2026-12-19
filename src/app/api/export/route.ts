import { NextResponse, type NextRequest } from "next/server";
import ExcelJS from "exceljs";
import PDFDocument from "pdfkit";
import { getOptionalCtx } from "@/lib/context";
import { rateLimit } from "@/lib/rate-limit";
import { csvRow, ddmmyyyy } from "@/lib/export";

export const maxDuration = 30;
const LIMIT = 10000;
const H = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };
const money = (value: number) => new Intl.NumberFormat("id-ID", { maximumFractionDigits: 0 }).format(value);
const typeLabel = (type: string) => type === "income" ? "Pemasukan" : type === "expense" ? "Pengeluaran" : "Transfer";

export async function GET(req: NextRequest) {
  const ctx = await getOptionalCtx();
  if (!ctx) return new NextResponse("Unauthorized", { status: 401 });
  const { sb, familyId, ledger } = ctx;
  if (!(await rateLimit(sb, "export", 10, 60))) return new NextResponse("Terlalu banyak permintaan", { status: 429 });

  const sp = req.nextUrl.searchParams;
  const requestedFormat = sp.get("format") ?? "csv";
  const fmt = ["csv", "xlsx", "pdf"].includes(requestedFormat) ? requestedFormat : "csv";
  const from = sp.get("from"), to = sp.get("to");
  let q = sb.from("transactions").select("date,type,amount,description,note,wallet_id,category_id").eq("family_id", familyId).is("deleted_at", null).order("date", { ascending: false }).limit(LIMIT);
  if (from && /^\d{4}-\d{2}-\d{2}$/.test(from)) q = q.gte("date", from);
  if (to && /^\d{4}-\d{2}-\d{2}$/.test(to)) q = q.lte("date", to);
  const [{ data: txs, error }, { data: ws }, { data: cs }] = await Promise.all([
    q,
    sb.from("wallets").select("id,name").eq("family_id", familyId),
    sb.from("categories").select("id,name").eq("family_id", familyId),
  ]);
  if (error) return new NextResponse("Gagal mengambil data", { status: 500 });

  const wn = new Map(ws?.map(w => [w.id, w.name]));
  const cn = new Map(cs?.map(c => [c.id, c.name]));
  const head = ["Tanggal", "Jenis", "Nominal (Rp)", "Dompet", "Kategori", "Deskripsi", "Catatan"];
  const rows = (txs ?? []).map(t => [
    ddmmyyyy(t.date),
    typeLabel(t.type),
    Number(t.amount),
    wn.get(t.wallet_id) ?? "",
    cn.get(t.category_id ?? "") ?? "",
    t.description ?? "",
    t.note ?? "",
  ]);
  const name = `transaksi${ledger === "personal" ? "-pribadi" : ""}-${new Date().toISOString().slice(0, 10)}`;

  if (fmt === "xlsx") {
    const wb = new ExcelJS.Workbook();
    wb.creator = "Finance App";
    wb.created = new Date();
    const sh = wb.addWorksheet("Transaksi", { views: [{ state: "frozen", ySplit: 1 }] });
    sh.columns = [
      { header: head[0], key: "date", width: 14 },
      { header: head[1], key: "type", width: 16 },
      { header: head[2], key: "amount", width: 20, style: { numFmt: '"Rp" #,##0;[Red]-"Rp" #,##0' } },
      { header: head[3], key: "wallet", width: 23 },
      { header: head[4], key: "category", width: 22 },
      { header: head[5], key: "description", width: 38 },
      { header: head[6], key: "note", width: 38 },
    ];
    const tableRows = rows.map(r => r.map((v, i) => typeof v === "string" && /^[=+@\-\t\r]/.test(v) ? "'" + v : v));
    sh.addTable({ name: "Transactions", ref: "A1", headerRow: true, style: { theme: "TableStyleMedium2", showRowStripes: true }, columns: head.map(name => ({ name, filterButton: true })), rows: tableRows });
    sh.getRow(1).height = 24;
    sh.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
    sh.getColumn(3).alignment = { horizontal: "right" };
    sh.getColumn(1).alignment = { horizontal: "center" };
    sh.autoFilter = { from: "A1", to: "G1" };
    sh.pageSetup = { orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0 };
    const buf = await wb.xlsx.writeBuffer();
    return new NextResponse(buf as ArrayBuffer, { headers: { ...H, "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "Content-Disposition": `attachment; filename="${name}.xlsx"` } });
  }

  if (fmt === "pdf") {
    const doc = new PDFDocument({ size: "A4", layout: "landscape", margin: 30, bufferPages: true, autoFirstPage: false });
    const chunks: Buffer[] = [];
    doc.on("data", (chunk: Buffer) => chunks.push(chunk));
    const done = new Promise<void>(resolve => doc.on("end", resolve));
    const columns = [
      { title: "Tanggal", width: 52, align: "left" as const },
      { title: "Jenis", width: 65, align: "left" as const },
      { title: "Nominal (Rp)", width: 83, align: "right" as const },
      { title: "Dompet", width: 92, align: "left" as const },
      { title: "Kategori", width: 88, align: "left" as const },
      { title: "Deskripsi", width: 170, align: "left" as const },
      { title: "Catatan", width: 170, align: "left" as const },
    ];
    const tableWidth = columns.reduce((sum, col) => sum + col.width, 0);
    const left = 30;
    const drawHeader = (pageNo: number) => {
      doc.font("Helvetica-Bold").fontSize(14).fillColor("#172033").text("Laporan Transaksi", left, 24);
      doc.font("Helvetica").fontSize(8).fillColor("#64748b").text(`Total: ${rows.length.toLocaleString("id-ID")} transaksi`, left, 44);
      const y = 62;
      let x = left;
      doc.rect(left, y, tableWidth, 22).fill("#e8eef6");
      columns.forEach(col => {
        doc.font("Helvetica-Bold").fontSize(7).fillColor("#172033").text(col.title, x + 4, y + 7, { width: col.width - 8, align: col.align, lineBreak: false });
        x += col.width;
      });
      doc.y = y + 22;
      doc.x = left;
      doc.font("Helvetica").fontSize(7).fillColor("#1f2937");
    };
    doc.addPage();
    drawHeader(1);
    let y = 84;
    rows.forEach((row, index) => {
      const values = row.map((value, i) => i === 2 ? money(Number(value)) : String(value ?? ""));
      doc.font("Helvetica").fontSize(7);
      const heights = values.map((value, i) => {
        const column = columns[i] ?? { width: 52, align: "left" as const };
        return doc.heightOfString(value, { width: column.width - 8, lineGap: 1 });
      });
      const rowHeight = Math.max(20, ...heights.map(h => h + 8));
      if (y + rowHeight > doc.page.height - 30) {
        doc.addPage();
        drawHeader(Math.floor(index / 1) + 2);
        y = 84;
      }
      if (index % 2 === 1) doc.rect(left, y, tableWidth, rowHeight).fill("#f7f9fc");
      let x = left;
      values.forEach((value, i) => {
        const column = columns[i] ?? { width: 52, align: "left" as const };
        doc.fillColor("#1f2937").font("Helvetica").fontSize(7).text(value, x + 4, y + 4, { width: column.width - 8, height: rowHeight - 6, align: column.align, ellipsis: true });
        x += columns[i].width;
      });
      doc.moveTo(left, y + rowHeight).lineTo(left + tableWidth, y + rowHeight).strokeColor("#e2e8f0").lineWidth(0.4).stroke();
      y += rowHeight;
    });
    doc.end();
    await done;
    return new NextResponse(Buffer.concat(chunks), { headers: { ...H, "Content-Type": "application/pdf", "Content-Disposition": `attachment; filename="${name}.pdf"` } });
  }

  const csv = "\uFEFF" + [csvRow(head), ...rows.map(csvRow)].join("\r\n");
  return new NextResponse(csv, { headers: { ...H, "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${name}.csv"` } });
}
