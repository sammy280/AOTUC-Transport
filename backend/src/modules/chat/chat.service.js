import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import prisma from '../../utils/prisma.js';
import { AppError } from '../../middlewares/errorHandler.js';
import DocumentStorageService from '../../services/documentStorageService.js';
import SocketService from '../../services/socketService.js';
import { recordAuditEvent } from '../../utils/auditHelper.js';
import logger from '../../utils/logger.js';

export const OPERATOR_ROLES = ['AGENT_TERRAIN', 'SYNDICAT', 'DISTRIBUTEUR', 'AUTHORITY'];
export const RESPONSIBLE_ROLES = ['CHEF_SERVICE', 'DIRECTOR', 'SUPER_ADMIN', 'IT'];
export const MANAGER_ROLES = ['DIRECTOR', 'SUPER_ADMIN', 'IT'];

const CHAT_STORAGE_DIR = path.resolve(process.env.STORAGE_DIR || './storage/chat');
const MAX_ATTACHMENTS_PER_MESSAGE = 5;

const USER_PUBLIC_SELECT = {
  id: true,
  firstName: true,
  lastName: true,
  email: true,
  phoneNumber: true,
  jobTitle: true,
  commune: { select: { id: true, code: true, name: true } },
  roles: { include: { role: { select: { name: true, labelFr: true } } } },
};

function hasAnyRole(user, allowedRoles) {
  const roles = user?.roles || [];
  return roles.some((r) => allowedRoles.includes(r));
}

function getPrimaryRoleName(userRecord) {
  if (!userRecord?.roles || userRecord.roles.length === 0) return 'AGENT_TERRAIN';
  const names = userRecord.roles.map((ur) => ur.role?.name || ur).filter(Boolean);
  for (const r of RESPONSIBLE_ROLES) {
    if (names.includes(r)) return r;
  }
  return names[0] || 'AGENT_TERRAIN';
}

function getPrimaryRoleLabel(userRecord) {
  if (!userRecord?.roles || userRecord.roles.length === 0) return 'Utilisateur AOTUC';
  const primaryName = getPrimaryRoleName(userRecord);
  const match = userRecord.roles.find((ur) => ur.role?.name === primaryName);
  return match?.role?.labelFr || primaryName;
}

function formatUserBadge(u) {
  if (!u) return null;
  const roleNames = (u.roles || []).map((ur) => ur.role?.name).filter(Boolean);
  return {
    id: u.id,
    fullName: `${u.firstName} ${u.lastName}`.trim(),
    firstName: u.firstName,
    lastName: u.lastName,
    email: u.email,
    phoneNumber: u.phoneNumber,
    jobTitle: u.jobTitle,
    communeName: u.commune?.name || null,
    communeCode: u.commune?.code || null,
    primaryRole: getPrimaryRoleName(u),
    roleLabel: getPrimaryRoleLabel(u),
    roles: roleNames,
    isResponsible: roleNames.some((r) => RESPONSIBLE_ROLES.includes(r)),
  };
}

function formatAttachmentMeta(att) {
  return {
    id: att.id,
    messageId: att.messageId,
    conversationId: att.conversationId,
    originalName: att.originalName,
    mimeType: att.mimeType,
    fileSizeBytes: att.fileSizeBytes,
    fileHashSha256: att.fileHashSha256,
    isImage: att.mimeType.startsWith('image/'),
    downloadUrl: `/api/v1/chat/attachments/${att.id}`,
    createdAt: att.createdAt,
  };
}

function formatMessage(msg, viewerUser, conv) {
  const viewerIsOperator = conv.operatorUserId === viewerUser.id;
  const senderIsOperator = msg.senderId === conv.operatorUserId;
  const isMine = msg.senderId === viewerUser.id;
  const isReadByRecipient = senderIsOperator
    ? Boolean(msg.readByResponsibleAt)
    : Boolean(msg.readByOperatorAt);
  const isReadByViewer = isMine
    ? true
    : viewerIsOperator
      ? Boolean(msg.readByOperatorAt)
      : Boolean(msg.readByResponsibleAt);

  return {
    id: msg.id,
    conversationId: msg.conversationId,
    senderId: msg.senderId,
    senderName: msg.senderName,
    senderRole: msg.senderRole,
    body: msg.body,
    isSystemMessage: msg.isSystemMessage,
    isMine,
    isReadByRecipient,
    isReadByViewer,
    readByOperatorAt: msg.readByOperatorAt,
    readByResponsibleAt: msg.readByResponsibleAt,
    createdAt: msg.createdAt,
    attachments: (msg.attachments || []).map(formatAttachmentMeta),
  };
}

