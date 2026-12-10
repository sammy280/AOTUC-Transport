import ChatService from './chat.service.js';
import SocketService from '../../services/socketService.js';

function extractBase64Attachments(body) {
  if (Array.isArray(body?.attachments)) return body.attachments;
  if (Array.isArray(body?.base64Attachments)) return body.base64Attachments;
  return [];
}

function getReqMeta(req) {
  return {
    ipAddress: req.ip || req.connection?.remoteAddress || null,
    userAgent: req.headers['user-agent'] || null,
  };
}

export class ChatController {
  static async listContacts(req, res, next) {
    try {
      const contacts = await ChatService.listContacts(req.user);
      return res.status(200).json({ status: 'success', success: true, data: contacts });
    } catch (err) {
      next(err);
    }
  }

  static async getUnreadSummary(req, res, next) {
    try {
      const summary = await ChatService.getUnreadSummary(req.user);
      return res.status(200).json({ status: 'success', success: true, data: summary });
    } catch (err) {
      next(err);
    }
  }

  static async listConversations(req, res, next) {
    try {
      const { status, search, unreadOnly, scope, page, limit } = req.query;
      const data = await ChatService.listConversations(req.user, {
        status,
        search,
        unreadOnly: unreadOnly === 'true' || unreadOnly === '1',
        scope,
        page,
        limit,
      });
      return res.status(200).json({ status: 'success', success: true, data });
    } catch (err) {
      next(err);
    }
  }

  static async createConversation(req, res, next) {
    try {
      const { recipientUserId, responsibleUserId, operatorUserId, subject, communeId, initialMessage, message } = req.body || {};
      const data = await ChatService.createConversation(
        req.user,
        {
          recipientUserId,
          responsibleUserId,
          operatorUserId,
          subject,
          communeId,
          initialMessage: initialMessage ?? message ?? null,
          files: req.files || [],
          base64Attachments: extractBase64Attachments(req.body),
        },
        getReqMeta(req)
      );
      return res.status(201).json({ status: 'success', success: true, data });
    } catch (err) {
      next(err);
    }
  }

  static async getConversationDetail(req, res, next) {
    try {
      const data = await ChatService.getConversationDetail(req.user, req.params.id, getReqMeta(req));
      return res.status(200).json({ status: 'success', success: true, data });
    } catch (err) {
      next(err);
    }
  }

  static async sendMessage(req, res, next) {
    try {
      const data = await ChatService.sendMessage(
        req.user,
        req.params.id,
        {
          body: req.body?.body ?? req.body?.message ?? null,
          files: req.files || [],
          base64Attachments: extractBase64Attachments(req.body),
        },
        getReqMeta(req)
      );
      return res.status(201).json({ status: 'success', success: true, data });
    } catch (err) {
      next(err);
    }
  }

  static async markAsRead(req, res, next) {
    try {
      const data = await ChatService.markAsRead(req.user, req.params.id);
      return res.status(200).json({ status: 'success', success: true, data });
    } catch (err) {
      next(err);
    }
  }

  static async updateStatus(req, res, next) {
    try {
      const { status, responsibleUserId, reason } = req.body || {};
      const data = await ChatService.updateConversationStatus(
        req.user,
        req.params.id,
        { status, responsibleUserId, reason },
        getReqMeta(req)
      );
      return res.status(200).json({ status: 'success', success: true, data });
    } catch (err) {
      next(err);
    }
  }

  static async streamAttachment(req, res, next) {
    try {
      const media = await ChatService.getAttachmentForStreaming(
        req.user,
        req.params.attachmentId,
        getReqMeta(req)
      );
      res.setHeader('Content-Type', media.mimeType);
      res.setHeader('Content-Length', media.sizeBytes);
      res.setHeader('Content-Disposition', `inline; filename="${encodeURIComponent(media.originalName)}"`);
      res.setHeader('Cache-Control', 'private, no-cache, no-store, must-revalidate');
      return res.status(200).send(media.buffer);
    } catch (err) {
      next(err);
    }
  }

  /**
   * Real-time Server-Sent Events (SSE) stream for Web Admin & Flutter Mobile
   */
  static streamEvents(req, res) {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const sendEvent = (eventName, payload) => {
      res.write(`event: ${eventName}\n`);
      res.write(`data: ${JSON.stringify(payload)}\n\n`);
    };

    sendEvent('connected', { userId: req.user.id, timestamp: new Date().toISOString() });

    const unsubscribe = SocketService.subscribeChatUserEvents(req.user.id, ({ event, payload }) => {
      sendEvent(event, payload);
    });

    const heartbeat = setInterval(() => {
      res.write(': keepalive\n\n');
    }, 25000);

    req.on('close', () => {
      clearInterval(heartbeat);
      unsubscribe();
      res.end();
    });
  }
}

export default ChatController;
