import { EventEmitter } from 'events';
import { Server } from 'socket.io';
import jwt from 'jsonwebtoken';
import config from '../config/index.js';
import logger from '../utils/logger.js';
import prisma from '../utils/prisma.js';

let ioInstance = null;
const chatEventBus = new EventEmitter();
chatEventBus.setMaxListeners(500);
const itSyncEventBus = new EventEmitter();
itSyncEventBus.setMaxListeners(500);
const activeDeviceSockets = new Map(); // deviceId -> Set<socketId>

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
        const claimedDeviceId =
          socket.handshake.auth?.deviceId ||
          socket.handshake.headers?.['x-device-id'] ||
          null;
        if (decoded.deviceId && claimedDeviceId && String(decoded.deviceId) !== String(claimedDeviceId)) {
          return next(new Error('Identité d appareil WebSocket invalide.'));
        }
        socket.user = {
          id: decoded.sub,
          roles: decoded.roles || [],
          communeId: decoded.communeId || null,
          deviceId: decoded.deviceId || null,
        };
        next();
      } catch {
        return next(new Error('Jeton WebSocket invalide.'));
      }
    });

    ioInstance.on('connection', async (socket) => {
      const user = socket.user;
      logger.info('WebSocket client connected', { userId: user.id, roles: user.roles, deviceId: user.deviceId });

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

      // Bind authenticated device socket presence into SyncDevice (non-blocking)
      if (user.deviceId) {
        const devId = String(user.deviceId).trim();
        socket.join(`device:${devId}`);
        if (!activeDeviceSockets.has(devId)) {
          activeDeviceSockets.set(devId, new Set());
        }
        activeDeviceSockets.get(devId).add(socket.id);
        try {
          if (prisma.syncDevice) {
            await prisma.syncDevice.updateMany({
              where: { deviceId: devId, isActive: true, isRevoked: false },
              data: { socketConnected: true, isOnline: true, lastSeenAt: new Date() },
            });
            SocketService.emitItSyncEvent('sync:device_presence', {
              deviceId: devId,
              isOnline: true,
              socketConnected: true,
              timestamp: new Date().toISOString(),
            });
          }
        } catch (err) {
          logger.debug('Socket device presence update skipped', { error: err.message });
        }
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

      socket.on('disconnect', async () => {
        logger.info('WebSocket client disconnected', { userId: user.id, deviceId: user.deviceId });
        if (user.deviceId) {
          const devId = String(user.deviceId).trim();
          const set = activeDeviceSockets.get(devId);
          if (set) {
            set.delete(socket.id);
            if (set.size === 0) {
              activeDeviceSockets.delete(devId);
              try {
                if (prisma.syncDevice) {
                  await prisma.syncDevice.updateMany({
                    where: { deviceId: devId },
                    data: { socketConnected: false, isOnline: false },
                  });
                  SocketService.emitItSyncEvent('sync:device_presence', {
                    deviceId: devId,
                    isOnline: false,
                    socketConnected: false,
                    timestamp: new Date().toISOString(),
                  });
                }
              } catch (_) {}
            }
          }
        }
      });
    });

    return ioInstance;
  }

  /**
   * Checks whether a specific authenticated device currently has an open socket connection.
   */
  static isDeviceSocketConnected(deviceId) {
    if (!deviceId) return false;
    const set = activeDeviceSockets.get(String(deviceId).trim());
    return Boolean(set && set.size > 0);
  }

  /**
   * Pushes a remote sync command notification to the target device/agent and IT console.
   */
  static emitSyncCommand(command) {
    if (!command) return;
    if (ioInstance && command.deviceId) {
      ioInstance.to(`device:${command.deviceId}`).emit('sync:remote_command', command);
    }
    if (ioInstance && command.targetAgentUserId) {
      ioInstance.to(`user:${command.targetAgentUserId}`).emit('sync:remote_command', command);
    }
    SocketService.emitItSyncEvent('sync:command_updated', command);
  }

  /**
   * Emits an IT synchronization dashboard real-time event (Socket.IO role:IT + SSE listeners).
   */
  static emitItSyncEvent(event, payload) {
    if (ioInstance) {
      ioInstance.to('role:IT').emit(event, payload);
    }
    itSyncEventBus.emit('it_sync', { event, payload, timestamp: new Date().toISOString() });
  }

  static subscribeItSyncEvents(listener) {
    itSyncEventBus.on('it_sync', listener);
    return () => {
      itSyncEventBus.off('it_sync', listener);
    };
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
