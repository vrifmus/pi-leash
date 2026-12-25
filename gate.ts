import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { getConfig } from "./config.ts";

const CONSENT_TTL_MS = 30 * 60 * 1000;

// A user reply whose first word is an agreement releases pending blocked
// commands for the session. First word only, to reduce false positives from
// "да" buried inside an unrelated sentence.
const AFFIRMATIVE = /^\s*(да|yes|ага|ок|ok|okay|согласен|согласна|подтверждаю|разрешаю|разреши|можно|конечно|хорошо|давай)\b/i;

const pending = new Map<string, number>();
const consented = new Map<string, number>();

function normalize(command: string): string {
  return command.trim().replace(/\s+/g, " ");
}

function matches(command: string, patterns: string[]): boolean {
  const lower = command.toLowerCase();
  return patterns.some((pattern) => lower.includes(pattern.toLowerCase()));
}

function prune(store: Map<string, number>, now: number): void {
  for (const [key, expiry] of store) {
    if (expiry <= now) store.delete(key);
  }
}

export function installGate(pi: ExtensionAPI): void {
  // A fresh affirmative user message converts pending blocked commands into
  // session-wide consent, so the model can repeat the call and pass.
  pi.on("before_agent_start", async (event) => {
    if (event.messageType !== "user") return;
    const prompt = typeof event.prompt === "string" ? event.prompt : "";
    if (!AFFIRMATIVE.test(prompt)) return;
    const now = Date.now();
    prune(pending, now);
    for (const command of pending.keys()) {
      consented.set(command, now + CONSENT_TTL_MS);
    }
    pending.clear();
  });

  pi.on("tool_call", async (event) => {
    const config = getConfig();
    if (!config.gate.enabled) return;
    if (!isBash(event)) return;
    const command = normalize(String(event.input.command ?? ""));
    const now = Date.now();
    prune(consented, now);
    if (matches(command, config.gate.allow)) return;
    for (const granted of consented.keys()) {
      if (granted === command || granted.includes(command) || command.includes(granted)) return;
    }
    if (!matches(command, config.gate.block)) return;
    pending.set(command, now + CONSENT_TTL_MS);
    return {
      block: true,
      reason:
        `pi-rules gate: side-effect command requires explicit user agreement. ` +
        `Ask the user first; repeat the call only after they confirm. Command: ${command}`,
    };
  });
}

function isBash(event: { toolName?: string; input?: unknown }): boolean {
  return event.toolName === "bash" && typeof event.input === "object" && event.input !== null && "command" in event.input;
}
