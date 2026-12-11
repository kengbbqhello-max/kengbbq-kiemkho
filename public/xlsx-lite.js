// Bộ tạo file Excel (.xlsx nhiều tab) và CSV nhỏ gọn, không cần thư viện ngoài. Chạy được trên trình duyệt và Node.
// File .xlsx là gói ZIP (không nén) chứa các tệp XML theo chuẩn Office Open XML; Excel, Google Sheets, LibreOffice mở trực tiếp.
const enc = new TextEncoder();

// ---------- ZIP (store, không nén) ----------
const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc32 = b => { let c = 0xFFFFFFFF; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };

export function zipStore(files) { // files: [{ name, data: Uint8Array }]
  const parts = [], central = []; let offset = 0;
  const now = new Date(), dosTime = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1), dosDate = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  for (const f of files) {
    const name = enc.encode(f.name), crc = crc32(f.data), size = f.data.length;
    const lh = new DataView(new ArrayBuffer(30));
    lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(6, 0x0800, true); lh.setUint16(8, 0, true); lh.setUint16(10, dosTime, true); lh.setUint16(12, dosDate, true);
    lh.setUint32(14, crc, true); lh.setUint32(18, size, true); lh.setUint32(22, size, true); lh.setUint16(26, name.length, true); lh.setUint16(28, 0, true);
    parts.push(new Uint8Array(lh.buffer), name, f.data);
    const ch = new DataView(new ArrayBuffer(46));
    ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, 20, true); ch.setUint16(6, 20, true); ch.setUint16(8, 0x0800, true); ch.setUint16(10, 0, true); ch.setUint16(12, dosTime, true); ch.setUint16(14, dosDate, true);
    ch.setUint32(16, crc, true); ch.setUint32(20, size, true); ch.setUint32(24, size, true); ch.setUint16(28, name.length, true); ch.setUint32(42, offset, true);
    central.push(new Uint8Array(ch.buffer), name);
    offset += 30 + name.length + size;
  }
  const cdSize = central.reduce((s, p) => s + p.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true); end.setUint32(12, cdSize, true); end.setUint32(16, offset, true);
  const all = [...parts, ...central, new Uint8Array(end.buffer)], out = new Uint8Array(all.reduce((s, p) => s + p.length, 0));
  let o = 0; for (const p of all) { out.set(p, o); o += p.length; }
  return out;
}

// ---------- XML ----------
const esc = s => String(s).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const colName = i => { let s = ''; for (i++; i > 0; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + ((i - 1) % 26)) + s; return s; };
// Ngày giờ dạng 'YYYY-MM-DD' / 'YYYY-MM-DD HH:mm' → số ngày kiểu Excel (không múi giờ, giờ Việt Nam giữ nguyên)
const serial = v => { const m = /^(\d{4})-(\d\d)-(\d\d)(?:[ T](\d\d):(\d\d))?/.exec(v); return m ? (Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] ?? 0), +(m[5] ?? 0)) - Date.UTC(1899, 11, 30)) / 86400000 : null; };
// Kiểu ô: 0 chung, 1 tiêu đề, 2 số nguyên #,##0, 3 số thập phân 0.00, 4 ngày, 5 ngày giờ, 6 số lượng (lẻ tới 3 chữ số)
const STYLE = { money: 2, int: 2, qty: 6, flag: 0, percent: 3, date: 4, datetime: 5, text: 0 };

