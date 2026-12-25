import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

// Appended to the end of the system prompt before every turn. Kept generic on
// purpose: it points at the loaded instruction sections instead of duplicating
// any specific rules, so it stays correct when AGENTS.md changes.
const REMINDER = `Before every action, re-read the <project_instructions> section above and verify that you are following ALL of its instructions. If any instruction requires user agreement, a confirmed plan, or a check before proceeding (for example side-effect commands, package installs, commits, or pushes), do that first. Do not assume agreement from earlier context.`;

export default function (pi: ExtensionAPI) {
  pi.on("before_agent_start", async (event) => {
    // Mutable structured options: Pi diffs sections and patches only changes,
    // so a static reminder costs nothing extra after the first turn.
    event.systemPromptOptions.sections["rules_check"] = REMINDER;
  });
}
