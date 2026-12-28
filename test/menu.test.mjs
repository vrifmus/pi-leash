// Offline render tests for the pi-leash menus. Run with: npm test
// Covers frame closure, constant window height while scrolling, selection
// marker visibility, ellipsis rows, hint-conditional separator and the
// pattern checkbox toggle.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const agentDir = mkdtempSync(join(tmpdir(), "pi-leash-test-"));
mkdirSync(join(agentDir, "extensions"), { recursive: true });
const configFile = join(agentDir, "extensions", "pi-leash.json");
const BLOCK = ["npm i", "npm install", "npm uninstall", "winget install", "winget uninstall", "git commit", "git push", "rm -rf", "rm -r"];
// Built by concatenation so the diff never carries the literal privacy
// patterns themselves.
const PRIVACY = ["C:\\Users\\", "/ho" + "me/", "@gmail" + "." + "com", "ghp" + "_", "sk" + "-"];
writeFileSync(
  configFile,
  JSON.stringify({ reminder: true, gate: { enabled: true, block: BLOCK, allow: [] }, privacy: { enabled: true, patterns: PRIVACY } }, null, 2),
);
process.env.PI_CODING_AGENT_DIR = agentDir;

const { installSettings } = await import("../settings.ts");
const { installGate } = await import("../gate.ts");

let handler;
let toolCall = null;
const pi = {
  on(event, cb) { if (event === "tool_call") toolCall = cb; },
  registerCommand(name, opts) { if (name === "leash") handler = opts.handler; },
};
installSettings(pi);
installGate(pi);

let factory = null;
let inputCb = null;
let current = null;
let lastRows = 18;
const theme = { fg: (_c, s) => s };
const mkTui = (rows) => ({ terminal: { rows }, requestRender() {}, getFocusedComponent: () => null, setFocus() {} });
// Real pi renders the widget right after setWidget, which is where the menu
// registers its terminal input; mirror that so inputCb follows the active menu.
const ctx = {
  hasUI: true,
  cwd: join(tmpdir(), "pi-leash-test-project"),
  ui: {
    setWidget: (_name, f) => {
      factory = f;
      current = f ? f(mkTui(lastRows), theme) : null;
    },
    onTerminalInput: (cb) => { inputCb = cb; return () => {}; },
    input: async () => "test-pattern",
    confirm: async () => true,
    notify: () => {},
  },
};
const tick = () => new Promise((r) => setTimeout(r, 0));

const LABELS = [
  "Файл: глобальный",
  "Reminder: вкл",
  "Gate: вкл",
  "Privacy: вкл",
  `Block-паттерны (${BLOCK.length})`,
  `Allow-паттерны (0)`,
  `Privacy-паттерны (${PRIVACY.length})`,
  "Готово",
];

let failures = 0;
const check = (ok, message) => {
  if (ok) {
    console.log(`ok - ${message}`);
  } else {
    failures += 1;
    console.log(`not ok - ${message}`);
  }
};

const openMenu = async (rows) => {
  factory = null;
  inputCb = null;
  current = null;
  lastRows = rows;
  const promise = handler("", ctx);
  await tick();
  return { comp: current, promise };
};
const bodyLines = (view) => view.filter((line) => line.startsWith("│")).map((line) => line.slice(1, -1).trim());
const markerLabel = (view) => {
  const line = view.find((l) => l.includes("›"));
  if (!line) return undefined;
  return line.slice(line.indexOf("›") + 1).replace(/\s*│\s*$/, "").trim();
};
const closedFrame = (view) => /^[╰└]/.test(view[view.length - 1]);

