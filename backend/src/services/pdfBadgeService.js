import PDFDocument from 'pdfkit';
import QRCode from 'qrcode';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import { AOTUC_BRANDING } from '../config/branding.js';
import { resolveDriverTransportSector } from '../config/sectorColors.js';
import {
  detectJpegExifOrientation,
  renderPdfSquarePortrait,
} from '../utils/badgePhotoFraming.js';
import {
  CONAKRY_PENINSULA_COASTLINE,
  CONAKRY_ISLANDS_COASTLINES,
  CONAKRY_TRUNK_ROADS,
  CONAKRY_PRIMARY_ROADS,
  CONAKRY_SECONDARY_ROADS,
  CONAKRY_TERTIARY_ROADS,
  CONAKRY_URBAN_STREETS,
  CONAKRY_TRANSPORT_LINES,
  CONAKRY_MAP_ATTRIBUTION,
  projectPolyline,
} from '../config/conakryMapData.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const GUINEA_LOGO_PATH = path.resolve(__dirname, '../../assets/logo-guinee.png');
const OFFICIAL_SEAL_PATH = path.resolve(__dirname, '../../assets/aotuc-official-seal.png');
const OFFICIAL_LOGO_PATH = path.resolve(__dirname, '../../assets/aotuc-logo.png');

