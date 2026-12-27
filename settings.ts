import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { configPath, projectConfigPath } from "./config.ts";
import { showMenu } from "./menu.ts";

type RawConfig = {
  reminder?: boolean;
  gate?: { enabled?: boolean; block?: string[]; allow?: string[] };
  privacy?: { enabled?: boolean; patterns?: string[] };
};

type Scope = "global" | "project";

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

export function installSettings(pi: ExtensionAPI): void {
  pi.registerCommand("pi-leash-settings", {
    description: "pi-leash settings: toggles and block/allow/privacy patterns",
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
          notes: [`Файл: ${target()}`],
          actions: [
            { value: "reminder", label: `Reminder: ${stateLabel(raw.reminder)}` },
            { value: "gate", label: `Gate: ${stateLabel(raw.gate?.enabled)}` },
            { value: "privacy", label: `Privacy: ${stateLabel(raw.privacy?.enabled)}` },
            { value: "block", label: `Block-паттерны (${raw.gate?.block?.length ?? 0})` },
            { value: "allow", label: `Allow-паттерны (${raw.gate?.allow?.length ?? 0})` },
            { value: "patterns", label: `Privacy-паттерны (${raw.privacy?.patterns?.length ?? 0})` },
            { value: "scope", label: `Файл: ${scope === "global" ? "глобальный" : "проектный"}` },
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
          await editPatterns(ctx, data, choice, target);
        }
      }
    },
  });
}

// Pattern list editor: each pattern removes itself on select, "Добавить…" asks
// for a new one. Every change is written back to the target config immediately.
async function editPatterns(
  ctx: ExtensionContext,
  _data: RawConfig,
  kind: "block" | "allow" | "patterns",
  target: () => string,
): Promise<void> {
  const current = kind === "block" ? _data.gate?.block : kind === "allow" ? _data.gate?.allow : _data.privacy?.patterns;
  const patterns = [...(current ?? [])];
  const title =
    kind === "block" ? "pi-leash: block-паттерны" : kind === "allow" ? "pi-leash: allow-паттерны" : "pi-leash: privacy-паттерны";
  for (;;) {
    const choice = await showMenu(ctx, {
      title,
      notes: patterns.length ? patterns : ["Паттернов нет"],
      actions: [
        ...patterns.map((pattern, index) => ({ value: `rm:${index}`, label: pattern })),
        { value: "add", label: "Добавить…" },
        { value: "back", label: "Назад" },
      ],
    });
    if (choice === undefined || choice === "back") return;
    if (choice === "add") {
      const value = (await ctx.ui.input("Паттерн:", "например: git push"))?.trim();
      if (value && !patterns.includes(value)) patterns.push(value);
    } else if (choice.startsWith("rm:")) {
      patterns.splice(Number(choice.slice(3)), 1);
    }
    const next = loadRaw(target());
    if (kind === "block") next.gate = { ...next.gate, block: patterns };
    else if (kind === "allow") next.gate = { ...next.gate, allow: patterns };
    else next.privacy = { ...next.privacy, patterns };
    saveRaw(target(), next);
  }
}