function assertConversationAccess(conv, actorUser) {
  if (!conv) {
    throw new AppError('Conversation introuvable.', 404, 'CONVERSATION_NOT_FOUND');
  }
  const isParticipant =
    conv.operatorUserId === actorUser.id || conv.responsibleUserId === actorUser.id;
  const isManager = hasAnyRole(actorUser, MANAGER_ROLES);

  if (!isParticipant && !isManager) {
    throw new AppError(
      'Accès refusé. Vous n êtes pas autorisé à consulter ou modifier cette conversation privée.',
      403,
      'FORBIDDEN_CONVERSATION_ACCESS'
    );
  }
}

function prepareAttachmentPayload(rawInput, actorUser = null) {
  let fileBuffer;
  let originalName = rawInput.originalName || 'piece-jointe';
  let declaredMime = rawInput.mimeType || 'application/octet-stream';
  let expectedSha256 = rawInput.fileHashSha256 || null;

  if (rawInput.buffer && Buffer.isBuffer(rawInput.buffer)) {
    fileBuffer = rawInput.buffer;
    originalName = rawInput.originalname || originalName;
    declaredMime = rawInput.mimetype || declaredMime;
  } else if (rawInput.base64Data && String(rawInput.base64Data).trim()) {
    const cleanBase64 = String(rawInput.base64Data).replace(/^data:[^;]+;base64,/, '');
    fileBuffer = Buffer.from(cleanBase64, 'base64');
  } else {
    throw new AppError('Fichier pièce jointe vide ou invalide.', 400, 'INVALID_ATTACHMENT');
  }

  const sha256 = DocumentStorageService.validateFileBuffer({
    fileBuffer,
    declaredMime,
    originalName,
    expectedSha256,
    uploadedByUserId: actorUser?.id || null,
  });

  const ext =
    declaredMime === 'application/pdf'
      ? 'pdf'
      : declaredMime === 'image/png'
        ? 'png'
        : 'jpg';
  const fileName = `${crypto.randomUUID()}.${ext}`;
  const dataUri = `data:${declaredMime};base64,${fileBuffer.toString('base64')}`;

  try {
    if (!fs.existsSync(CHAT_STORAGE_DIR)) {
      fs.mkdirSync(CHAT_STORAGE_DIR, { recursive: true });
    }
    fs.writeFileSync(path.join(CHAT_STORAGE_DIR, fileName), fileBuffer);
  } catch (err) {
    logger.warn('Best-effort chat disk write skipped (DB storage intact)', { error: err.message });
  }

  return {
    fileName,
    originalName: String(originalName).slice(0, 180),
    mimeType: declaredMime,
    fileSizeBytes: fileBuffer.length,
    storagePath: dataUri,
    fileHashSha256: sha256,
  };
}

function countUnreadForViewer(messages = [], viewerUser, conv) {
  const viewerIsOperator = conv.operatorUserId === viewerUser.id;
  return messages.filter((m) => {
    if (m.senderId === viewerUser.id || m.isSystemMessage) return false;
    return viewerIsOperator ? !m.readByOperatorAt : !m.readByResponsibleAt;
  }).length;
}

function formatConversationSummary(conv, viewerUser) {
  const unreadCount = countUnreadForViewer(conv.messages || [], viewerUser, conv);
  return {
    id: conv.id,
    subject: conv.subject,
    status: conv.status,
    operatorUserId: conv.operatorUserId,
    responsibleUserId: conv.responsibleUserId,
    operator: formatUserBadge(conv.operatorUser),
    responsible: formatUserBadge(conv.responsibleUser),
    commune: conv.commune ? { id: conv.commune.id, code: conv.commune.code, name: conv.commune.name } : null,
    lastMessageAt: conv.lastMessageAt,
    lastMessagePreview: conv.lastMessagePreview,
    unreadCount,
    totalMessages: conv._count?.messages ?? (conv.messages ? conv.messages.length : 0),
    createdAt: conv.createdAt,
    updatedAt: conv.updatedAt,
    closedAt: conv.closedAt,
  };
}

