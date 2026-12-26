import { useEffect, useRef, type RefObject } from "react";
import { searchTextParts } from "./search-highlight.js";

const name = "conversation-search-match";

function textRanges(target: Element, query: string): Range[] {
  // Syntax highlighting and inline Markdown split visible words across text
  // nodes. Join consecutive nodes within a prose block, never across paragraphs.
  const groups: { block: Element; nodes: Text[] }[] = [];
  const walker = document.createTreeWalker(target, NodeFilter.SHOW_TEXT);
  let node: Node | null;
  while ((node = walker.nextNode())) {
    const parent = node.parentElement;
    if (!parent || parent.closest('label, select, textarea, input, svg, script, style, [hidden], [aria-hidden="true"], .message-reference, .bot-reply-source') || !target.matches(".background-task-name") && parent.closest("button")) continue;
    const block = parent.closest("p, li, pre, td, th, h1, h2, h3, h4, h5, h6") ?? parent.closest("div, section") ?? target;
    if (groups.at(-1)?.block !== block) groups.push({ block, nodes: [] });
    groups.at(-1)!.nodes.push(node as Text);
  }
  const ranges: Range[] = [];
  for (const { nodes } of groups) {
    let offset = 0, index = 0, nodeOffset = 0;
    for (const part of searchTextParts(nodes.map(node => node.data).join(""), query)) {
      if (part.match) {
        while (index < nodes.length - 1 && nodeOffset + nodes[index]!.length <= offset) nodeOffset += nodes[index++]!.length;
        const range = document.createRange(); range.setStart(nodes[index]!, offset - nodeOffset);
        const end = offset + part.text.length;
        while (index < nodes.length - 1 && nodeOffset + nodes[index]!.length < end) nodeOffset += nodes[index++]!.length;
        range.setEnd(nodes[index]!, end - nodeOffset); ranges.push(range);
      }
      offset += part.text.length;
    }
  }
  return ranges;
}

// WebKit may repaint a long message for each registered range, including
// matches far off screen. Cache their vertical positions relative to the
// reply and move a small overscan window without searching the text again.
function paintMatches(highlight: Highlight, ranges: Range[], message: Element, view: HTMLElement) {
  if (ranges.length <= 32) {
    for (const range of ranges) highlight.add(range);
    return;
  }
  let offsets: { top: number; bottom: number }[] | undefined, frame = 0;
  const update = () => {
    frame = 0;
    const origin = message.getBoundingClientRect().top;
    const box = view.getBoundingClientRect();
    const top = box.top - origin - 64, bottom = box.bottom - origin + 64;
    offsets ??= ranges.map(range => {
      const rect = range.getBoundingClientRect();
      return { top: rect.top - origin, bottom: rect.bottom - origin };
    });
    offsets.forEach((hit, index) => {
      const range = ranges[index]!;
      const show = hit.bottom > top && hit.top < bottom;
      if (show === highlight.has(range)) return;
      if (show) highlight.add(range);
      else highlight.delete(range);
    });
  };
  const schedule = () => { if (!frame) frame = requestAnimationFrame(update); };
  const remeasure = () => { offsets = undefined; schedule(); };
  const layout = new ResizeObserver(remeasure);
  // Text can reflow in a fixed-height block without resizing its container.
  const styles = new MutationObserver(remeasure);
  styles.observe(message, { subtree: true, attributeFilter: ["class", "style", "open"] });
  styles.observe(document.documentElement, { attributeFilter: ["style"] });
  layout.observe(message); layout.observe(view);
  view.addEventListener("scroll", schedule, { passive: true });
  // An inner scroll (e.g. a code block) moves words within the reply.
  message.addEventListener("scroll", remeasure, true);
  schedule();
  return () => {
    styles.disconnect(); layout.disconnect(); cancelAnimationFrame(frame);
    view.removeEventListener("scroll", schedule);
    message.removeEventListener("scroll", remeasure, true);
  };
}

/** Paint only the located message. No DOM replacement, selection change or
 * copied-text mutation; each pane removes only the ranges it owns. */
export function useSearchMessageHighlight(root: RefObject<HTMLElement | null>, messageId: string | undefined, query: string | undefined, locate: (range: Range) => void) {
  const locateLatest = useRef(locate); locateLatest.current = locate;
  useEffect(() => {
    const node = root.current;
    if (!node || !messageId || !query || !globalThis.CSS?.highlights || typeof Highlight === "undefined") return;
    const registry = CSS.highlights;
    const highlight = registry.get(name) ?? new Highlight();
    registry.set(name, highlight);
    let ranges: Range[] = [], frame = 0, revealFrame = 0, revealed = false;
    let painted: Element | null = null;
    let stopTracking: (() => void) | undefined;
    const clear = () => {
      stopTracking?.(); stopTracking = undefined;
      for (const range of ranges) highlight.delete(range);
      ranges = [];
    };
    const paint = () => {
      frame = 0; clear();
      const id = CSS.escape(messageId);
      const target = node.querySelector(`[data-message-id="${id}"] .message-blocks, [data-background-message-id="${id}"] .background-task-name, [data-steer-message-id="${id}"] .message-blocks`);
      painted = target;
      if (!target) return;
      ranges = textRanges(target, query);
      stopTracking = paintMatches(highlight, ranges, target, node);
      if (ranges.length && !revealed && !revealFrame) {
        // Let virtual row measurement/positioning commit before refining the
        // location to the actual word (a long reply may be taller than a pane).
        revealFrame = requestAnimationFrame(() => {
          revealFrame = requestAnimationFrame(() => {
            revealFrame = 0;
            const first = ranges[0];
            if (first?.getClientRects().length) { revealed = true; locateLatest.current(first); }
          });
        });
      }
    };
    // Virtual rows and Markdown may arrive late. Once mounted, streaming
    // elsewhere must not rebuild every range in a long reply. Moving the
    // target can collapse live ranges even if it is immediately reinserted.
    const observer = new MutationObserver(records => {
      if (frame) return;
      const target = painted;
      if (target && node.contains(target) && !records.some(record =>
        target.contains(record.target) || [...record.removedNodes].some(removed => removed.contains(target))
      )) return;
      frame = requestAnimationFrame(paint);
    });
    observer.observe(node, { childList: true, subtree: true, characterData: true });
    paint();
    return () => {
      observer.disconnect(); cancelAnimationFrame(frame); cancelAnimationFrame(revealFrame); clear();
      // Keep the single empty registry entry: another pane may own this same
      // Highlight while its target is temporarily outside the virtual window.
    };
  }, [root, messageId, query]);
}
