import { useCallback, useLayoutEffect, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { CalendarClock } from "lucide-react";
import type { Conversation } from "../../src/client-protocol/index.js";
import type { TaskFocus, TaskHost } from "./PolarisTasks.js";
import { AvatarProvider } from "./Avatar.js";
import { BotReferences } from "./BotReferences.js";
import { RuntimeHostContext } from "./RuntimeHost.js";
import { ScheduledTasks } from "./ScheduledTasks.js";
import { t } from "./i18n.js";

type Props = {
  host: TaskHost;
  conversations: Conversation[];
  initialBot?: string;
  openConversation: (id: string) => void;
  openTask: (task: TaskFocus) => void;
  newBot: () => void;
};

export function TaskScheduleEntry({ host, conversations, initialBot, openConversation, openTask, newBot }: Props) {
  const { connection } = host;
  const subscribe = useCallback((notify: () => void) => connection.subscribe(notify), [connection]);
  const { user, status, bots } = useSyncExternalStore(subscribe, () => connection.state);
  const owner =
    user?.role === "owner" &&
    !connection.isReadOnly &&
    !connection.isClosed &&
    !connection.identity.pendingPairing
      ? user.id
      : undefined;
  const [target, setTarget] = useState<{ connection: TaskHost["connection"]; owner: string }>();
  // Preserve the form on a transport interruption, never across a new pairing or owner.
  const open = target?.connection === connection && target.owner === owner;
  useLayoutEffect(() => {
    if (target && !open) setTarget(undefined);
  }, [target, open]);
  if (!owner) return null;
  const close = () => setTarget(undefined);
  const label = t("定时任务");
  return (
    <>
      <button
        type="button"
        className="tt-schedules"
        title={label}
        aria-label={label}
        aria-haspopup="dialog"
        disabled={status !== "online"}
        onClick={(event) => {
          event.currentTarget.focus({ preventScroll: true });
          setTarget({ connection, owner });
        }}
      >
        <CalendarClock size={16} aria-hidden />
        <span>{label}</span>
      </button>
      {open &&
        createPortal(
          <RuntimeHostContext.Provider value={host.name}>
            <AvatarProvider connection={connection} conversations={conversations}>
              <BotReferences bots={bots}>
                <ScheduledTasks
                  connection={connection}
                  bots={bots}
                  conversations={conversations}
                  initialBot={initialBot}
                  close={close}
                  openTask={taskId => {
                    const hub = connection.identity.hubPublicKey;
                    if (!hub) return;
                    close();
                    openTask({ taskId, hostId: host.id, hub, owner });
                  }}
                  newBot={() => {
                    close();
                    newBot();
                  }}
                  openConversation={(id) => {
                    close();
                    openConversation(id);
                  }}
                />
              </BotReferences>
            </AvatarProvider>
          </RuntimeHostContext.Provider>,
          document.body,
        )}
    </>
  );
}
