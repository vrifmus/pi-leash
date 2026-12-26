import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { CONFIG_DIR_NAME } from "@earendil-works/pi-coding-agent";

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

interface CacheEntry {
  globalMtime: number;
  projectMtime: number;
  config: RulesConfig;
}

let cache: CacheEntry | null = null;

// Config lives next to the extension so the whole feature set stays in one place.
export function configPath(): string {
  const agentDir = process.env.PI_CODING_AGENT_DIR?.trim() || join(homedir(), ".pi", "agent");
  return join(agentDir, "extensions", "pi-leash.json");
}

// Project-local config next to the project's .pi/agent directory. Allow-lists
// from both scopes are unioned, so a project can widen the global gate without
// rewriting the global file.
export function projectConfigPath(cwd: string): string {
  return join(cwd, CONFIG_DIR_NAME, "agent", "extensions", "pi-leash.json");
}

function mtimeOf(path: string): number {
  try {
    return statSync(path).mtimeMs;
  } catch {
    return 0;
  }
}

function readConfigFile(path: string): Partial<RulesConfig> | null {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as Partial<RulesConfig>;
  } catch {
    // Unreadable or malformed config: treat as absent.
    return null;
  }
}

// Reloads only when a config file changes on disk, so toggles apply without reinstall.
export function getConfig(cwd?: string): RulesConfig {
  const path = configPath();
  const projectPath = cwd ? projectConfigPath(cwd) : undefined;
  const globalMtime = mtimeOf(path);
  const projectMtime = projectPath ? mtimeOf(projectPath) : 0;
  if (cache && cache.globalMtime === globalMtime && cache.projectMtime === projectMtime) {
    return cache.config;
  }
  let config: RulesConfig = structuredClone(DEFAULTS);
  const global = readConfigFile(path);
  if (global) {
    config = {
      ...config,
      ...global,
      gate: { ...config.gate, ...global.gate },
      privacy: { ...config.privacy, ...global.privacy },
    };
  }
  const project = projectPath ? readConfigFile(projectPath) : null;
  if (project) {
    const allow = [...config.gate.allow, ...(project.gate?.allow ?? [])];
    config = {
      ...config,
      ...project,
      gate: { ...config.gate, ...project.gate, allow: [...new Set(allow)] },
      privacy: { ...config.privacy, ...project.privacy },
    };
  }
  cache = { globalMtime, projectMtime, config };
  return config;
}
