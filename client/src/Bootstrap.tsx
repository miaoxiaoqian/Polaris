import { useEffect, useState, useSyncExternalStore, type ComponentType } from "react";
import { LoaderCircle } from "lucide-react";
import type { PairingProps, WorkspaceProps } from "./HostApp.js";
import { nativePlatform } from "./native.js";
import { Pairing } from "./Pairing.js";
import { BrandMark } from "./BrandScenes.js";
import { t, useLocale } from "./i18n.js";
import { hostChangeChannel } from "./host-registry-events.js";

// Unpaired devices need identity and connection setup, not chat/cards/settings.
// The service worker still precaches all chunks for offline use. Native shells
// package those same files, so this changes evaluation timing, not availability.
let workspace: ComponentType<WorkspaceProps> | undefined;
let pending: Promise<ComponentType<WorkspaceProps>> | undefined;
function loadWorkspace() {
  if (workspace) return Promise.resolve(workspace);
  return pending ??= import("./App.js").then(module => workspace = module.Workspace).catch(error => {
    pending = undefined; throw error;
  });
}

const noSubscription = () => () => {};
function WorkspaceLoader(props: WorkspaceProps) {
  // Give the pairing receipt priority over a hidden workspace. Start fetching
  // the workspace while the user reads the code, without waiting for approval.
  const { connection } = props;
  const needsReceipt = () => connection.identity.pendingPairing?.code === "" && connection.state.status !== "online";
  const waiting = useSyncExternalStore(
    needsReceipt() ? notify => connection.subscribe(notify) : noSubscription,
    needsReceipt,
  );
  const [View, setView] = useState(() => workspace);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (View || waiting) return;
    let active = true;
    setFailed(false);
    void loadWorkspace().then(view => { if (active) setView(() => view); }, () => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [View, waiting]);
  return View ? <View {...props}/> : <Loading failed={failed}/>;
}

function Loading({ failed }: { failed: boolean }) {
  useLocale();
  return <div className="loading-screen"><BrandMark/>{failed
    // Reloading clears failed imports from the browser module map.
    // No chat composer has mounted yet. Stored identities and drafts survive.
    ? <><p role="alert">{t("聊天界面未能加载，请重试。")}</p><button type="button" onClick={() => location.reload()}>{t("重试")}</button></>
    : <span role="status"><LoaderCircle size={16} className="spin"/>{t("正在打开 TaroBird…")}</span>}
  </div>;
}

type Shell = typeof import("./HostApp.js");
let shell: Promise<Shell> | undefined;
function loadShell() {
  return shell ??= Promise.all([import("./HostApp.js"), import("./keyboard-shortcuts.js")])
    .then(([app, shortcuts]) => {
      void shortcuts.syncDesktopGlobalShortcutsOnBoot();
      return app;
    });
}

// Existing data, legacy migrations, recovery links and native app locks all
// require the full startup path. Only an empty, ordinary browser tab can skip it.
async function freshBrowser() {
  if (location.hash || location.search) return false;
  try {
    return (await indexedDB.databases()).length === 0;
  } catch {
    return false;
  }
}

export default function App() {
  const [state, setState] = useState<Shell | "loading" | "pair" | "error">("loading");

  useEffect(() => {
    let active = true;
    let changes: BroadcastChannel | undefined;
    const open = () => {
      changes?.close();
      changes = undefined;
      void loadShell().then(
        app => { if (active) setState(app); },
        () => { if (active) setState("error"); },
      );
    };
    if (nativePlatform() === "web" && typeof BroadcastChannel !== "undefined") {
      // Subscribe before reading IndexedDB so two new tabs observe one
      // registration even if the other tab pairs while this check is pending.
      try { changes = new BroadcastChannel(hostChangeChannel()); } catch { /* restricted storage */ }
    }
    if (changes) {
      changes.onmessage = open;
      void freshBrowser().then(fresh => {
        if (!active || !changes) return;
        if (fresh) setState("pair");
        else open();
      });
    } else open();
    return () => { active = false; changes?.close(); };
  }, []);

  if (state === "loading" || state === "error") return <Loading failed={state === "error"}/>;
  if (state === "pair") {
    const save: NonNullable<PairingProps["save"]> = async (identity, name) => {
      const app = await loadShell().catch(error => { setState("error"); throw error; });
      await app.saveFirstPairing(identity, name);
      setState(app);
    };
    // Start loading when the user opens the importer, while they review
    // the device name. Only the explicit pairing action persists an identity.
    const prepare = () => { void loadShell().catch(() => setState("error")); };
    return <Pairing save={save} prepare={prepare} connected={async () => setState(await loadShell())}/>;
  }
  return <state.HostApp Workspace={WorkspaceLoader} Pairing={Pairing}/>;
}
