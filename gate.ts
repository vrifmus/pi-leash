import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { Context } from "@earendil-works/pi-ai";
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

// Short human-readable answer to "what does this command actually do?".
// The gate already told the user that a block pattern fired; the description
// names the side effect itself. Chained commands (&&, ;, |, newlines) are
// described action by action.
const CANNED: [string, string][] = [
  ["git commit", "Создаёт коммит: сохраняет подготовленные изменения в истории репозитория"],
  ["git push", "Отправляет коммиты текущей ветки в удалённый репозиторий"],
  ["npm i", "Устанавливает зависимости проекта из package.json в node_modules"],
  ["npm install", "Устанавливает зависимости проекта из package.json в node_modules"],
  ["npm uninstall", "Удаляет зависимость из package.json и node_modules"],
  ["winget install", "Устанавливает приложение через пакетный менеджер winget"],
  ["winget uninstall", "Удаляет приложение через winget"],
  ["rm -rf", "Рекурсивно удаляет файлы и каталоги без возможности отмены"],
  ["rm -r", "Рекурсивно удаляет файлы и каталоги без возможности отмены"],
];

function splitSegments(command: string): string[] {
  return command
    .split(/&&|\|\||;|\n|\|/)
    .map((segment) => segment.trim())
    .filter(Boolean);
}

function segmentDescription(segment: string): string {
  const lower = segment.toLowerCase();
  for (const [pattern, description] of CANNED) {
    if (lower.includes(pattern)) return description;
  }
  // Purpose-oriented wording: what the tool is used for, never a dump of its
  // arguments.
  const parts = segment.trim().split(/\s+/);
  const bin = (parts[0] ?? segment).replace(/^.*[\/\\]/, "");
  const sub = parts[1] && !parts[1].startsWith("-") ? parts[1] : "";
  switch (bin) {
    case "cd":
      return "переходит в рабочий каталог";
    case "node":
      return segment.includes("node -e") || segment.includes(" -e ")
        ? "выполняет встроенный JavaScript-код"
        : "выполняет JavaScript-код через node";
    case "npm":
      return "управляет пакетами npm";
    case "git":
      return sub ? `выполняет команду git (${sub})` : "выполняет команду git";
    case "head":
      return "оставляет начало вывода";
    case "tail":
      return "оставляет конец вывода";
    case "grep":
      return "отбирает строки по шаблону";
    case "sleep":
      return "ожидает заданное время";
    case "mkdir":
      return "создаёт каталоги";
    case "rm":
      return "удаляет файлы или каталоги";
    default:
      return `выполняет ${bin}`;
  }
}

// Heuristic fallback: no model, no UI model access or generation timeout.
function describeByHand(command: string): string {
  const segments = splitSegments(command);
  if (segments.length === 0) return "Команда оболочки с побочными эффектами";
  // Repeated technical steps collapse into a single clause, and long chains
  // stop listing auxiliary steps.
  const descriptions: string[] = [];
  for (const segment of segments) {
    const description = segmentDescription(segment);
    if (!descriptions.includes(description)) descriptions.push(description);
  }
  const shown = descriptions.slice(0, 5);
  const suffix = descriptions.length > shown.length ? " и другие вспомогательные шаги" : "";
  const joined = shown.join("; ");
  return `${joined.charAt(0).toUpperCase()}${joined.slice(1)}${suffix}.`;
}

const DESCRIPTION_TIMEOUT_MS = 6000;
const DESCRIPTION_MAX_CHARS = 240;

// The description follows the conversation language: recent user messages
// decide between Russian and English scripts.
function detectChatLanguage(ctx: ExtensionContext): "русском" | "английском" {
  try {
    const entries = ctx.sessionManager.getEntries() as Array<Record<string, unknown>>;
    const texts: string[] = [];
    for (let i = entries.length - 1; i >= 0 && texts.length < 8; i -= 1) {
      const message = entries[i]?.message as { role?: string; content?: unknown } | undefined;
      if (message?.role !== "user") continue;
      const content = message.content;
      const text =
        typeof content === "string"
          ? content
          : Array.isArray(content)
            ? content
                .filter((block) => block !== null && typeof block === "object" && (block as { type?: string }).type === "text")
                .map((block) => (block as { text?: string }).text ?? "")
                .join(" ")
            : "";
      if (text.trim()) texts.push(text);
    }
    const joined = texts.join(" ");
    const cyrillic = (joined.match(/[А-Яа-яЁё]/g) ?? []).length;
    const latin = (joined.match(/[A-Za-z]/g) ?? []).length;
    return cyrillic >= latin ? "русском" : "английском";
  } catch {
    return "русском";
  }
}

function systemPromptFor(language: string): string {
  return (
    `Ты пишешь краткое описание bash-команды для меню подтверждения pi-leash. ` +
    `Ответь на ${language} языке одним-двумя предложениями обычным текстом без markdown ` +
    `(без **, *, бэктиков, заголовков и дефисных списков). Объясни цель команды: что она ` +
    `делает и зачем это нужно; упомяни побочные эффекты. Не перечисляй каждый технический ` +
    `шаг и не приводи аргументы; для длинных цепочек (&&, ;, |) — одна-две фразы о ` +
    `совокупном результате. Не описывай вероятный результат выполнения, ошибки или ` +
    `поведение оболочки: только намерение команды. Не более 240 символов, без вступительных слов.`
  );
}

// Strips residual markdown so the menu shows plain text.
function sanitizeDescription(text: string): string {
  return text
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/\*([^*]+)\*/g, "$1")
    .replace(/`{1,3}/g, "")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^\s*[-*]\s+/gm, "• ")
    .replace(/\s+/g, " ")
    .trim();
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("description timeout")), ms);
    promise.then(
      (value) => { clearTimeout(timer); resolve(value); },
      (error) => { clearTimeout(timer); reject(error); },
    );
  });
}

// Prefers a model-generated description (long chains included); falls back to
// the heuristic when there is no model or generation is slow.
async function describeCommand(command: string, ctx: ExtensionContext): Promise<string> {
  const model = ctx.model;
  const registry = ctx.modelRegistry;
  if (model === undefined || registry === undefined) return describeByHand(command);
  const context: Context = {
    messages: [
      { role: "system", content: systemPromptFor(detectChatLanguage(ctx)) },
      { role: "user", content: command },
    ],
  };
  try {
    const message = await withTimeout(registry.complete(model, context), DESCRIPTION_TIMEOUT_MS);
    const blocks = Array.isArray(message.content) ? message.content : [];
    const text = blocks
      .filter((block) => block.type === "text" && typeof block.text === "string")
      .map((block) => block.text)
      .join(" ")
      .trim()
      .replace(/\s+/g, " ");
    const clean = sanitizeDescription(text);
    if (clean.length === 0) return describeByHand(command);
    return clean.length > DESCRIPTION_MAX_CHARS ? `${clean.slice(0, DESCRIPTION_MAX_CHARS - 1)}…` : clean;
  } catch {
    return describeByHand(command);
  }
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

    // What the command actually does; the command itself stays on one line
    // until expanded with Space.
    const description = await describeCommand(command, ctx);
    const choice = await showMenu(ctx, {
      title: "pi-leash gate: side-effect command",
      text: description,
      collapsible: command,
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
        text: description,
        collapsible: command,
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
