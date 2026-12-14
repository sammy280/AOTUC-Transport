export const DEFAULT_BADGE_PHOTO_FRAMING = Object.freeze({
  zoom: 1.0,
  offsetX: 0.5,
  offsetY: 0.5,
});

export const BADGE_PHOTO_ZOOM_MIN = 1.0;
export const BADGE_PHOTO_ZOOM_MAX = 4.0;

/**
 * Normalizes portrait framing coordinates cleanly without throwing on nullable legacy values.
 */
export function normalizeBadgePhotoFraming(raw = null) {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_BADGE_PHOTO_FRAMING };
  }

  const rawZoom = raw.zoom ?? raw.photoZoom ?? raw.badgePhotoZoom;
  const rawOffsetX = raw.offsetX ?? raw.photoOffsetX ?? raw.badgePhotoOffsetX;
  const rawOffsetY = raw.offsetY ?? raw.photoOffsetY ?? raw.badgePhotoOffsetY;

  const zoomNum = Number(rawZoom);
  const offXNum = Number(rawOffsetX);
  const offYNum = Number(rawOffsetY);

  const clamp = (val, min, max, fallback) => {
    if (!Number.isFinite(val)) return fallback;
    return Math.min(max, Math.max(min, Number(val.toFixed(4))));
  };

  return {
    zoom: clamp(zoomNum, BADGE_PHOTO_ZOOM_MIN, BADGE_PHOTO_ZOOM_MAX, DEFAULT_BADGE_PHOTO_FRAMING.zoom),
    offsetX: clamp(offXNum, 0, 1, DEFAULT_BADGE_PHOTO_FRAMING.offsetX),
    offsetY: clamp(offYNum, 0, 1, DEFAULT_BADGE_PHOTO_FRAMING.offsetY),
  };
}

/**
 * Resolves effective framing metadata for a driver badge record cleanly.
 */
export function resolveDriverBadgePhotoFraming(driver, latestBadge = null) {
  const source =
    latestBadge && (latestBadge.photoCropUpdatedAt || latestBadge.photoZoom != null)
      ? {
          zoom: latestBadge.photoZoom,
          offsetX: latestBadge.photoOffsetX,
          offsetY: latestBadge.photoOffsetY,
          updatedAt: latestBadge.photoCropUpdatedAt || null,
          updatedByUserId: latestBadge.photoCropUpdatedByUserId || null,
        }
      : {
          zoom: driver?.badgePhotoZoom,
          offsetX: driver?.badgePhotoOffsetX,
          offsetY: driver?.badgePhotoOffsetY,
          updatedAt: driver?.badgePhotoCropUpdatedAt || null,
          updatedByUserId: driver?.badgePhotoCropUpdatedByUserId || null,
        };

  const normalized = normalizeBadgePhotoFraming(source);
  return {
    ...normalized,
    updatedAt: source.updatedAt ? new Date(source.updatedAt).toISOString() : null,
    updatedByUserId: source.updatedByUserId || null,
  };
}

/**
 * Pure-JS JPEG EXIF Orientation (tag 0x0112) reader so PDFKit renders camera portraits upright
 * without recompressing or altering the stored original document file.
 */
export function detectJpegExifOrientation(buffer) {
  try {
    if (!Buffer.isBuffer(buffer) || buffer.length < 12) return 1;
    // JPEG SOI marker: FF D8
    if (buffer[0] !== 0xff || buffer[1] !== 0xd8) return 1;

    let offset = 2;
    while (offset + 4 <= buffer.length) {
      if (buffer[offset] !== 0xff) break;
      const marker = buffer[offset + 1];
      offset += 2;

      // Start of Scan / EOI -> no more APP headers
      if (marker === 0xda || marker === 0xd9) break;
      if (offset + 2 > buffer.length) break;

      const segmentLen = buffer.readUInt16BE(offset);
      if (segmentLen < 2 || offset + segmentLen > buffer.length) break;

      // APP1 Exif segment
      if (marker === 0xe1 && segmentLen >= 16) {
        const exifHeader = buffer.subarray(offset + 2, offset + 8).toString('ascii');
        if (exifHeader === 'Exif\0\0') {
          const tiffStart = offset + 8;
          const byteOrder = buffer.subarray(tiffStart, tiffStart + 2).toString('ascii');
          const little = byteOrder === 'II';
          if (!little && byteOrder !== 'MM') return 1;

          const readU16 = (pos) =>
            little ? buffer.readUInt16LE(pos) : buffer.readUInt16BE(pos);
          const readU32 = (pos) =>
            little ? buffer.readUInt32LE(pos) : buffer.readUInt32BE(pos);

          const ifdOffset = readU32(tiffStart + 4);
          const ifdPos = tiffStart + ifdOffset;
          if (ifdPos + 2 > buffer.length) return 1;

          const entryCount = readU16(ifdPos);
          for (let i = 0; i < entryCount; i++) {
            const entryPos = ifdPos + 2 + i * 12;
            if (entryPos + 12 > buffer.length) break;
            const tag = readU16(entryPos);
            if (tag === 0x0112) {
              const orientation = readU16(entryPos + 8);
              return orientation >= 1 && orientation <= 8 ? orientation : 1;
            }
          }
          return 1;
        }
      }

      offset += segmentLen;
    }
  } catch (_) {}
  return 1;
}

