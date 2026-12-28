import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { configPath, projectConfigPath } from "./config.ts";
import { showMenu } from "./menu.ts";

type PatternSection = {
  enabled?: boolean;
  patterns?: string[];
  block?: string[];
  allow?: string[];
  patternsDisabled?: string[];
  blockDisabled?: string[];
  allowDisabled?: string[];
};

type RawConfig = {
  reminder?: boolean;
  gate?: PatternSection;
  privacy?: PatternSection;
};

type Scope = "global" | "project";
type PatternKind = "block" | "allow" | "patterns";

function listKey(kind: PatternKind): "block" | "allow" | "patterns" {
  return kind;
}

function disabledKey(kind: PatternKind): string {
  return `${listKey(kind)}Disabled`;
}

function sectionLabel(kind: PatternKind): string {
  return kind === "block" ? "block-паттерны" : kind === "allow" ? "allow-паттерны" : "privacy-паттерны";
}

function loadRaw(path: string): RawConfig {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as RawConfig;
  } catch {
    // Missing or malformed file: start fresh.
    return {};
  }
}

function saveRaw(path: string, data: RawConfig): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(data, null, 2)}\n`, "utf8");
}

// Config keys are opt-out: absent means enabled, like getConfig() treats them.
function stateLabel(on: boolean | undefined): string {
  return on === false ? "выкл" : "вкл";
}

// Active patterns exclude temporarily disabled ones (the checkbox state).
function activePatterns(section: PatternSection | undefined, kind: PatternKind): string[] {
  const list = section?.[listKey(kind)] ?? [];
  const disabled = new Set(section?.[disabledKey(kind)] ?? []);
  return list.filter((pattern) => !disabled.has(pattern));
}

export function installSettings(pi: ExtensionAPI): void {
  pi.registerCommand("leash", {
    description: "pi-leash settings: toggles, pattern checkboxes and allow-lists",
    handler: async (_args, ctx) => {
      if (!ctx.hasUI) {
        ctx.ui.notify("pi-leash settings need a TUI run.", "warning");
        return;
      }
      let scope: Scope = "global";
      const target = () => (scope === "global" ? configPath() : projectConfigPath(ctx.cwd));
      for (;;) {
        const raw = loadRaw(target());
        const choice = await showMenu(ctx, {
          title: "pi-leash settings",
          // Scope prefix keeps the hint readable when cwd equals the agent dir and
          // both config paths would otherwise look identical.
          hint: `${scope === "global" ? "глобальный" : "проектный"}: ${target()}`,
          actions: [
            { value: "scope", label: `Файл: ${scope === "global" ? "глобальный" : "проектный"}` },
            { value: "reminder", label: `Reminder: ${stateLabel(raw.reminder)}` },
            { value: "gate", label: `Gate: ${stateLabel(raw.gate?.enabled)}` },
            { value: "privacy", label: `Privacy: ${stateLabel(raw.privacy?.enabled)}` },
            { value: "block", label: `Block-паттерны (${activePatterns(raw.gate, "block").length})` },
            { value: "allow", label: `Allow-паттерны (${activePatterns(raw.gate, "allow").length})` },
            { value: "patterns", label: `Privacy-паттерны (${activePatterns(raw.privacy, "patterns").length})` },
            { value: "exit", label: "Готово" },
          ],
        });
        if (choice === undefined || choice === "exit") return;
        if (choice === "scope") {
          scope = scope === "global" ? "project" : "global";
          continue;
        }
        const data = loadRaw(target());
        if (choice === "reminder") {
          data.reminder = data.reminder === false;
          saveRaw(target(), data);
        } else if (choice === "gate") {
          data.gate = { ...data.gate, enabled: data.gate?.enabled === false };
          saveRaw(target(), data);
        } else if (choice === "privacy") {
          data.privacy = { ...data.privacy, enabled: data.privacy?.enabled === false };
          saveRaw(target(), data);
        } else {
          await editPatterns(ctx, choice, target);
        }
      }
    },
  });
}

// Pattern editor: each pattern row toggles its checkbox (temporarily disable),
// "Удалить…" asks for a pattern and confirms the removal, "Добавить…" asks for a
// new one. Every change is written back to the target config immediately.
async function editPatterns(ctx: ExtensionContext, kind: PatternKind, target: () => string): Promise<void> {
  const title = `pi-leash: ${sectionLabel(kind)}`;
  for (;;) {
    const raw = loadRaw(target());
    const section = kind === "patterns" ? raw.privacy : raw.gate;
    const all = section?.[listKey(kind)] ?? [];
    const disabled = new Set(section?.[disabledKey(kind)] ?? []);
    const choice = await showMenu(ctx, {
      title,
      // The action rows already list every pattern with its checkbox; notes would
      // only duplicate them and push the interactive rows out of short panes.
      notes: all.length ? [] : ["Паттернов нет"],
      actions: [
        ...all.map((pattern, index) => ({ value: `toggle:${index}`, label: `${disabled.has(pattern) ? "[ ]" : "[✓]"} ${pattern}` })),
        { value: "remove", label: "Удалить…" },
        { value: "add", label: "Добавить…" },
        { value: "back", label: "Назад" },
      ],
    });
    if (choice === undefined || choice === "back") return;
    const next = loadRaw(target());
    const current = (kind === "patterns" ? next.privacy : next.gate) ?? {};
    const list = [...(current[listKey(kind)] ?? [])];
    const disabledList = [...(current[disabledKey(kind)] ?? [])];
    if (choice.startsWith("toggle:")) {
      const pattern = list[Number(choice.slice("toggle:".length))];
      if (pattern !== undefined) {
        if (disabledList.includes(pattern)) disabledList.splice(disabledList.indexOf(pattern), 1);
        else disabledList.push(pattern);
      }
    } else if (choice === "remove") {
      const pick = await showMenu(ctx, {
        title: `pi-leash: удалить ${sectionLabel(kind)}`,
        // The action rows already list every pattern; notes would duplicate them.
        notes: all.length ? [] : ["Паттернов нет"],
        actions: [
          ...all.map((pattern, index) => ({ value: String(index), label: pattern })),
          { value: "back", label: "Назад" },
        ],
      });
      if (pick !== undefined && pick !== "back") {
        const pattern = list[Number(pick)];
        if (pattern !== undefined && (await ctx.ui.confirm("Удалить паттерн?", pattern))) {
          const index = list.indexOf(pattern);
          if (index >= 0) list.splice(index, 1);
          const disabledIndex = disabledList.indexOf(pattern);
          if (disabledIndex >= 0) disabledList.splice(disabledIndex, 1);
        }
      }
    } else if (choice === "add") {
      const value = (await ctx.ui.input("Паттерн:", "например: git push"))?.trim();
      if (value && !list.includes(value)) list.push(value);
      const disabledIndex = value ? disabledList.indexOf(value) : -1;
      if (disabledIndex >= 0) disabledList.splice(disabledIndex, 1);
    }
    const merged: PatternSection = { ...current, [listKey(kind)]: list, [disabledKey(kind)]: disabledList };
    if (kind === "patterns") next.privacy = merged;
    else next.gate = merged;
    saveRaw(target(), next);
  }
}