import { useId, useRef, useState } from "react";
import { ChevronDown, Columns2, MessageCircleMore, PanelLeftOpen } from "lucide-react";
import { DesktopMenu } from "./DesktopMenu.js";
import { t, useLocale } from "./i18n.js";

type Props = {
  adhd?: { active?: boolean; disabled?: boolean; reason?: string; open: () => void };
  onChat: () => void;
  onExpandRail: React.MouseEventHandler<HTMLButtonElement>;
};

/** Only the collapsed rail needs a workspace switch. The list itself stays grouped by host. */
export function DesktopViewTitleMenu({ adhd, onChat, onExpandRail }: Props) {
  useLocale();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const menuId = useId();
  const title = adhd?.active ? t("分屏") : t("聊天");
  return <div className="desktop-view-title">
    <button type="button" ref={trigger} className="desktop-view-title-trigger"
      aria-expanded={open} aria-controls={open ? menuId : undefined}
      aria-label={t("切换视图，当前：{0}", title)} onClick={() => setOpen(value => !value)}>
      <span className="desktop-view-title-label wordmark-text">{title}</span><ChevronDown size={13} aria-hidden="true"/>
    </button>
    <DesktopMenu id={menuId} label={t("工作台")} open={open} close={() => setOpen(false)} trigger={trigger}
      placement="down-start" className="desktop-view-title-menu">
      <button type="button" disabled={adhd?.active && adhd.disabled} onClick={onChat}>
        <MessageCircleMore size={15} aria-hidden="true"/>{t("聊天")}
      </button>
      {adhd && !adhd.active && <button type="button" aria-label={t("打开分屏")} disabled={adhd.disabled} title={adhd.reason} onClick={adhd.open}>
        <Columns2 size={15} aria-hidden="true"/>{t("分屏")}
      </button>}
      <hr/>
      <button type="button" onClick={onExpandRail}><PanelLeftOpen size={15} aria-hidden="true"/>{t("显示左侧导航栏")}</button>
    </DesktopMenu>
  </div>;
}
