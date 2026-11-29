import PDFDocument from 'pdfkit';
import QRCode from 'qrcode';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import { AOTUC_BRANDING } from '../config/branding.js';
import { resolveDriverTransportSector } from '../config/sectorColors.js';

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
        margins: { top: 0, bottom: 0, left: 0, right: 0 },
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

      // =======================================================================
      // RECTO (FRONT) — Official Government Chauffeur Authorization Badge
      // Matches <ChauffeurBadgeCard side="recto" />
      // =======================================================================
      doc.rect(0, 0, 242.65, 153).fill('#F8FAFC');

      // 1. Guinea Flag Tricolor Top Bar (y = 0..3.5)
      doc.rect(0, 0, 80.88, 3.5).fill('#CE1126');
      doc.rect(80.88, 0, 80.88, 3.5).fill('#FCD116');
      doc.rect(161.76, 0, 80.89, 3.5).fill('#009460');

      // 2. Official Government Header Band (y = 3.5..27) with Side-by-Side Logos
      doc.rect(0, 3.5, 242.65, 23.5).fill('#0B1E36');

      // Primary Logo: République de Guinée Coat of Arms (Slightly larger: 18pt x 18pt, fit/contain)
      if (fs.existsSync(GUINEA_LOGO_PATH)) {
        try {
          doc.image(GUINEA_LOGO_PATH, 7, 6.2, {
            fit: [18, 18],
            align: 'center',
            valign: 'center',
          });
        } catch (_) {}
      }

      // Subtle vertical divider between logos
      doc
        .moveTo(28, 7.5)
        .lineTo(28, 23)
        .strokeColor('#475569')
        .lineWidth(0.6)
        .stroke();

      // Secondary Logo: AOTUC Logo (14pt x 14pt inside 16pt white disc, fit/contain)
      doc.circle(39, 15.2, 8).fill('#FFFFFF');
      if (fs.existsSync(OFFICIAL_LOGO_PATH)) {
        try {
          doc.image(OFFICIAL_LOGO_PATH, 32, 8.2, {
            fit: [14, 14],
            align: 'center',
            valign: 'center',
          });
        } catch (_) {}
      }

      // Full Institutional Header Text
      doc
        .fontSize(5.1)
        .font('Helvetica-Bold')
        .fillColor('#FFFFFF')
        .text('RÉPUBLIQUE DE GUINÉE • MINISTÈRE DES TRANSPORTS', 50, 6.2, {
          width: 186,
          lineBreak: false,
        });
      doc
        .fontSize(4.2)
        .font('Helvetica')
        .fillColor('#CBD5E1')
        .text('Autorité Organisatrice des Transports Urbains de Conakry (AOTUC)', 50, 12.6, {
          width: 186,
          lineBreak: false,
        });
      doc
        .fontSize(5.8)
        .font('Helvetica-Bold')
        .fillColor('#FCD116')
        .text('CARTE PROFESSIONNELLE DE CONDUCTEUR', 50, 18.2, {
          width: 186,
          lineBreak: false,
        });

      // 3. Full-Width Prominent Transport Sector Banner (y = 27..42.5)
      doc.rect(0, 27, 242.65, 15.5).fill(activeColorHex);

      const titleFontSize = activeBadgeTitle.length > 18 ? 8.2 : 9.6;
      const titleY = activeBadgeTitle.length > 18 ? 31.2 : 30.5;
      doc
        .fontSize(titleFontSize)
        .font('Helvetica-Bold')
        .fillColor(activeTextColorHex)
        .text(activeBadgeTitle, 0, titleY, {
          align: 'center',
          width: 242.65,
          characterSpacing: 0.7,
        });

      // 4. Balanced 3-Column Identity Body (y = 42.5..139, Pearl-White #F8FAFC)
      // Left: Driver Portrait Box (x = 8, y = 47.5, width = 52, height = 66)
      doc.rect(8, 47.5, 52, 66).fillAndStroke('#E2E8F0', activeColorHex);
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
              doc.rect(8, 47.5, 52, 66).clip();
              doc.image(openedImg, 8, 47.5, {
                cover: [52, 66],
                align: 'center',
                valign: 'center',
              });
              doc.restore();
              doc.rect(8, 47.5, 52, 66).strokeColor(activeColorHex).lineWidth(1.5).stroke();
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
          .fillColor('#64748B')
          .text('AUCUNE\nPHOTO', 8, 74, { align: 'center', width: 52 });
      }

      // Center: Chauffeur Identity Details (x = 66, width = 102)
      const leftCol = 66;
      const centerWidth = 102;

      doc
        .fontSize(4.4)
        .font('Helvetica-Bold')
        .fillColor('#64748B')
        .text('NOM & PRÉNOM DU CHAUFFEUR', leftCol, 47.5);
      doc
        .fontSize(7.6)
        .font('Helvetica-Bold')
        .fillColor('#0B1E36')
        .text(driverName.toUpperCase(), leftCol, 53.2, {
          width: centerWidth,
          lineBreak: false,
          ellipsis: true,
        });

      doc
        .fontSize(4.4)
        .font('Helvetica-Bold')
        .fillColor('#64748B')
        .text('N° OFFICIEL DU BADGE', leftCol, 64.5);
      doc.roundedRect(leftCol, 70, 74, 10, 2).fill('#E2E8F0');
      doc
        .fontSize(7.2)
        .font('Helvetica-Bold')
        .fillColor('#0B1E36')
        .text(badgeNumber, leftCol + 4, 71.8);

      doc
        .fontSize(4.4)
        .font('Helvetica-Bold')
        .fillColor('#64748B')
        .text('PERMIS DE CONDUIRE & CATÉGORIE', leftCol, 83);
      doc
        .fontSize(6)
        .font('Helvetica-Bold')
        .fillColor('#0F172A')
        .text(`N° ${licenseNumber} (Cat. ${category})`, leftCol, 88.8, {
          width: centerWidth,
          lineBreak: false,
          ellipsis: true,
        });

      doc
        .fontSize(4.4)
        .font('Helvetica-Bold')
        .fillColor('#64748B')
        .text('COMMUNE & CATÉGORIE DE TRANSPORT', leftCol, 99);
      doc
        .fontSize(5.8)
        .font('Helvetica-Bold')
        .fillColor('#0B1E36')
        .text(`${commune} • ${activeSectorLabel}`, leftCol, 104.8, {
          width: centerWidth,
          lineBreak: false,
          ellipsis: true,
        });

      // Right: Scannable Ed25519 QR Code & Validation Status Pill (x = 173.5)
      doc
        .roundedRect(173.5, 47.5, 60, 60, 3)
        .fillAndStroke('#FFFFFF', '#CBD5E1');
      doc.image(qrBuffer, 176, 50, { width: 55, height: 55 });

      doc
        .roundedRect(173.5, 110, 60, 9.5, 4)
        .fillAndStroke('#DCFCE7', '#86EFAC');
      doc
        .fontSize(4.6)
        .font('Helvetica-Bold')
        .fillColor('#166534')
        .text('BADGE VALIDÉ', 173.5, 112.8, { align: 'center', width: 60 });

      // 5. Bottom Official Navy Security Footer (y = 139..153)
      const expDate = new Date(expiresAt).toLocaleDateString('fr-FR');
      doc.rect(0, 139, 242.65, 2.5).fill(activeColorHex);
      doc.rect(0, 141.5, 242.65, 11.5).fill('#0B1E36');
      doc
        .fontSize(4.8)
        .font('Helvetica-Bold')
        .fillColor('#FFFFFF')
        .text(`Validité / Expire le : ${expDate}`, 8, 144.8, { lineBreak: false });
      doc
        .fontSize(4.6)
        .font('Helvetica-Bold')
        .fillColor('#FCD116')
        .text('CERTIFIÉ RFC 8032 Ed25519 • AOTUC CONAKRY', 110, 144.8, {
          align: 'right',
          width: 124.65,
          lineBreak: false,
        });

      // =======================================================================
      // VERSO (BACK) — Matches <ChauffeurBadgeCard side="verso" />
      // =======================================================================
      doc.addPage();
      doc.rect(0, 0, 242.65, 153).fill('#F8FAFC');

      // 1. Top Guinea Tricolor Bar
      doc.rect(0, 0, 80.88, 3.5).fill('#CE1126');
      doc.rect(80.88, 0, 80.88, 3.5).fill('#FCD116');
      doc.rect(161.76, 0, 80.89, 3.5).fill('#009460');

      // 2. Navy Header with Side-by-Side Logos
      doc.rect(0, 3.5, 242.65, 20.5).fill('#0B1E36');
      if (fs.existsSync(GUINEA_LOGO_PATH)) {
        try {
          doc.image(GUINEA_LOGO_PATH, 7, 6, {
            fit: [15, 15],
            align: 'center',
            valign: 'center',
          });
        } catch (_) {}
      }
      doc.moveTo(25, 7).lineTo(25, 20.5).strokeColor('#475569').lineWidth(0.5).stroke();
      doc.circle(34.5, 13.7, 6.8).fill('#FFFFFF');
      if (fs.existsSync(OFFICIAL_LOGO_PATH)) {
        try {
          doc.image(OFFICIAL_LOGO_PATH, 28.5, 7.7, {
            fit: [12, 12],
            align: 'center',
            valign: 'center',
          });
        } catch (_) {}
      }

      doc
        .fontSize(5.5)
        .font('Helvetica-Bold')
        .fillColor('#FCD116')
        .text('CONDITIONS RÉGLEMENTAIRES D EXERCICE', 45, 7.5, {
          align: 'right',
          width: 189.65,
        });
      doc
        .fontSize(4.4)
        .font('Helvetica')
        .fillColor('#CBD5E1')
        .text('RÉPUBLIQUE DE GUINÉE • MINISTÈRE DES TRANSPORTS • AOTUC', 45, 14.5, {
          align: 'right',
          width: 189.65,
        });

      // 3. Full-Width Sector Authorization Bar
      doc.rect(0, 24, 242.65, 12.5).fill(activeColorHex);
      doc
        .fontSize(6.5)
        .font('Helvetica-Bold')
        .fillColor(activeTextColorHex)
        .text(`SECTEUR AUTORISÉ : ${activeBadgeTitle}`, 0, 27.5, {
          align: 'center',
          width: 242.65,
        });

      // 4. Regulatory Notices & Authority Box
      doc
        .fontSize(4.8)
        .font('Helvetica')
        .fillColor('#1E293B')
        .text(
          '1. Cette carte professionnelle est strictement personnelle, incessible et demeure la propriété de l AOTUC.',
          10,
          42,
          { width: 222 }
        );
      doc.text(
        '2. Le conducteur doit la présenter à toute réquisition des agents de contrôle AOTUC et de la Police Routière.',
        10,
        54,
        { width: 222 }
      );
      doc.text(
        '3. Le scan du QR code Ed25519 permet de contrôler en temps réel l identité, le secteur autorisé et la validité du titre.',
        10,
        66,
        { width: 222 }
      );

      // Verification seal box
      doc
        .roundedRect(10, 86, 222.65, 44, 3)
        .fillAndStroke('#FFFFFF', '#CBD5E1');
      doc
        .fontSize(5.2)
        .font('Helvetica-Bold')
        .fillColor('#0B1E36')
        .text('AUTORITÉ ÉMETTRICE — DIRECTION GÉNÉRALE DE L AOTUC', 10, 92, {
          align: 'center',
          width: 222.65,
        });
      doc
        .fontSize(4.8)
        .font('Helvetica')
        .fillColor('#334155')
        .text(`Titulaire : ${driverName} • N° Badge : ${badgeNumber}`, 10, 102, {
          align: 'center',
          width: 222.65,
        });
      doc
        .fontSize(4.4)
        .font('Helvetica-Oblique')
        .fillColor('#64748B')
        .text(
          '[Signature Cryptographique Certifiée Ed25519 & Sceau Officiel République de Guinée]',
          10,
          116,
          { align: 'center', width: 222.65 }
        );

      // 5. Footer
      doc.rect(0, 139, 242.65, 2.5).fill(activeColorHex);
      doc.rect(0, 141.5, 242.65, 11.5).fill('#0B1E36');
      doc
        .fontSize(4.6)
        .font('Helvetica-Bold')
        .fillColor('#CBD5E1')
        .text('Urgence / Contrôle Routier : 117 • Conakry', 8, 144.8, { lineBreak: false });
      doc
        .fontSize(4.6)
        .font('Helvetica-Bold')
        .fillColor('#FCD116')
        .text('Vérification QR : aotuc.gov.gn/verify', 110, 144.8, {
          align: 'right',
          width: 124.65,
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
