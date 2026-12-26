import "./schema-runtime.js";
import { installMotion } from "./motion.js";
import "./transport.js";
import { restoreAppearance } from "./appearance.js";
import { lockIosAppPageZoom } from "./ios-page-zoom.js";
import { installDesktopWindowChrome } from "./desktop-window-chrome.js";
import { installNativeContextMenu } from "./native-context-menu.js";
import { installFocusIntent } from "./focus-intent.js";
import { installMessageActionHover } from "./message-action-hover.js";
import { installMessageSelectionCopy } from "./message-selection-clipboard.js";
import { AttachmentDropFeedback } from "./AttachmentDropFeedback.js";
import { installAttachmentDropGuard } from "./attachment-drop.js";
import { installModalHistoryGuard } from "./modal-history.js";
import { sweepTemporaryDownloads } from "./download-buffer.js";
import { Component, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { Capacitor } from "@capacitor/core";
import { isDesktop } from "./desktop-bridge.js";
import { MobileLock } from "./MobileLock.js";
import { DesktopMigrationGate } from "./DesktopMigrationGate.js";
import { DesktopRecovery } from "./DesktopRecovery.js";
import App from "./Bootstrap.js";
import { NativeBackNavigation } from "./NativeBackNavigation.js";
import { MobileViewport } from "./MobileViewport.js";
import { setLocale, syncSystemLocale } from "./i18n.js";
import "./styles.css";
// Component skin followed by the selected colour family.
import "./brand-theme.css";
import "./palette-tokens.css";
import "./mobile-im.css";
import "./mobile-shell.css";
import "./safe-area.css";
import "./viewport.css";
import "./message-images.css";
import "./expressive-themes.css";
import "./cli-typography.css";
import "./bot-name.css";
import "./layout-density.css";
import "./quoted-reply.css";
import "./motion.css";
import "./porcelain-details.css";
import "./desktop-window-chrome.css";
import "./desktop-shell-modern.css";
import "./ios-adaptive.css";

// Loading and pairing screens follow the system language until saved preferences load.
setLocale("system");
window.addEventListener("languagechange", syncSystemLocale);
const stopMotion = installMotion();
restoreAppearance();
lockIosAppPageZoom();
const stopWindowChrome = installDesktopWindowChrome();
// Android's native container owns system bars/cutouts; viewport.ts handles the
// keyboard overlay. Zero safe tokens apply before React and survive navigation.
if (Capacitor.getPlatform() === "android") document.documentElement.dataset.nativeInsets = "android";
const stopContextMenu = installNativeContextMenu();
const stopFocusIntent = installFocusIntent();
const stopMessageActionHover = installMessageActionHover();
const stopMessageSelectionCopy = installMessageSelectionCopy();
const stopFileNavigation = installAttachmentDropGuard();
const stopModalHistory = installModalHistoryGuard();
if (import.meta.hot) import.meta.hot.dispose(() => { stopMotion(); stopWindowChrome(); stopContextMenu(); stopFocusIntent(); stopMessageActionHover(); stopMessageSelectionCopy(); stopFileNavigation(); stopModalHistory(); });
// Scratch from a crashed window must also clear before pairing/reset recovery.
// Web Locks keep other windows' active transfers and previews safe.
void sweepTemporaryDownloads().catch(() => undefined);
class AppErrorBoundary extends Component<{ children: ReactNode }, { error?: Error }> {
  override state: { error?: Error } = {};
  static getDerivedStateFromError(error: Error) { return { error }; }
  override componentDidCatch(error: Error) { console.error("Polaris UI error:", error); }
  override render() {
    if (!this.state.error) return this.props.children;
    return <main style={{ minHeight: "100vh", display: "grid", placeItems: "center", padding: 24, background: "var(--bg, #f7f7f8)", color: "var(--text, #18181b)", fontFamily: "system-ui, -apple-system, sans-serif" }}>
      <section style={{ maxWidth: 420, width: "100%", padding: 24, borderRadius: 14, border: "1px solid rgba(24,24,27,0.12)", background: "var(--surface, #fff)", boxShadow: "0 12px 32px rgba(0,0,0,0.06)", display: "grid", gap: 12 }}>
        <h1 style={{ margin: 0, fontSize: 16, fontWeight: 600 }}>Polaris 界面遇到了异常</h1>
        <p style={{ margin: 0, fontSize: 13, color: "var(--muted, #71717a)", lineHeight: 1.5, wordBreak: "break-word" }}>{this.state.error.message || "未知渲染错误"}</p>
        <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
          <button type="button" onClick={() => this.setState({ error: undefined })} style={{ padding: "6px 12px", borderRadius: 8, border: "1px solid rgba(24,24,27,0.15)", background: "transparent", cursor: "pointer" }}>重试</button>
          <button type="button" onClick={() => location.reload()} style={{ padding: "6px 12px", borderRadius: 8, border: "none", background: "#18181b", color: "#fff", cursor: "pointer" }}>重新加载</button>
        </div>
      </section>
    </main>;
  }
}
createRoot(document.getElementById("root")!).render(<AppErrorBoundary><NativeBackNavigation/><MobileViewport/><MobileLock><AttachmentDropFeedback/><DesktopMigrationGate><App/></DesktopMigrationGate></MobileLock><DesktopRecovery/></AppErrorBoundary>);
// Native clients already ship an offline shell. A PWA worker can keep an old
// shell alive across installer upgrades; only browser clients need this cache.
if (import.meta.env.PROD && !isDesktop() && !Capacitor.isNativePlatform() && "serviceWorker" in navigator) void navigator.serviceWorker.register("/sw.js").catch(() => undefined);
