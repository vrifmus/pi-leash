import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { type Component, type TUI, isKeyRelease, matchesKey, replaceControlCharacters, truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";

// Pi 1.9.0 has this method on its renderers, but not on the public widget TUI type.
function canReadFocus(tui: TUI): tui is TUI & { getFocusedComponent(): Component | null } {
  return "getFocusedComponent" in tui && typeof tui.getFocusedComponent === "function";
}

const navigationHelp = "↑↓ Navigate · Enter Select · PgUp/PgDn Scroll · Esc Cancel";
const resizeHelp = "Resize window · Esc";

type Corners = { topL: string; topR: string; botL: string; botR: string };
const SHARP: Corners = { topL: "┌", topR: "┐", botL: "└", botR: "┘" };
const ROUNDED: Corners = { topL: "╭", topR: "╮", botL: "╰", botR: "╯" };

// Zellij rounds pane frame corners by default; mirror its config.kdl choice so
// menu borders match the surrounding panes. A missing config means zellij defaults.
let cornersCache: Corners | null = null;
function corners(): Corners {
  if (cornersCache) return cornersCache;
  const dirs = [process.env.ZELLIJ_CONFIG_DIR?.trim(), join(homedir(), ".config", "zellij")].filter((dir): dir is string => Boolean(dir));
  for (const dir of dirs) {
    let raw: string;
    try {
      raw = readFileSync(join(dir, "config.kdl"), "utf8");
    } catch {
      continue;
    }
    let inFrames = false;
    let rounded: boolean | null = null;
    for (const line of raw.split(/\r?\n/)) {
      if (/^\s*pane_frames\s*\{/.test(line)) {
        inFrames = true;
        continue;
      }
      if (!inFrames) continue;
      if (/^\s*\}/.test(line)) break;
      const match = line.match(/^\s*(?:border_)?rounded_corners\s+(true|false)/);
      if (match) rounded = match[1] === "true";
    }
    if (rounded !== null) {
      cornersCache = rounded ? ROUNDED : SHARP;
      return cornersCache;
    }
  }
  cornersCache = ROUNDED;
  return cornersCache;
}

type MenuOptions<T extends string> = {
  title: string;
  hint?: string;
  text?: string;
  // Full text shown as a single collapsed line; Space expands it in place.
  collapsible?: string;
  notes?: string[];
  warning?: string;
  actions: { value: T; label: string }[];
};

type BodyItem = { kind: "text" | "dim" | "sep" | "action"; line: string; index?: number; first?: boolean };

// Framed confirmation menu in the pi-stage visual style: title in the top
// border, literal text, notes and actions in one scrollable body. Hidden rows
// are marked with "…" so nothing disappears silently. Esc/Ctrl+C resolves
// undefined so callers can fail closed.
export function showMenu<T extends string>(ctx: ExtensionContext, options: MenuOptions<T>): Promise<T | undefined> {
  const { title, hint, text, collapsible, notes = [], warning } = options;
  const hasText = text !== undefined || collapsible !== undefined;
  const collapsibleOneLine = collapsible === undefined ? "" : collapsible.trim().replace(/\s*\r?\n\s*/g, " ");
  // Render the literal source, not a Markdown projection that could hide parts of it.
  const lines = (text ?? "").split(/\r?\n/).map((line) => replaceControlCharacters(line.replaceAll("\t", "    ")));
  const actions = options.actions;
  const widget = "pi-leash-menu";
  return new Promise<T | undefined>((resolve) => {
    ctx.ui.setWidget(widget, (tui, theme) => {
      let offset = 0, selected = 0, widthCache = 0, windowRows = 0, totalRows = 0, actionBase = 0, expanded = false;
      let wrapped: string[] = [], noteLines: string[] = [], helpLines: string[] = [], actionLines: string[][] = [];
      let shown = false, disposed = false;
      function done(choice?: T) {
        if (disposed) return;
        disposed = true;
        // Drop the input listener with the menu: a stale handler would keep
        // consuming keys (consume: true) from the next menu or widget.
        unsubscribe();
        resolve(choice);
        ctx.ui.setWidget(widget, undefined);
      }
      const clampOffset = () => {
        // When the list overflows, the top ellipsis row takes one body slot, so the
        // last offset must leave room for the final item: total - window + 1.
        const max = totalRows > windowRows ? Math.max(0, totalRows - windowRows + 1) : 0;
        offset = Math.min(Math.max(0, offset), max);
      };
      const unsubscribe = ctx.ui.onTerminalInput((data) => {
        if (isKeyRelease(data)) return { consume: true };
        const key = (name: Parameters<typeof matchesKey>[1]) => matchesKey(data, name);
        if (key("escape") || key("ctrl+c")) done();
        else if (shown) {
          const moveSelection = (delta: number) => {
            selected = Math.min(actions.length - 1, Math.max(0, selected + delta));
            const row = actionBase + selected;
            // Mirror the render's window math: ellipsis rows eat body space, so the
            // visible item range changes with the offset and follow must account
            // for them or the active row would stay hidden.
            const visibleAt = (off: number) => {
              const top = off > 0 ? 1 : 0;
              return windowRows - top - (off + (windowRows - top) < totalRows ? 1 : 0);
            };
            if (row < offset || row >= offset + visibleAt(offset)) {
              // Iterate: the visible window shrinks or grows with the offset itself
              // (ellipsis rows), so one step is not enough to keep the row inside.
              let off = Math.max(0, Math.min(totalRows - 1, row - (windowRows - 1)));
              for (let i = 0; i < 4; i += 1) {
                const vis = visibleAt(off);
                if (row >= off && row < off + vis) break;
                off = Math.max(0, Math.min(totalRows - 1, row - vis + 1));
              }
              offset = off;
            }
          };
          if (key("enter")) done(actions[selected].value);
          else if (key("space") && collapsible !== undefined) {
            expanded = !expanded;
            tui.requestRender();
          } else if (key("up") || key("shift+tab")) moveSelection(-1);
          else if (key("down") || key("tab")) moveSelection(1);
          else if (key("pageUp")) offset -= windowRows;
          else if (key("pageDown")) offset += windowRows;
          else if (key("home")) offset = 0;
          else if (key("end")) offset = totalRows;
          clampOffset();
          tui.requestRender();
        }
        // Keep the editor visible, but do not edit or submit its draft during the menu.
        return { consume: true };
      });
      const previousFocus = canReadFocus(tui) ? tui.getFocusedComponent() : undefined;
      const component = {
        capturesViewportInput: true,
        render(width: number) {
          const rows = tui.terminal.rows;
          shown = width >= 24 && rows >= 14;
          if (!shown) return [truncateToWidth(resizeHelp, width)];
          const inner = width - 4;
          if (widthCache !== width) {
            wrapped = hasText ? lines.flatMap((line) => wrapTextWithAnsi(line, inner)) : [];
            noteLines = notes.flatMap((line) => wrapTextWithAnsi(line, inner));
            actionLines = actions.map(({ label }) => wrapTextWithAnsi(label, inner - 2));
            widthCache = width;
          }
          // Very short panes drop chrome to keep the frame and the list: the key
          // hints, the separator under the hint and finally the hint itself.
          // The scroll part of the hint only makes sense when the list overflows.
          const helpWithScroll = rows >= 18
            ? wrapTextWithAnsi(collapsible !== undefined ? "↑↓ Navigate · Enter Select · Space Toggle · PgUp/PgDn Scroll · Esc Cancel" : navigationHelp, inner)
            : [];
          const helpWithoutScroll = rows >= 18
            ? wrapTextWithAnsi(collapsible !== undefined ? "↑↓ Navigate · Enter Select · Space Toggle · Esc Cancel" : "↑↓ Navigate · Enter Select · Esc Cancel", inner)
            : [];
          helpLines = helpWithScroll;
          // The separator only makes sense under the hint line; menus without a
        // hint (pattern submenus, gate menu) must not draw a stray line.
        const showSep = Boolean(hint) && rows >= 16;
          const showHint = rows >= 15 ? hint : undefined;
          const c = corners();
          const border = (s: string) => theme.fg("borderAccent", s);
          const row = (s: string) => {
            const clipped = truncateToWidth(s, inner, "");
            return `${border("│")} ${clipped}${" ".repeat(inner - visibleWidth(clipped))} ${border("│")}`;
          };
          const hasContext = hasText || noteLines.length > 0;
          const textBlock = hasText && wrapped.length > 0;
          const actionRowCount = actionLines.reduce((sum, item) => sum + item.length, 0);
          const collapsibleWrap = collapsible === undefined ? [] : wrapTextWithAnsi(collapsibleOneLine, inner);
          const collapsibleRows = collapsible === undefined ? 0 : expanded ? collapsibleWrap.length : 1;
          // Space swaps description and command together with their styles:
          // default shows the wrapped description in white with the dim command
          // underneath; swapped shows the full command in white with the
          // one-line dim description underneath. The [Space] hint sits at the
          // end of the lower line.
          const descOneLine = text !== undefined ? truncateToWidth(text.replace(/\s+/g, " "), inner - 8, "…") : undefined;
          const descRows = collapsible === undefined ? wrapped.length : expanded ? (descOneLine !== undefined ? 1 : 0) : wrapped.length;
          // The scroll counter row is added to totalRows once overflow is known.
          totalRows = descRows + collapsibleRows + Number(hasContext) + noteLines.length + actionRowCount;
          // Live panes showed the widget area shrinks with chrome: header rule,
          // blank line, editor and footer. rows-9 is the worst observed budget,
          // so the bottom border survives even wrapped help and both ellipses.
          const avail = rows - 9;
          let fixedOut = 2 + Number(Boolean(showHint)) + Number(showSep) + helpLines.length + Number(Boolean(warning));
          let innerH = avail - fixedOut;
          if (innerH <= 0) return [truncateToWidth(resizeHelp, width)];
          // Reserve both ellipsis rows whenever the list overflows: the body window
          // stays stable, so selection follow never lands outside the visible body
          // and the bottom border always fits the widget area.
          // Ellipsis rows replace item rows instead of adding blank rows: the body
          // always emits exactly windowRows lines (top marker + items + bottom
          // marker), so scrolling never changes the menu height.
          let overflow = totalRows > innerH;
          if (!overflow && helpLines !== helpWithoutScroll) {
            // Nothing to scroll: drop the scroll hint and re-check the budget.
            helpLines = helpWithoutScroll;
            fixedOut = 2 + Number(Boolean(showHint)) + Number(showSep) + helpLines.length + Number(Boolean(warning));
            innerH = avail - fixedOut;
            overflow = totalRows > innerH;
          }
          // The scroll counter is itself a scroll hint: it only appears when the
          // list actually overflows, together with the ellipsis rows.
          if (overflow) totalRows += 1;
          windowRows = overflow ? Math.max(1, innerH) : totalRows;
          // Clamp before deriving the ellipsis rows: a clamped offset (PgUp to the
          // top, PgDn to the end) must not leave a stale marker behind.
          clampOffset();
          const ellTop = offset > 0 ? 1 : 0;
          const ellBottom = offset + (windowRows - ellTop) < totalRows ? 1 : 0;
          const visibleRows = windowRows - ellTop - ellBottom;
          const visible = totalRows === 0 ? [] : undefined;
          const items: BodyItem[] = [];
          const collapsibleFits = collapsible !== undefined && visibleWidth(collapsibleOneLine) <= inner;
          if (collapsible === undefined || !expanded) {
            for (const line of wrapped) items.push({ kind: "text", line });
          }
          if (collapsible !== undefined) {
            // The bottom line stays dim; the [Space] marker inside it is white
            // (default foreground) so the toggle stands out.
            if (expanded) {
              for (const line of collapsibleWrap) items.push({ kind: "text", line });
              if (descOneLine !== undefined) items.push({ kind: "dim", line: `${descOneLine} \x1b[39m[Space]` });
            } else {
              const cmd = collapsibleFits ? collapsibleOneLine : truncateToWidth(collapsibleOneLine, inner - 8, "…");
              items.push({ kind: "dim", line: `${cmd} \x1b[39m[Space]` });
            }
          }
          if (overflow) {
            items.push({ kind: "dim", line: `PgUp/PgDn: ${offset + 1}–${Math.min(offset + windowRows, totalRows)} / ${totalRows}` });
          }
          if (hasContext) items.push({ kind: "sep", line: "" });
          for (const line of noteLines) items.push({ kind: "dim", line });
          actionLines.forEach((itemLines, index) => {
            itemLines.forEach((line, j) => items.push({ kind: "action", line, index, first: j === 0 }));
          });
          actionBase = descRows + collapsibleRows + Number(overflow) + Number(hasContext) + noteLines.length;
          const body = items.slice(offset, offset + visibleRows);
          const heading = truncateToWidth(title, width - 5);
          const out = [border(`${c.topL}─ ${heading} ${"─".repeat(width - visibleWidth(heading) - 5)}${c.topR}`)];
          if (showHint) out.push(row(theme.fg("dim", showHint)));
          if (showSep) out.push(border(`├${"─".repeat(width - 2)}┤`));
          // Ellipsis slots are always reserved when the list overflows, so the
          // frame height never changes while scrolling reveals or hides them.
          if (overflow && ellTop) out.push(row(theme.fg("dim", "…")));
          for (const item of body) {
            if (item.kind === "sep") out.push(border(`├${"─".repeat(width - 2)}┤`));
            else if (item.kind === "dim") out.push(row(theme.fg("dim", item.line)));
            else if (item.kind === "text") out.push(row(item.line));
            else {
              const prefix = item.first ? (item.index === selected ? "› " : "  ") : "    ";
              const line = prefix + item.line;
              out.push(row(item.first && item.index === selected ? theme.fg("accent", line) : line));
            }
          }
          if (overflow && ellBottom) out.push(row(theme.fg("dim", "…")));
          if (warning) out.push(row(theme.fg("warning", warning)));
          for (const line of helpLines) out.push(row(theme.fg("dim", line)));
          out.push(border(`${c.botL}${"─".repeat(width - 2)}${c.botR}`));
          void visible;
          return out;
        },
        invalidate() { widthCache = 0; },
        dispose() {
          disposed = true;
          if (previousFocus !== undefined && canReadFocus(tui) && tui.getFocusedComponent() === component) {
            tui.setFocus(previousFocus);
          }
          unsubscribe();
          resolve(undefined);
        },
      };
      // Without a restorable focus target, only use the raw terminal input listener.
      if (previousFocus !== undefined) tui.setFocus(component);
      return component;
    });
  });
}