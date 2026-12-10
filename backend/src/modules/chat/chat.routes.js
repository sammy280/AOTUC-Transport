import { Router } from 'express';
import multer from 'multer';
import ChatController from './chat.controller.js';
import { authenticateToken, requirePermissions } from '../../middlewares/authMiddleware.js';
import { PERMISSIONS } from '../../config/permissions.js';

const router = Router();

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 5 * 1024 * 1024, // Strict 5 MB limit matching DocumentStorageService
    files: 5,
  },
});

router.use(authenticateToken);
router.use(requirePermissions(PERMISSIONS.CHAT_ACCESS));

router.get('/events', ChatController.streamEvents);
router.get('/contacts', ChatController.listContacts);
router.get('/unread-summary', ChatController.getUnreadSummary);
router.get('/conversations', ChatController.listConversations);
router.post('/conversations', upload.array('files', 5), ChatController.createConversation);
router.get('/conversations/:id/messages', ChatController.getConversationDetail);
router.post('/conversations/:id/messages', upload.array('files', 5), ChatController.sendMessage);
router.post('/conversations/:id/read', ChatController.markAsRead);
router.patch(
  '/conversations/:id/status',
  requirePermissions(PERMISSIONS.CHAT_RESPOND),
  ChatController.updateStatus
);
router.get('/attachments/:attachmentId', ChatController.streamAttachment);

export default router;