export class ChatService {
  /**
   * Lists eligible counterpart contacts:
   * - Operators see AOTUC Responsibles (CHEF_SERVICE, DIRECTOR, SUPER_ADMIN, IT)
   * - Responsibles see Operators (and other Responsibles for coordination/reassignment)
   */
  static async listContacts(actorUser) {
    const isResponsible = hasAnyRole(actorUser, RESPONSIBLE_ROLES);
    const targetRoles = isResponsible
      ? [...OPERATOR_ROLES, ...RESPONSIBLE_ROLES]
      : RESPONSIBLE_ROLES;

    const users = await prisma.user.findMany({
      where: {
        id: { not: actorUser.id },
        isActive: true,
        isArchived: false,
        accountStatus: 'ACTIVE',
        roles: {
          some: {
            role: { name: { in: targetRoles } },
          },
        },
      },
      select: USER_PUBLIC_SELECT,
      orderBy: [{ firstName: 'asc' }, { lastName: 'asc' }],
    });

    return users.map(formatUserBadge);
  }

  /**
   * Creates or starts a conversation between an Operator and an AOTUC Responsible.
   */
  static async createConversation(
    actorUser,
    { recipientUserId, responsibleUserId, operatorUserId, subject = null, communeId = null, initialMessage = null, files = [], base64Attachments = [] } = {},
    reqMeta = {}
  ) {
    const actorIsResponsible = hasAnyRole(actorUser, RESPONSIBLE_ROLES);
    const targetId = recipientUserId || (actorIsResponsible ? operatorUserId || responsibleUserId : responsibleUserId);

    if (!targetId) {
      throw new AppError(
        'Veuillez sélectionner le destinataire de la conversation.',
        400,
        'RECIPIENT_REQUIRED'
      );
    }

    if (targetId === actorUser.id) {
      throw new AppError(
        'Vous ne pouvez pas démarrer une conversation avec vous-même.',
        400,
        'SELF_CONVERSATION_FORBIDDEN'
      );
    }

    const targetUser = await prisma.user.findFirst({
      where: {
        id: targetId,
        isActive: true,
        isArchived: false,
      },
      select: USER_PUBLIC_SELECT,
    });

    if (!targetUser) {
      throw new AppError('Destinataire introuvable ou compte inactif.', 404, 'RECIPIENT_NOT_FOUND');
    }

    const targetRoles = targetUser.roles.map((r) => r.role?.name).filter(Boolean);
    const targetIsResponsible = targetRoles.some((r) => RESPONSIBLE_ROLES.includes(r));

    if (!actorIsResponsible && !targetIsResponsible) {
      throw new AppError(
        'Un opérateur doit adresser sa conversation à un responsable AOTUC (Chef des Agents, Directeur, Super Admin ou IT).',
        403,
        'FORBIDDEN_RECIPIENT_ROLE'
      );
    }

    const resolvedOperatorId = actorIsResponsible && !targetIsResponsible ? targetUser.id : actorUser.id;
    const resolvedResponsibleId = actorIsResponsible && !targetIsResponsible ? actorUser.id : targetUser.id;

    // Validate optional initial attachments before opening transaction
    const preparedAttachments = [];
    const combinedInputs = [...(files || []), ...(base64Attachments || [])];
    if (combinedInputs.length > MAX_ATTACHMENTS_PER_MESSAGE) {
      throw new AppError(
        `Maximum ${MAX_ATTACHMENTS_PER_MESSAGE} pièces jointes par message.`,
        400,
        'TOO_MANY_ATTACHMENTS'
      );
    }
    for (const item of combinedInputs) {
      preparedAttachments.push(prepareAttachmentPayload(item, actorUser));
    }

    const cleanBody = initialMessage ? String(initialMessage).trim() : '';
    const cleanSubject = subject ? String(subject).trim().slice(0, 160) : null;

    let resolvedCommuneId = communeId || actorUser.communeId || targetUser.commune?.id || null;
    if (resolvedCommuneId) {
      const c = await prisma.commune.findFirst({
        where: { OR: [{ id: resolvedCommuneId }, { name: { equals: resolvedCommuneId, mode: 'insensitive' } }, { code: { equals: resolvedCommuneId, mode: 'insensitive' } }] },
        select: { id: true },
      });
      resolvedCommuneId = c ? c.id : null;
    }

    const actorProfile = await prisma.user.findUnique({
      where: { id: actorUser.id },
      select: USER_PUBLIC_SELECT,
    });
    const senderBadge = formatUserBadge(actorProfile);
    const now = new Date();

    const created = await prisma.$transaction(async (tx) => {
      const previewText = cleanBody
        ? cleanBody.slice(0, 140)
        : preparedAttachments.length > 0
          ? `[${preparedAttachments.length} pièce(s) jointe(s)]`
          : cleanSubject || 'Nouvelle conversation';

      const conv = await tx.conversation.create({
        data: {
          subject: cleanSubject,
          status: 'OPEN',
          operatorUserId: resolvedOperatorId,
          responsibleUserId: resolvedResponsibleId,
          communeId: resolvedCommuneId,
          lastMessageAt: now,
          lastMessagePreview: previewText,
        },
        include: {
          operatorUser: { select: USER_PUBLIC_SELECT },
          responsibleUser: { select: USER_PUBLIC_SELECT },
          commune: true,
        },
      });

      let firstMessage = null;
      if (cleanBody || preparedAttachments.length > 0) {
        const senderIsOp = resolvedOperatorId === actorUser.id;
        firstMessage = await tx.chatMessage.create({
          data: {
            conversationId: conv.id,
            senderId: actorUser.id,
            senderName: senderBadge.fullName,
            senderRole: senderBadge.primaryRole,
            body: cleanBody || null,
            readByOperatorAt: senderIsOp ? now : null,
            readByResponsibleAt: senderIsOp ? null : now,
            attachments: preparedAttachments.length
              ? {
                  create: preparedAttachments.map((att) => ({
                    ...att,
                    conversationId: conv.id,
                    uploadedByUserId: actorUser.id,
                  })),
                }
              : undefined,
          },
          include: { attachments: true },
        });
      }

      return { conv, firstMessage };
    });

    await recordAuditEvent({
      actorId: actorUser.id,
      actorRole: senderBadge?.primaryRole,
      action: 'CHAT_CONVERSATION_CREATED',
      targetModule: 'CHAT',
      targetEntityType: 'conversation',
      targetRecordId: created.conv.id,
      communeId: resolvedCommuneId,
      newValues: {
        subject: cleanSubject,
        operatorUserId: resolvedOperatorId,
        responsibleUserId: resolvedResponsibleId,
        hasInitialMessage: Boolean(created.firstMessage),
      },
      ipAddress: reqMeta.ipAddress,
      userAgent: reqMeta.userAgent,
    });

    const summaryForRecipient = formatConversationSummary(
      { ...created.conv, messages: created.firstMessage ? [created.firstMessage] : [], _count: { messages: created.firstMessage ? 1 : 0 } },
      { id: targetUser.id }
    );
    const formattedMsg = created.firstMessage
      ? formatMessage(created.firstMessage, actorUser, created.conv)
      : null;

    SocketService.emitChatUserEvent(
      [resolvedOperatorId, resolvedResponsibleId],
      'chat:conversation_created',
      {
        conversation: summaryForRecipient,
        message: formattedMsg,
      }
    );

    if (formattedMsg) {
      SocketService.emitChatUserEvent([targetUser.id], 'chat:new_message_notification', {
        conversationId: created.conv.id,
        subject: created.conv.subject,
        senderId: actorUser.id,
        senderName: senderBadge.fullName,
        senderRole: senderBadge.roleLabel,
        preview: created.conv.lastMessagePreview,
        createdAt: formattedMsg.createdAt,
      });
    }

    return {
      conversation: formatConversationSummary(
        { ...created.conv, messages: created.firstMessage ? [created.firstMessage] : [], _count: { messages: created.firstMessage ? 1 : 0 } },
        actorUser
      ),
      initialMessage: formattedMsg,
    };
  }