const sheetXml = sh => {
  const cols = sh.columns, n = cols.length;
  const widths = cols.map((c, i) => Math.min(48, Math.max(8, Math.ceil(Math.max(String(sh.header[i] ?? '').length, ...sh.rows.slice(0, 200).map(r => String(r[i] ?? '').length)) * 1.15 + 2))));
  let x = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>`;
  x += '<cols>' + widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('') + '</cols><sheetData>';
  x += '<row r="1">' + sh.header.map((h, i) => `<c r="${colName(i)}1" t="inlineStr" s="1"><is><t xml:space="preserve">${esc(h)}</t></is></c>`).join('') + '</row>';
  sh.rows.forEach((r, ri) => {
    x += `<row r="${ri + 2}">`;
    for (let i = 0; i < n; i++) {
      const v = r[i], ref = colName(i) + (ri + 2), type = cols[i].type;
      if (v === null || v === undefined || v === '') continue;
      if ((type === 'date' || type === 'datetime') && serial(v) !== null) x += `<c r="${ref}" s="${STYLE[type]}"><v>${serial(v)}</v></c>`;
      else if (typeof v === 'number' && Number.isFinite(v)) x += `<c r="${ref}" s="${STYLE[type] ?? 0}"><v>${v}</v></c>`;
      else x += `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${esc(v)}</t></is></c>`;
    }
    x += '</row>';
  });
  x += `</sheetData><autoFilter ref="A1:${colName(Math.max(n - 1, 0))}${Math.max(sh.rows.length + 1, 1)}"/></worksheet>`;
  return x;
};

const safeName = (s, used) => { let n = String(s).replace(/[\[\]:*?/\\]/g, '_').slice(0, 31) || 'Sheet'; let k = 1; while (used.has(n.toLowerCase())) n = n.slice(0, 28) + '_' + ++k; used.add(n.toLowerCase()); return n; };

// sheets: [{ name, columns: [{ key, label, type }], header: [chữ tiêu đề], rows: [[giá trị theo thứ tự cột]] }] → Uint8Array (.xlsx)
export function buildXlsx(sheets) {
  const used = new Set(), names = sheets.map(s => safeName(s.name, used));
  const files = [
    ['[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}</Types>`],
    ['_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'],
    ['xl/workbook.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${names.map((n, i) => `<sheet name="${esc(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`],
    ['xl/_rels/workbook.xml.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`],
    ['xl/styles.xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="4"><numFmt numFmtId="164" formatCode="#,##0"/><numFmt numFmtId="167" formatCode="#,##0.00#"/><numFmt numFmtId="165" formatCode="yyyy\\-mm\\-dd"/><numFmt numFmtId="166" formatCode="yyyy\\-mm\\-dd\\ hh:mm"/></numFmts><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF47382B"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="7"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="2" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="166" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="167" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>'],
    ...sheets.map((s, i) => [`xl/worksheets/sheet${i + 1}.xml`, sheetXml(s)]),
  ];
  return zipStore(files.map(([name, xml]) => ({ name, data: enc.encode(xml) })));
}

