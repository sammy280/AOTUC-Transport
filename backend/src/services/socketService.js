import { EventEmitter } from 'events';
import { Server } from 'socket.io';
import jwt from 'jsonwebtoken';
import config from '../config/index.js';
import logger from '../utils/logger.js';
import prisma from '../utils/prisma.js';

let ioInstance = null;
const chatEventBus = new EventEmitter();
chatEventBus.setMaxListeners(500);

const MANAGER_ROLES = ['DIRECTOR', 'SUPER_ADMIN', 'IT'];

export class SocketService {
  /**
   * Initializes the Socket.IO server with JWT authentication.
   */
  static init(httpServer) {
    if (ioInstance) return ioInstance;

    ioInstance = new Server(httpServer, {
      cors: {
        origin: '*',
        methods: ['GET', 'POST'],
      },
    });

    // JWT Authentication Middleware for WebSockets
    ioInstance.use((socket, next) => {
      const token =
        socket.handshake.auth?.token ||
        socket.handshake.headers?.authorization?.split(' ')[1];

      if (!token) {
        return next(new Error('Authentification WebSocket requise. Jeton absent.'));
      }

      try {
        const decoded = jwt.verify(token, config.JWT_ACCESS_SECRET);
        socket.user = {
          id: decoded.sub,
          roles: decoded.roles || [],
          communeId: decoded.communeId || null,
        };
        next();
      } catch {
        return next(new Error('Jeton WebSocket invalide.'));
      }
    });

    ioInstance.on('connection', (socket) => {
      const user = socket.user;
      logger.info('WebSocket client connected', { userId: user.id, roles: user.roles });

      // Always join user's own private room so targeted notifications & chat events arrive
      socket.join(`user:${user.id}`);

      // Join rooms by role
      user.roles.forEach((role) => {
        socket.join(`role:${role}`);
      });

      // Join room by commune
      if (user.communeId) {
        socket.join(`commune:${user.communeId}`);
      }

      // Authorized conversation room join (strict participant or manager check)
      socket.on('chat:join_conversation', async (data) => {
        try {
          const conversationId = typeof data === 'string' ? data : data?.conversationId;
          if (!conversationId) return;
          const conv = await prisma.conversation.findUnique({
            where: { id: conversationId },
            select: { id: true, operatorUserId: true, responsibleUserId: true },
          });
          if (!conv) return;
          const isManager = user.roles.some((r) => MANAGER_ROLES.includes(r));
          if (
            conv.operatorUserId === user.id ||
            conv.responsibleUserId === user.id ||
            isManager
          ) {
            socket.join(`conversation:${conv.id}`);
          }
        } catch (err) {
          logger.warn('Socket chat:join_conversation failed', { error: err.message });
        }
      });

      socket.on('disconnect', () => {
        logger.info('WebSocket client disconnected', { userId: user.id });
      });
    });

    return ioInstance;
  }

  /**
   * Emits an event to a specific Socket.IO room or to all connected clients.
   */
  static emitNotification(room, event, data) {
    if (!ioInstance) return;
    if (room) {
      ioInstance.to(room).emit(event, data);
    } else {
      ioInstance.emit(event, data);
    }
  }

  /**
   * Emits a private chat real-time event to specific user IDs (via both Socket.IO & SSE listeners).
   */
  static emitChatUserEvent(userIds = [], event, payload) {
    const uniqueIds = [...new Set(userIds.filter(Boolean).map(String))];
    for (const uid of uniqueIds) {
      if (ioInstance) {
        ioInstance.to(`user:${uid}`).emit(event, payload);
      }
      chatEventBus.emit(`user:${uid}`, { event, payload, timestamp: new Date().toISOString() });
    }
  }

  static subscribeChatUserEvents(userId, listener) {
    const channel = `user:${userId}`;
    chatEventBus.on(channel, listener);
    return () => {
      chatEventBus.off(channel, listener);
    };
  }

  static getIO() {
    return ioInstance;
  }
}

export default SocketService;
