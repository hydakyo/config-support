const accountKey = 'network-config-assistant-active-account';
let accountScope = '';
let lockSession: (() => void) | undefined;

export const signInAgain = 'Phiên đăng nhập đã hết hạn hoặc tài khoản đã thay đổi. Tải lại trang để đăng nhập lại rồi gửi lại yêu cầu.';

async function assistantApiError(response: Response) {
  // Cloudflare's own responses use Problem Details; the Worker returns { error }.
  const jsonType = /^application\/(?:problem\+)?json\b/i.test(response.headers.get('content-type') ?? '');
  const problem = jsonType ? await response.json().catch(() => null) : null;
  const code = problem?.cloudflare_error === true && Number.isInteger(problem.error_code) ? problem.error_code : null;
  const ray = response.headers.get('cf-ray') ?? problem?.ray_id;
  const details = [`HTTP ${response.status}`];
  if (code !== null) details.push(`Cloudflare ${code}`);
  if (typeof ray === 'string' && /^[a-f\d]{16}(?:-[a-z]{3})?$/i.test(ray)) details.push(`Ray ID ${ray}`);
  const message = typeof problem?.error === 'string' && problem.error.trim()
    ? problem.error : 'Dịch vụ trợ lý trả về lỗi khi xử lý yêu cầu.';
  return new Error(`${message} (${details.join(', ')})`);
}

export async function fetchAssistantApi(path: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  if (accountScope) headers.set('x-assistant-session', accountScope);
  let response: Response;
  try {
    response = await fetch(path, {
      ...init, headers, redirect: 'manual', mode: 'same-origin', credentials: 'same-origin', cache: 'no-store',
    });
  } catch {
    throw new Error('Không nhận được phản hồi HTTP từ API trợ lý. Kiểm tra kết nối tới ứng dụng rồi thử lại.');
  }
  if (response.type === 'opaqueredirect' || response.status === 401 ||
      (response.status >= 300 && response.status < 400)) {
    lockSession?.();
    throw new Error(signInAgain);
  }
  if (!response.ok) throw await assistantApiError(response);
  return response;
}

export async function initializeAssistantAccount(onAccountChange: () => void) {
  if (location.protocol === 'file:') return;
  const response = await fetchAssistantApi('/api/assistant/session');
  if (!response.headers.get('content-type')?.includes('application/json')) {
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