  /**
   * Lists conversations accessible to the user, with unread counts and filters.
   */
  static async listConversations(
    actorUser,
    { status = 'ALL', search = '', unreadOnly = false, scope = 'default', page = 1, limit = 30 } = {}
  ) {
    const safePage = Math.max(1, Number(page) || 1);
    const safeLimit = Math.min(100, Math.max(1, Number(limit) || 30));
    const skip = (safePage - 1) * safeLimit;

    const isManager = hasAnyRole(actorUser, MANAGER_ROLES);
    const where = {};

    if (!isManager || scope === 'mine') {
      where.OR = [
        { operatorUserId: actorUser.id },
        { responsibleUserId: actorUser.id },
      ];
    }

    if (status && status !== 'ALL') {
      where.status = status;
    }

    if (search && String(search).trim()) {
      const q = String(search).trim();
      where.AND = [
        ...(where.AND || []),
        {
          OR: [
            { subject: { contains: q, mode: 'insensitive' } },
            { lastMessagePreview: { contains: q, mode: 'insensitive' } },
            { operatorUser: { firstName: { contains: q, mode: 'insensitive' } } },
            { operatorUser: { lastName: { contains: q, mode: 'insensitive' } } },
            { responsibleUser: { firstName: { contains: q, mode: 'insensitive' } } },
            { responsibleUser: { lastName: { contains: q, mode: 'insensitive' } } },
          ],
        },
      ];
    }

    const [totalRaw, rows] = await Promise.all([
      prisma.conversation.count({ where }),
      prisma.conversation.findMany({
        where,
        include: {
          operatorUser: { select: USER_PUBLIC_SELECT },
          responsibleUser: { select: USER_PUBLIC_SELECT },
          commune: true,
          _count: { select: { messages: true } },
          messages: {
            select: {
              id: true,
              senderId: true,
              isSystemMessage: true,
              readByOperatorAt: true,
              readByResponsibleAt: true,
            },
          },
        },
        orderBy: { lastMessageAt: 'desc' },
        skip: unreadOnly ? 0 : skip,
        take: unreadOnly ? 200 : safeLimit,
      }),
    ]);

    let summaries = rows.map((row) => formatConversationSummary(row, actorUser));
    const totalUnreadMessages = summaries.reduce((acc, c) => acc + c.unreadCount, 0);
    const unreadConversations = summaries.filter((c) => c.unreadCount > 0).length;

    if (unreadOnly) {
      summaries = summaries.filter((c) => c.unreadCount > 0);
    }

    return {
      items: summaries,
      unreadSummary: {
        unreadMessages: totalUnreadMessages,
        unreadConversations,
      },
      pagination: {
        page: safePage,
        limit: safeLimit,
        total: unreadOnly ? summaries.length : totalRaw,
        totalPages: Math.ceil((unreadOnly ? summaries.length : totalRaw) / safeLimit) || 1,
      },
    };
  }

