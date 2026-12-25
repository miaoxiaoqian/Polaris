import { useCallback, useId, useLayoutEffect, useRef, useState } from "react";
import { AudioLines, Mic, MicOff, PhoneOff, SendHorizontal, Square } from "lucide-react";
import { useBackAction } from "./back-navigation.js";
import { playReply, recordSentence, TalkIssue } from "./mobile-talk-media.js";
import "./mobile-talk.css";

type Props = {
  turn: (
    request: {
      id: string;
      previous?: string;
      agent?: string;
      audio?: string;
      format?: string;
      text?: string;
      session: string;
    },
    signal: AbortSignal,
  ) => Promise<{ transcript: string; text: string; audio?: string; format?: string }>;
  agents: { id: string; name: string }[];
  host?: string;
  speech?: boolean;
  onClose: () => void;
};
type Call = { controller: AbortController; continuous: boolean; finish?: () => void };
type Exchange = { id: string; question: string; answer: string };
const actions = {
  idle: "开始说话",
  requesting: "取消开启",
  listening: "说完了",
  waiting: "取消等待",
  playing: "打断播报",
};
const status = {
  idle: "麦克风已关闭",
  requesting: "正在开启麦克风…",
  listening: "正在听，停顿后自动发送",
  waiting: "正在等待回复…",
  playing: "正在播报回复",
};

