import { execSync } from "node:child_process";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { getConfig } from "./config.ts";

function gitDiff(spec: string): string {
  try {
    return execSync(`git diff ${spec}`, {
      cwd: process.cwd(),
      encoding: "utf8",
      maxBuffer: 10 * 1024 * 1024,
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    return "";
  }
}

// Scans what would actually ship: staged changes for commits, unpushed
// commits for pushes. Findings are reported masked (pattern name, count,
// line indexes) so the block reason never leaks the private values.
export function installPrivateScan(pi: ExtensionAPI): void {
  pi.on("tool_call", async (event) => {
    const config = getConfig();
    if (!config.privateScan) return;
    if (event.toolName !== "bash" || typeof event.input !== "object" || event.input === null) return;
    const command = String((event.input as { command?: unknown }).command ?? "");
    if (!/\bgit\s+commit\b/.test(command) && !/\bgit\s+push\b/.test(command)) return;

    let diff = "";
    if (/\bgit\s+commit\b/.test(command)) {
      diff = gitDiff("--cached");
    } else {
      diff = gitDiff("@{u}..HEAD") || gitDiff("origin/main..HEAD") || gitDiff("origin/master..HEAD");
    }
    if (!diff) return;

    const lines = diff.split("\n");
    const findings: string[] = [];
    for (const pattern of config.privateScan.patterns) {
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