  /**
   * Lightweight unread counters for Navbar / Bottom Navigation badges.
   */
  static async getUnreadSummary(actorUser) {
    const isManager = hasAnyRole(actorUser, MANAGER_ROLES);
    const where = isManager
      ? {}
      : { OR: [{ operatorUserId: actorUser.id }, { responsibleUserId: actorUser.id }] };

    const conversations = await prisma.conversation.findMany({
      where,
      select: {
        id: true,
        operatorUserId: true,
        responsibleUserId: true,
        messages: {
          where: {
            senderId: { not: actorUser.id },
            isSystemMessage: false,
          },
          select: {
            id: true,
            senderId: true,
            isSystemMessage: true,
            readByOperatorAt: true,
            readByResponsibleAt: true,
          },
        },
      },
    });

    let unreadMessages = 0;
    let unreadConversations = 0;
    for (const c of conversations) {
      const count = countUnreadForViewer(c.messages, actorUser, c);
      if (count > 0) {
        unreadMessages += count;
        unreadConversations += 1;
      }
    }

    return { unreadMessages, unreadConversations };
  }

  /**
   * Fetches full conversation header + chronological messages.
   */
  static async getConversationDetail(actorUser, conversationId, reqMeta = {}) {
    const conv = await prisma.conversation.findUnique({
      where: { id: conversationId },
      include: {
        operatorUser: { select: USER_PUBLIC_SELECT },
        responsibleUser: { select: USER_PUBLIC_SELECT },
        commune: true,
        _count: { select: { messages: true } },
        messages: {
          orderBy: { createdAt: 'asc' },
          include: { attachments: true },
        },
      },
    });

    try {
      assertConversationAccess(conv, actorUser);
    } catch (err) {
      if (err.code === 'FORBIDDEN_CONVERSATION_ACCESS') {
        await recordAuditEvent({
          actorId: actorUser.id,
          actorRole: actorUser.roles?.[0],
          action: 'CHAT_ACCESS_DENIED',
          targetModule: 'CHAT',
          targetEntityType: 'conversation',
          targetRecordId: conversationId,
          outcome: 'DENIED',
          ipAddress: reqMeta.ipAddress,
          userAgent: reqMeta.userAgent,
        });
      }
      throw err;
    }

    return {
      conversation: formatConversationSummary(conv, actorUser),
      messages: conv.messages.map((m) => formatMessage(m, actorUser, conv)),
    };
  }

