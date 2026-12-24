import { useContext, type ReactNode, type RefObject } from "react";
import { ChevronLeft, CircleCheckBig, Columns2, Command, MessageCircleMore, Orbit, Settings, User, UsersRound } from "lucide-react";
import { Avatar } from "./Avatar.js";
import { DesktopMenuPortalContext } from "./DesktopMenu.js";
import { useDesktopUpdateState } from "./DesktopUpdates.js";
import { isDesktop } from "./desktop-bridge.js";
import { t, useLocale } from "./i18n.js";
import { SidebarOverviewContext } from "./SidebarLayoutSwitch.js";
import type { SidebarLayout } from "./storage.js";
import { WorkspaceMenu, workspaceStatusLabel, type WorkspaceHostEntry, type WorkspaceTool } from "./WorkspaceFooter.js";

const NAV_ICON_SIZE = 18;

type RailProps = {
  collapsed: boolean;
  onCollapse: React.MouseEventHandler<HTMLButtonElement>;
  layout: SidebarLayout;
  changeLayout: (value: SidebarLayout) => void;
  openTasks?: () => void;
  tasksActive?: boolean;
  openSuperAgent?: () => void;
  superAgentActive?: boolean;
  superAgentAttention?: number;
  chatBadge?: { unread: number; pending: number; working: number };
  adhd?: { active?: boolean; disabled?: boolean; reason?: string; open: () => void };
  teamwork?: { disabled?: boolean; open: () => void };
  shortcuts?: ReactNode;
};

type FooterProps = {
  collapsed: boolean;
  hostName: string;
  status: string;
  userId?: string;
  archivedCount: number;
  menuId: string;
  menuOpen: boolean;
  trigger: RefObject<HTMLButtonElement | null>;
  toggleMenu: () => void;
  closeMenu: () => void;
  openTool: (tool: WorkspaceTool) => void;
  resourcesAvailable?: boolean;
  usageAvailable?: boolean;
  openCommandPalette?: () => void;
  hosts?: WorkspaceHostEntry[];
  selectHost?: (id: string) => void;
};

/** Leftmost vertical navigation rail for the redesigned desktop shell (State 1 / E0).
 * Keeps the top 48px clear as a native drag strip for macOS traffic lights and
 * collapses cleanly into the compact C1 view-title header via its mid-seam toggle. */
export function DesktopNavRail(props: RailProps & FooterProps) {
  return <DesktopRailFrame {...props}><DesktopRailFooter {...props}/></DesktopRailFrame>;
}

export function DesktopRailFrame({
  collapsed, onCollapse, layout, changeLayout, openTasks, tasksActive, openSuperAgent, superAgentActive, superAgentAttention = 0, chatBadge, adhd, teamwork, shortcuts, navRef, children,
}: RailProps & { navRef?: React.Ref<HTMLElement>; children?: ReactNode }) {
  useLocale();
  const overview = useContext(SidebarOverviewContext);
  const chatting = !tasksActive && !superAgentActive && !adhd?.active;
  const locked = !!adhd?.active && adhd.disabled;
  const mod = typeof navigator !== "undefined" && /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent) ? "⌘" : "Ctrl+";

  return (
    <div className={`desktop-nav-rail-wrap${collapsed ? " is-collapsed" : ""}`}>
      <nav
        ref={navRef}
        className="desktop-nav-rail"
        aria-label={t("导航栏")}
        aria-hidden={collapsed || undefined}
        inert={collapsed || undefined}
      >
        {/* Top 48px native window drag strip — keeps macOS traffic lights unobstructed. */}
        <div className="desktop-nav-rail-drag" aria-hidden="true"/>

        <div className="desktop-rail-nav" role="group" aria-label={t("工作台")}>
          <button type="button" className="desktop-rail-item" aria-pressed={chatting}
            title={locked ? adhd?.reason : `${t("聊天")} (${mod}1)`} disabled={locked}
            onClick={() => { changeLayout(layout); overview?.close(); }}>
            <MessageCircleMore size={NAV_ICON_SIZE} strokeWidth={1.85} aria-hidden="true"/>
            <span>{t("聊天")}</span>
            {!chatting && chatBadge && (
              chatBadge.pending > 0 ? <i className="desktop-rail-badge is-pending" aria-hidden="true"/>
              : chatBadge.unread > 0 ? <b className="desktop-rail-badge is-unread" aria-hidden="true">{chatBadge.unread > 99 ? "99+" : chatBadge.unread}</b>
              : chatBadge.working > 0 ? <i className="desktop-rail-badge is-working" aria-hidden="true"/>
              : null
            )}
          </button>
          {openTasks && <button type="button" className="desktop-rail-item" title={locked ? adhd?.reason : `${t("任务面板")} (${mod}2)`}
            disabled={locked} aria-pressed={!!tasksActive} onClick={openTasks}>
            <CircleCheckBig size={NAV_ICON_SIZE} strokeWidth={1.85} aria-hidden="true"/><span>{t("任务")}</span>
          </button>}
          {openSuperAgent && <button type="button" className="desktop-rail-item" title={locked ? adhd?.reason : `SuperAgent 中枢 (${mod}5)`}
            disabled={locked} aria-pressed={!!superAgentActive} onClick={openSuperAgent}>
            <Orbit size={NAV_ICON_SIZE} strokeWidth={1.85} aria-hidden="true"/><span>中枢</span>
            {!superAgentActive && superAgentAttention > 0 && (
              <b className="desktop-rail-badge is-unread" style={{ background: "#d97706" }} aria-hidden="true">
                {superAgentAttention > 99 ? "99+" : superAgentAttention}
              </b>
            )}
          </button>}
          {adhd && (
            <button
              type="button"
              className="desktop-rail-item"
              aria-label={t("打开分屏")}
              aria-pressed={!!adhd.active}
              disabled={!adhd.active && adhd.disabled}
              title={adhd.reason ?? `${t("分屏")} (${mod}3)`}
              onClick={adhd.open}
            >
              <Columns2 size={NAV_ICON_SIZE} strokeWidth={1.85} aria-hidden="true"/>
              <span>{t("分屏")}</span>
            </button>
          )}
          {teamwork && (
            <button
              type="button"
              className="desktop-rail-item desktop-rail-teamwork"
              aria-label={t("打开 Team work")}
              title={`TeamWork (${mod}4)`}
              disabled={teamwork.disabled}
              onClick={teamwork.open}
            >
              <UsersRound size={NAV_ICON_SIZE} strokeWidth={1.85} aria-hidden="true"/>
              <span>{t("协作")}</span>
            </button>
          )}
        </div>

        {shortcuts}

        {children}
      </nav>

      <button
        type="button"
        className="desktop-rail-seam-toggle"
        aria-label={t("收起左侧导航栏")}
        title={t("收起左侧导航栏")}
        aria-hidden={collapsed || undefined}
        tabIndex={collapsed ? -1 : undefined}
        inert={collapsed || undefined}
        onClick={onCollapse}
      >
        <ChevronLeft size={8} strokeWidth={2.3} aria-hidden="true"/>
      </button>
    </div>
  );
}

