import { execSync } from "node:child_process";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { getConfig } from "./config.ts";

function gitDiff(spec: string, repoDir: string): string {
  try {
    // Quote the path: it may contain spaces or backslashes (Windows).
    return execSync(`git -C "${repoDir.replace(/"/g, "")}" diff ${spec}`, {
      encoding: "utf8",
      maxBuffer: 10 * 1024 * 1024,
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    return "";
  }
}

const DIR_ARG = "(?:\"([^\"]+)\"|'([^']+)'|(\\S+))";

// Matches `git commit` / `git push`, optionally with an explicit `git -C <dir>`.
const GIT_COMMIT_RE = new RegExp(`\\bgit(?:\\s+-C\\s+${DIR_ARG})?\\s+commit\\b`);
const GIT_PUSH_RE = new RegExp(`\\bgit(?:\\s+-C\\s+${DIR_ARG})?\\s+push\\b`);

// The repository to scan is the one the command operates on, not the process
// cwd: Pi usually runs outside any repository. Derive it from the command:
// an explicit `git -C <dir>`, else a leading `cd <dir>`, else the bash tool's
// cwd from the event, else process.cwd().
function repoDirFromCommand(command: string, fallbackCwd?: string): string {
  const cMatch = command.match(new RegExp(`\\bgit\\s+-C\\s+${DIR_ARG}`));
  if (cMatch) return cMatch[1] ?? cMatch[2] ?? cMatch[3];
  const cdMatch = command.match(new RegExp(`^\\s*(?:cd|chdir|pushd)\\s+(?:/d\\s+)?${DIR_ARG}`, "i"));
  if (cdMatch) return cdMatch[1] ?? cdMatch[2] ?? cdMatch[3];
  const fallback = fallbackCwd?.trim();
  return fallback ? fallback : process.cwd();
}

// Scans what would actually ship: staged changes for commits, unpushed
// commits for pushes. Findings are reported masked (pattern name, count,
// line indexes) so the block reason never leaks the private values.
export function installPrivacyScan(pi: ExtensionAPI): void {
  pi.on("tool_call", async (event, ctx) => {
    const config = getConfig();
    if (!config.privacy.enabled) return;
    if (event.toolName !== "bash" || typeof event.input !== "object" || event.input === null) return;
    const command = String((event.input as { command?: unknown }).command ?? "");
    if (!GIT_COMMIT_RE.test(command) && !GIT_PUSH_RE.test(command)) return;

    const repoDir = repoDirFromCommand(command, ctx?.cwd);
    let diff = "";
    if (GIT_COMMIT_RE.test(command)) {
      diff = gitDiff("--cached", repoDir);
    } else {
      diff = gitDiff("@{u}..HEAD", repoDir) || gitDiff("origin/main..HEAD", repoDir) || gitDiff("origin/master..HEAD", repoDir);
    }
    if (!diff) return;

    const lines = diff.split("\n");
    const findings: string[] = [];
    for (const pattern of config.privacy.patterns) {
      const hits: number[] = [];
      lines.forEach((line, index) => {
        if (line.startsWith("+") && line.includes(pattern)) hits.push(index);
      });
      if (hits.length > 0) {
        findings.push(`${pattern}: ${hits.length} added line(s) at diff lines ${hits.slice(0, 5).join(", ")}${hits.length > 5 ? ", ..." : ""}`);
      }
    }
    if (findings.length === 0) return;
    return {
      block: true,
      reason:
        `pi-rules private scan found private data in the diff that would be committed/pushed (values masked):\n` +
        `${findings.join("\n")}\n` +
        `Mask or remove the private data, then repeat the command.`,
    };
  });
}