  /**
   * Sends a message (with optional validated photo/PDF attachments) into a conversation.
   */
  static async sendMessage(
    actorUser,
    conversationId,
    { body = null, files = [], base64Attachments = [] } = {},
    reqMeta = {}
  ) {
    const conv = await prisma.conversation.findUnique({
      where: { id: conversationId },
      include: {
        operatorUser: { select: USER_PUBLIC_SELECT },
        responsibleUser: { select: USER_PUBLIC_SELECT },
        commune: true,
      },
    });

    assertConversationAccess(conv, actorUser);

    if (conv.status === 'CLOSED') {
      throw new AppError(
        'Cette conversation est clôturée. Un responsable AOTUC doit la rouvrir avant d envoyer un nouveau message.',
        400,
        'CONVERSATION_CLOSED'
      );
    }

    const cleanBody = body ? String(body).trim() : '';
    const combinedInputs = [...(files || []), ...(base64Attachments || [])];
    if (!cleanBody && combinedInputs.length === 0) {
      throw new AppError(
        'Le message doit contenir un texte ou au moins une pièce jointe.',
        400,
        'EMPTY_MESSAGE'
      );
    }

    if (combinedInputs.length > MAX_ATTACHMENTS_PER_MESSAGE) {
      throw new AppError(
        `Maximum ${MAX_ATTACHMENTS_PER_MESSAGE} pièces jointes par message.`,
        400,
        'TOO_MANY_ATTACHMENTS'
      );
    }

    const preparedAttachments = combinedInputs.map((item) =>
      prepareAttachmentPayload(item, actorUser)
    );
    const actorProfile = await prisma.user.findUnique({
      where: { id: actorUser.id },
      select: USER_PUBLIC_SELECT,
    });
    const senderBadge = formatUserBadge(actorProfile);
    const now = new Date();
    const senderIsOperator = conv.operatorUserId === actorUser.id;
    const preview = cleanBody
      ? cleanBody.slice(0, 140)
      : `[${preparedAttachments.length} pièce(s) jointe(s)]`;

    const createdMsg = await prisma.$transaction(async (tx) => {
      const msg = await tx.chatMessage.create({
        data: {
          conversationId: conv.id,
          senderId: actorUser.id,
          senderName: senderBadge.fullName,
          senderRole: senderBadge.primaryRole,
          body: cleanBody || null,
          readByOperatorAt: senderIsOperator ? now : null,
          readByResponsibleAt: senderIsOperator ? null : now,
          attachments: preparedAttachments.length
            ? {
                create: preparedAttachments.map((att) => ({
                  ...att,
                  conversationId: conv.id,
                  uploadedByUserId: actorUser.id,
                })),
              }
            : undefined,
        },
        include: { attachments: true },
      });

      await tx.conversation.update({
        where: { id: conv.id },
        data: {
          lastMessageAt: now,
          lastMessagePreview: preview,
          ...(conv.status === 'RESOLVED' ? { status: 'OPEN' } : {}),
        },
      });

      return msg;
    });

    await recordAuditEvent({
      actorId: actorUser.id,
      actorRole: senderBadge.primaryRole,
      action: preparedAttachments.length > 0 ? 'CHAT_ATTACHMENT_UPLOADED' : 'CHAT_MESSAGE_SENT',
      targetModule: 'CHAT',
      targetEntityType: 'chat_message',
      targetRecordId: createdMsg.id,
      communeId: conv.communeId,
      newValues: {
        conversationId: conv.id,
        attachmentsCount: preparedAttachments.length,
        hasBody: Boolean(cleanBody),
      },
      ipAddress: reqMeta.ipAddress,
      userAgent: reqMeta.userAgent,
    });

    const recipientUserId = senderIsOperator ? conv.responsibleUserId : conv.operatorUserId;
    const msgForSender = formatMessage(createdMsg, actorUser, conv);
    const msgForRecipient = formatMessage(createdMsg, { id: recipientUserId }, conv);

    SocketService.emitChatUserEvent([actorUser.id], 'chat:message_created', {
      conversationId: conv.id,
      message: msgForSender,
    });
    SocketService.emitChatUserEvent([recipientUserId], 'chat:message_created', {
      conversationId: conv.id,
      message: msgForRecipient,
    });
    SocketService.emitChatUserEvent([recipientUserId], 'chat:new_message_notification', {
      conversationId: conv.id,
      subject: conv.subject,
      senderId: actorUser.id,
      senderName: senderBadge.fullName,
      senderRole: senderBadge.roleLabel,
      preview,
      createdAt: createdMsg.createdAt,
    });

    return msgForSender;
  }

