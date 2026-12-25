import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export interface GateConfig {
  enabled: boolean;
  block: string[];
  allow: string[];
}

export interface PrivacyConfig {
  enabled: boolean;
  patterns: string[];
}

export interface RulesConfig {
  reminder: boolean;
  gate: GateConfig;
  privacy: PrivacyConfig;
}

const DEFAULT_BLOCK = [
  "npm i",
  "npm install",
  "npm uninstall",
  "winget install",
  "winget uninstall",
  "git commit",
  "git push",
  "rm -rf",
  "rm -r",
];

const DEFAULT_PATTERNS = ["C:\\Users\\", "/home/", "@gmail.com", "ghp_", "sk-"];

const DEFAULTS: RulesConfig = {
  reminder: true,
  gate: { enabled: true, block: DEFAULT_BLOCK, allow: [] },
  privacy: { enabled: true, patterns: DEFAULT_PATTERNS },
};

let cache: { mtime: number; config: RulesConfig } | null = null;

// Config lives next to the extension so the whole feature set stays in one place.
export function configPath(): string {
  const agentDir = process.env.PI_CODING_AGENT_DIR?.trim() || join(homedir(), ".pi", "agent");
  return join(agentDir, "extensions", "pi-rules.json");
}

// Reloads only when the config file changes on disk, so toggles apply without reinstall.
export function getConfig(): RulesConfig {
  const path = configPath();
  let mtime = 0;
  try {
    mtime = statSync(path).mtimeMs;
  } catch {
    return DEFAULTS;
  }
  if (cache && cache.mtime === mtime) return cache.config;
  let config: RulesConfig = structuredClone(DEFAULTS);
  try {
    const user = JSON.parse(readFileSync(path, "utf8")) as Partial<RulesConfig>;
    config = {
      ...config,
      ...user,
      gate: { ...config.gate, ...user.gate },
      privacy: { ...config.privacy, ...user.privacy },
    };
  } catch {
    // Unreadable or malformed config: keep defaults.
  }
  cache = { mtime, config };
  return config;
}
