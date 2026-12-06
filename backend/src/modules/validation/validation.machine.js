import { AppError } from '../../middlewares/errorHandler.js';

/**
 * Multi-Level Validation State Machine Definition (Module 4)
 * Strict, deterministic transition table enforcing Guinea AOTUC administrative hierarchy:
 *   AGENT_TERRAIN (L1) -> CHEF_SERVICE (L2) -> DIRECTOR (L3)
 *
 * - Level 1 (Agent de Terrain): Registers and SUBMITs draft/corrected dossiers to Level 2.
 * - Level 2 (Chef des Agents / Chef de Service Territorial, scoped to commune):
 *   Reviews dossiers submitted by AGENT_TERRAIN (or returned), validates and forwards to DIRECTOR
 *   (FORWARD_TO_L3 -> EN_ATTENTE_NIVEAU3), returns for correction (RETURN_FOR_CORRECTION),
 *   or rejects with mandatory reason (REJECT). Self-review is strictly forbidden.
 * - Level 3 (Directeur Général):
 *   Receives dossiers forwarded by CHEF_SERVICE (EN_ATTENTE_NIVEAU3), executes final approval
 *   (APPROVE_FINAL -> VALIDE, activating Driver/Vehicle), returns for correction, or rejects
 *   with mandatory reason. Cannot bypass CHEF_SERVICE (cannot act directly on SOUMIS_NIVEAU2).
 */

export const VALID_TRANSITIONS = [
  // 1. Level 1 / Correction Resubmission: Agent (or IT Admin) Submits Draft or Corrected File to Level 2
  {
    action: 'SUBMIT',
    from: ['BROUILLON', 'RETOURNE_POUR_CORRECTION'],
    to: 'SOUMIS_NIVEAU2',
    targetLevel: 2,
    allowedRoles: ['AGENT_TERRAIN', 'CHEF_SERVICE', 'IT'],
    requireComment: false,
    disallowSelfReview: false,
  },
  // 2. Level 2 (Chef des Agents or IT Admin): Validate L2 and Forward to Directeur Général (Level 3)
  {
    action: 'FORWARD_TO_L3',
    from: ['SOUMIS_NIVEAU2'],
    to: 'EN_ATTENTE_NIVEAU3',
    targetLevel: 3,
    allowedRoles: ['CHEF_SERVICE', 'IT'],
    requireComment: false,
    disallowSelfReview: true,
  },
  // 3. Level 3 (Directeur Général or IT Admin): Final Approval of L2-Validated Dossier
  {
    action: 'APPROVE_FINAL',
    from: ['EN_ATTENTE_NIVEAU3'],
    to: 'VALIDE',
    targetLevel: 3,
    allowedRoles: ['DIRECTOR', 'IT'],
    requireComment: false,
    disallowSelfReview: true,
  },
  // 4a. Level 2 (Chef des Agents or IT Admin): Reject with Mandatory Reason
  {
    action: 'REJECT',
    from: ['SOUMIS_NIVEAU2'],
    to: 'REJETE',
    targetLevel: 2,
    allowedRoles: ['CHEF_SERVICE', 'IT'],
    requireComment: true,
    disallowSelfReview: true,
  },
  // 4b. Level 3 (Directeur Général or IT Admin): Final Reject with Mandatory Reason
  {
    action: 'REJECT',
    from: ['EN_ATTENTE_NIVEAU3'],
    to: 'REJETE',
    targetLevel: 3,
    allowedRoles: ['DIRECTOR', 'IT'],
    requireComment: true,
    disallowSelfReview: true,
  },
  // 5a. Level 2 (Chef des Agents or IT Admin): Return to Agent for Document/Data Correction
  {
    action: 'RETURN_FOR_CORRECTION',
    from: ['SOUMIS_NIVEAU2'],
    to: 'RETOURNE_POUR_CORRECTION',
    targetLevel: 1,
    allowedRoles: ['CHEF_SERVICE', 'IT'],
    requireComment: true,
    disallowSelfReview: true,
  },
  // 5b. Level 3 (Directeur Général or IT Admin): Return to Agent for Correction
  {
    action: 'RETURN_FOR_CORRECTION',
    from: ['EN_ATTENTE_NIVEAU3'],
    to: 'RETOURNE_POUR_CORRECTION',
    targetLevel: 1,
    allowedRoles: ['DIRECTOR', 'IT'],
    requireComment: true,
    disallowSelfReview: true,
  },
];