export function DesktopRailFooter({
  collapsed, hostName, status, userId, archivedCount, menuId, menuOpen, trigger,
  toggleMenu, closeMenu, openTool, resourcesAvailable, usageAvailable, openCommandPalette, hosts, selectHost,
}: FooterProps) {
  useLocale();
  const updateState = useDesktopUpdateState();
  const updateReady = isDesktop() && updateState.phase === "ready";
  const statusLabel = workspaceStatusLabel(status);
  const mod = typeof navigator !== "undefined" && /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent) ? "⌘" : "Ctrl+";
  return (
    <div className="sidebar-footer desktop-rail-footer">
      <button
        ref={collapsed ? undefined : trigger}
        type="button"
        className="workspace-trigger desktop-rail-account"
        aria-label={t("工作台：{0}，{1}", hostName, statusLabel)}
        title={`${t("工作台")} · ${hostName}`}
        aria-expanded={menuOpen}
        aria-controls={menuOpen ? menuId : undefined}
        onClick={toggleMenu}
      >
        <span className="desktop-rail-avatar-box">
          {userId ? <Avatar kind="user" id={userId} name={t("我")} size={30}/> : <span className="desktop-rail-avatar-fallback" aria-hidden="true"><User size={16}/></span>}
          <i className={`status-dot ${status}`} aria-hidden="true"/>
        </span>
        <span className="screen-reader-only">{hostName}</span>
      </button>
      {/* The rail clips its animated contents. Anchor the menu outside the clip,
          but keep it inside the host so a host switch still hides it. */}
      {!collapsed && menuOpen && (
        <DesktopMenuPortalContext.Provider value>
          <WorkspaceMenu
            hostName={hostName}
            status={status}
            archivedCount={archivedCount}
            menuId={menuId}
            menuOpen={menuOpen}
            trigger={trigger}
            closeMenu={closeMenu}
            open={openTool}
            resourcesAvailable={resourcesAvailable}
            usageAvailable={usageAvailable}
            hosts={hosts}
            selectHost={selectHost}
            placement="up-start"
            portalTarget={trigger.current?.closest(".host-workspace, .adhd-shell")}
          />
        </DesktopMenuPortalContext.Provider>
      )}
      {openCommandPalette && (
        <button
          type="button"
          className="icon-button desktop-rail-settings"
          aria-label="快捷命令面板"
          title={`快捷命令 (${mod}P)`}
          onClick={openCommandPalette}
        >
          <Command size={15} strokeWidth={1.75}/>
        </button>
      )}
      <button
        type="button"
        className={`icon-button desktop-rail-settings${updateReady ? " has-update-ready" : ""}`}
        data-settings-entry="settings"
        data-update-ready={updateReady ? "true" : undefined}
        aria-label={t("设置")}
        title={updateReady ? t("设置（TaroBird {0} 已下载）", updateState.nextVersion ?? "") : t("设置")}
        onClick={event => { event.currentTarget.focus(); openTool("settings"); }}
      >
        <Settings size={16} strokeWidth={1.75}/>
        {updateReady && <i className="update-ready-dot" aria-hidden="true"/>}
      </button>
    </div>
  );
}
