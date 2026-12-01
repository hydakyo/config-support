const accountKey = 'network-config-assistant-active-account';
let accountScope = '';
let lockSession: (() => void) | undefined;

export const signInAgain = 'Phiên đăng nhập đã hết hạn hoặc tài khoản đã thay đổi. Tải lại trang để đăng nhập lại rồi gửi lại yêu cầu.';

export async function fetchAssistantApi(path: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  if (accountScope) headers.set('x-assistant-session', accountScope);
  const response = await fetch(path, {
    ...init, headers, redirect: 'manual', mode: 'same-origin', credentials: 'same-origin', cache: 'no-store',
  });
  if (response.type === 'opaqueredirect' || response.status === 401 ||
      (response.status >= 300 && response.status < 400)) {
    lockSession?.();
    throw new Error(signInAgain);
  }
  return response;
}

export async function initializeAssistantAccount(onAccountChange: () => void) {
  if (location.protocol === 'file:') return;
  const response = await fetchAssistantApi('/api/assistant/session');
  if (!response.ok || !response.headers.get('content-type')?.includes('application/json')) {
    throw new Error('Không lấy được phiên Cloudflare Access. Kiểm tra cấu hình đăng nhập rồi tải lại trang.');
  }
  const data = await response.json() as { scope?: unknown };
  if (typeof data?.scope !== 'string' || !/^[a-f0-9]{64}$/.test(data.scope)) {
    throw new Error('Dịch vụ chưa xác định được tài khoản đăng nhập.');
  }
  accountScope = data.scope;
  lockSession = onAccountChange;
  try { localStorage.setItem(accountKey, accountScope); } catch { /* IndexedDB may still be available. */ }
  window.addEventListener('storage', event => {
    if (event.key === accountKey && event.newValue !== accountScope) onAccountChange();
  });
  window.addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
}

export function notifyAssistantLogout() {
  lockSession?.();
  try { localStorage.setItem(accountKey, 'signed-out'); } catch { /* Continue to Access logout. */ }
}

export function assistantStorageName(name: string) {
  if (typeof location === 'undefined' || location.protocol === 'file:') return name;
  if (!accountScope) throw new Error(signInAgain);
  return name + '.' + accountScope;
}