for (const rows of [14, 16, 18, 22, 25]) {
  const menu = await openMenu(rows);
  const before = menu.comp.render(100);
  check(closedFrame(before), `rows=${rows}: frame closed`);
  // The hint only appears from 15 rows and the separator from 16; below that
  // the menu drops chrome instead of drawing a stray line.
  check(before.some((l) => l.startsWith("├")) === (rows >= 16), `rows=${rows}: separator matches hint presence`);

  // Selection marker must stay visible on every row while walking down.
  for (let step = 0; step < LABELS.length; step += 1) {
    const view = menu.comp.render(100);
    check(markerLabel(view) === LABELS[step], `rows=${rows}: marker on "${LABELS[step]}" (step ${step})`);
    if (step < LABELS.length - 1) {
      inputCb("\x1b[B");
      await tick();
    }
  }

  // Window height must not change while scrolling.
  inputCb("\x1b[6~");
  await tick();
  const afterScroll = menu.comp.render(100);
  check(afterScroll.length === before.length, `rows=${rows}: height stable after PgDn (${before.length} vs ${afterScroll.length})`);
  inputCb("\x1b[6~");
  await tick();
  const atEnd = menu.comp.render(100);
  check(atEnd.length === before.length, `rows=${rows}: height stable at end of list`);
  check(atEnd.some((l) => l.includes(LABELS[LABELS.length - 1])), `rows=${rows}: last item visible at end`);
  check(!atEnd.slice(-2, -1).some((l) => l.includes("…")), `rows=${rows}: bottom ellipsis hidden at end`);
  inputCb("\x1b");
  await menu.promise;
}

// Ellipsis rows replace item rows: with overflow the top ellipsis appears once scrolled.
{
  const menu = await openMenu(14);
  const initial = menu.comp.render(100);
  check(bodyLines(initial)[0] !== "…", "rows=14: no top ellipsis at offset 0");
  inputCb("\x1b[6~");
  await tick();
  const scrolled = menu.comp.render(100);
  check(bodyLines(scrolled)[0] === "…", "rows=14: top ellipsis after PgDn");
  check(scrolled.length === initial.length, "rows=14: height unchanged by ellipsis rows");
  inputCb("\x1b");
  await menu.promise;
}

// Separator only when a hint is present: the pattern submenu has no hint.
{
  const menu = await openMenu(18);
  // The input handler ignores navigation keys until the first render sets
  // `shown`; pi always renders before input, so mirror that here.
  menu.comp.render(100);
  for (let i = 0; i < 4; i += 1) {
    inputCb("\x1b[B");
    await tick();
  }
  inputCb("\r");
  await tick();
  const sub = current;
  const view = sub.render(100);
  check(!view.some((l) => l.startsWith("├")), "rows=18: no separator in submenu without hint");
  check(view[0].includes("block-паттерны"), "rows=18: submenu title");
  // First pattern row toggles via Enter and lands in gate.blockDisabled.
  check(view.some((l) => l.includes("[✓] npm i")), "rows=18: pattern checkbox enabled");
  inputCb("\r");
  await tick();
  const toggled = current;
  const toggledView = toggled.render(100);
  check(toggledView.some((l) => l.includes("[ ] npm i")), "rows=18: pattern checkbox disabled after Enter");
  const raw = JSON.parse(readFileSync(configFile, "utf8"));
  check(raw.gate.blockDisabled.includes("npm i"), "config: gate.blockDisabled contains npm i");
  // The editor loops back to the main menu; press Esc until the command
  // handler finishes, however many menu levels are open.
  let settled = false;
  menu.promise.then(() => { settled = true; });
  for (let i = 0; i < 4 && !settled; i += 1) {
    inputCb("\x1b");
    await tick();
  }
  await menu.promise;
}