export function getUprightDimensions(rawWidth, rawHeight, exifOrientation = 1) {
  const swapsAxes = [5, 6, 7, 8].includes(Number(exifOrientation));
  return {
    width: swapsAxes ? Number(rawHeight) : Number(rawWidth),
    height: swapsAxes ? Number(rawWidth) : Number(rawHeight),
    swapsAxes,
  };
}

/**
 * Exact unified 1:1 square cover placement equation shared conceptually with Web Admin CSS.
 */
export function computeSquareCoverPlacement({ srcWidth, srcHeight, frameSize, framing }) {
  const safeW = Math.max(1, Number(srcWidth) || 1);
  const safeH = Math.max(1, Number(srcHeight) || 1);
  const safeFrame = Math.max(1, Number(frameSize) || 1);
  const { zoom, offsetX, offsetY } = normalizeBadgePhotoFraming(framing);

  const baseScale = Math.max(safeFrame / safeW, safeFrame / safeH);
  const scale = baseScale * zoom;
  const drawWidth = safeW * scale;
  const drawHeight = safeH * scale;
  const overflowX = Math.max(0, drawWidth - safeFrame);
  const overflowY = Math.max(0, drawHeight - safeFrame);

  return {
    zoom,
    offsetX,
    offsetY,
    baseScale,
    scale,
    drawWidth,
    drawHeight,
    overflowX,
    overflowY,
    dx: -offsetX * overflowX,
    dy: -offsetY * overflowY,
  };
}

/**
 * Renders a portrait image inside a rounded 1:1 square box in PDFKit, respecting both
 * EXIF orientation (1..8) and normalized badge photo framing without altering source bytes.
 */
export function renderPdfSquarePortrait(
  doc,
  openedImg,
  exifOrientation = 1,
  { x, y, size, borderRadius = 2.8, framing = null }
) {
  const upright = getUprightDimensions(openedImg.width, openedImg.height, exifOrientation);
  const placement = computeSquareCoverPlacement({
    srcWidth: upright.width,
    srcHeight: upright.height,
    frameSize: size,
    framing,
  });

  const ux = x + placement.dx;
  const uy = y + placement.dy;
  const uw = placement.drawWidth;
  const uh = placement.drawHeight;
  const rawW = upright.swapsAxes ? uh : uw;
  const rawH = upright.swapsAxes ? uw : uh;

  doc.save();
  doc.roundedRect(x, y, size, size, borderRadius).clip();

  switch (Number(exifOrientation)) {
    case 2:
      doc.translate(ux + uw, uy);
      doc.scale(-1, 1);
      break;
    case 3:
      doc.translate(ux + uw, uy + uh);
      doc.rotate(180);
      break;
    case 4:
      doc.translate(ux, uy + uh);
      doc.scale(1, -1);
      break;
    case 5:
      doc.translate(ux, uy);
      doc.rotate(90);
      doc.scale(1, -1);
      break;
    case 6:
      doc.translate(ux + uw, uy);
      doc.rotate(90);
      break;
    case 7:
      doc.translate(ux + uw, uy + uh);
      doc.rotate(-90);
      doc.scale(1, -1);
      break;
    case 8:
      doc.translate(ux, uy + uh);
      doc.rotate(-90);
      break;
    case 1:
    default:
      doc.translate(ux, uy);
      break;
  }

  doc.image(openedImg, 0, 0, { width: rawW, height: rawH });
  doc.restore();

  return placement;
}