export class PdfBadgeService {
  /**
   * Generates a printable CR80 PVC Driver Identification Card PDF (85.6mm x 53.98mm).
   * Returns a Buffer containing the complete PDF document.
   */
  static async generateDriverBadgePdf({
    badgeNumber = 'BDG-2026-00042',
    driverName = 'Abdoulaye Bah',
    licenseNumber = 'PC-GN-2015-8841',
    category = 'B, C1',
    commune = 'Conakry',
    unionName = null,
    atrNumber = null,
    aotucLicenseNumber = null,
    sectorCode = null,
    sectorLabel = null,
    sectorBadgeTitle = null,
    sectorColorHex = null,
    sectorTextColorHex = null,
    sectorGeomDarkHex = null,
    sectorGeomMidHex = null,
    sectorGeomLightHex = null,
    expiresAt = new Date('2028-02-15'),
    qrPayload = 'AOTUC1.ed25519_2026_01.bdg-001.BADGE.DRIVER_Bah',
    photoBuffer = null,
    photoFraming = null,
  }) {
    const resolvedSector = resolveDriverTransportSector({
      transportSector: sectorCode || sectorBadgeTitle || sectorLabel,
      licenseCategory: category,
    });

    const activeColorHex = sectorColorHex || resolvedSector.colorHex;
    const activeTextColorHex = sectorTextColorHex || resolvedSector.textColorHex;
    const activeBadgeTitle = sectorBadgeTitle || resolvedSector.badgeTitle;
    const darkHex = sectorGeomDarkHex || resolvedSector.geomDarkHex || activeColorHex;
    const midHex = sectorGeomMidHex || resolvedSector.geomMidHex || activeColorHex;
    const lightHex = sectorGeomLightHex || resolvedSector.geomLightHex || activeColorHex;

    const isYellowCategory = resolvedSector.code === 'MOTO_TAXI';
    const leftHeaderPrimaryColor = isYellowCategory ? '#0B1E36' : '#FFFFFF';
    const leftHeaderSecondaryColor = isYellowCategory ? '#1E293B' : '#E2E8F0';
    const leftHeaderMottoColor = isYellowCategory ? '#0F172A' : '#FEF08A';
    const categoryTitleTextColor = isYellowCategory ? '#0B1E36' : activeTextColorHex || '#FFFFFF';

    const displayCommune = String(commune || 'Conakry').trim().toUpperCase();
    const displayUnion =
      unionName && String(unionName).trim() && String(unionName).trim().toLowerCase() !== 'indépendant'
        ? String(unionName).trim()
        : 'Non affilié';
    const displayAtr = atrNumber && String(atrNumber).trim() ? String(atrNumber).trim().toUpperCase() : 'Non renseigné';
    const displayAotucLicence =
      aotucLicenseNumber && String(aotucLicenseNumber).trim()
        ? String(aotucLicenseNumber).trim().toUpperCase()
        : 'En attente';

    // Generate QR code data buffer
    const qrBuffer = await QRCode.toBuffer(qrPayload, {
      errorCorrectionLevel: 'M',
      margin: 1,
      width: 160,
      color: { dark: '#000000', light: '#FFFFFF' },
    });

    return new Promise((resolve, reject) => {
      // CR80 dimensions: 242.65pt x 153pt (85.6mm x 53.98mm)
      const doc = new PDFDocument({
        size: [242.65, 153],
        margins: { top: 0, bottom: 0, left: 0, right: 0 },
        info: {
          Title: `AOTUC-Badge-${badgeNumber}`,
          Author: 'AOTUC Guinee',
          Subject: `Secteur: ${resolvedSector.code} (${activeColorHex})`,
          Keywords: `AOTUC ${badgeNumber} ${resolvedSector.code} ${activeColorHex} ${displayCommune}`,
        },
      });

      const buffers = [];
      doc.on('data', buffers.push.bind(buffers));
      doc.on('end', () => resolve(Buffer.concat(buffers)));
      doc.on('error', reject);

      /**
       * Helper: Draws the inset faceted geometric category header matching the user's reference card:
       * Clean outer white card margin -> rounded inset geometric polygons + paired top logos (No vertical divider).
       */
      const drawGeometricHeader = (bannerHeight) => {
        const bx = 7;
        const by = 6.5;
        const bw = 228.65;
        const bh = bannerHeight;

        doc.save();
        doc.roundedRect(bx, by, bw, bh, 3.5).clip();

        // Base mid fill
        doc.rect(bx, by, bw, bh).fill(midHex);

        // Light left geometric wedge
        doc
          .polygon([bx, by], [bx + bw * 0.3, by], [bx + bw * 0.19, by + bh], [bx, by + bh])
          .fill(lightHex);

        // Bright primary lower stripe meeting diagonal right slice
        doc
          .polygon(
            [bx, by + bh * 0.71],
            [bx + bw * 0.88, by + bh * 0.71],
            [bx + bw * 0.81, by + bh],
            [bx, by + bh]
          )
          .fill(activeColorHex);

        // Deep faceted dark polygon on right half
        doc
          .polygon(
            [bx + bw * 0.34, by],
            [bx + bw, by],
            [bx + bw, by + bh],
            [bx + bw * 0.81, by + bh],
            [bx + bw * 0.495, by + bh * 0.45]
          )
          .fill(darkHex);

        // Overlapping subtle primary shard
        doc
          .save()
          .fillOpacity(0.85)
          .polygon(
            [bx + bw * 0.26, by],
            [bx + bw * 0.385, by],
            [bx + bw * 0.565, by + bh * 0.61],
            [bx + bw * 0.435, by + bh * 0.61]
          )
          .fill(activeColorHex)
          .restore();

        // Dark gold backdrop on top-right for yellow Moto Taxi so white AOTUC text remains crisp
        if (isYellowCategory) {
          doc
            .polygon(
              [bx + bw * 0.48, by],
              [bx + bw, by],
              [bx + bw, by + bh],
              [bx + bw * 0.78, by + bh],
              [bx + bw * 0.56, by + bh * 0.38]
            )
            .fill('#785305');
        }

        doc.restore();

        // Top Paired Institutional Identities (Left: République de Guinée | Right: AOTUC — No Divider)
        // Enlarged bright white circular backdrops so both official emblems stand out clearly
        doc
          .save()
          .circle(18.5, 16.5, 9.2)
          .fillAndStroke('#FFFFFF', '#E2E8F0')
          .restore();
        if (fs.existsSync(GUINEA_LOGO_PATH)) {
          try {
            doc.image(GUINEA_LOGO_PATH, 11, 9, {
              fit: [15, 15],
              align: 'center',
              valign: 'center',
            });
          } catch (_) {}
        }

        doc
          .fontSize(4.6)
          .font('Helvetica-Bold')
          .fillColor(leftHeaderPrimaryColor)
          .text('RÉPUBLIQUE DE GUINÉE', 30.5, 10.5, { lineBreak: false });
        doc
          .fontSize(3.7)
          .font('Helvetica-Bold')
          .fillColor(leftHeaderSecondaryColor)
          .text('MINISTÈRE DES TRANSPORTS', 30.5, 15.6, { lineBreak: false });
        doc
          .fontSize(3.3)
          .font('Helvetica-Bold')
          .fillColor(leftHeaderMottoColor)
          .text('Travail — Justice — Solidarité', 30.5, 20.1, { lineBreak: false });

        // Right Group: AOTUC (Enlarged circular logo + right-aligned text)
        doc
          .fontSize(4.6)
          .font('Helvetica-Bold')
          .fillColor('#FFFFFF')
          .text('AOTUC-TRANSPORT', 120, 10.5, {
            align: 'right',
            width: 89,
            lineBreak: false,
          });
        doc
          .fontSize(3.3)
          .font('Helvetica')
          .fillColor('#E2E8F0')
          .text('Autorité Organisatrice des Transports', 120, 15.6, {
            align: 'right',
            width: 89,
            lineBreak: false,
          });
        doc
          .fontSize(3.3)
          .font('Helvetica')
          .fillColor('#E2E8F0')
          .text('Urbains de Conakry', 120, 19.6, {
            align: 'right',
            width: 89,
            lineBreak: false,
          });

        doc
          .save()
          .circle(221.5, 16.5, 8.4)
          .fillAndStroke('#FFFFFF', '#E2E8F0')
          .restore();
        if (fs.existsSync(OFFICIAL_LOGO_PATH)) {
          try {
            doc.image(OFFICIAL_LOGO_PATH, 214.5, 9.5, {
              fit: [14, 14],
              align: 'center',
              valign: 'center',
            });
          } catch (_) {}
        }
      };

      /**
       * Draws the authentic OpenStreetMap Conakry Peninsula, Îles de Loos, real street
       * hierarchy & registered AOTUC transport lines ONLY (zero stop markers/circles/icons).
       */
      const drawConakryMapBackdrop = (viewport, cardSide = 'recto') => {
        doc.save();
        doc.rect(viewport.x, viewport.y, viewport.width, viewport.height).clip();

        // Pale Atlantic coastal water background
        doc.save().fillOpacity(0.65).rect(viewport.x, viewport.y, viewport.width, viewport.height).fill('#EFF5FC').restore();

        const tracePolygon = (coords, lineW) => {
          const pts = projectPolyline(coords, viewport);
          if (pts.length <= 2) return;
          doc.save();
          doc.moveTo(pts[0][0], pts[0][1]);
          for (let i = 1; i < pts.length; i += 1) {
            doc.lineTo(pts[i][0], pts[i][1]);
          }
          doc.closePath();
          doc.fillOpacity(0.95).strokeOpacity(0.48).fillColor('#FFFFFF').strokeColor('#94A3B8').lineWidth(lineW).fillAndStroke();
          doc.restore();
        };

        // Conakry Peninsula & Mainland coastline polygon + Îles de Loos (OSM)
        tracePolygon(CONAKRY_PENINSULA_COASTLINE, 0.28);
        for (const island of CONAKRY_ISLANDS_COASTLINES) {
          tracePolygon(island, 0.25);
        }

        const traceRoadTier = (lines, color, width, opacity) => {
          doc.save();
          doc.strokeOpacity(opacity).strokeColor(color).lineWidth(width).lineCap('round').lineJoin('round');
          for (const road of lines) {
            const pts = projectPolyline(road, viewport);
            if (pts.length < 2) continue;
            doc.moveTo(pts[0][0], pts[0][1]);
            for (let i = 1; i < pts.length; i += 1) {
              doc.lineTo(pts[i][0], pts[i][1]);
            }
          }
          doc.stroke();
          doc.restore();
        };

        // Hierarchical OpenStreetMap street & road network (matching SVG stroke ratios)
        traceRoadTier(CONAKRY_URBAN_STREETS, '#CBD5E1', 0.13, 0.45);
        traceRoadTier(CONAKRY_TERTIARY_ROADS, '#CBD5E1', 0.20, 0.52);
        traceRoadTier(CONAKRY_SECONDARY_ROADS, '#94A3B8', 0.26, 0.38);
        traceRoadTier(CONAKRY_PRIMARY_ROADS, '#94A3B8', 0.34, 0.44);
        traceRoadTier(CONAKRY_TRUNK_ROADS, '#64748B', 0.41, 0.34);

        // Real registered AOTUC transport lines L-01 to L-04 (lines ONLY — zero stop circles/icons)
        for (const line of CONAKRY_TRANSPORT_LINES) {
          traceRoadTier([line.coordinates], line.colorHex, 0.55, 0.32);
        }

        // Subtle OpenStreetMap attribution placed cleanly clear of foreground elements
        doc
          .save()
          .fillOpacity(0.28)
          .fontSize(1.7)
          .font('Helvetica')
          .fillColor('#94A3B8');
        if (cardSide === 'recto') {
          doc.text(CONAKRY_MAP_ATTRIBUTION, viewport.x + viewport.width * 0.655, viewport.y + viewport.height - 4.2, {
            width: 26,
            align: 'center',
            lineBreak: false,
          });
        } else {
          doc.text(CONAKRY_MAP_ATTRIBUTION, viewport.x + viewport.width - 36, viewport.y + viewport.height - 4.0, {
            width: 34,
            align: 'right',
            lineBreak: false,
          });
        }
        doc.restore();

        doc.restore();
      };

      // =======================================================================
      // RECTO (FRONT) — Faithful Reproduction of Provided Reference Badge Design
      // =======================================================================
      doc.rect(0, 0, 242.65, 153).fill('#FFFFFF');

      // Subtle Conakry Peninsula + Streets + Transport Lines Map in the lower card body (behind foreground info)
      drawConakryMapBackdrop({ x: 7, y: 63, width: 228.65, height: 84 }, 'recto');

      // 1. Inset Layered Faceted Geometric Top Header Banner (y = 6.5..64.5, h = 58pt)
      drawGeometricHeader(58);

      // Middle Official Title inside Colored Banner
      doc
        .fontSize(5.1)
        .font('Helvetica-Bold')
        .fillColor(isYellowCategory ? '#0B1E36' : '#FFFFFF')
        .text('CARTE PROFESSIONNEL TRANSPORT URBAIN', 66, 29.8, {
          align: 'center',
          width: 164,
          characterSpacing: 0.4,
          lineBreak: false,
        });

      // 2. Prominent Category Title inside Lower Right of Top Banner (starts cleanly past portrait x=72)
      const catTitleSize = activeBadgeTitle.length > 16 ? 8.8 : 10.2;
      const pillWidth = Math.min(156, Math.max(92, activeBadgeTitle.length * 7.6 + 16));
      const pillX = 231 - pillWidth;
      doc
        .save()
        .fillOpacity(isYellowCategory ? 0.94 : 0.3)
        .roundedRect(pillX, 42.5, pillWidth, 15.5, 2.5)
        .fill(isYellowCategory ? '#FEF08A' : '#0B1E36')
        .restore();
      doc
        .fontSize(catTitleSize)
        .font('Helvetica-Bold')
        .fillColor(categoryTitleTextColor)
        .text(activeBadgeTitle, pillX, 45.5, {
          align: 'center',
          width: pillWidth,
          characterSpacing: 0.6,
          lineBreak: false,
        });

      // 3. Overlapping Square Portrait Box on Left (straddles y = 64.5 banner edge: y = 30..80)
      const px = 14;
      const py = 30;
      const pSize = 49;
      doc
        .save()
        .fillOpacity(0.08)
        .roundedRect(px - 0.6, py + 0.8, pSize + 1.2, pSize + 1.2, 4.2)
        .fill('#0F172A')
        .restore();
      doc.roundedRect(px, py, pSize, pSize, 4).fillAndStroke('#E0F2FE', '#FFFFFF');
      doc.roundedRect(px, py, pSize, pSize, 4).strokeColor('#CBD5E1').lineWidth(0.5).stroke();

      let photoRendered = false;
      if (photoBuffer) {
        try {
          const imgInput =
            typeof photoBuffer === 'string' && photoBuffer.startsWith('data:')
              ? Buffer.from(photoBuffer.replace(/^data:[^;]+;base64,/, ''), 'base64')
              : Buffer.isBuffer(photoBuffer)
              ? photoBuffer
              : null;

          if (imgInput && imgInput.length > 24) {
            const openedImg = doc.openImage(imgInput);
            if (openedImg && openedImg.width > 0 && openedImg.height > 0) {
              const exifOrientation = detectJpegExifOrientation(imgInput);
              renderPdfSquarePortrait(doc, openedImg, exifOrientation, {
                x: px + 2,
                y: py + 2,
                size: pSize - 4,
                borderRadius: 2.8,
                framing: photoFraming,
              });
              doc
                .roundedRect(px + 1, py + 1, pSize - 2, pSize - 2, 3.5)
                .strokeColor('#FFFFFF')
                .lineWidth(2.4)
                .stroke();
              photoRendered = true;
            }
          }
        } catch (_) {}
      }

      if (!photoRendered) {
        doc
          .fontSize(4.6)
          .font('Helvetica-Bold')
          .fillColor('#64748B')
          .text('PORTRAIT', px, py + 22, { align: 'center', width: pSize });
      }

      // 4. Upper-Right Identity Block on White Body: Nom -> LARGE BOLD COMMUNE -> Groupe Syndicat
      const idX = 71;
      const idWidth = 162;

      doc
        .fontSize(4.6)
        .font('Helvetica-Bold')
        .fillColor(darkHex)
        .text('NOM :', idX, 70.6, { lineBreak: false });

      doc
        .fontSize(9.4)
        .font('Helvetica-Bold')
        .fillColor('#0F172A')
        .text(driverName.trim(), idX + 18, 67.6, {
          width: idWidth - 18,
          lineBreak: false,
          ellipsis: true,
        });

      doc
        .fontSize(4.6)
        .font('Helvetica-Bold')
        .fillColor(darkHex)
        .text('COMMUNE :', idX, 81.8, { lineBreak: false });

      const communeFontSize = displayCommune.length > 10 ? 10.2 : 11.4;
      doc
        .fontSize(communeFontSize)
        .font('Helvetica-Bold')
        .fillColor('#0B1E36')
        .text(displayCommune, idX + 30, 78.6, {
          width: idWidth - 30,
          lineBreak: false,
          ellipsis: true,
        });

      doc
        .fontSize(5.5)
        .font('Helvetica')
        .fillColor('#64748B')
        .text('Syndicat : ', idX, 92.2, { continued: true, lineBreak: false })
        .font('Helvetica-Bold')
        .fillColor('#0F172A')
        .text(displayUnion, {
          width: idWidth - 26,
          lineBreak: false,
          ellipsis: true,
        });

      // 5. Bottom-Left 2-Column Metadata Grid (ID No / Joined / D.O.B / Expire slot)
      const col1X = 14;
      const col2X = 95;
      const col1W = 78;
      const col2W = 84;
      const expDate = new Date(expiresAt).toLocaleDateString('fr-FR');

      // Row 1: N° AOTUC | Licence AOTUC
      doc.fontSize(4.2).font('Helvetica-Bold').fillColor(darkHex).text('N° AOTUC', col1X, 104);
      doc
        .fontSize(5.8)
        .font('Helvetica-Bold')
        .fillColor('#0F172A')
        .text(badgeNumber, col1X, 109.2, { width: col1W, lineBreak: false, ellipsis: true });

      doc.fontSize(4.2).font('Helvetica-Bold').fillColor(darkHex).text('LICENCE AOTUC', col2X, 104);
      doc
        .fontSize(5.5)
        .font('Helvetica-Bold')
        .fillColor('#0F172A')
        .text(displayAotucLicence, col2X, 109.2, { width: col2W, lineBreak: false, ellipsis: true });

      // Row 2: N° ATR | Permis & Cat.
      doc.fontSize(4.2).font('Helvetica-Bold').fillColor(darkHex).text('N° ATR', col1X, 118.5);
      doc
        .fontSize(5.6)
        .font('Helvetica-Bold')
        .fillColor('#0F172A')
        .text(displayAtr, col1X, 123.7, { width: col1W, lineBreak: false, ellipsis: true });

      doc.fontSize(4.2).font('Helvetica-Bold').fillColor(darkHex).text('PERMIS & CAT.', col2X, 118.5);
      doc
        .fontSize(5.5)
        .font('Helvetica-Bold')
        .fillColor('#0F172A')
        .text(`${licenseNumber} (${category})`, col2X, 123.7, {
          width: col2W,
          lineBreak: false,
          ellipsis: true,
        });

      // Row 3: Expire le | BADGE VALIDÉ pill
      doc.fontSize(4.2).font('Helvetica-Bold').fillColor(darkHex).text('EXPIRE LE', col1X, 133);
      doc.fontSize(5.6).font('Helvetica-Bold').fillColor('#0F172A').text(expDate, col1X, 138.2);

      doc.roundedRect(col2X, 135.5, 58, 9, 4).fillAndStroke('#DCFCE7', '#86EFAC');
      doc
        .fontSize(4.4)
        .font('Helvetica-Bold')
        .fillColor('#166534')
        .text('BADGE VALIDÉ', col2X, 138, { align: 'center', width: 58 });

      // 6. Bottom-Right Authority Visa + Scannable Ed25519 QR Code (replacing barcode)
      doc
        .fontSize(4.0)
        .font('Helvetica')
        .fillColor('#64748B')
        .text('Direction Générale', 182, 97, { align: 'center', width: 50, lineBreak: false });
      doc
        .fontSize(4.4)
        .font('Helvetica-Bold')
        .fillColor('#0F172A')
        .text('Visa AOTUC • Conakry', 180, 102, { align: 'center', width: 54, lineBreak: false });

      doc.roundedRect(188, 108.5, 40, 40, 2.5).fillAndStroke('#FFFFFF', '#CBD5E1');
      doc.image(qrBuffer, 190, 110.5, { width: 36, height: 36 });

      // =======================================================================
      // VERSO (BACK) — Matching White Card + Conakry Map + Faceted Geometric Header
      // =======================================================================
      doc.addPage();
      doc.rect(0, 0, 242.65, 153).fill('#FFFFFF');

      drawConakryMapBackdrop({ x: 7, y: 50, width: 228.65, height: 88 }, 'verso');

      drawGeometricHeader(43);

      doc
        .fontSize(4.5)
        .font('Helvetica-Bold')
        .fillColor(isYellowCategory ? '#0B1E36' : '#FFFFFF')
        .text('CARTE PROFESSIONNEL TRANSPORT URBAIN', 18, 25.2, {
          align: 'center',
          width: 206.65,
          characterSpacing: 0.4,
          lineBreak: false,
        });

      doc
        .save()
        .fillOpacity(isYellowCategory ? 0.94 : 0.35)
        .roundedRect(24, 33.5, 194.65, 12, 2.5)
        .fill(isYellowCategory ? '#FEF08A' : '#0B1E36')
        .restore();
      doc
        .fontSize(5.4)
        .font('Helvetica-Bold')
        .fillColor(categoryTitleTextColor)
        .text(`CONDITIONS D'EXERCICE • ${activeBadgeTitle}`, 24, 36.4, {
          align: 'center',
          width: 194.65,
        });

      // Regulatory Notices on clean white body
      doc
        .fontSize(4.8)
        .font('Helvetica')
        .fillColor('#1E293B')
        .text(
          '1. Carte professionnelle strictement personnelle, incessible et propriété de l\'AOTUC.',
          10,
          54,
          { width: 222 }
        );
      doc.text(
        '2. Présentation obligatoire à toute réquisition des contrôleurs AOTUC et de la Police Routière.',
        10,
        63,
        { width: 222 }
      );
      doc.text(
        '3. Le scan du QR code Ed25519 certifie l\'identité, la commune, le syndicat et la validité en temps réel.',
        10,
        72,
        { width: 222 }
      );

      // Summary card box with category left stripe
      doc.roundedRect(10, 86, 222.65, 46, 3).fillAndStroke('#F8FAFC', '#E2E8F0');
      doc.rect(10, 86, 3.2, 46).fill(activeColorHex);

      doc
        .fontSize(5.3)
        .font('Helvetica-Bold')
        .fillColor('#0F172A')
        .text(`TITULAIRE : ${driverName}`, 18, 92, { width: 135, lineBreak: false, ellipsis: true });
      doc
        .fontSize(5.3)
        .font('Helvetica-Bold')
        .fillColor(darkHex)
        .text(badgeNumber, 155, 92, { align: 'right', width: 72, lineBreak: false });

      doc
        .fontSize(4.9)
        .font('Helvetica')
        .fillColor('#334155')
        .text(`Commune : ${displayCommune}   •   Syndicat : ${displayUnion}`, 18, 103, {
          width: 208,
          lineBreak: false,
          ellipsis: true,
        });

      doc
        .fontSize(4.8)
        .font('Helvetica')
        .fillColor('#475569')
        .text(`N° ATR : ${displayAtr}   •   Licence AOTUC : ${displayAotucLicence}`, 18, 113, {
          width: 208,
          lineBreak: false,
          ellipsis: true,
        });

      doc
        .fontSize(4.3)
        .font('Helvetica-Oblique')
        .fillColor('#64748B')
        .text('[Signature Cryptographique Certifiée RFC 8032 Ed25519 — AOTUC Guinée]', 18, 123, {
          width: 208,
        });

      // Clean category accent divider & bottom info row
      doc.rect(7, 138.5, 228.65, 1.8).fill(activeColorHex);
      doc
        .fontSize(4.5)
        .font('Helvetica-Bold')
        .fillColor('#475569')
        .text('Urgence Contrôle : 117 • Conakry', 10, 143.5, { lineBreak: false });
      doc
        .fontSize(4.5)
        .font('Helvetica-Bold')
        .fillColor(darkHex)
        .text('Certifié Ed25519 • aotuc.gov.gn/verify', 110, 143.5, {
          align: 'right',
          width: 122.65,
          lineBreak: false,
        });

      doc.end();
    });
  }

