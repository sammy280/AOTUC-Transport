import PDFDocument from 'pdfkit';
import QRCode from 'qrcode';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import { AOTUC_BRANDING } from '../config/branding.js';
import { resolveDriverTransportSector } from '../config/sectorColors.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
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
    sectorCode = null,
    sectorLabel = null,
    sectorBadgeTitle = null,
    sectorColorHex = null,
    sectorTextColorHex = null,
    expiresAt = new Date('2028-02-15'),
    qrPayload = 'AOTUC1.ed25519_2026_01.bdg-001.BADGE.DRIVER_Bah',
    photoBuffer = null,
  }) {
    const resolvedSector = resolveDriverTransportSector({
      transportSector: sectorCode || sectorBadgeTitle || sectorLabel,
      licenseCategory: category,
    });

    const activeColorHex = sectorColorHex || resolvedSector.colorHex;
    const activeTextColorHex = sectorTextColorHex || resolvedSector.textColorHex;
    const activeBadgeTitle = sectorBadgeTitle || resolvedSector.badgeTitle;
    const activeSectorLabel = sectorLabel || resolvedSector.label;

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
        margins: { top: 4, bottom: 4, left: 6, right: 6 },
        info: {
          Title: `AOTUC-Badge-${badgeNumber}`,
          Author: 'AOTUC Guinee',
          Subject: `Secteur: ${resolvedSector.code} (${activeColorHex})`,
          Keywords: `AOTUC ${badgeNumber} ${resolvedSector.code} ${activeColorHex}`,
        },
      });

      const buffers = [];
      doc.on('data', buffers.push.bind(buffers));
      doc.on('end', () => resolve(Buffer.concat(buffers)));
      doc.on('error', reject);

      // --- RECTO (FRONT) — Executive Dark Slate-Navy with Official Sector Color Banner ---
      doc.rect(0, 0, 242.65, 153).fill('#0B1E36');

      // 1. Guinea Flag Tricolor Top Stripe
      doc.rect(0, 0, 80.88, 3.5).fill('#CE1126');
      doc.rect(80.88, 0, 80.88, 3.5).fill('#FCD116');
      doc.rect(161.76, 0, 80.89, 3.5).fill('#009460');

      // 2. Header with Official Logos
      if (fs.existsSync(OFFICIAL_LOGO_PATH)) {
        try {
          doc.image(OFFICIAL_LOGO_PATH, 8, 5, { width: 14, height: 14 });
          doc.image(OFFICIAL_LOGO_PATH, 220.65, 5, { width: 14, height: 14 });
        } catch (_) {}
      }

      doc
        .fontSize(4.8)
        .font('Helvetica-Bold')
        .fillColor('#CBD5E1')
        .text('RÉPUBLIQUE DE GUINÉE • MINISTÈRE DES TRANSPORTS', 24, 6, {
          align: 'center',
          width: 194.65,
        });
      doc
        .fontSize(6)
        .font('Helvetica-Bold')
        .fillColor('#FCD116')
        .text('AOTUC — CARTE PROFESSIONNELLE DE CONDUCTEUR', 24, 12.5, {
          align: 'center',
          width: 194.65,
        });

      // 3. Priority GRAND Transport Sector Banner (Approved Sector Color)
      doc
        .roundedRect(8, 21.5, 226.65, 16.5, 3)
        .fillAndStroke(activeColorHex, '#FFFFFF');

      const titleFontSize = activeBadgeTitle.length > 18 ? 8.2 : 9.8;
      const titleY = activeBadgeTitle.length > 18 ? 25.5 : 24.8;
      doc
        .fontSize(titleFontSize)
        .font('Helvetica-Bold')
        .fillColor(activeTextColorHex)
        .text(activeBadgeTitle, 8, titleY, {
          align: 'center',
          width: 226.65,
          characterSpacing: 0.6,
        });

      // 4. Photo Box (Left) — Framed in Approved Sector Color
      doc.rect(8, 42, 52, 64).fillAndStroke('#1E293B', activeColorHex);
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
              doc.save();
              doc.rect(8, 42, 52, 64).clip();
              doc.image(openedImg, 8, 42, {
                cover: [52, 64],
                align: 'center',
                valign: 'center',
              });
              doc.restore();
              doc.rect(8, 42, 52, 64).strokeColor(activeColorHex).lineWidth(1.5).stroke();
              photoRendered = true;
            }
          }
        } catch (_) {
          // Fallback to placeholder text if image buffer cannot be decoded
        }
      }

      if (!photoRendered) {
        doc
          .fontSize(5)
          .font('Helvetica-Bold')
          .fillColor('#94A3B8')
          .text('AUCUNE\nPHOTO', 8, 68, { align: 'center', width: 52 });
      }

      // Commune Pill under Photo
      doc.roundedRect(8, 109, 52, 11, 2).fill('#1E293B');
      doc
        .fontSize(4.8)
        .font('Helvetica-Bold')
        .fillColor('#F8FAFC')
        .text(String(commune || 'CONAKRY').toUpperCase(), 8, 112.5, {
          align: 'center',
          width: 52,
        });

      // 5. Chauffeur Details (Center Column)
      const leftCol = 65;
      const centerWidth = 103;

      doc
        .fontSize(4.5)
        .font('Helvetica-Bold')
        .fillColor('#94A3B8')
        .text('NOM & PRÉNOM DU CONDUCTEUR', leftCol, 42);
      doc
        .fontSize(7.4)
        .font('Helvetica-Bold')
        .fillColor('#FFFFFF')
        .text(driverName.toUpperCase(), leftCol, 48, {
          width: centerWidth,
          lineBreak: false,
          ellipsis: true,
        });

      doc
        .fontSize(4.5)
        .font('Helvetica-Bold')
        .fillColor('#94A3B8')
        .text('N° DE BADGE OFFICIEL', leftCol, 59.5);
      doc
        .fontSize(7.5)
        .font('Helvetica-Bold')
        .fillColor('#FCD116')
        .text(badgeNumber, leftCol, 65.5);

      doc
        .fontSize(4.5)
        .font('Helvetica-Bold')
        .fillColor('#94A3B8')
        .text('PERMIS DE CONDUIRE & CATÉGORIE', leftCol, 76.5);
      doc
        .fontSize(5.8)
        .font('Helvetica-Bold')
        .fillColor('#F8FAFC')
        .text(`N° ${licenseNumber} • Cat. ${category}`, leftCol, 82.5, {
          width: centerWidth,
          lineBreak: false,
          ellipsis: true,
        });

      doc
        .fontSize(4.5)
        .font('Helvetica-Bold')
        .fillColor('#94A3B8')
        .text('SECTEUR OFFICIEL', leftCol, 92.5);
      doc
        .fontSize(5.8)
        .font('Helvetica-Bold')
        .fillColor('#E2E8F0')
        .text(activeSectorLabel.toUpperCase(), leftCol, 98.5, {
          width: centerWidth,
          lineBreak: false,
          ellipsis: true,
        });

      const expDate = new Date(expiresAt).toLocaleDateString('fr-FR');
      doc
        .fontSize(5.5)
        .font('Helvetica-Bold')
        .fillColor('#34D399')
        .text(`VALIDE JUSQU'AU : ${expDate}`, leftCol, 110);

      // 6. Scannable Ed25519 QR Code (Right Column)
      doc
        .roundedRect(172.5, 41.5, 62, 62, 3)
        .fillAndStroke('#FFFFFF', activeColorHex);
      doc.image(qrBuffer, 174.5, 43.5, { width: 58, height: 58 });
      doc
        .fontSize(4.3)
        .font('Helvetica-Bold')
        .fillColor('#FCD116')
        .text('SCAN CONTRÔLE QR', 172.5, 106, { align: 'center', width: 62 });
      doc
        .fontSize(3.8)
        .font('Helvetica')
        .fillColor('#CBD5E1')
        .text('Vérification Ed25519', 172.5, 112, { align: 'center', width: 62 });

      // 7. Bottom Sector Color Bar & Security Footer
      doc.rect(0, 139, 242.65, 3).fill(activeColorHex);
      doc.rect(0, 142, 242.65, 11).fill('#061121');
      doc
        .fontSize(4.3)
        .font('Helvetica-Bold')
        .fillColor('#FFFFFF')
        .text(
          `AOTUC • SECTEUR ${activeBadgeTitle} (${activeColorHex}) • CERTIFIÉ RFC 8032 Ed25519`,
          0,
          145,
          { align: 'center', width: 242.65 }
        );

      // --- VERSO (BACK) ---
      doc.addPage();
      doc.rect(0, 0, 242.65, 153).fill('#0B1E36');
      doc.rect(0, 0, 242.65, 5).fill(activeColorHex);

      doc
        .fontSize(6)
        .font('Helvetica-Bold')
        .fillColor('#FCD116')
        .text('CONDITIONS D UTILISATION & CONTRÔLE RÉGLEMENTAIRE', 8, 11, {
          align: 'center',
          width: 226.65,
        });

      doc.roundedRect(12, 21, 218.65, 13, 2).fill(activeColorHex);
      doc
        .fontSize(6.5)
        .font('Helvetica-Bold')
        .fillColor(activeTextColorHex)
        .text(`SECTEUR AUTORISÉ : ${activeBadgeTitle}`, 12, 24.5, {
          align: 'center',
          width: 218.65,
        });

      doc
        .fontSize(4.8)
        .font('Helvetica')
        .fillColor('#E2E8F0')
        .text(
          '1. Cette carte professionnelle est strictement personnelle, incessible et demeure la propriété de l AOTUC.',
          12,
          39,
          { width: 218 }
        );
      doc.text(
        '2. Le conducteur doit la présenter à toute réquisition des agents de contrôle AOTUC et de la Police Routière.',
        12,
        50,
        { width: 218 }
      );
      doc.text(
        '3. La couleur et la mention du secteur identifient la catégorie officielle de transport autorisée.',
        12,
        61,
        { width: 218 }
      );
      doc.text(
        '4. Le scan du QR code Ed25519 permet de contrôler en temps réel la validité, la révocation ou la suspension.',
        12,
        72,
        { width: 218 }
      );

      // Verification seal box
      doc.roundedRect(12, 88, 218.65, 48, 3).strokeColor(activeColorHex).lineWidth(0.8).stroke();
      doc
        .fontSize(5.5)
        .font('Helvetica-Bold')
        .fillColor('#FFFFFF')
        .text('AUTORITÉ ÉMETTRICE — DIRECTION GÉNÉRALE DE L AOTUC', 12, 94, {
          align: 'center',
          width: 218.65,
        });
      doc
        .fontSize(4.8)
        .font('Helvetica')
        .fillColor('#CBD5E1')
        .text(`N° Badge : ${badgeNumber} • Titulaire : ${driverName}`, 12, 104, {
          align: 'center',
          width: 218.65,
        });
      doc
        .fontSize(4.5)
        .font('Helvetica-Oblique')
        .fillColor('#FCD116')
        .text(
          '[Signature Cryptographique Certifiée Ed25519 & Sceau Officiel République de Guinée]',
          12,
          120,
          { align: 'center', width: 218.65 }
        );

      doc.rect(0, 145, 242.65, 8).fill(activeColorHex);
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

      // Top Header
      doc.rect(6, 6, 271.46, 32).fill('#0B1E36');

      if (fs.existsSync(OFFICIAL_LOGO_PATH)) {
        try {
          doc.image(OFFICIAL_LOGO_PATH, 10, 8, { width: 26, height: 26 });
        } catch (_) {}
      }

      doc.fontSize(8).font('Helvetica-Bold').fillColor('#FFFFFF')
        .text('RÉPUBLIQUE DE GUINÉE • MINISTÈRE DES TRANSPORTS', 6, 12, { align: 'center', width: 271.46 });
      doc.fontSize(9.5).font('Helvetica-Bold').fillColor('#FCD116')
        .text('AOTUC — LICENCE D EXPLOITATION URBAINE', 6, 23, { align: 'center', width: 271.46 });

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
        margins: { top: 8, bottom: 8, left: 10, right: 10 },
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

      // 2. Header
      if (fs.existsSync(OFFICIAL_LOGO_PATH)) {
        try {
          doc.image(OFFICIAL_LOGO_PATH, 10, 8, { width: 18, height: 18 });
        } catch (_) {}
      }

      doc.fontSize(5.5).font('Helvetica-Bold').fillColor('#0B1E36')
        .text('RÉPUBLIQUE DE GUINÉE • MINISTÈRE DES TRANSPORTS', 10, 10, { align: 'center', width: 190 });
      doc.fontSize(7).font('Helvetica-Bold').fillColor('#CE1126')
        .text('AOTUC — TITRE DE TRANSPORT URBAIN', 10, 18, { align: 'center', width: 190 });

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

      doc.fontSize(5).font('Helvetica-Bold').fillColor('#64748B').text('ORIGINE → DESTINATION', 10, 80);
      doc.fontSize(6.5).font('Helvetica').fillColor('#0F172A').text(`${departure}  ➔  ${destination}`, 10, 86);

      // Financial Details Table
      doc.rect(10, 98, 190, 38).fill('#F1F5F9');
      doc.fontSize(5.5).font('Helvetica-Bold').fillColor('#64748B').text('TARIF RÉGLEMENTAIRE (GNF)', 15, 103);
      doc.fontSize(14).font('Helvetica-Bold').fillColor('#009460').text(`${fareGnf.toLocaleString()} GNF`, 15, 111);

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
        .text('AUTORITÉ ORGANISATRICE DES TRANSPORTS URBAINS DE CONAKRY — AOTUC', 0, 389, { align: 'center', width: 210 });

      doc.end();
    });
  }
}

export default PdfBadgeService;
