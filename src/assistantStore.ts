import type { LocalWorkResult } from './assistantWorkOrder.ts';
import type { AssistantMessage } from './assistantContract.ts';
import type { NetworkChatCheckpoint } from './assistantNetworkChat.ts';
import { assistantStorageName } from './assistantSession.ts';
import type { TrafficQuery, TrafficQuestion } from './assistantTrafficQuery.ts';
import type { NetworkPostcheckSnapshot } from './assistantNetworkVerification.ts';
import type { IpsecPairCheckpoint } from './assistantIpsecPairIntent.ts';
import type { IpsecVerificationEvidence } from './assistantIpsecVerification.ts';
import type { SanChatCheckpoint } from './assistantSanIntent.ts';
import type { PanosHaChatCheckpoint } from './assistantPanosHaIntent.ts';
import type { SwitchPairCheckpoint } from './assistantSwitchPairIntent.ts';

export interface AssistantProgress {
  deviceIdentified: boolean;
  delivery?: LocalWorkResult;
  localDesign?: boolean;
  trace?: { requestIds:string[]; steps:string[]; sections:string[] }[];
  pendingFrom?: string;
  networkChat?: NetworkChatCheckpoint;
  ipsecPair?: IpsecPairCheckpoint;
  ipsecVerification?: IpsecVerificationEvidence;
  sanChat?: SanChatCheckpoint;
  panosHaChat?: PanosHaChatCheckpoint;
  switchPairChat?: SwitchPairCheckpoint;
  localBaselinePending?: boolean;
  trafficQuestion?: TrafficQuestion;
  trafficQuery?: TrafficQuery;
  repairSnapshot?: NetworkPostcheckSnapshot;
}
export interface AssistantSessionRecord {
  progress?: AssistantProgress;
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  messages: AssistantMessage[];
  workspaceDraft: string;
  batchDraft: string;
  target: 'device' | 'switch-batch';
}

interface StoreSettings { key: 'active'; value: string }

const databaseName = 'network-config-assistant';
const databaseVersion = 1;
let database: Promise<IDBDatabase> | undefined;

function openDatabase(): Promise<IDBDatabase> {
  if (database) return database;
  database = new Promise((resolve, reject) => {
    if (!('indexedDB' in globalThis)) return reject(new Error('Lưu trữ cục bộ chưa được hỗ trợ trên trình duyệt này.'));
    const request = indexedDB.open(assistantStorageName(databaseName), databaseVersion);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains('sessions')) db.createObjectStore('sessions', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('settings')) db.createObjectStore('settings', { keyPath: 'key' });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Không mở được vùng lưu cục bộ.'));
  });
  return database;
}

export async function readAssistantStore() {
  const db = await openDatabase();
  return new Promise<{ sessions: AssistantSessionRecord[]; activeId: string }>((resolve, reject) => {
    const transaction = db.transaction(['sessions', 'settings'], 'readonly');
    const sessionsRequest = transaction.objectStore('sessions').getAll();
    const activeRequest = transaction.objectStore('settings').get('active');
    transaction.oncomplete = () => resolve({
      sessions: (sessionsRequest.result as AssistantSessionRecord[]).sort((a, b) => b.updatedAt - a.updatedAt),
      activeId: (activeRequest.result as StoreSettings | undefined)?.value ?? '',
    });
    transaction.onerror = () => reject(transaction.error ?? new Error('Không đọc được các bản nháp cục bộ.'));
  });
}

export async function saveAssistantSession(record: AssistantSessionRecord, active = false) {
  const db = await openDatabase();
  return new Promise<void>((resolve, reject) => {
    const transaction = db.transaction(['sessions', 'settings'], 'readwrite');
    transaction.objectStore('sessions').put(record);
    if (active) transaction.objectStore('settings').put({ key: 'active', value: record.id } satisfies StoreSettings);
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error ?? new Error('Không lưu được bản nháp trên máy.'));
  });
}

export async function setActiveAssistantSession(id: string) {
  const db = await openDatabase();
  return new Promise<void>((resolve, reject) => {
    const transaction = db.transaction('settings', 'readwrite');
    transaction.objectStore('settings').put({ key: 'active', value: id } satisfies StoreSettings);
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error ?? new Error('Không đổi được cuộc trò chuyện.'));
  });
}

export async function removeAssistantSession(id: string) {
  const db = await openDatabase();
  return new Promise<void>((resolve, reject) => {
    const transaction = db.transaction(['sessions', 'settings'], 'readwrite');
    transaction.objectStore('sessions').delete(id);
    const activeRequest = transaction.objectStore('settings').get('active');
    activeRequest.onsuccess = () => {
      if ((activeRequest.result as StoreSettings | undefined)?.value === id) transaction.objectStore('settings').delete('active');
    };
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error ?? new Error('Không xóa được cuộc trò chuyện.'));
  });
}