  /**
   * Generates a printable Windshield Transport Licence Sticker PDF (100mm x 100mm).
   */
  static async generateLicenceStickerPdf({
    licenceNumber = 'LIC-2026-00188',
    plateNumber = 'RC-9844-AB',
    lineCode = 'L-01 KALOUM — MATOTO',
    vehicleType = 'MINIBUS_URBAIN',
    expiresAt = new Date('2026-12-31'),
    qrPayload = 'AOTUC1.ed25519_2026_01.lic-001.LICENCE.VEH_RC9844AB',
  }) {
    const qrBuffer = await QRCode.toBuffer(qrPayload, {
      errorCorrectionLevel: 'M',
      margin: 1,
      width: 150,
      color: { dark: '#000000', light: '#FFFFFF' },
    });

    return new Promise((resolve, reject) => {
      // 100mm x 100mm = 283.46pt x 283.46pt
      const doc = new PDFDocument({
        size: [283.46, 283.46],
        margins: { top: 8, bottom: 8, left: 8, right: 8 },
        info: {
          Title: `AOTUC-Licence-${licenceNumber}`,
          Author: 'AOTUC Guinée',
        },
      });

      const buffers = [];
      doc.on('data', buffers.push.bind(buffers));
      doc.on('end', () => resolve(Buffer.concat(buffers)));
      doc.on('error', reject);

      // Outer border (Adhesive cut line)
      doc.rect(4, 4, 275.46, 275.46).strokeColor('#0B1E36').lineWidth(2).stroke();

      // Top Header (Left: République de Guinée | Right: AOTUC — No Vertical Divider)
      doc.rect(6, 6, 271.46, 34).fill('#0B1E36');

      if (fs.existsSync(GUINEA_LOGO_PATH)) {
        try {
          doc.image(GUINEA_LOGO_PATH, 10, 11, { fit: [23, 23] });
        } catch (_) {}
      }

      doc.fontSize(5.8).font('Helvetica-Bold').fillColor('#FFFFFF')
        .text('RÉPUBLIQUE DE GUINÉE', 36, 12, { lineBreak: false });
      doc.fontSize(4.7).font('Helvetica-Bold').fillColor('#E2E8F0')
        .text('MINISTÈRE DES TRANSPORTS', 36, 19.5, { lineBreak: false });
      doc.fontSize(4.0).font('Helvetica-Bold').fillColor('#FCD116')
        .text('Travail — Justice — Solidarité', 36, 26.5, { lineBreak: false });

      doc.circle(155, 23, 9.5).fill('#FFFFFF');
      if (fs.existsSync(OFFICIAL_LOGO_PATH)) {
        try {
          doc.image(OFFICIAL_LOGO_PATH, 147, 15, { fit: [16, 16] });
        } catch (_) {}
      }

      doc.fontSize(5.8).font('Helvetica-Bold').fillColor('#FCD116')
        .text('AOTUC-TRANSPORT', 168, 12, { lineBreak: false });
      doc.fontSize(4.3).font('Helvetica').fillColor('#E2E8F0')
        .text('Autorité Organisatrice des Transports', 168, 19.5, { lineBreak: false });
      doc.fontSize(4.3).font('Helvetica').fillColor('#E2E8F0')
        .text('Urbains de Conakry', 168, 25.8, { lineBreak: false });

      // Route Code Badge
      doc.rect(20, 48, 80, 36).fill('#CE1126');
      doc.fontSize(6).font('Helvetica-Bold').fillColor('#FFFFFF').text('LIGNE AFFECTÉE', 20, 52, { align: 'center', width: 80 });
      doc.fontSize(16).font('Helvetica-Bold').fillColor('#FFFFFF').text(lineCode || 'TOUS AXES', 20, 62, { align: 'center', width: 80 });

      // Plate & Details
      doc.fontSize(6).font('Helvetica-Bold').fillColor('#64748B').text('IMMATRICULATION', 110, 48);
      doc.fontSize(14).font('Helvetica-Bold').fillColor('#0F172A').text(plateNumber, 110, 56);
      doc.fontSize(6).font('Helvetica').fillColor('#64748B').text(`Type : ${vehicleType}`, 110, 74);

      // Central High-Contrast QR Code
      doc.image(qrBuffer, 66, 92, { width: 150, height: 150 });

      // Footer: Licence Number & Expiry
      doc.fontSize(6).font('Helvetica-Bold').fillColor('#64748B')
        .text('N° DE LICENCE : ' + licenceNumber, 8, 248, { align: 'center', width: 267.46 });

      const expDate = new Date(expiresAt).toLocaleDateString('fr-FR');
      doc.fontSize(8).font('Helvetica-Bold').fillColor('#009460')
        .text('EXPIRATION : ' + expDate, 8, 258, { align: 'center', width: 267.46 });

      doc.end();
    });
  }

