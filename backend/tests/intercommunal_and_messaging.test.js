import request from 'supertest';
import { jest } from '@jest/globals';
import crypto from 'crypto';
import argon2 from 'argon2';
import jwt from 'jsonwebtoken';
import app from '../src/app.js';
import config from '../src/config/index.js';
import prisma from '../src/utils/prisma.js';

describe('AOTUC — Intercommunal Access (AGENT_TERRAIN & CHEF_SERVICE) + Internal Messaging E2E Suite', () => {
  jest.setTimeout(90000);

  const runSuffix = Date.now().toString().slice(-6);
  let kaloumCommune;
  let matotoCommune;
  let gbessiaCommune;

  let agentMatotoUser;
  let chefKaloumUser;
  let directorUser;
  let syndicatMatotoUser;
  let itUser;

  let agentMatotoToken;
  let chefKaloumToken;
  let directorToken;
  let syndicatMatotoToken;
  let itToken;

  const createdUserIds = [];
  const createdPersonIds = [];
  const createdDriverIds = [];
  const createdValidationIds = [];
  const createdConversationIds = [];
  const createdSecurityTraceIds = [];

  // Minimal authentic JPEG magic bytes
  const validJpegBuffer = Buffer.from([
    0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x01, 0x00, 0x48,
    0x00, 0x48, 0x00, 0x00, 0xff, 0xdb, 0x00, 0x43, 0x00, 0x08, 0x06, 0x06, 0xff, 0xd9,
  ]);
  const validJpegBase64 = `data:image/jpeg;base64,${validJpegBuffer.toString('base64')}`;

  // Minimal authentic PDF magic bytes
  const validPdfBuffer = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n', 'utf8');
  const validPdfBase64 = `data:application/pdf;base64,${validPdfBuffer.toString('base64')}`;

  const signToken = (user, roles) =>
    jwt.sign(
      {
        sub: user.id,
        email: user.email,
        phoneNumber: user.phoneNumber,
        roles,
        communeId: user.communeId || null,
      },
      config.JWT_ACCESS_SECRET,
      { expiresIn: '2h' }
    );

  const createTempUser = async (roleName, communeId, prefix) => {
    const role = await prisma.role.findFirst({ where: { name: roleName } });
    if (!role) throw new Error(`Missing role ${roleName}`);
    const passwordHash = await argon2.hash('TestPass@2026!');
    const created = await prisma.user.create({
      data: {
        email: `${prefix}.${runSuffix}@aotuc.test`,
        phoneNumber: `+22462${Math.floor(1000000 + Math.random() * 8999999)}`,
        passwordHash,
        firstName: prefix.toUpperCase(),
        lastName: `Test${runSuffix}`,
        communeId,
        isActive: true,
        isArchived: false,
        accountStatus: 'ACTIVE',
        roles: { create: { roleId: role.id } },
      },
    });
    createdUserIds.push(created.id);
    return created;
  };

  beforeAll(async () => {
    kaloumCommune = await prisma.commune.findFirst({ where: { code: 'KLM' } });
    matotoCommune = await prisma.commune.findFirst({ where: { code: 'MTT' } });
    gbessiaCommune = await prisma.commune.findFirst({ where: { code: 'GBS' } });

    expect(kaloumCommune).toBeTruthy();
    expect(matotoCommune).toBeTruthy();
    expect(gbessiaCommune).toBeTruthy();

    agentMatotoUser = await createTempUser('AGENT_TERRAIN', matotoCommune.id, 'agt_mtt');
    chefKaloumUser = await createTempUser('CHEF_SERVICE', kaloumCommune.id, 'chf_klm');
    directorUser = await createTempUser('DIRECTOR', null, 'dir_nat');
    syndicatMatotoUser = await createTempUser('SYNDICAT', matotoCommune.id, 'syn_mtt');

    itUser = await prisma.user.findFirst({
      where: { isActive: true, isArchived: false, roles: { some: { role: { name: 'IT' } } } },
    });
    if (!itUser) {
      itUser = await createTempUser('IT', null, 'it_ops');
    }

    agentMatotoToken = signToken(agentMatotoUser, ['AGENT_TERRAIN']);
    chefKaloumToken = signToken(chefKaloumUser, ['CHEF_SERVICE']);
    directorToken = signToken(directorUser, ['DIRECTOR']);
    syndicatMatotoToken = signToken(syndicatMatotoUser, ['SYNDICAT']);
    itToken = signToken(itUser, ['IT']);
  });

  afterAll(async () => {
    try {
      if (createdSecurityTraceIds.length > 0) {
        // Traces are immutable append-only; leave them unless explicitly local test DB cleanup needed
      }
      if (createdConversationIds.length > 0) {
        await prisma.chatAttachment.deleteMany({ where: { conversationId: { in: createdConversationIds } } });
        await prisma.chatMessage.deleteMany({ where: { conversationId: { in: createdConversationIds } } });
        await prisma.conversation.deleteMany({ where: { id: { in: createdConversationIds } } });
      }
      if (createdValidationIds.length > 0) {
        await prisma.validationStep.deleteMany({ where: { validationRequestId: { in: createdValidationIds } } });
        await prisma.validationRequest.deleteMany({ where: { id: { in: createdValidationIds } } });
      }
      if (createdDriverIds.length > 0) {
        await prisma.document.deleteMany({
          where: { personId: { in: createdPersonIds } },
        });
        await prisma.driver.deleteMany({ where: { id: { in: createdDriverIds } } });
      }
      if (createdPersonIds.length > 0) {
        await prisma.person.deleteMany({ where: { id: { in: createdPersonIds } } });
      }
      if (createdUserIds.length > 0) {
        await prisma.document.deleteMany({ where: { uploadedByUserId: { in: createdUserIds } } });
        await prisma.auditLog.deleteMany({ where: { actorId: { in: createdUserIds } } });
        await prisma.userRole.deleteMany({ where: { userId: { in: createdUserIds } } });
        await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
      }
    } finally {
      await prisma.$disconnect();
    }
  });

  // =========================================================================
  // PART 1: INTERCOMMUNAL ACCESS + HIERARCHICAL VALIDATION INTEGRITY
  // =========================================================================
  describe('1. Intercommunal Access for AGENT_TERRAIN & CHEF_SERVICE (Strict L1 -> L2 -> L3 Preserved)', () => {
    let crossCommuneDriverId;
    let crossCommuneValidationId;

    it('AGENT_TERRAIN assigned to Matoto can register a driver explicitly in Gbessia with commune preserved', async () => {
      const uniquePhone = `+224628${Math.floor(100000 + Math.random() * 899999)}`;
      const res = await request(app)
        .post('/api/v1/registration/drivers')
        .set('Authorization', `Bearer ${agentMatotoToken}`)
        .send({
          firstName: 'Mamadou',
          lastName: `GbessiaCross${runSuffix}`,
          birthDate: '1990-05-12',
          phoneNumber: uniquePhone,
          emergencyContactPhone: `+224664${Math.floor(100000 + Math.random() * 899999)}`,
          address: 'Quartier Gbessia Cité, Conakry',
          communeId: gbessiaCommune.id,
          driverLicenseStatus: 'PAS_DISPONIBLE',
          documents: [
            {
              category: 'PHOTO_PORTRAIT',
              status: 'VALIDE',
              originalName: 'portrait.jpg',
              mimeType: 'image/jpeg',
              base64Data: validJpegBase64,
            },
            {
              category: 'PERMIS_CONDUIRE_RECTO',
              status: 'PAS_DISPONIBLE',
            },
            {
              category: 'PERMIS_CONDUIRE_VERSO',
              status: 'PAS_DISPONIBLE',
            },
            {
              category: 'CNI_RECTO',
              status: 'VALIDE',
              originalName: 'cni_recto.jpg',
              mimeType: 'image/jpeg',
              base64Data: validJpegBase64,
            },
          ],
        });

      expect(res.statusCode).toBe(201);
      expect(res.body.success).toBe(true);
      const created = res.body.data;
      if (created?.id) createdDriverIds.push(created.id);
      if (created?.personId || created?.person?.id) {
        createdPersonIds.push(created.personId || created.person.id);
      }
      expect(created.id).toBeTruthy();
      expect(created.person?.communeId || created.communeId).toBe(gbessiaCommune.id);

      crossCommuneDriverId = created.id;

      const vr = await prisma.validationRequest.findFirst({
        where: { targetEntityId: crossCommuneDriverId },
      });
      expect(vr).toBeTruthy();
      expect(vr.communeId).toBe(gbessiaCommune.id);
      expect(vr.currentStatus).toBe('SOUMIS_NIVEAU2');
      crossCommuneValidationId = vr.id;
      createdValidationIds.push(vr.id);
    });

    it('Both AGENT_TERRAIN and CHEF_SERVICE (Kaloum) can query across communes AND filter accurately by communeId', async () => {
      const [agentListAll, agentListFiltered, agentListWrongCommune, chefListFiltered, chefDetail] =
        await Promise.all([
          request(app)
            .get(`/api/v1/registration/drivers?search=GbessiaCross${runSuffix}`)
            .set('Authorization', `Bearer ${agentMatotoToken}`),
          request(app)
            .get(`/api/v1/registration/drivers?communeId=${gbessiaCommune.id}&search=GbessiaCross${runSuffix}`)
            .set('Authorization', `Bearer ${agentMatotoToken}`),
          request(app)
            .get(`/api/v1/registration/drivers?communeId=${kaloumCommune.id}&search=GbessiaCross${runSuffix}`)
            .set('Authorization', `Bearer ${agentMatotoToken}`),
          request(app)
            .get(`/api/v1/validation/requests?communeId=${gbessiaCommune.id}`)
            .set('Authorization', `Bearer ${chefKaloumToken}`),
          request(app)
            .get(`/api/v1/validation/requests/${crossCommuneValidationId}`)
            .set('Authorization', `Bearer ${chefKaloumToken}`),
        ]);

      expect(agentListAll.statusCode).toBe(200);
      expect(agentListAll.body.data.items.some((d) => d.id === crossCommuneDriverId)).toBe(true);

      expect(agentListFiltered.statusCode).toBe(200);
      expect(agentListFiltered.body.data.items.some((d) => d.id === crossCommuneDriverId)).toBe(true);

      expect(agentListWrongCommune.statusCode).toBe(200);
      expect(agentListWrongCommune.body.data.items.some((d) => d.id === crossCommuneDriverId)).toBe(false);

      expect(chefListFiltered.statusCode).toBe(200);
      expect(chefListFiltered.body.data.items.some((r) => r.id === crossCommuneValidationId)).toBe(true);

      expect(chefDetail.statusCode).toBe(200);
      expect(chefDetail.body.data.commune?.id || chefDetail.body.data.communeId).toBe(gbessiaCommune.id);
    });

    it('Strictly enforces L1 -> L2 -> L3 hierarchy: AGENT cannot validate L2/L3, DIRECTOR cannot skip L2, CHEF Kaloum forwards Gbessia dossier -> DIRECTOR approves L3', async () => {
      // 1. AGENT_TERRAIN cannot approve L2
      const agentL2Attempt = await request(app)
        .post(`/api/v1/validation/requests/${crossCommuneValidationId}/transition`)
        .set('Authorization', `Bearer ${agentMatotoToken}`)
        .send({ action: 'FORWARD_TO_L3' });
      expect(agentL2Attempt.statusCode).toBe(403);

      // 2. DIRECTOR cannot skip L2 directly from SOUMIS_NIVEAU2
      const directorSkipAttempt = await request(app)
        .post(`/api/v1/validation/requests/${crossCommuneValidationId}/transition`)
        .set('Authorization', `Bearer ${directorToken}`)
        .send({ action: 'APPROVE_FINAL', comment: 'Tentative contournement N2' });
      expect(directorSkipAttempt.statusCode).toBe(403);

      // 3. CHEF_SERVICE (Kaloum) cannot approve L3 directly
      const chefL3Attempt = await request(app)
        .post(`/api/v1/validation/requests/${crossCommuneValidationId}/transition`)
        .set('Authorization', `Bearer ${chefKaloumToken}`)
        .send({ action: 'APPROVE_FINAL' });
      expect(chefL3Attempt.statusCode).toBe(403);

      // 4. CHEF_SERVICE (Kaloum) forwards Gbessia dossier to L3 (intercommunal L2 step)
      const fwdRes = await request(app)
        .post(`/api/v1/validation/requests/${crossCommuneValidationId}/transition`)
        .set('Authorization', `Bearer ${chefKaloumToken}`)
        .send({ action: 'FORWARD_TO_L3', comment: 'Dossier conforme vérifié en N2.' });
      expect(fwdRes.statusCode).toBe(200);
      expect(fwdRes.body.data.status).toBe('EN_ATTENTE_NIVEAU3');

      // 5. DIRECTOR now gives final L3 approval -> VALIDE
      const finalRes = await request(app)
        .post(`/api/v1/validation/requests/${crossCommuneValidationId}/transition`)
        .set('Authorization', `Bearer ${directorToken}`)
        .send({ action: 'APPROVE_FINAL', comment: 'Approbation finale Direction.' });
      expect(finalRes.statusCode).toBe(200);
      expect(finalRes.body.data.status).toBe('VALIDE');
    });
  });

  // =========================================================================
  // PART 2: INTERNAL MESSAGING BETWEEN OPERATORS & AOTUC RESPONSIBLES
  // =========================================================================
  describe('2. Internal Messaging System (Realtime, Attachments, Read Status, Privacy & Security)', () => {
    let conversationId;
    let uploadedAttachmentId;

    it('Lists appropriate contacts: Operators see Responsibles; Operators cannot initiate chat with another Operator', async () => {
      const contactsRes = await request(app)
        .get('/api/v1/chat/contacts')
        .set('Authorization', `Bearer ${agentMatotoToken}`);

      expect(contactsRes.statusCode).toBe(200);
      expect(Array.isArray(contactsRes.body.data)).toBe(true);
      expect(contactsRes.body.data.every((c) => c.isResponsible === true)).toBe(true);
      expect(contactsRes.body.data.some((c) => c.id === chefKaloumUser.id)).toBe(true);

      // Operator -> Operator forbidden (403)
      const opToOpAttempt = await request(app)
        .post('/api/v1/chat/conversations')
        .set('Authorization', `Bearer ${agentMatotoToken}`)
        .send({
          recipientUserId: syndicatMatotoUser.id,
          initialMessage: 'Message privé non autorisé entre opérateurs',
        });
      expect(opToOpAttempt.statusCode).toBe(403);
      expect(opToOpAttempt.body.code).toBe('FORBIDDEN_RECIPIENT_ROLE');
    });

    it('Operator starts conversation with CHEF_SERVICE with validated JPEG photo attachment + rejects spoofed payload', async () => {
      // Spoofed/corrupted binary payload MUST be rejected
      const badRes = await request(app)
        .post('/api/v1/chat/conversations')
        .set('Authorization', `Bearer ${agentMatotoToken}`)
        .send({
          recipientUserId: chefKaloumUser.id,
          subject: 'Demande assistance pièce invalide',
          initialMessage: 'Test spoof',
          attachments: [
            {
              originalName: 'virus.exe',
              mimeType: 'image/jpeg',
              base64Data: Buffer.from('MZ_FAKE_EXECUTABLE').toString('base64'),
            },
          ],
        });
      expect(badRes.statusCode).toBe(400);

      const sha256 = crypto.createHash('sha256').update(validJpegBuffer).digest('hex');
      const createRes = await request(app)
        .post('/api/v1/chat/conversations')
        .set('Authorization', `Bearer ${agentMatotoToken}`)
        .send({
          recipientUserId: chefKaloumUser.id,
          subject: `Assistance Terrain ${runSuffix}`,
          communeId: gbessiaCommune.id,
          initialMessage: 'Bonjour Chef, voici la photo du véhicule bloqué sur site.',
          attachments: [
            {
              originalName: 'vehicule-blocage.jpg',
              mimeType: 'image/jpeg',
              base64Data: validJpegBase64,
              fileHashSha256: sha256,
            },
          ],
        });

      expect(createRes.statusCode).toBe(201);
      expect(createRes.body.success).toBe(true);
      const { conversation, initialMessage } = createRes.body.data;
      expect(conversation.id).toBeTruthy();
      expect(conversation.operatorUserId).toBe(agentMatotoUser.id);
      expect(conversation.responsibleUserId).toBe(chefKaloumUser.id);
      expect(initialMessage.senderName).toBe(`${agentMatotoUser.firstName} ${agentMatotoUser.lastName}`);
      expect(initialMessage.senderRole).toBe('AGENT_TERRAIN');
      expect(initialMessage.attachments.length).toBe(1);
      expect(initialMessage.isReadByRecipient).toBe(false);

      conversationId = conversation.id;
      uploadedAttachmentId = initialMessage.attachments[0].id;
      createdConversationIds.push(conversationId);
    });

    it('Unread summary shows 1 unread for CHEF_SERVICE; marking read flips read receipt; PDF reply works', async () => {
      // Unread count for CHEF_SERVICE
      const unreadBefore = await request(app)
        .get('/api/v1/chat/unread-summary')
        .set('Authorization', `Bearer ${chefKaloumToken}`);
      expect(unreadBefore.statusCode).toBe(200);
      expect(unreadBefore.body.data.unreadMessages).toBeGreaterThanOrEqual(1);

      // CHEF_SERVICE opens conversation & marks as read
      const detailRes = await request(app)
        .get(`/api/v1/chat/conversations/${conversationId}/messages`)
        .set('Authorization', `Bearer ${chefKaloumToken}`);
      expect(detailRes.statusCode).toBe(200);
      expect(detailRes.body.data.messages.length).toBe(1);

      const markRes = await request(app)
        .post(`/api/v1/chat/conversations/${conversationId}/read`)
        .set('Authorization', `Bearer ${chefKaloumToken}`)
        .send({});
      expect(markRes.statusCode).toBe(200);
      expect(markRes.body.data.markedCount).toBeGreaterThanOrEqual(1);

      // Sender (Agent) now sees isReadByRecipient === true and streams their uploaded JPEG
      const agentDetail = await request(app)
        .get(`/api/v1/chat/conversations/${conversationId}/messages`)
        .set('Authorization', `Bearer ${agentMatotoToken}`);
      expect(agentDetail.statusCode).toBe(200);
      expect(agentDetail.body.data.messages[0].isReadByRecipient).toBe(true);

      const imgStream = await request(app)
        .get(`/api/v1/chat/attachments/${uploadedAttachmentId}`)
        .set('Authorization', `Bearer ${chefKaloumToken}`);
      expect(imgStream.statusCode).toBe(200);
      expect(imgStream.headers['content-type']).toBe('image/jpeg');

      // CHEF_SERVICE replies with an attached PDF authorization
      const replyRes = await request(app)
        .post(`/api/v1/chat/conversations/${conversationId}/messages`)
        .set('Authorization', `Bearer ${chefKaloumToken}`)
        .send({
          body: 'Bien reçu, veuillez consulter le document justificatif ci-joint.',
          attachments: [
            {
              originalName: 'autorisation-temporaire.pdf',
              mimeType: 'application/pdf',
              base64Data: validPdfBase64,
            },
          ],
        });
      expect(replyRes.statusCode).toBe(201);
      expect(replyRes.body.data.senderRole).toBe('CHEF_SERVICE');
      expect(replyRes.body.data.attachments[0].mimeType).toBe('application/pdf');
    });

    it('Strictly protects conversation privacy: other operator (SYNDICAT) gets 403 on thread, send, attachment & never sees thread in list', async () => {
      const [listRes, detailRes, sendRes, readRes, attRes] = await Promise.all([
        request(app)
          .get('/api/v1/chat/conversations')
          .set('Authorization', `Bearer ${syndicatMatotoToken}`),
        request(app)
          .get(`/api/v1/chat/conversations/${conversationId}/messages`)
          .set('Authorization', `Bearer ${syndicatMatotoToken}`),
        request(app)
          .post(`/api/v1/chat/conversations/${conversationId}/messages`)
          .set('Authorization', `Bearer ${syndicatMatotoToken}`)
          .send({ body: 'Tentative intrusion' }),
        request(app)
          .post(`/api/v1/chat/conversations/${conversationId}/read`)
          .set('Authorization', `Bearer ${syndicatMatotoToken}`)
          .send({}),
        request(app)
          .get(`/api/v1/chat/attachments/${uploadedAttachmentId}`)
          .set('Authorization', `Bearer ${syndicatMatotoToken}`),
      ]);

      expect(listRes.statusCode).toBe(200);
      expect(listRes.body.data.items.some((c) => c.id === conversationId)).toBe(false);

      expect(detailRes.statusCode).toBe(403);
      expect(detailRes.body.code).toBe('FORBIDDEN_CONVERSATION_ACCESS');
      expect(sendRes.statusCode).toBe(403);
      expect(readRes.statusCode).toBe(403);
      expect(attRes.statusCode).toBe(403);

      // Verify denied access attempt was audited
      const auditDenied = await prisma.auditLog.findFirst({
        where: {
          actorId: syndicatMatotoUser.id,
          action: 'CHAT_ACCESS_DENIED',
          targetRecordId: conversationId,
        },
      });
      expect(auditDenied).toBeTruthy();
      expect(auditDenied.outcome).toBe('DENIED');
    });

    it('Responsible can mark RESOLVED / CLOSED (blocking messages until reopened) & DIRECTOR has supervision access', async () => {
      // Operator cannot close conversation
      const opClose = await request(app)
        .patch(`/api/v1/chat/conversations/${conversationId}/status`)
        .set('Authorization', `Bearer ${agentMatotoToken}`)
        .send({ status: 'CLOSED' });
      expect(opClose.statusCode).toBe(403);

      // Responsible closes conversation
      const chefClose = await request(app)
        .patch(`/api/v1/chat/conversations/${conversationId}/status`)
        .set('Authorization', `Bearer ${chefKaloumToken}`)
        .send({ status: 'CLOSED', reason: 'Problème résolu sur le terrain' });
      expect(chefClose.statusCode).toBe(200);
      expect(chefClose.body.data.status).toBe('CLOSED');

      // Sending while CLOSED returns 400 CONVERSATION_CLOSED
      const sendClosed = await request(app)
        .post(`/api/v1/chat/conversations/${conversationId}/messages`)
        .set('Authorization', `Bearer ${agentMatotoToken}`)
        .send({ body: 'Message après clôture' });
      expect(sendClosed.statusCode).toBe(400);
      expect(sendClosed.body.code).toBe('CONVERSATION_CLOSED');

      // DIRECTOR can view and reopen the conversation cleanly
      const dirReopen = await request(app)
        .patch(`/api/v1/chat/conversations/${conversationId}/status`)
        .set('Authorization', `Bearer ${directorToken}`)
        .send({ status: 'OPEN', reason: 'Suivi complémentaire requis' });
      expect(dirReopen.statusCode).toBe(200);
      expect(dirReopen.body.data.status).toBe('OPEN');

      // Audit logs captured conversation & status operations
      const chatAudits = await prisma.auditLog.findMany({
        where: { targetModule: 'CHAT', actorId: { in: [agentMatotoUser.id, chefKaloumUser.id, directorUser.id] } },
      });
      expect(chatAudits.length).toBeGreaterThanOrEqual(4);
    });

    it('IT Global Governance inspects conversation/chatMessage modules safely', async () => {
      const inspectRes = await request(app)
        .post('/api/v1/it/global-data/conversation/inspect')
        .set('Authorization', `Bearer ${itToken}`)
        .send({ ids: [conversationId] });
      expect(inspectRes.statusCode).toBe(200);
      expect(Array.isArray(inspectRes.body.data.items)).toBe(true);
      expect(inspectRes.body.data.items[0].id).toBe(conversationId);
    });
  });
});
