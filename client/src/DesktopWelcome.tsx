import { defaultDeviceName } from "./device-presentation.js";
import { useEffect, useRef, useState } from "react";
import { invoke } from "./desktop-bridge.js";
import { ArrowLeft, ArrowRight, LoaderCircle, Monitor, Network, ShieldCheck } from "lucide-react";
import { BrandMark } from "./BrandScenes.js";
import { CloudAccountEntry } from "./CloudMembershipSettings.js";
import type { PairingProps } from "./HostApp.js";
import { createIdentity } from "./identity.js";
import { cache, type Identity } from "./storage.js";
import { deleteNativeIdentity, nativePlatform } from "./native.js";
import { t } from "./i18n.js";
import { linuxSecretServiceMessage } from "./connection-verification.js";
import { wireDevicePlatform } from "../../src/client-protocol/device-platform.js";
import { hostNameSchema } from "../../src/client-protocol/host-profile.js";
import { startupAttempt } from "./startup-diagnostics.js";
import { localControllerMessage, localHostStartIssueMessage } from "./local-controller-message.js";
import type { DesktopStartIssue } from "../../src/client-protocol/desktop-runtime.js";
import type { LocalControllerIssue } from "./local-controller.js";
import "./desktop-host.css";

export type DesktopHostStatus = { available: boolean; running: boolean; url?: string; publicKey?: string; hostName?: string; directoryState?: string; startIssue?: DesktopStartIssue };
export function DesktopWelcome({ remote, connected, save, beforePair, discard, cancel, pending = false, localHostReady = false }: PairingProps & { remote: () => void; pending?: boolean; localHostReady?: boolean }) {
  const [joiningExisting, setJoiningExisting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ message: string; retry: boolean; detail?: string }>();
  const [hostName, setHostName] = useState(() => defaultDeviceName(nativePlatform()));
  const nameEdited = useRef(false);
  useEffect(() => {
    let active = true;
    void invoke<DesktopHostStatus>("desktop_host", { action: "status" }).then(host => {
      const name = hostNameSchema.safeParse(host?.hostName);
      if (active && !nameEdited.current && name.success) setHostName(name.data);
    }).catch(() => undefined);
    return () => { active = false; };
  }, []);
  const start = async (joinExisting = false) => {
    const name = hostNameSchema.safeParse(hostName);
    if (!name.success || busy) return;
    nameEdited.current = true;
    setJoiningExisting(joinExisting); setBusy(true); setError(undefined);
    let device: Identity | undefined, started = false;
    try {
      const host = await invoke<DesktopHostStatus>("desktop_host", { action: "start", device: { hostName: name.data } });
      // A newer database is refused before any Hub starts; retrying cannot help.
      if (!host.running && host.startIssue) {
        setError({ message: localHostStartIssueMessage(host.startIssue), retry: false });
        return;
      }
      if (!host.running || !host.url || !host.publicKey) throw new Error(`desktop_host_operation_failed${host.directoryState ? `|reason=state_${host.directoryState}` : ""}`);
      started = true;
      const authoritativeName = hostNameSchema.safeParse(host.hostName);
      const savedName = authoritativeName.success ? authoritativeName.data : name.data;
      await beforePair?.(host.publicKey);
      device = await createIdentity(savedName, [{ name: "Direct", url: host.url }]);
      device.hubPublicKey = host.publicKey; device.deployment = "computer";
      await invoke("desktop_host", { action: "pair", device: { deviceId: device.deviceId, keyRef: device.keyRef, name: device.name, platform: wireDevicePlatform(device.platform), publicKey: device.publicKey } });
      if (save) await save(device, savedName); else await cache.saveIdentity(device);
      if (joinExisting) remote();
      else await connected(device);
    } catch (e) {
      if (device) { if (discard) await discard(device).catch(() => undefined); else if (device.keyRef) await deleteNativeIdentity(device.keyRef).catch(() => undefined); }
      const diagnostic = startupAttempt("start", e);
      const { code, reason } = diagnostic;
      const directoryIssue = reason?.startsWith("state_") && reason !== "state_validation_failed" ? reason.slice(6) as LocalControllerIssue : undefined;
      const storageError = linuxSecretServiceMessage(e, nativePlatform());
      // Only retry a failed start, never replay pairing, saving or navigation.
      const timeout = code === "desktop_host_timeout" || reason === "control_timeout" || reason === "host_not_ready";
      const busyDb = reason === "database_busy" || diagnostic.error === "SQLITE_BUSY" || diagnostic.error === "SQLITE_LOCKED";
      const transient = timeout || busyDb || reason === "resource_busy" || reason === "control_closed" ||
        (code === "desktop_host_operation_failed" && !reason && !diagnostic.error);
      const message = storageError ?? (
        started ? t("本机服务已启动，但设备设置未完成。请检查配对状态。") :
        directoryIssue ? localControllerMessage(directoryIssue) :
        code === "desktop_host_runtime_missing" ? t("此安装包缺少主机组件，请下载包含主机的桌面版本。") :
        reason === "permission_denied" ? t("无法访问主机数据，请检查本机文件权限。") :
        reason === "database_corrupt" || reason === "database_unavailable" ? t("无法读取主机数据库，请先检查数据和备份。") :
        busyDb ? t("本机数据库正忙，请稍后重试。") :
        timeout ? t("本机服务响应超时，请稍后重试。") : t("主机未能启动，已有数据不会被覆盖。"));
      setError({ message, retry: !started && !storageError && !directoryIssue && transient,
        detail: [code, reason, diagnostic.error].filter(Boolean).join(" · ") });
    } finally { setBusy(false); }
  };
  const invalidName = !hostNameSchema.safeParse(hostName).success;
  const joinTitle = pending ? t("继续连接已有主机") : localHostReady ? t("连接已有主机") : t("加入已有网络");
  const connecting = busy && joiningExisting;
  const starting = busy && !joiningExisting;
  return <main className="pairing-page welcome-page"><section className="pairing-card desktop-welcome">
    <div className="welcome-brand"><BrandMark/><span className="welcome-qa">{t("隔离测试版")}</span></div>
    <header className="pairing-heading"><h1>{t("从这台电脑开始")}</h1></header>
    <div className="desktop-host-name">
      <label htmlFor="desktop-host-name">{t("主机名称")}</label>
      <input id="desktop-host-name" value={hostName} maxLength={100} required autoComplete="off" disabled={busy || localHostReady} aria-describedby="desktop-host-name-help" onChange={event => { nameEdited.current = true; setHostName(event.target.value); }}/>
      <small id="desktop-host-name-help">{t("其他设备会用这个名称识别 Bot 所在的主机。")}</small>
    </div>
    <div className="host-choices" aria-busy={busy}>
      <button type="button" className="host-role host-role-primary" aria-label={localHostReady ? t("返回本机") : t("将这台电脑设为主机")} disabled={busy || (localHostReady ? !cancel : invalidName)} onClick={() => { if (localHostReady) cancel?.(); else void start(); }}>
        <Monitor size={20} aria-hidden="true"/>
        <span className="host-role-copy"><strong>{starting ? t("正在准备主机…") : localHostReady ? t("返回本机") : t("将这台电脑设为主机")}</strong>
          <small>{starting ? t("首次启动可能需要一点时间") : t("在这台电脑上运行 Bot。")}</small></span>
        {starting ? <LoaderCircle className="spin" size={16}/> : <ArrowRight size={16}/>}
      </button>
      <button type="button" className="host-role" aria-label={joinTitle} disabled={busy || !pending && !localHostReady && invalidName} onClick={() => { if (pending || localHostReady) remote(); else void start(true); }}>
        <Network size={20} aria-hidden="true"/>
        <span className="host-role-copy"><strong>{connecting ? t("正在准备这台电脑…") : joinTitle}</strong>
          <small>{pending ? t("配对信息已保留，可以继续确认连接。") : t("将本机加入已有网络，使用手机确认。")}</small></span>
        {connecting ? <LoaderCircle className="spin" size={16}/> : <ArrowRight size={16}/>}
      </button>
    </div>
    {error && <div className="welcome-error">
      <p role="alert" className="error-text">{error.message}</p>
      {error.retry && !localHostReady && <button type="button" disabled={busy || invalidName} onClick={() => void start(joiningExisting)}>{t("重试")}</button>}
      {error.detail && <details><summary>{t("诊断信息")}</summary><code>{error.detail}</code></details>}
    </div>}
    {!pending && !localHostReady && <div className="welcome-remote"><button type="button" disabled={busy} onClick={remote}>{t("仅连接远程主机")}</button><small>{t("不启动本机服务")}</small></div>}
    <details className="welcome-help"><summary>{t("运行 Bot 需要什么？")}</summary>
      <p>{t("运行 Bot 前，请先在本机安装 AI 命令行工具（CLI），如 Codex 或 Claude Code，升级到最新版本并完成登录或 API 密钥配置。")}</p>
      <p>{t("运行 Bot 的主机需保持在线。手机和仅连接已有主机的电脑无需安装 CLI。")}</p>
    </details>
    <CloudAccountEntry/>
    <footer><ShieldCheck size={14} aria-hidden="true"/>{t("只有经过你确认的设备才能访问 Bot。")}</footer>
    {cancel && <button type="button" className="pairing-host-cancel pairing-return-conversations" disabled={busy} onClick={cancel}><ArrowLeft size={16} aria-hidden="true"/>{t("返回会话")}</button>}
  </section></main>;
}
