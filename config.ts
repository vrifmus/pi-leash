import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export interface GateConfig {
  block: string[];
  allow: string[];
}

export interface PrivateScanConfig {
  patterns: string[];
}

export interface RulesConfig {
  reminder: boolean;
  gate: boolean;
  privateScan: boolean;
  gate: GateConfig;
  privateScan: PrivateScanConfig;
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
  gate: true,
  privateScan: true,
  gate: { block: DEFAULT_BLOCK, allow: [] },
  privateScan: { patterns: DEFAULT_PATTERNS },
};

let cache: { mtime: number; config: RulesConfig } | null = null;

export function configPath(): string {
  const agentDir = process.env.PI_CODING_AGENT_DIR?.trim() || join(homedir(), ".pi", "agent");
  return join(agentDir, "pi-rules.json");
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
      privateScan: { ...config.privateScan, ...user.privateScan },
    };
  } catch {
    // Unreadable or malformed config: keep defaults.
  }
  cache = { mtime, config };
  return config;
}
