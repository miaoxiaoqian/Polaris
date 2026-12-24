import { writeClipboardText } from "./clipboard-write.js";
import { Children, isValidElement, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Check, ChevronDown, ChevronUp, Copy, WrapText } from "lucide-react";
import { t, useLocale } from "./i18n.js";
import "./code-block.css";

const LONG_CODE_LINES = 28;

/** Raw tool output is escaped text; Markdown supplies its sanitized code tree. */
export function CodeBlock({ children, text, language, className = "", copyLabel }: { children?: ReactNode; text?: string; language?: string; className?: string; copyLabel?: string }) {
  useLocale();
  const root = useRef<HTMLDivElement>(null), revision = useRef(0), timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [copied, setCopied] = useState(false), [failed, setFailed] = useState(false);
  const [wrapped, setWrapped] = useState(false), [folded, setFolded] = useState(false), [lineCount, setLineCount] = useState(0);
  useLayoutEffect(() => {
    setCopied(false); setFailed(false); setFolded(false);
    const raw = text ?? root.current?.querySelector("code")?.textContent ?? "";
    const trimmed = raw.endsWith("\n") ? raw.slice(0, -1) : raw;
    setLineCount(trimmed ? trimmed.split("\n").length : 0);
    // A delayed clipboard result belongs only to this output and the latest click.
    return () => { revision.current++; clearTimeout(timer.current); };
  }, [text, children]);
  const code = Children.toArray(children).find(child => isValidElement<{ className?: string }>(child) && child.type === "code");
  const label = language ?? (isValidElement<{ className?: string }>(code) ? code.props.className?.match(/(?:^|\s)language-([\w+-]+)/)?.[1] : undefined);
  // Only explicit prose labels opt into soft wrapping. Untyped output, code and
  // diagram languages keep their columns; never guess from the text itself.
  const plainText = /^(?:text|txt|plaintext)$/i.test(label ?? "");
  const isLong = lineCount >= LONG_CODE_LINES;
  const canFold = isLong && !className.includes("run-code");
  const heading = isLong ? (label ? `${label} · ${lineCount} 行` : `${lineCount} 行`) : label;
  const copy = async () => {
    const request = ++revision.current;
    try {
      await writeClipboardText(text ?? root.current?.querySelector("code")?.textContent ?? "");
      if (request !== revision.current) return;
      setCopied(true); setFailed(false); clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), 2000);
    } catch { if (request === revision.current) { clearTimeout(timer.current); setCopied(false); setFailed(true); } }
  };
  return <div ref={root} className={`code-block readable-code${plainText ? " is-plain-text" : ""}${wrapped && !plainText ? " is-wrapped" : ""}${canFold && folded ? " is-folded" : ""} ${className}`}>
    {heading && <span className="code-language">{heading}</span>}
    {(!plainText || canFold) && <div className="code-extra-tools">
      {!plainText && <button type="button" className="code-tool-btn" aria-pressed={wrapped} aria-label="切换自动换行" title={wrapped ? "取消自动换行" : "自动换行"} onClick={() => setWrapped(v => !v)}><WrapText size={13} aria-hidden="true"/></button>}
      {canFold && <button type="button" className="code-tool-btn" aria-expanded={!folded} aria-label={folded ? "展开代码" : "收起代码"} title={folded ? "展开全部代码" : "收起长代码"} onClick={() => setFolded(v => !v)}>{folded ? <ChevronDown size={13} aria-hidden="true"/> : <ChevronUp size={13} aria-hidden="true"/>}</button>}
    </div>}
    <button type="button" className="code-copy" aria-label={copyLabel ?? t("复制代码")} onClick={() => void copy()}>{copied ? <Check size={13}/> : <Copy size={13}/>}<span>{copied ? t("已复制") : t("复制")}</span></button>
    <span className="code-copy-status" role="status">{copied ? t("已复制") : ""}</span>
    <pre>{text !== undefined ? <code>{text}</code> : children}</pre>
    {canFold && folded && <button type="button" className="code-fold-veil" onClick={() => setFolded(false)}><ChevronDown size={13} aria-hidden="true"/><span>展开全部 {lineCount} 行</span></button>}
    {failed && <small className="code-copy-error" role="alert">{t("复制失败，请手动选择内容。")}</small>}
  </div>;
}
