// A small .xlsx writer for the supplier order: one sheet, no library. An .xlsx file is a ZIP of XML files.
const xml = (v) =>
  String(v ?? '')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
    .replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

const CRC = Array.from({ length: 256 }, (_, n) => {
  for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n >>> 0;
});
const crc32 = (bytes) => {
  let c = 0xffffffff;
  for (const b of bytes) c = CRC[(c ^ b) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};

// Uncompressed ZIP (method 0), names in UTF-8.
function zip(files) {
  const enc = new TextEncoder(),
    parts = [],
    central = [];
  let offset = 0;
  const head = (sig, fields) => {
    const b = new DataView(new ArrayBuffer(4 + fields.reduce((t, f) => t + f[0], 0)));
    b.setUint32(0, sig, true);
    let p = 4;
    for (const [size, v] of fields) {
      if (size === 2) b.setUint16(p, v, true);
      else b.setUint32(p, v, true);
      p += size;
    }
    return new Uint8Array(b.buffer);
  };
  for (const [name, text] of files) {
    const n = enc.encode(name),
      data = enc.encode(text),
      crc = crc32(data);
    // version, flags (UTF-8), method, time, date (1980-01-01), crc, sizes, name length, extra length
    const common = [
      [2, 20],
      [2, 0x800],
      [2, 0],
      [2, 0],
      [2, 33],
      [4, crc],
      [4, data.length],
      [4, data.length],
      [2, n.length],
      [2, 0],
    ];
    const local = head(0x04034b50, common);
    parts.push(local, n, data);
    central.push(head(0x02014b50, [[2, 20], ...common, [2, 0], [2, 0], [2, 0], [4, 0], [4, offset]]), n);
    offset += local.length + n.length + data.length;
  }
  const size = central.reduce((t, c) => t + c.length, 0);
  const end = head(0x06054b50, [
    [2, 0],
    [2, 0],
    [2, files.length],
    [2, files.length],
    [4, size],
    [4, offset],
    [2, 0],
  ]);
  return new Blob([...parts, ...central, end], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
}

// order = { title, date, lines: [{ name, qty1, qty2 }], total1, total2 }
export function orderXlsx({ title, date, lines, total1, total2 }) {
  const t = (ref, v, s = 0) =>
    `<c r="${ref}" s="${s}" t="inlineStr"><is><t xml:space="preserve">${xml(v)}</t></is></c>`;
  const n = (ref, v, s = 3, f = '') => `<c r="${ref}" s="${s}">${f ? `<f>${f}</f>` : ''}<v>${Number(v)}</v></c>`;
  const row = (r, cells) => `<row r="${r}">${cells.join('')}</row>`;
  const first = 5,
    last = first + lines.length - 1,
    sum = last + 1;
  const rows = [
    row(1, [t('A1', title, 1)]),
    row(2, [t('A2', 'Data generării: ' + date)]),
    row(4, [t('A4', 'Produs', 2), t('B4', 'Total comandat', 2), t('C4', 'MAGNET 1', 2), t('D4', 'MAGNET 2', 2)]),
    ...lines.map((l, i) => {
      const r = first + i;
      return row(r, [
        t('A' + r, l.name, 4),
        n('B' + r, l.qty1 + l.qty2, 3, `C${r}+D${r}`),
        n('C' + r, l.qty1),
        n('D' + r, l.qty2),
      ]);
    }),
    row(sum, [
      t('A' + sum, 'TOTAL', 2),
      n('B' + sum, total1 + total2, 2, `SUM(B${first}:B${last})`),
      n('C' + sum, total1, 2, `SUM(C${first}:C${last})`),
      n('D' + sum, total2, 2, `SUM(D${first}:D${last})`),
    ]),
    row(sum + 2, [t('A' + (sum + 2), `TOTAL FURNIZOR: ${total1 + total2} bucăți`, 5)]),
    row(sum + 3, [t('A' + (sum + 3), `DESTINAȚIE MAGNET 1: ${total1} bucăți`, 5)]),
    row(sum + 4, [t('A' + (sum + 4), `DESTINAȚIE MAGNET 2: ${total2} bucăți`, 5)]),
  ];
  const H = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n',
    M = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main',
    R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
    P = 'http://schemas.openxmlformats.org/package/2006',
    T = 'application/vnd.openxmlformats-officedocument.spreadsheetml';
  const border =
    '<border><left/><right/><top/><bottom/></border><border>' +
    ['left', 'right', 'top', 'bottom'].map((s) => `<${s} style="thin"><color rgb="FFBFBFBF"/></${s}>`).join('') +
    '</border>';
  const xf = (font, fill, b, align = '') =>
    `<xf numFmtId="0" fontId="${font}" fillId="${fill}" borderId="${b}" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1">${align}</xf>`;
  return zip([
    [
      '[Content_Types].xml',
      `${H}<Types xmlns="${P}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${T}.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="${T}.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="${T}.styles+xml"/></Types>`,
    ],
    [
      '_rels/.rels',
      `${H}<Relationships xmlns="${P}/relationships"><Relationship Id="rId1" Type="${R}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    ],
    [
      'xl/workbook.xml',
      `${H}<workbook xmlns="${M}" xmlns:r="${R}"><sheets><sheet name="Comanda" sheetId="1" r:id="rId1"/></sheets><definedNames><definedName name="_xlnm.Print_Titles" localSheetId="0">Comanda!$4:$4</definedName></definedNames></workbook>`,
    ],
    [
      'xl/_rels/workbook.xml.rels',
      `${H}<Relationships xmlns="${P}/relationships"><Relationship Id="rId1" Type="${R}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${R}/styles" Target="styles.xml"/></Relationships>`,
    ],
    [
      'xl/styles.xml',
      `${H}<styleSheet xmlns="${M}"><fonts count="3"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="16"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFFFD400"/></patternFill></fill></fills><borders count="2">${border}</borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="6">${[xf(0, 0, 0), xf(1, 0, 0), xf(2, 2, 1, '<alignment horizontal="center" vertical="center"/>'), xf(0, 0, 1, '<alignment horizontal="center" vertical="center"/>'), xf(0, 0, 1, '<alignment vertical="center" wrapText="1"/>'), xf(2, 0, 0)].join('')}</cellXfs></styleSheet>`,
    ],
    [
      'xl/worksheets/sheet1.xml',
      `${H}<worksheet xmlns="${M}"><sheetPr><pageSetUpPr fitToPage="1"/></sheetPr><sheetViews><sheetView workbookViewId="0"><pane ySplit="4" topLeftCell="A5" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols><col min="1" max="1" width="62" customWidth="1"/><col min="2" max="4" width="16" customWidth="1"/></cols><sheetData>${rows.join('')}</sheetData><pageSetup paperSize="9" orientation="portrait" fitToWidth="1" fitToHeight="0"/></worksheet>`,
    ],
  ]);
}