  /**
   * Marks unread messages in a conversation as read by the current participant.
   */
  static async markAsRead(actorUser, conversationId) {
    const conv = await prisma.conversation.findUnique({
      where: { id: conversationId },
      select: { id: true, operatorUserId: true, responsibleUserId: true },
    });

    assertConversationAccess(conv, actorUser);

    const viewerIsOperator = conv.operatorUserId === actorUser.id;
    const now = new Date();

    const updateResult = await prisma.chatMessage.updateMany({
      where: {
        conversationId: conv.id,
        senderId: { not: actorUser.id },
        ...(viewerIsOperator ? { readByOperatorAt: null } : { readByResponsibleAt: null }),
      },
      data: viewerIsOperator ? { readByOperatorAt: now } : { readByResponsibleAt: now },
    });

    if (updateResult.count > 0) {
      const otherPartyId = viewerIsOperator ? conv.responsibleUserId : conv.operatorUserId;
      SocketService.emitChatUserEvent([otherPartyId, actorUser.id], 'chat:messages_read', {
        conversationId: conv.id,
        readByUserId: actorUser.id,
        readAt: now.toISOString(),
        markedCount: updateResult.count,
      });
    }

    return {
      conversationId: conv.id,
      markedCount: updateResult.count,
      readAt: now.toISOString(),
    };
  }