  /**
   * Generates a printable Secure Transport Ticket PDF (Thermal Ticket 74mm x 140mm = 210pt x 396pt).
   * Complies with Section 5 product requirements.
   */
  static async generateTicketPdf({
    ticketNumber,
    routeName = 'L-01 KALOUM — MATOTO',
    departure = 'Gare Centrale de Kaloum',
    destination = 'Rond-Point de Matoto',
    fareGnf = 2000,
    paymentMethod = 'ORANGE_MONEY',
    paymentRef = 'OM-GN-2026-9841',
    buyerName = 'Passager Urbain',
    operatorName = 'Guichet Kaloum Express',
    issuedAt = new Date(),
    status = 'PAYÉ & VALIDE',
    qrPayload,
  }) {
    // Generate QR code for ticket
    const qrBuffer = await QRCode.toBuffer(qrPayload || `AOTUC-TICKET-${ticketNumber}`, {
      errorCorrectionLevel: 'M',
      margin: 1,
      width: 120,
      color: { dark: '#000000', light: '#FFFFFF' },
    });

    return new Promise((resolve, reject) => {
      // 74mm x 140mm = 210pt x 396pt
      const doc = new PDFDocument({
        size: [210, 396],
        margins: { top: 0, bottom: 0, left: 0, right: 0 },
        info: {
          Title: `AOTUC-Billet-${ticketNumber}`,
          Author: 'AOTUC Guinée',
        },
      });

      const buffers = [];
      doc.on('data', buffers.push.bind(buffers));
      doc.on('end', () => resolve(Buffer.concat(buffers)));
      doc.on('error', reject);

      // 1. National Tricolor Top Stripe
      doc.rect(0, 0, 70, 4).fill('#CE1126');
      doc.rect(70, 0, 70, 4).fill('#FCD116');
      doc.rect(140, 0, 70, 4).fill('#009460');

      // 2. Header (Left: République de Guinée | Right: AOTUC — No Vertical Divider)
      if (fs.existsSync(GUINEA_LOGO_PATH)) {
        try {
          doc.image(GUINEA_LOGO_PATH, 8, 7, { fit: [16, 16] });
        } catch (_) {}
      }

      doc.fontSize(4.6).font('Helvetica-Bold').fillColor('#0B1E36')
        .text('RÉPUBLIQUE DE GUINÉE', 26, 8, { lineBreak: false });
      doc.fontSize(3.8).font('Helvetica-Bold').fillColor('#334155')
        .text('MINISTÈRE DES TRANSPORTS', 26, 14, { lineBreak: false });
      doc.fontSize(3.4).font('Helvetica-Bold').fillColor('#64748B')
        .text('Travail — Justice — Solidarité', 26, 19.5, { lineBreak: false });

      if (fs.existsSync(OFFICIAL_LOGO_PATH)) {
        try {
          doc.image(OFFICIAL_LOGO_PATH, 111, 8, { fit: [13, 13] });
        } catch (_) {}
      }

      doc.fontSize(4.6).font('Helvetica-Bold').fillColor('#CE1126')
        .text('AOTUC-TRANSPORT', 126, 8, { lineBreak: false });
      doc.fontSize(3.6).font('Helvetica').fillColor('#334155')
        .text('Autorité Organisatrice des Transports', 126, 14, { lineBreak: false });
      doc.fontSize(3.6).font('Helvetica').fillColor('#334155')
        .text('Urbains de Conakry', 126, 19, { lineBreak: false });

      // Dividing Line
      doc.moveTo(10, 29).lineTo(200, 29).strokeColor('#E2E8F0').lineWidth(0.5).stroke();

      // Ticket Number & Status Pill
      doc.rect(10, 33, 190, 22).fill('#F8FAFC');
      doc.fontSize(5).font('Helvetica-Bold').fillColor('#64748B').text('NUMÉRO DE TITRE', 15, 36);
      doc.fontSize(8.5).font('Helvetica-Bold').fillColor('#0F172A').text(ticketNumber, 15, 43);

      doc.rect(130, 36, 65, 15).fill('#DCFCE7');
      doc.fontSize(5.5).font('Helvetica-Bold').fillColor('#166534')
        .text(status, 130, 41, { align: 'center', width: 65 });

      // Route Details
      doc.fontSize(5).font('Helvetica-Bold').fillColor('#64748B').text('LIGNE RÉGLEMENTÉE', 10, 62);
      doc.fontSize(7.5).font('Helvetica-Bold').fillColor('#2563EB').text(routeName, 10, 68);

      doc.fontSize(5).font('Helvetica-Bold').fillColor('#64748B').text('ORIGINE -> DESTINATION', 10, 80);
      doc.fontSize(6.5).font('Helvetica').fillColor('#0F172A').text(`${departure}  ->  ${destination}`, 10, 86);

      // Financial Details Table
      doc.rect(10, 98, 190, 38).fill('#F1F5F9');
      doc.fontSize(5.5).font('Helvetica-Bold').fillColor('#64748B').text('TARIF RÉGLEMENTAIRE (GNF)', 15, 103);
      doc.fontSize(14).font('Helvetica-Bold').fillColor('#009460').text(`${String(fareGnf).replace(/\B(?=(\d{3})+(?!\d))/g, ' ')} GNF`, 15, 111);

      doc.fontSize(5).font('Helvetica').fillColor('#475569')
        .text(`Mode : ${paymentMethod} | Réf : ${paymentRef}`, 15, 127);

      // Timestamp & Beneficiary
      const dateStr = new Date(issuedAt).toLocaleString('fr-FR');
      doc.fontSize(5).font('Helvetica').fillColor('#64748B')
        .text(`Date & Heure : ${dateStr}`, 10, 142);
      doc.fontSize(5).font('Helvetica').fillColor('#64748B')
        .text(`Bénéficiaire : ${buyerName} | Émetteur : ${operatorName}`, 10, 150);

      // Central Scannable QR Code
      doc.image(qrBuffer, 45, 165, { width: 120, height: 120 });
      doc.fontSize(5).font('Helvetica').fillColor('#64748B')
        .text('Contrôle de validité par scan QR cryptographique Ed25519', 10, 290, { align: 'center', width: 190 });

      // Watermark Text / Security Notice
      doc.rect(10, 305, 190, 48).strokeColor('#CBD5E1').lineWidth(0.5).stroke();
      doc.fontSize(5.5).font('Helvetica-Bold').fillColor('#0B1E36')
        .text('AVIS DE SÉCURITÉ & CONDITIONS DE VOYAGE', 10, 310, { align: 'center', width: 190 });
      doc.fontSize(4.5).font('Helvetica').fillColor('#475569')
        .text('1. Valable pour 1 trajet direct sur le réseau AOTUC de Conakry.', 15, 318, { width: 180 });
      doc.fontSize(4.5).font('Helvetica')
        .text('2. Ce billet doit être conservé jusqu à la descente du véhicule.', 15, 326, { width: 180 });
      doc.fontSize(4.5).font('Helvetica')
        .text('3. Toute falsification ou réutilisation frauduleuse est passible des peines prévues par le Code Pénal.', 15, 334, { width: 180 });

      // Footer Bar
      doc.rect(0, 386, 210, 10).fill('#0B1E36');
      doc.fontSize(4.2).font('Helvetica-Bold').fillColor('#FFFFFF')
        .text('AUTORITÉ ORGANISATRICE DES TRANSPORTS URBAINS DE CONAKRY — AOTUC', 0, 389, {
          align: 'center',
          width: 210,
          lineBreak: false,
        });

      doc.end();
    });
  }
}

export default PdfBadgeService;
