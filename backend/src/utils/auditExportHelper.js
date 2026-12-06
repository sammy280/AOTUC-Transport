import zlib from 'zlib';
import PDFDocument from 'pdfkit';

function escapeXml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function escapeCsvCell(str) {
  const s = String(str ?? '').replace(/\r?\n/g, ' ');
  if (/[",;\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    crc ^= buf[i];
    for (let j = 0; j < 8; j += 1) {
      const mask = -(crc & 1);
      crc = (crc >>> 1) ^ (0xedb88320 & mask);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * Minimal pure-Node PKZIP store/deflate writer producing genuine OOXML .xlsx workbooks.
 */
function buildZipBuffer(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const rawBuf = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data, 'utf8');
    const compressedBuf = zlib.deflateRawSync(rawBuf);
    const crc = crc32(rawBuf);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0x0800, 6);
    localHeader.writeUInt16LE(8, 8); // deflate
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(compressedBuf.length, 18);
    localHeader.writeUInt32LE(rawBuf.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8);
    centralHeader.writeUInt16LE(8, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(compressedBuf.length, 20);
    centralHeader.writeUInt32LE(rawBuf.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    localParts.push(localHeader, nameBuf, compressedBuf);
    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + compressedBuf.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

function colLetters(index) {
  let n = index + 1;
  let s = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    s = String.fromCharCode(65 + rem) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

export function buildAuditCsvBuffer(rows) {
  const headers = [
    'Date / Heure',
    'Auteur',
    'ID Auteur',
    'Rôle Auteur',
    'Module',
    'Action',
    'Type Enregistrement',
    'ID Enregistrement',
    'Commune',
    'Résultat',
    'Motif',
    'Adresse IP',
  ];

  const lines = [headers.map(escapeCsvCell).join(';')];
  for (const r of rows) {
    lines.push(
      [
        r.timestamp ? new Date(r.timestamp).toISOString() : '',
        r.actorName || 'Système',
        r.actorId || '',
        r.actorRole || '',
        r.targetModule || '',
        r.action || '',
        r.targetEntityType || '',
        r.targetRecordId || '',
        r.communeName || '',
        r.outcome || 'SUCCESS',
        r.reason || '',
        r.ipAddress || '',
      ]
        .map(escapeCsvCell)
        .join(';')
    );
  }

  return Buffer.from(`\uFEFF${lines.join('\r\n')}`, 'utf8');
}

export function buildAuditXlsxBuffer(rows) {
  const headers = [
    'Date / Heure (UTC)',
    'Auteur',
    'ID Auteur',
    'Rôle Auteur',
    'Module',
    'Action',
    'Type Entité',
    'ID Enregistrement',
    'Commune',
    'Résultat',
    'Motif',
    'IP',
  ];

  const allRows = [
    headers,
    ...rows.map((r) => [
      r.timestamp ? new Date(r.timestamp).toISOString() : '',
      r.actorName || 'Système',
      r.actorId || '',
      r.actorRole || '',
      r.targetModule || '',
      r.action || '',
      r.targetEntityType || '',
      r.targetRecordId || '',
      r.communeName || '',
      r.outcome || 'SUCCESS',
      r.reason || '',
      r.ipAddress || '',
    ]),
  ];

  const sheetRowsXml = allRows
    .map((cells, rIdx) => {
      const rowNum = rIdx + 1;
      const styleAttr = rIdx === 0 ? ' s="1"' : '';
      const cellsXml = cells
        .map((val, cIdx) => {
          const ref = `${colLetters(cIdx)}${rowNum}`;
          return `<c r="${ref}" t="inlineStr"${styleAttr}><is><t>${escapeXml(val)}</t></is></c>`;
        })
        .join('');
      return `<row r="${rowNum}">${cellsXml}</row>`;
    })
    .join('');

  const sheetXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>${sheetRowsXml}</sheetData>
</worksheet>`;

  const workbookXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    <sheet name="Audit AOTUC" sheetId="1" r:id="rId1"/>
  </sheets>
</workbook>`;

  const stylesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <fonts count="2">
    <font><sz val="10"/><name val="Calibri"/></font>
    <font><b/><sz val="10"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>
  </fonts>
  <fills count="3">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FF0B1E36"/></patternFill></fill>
  </fills>
  <borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="2">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/>
  </cellXfs>
</styleSheet>`;

  const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
</Types>`;

  const relsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;

  const wbRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`;

  return buildZipBuffer([
    { name: '[Content_Types].xml', data: contentTypesXml },
    { name: '_rels/.rels', data: relsXml },
    { name: 'xl/workbook.xml', data: workbookXml },
    { name: 'xl/_rels/workbook.xml.rels', data: wbRelsXml },
    { name: 'xl/styles.xml', data: stylesXml },
    { name: 'xl/worksheets/sheet1.xml', data: sheetXml },
  ]);
}

export async function buildAuditPdfBuffer(rows, filterSummary = '') {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', layout: 'landscape', margin: 28 });
    const chunks = [];
    doc.on('data', (chunk) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    doc.fillColor('#0B1E36').fontSize(14).font('Helvetica-Bold').text('AOTUC — JOURNAL GLOBAL D AUDIT & TRAÇABILITÉ');
    doc.fontSize(8.5).font('Helvetica').fillColor('#475569').text(
      `Généré le ${new Date().toISOString()} • Total exporté : ${rows.length} événement(s)${filterSummary ? ` • Filtres : ${filterSummary}` : ''}`
    );
    doc.moveDown(0.7);

    const drawHeader = () => {
      const y = doc.y;
      doc.rect(28, y, 786, 18).fill('#0B1E36');
      doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(7.5);
      doc.text('Date / Heure', 32, y + 5, { width: 98 });
      doc.text('Auteur (Rôle)', 134, y + 5, { width: 130 });
      doc.text('Module / Action', 268, y + 5, { width: 155 });
      doc.text('Cible', 426, y + 5, { width: 105 });
      doc.text('Résultat', 534, y + 5, { width: 55 });
      doc.text('Motif / Détails', 592, y + 5, { width: 218 });
      doc.y = y + 20;
    };

    drawHeader();

    for (let idx = 0; idx < rows.length; idx += 1) {
      const r = rows[idx];
      if (doc.y > 545) {
        doc.addPage({ size: 'A4', layout: 'landscape', margin: 28 });
        drawHeader();
      }
      const y = doc.y;
      if (idx % 2 === 1) {
        doc.rect(28, y, 786, 20).fill('#F8FAFC');
      }
      doc.fillColor('#0F172A').font('Helvetica').fontSize(7);
      const ts = r.timestamp ? new Date(r.timestamp).toISOString().replace('T', ' ').slice(0, 19) : '-';
      const author = `${r.actorName || 'Système'} (${r.actorRole || '-'})`;
      const modAct = `${r.targetModule || '-'} / ${r.action || '-'}`;
      const target = [r.targetEntityType, r.targetRecordId ? String(r.targetRecordId).slice(0, 16) : null, r.communeName]
        .filter(Boolean)
        .join(' • ') || '-';
      const reason = String(r.reason || '-').replace(/\s+/g, ' ').slice(0, 95);

      doc.text(ts, 32, y + 4, { width: 98, height: 15, ellipsis: true });
      doc.text(author, 134, y + 4, { width: 130, height: 15, ellipsis: true });
      doc.text(modAct, 268, y + 4, { width: 155, height: 15, ellipsis: true });
      doc.text(target, 426, y + 4, { width: 105, height: 15, ellipsis: true });
      doc.text(r.outcome || 'SUCCESS', 534, y + 4, { width: 55, height: 15, ellipsis: true });
      doc.text(reason, 592, y + 4, { width: 218, height: 15, ellipsis: true });
      doc.y = y + 20;
    }

    doc.end();
  });
}

export default {
  buildAuditCsvBuffer,
  buildAuditXlsxBuffer,
  buildAuditPdfBuffer,
};