// CSV UTF-8 có BOM (Excel và Google Sheets đọc đúng tiếng Việt). Văn bản bắt đầu bằng = + - @ được thêm dấu ' để không bị hiểu thành công thức.
export function buildCsv(columns, header, rows) {
  const cell = (v, type) => {
    if (v === null || v === undefined) return '';
    if (typeof v === 'number') return String(v);
    let s = String(v);
    if (type === 'text' && /^[=+@\t\r]/.test(s)) s = "'" + s;
    return /[",\r\n]/.test(s) ? '"' + s.replaceAll('"', '""') + '"' : s;
  };
  return '﻿' + [header.map(h => cell(h, 'header')), ...rows.map(r => columns.map((c, i) => cell(r[i], c.type)))].map(r => r.join(',')).join('\r\n') + '\r\n';
}

// ---------- Báo cáo trình bày sẵn (1 tab, tô màu theo cột, có dòng tổng cộng) ----------
// spec: { sheetName, title, titleSpan, columns: [{ key, label, kind: 'text'|'stt'|'qty'|'money', fill, bold, width }], rows: [object], totals: { key: số } | null, notes: [[chữ, …]] }
const argb = h => 'FF' + String(h).replace('#', '').toUpperCase();
export function buildReportXlsx(spec) {
  const cols = spec.columns, span = spec.titleSpan ?? 4, lastCol = colName(cols.length - 1);
  const hasDec = spec.rows.some(r => cols.some(c => c.kind === 'qty' && Number.isFinite(r[c.key]) && !Number.isInteger(r[c.key])));
  const fmts = ['General', '#,##0', hasDec ? '#,##0.00#' : '#,##0', '#,##0\\ "đ"'], numIds = { general: 0, int: 164, qty: 165, money: 166 };
  const fills = ['', ''], fonts = ['<font><sz val="11"/><name val="Calibri"/></font>', '<font><b/><sz val="11"/><name val="Calibri"/></font>', '<font><b/><sz val="16"/><name val="Calibri"/></font>', '<font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>', '<font><b/><sz val="16"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>'];
  const xfs = [], reg = (fill, font, num, align, wrap) => { const k = [fill, font, num, align, wrap].join('|'); let i = xfs.findIndex(x => x.k === k); if (i < 0) { i = xfs.length; xfs.push({ k, fill, font, num, align, wrap }); } return i; };
  const fillId = hex => { const f = argb(hex); let i = fills.indexOf(f); if (i < 0) { i = fills.length; fills.push(f); } return i; };
  reg(0, 0, 0, '', false); // style 0 mặc định
  const title = reg(fillId('5B3A29'), 4, 0, 'center', true), tot = reg(fillId('5B3A29'), 3, 0, 'right', false), grp = reg(fillId('EADBC8'), 1, 0, 'left', false);
  const head = cols.map(c => reg(fillId(c.fill ?? '8A6F52'), 3, 0, 'center', true));
  const cell = cols.map(c => reg(fillId(c.light ?? c.fill ?? 'FFFFFF'), c.bold ? 1 : 0, c.kind === 'money' ? numIds.money : c.kind === 'qty' ? numIds.qty : c.kind === 'stt' ? numIds.int : 0, c.kind === 'text' ? 'left' : c.kind === 'stt' ? 'center' : 'right', false));
  const totCell = cols.map(c => reg(fillId('5B3A29'), 3, c.kind === 'money' ? numIds.money : numIds.qty, 'right', false));
  const grpNum = cols.map(c => reg(fillId('EADBC8'), 1, c.kind === 'money' ? numIds.money : numIds.qty, 'right', false)), groupMerges = [];
  let k = 0;
  const rowsXml = [];
  rowsXml.push(`<row r="1" ht="34" customHeight="1">${cols.map((c, i) => i === 0 ? `<c r="A1" s="${title}" t="inlineStr"><is><t xml:space="preserve">${esc(spec.title)}</t></is></c>` : i < span ? `<c r="${colName(i)}1" s="${title}"/>` : `<c r="${colName(i)}1" s="${head[i]}" t="inlineStr"><is><t xml:space="preserve">${esc(c.label)}</t></is></c>`).join('')}</row>`);
  spec.rows.forEach((r, ri) => {
    const n = ri + 2;
    if (r._group !== undefined) { // dòng đầu nhóm phân loại, kèm cộng dồn của nhóm
      groupMerges.push(`A${n}:${colName(span - 1)}${n}`);
      rowsXml.push(`<row r="${n}" ht="22" customHeight="1">${cols.map((c, i) => i === 0 ? `<c r="A${n}" s="${grp}" t="inlineStr"><is><t xml:space="preserve">${esc(r._group)}</t></is></c>` : i < span || !Number.isFinite(r[c.key]) ? `<c r="${colName(i)}${n}" s="${grp}"/>` : `<c r="${colName(i)}${n}" s="${grpNum[i]}"><v>${r[c.key]}</v></c>`).join('')}</row>`);
      return;
    }
    k++;
    rowsXml.push(`<row r="${n}">${cols.map((c, i) => { const v = c.kind === 'stt' ? k : r[c.key], ref = colName(i) + n;
      return v === null || v === undefined || v === '' ? `<c r="${ref}" s="${cell[i]}"/>` : typeof v === 'number' ? `<c r="${ref}" s="${cell[i]}"><v>${v}</v></c>` : `<c r="${ref}" s="${cell[i]}" t="inlineStr"><is><t xml:space="preserve">${esc(v)}</t></is></c>`; }).join('')}</row>`);
  });
  const totRow = spec.rows.length + 2;
  if (spec.totals) rowsXml.push(`<row r="${totRow}" ht="22" customHeight="1">${cols.map((c, i) => i === 0 ? `<c r="A${totRow}" s="${tot}" t="inlineStr"><is><t>TỔNG CỘNG</t></is></c>` : i < span ? `<c r="${colName(i)}${totRow}" s="${tot}"/>` : spec.totals[c.key] !== undefined ? `<c r="${colName(i)}${totRow}" s="${totCell[i]}"><v>${spec.totals[c.key]}</v></c>` : `<c r="${colName(i)}${totRow}" s="${tot}"/>`).join('')}</row>`);
  const merges = [`A1:${colName(span - 1)}1`, ...groupMerges, ...(spec.totals ? [`A${totRow}:${colName(span - 1)}${totRow}`] : [])];
  const sheet1 = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${cols.map((c, i) => `<col min="${i + 1}" max="${i + 1}" width="${c.width ?? 14}" customWidth="1"/>`).join('')}</cols><sheetData>${rowsXml.join('')}</sheetData><mergeCells count="${merges.length}">${merges.map(m => `<mergeCell ref="${m}"/>`).join('')}</mergeCells></worksheet>`;
  const notes = spec.notes ?? [];
  const sheet2 = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><cols><col min="1" max="1" width="34" customWidth="1"/><col min="2" max="2" width="110" customWidth="1"/></cols><sheetData>${notes.map((r, i) => `<row r="${i + 1}">${r.map((v, j) => v === null || v === undefined || v === '' ? '' : `<c r="${colName(j)}${i + 1}" s="${j === 0 && r.length > 1 ? 1 : 0}" t="inlineStr"><is><t xml:space="preserve">${esc(v)}</t></is></c>`).join('')}</row>`).join('')}</sheetData></worksheet>`;
  const stylesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="3"><numFmt numFmtId="164" formatCode="#,##0"/><numFmt numFmtId="165" formatCode="${esc(fmts[2])}"/><numFmt numFmtId="166" formatCode="${esc(fmts[3])}"/></numFmts><fonts count="${fonts.length}">${fonts.join('')}</fonts><fills count="${fills.length}"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>${fills.slice(2).map(f => `<fill><patternFill patternType="solid"><fgColor rgb="${f}"/><bgColor indexed="64"/></patternFill></fill>`).join('')}</fills><borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border><border><left style="thin"><color rgb="FF999999"/></left><right style="thin"><color rgb="FF999999"/></right><top style="thin"><color rgb="FF999999"/></top><bottom style="thin"><color rgb="FF999999"/></bottom><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="${xfs.length}">${xfs.map(x => `<xf numFmtId="${x.num}" fontId="${x.font}" fillId="${x.fill}" borderId="${x.fill ? 1 : 0}" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment ${x.align ? `horizontal="${x.align}" ` : ''}vertical="center"${x.wrap ? ' wrapText="1"' : ''}/></xf>`).join('')}</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
  const used = new Set(), n1 = safeName(spec.sheetName, used), n2 = safeName('Giai_thich', used);
  const parts = [
    ['[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>'],
    ['_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'],
    ['xl/workbook.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="${esc(n1)}" sheetId="1" r:id="rId1"/><sheet name="${esc(n2)}" sheetId="2" r:id="rId2"/></sheets></workbook>`],
    ['xl/_rels/workbook.xml.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>'],
    ['xl/styles.xml', stylesXml], ['xl/worksheets/sheet1.xml', sheet1], ['xl/worksheets/sheet2.xml', sheet2],
  ];
  return zipStore(parts.map(([name, xml]) => ({ name, data: enc.encode(xml) })));
}
