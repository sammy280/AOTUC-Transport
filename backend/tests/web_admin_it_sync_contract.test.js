import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const webAdminRoot = path.resolve(__dirname, '../../web-admin/src');

function readWebFile(relPath) {
  return fs.readFileSync(path.join(webAdminRoot, relPath), 'utf8');
}

describe('Web Admin — IT Sync Supervision, Device Security & Offline Manager Contracts', () => {
  test('1. Permissions TypeScript : SYNC_SUPERVISE et SYNC_TRIGGER_REMOTE accordés exclusivement à IT', () => {
    const permsSrc = readWebFile('utils/permissions.ts');
    expect(permsSrc).toContain("SYNC_SUPERVISE: 'sync.supervise'");
    expect(permsSrc).toContain("SYNC_TRIGGER_REMOTE: 'sync.trigger_remote'");

    const occurrencesSupervise = permsSrc.match(/PERMISSIONS\.SYNC_SUPERVISE/g) || [];
    const occurrencesTrigger = permsSrc.match(/PERMISSIONS\.SYNC_TRIGGER_REMOTE/g) || [];
    expect(occurrencesSupervise.length).toBe(1);
    expect(occurrencesTrigger.length).toBe(1);

    const itSection = permsSrc.split('IT: [')[1].split('],')[0];
    expect(itSection).toContain('PERMISSIONS.SYNC_SUPERVISE');
    expect(itSection).toContain('PERMISSIONS.SYNC_TRIGGER_REMOTE');
  });

  test('2. Authentification Web Admin liée au deviceId + révocation temps réel', () => {
    const loginSrc = readWebFile('features/auth/LoginView.tsx');
    expect(loginSrc).toContain('getRegisteredDeviceId');
    expect(loginSrc).toContain("'X-Device-Id': deviceId");
    expect(loginSrc).toContain('deviceId,');

    const apiSrc = readWebFile('utils/api.ts');
    expect(apiSrc).toContain('getRegisteredDeviceId');
    expect(apiSrc).toContain("nextHeaders.set('X-Device-Id', getRegisteredDeviceId())");
    expect(apiSrc).toContain("body: JSON.stringify({ refreshToken, deviceId })");
    expect(apiSrc).toContain('DEVICE_REVOKED');
    expect(apiSrc).toContain('DEVICE_IDENTITY_MISMATCH');
    expect(apiSrc).toContain('aotuc:device-revoked');
  });

  test('3. OfflineSyncManager : chunking, télémétrie masquée PII, réconciliation serveur, commandes distantes et conservation brouillons', () => {
    const syncMgrSrc = readWebFile('utils/offlineSyncManager.ts');
    expect(syncMgrSrc).toContain('MAX_ITEMS_PER_CHUNK = 3');
    expect(syncMgrSrc).toContain('MAX_BYTES_PER_CHUNK');
    expect(syncMgrSrc).toContain('buildSafeQueueTelemetry');
    expect(syncMgrSrc).toContain('sendHeartbeatAndCheckCommands');
    expect(syncMgrSrc).toContain('executeRemoteCommand');
    expect(syncMgrSrc).toContain('/api/v1/sync/device-heartbeat');
    expect(syncMgrSrc).toContain('/api/v1/sync/commands/${command.id}/ack');
    expect(syncMgrSrc).toContain('/api/v1/sync/commands/${remoteCommandId}/progress');
    expect(syncMgrSrc).toContain("'X-IT-Sync-Command-Id'");
    expect(syncMgrSrc).toContain('data:[a-z0-9/+.-]+;base64');
    expect(syncMgrSrc).toContain('reconciledClientIds');
    expect(syncMgrSrc).not.toContain('deleteOfflineDraft');
  });

  test('4. Interface ITSyncControlTab : KPIs séparés, limitation Android explicite, SSE/polling et montage dans ITManagementView', () => {
    const tabSrc = readWebFile('features/it/ITSyncControlTab.tsx');
    expect(tabSrc).toContain('/api/v1/it/sync/overview');
    expect(tabSrc).toContain('/api/v1/it/sync/devices');
    expect(tabSrc).toContain('/api/v1/it/sync/items');
    expect(tabSrc).toContain('/api/v1/it/sync/commands');
    expect(tabSrc).toContain('/api/v1/it/sync/attempts');
    expect(tabSrc).toContain('/api/v1/it/sync/events');
    expect(tabSrc).toContain('deviceDeclaredCounts');
    expect(tabSrc).toContain('serverConfirmedCounts');
    expect(tabSrc).toContain('CONNECTÉ');
    expect(tabSrc).toContain('APPAREIL HORS LIGNE');
    expect(tabSrc).toContain('QUEUED_OFFLINE');
    expect(tabSrc).toContain('allowDuringMaintenance');
    expect(tabSrc).toContain('Révoquer');
    expect(tabSrc).toContain('Désactiver');
    expect(tabSrc).toContain('Réactiver');
    expect(tabSrc).toContain('Android');

    const mgmtSrc = readWebFile('features/it/ITManagementView.tsx');
    expect(mgmtSrc).toContain("import ITSyncControlTab from './ITSyncControlTab';");
    expect(mgmtSrc).toContain("id: 'sync'");
    expect(mgmtSrc).toContain("activeTab === 'sync' && <ITSyncControlTab");

    const appSrc = readWebFile('App.tsx');
    expect(appSrc).toContain('syncManager.sendHeartbeatAndCheckCommands');
    expect(appSrc).toContain('aotuc:device-revoked');
  });
});