export class ValidationStateMachine {
  /**
   * Validates whether a state transition is legal according to rules, roles, entity type, and scope.
   */
  static evaluate({
    currentStatus,
    action,
    reviewerUser,
    submitterId,
    comment,
    requestCommuneId,
    entityType = 'DRIVER_ENROLMENT',
  }) {
    const userRoles = reviewerUser?.roles || [];

    if (currentStatus === 'SOUMIS_NIVEAU2') {
      if (action === 'APPROVE_FINAL' && userRoles.includes('CHEF_SERVICE') && !userRoles.includes('DIRECTOR') && !userRoles.includes('IT')) {
        throw new AppError(
          'Habilitation Niveau 2 : le Chef des Agents doit utiliser FORWARD_TO_L3 pour transmettre le dossier validé au Directeur Général (Niveau 3).',
          403,
          'FORBIDDEN_L3_FINAL_APPROVAL'
        );
      }
      if (
        ['APPROVE_FINAL', 'REJECT', 'RETURN_FOR_CORRECTION'].includes(action) &&
        userRoles.includes('DIRECTOR') &&
        !userRoles.includes('CHEF_SERVICE') &&
        !userRoles.includes('IT')
      ) {
        throw new AppError(
          'Circuit hiérarchique requis : ce dossier doit d abord être examiné et transmis au Niveau 3 par le Chef des Agents (CHEF_SERVICE).',
          403,
          'LEVEL_SKIPPING_FORBIDDEN'
        );
      }
    }

    // 1. Find candidate transition rule matching action + currentStatus
    const matchingRules = VALID_TRANSITIONS.filter(
      (t) => t.action === action && t.from.includes(currentStatus)
    );

    if (matchingRules.length === 0) {
      throw new AppError(
        `Transition impossible : l action "${action}" n est pas autorisée depuis l état actuel "${currentStatus}".`,
        400,
        'INVALID_STATE_TRANSITION'
      );
    }

    // 2. Enforce Strict Role Authority (Must match role authorized at that level)
    const rule = matchingRules.find((candidate) =>
      userRoles.some((r) => candidate.allowedRoles.includes(r))
    );

    if (!rule) {
      const expectedRoles = [...new Set(matchingRules.flatMap((r) => r.allowedRoles))];
      throw new AppError(
        `Permissions insuffisantes : votre rôle (${userRoles.join(', ')}) ne vous permet pas d exécuter l action "${action}" à l étape "${currentStatus}" (rôle requis : ${expectedRoles.join(' ou ')}).`,
        403,
        'FORBIDDEN_VALIDATION_ROLE'
      );
    }

    // 3. Enforce Self-Approval Prohibition
    if (rule.disallowSelfReview && reviewerUser.id === submitterId) {
      throw new AppError(
        'Conflit d intérêt : vous ne pouvez pas approuver, rejeter ou traiter un dossier que vous avez vous-même soumis.',
        403,
        'SELF_APPROVAL_FORBIDDEN'
      );
    }

    // 4. Enforce Mandatory Comment for Rejection / Return
    if (rule.requireComment) {
      if (!comment || comment.trim().length < 5) {
        throw new AppError(
          'Un motif circonstancié (au moins 5 caractères) est obligatoire pour motiver cette décision.',
          400,
          'MANDATORY_COMMENT_REQUIRED'
        );
      }
    }

    // 5. Enforce Strict Territorial Scope for Chef des Agents (CHEF_SERVICE) — Fail Closed
    const isGlobalAuthority =
      userRoles.includes('DIRECTOR') || userRoles.includes('SUPER_ADMIN') || userRoles.includes('IT');
    if (userRoles.includes('CHEF_SERVICE') && !isGlobalAuthority) {
      if (!reviewerUser.communeId) {
        throw new AppError(
          'Accès refusé. Votre compte Chef des Agents doit être rattaché à une commune pour valider des dossiers.',
          403,
          'FORBIDDEN_COMMUNE_SCOPE'
        );
      }
      if (!requestCommuneId || reviewerUser.communeId !== requestCommuneId) {
        throw new AppError(
          'Accès refusé. Vous ne pouvez valider que les dossiers rattachés à votre commune.',
          403,
          'FORBIDDEN_COMMUNE_SCOPE'
        );
      }
    }

    return {
      newStatus: rule.to,
      newLevel: rule.targetLevel,
    };
  }
}

export default ValidationStateMachine;