// Gate menu: brief description with the matched pattern, the command on one
// line expanded by Space, and no scroll hint while nothing overflows.
{
  lastRows = 22;
  const command = 'git commit -m "a message long enough to wrap once the menu expands it to full text" && git push origin main';
  const gatePromise = toolCall({ toolName: "bash", input: { command } }, ctx);
  await tick();
  const gcomp = current;
  const view = gcomp.render(100);
  check(view[0].includes("pi-leash gate"), "gate: menu title");
  const joined = bodyLines(view).join(" ").replace(/\s+/g, " ");
  check(joined.includes("Создаёт коммит"), "gate: description says what the command does");
  const body = bodyLines(view);
  const cmdLine = body.find((l) => l.includes("git commit -m") && l.includes("[Space]"));
  check(cmdLine !== undefined, "gate: command on one dim line with [Space] hint at its end");
  const plain = (s) => s.replace(/\x1b\[[0-9;]*m/g, "");
  check(cmdLine !== undefined && plain(cmdLine).endsWith("… [Space]"), "gate: truncated command line uses the single-character ellipsis");
  const descIdx = body.findIndex((l) => l.includes("Создаёт коммит"));
  check(descIdx !== -1 && cmdLine !== undefined && body.indexOf(cmdLine) > descIdx, "gate: description above the command");
  check(view.some((l) => l.includes("Space Toggle")) && !view.some((l) => l.includes("PgUp/PgDn Scroll")), "gate: no scroll hint without overflow");
  inputCb(" ");
  await tick();
  const expandedView = current.render(100);
  const ebody = bodyLines(expandedView);
  check(
    ebody.some((l) => l.includes("origin main")) && ebody.some((l) => l.includes("[Space]") && l.includes("Создаёт коммит")),
    "gate: Space swaps to command on top with dim description below",
  );
  const plainE = (s) => s.replace(/\x1b\[[0-9;]*m/g, "");
  check(
    ebody.some((l) => l.includes("Создаёт коммит") && plainE(l).endsWith("… [Space]")),
    "gate: dim description line uses the single-character ellipsis",
  );
  inputCb("\x1b");
  const result = await gatePromise;
  check(result !== undefined && result.block === true, "gate: Esc blocks the command");
}

// A command that fits on one line gets no [Space] marker; Space switches to
// the command-only view and hides the description.
{
  lastRows = 22;
  const shortPromise = toolCall({ toolName: "bash", input: { command: "git commit -m t" } }, ctx);
  await tick();
  const collapsed = bodyLines(current.render(100));
  const stripAnsi = (s) => s.replace(/\x1b\[[0-9;]*m/g, "");
  check(collapsed.some((l) => stripAnsi(l) === "git commit -m t [Space]"), "gate: fitting command shows the [Space] hint without truncation");
  inputCb(" ");
  await tick();
  const commandOnly = bodyLines(current.render(100));
  check(
    commandOnly.includes("git commit -m t") && commandOnly.some((l) => l.includes("Создаёт коммит") && l.includes("[Space]")),
    "gate: Space swaps: command on top, dim description below",
  );
  inputCb(" ");
  await tick();
  check(bodyLines(current.render(100)).some((l) => l.includes("Создаёт коммит")), "gate: Space returns to the description view");
  inputCb("\x1b");
  await shortPromise;
}

// Chained commands are described action by action when no model is available.
{
  lastRows = 22;
  const chainPromise = toolCall({ toolName: "bash", input: { command: "git commit -m test && npm i" } }, ctx);
  await tick();
  const view = current.render(100);
  const joined = bodyLines(view).join(" ").replace(/\s+/g, " ");
  check(joined.includes("Создаёт коммит"), "gate: chain description starts with the first action");
  inputCb("\x1b");
  await chainPromise;
}

// Unknown binaries get purpose wording, never an argument dump.
{
  lastRows = 22;
  const nodePromise = toolCall(
    { toolName: "bash", input: { command: "cd C:/proj && node -e 'console.log(1)' && git commit -m x && head -5 out.txt" } },
    ctx,
  );
  await tick();
  const joined = bodyLines(current.render(100)).join(" ").replace(/\s+/g, " ");
  check(
    joined.includes("выполняет встроенный JavaScript-код") && joined.includes("оставляет начало вывода") && !joined.includes("с аргументами"),
    "gate: fallback describes purpose without argument dump",
  );
  inputCb("\x1b");
  await nodePromise;
}

// The last action must stay reachable at every pane height: scroll to the end
// and check the final menu row is visible.
for (const rows of [14, 16, 18, 22, 25]) {
  lastRows = rows;
  const gatePromise = toolCall({ toolName: "bash", input: { command: "git commit -m test" } }, ctx);
  await tick();
  const view0 = current.render(100);
  for (let i = 0; i < 6; i += 1) {
    inputCb("\x1b[F"); // End
    await tick();
    const body = bodyLines(current.render(100));
    if (body.includes("Запретить")) break;
  }
  check(bodyLines(current.render(100)).includes("Запретить"), `gate rows=${rows}: last action visible at end`);
  inputCb("\x1b");
  await gatePromise;
}

rmSync(agentDir, { recursive: true, force: true });
if (failures > 0) {
  console.log(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nall checks passed");