  /**
   * Responsible management action: update status (OPEN | RESOLVED | CLOSED) or reassign responsible.
   */
  static async updateConversationStatus(
    actorUser,
    conversationId,
    { status, responsibleUserId, reason = null } = {},
    reqMeta = {}
  ) {
    if (!hasAnyRole(actorUser, RESPONSIBLE_ROLES)) {
      throw new AppError(
        'Action réservée aux responsables AOTUC.',
        403,
        'FORBIDDEN_ROLE'
      );
    }

    const conv = await prisma.conversation.findUnique({
      where: { id: conversationId },
      include: {
        operatorUser: { select: USER_PUBLIC_SELECT },
        responsibleUser: { select: USER_PUBLIC_SELECT },
        commune: true,
      },
    });
    assertConversationAccess(conv, actorUser);

    const updateData = {};
    if (status) {
      if (!['OPEN', 'RESOLVED', 'CLOSED'].includes(status)) {
        throw new AppError('Statut de conversation invalide (OPEN, RESOLVED, CLOSED).', 400, 'INVALID_STATUS');
      }
      updateData.status = status;
      updateData.closedAt = status === 'CLOSED' ? new Date() : null;
      updateData.closedByUserId = status === 'CLOSED' ? actorUser.id : null;
    }

    if (responsibleUserId && responsibleUserId !== conv.responsibleUserId) {
      const newResp = await prisma.user.findFirst({
        where: {
          id: responsibleUserId,
          isActive: true,
          isArchived: false,
          roles: { some: { role: { name: { in: RESPONSIBLE_ROLES } } } },
        },
      });
      if (!newResp) {
        throw new AppError('Nouveau responsable AOTUC introuvable ou inéligible.', 404, 'RESPONSIBLE_NOT_FOUND');
      }
      updateData.responsibleUserId = responsibleUserId;
    }

    if (Object.keys(updateData).length === 0) {
      throw new AppError('Aucune mise à jour fournie.', 400, 'NO_CHANGES_PROVIDED');
    }

    const updated = await prisma.conversation.update({
      where: { id: conv.id },
      data: updateData,
      include: {
        operatorUser: { select: USER_PUBLIC_SELECT },
        responsibleUser: { select: USER_PUBLIC_SELECT },
        commune: true,
        _count: { select: { messages: true } },
      },
    });

    await recordAuditEvent({
      actorId: actorUser.id,
      actorRole: actorUser.roles?.[0],
      action: 'CHAT_CONVERSATION_STATUS_UPDATED',
      targetModule: 'CHAT',
      targetEntityType: 'conversation',
      targetRecordId: conv.id,
      previousValues: { status: conv.status, responsibleUserId: conv.responsibleUserId },
      newValues: updateData,
      reason: reason ? String(reason).trim() : null,
      ipAddress: reqMeta.ipAddress,
      userAgent: reqMeta.userAgent,
    });

    const summary = formatConversationSummary({ ...updated, messages: [] }, actorUser);
    SocketService.emitChatUserEvent(
      [conv.operatorUserId, conv.responsibleUserId, updated.responsibleUserId],
      'chat:conversation_updated',
      { conversation: summary }
    );

    return summary;
  }

  /**
   * Streams a chat attachment after enforcing strict conversation participant / manager authorization.
   */
  static async getAttachmentForStreaming(actorUser, attachmentId, reqMeta = {}) {
    const att = await prisma.chatAttachment.findUnique({
      where: { id: attachmentId },
      include: {
        conversation: {
          select: { id: true, operatorUserId: true, responsibleUserId: true },
        },
      },
    });

    if (!att) {
      throw new AppError('Pièce jointe introuvable.', 404, 'ATTACHMENT_NOT_FOUND');
    }

    try {
      assertConversationAccess(att.conversation, actorUser);
    } catch (err) {
      if (err.code === 'FORBIDDEN_CONVERSATION_ACCESS') {
        await recordAuditEvent({
          actorId: actorUser.id,
          actorRole: actorUser.roles?.[0],
          action: 'CHAT_ACCESS_DENIED',
          targetModule: 'CHAT',
          targetEntityType: 'chat_attachment',
          targetRecordId: attachmentId,
          outcome: 'DENIED',
          ipAddress: reqMeta.ipAddress,
          userAgent: reqMeta.userAgent,
        });
      }
      throw err;
    }

    let buffer = DocumentStorageService.resolveDocumentBuffer({
      storagePath: att.storagePath,
      fileName: null,
    });
    if (!buffer && att.fileName) {
      const diskPath = path.join(CHAT_STORAGE_DIR, att.fileName);
      if (fs.existsSync(diskPath)) {
        buffer = fs.readFileSync(diskPath);
      }
    }

    if (!buffer) {
      throw new AppError('Contenu binaire de la pièce jointe indisponible.', 404, 'ATTACHMENT_CONTENT_MISSING');
    }

    return {
      buffer,
      mimeType: att.mimeType,
      originalName: att.originalName,
      sizeBytes: buffer.length,
    };
  }
}

export default ChatService;
