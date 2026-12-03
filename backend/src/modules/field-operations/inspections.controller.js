import InspectionsService from './inspections.service.js';
import FieldMediaService from './field-media.service.js';
import {
  createInspectionSchema,
  queryInspectionsSchema,
} from './field-operations.schemas.js';

export class InspectionsController {
  static async listInspections(req, res, next) {
    try {
      const validatedQuery = queryInspectionsSchema.parse(req.query);
      const result = await InspectionsService.listInspections(req.user, validatedQuery);
      return res.status(200).json({ success: true, ...result });
    } catch (err) {
      next(err);
    }
  }

  static async getInspectionById(req, res, next) {
    try {
      const inspection = await InspectionsService.getInspectionById(req.user, req.params.id);
      return res.status(200).json({ success: true, data: inspection });
    } catch (err) {
      next(err);
    }
  }

  static async createInspection(req, res, next) {
    try {
      const validatedBody = createInspectionSchema.parse(req.body);
      const inspection = await InspectionsService.createInspection(req.user, validatedBody);
      return res.status(201).json({
        success: true,
        message: 'Contrôle de terrain enregistré avec succès.',
        data: inspection,
      });
    } catch (err) {
      next(err);
    }
  }

  static async attachPhotos(req, res, next) {
    try {
      const reqFiles = Array.isArray(req.files) ? req.files : (req.file ? [req.file] : []);
      const jsonPhotos = req.body?.photos || req.body?.documents || (req.body?.base64Data ? [req.body] : []);
      const result = await InspectionsService.attachPhotosToInspection(
        req.user,
        req.params.id,
        reqFiles,
        Array.isArray(jsonPhotos) ? jsonPhotos : [jsonPhotos]
      );
      return res.status(201).json({
        success: true,
        message: 'Photos ajoutées avec succès au contrôle de terrain.',
        data: result,
      });
    } catch (err) {
      next(err);
    }
  }

  static async streamMedia(req, res, next) {
    try {
      const media = await FieldMediaService.getMediaForStreaming(req.params.docId, req.user);
      const buffer = media.fileBuffer;
      res.setHeader('Content-Type', media.mimeType || 'image/jpeg');
      res.setHeader('Content-Length', buffer.length);
      res.setHeader(
        'Content-Disposition',
        `inline; filename="${encodeURIComponent(media.originalName || 'mission_photo.jpg')}"`
      );
      res.setHeader('Cache-Control', 'private, no-cache, no-store, must-revalidate');
      return res.send(buffer);
    } catch (err) {
      next(err);
    }
  }
}

export default InspectionsController;
