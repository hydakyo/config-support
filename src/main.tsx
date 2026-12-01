import { createRoot } from "react-dom/client";
import Root from "./Root.tsx";
import { initializeAssistantAccount, signInAgain } from "./assistantSession.ts";

const root = createRoot(document.getElementById("app")!);
function showSignIn(message: string) {
  root.render(<main className="assistant-workspace">
    <h1>Đăng nhập Network Config Assistant</h1>
    <p role="alert">{message}</p>
    <a className="button primary" href="/">Tải lại trang</a>
  </main>);
}

void initializeAssistantAccount(() => showSignIn(signInAgain)).then(() => root.render(<Root />))
  .catch((error: unknown) => showSignIn(error instanceof Error ? error.message : 'Không xác minh được phiên đăng nhập.'));