export default function MobileTalk({ turn, agents, onClose, host, speech }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const title = useId();
  const current = useRef<Call | null>(null);
  const previous = useRef<string | undefined>(undefined);
  const [session, setSession] = useState(() => crypto.randomUUID());
  const [selected, setSelected] = useState<Props["agents"][number]>();
  const [phase, setPhase] = useState<keyof typeof actions>("idle");
  const [auto, setAuto] = useState(false);
  const [notice, setNotice] = useState("");
  const [history, setHistory] = useState<Exchange[]>([]);
  const [draft, setDraft] = useState("");
  const agent = selected?.id;
  const target = agents.find((item) => item.id === agent);
  const unavailable = !!selected && !target;
  const recipient = target?.name || selected?.name || "中枢";
  const stop = useCallback((message = "") => {
    current.current?.controller.abort();
    current.current = null;
    setPhase("idle");
    setAuto(false);
    setNotice(message);
  }, []);
  function switchTo(id: string) {
    const next = agents.find((item) => item.id === id);
    if (id && !next) return;
    stop();
    previous.current = undefined;
    setSession(crypto.randomUUID());
    setSelected(next);
    setHistory([]);
    setDraft("");
  }
  const close = () => {
    stop();
    onClose();
  };
  useBackAction(dialog, close);
  useLayoutEffect(() => {
    // A temporary disconnect must never reroute an existing conversation.
    if (unavailable) stop();
  }, [unavailable, stop]);
  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    const suspend = () => {
      if (current.current) stop("对话已暂停，麦克风已关闭。");
    };
    const visibility = () => {
      if (document.hidden) suspend();
    };
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("pagehide", suspend);
    window.addEventListener("popstate", suspend);
    return () => {
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("pagehide", suspend);
      window.removeEventListener("popstate", suspend);
      current.current?.controller.abort();
      current.current = null;
      node.close();
    };
  }, [stop]);
  useLayoutEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [history]);

  async function run(text?: string) {
    if (unavailable || current.current || document.hidden || !dialog.current?.open) return;
    const call: Call = { controller: new AbortController(), continuous: !text };
    current.current = call;
    const { signal } = call.controller;
    setAuto(call.continuous);
    setNotice("");
    let failure = "无法开启麦克风，请检查权限或输入文字。";
    let context: AudioContext | undefined;
    const closeAudio = () => void context?.close().catch(() => {});
    try {
      try {
        context = new AudioContext();
        signal.addEventListener("abort", closeAudio, { once: true });
        void context.resume().catch(() => {});
      } catch {
        // Text stays available on devices without Web Audio.
      }
      if (
        !text &&
        (!context || !navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined")
      )
        throw new TalkIssue("当前环境不支持录音，请使用安全连接或输入文字。");
      do {
        let payload;
        if (text) payload = { text };
        else {
          failure = "无法开启麦克风，请检查权限或输入文字。";
          setPhase("requesting");
          payload = await recordSentence(context!, signal, (finish) => {
            call.finish = finish;
            setPhase("listening");
          });
          call.finish = undefined;
          if (signal.aborted) return;
        }
        const id = crypto.randomUUID();
        setPhase("waiting");
        failure = "没有收到回复，请检查主机连接与语音设置。";
        const reply = await turn(
          { id, session, previous: previous.current, ...(agent ? { agent } : {}), ...payload },
          signal,
        );
        if (signal.aborted) return;
        previous.current = id;
        const question = text || reply.transcript?.trim();
        if (!question) {
          setNotice(reply.text?.trim() || "没能识别这段语音，请重试或输入文字。");
          return;
        }
        if (text) setDraft("");
        const answer = reply.text || (reply.audio ? "语音回复" : "未收到回复内容");
        setHistory((items) => [...items, { id, question, answer }]);
        if (reply.audio) {
          setPhase("playing");
          failure = "无法播放语音，请查看文字回复。";
          if (!context) throw new TalkIssue(failure);
          await playReply(context, reply.audio, signal);
        }
      } while (call.continuous && !signal.aborted);
    } catch (error) {
      if (!signal.aborted) setNotice(error instanceof TalkIssue ? error.message : failure);
    } finally {
      signal.removeEventListener("abort", closeAudio);
      if (!signal.aborted) closeAudio();
      if (current.current === call) {
        current.current = null;
        setAuto(false);
        setPhase("idle");
      }
    }
  }

  function action() {
    if (phase === "idle") return void run();
    if (phase === "listening") return current.current?.finish?.();
    const resume = phase === "playing" && auto;
    stop();
    if (resume) void run();
  }
  function mute() {
    if (phase === "listening" || phase === "requesting") return stop("已静音，未发送当前录音。");
    if (current.current) current.current.continuous = false;
    setAuto(false);
  }

  return (
    <dialog
      className="mobile-talk"
      ref={dialog}
      aria-labelledby={title}
      onClose={(event) => {
        if (!event.currentTarget.open) close();
      }}
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
    >
      <header>
        <h2 id={title}>语音对话</h2>
        <select aria-label="对话对象" value={agent ?? ""} onChange={(event) => switchTo(event.target.value)}>
          <option value="">中枢</option>
          {unavailable && (
            <option value={agent} disabled>
              {recipient}（离线）
            </option>
          )}
          {agents.map(({ id, name }) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </select>
        <button type="button" className="talk-hangup" onClick={close}>
          <PhoneOff size={17} aria-hidden />
          挂断
        </button>
      </header>
      <div className="talk-log" role="log" aria-label="本次对话" ref={log}>
        {!history.length && (
          <div className="talk-intro">
            <AudioLines size={36} aria-hidden />
            <strong>和{recipient}对话</strong>
            <span>
              {host && (
                <>
                  <bdi>{host}</bdi> ·{" "}
                </>
              )}
              {speech ? "语音和文字回复" : "文字回复"}
            </span>
            <span>
              点开始后，停顿时自动发送录音。
              <br />
              每句最长 60 秒，回复后继续听。
            </span>
            <small>试着说「我的待办」或「记一下明天交周报」</small>
            {speech && <small>回复文字将交给主机配置的语音服务播报。</small>}
          </div>
        )}
        {history.map(({ id, question, answer }) => (
          <div key={id}>
            <p dir="auto" className="talk-question">
              <span className="tt-sr">我说</span>
              {question}
            </p>
            <p dir="auto">
              <span className="tt-sr">{recipient}回复</span>
              {answer}
            </p>
          </div>
        ))}
      </div>
      <div
        className="talk-status"
        role="status"
        data-active={phase === "listening" || unavailable || !!notice}
      >
        {unavailable ? "助手已离线，可等待恢复或切换对象。" : notice || status[phase]}
      </div>
      <div className="talk-controls">
        <button type="button" className="talk-main" onClick={action} disabled={unavailable}>
          {phase === "idle" ? <Mic size={19} aria-hidden /> : <Square size={16} aria-hidden />}
          {actions[phase]}
        </button>
        {auto && (
          <button type="button" onClick={mute}>
            <MicOff size={17} aria-hidden />
            静音
          </button>
        )}
      </div>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (draft.trim() && phase === "idle") void run(draft.trim());
        }}
      >
        <input
          type="text"
          enterKeyHint="send"
          aria-label="输入文字"
          placeholder="输入文字"
          autoComplete="off"
          maxLength={2000}
          value={draft}
          disabled={phase !== "idle"}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229))
              event.preventDefault();
          }}
        />
        <button
          type="submit"
          aria-label="发送文字"
          disabled={unavailable || !draft.trim() || phase !== "idle"}
        >
          <SendHorizontal size={19} aria-hidden />
        </button>
      </form>
    </dialog>
  );
}
