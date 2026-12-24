import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  BarChart3,
  CalendarClock,
  CircleCheckBig,
  Columns2,
  CornerDownLeft,
  MessageCircleMore,
  MessageSquarePlus,
  Monitor,
  Moon,
  Orbit,
  PanelLeft,
  Search,
  Settings,
  Sun,
  SunMoon,
  Users,
  UsersRound,
  Workflow,
  X,
} from "lucide-react";
import { resolveAgentEmblem } from "./agent-emblems.js";
import { keywordSearch } from "./keyword-search.js";
import "./quick-command-palette.css";

export type PaletteConversationItem = {
  kind: "conversation";
  key: string;
  hostId: string;
  hostName: string;
  conversationId: string;
  title: string;
  botName?: string;
  isGroup: boolean;
  unread: number;
  attention: number;
  working: boolean;
  updatedAt: number;
  active: boolean;
};

export type PaletteBotItem = {
  kind: "bot";
  key: string;
  hostId: string;
  hostName: string;
  botId: string;
  name: string;
  detail?: string;
  online: boolean;
};

export type PaletteActionIcon =
  | "chat"
  | "tasks"
  | "superagent"
  | "split"
  | "teamwork"
  | "new-chat"
  | "new-group"
  | "schedule"
  | "sidebar"
  | "theme-light"
  | "theme-dark"
  | "theme-system"
  | "settings"
  | "network"
  | "usage";

export type PaletteActionItem = {
  kind: "action";
  key: string;
  label: string;
  keywords: string;
  detail?: string;
  shortcut?: string;
  active?: boolean;
  icon: PaletteActionIcon;
  run: () => void;
};

type FlatEntry = PaletteConversationItem | PaletteBotItem | PaletteActionItem;

type Props = {
  open: boolean;
  close: () => void;
  multiHost: boolean;
  conversations: PaletteConversationItem[];
  bots: PaletteBotItem[];
  actions: PaletteActionItem[];
  onSelectConversation: (hostId: string, conversationId: string) => void;
  onSelectBot: (hostId: string, botId: string) => void;
};

function ActionGlyph({ icon }: { icon: PaletteActionIcon }) {
  switch (icon) {
    case "chat": return <MessageCircleMore size={15} aria-hidden="true" />;
    case "tasks": return <CircleCheckBig size={15} aria-hidden="true" />;
    case "superagent": return <Orbit size={15} aria-hidden="true" />;
    case "split": return <Columns2 size={15} aria-hidden="true" />;
    case "teamwork": return <Workflow size={15} aria-hidden="true" />;
    case "new-chat": return <MessageSquarePlus size={15} aria-hidden="true" />;
    case "new-group": return <UsersRound size={15} aria-hidden="true" />;
    case "schedule": return <CalendarClock size={15} aria-hidden="true" />;
    case "sidebar": return <PanelLeft size={15} aria-hidden="true" />;
    case "theme-light": return <Sun size={15} aria-hidden="true" />;
    case "theme-dark": return <Moon size={15} aria-hidden="true" />;
    case "theme-system": return <SunMoon size={15} aria-hidden="true" />;
    case "settings": return <Settings size={15} aria-hidden="true" />;
    case "network": return <Monitor size={15} aria-hidden="true" />;
    case "usage": return <BarChart3 size={15} aria-hidden="true" />;
  }
}

function EmblemIcon({ name }: { name: string }) {
  const emblem = resolveAgentEmblem(name, name);
  return (
    <span className="qcp-emblem" aria-hidden="true">
      <span className="bot-portrait bot-glyph" data-emblem={emblem.id} data-emblem-accent={emblem.accent}>
        {emblem.render()}
      </span>
    </span>
  );
}

