import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { installReminder } from "./reminder.ts";
import { installGate } from "./gate.ts";
import { installPrivacyScan } from "./privacy.ts";
import { installSettings } from "./settings.ts";

export default function (pi: ExtensionAPI) {
  installReminder(pi);
  installGate(pi);
  installPrivacyScan(pi);
  installSettings(pi);
}
