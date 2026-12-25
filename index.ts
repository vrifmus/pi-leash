import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { installReminder } from "./reminder.ts";
import { installGate } from "./gate.ts";
import { installPrivateScan } from "./private-scan.ts";

export default function (pi: ExtensionAPI) {
  installReminder(pi);
  installGate(pi);
  installPrivateScan(pi);
}