export function QuickCommandPalette({
  open,
  close,
  multiHost,
  conversations,
  bots,
  actions,
  onSelectConversation,
  onSelectBot,
}: Props) {
  const [text, setText] = useState("");
  const [query, setQuery] = useState("");
  const [cursor, setCursor] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const previousFocus = useRef<HTMLElement | null>(null);
  const navigatedAway = useRef(false);

  const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent);

  useEffect(() => {
    if (!open) return;
    navigatedAway.current = false;
    previousFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setText("");
    setQuery("");
    setCursor(0);
    const frame = requestAnimationFrame(() => inputRef.current?.focus({ preventScroll: true }));
    return () => {
      cancelAnimationFrame(frame);
      if (!navigatedAway.current) {
        previousFocus.current?.focus({ preventScroll: true });
      }
      previousFocus.current = null;
    };
  }, [open]);

  const { matchedConvs, matchedBots, matchedActions, flat } = useMemo(() => {
    const trimmed = query.trim();
    const matches = keywordSearch(trimmed);

    const sortedConvs = [...conversations].sort((a, b) => {
      const score = (x: PaletteConversationItem) => (x.attention > 0 ? 4 : 0) + (x.working ? 2 : 0) + (x.unread > 0 ? 1 : 0);
      const diff = score(b) - score(a);
      return diff !== 0 ? diff : b.updatedAt - a.updatedAt;
    });
    const sortedBots = [...bots].sort((a, b) => Number(b.online) - Number(a.online) || a.name.localeCompare(b.name, "zh-CN"));

    const matchedConvs = trimmed
      ? sortedConvs.filter((c) => matches(c.title, c.botName, c.hostName)).slice(0, 12)
      : sortedConvs.slice(0, 8);
    const matchedBots = trimmed
      ? sortedBots.filter((b) => matches(b.name, b.detail, b.hostName)).slice(0, 8)
      : sortedBots.slice(0, 6);
    const matchedActions = trimmed
      ? actions.filter((a) => matches(a.label, a.keywords, a.detail))
      : actions;

    return {
      matchedConvs,
      matchedBots,
      matchedActions,
      flat: [...matchedConvs, ...matchedBots, ...matchedActions] as FlatEntry[],
    };
  }, [conversations, bots, actions, query]);

  useEffect(() => {
    setCursor(0);
  }, [query]);

  useEffect(() => {
    if (!open || !flat.length) return;
    if (cursor >= flat.length) setCursor(flat.length - 1);
    const node = listRef.current?.querySelector<HTMLElement>(`[data-qcp-index="${Math.min(cursor, flat.length - 1)}"]`);
    node?.scrollIntoView({ block: "nearest" });
  }, [open, cursor, flat.length]);

  if (!open) return null;

  const execute = (entry: FlatEntry) => {
    navigatedAway.current = true;
    close();
    if (entry.kind === "conversation") {
      onSelectConversation(entry.hostId, entry.conversationId);
    } else if (entry.kind === "bot") {
      onSelectBot(entry.hostId, entry.botId);
    } else {
      entry.run();
    }
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (text) {
        setText("");
        setQuery("");
      } else {
        close();
      }
      return;
    }
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (flat.length) setCursor((c) => (c + 1) % flat.length);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      if (flat.length) setCursor((c) => (c - 1 + flat.length) % flat.length);
    } else if (event.key === "Home") {
      event.preventDefault();
      if (flat.length) setCursor(0);
    } else if (event.key === "End") {
      event.preventDefault();
      if (flat.length) setCursor(flat.length - 1);
    } else if (event.key === "Enter") {
      event.preventDefault();
      const target = flat[cursor];
      if (target) execute(target);
    }
  };

  let runningIndex = 0;

  return createPortal(
    <div
      className="qcp-scrim"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) close();
      }}
    >
      <div
        className="qcp-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="快速跳转与命令面板"
        onKeyDown={onKeyDown}
      >
        <div className="qcp-search">
          <Search size={16} aria-hidden="true" />
          <input
            ref={inputRef}
            type="text"
            value={text}
            placeholder="跳转对话、智能体或执行命令…"
            aria-label="搜索对话、智能体或命令"
            onChange={(e) => {
              const val = e.currentTarget.value;
              setText(val);
              if (!(e.nativeEvent as InputEvent).isComposing) setQuery(val);
            }}
            onCompositionEnd={(e) => setQuery(e.currentTarget.value)}
          />
          {text ? (
            <button
              type="button"
              className="qcp-clear"
              aria-label="清除搜索"
              onClick={() => {
                setText("");
                setQuery("");
                inputRef.current?.focus();
              }}
            >
              <X size={14} aria-hidden="true" />
            </button>
          ) : (
            <kbd>Esc</kbd>
          )}
        </div>

        <div className="qcp-list" ref={listRef} role="listbox" aria-label="快捷结果">
          {matchedConvs.length > 0 && (
            <div className="qcp-group">
              <div className="qcp-group-label">对话</div>
              {matchedConvs.map((item) => {
                const idx = runningIndex++;
                const selected = idx === cursor;
                return (
                  <button
                    key={item.key}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    data-qcp-index={idx}
                    className={`qcp-item${selected ? " is-selected" : ""}`}
                    onMouseEnter={() => setCursor(idx)}
                    onClick={() => execute(item)}
                  >
                    {item.isGroup ? (
                      <span className="qcp-glyph-box" aria-hidden="true">
                        <Users size={13} />
                      </span>
                    ) : (
                      <EmblemIcon name={item.botName || item.title} />
                    )}
                    <span className="qcp-main">
                      <strong>{item.title}</strong>
                      {(item.botName || multiHost) && (
                        <small>
                          {[item.botName, multiHost ? item.hostName : ""].filter(Boolean).join(" · ")}
                        </small>
                      )}
                    </span>
                    <span className="qcp-meta">
                      {item.attention > 0 && <span className="qcp-badge is-attention">待处理</span>}
                      {item.working && <span className="qcp-badge is-working">工作中</span>}
                      {item.unread > 0 && <span className="qcp-count">{item.unread > 99 ? "99+" : item.unread}</span>}
                      {item.active && !item.attention && !item.working && !item.unread && <span className="qcp-tag">当前</span>}
                      {selected && <CornerDownLeft size={13} className="qcp-enter" aria-hidden="true" />}
                    </span>
                  </button>
                );
              })}
            </div>
          )}

          {matchedBots.length > 0 && (
            <div className="qcp-group">
              <div className="qcp-group-label">智能体</div>
              {matchedBots.map((item) => {
                const idx = runningIndex++;
                const selected = idx === cursor;
                return (
                  <button
                    key={item.key}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    data-qcp-index={idx}
                    className={`qcp-item${selected ? " is-selected" : ""}`}
                    onMouseEnter={() => setCursor(idx)}
                    onClick={() => execute(item)}
                  >
                    <EmblemIcon name={item.name} />
                    <span className="qcp-main">
                      <strong>{item.name}</strong>
                      {(item.detail || multiHost) && (
                        <small>
                          {[item.detail, multiHost ? item.hostName : ""].filter(Boolean).join(" · ")}
                        </small>
                      )}
                    </span>
                    <span className="qcp-meta">
                      <span className={`qcp-dot${item.online ? " is-online" : ""}`} aria-hidden="true" />
                      <span className="qcp-tag">{item.online ? "在线" : "离线"}</span>
                      {selected && <CornerDownLeft size={13} className="qcp-enter" aria-hidden="true" />}
                    </span>
                  </button>
                );
              })}
            </div>
          )}

          {matchedActions.length > 0 && (
            <div className="qcp-group">
              <div className="qcp-group-label">快捷操作</div>
              {matchedActions.map((item) => {
                const idx = runningIndex++;
                const selected = idx === cursor;
                return (
                  <button
                    key={item.key}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    data-qcp-index={idx}
                    className={`qcp-item${selected ? " is-selected" : ""}`}
                    onMouseEnter={() => setCursor(idx)}
                    onClick={() => execute(item)}
                  >
                    <span className="qcp-glyph-box" aria-hidden="true">
                      <ActionGlyph icon={item.icon} />
                    </span>
                    <span className="qcp-main">
                      <strong>{item.label}</strong>
                      {item.detail && <small>{item.detail}</small>}
                    </span>
                    <span className="qcp-meta">
                      {item.active && <span className="qcp-tag">当前</span>}
                      {item.shortcut && <kbd>{item.shortcut}</kbd>}
                    </span>
                  </button>
                );
              })}
            </div>
          )}

          {flat.length === 0 && (
            <div className="qcp-empty">没有匹配「{query.trim()}」的结果</div>
          )}
        </div>

        <div className="qcp-footer">
          <span>↑↓ 选择 · ↵ 执行 · Esc 关闭</span>
          <span>{isMac ? "⌘⌥↓/↑ 待读/工作中 · ⌘⇧C 复制最新回复" : "Ctrl+Alt+↓/↑ 待读/工作中 · Ctrl+Shift+C 复制最新回复"}</span>
        </div>
      </div>
    </div>,
    document.body,
  );
}
