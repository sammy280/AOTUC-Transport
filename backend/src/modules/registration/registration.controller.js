import RegistrationService from './registration.service.js';
import { AppError } from '../../middlewares/errorHandler.js';
import {
  registerDriverSchema,
  registerOwnerSchema,
  registerVehicleSchema,
  updateDriverSchema,
  updateOwnerSchema,
  updateVehicleSchema,
} from './registration.schemas.js';

export class RegistrationController {
  static async checkDuplicates(req, res, next) {
    try {
      const result = await RegistrationService.checkDuplicates(req.query);
      return res.status(200).json({
        success: true,
        data: result,
      });
    } catch (err) {
      next(err);
    }
  }

  static async registerDriver(req, res, next) {
    try {
      const validatedData = registerDriverSchema.parse(req.body);
      const idemHeader = req.headers['idempotency-key'];
      if (!validatedData.clientGeneratedId && typeof idemHeader === 'string' && /^[0-9a-f-]{36}$/i.test(idemHeader.trim())) {
        validatedData.clientGeneratedId = idemHeader.trim();
      }
      const driver = await RegistrationService.registerDriver(validatedData, req.user);

      return res.status(201).json({
        success: true,
        message: 'Chauffeur enregistré avec succès. Dossier soumis pour examen.',
        data: driver,
      });
    } catch (err) {
      next(err);
    }
  }

  static async registerOwner(req, res, next) {
    try {
      const validatedData = registerOwnerSchema.parse(req.body);
      const idemHeader = req.headers['idempotency-key'];
      if (!validatedData.clientGeneratedId && typeof idemHeader === 'string' && /^[0-9a-f-]{36}$/i.test(idemHeader.trim())) {
        validatedData.clientGeneratedId = idemHeader.trim();
      }
      const owner = await RegistrationService.registerOwner(validatedData, req.user);

      return res.status(201).json({
        success: true,
        message: 'Propriétaire enregistré avec succès.',
        data: owner,
      });
    } catch (err) {
      next(err);
    }
  }

  static async registerVehicle(req, res, next) {
    try {
      const validatedData = registerVehicleSchema.parse(req.body);
      const idemHeader = req.headers['idempotency-key'];
      if (!validatedData.clientGeneratedId && typeof idemHeader === 'string' && /^[0-9a-f-]{36}$/i.test(idemHeader.trim())) {
        validatedData.clientGeneratedId = idemHeader.trim();
      }
      const vehicle = await RegistrationService.registerVehicle(validatedData, req.user);

      return res.status(201).json({
        success: true,
        message: 'Véhicule enregistré avec succès. Dossier soumis pour examen.',
        data: vehicle,
      });
    } catch (err) {
      next(err);
    }
  }

  static async listDrivers(req, res, next) {
    try {
      const page = Math.max(1, parseInt(req.query.page, 10) || 1);
      const limit = Math.min(200, Math.max(1, parseInt(req.query.limit, 10) || 20));
      const search = req.query.search || '';
      const communeId = req.query.communeId || req.query.commune || null;
      const status = req.query.status || null;
      const isIT = Boolean(req.user?.roles?.includes('IT'));
      const includeArchived = isIT && req.query.includeArchived === 'true';
      const archivedOnly = isIT && req.query.archivedOnly === 'true';

      const result = await RegistrationService.listDrivers(
        { page, limit, search, communeId, status, includeArchived, archivedOnly },
        req.user
      );

      return res.status(200).json({
        success: true,
        data: result,
      });
    } catch (err) {
      next(err);
    }
  }

  static async getDriverById(req, res, next) {
    try {
      const driver = await RegistrationService.getDriverById(req.params.id, req.user);
      return res.status(200).json({
        success: true,
        data: driver,
      });
    } catch (err) {
      next(err);
    }
  }

  static async listOwners(req, res, next) {
    try {
      const page = parseInt(req.query.page) || 1;
      const limit = parseInt(req.query.limit) || 20;
      const search = req.query.search || '';
      const communeId = req.query.communeId || req.query.commune || null;
      const isIT = Boolean(req.user?.roles?.includes('IT'));
      const includeArchived = isIT && req.query.includeArchived === 'true';
      const archivedOnly = isIT && req.query.archivedOnly === 'true';

      const result = await RegistrationService.listOwners(
        { page, limit, search, communeId, includeArchived, archivedOnly },
        req.user
      );

      return res.status(200).json({
        success: true,
        data: result,
      });
    } catch (err) {
      next(err);
    }
  }

  static async listVehicles(req, res, next) {
    try {
      const page = Math.max(1, parseInt(req.query.page, 10) || 1);
      const limit = Math.min(200, Math.max(1, parseInt(req.query.limit, 10) || 20));
      const search = req.query.search || '';
      const communeId = req.query.communeId || req.query.commune || null;
      const status = req.query.status || null;
      const isIT = Boolean(req.user?.roles?.includes('IT'));
      const includeArchived = isIT && req.query.includeArchived === 'true';
      const archivedOnly = isIT && req.query.archivedOnly === 'true';

      const result = await RegistrationService.listVehicles(
        { page, limit, search, communeId, status, includeArchived, archivedOnly },
        req.user
      );

      return res.status(200).json({
        success: true,
        data: result,
      });
    } catch (err) {
      next(err);
    }
  }

  static async getVehicleById(req, res, next) {
    try {
      const vehicle = await RegistrationService.getVehicleById(req.params.id, req.user);
      return res.status(200).json({
        success: true,
        data: vehicle,
      });
    } catch (err) {
      next(err);
    }
  }

  static async updateDriver(req, res, next) {
    try {
      if (req.body?.status !== undefined || req.body?.currentStatus !== undefined) {
        throw new AppError(
          'La modification directe du statut opérationnel est interdite. Passez par le circuit de validation du Chef des Agents.',
          403,
          'STATUS_BYPASS_FORBIDDEN'
        );
      }
      const validatedData = updateDriverSchema.parse(req.body);
      const driver = await RegistrationService.updateDriver(req.params.id, validatedData, req.user);
      return res.status(200).json({
        success: true,
        message: 'Dossier conducteur corrigé et journalisé avec succès.',
        data: driver,
      });
    } catch (err) {
      next(err);
    }
  }

  static async updateOwner(req, res, next) {
    try {
      const validatedData = updateOwnerSchema.parse(req.body);
      const owner = await RegistrationService.updateOwner(req.params.id, validatedData, req.user);
      return res.status(200).json({
        success: true,
        message: 'Propriétaire mis à jour avec succès.',
        data: owner,
      });
    } catch (err) {
      next(err);
    }
  }

  static async updateVehicle(req, res, next) {
    try {
      if (req.body?.status !== undefined || req.body?.currentStatus !== undefined) {
        throw new AppError(
          'La modification directe du statut du véhicule est interdite. Passez par le circuit de validation du Chef des Agents.',
          403,
          'STATUS_BYPASS_FORBIDDEN'
        );
      }
      if (req.body?.aotucLicenseNumber !== undefined) {
        throw new AppError(
          'Le numéro de licence AOTUC est généré automatiquement après validation et ne peut pas être modifié manuellement.',
          403,
          'LICENSE_OVERRIDE_FORBIDDEN'
        );
      }
      const validatedData = updateVehicleSchema.parse(req.body);
      const vehicle = await RegistrationService.updateVehicle(req.params.id, validatedData, req.user);
      return res.status(200).json({
        success: true,
        message: 'Dossier véhicule corrigé et journalisé avec succès.',
        data: vehicle,
      });
    } catch (err) {
      next(err);
    }
  }
}

export default RegistrationController;
