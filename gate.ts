import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { configPath, getConfig, projectConfigPath } from "./config.ts";
import { showMenu } from "./menu.ts";

const MENU_ALLOW = "Разрешить";
const MENU_ALLOWLIST = "Добавить в allow-лист…";
const MENU_BLOCK = "Запретить";
const SCOPE_PROJECT = "Для проекта";
const SCOPE_GLOBAL = "Глобально";
const SCOPE_CANCEL = "Отмена";

function normalize(command: string): string {
  return command.trim().replace(/\s+/g, " ");
}

function matches(command: string, patterns: string[]): boolean {
  const lower = command.toLowerCase();
  return patterns.some((pattern) => lower.includes(pattern.toLowerCase()));
}

// Appends the command to gate.allow in the chosen config file, preserving the
// rest of the file. getConfig() reloads by mtime, so later calls see it.
function addToAllowList(command: string, path: string): void {
  let data: Record<string, unknown> = {};
  try {
    data = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
  } catch {
    // Missing or malformed file: start fresh.
  }
  const gate = (typeof data.gate === "object" && data.gate !== null ? data.gate : {}) as Record<string, unknown>;
  const allow = Array.isArray(gate.allow) ? [...gate.allow] : [];
  if (!allow.includes(command)) allow.push(command);
  data.gate = { ...gate, allow };
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(data, null, 2)}\n`, "utf8");
}

export function installGate(pi: ExtensionAPI): void {
  // Side-effect commands ask the user through a menu: one-time approval, or a
  // durable allow-list entry scoped to the project or globally. Consent happens
  // inside the call, so nothing has to survive between agent runs.
  pi.on("tool_call", async (event, ctx) => {
    const config = getConfig(ctx.cwd);
    if (!config.gate.enabled) return;
    if (!isBash(event)) return;
    const command = normalize(String(event.input.command ?? ""));
    if (matches(command, config.gate.allow)) return;
    if (!matches(command, config.gate.block)) return;

    if (!ctx.hasUI) {
      return {
        block: true,
        reason:
          `pi-leash gate: side-effect command requires explicit user agreement, ` +
          `but this run has no UI for a confirmation menu. Re-run it in the TUI, ` +
          `or add the command to gate.allow. Command: ${command}`,
      };
    }

    const choice = await showMenu(ctx, {
      title: "pi-leash gate: side-effect command",
      text: command,
      actions: [
        { value: MENU_ALLOW, label: MENU_ALLOW },
        { value: MENU_ALLOWLIST, label: MENU_ALLOWLIST },
        { value: MENU_BLOCK, label: MENU_BLOCK },
      ],
    });
    if (choice === MENU_ALLOW) return;
    if (choice === MENU_ALLOWLIST) {
      const scope = await showMenu(ctx, {
        title: "pi-leash: add this pattern to gate.allow",
        text: command,
        actions: [
          { value: SCOPE_PROJECT, label: SCOPE_PROJECT },
          { value: SCOPE_GLOBAL, label: SCOPE_GLOBAL },
          { value: SCOPE_CANCEL, label: SCOPE_CANCEL },
        ],
      });
      if (scope === SCOPE_PROJECT || scope === SCOPE_GLOBAL) {
        addToAllowList(command, scope === SCOPE_GLOBAL ? configPath() : projectConfigPath(ctx.cwd));
        return;
      }
    }
    return {
      block: true,
      reason: `pi-leash gate: blocked by the user in the confirmation menu. Command: ${command}`,
    };
  });
}

function isBash(event: { toolName?: string; input?: unknown }): boolean {
  return event.toolName === "bash" && typeof event.input === "object" && event.input !== null && "command" in event.input;
}
