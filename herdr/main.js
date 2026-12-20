import { h_flex, TextView, v_flex } from "gpui-base";
import { div, image, svg, View } from "gpui-kit";
import { checking, exec, notify, run as runAppCommand, theme, window } from "herdr";

/** @typedef {import("../dist/cli/run-view.js").RunView} RunView */
/** @typedef {RunView["history"][number]} StepRecord */
/** @typedef {{ name: string, icon: string, tint: boolean }} Logo */

const POLL_MS = 3000;
const STOP_TIMEOUT_MS = 60000;
const SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

/** @type {Record<string, Logo>} */
const HARNESSES = {
  "claude-code": { name: "Claude Code", icon: "icons/claude.svg", tint: false },
  pi: { name: "Pi", icon: "icons/pi.svg", tint: true },
};

/** @type {[RegExp, Logo][]} */
const MODEL_PROVIDERS = [
  [
    /claude|opus|sonnet|haiku|anthropic/i,
    { name: "Anthropic", icon: "icons/claude.svg", tint: false },
  ],
  [/gpt|openai|codex|\bo[1345]\b/i, { name: "OpenAI", icon: "icons/codex.svg", tint: false }],
  [/gemini|google/i, { name: "Google", icon: "icons/gemini.svg", tint: false }],
  [/grok|xai/i, { name: "xAI", icon: "icons/grok.svg", tint: true }],
  [/kimi|moonshot/i, { name: "Moonshot", icon: "icons/kimi.svg", tint: false }],
];

const UNKNOWN_MODEL = { name: "Model", icon: "icons/agent.svg", tint: true };

const STEP_LABELS = {
  setup: "Setup",
  coder: "Coder",
  gates: "Gates",
  commit: "Commit",
  reviewer: "Reviewer",
};

const STATUS_COLORS = {
  running: "working",
  succeeded: "done",
  failed: "blocked",
  interrupted: "idle",
};

const GOOD_OUTCOMES = ["setupDone", "coded", "gatesPassed", "committed", "accepted"];

/** @type {Record<string, "success" | "error" | "warning">} */
const FINISH_LEVELS = { succeeded: "success", failed: "error", interrupted: "warning" };

export default class Factory extends View {
  init(_props, cx) {
    /** @type {RunView[]} */
    this.runs = [];
    this.selected = null;
    this.error = null;
    this.busy = null;
    this.loading = false;
    /** @type {Map<string, string>} */
    this.lastStatus = new Map();
    if (checking()) return;
    cx.timer.every(POLL_MS, (cx) => {
      if (window()?.visible) this.load(cx);
    });
    this.load(cx);
  }

  load(cx) {
    if (this.loading) return;
    this.loading = true;
    cx.spawn(async (cx) => {
      try {
        const result = await factory(["runs", "--all", "--json"]);
        if ("error" in result) this.error = result.error;
        else {
          this.error = null;
          this.runs = result.value.runs;
          this.announceFinishedRuns();
          this.selected ??= this.runs.find(isRunning)?.id ?? this.runs[0]?.id ?? null;
        }
      } finally {
        this.loading = false;
        cx.notify();
      }
    });
  }

  announceFinishedRuns() {
    for (const run of this.runs) {
      const previous = this.lastStatus.get(run.id);
      this.lastStatus.set(run.id, run.status);
      if (previous !== "running" || run.status === "running") continue;
      notify({
        title: `Factory run ${run.status}`,
        body: run.task,
        level: FINISH_LEVELS[run.status],
        action: { name: "mod.open", args: { name: "factory" } },
      });
    }
  }

  act(run, args, cx) {
    this.busy = run.id;
    cx.spawn(async (cx) => {
      const result = await factory([...args, run.id, "--json"], STOP_TIMEOUT_MS);
      this.busy = null;
      if ("error" in result) notify({ title: "Factory", body: result.error, level: "error" });
      this.load(cx);
    });
  }

  render(_cx) {
    const t = theme();
    return v_flex()
      .id("factory")
      .size_full()
      .bg(t.surface)
      .text_size(13)
      .text_color(t.foreground)
      .child(this.header(t))
      .child(
        v_flex()
          .id("runs")
          .flex_1()
          .overflow_y_scrollbar()
          .when(this.error !== null, (el) => el.child(note(this.error, t.blocked)))
          .when(this.error === null && this.runs.length === 0, (el) =>
            el.child(note('No runs yet. Start one with factory run "<task>".', t.dim)),
          )
          .children(this.runs.map((run) => this.runCard(t, run))),
      );
  }

  header(t) {
    const running = this.runs.filter(isRunning).length;
    return h_flex()
      .px(12)
      .py(10)
      .gap(8)
      .items_center()
      .border_b(1)
      .border_color(t.border)
      .child(div().font_semibold().child("Factory"))
      .when(running > 0, (el) => el.child(div().text_color(t.working).child(`${running} running`)));
  }

  runCard(t, run) {
    const open = run.id === this.selected;
    return v_flex()
      .border_b(1)
      .border_color(t.border)
      .child(
        h_flex()
          .id(`run-${run.id}`)
          .px(12)
          .py(8)
          .gap(8)
          .items_center()
          .hover((s) => s.bg(t.hover))
          .on_click((_event, cx) => {
            this.selected = open ? null : run.id;
            cx.notify();
          })
          .child(statusDot(t, run))
          .child(
            v_flex()
              .flex_1()
              .min_w(0)
              .child(div().truncate().child(run.task))
              .child(div().text_size(11).text_color(t.muted).truncate().child(runLine(run))),
          )
          .child(currentLogo(run)),
      )
      .when(open, (el) => el.child(this.runDetail(t, run)));
  }

  runDetail(t, run) {
    return v_flex()
      .px(12)
      .pb(12)
      .gap(12)
      .child(this.actions(t, run))
      .child(agentsSection(t, run))
      .child(timeline(t, run))
      .child(conclusion(t, run));
  }

  actions(t, run) {
    const busy = this.busy === run.id;
    const buttons = [];
    if (run.pid !== null)
      buttons.push(button(t, `stop-${run.id}`, "Stop", busy, (cx) => this.act(run, ["stop"], cx)));
    if (run.pid === null && run.status !== "succeeded") {
      buttons.push(
        button(t, `resume-${run.id}`, "Resume", busy, (cx) =>
          this.act(run, ["resume", "--detach"], cx),
        ),
      );
    }
    buttons.push(
      button(t, `open-${run.id}`, "Open worktree", false, () =>
        runAppCommand("tab.new", { folder: run.worktree, name: run.id }),
      ),
    );
    return h_flex().gap(6).children(buttons);
  }
}

/** @returns {Promise<{ value: any } | { error: string }>} */
async function factory(args, timeout) {
  try {
    const result = await exec("factory", args, timeout === undefined ? {} : { timeout });
    let value;
    try {
      value = JSON.parse(result.stdout);
    } catch {
      value = undefined;
    }
    if (result.code !== 0)
      return {
        error:
          value?.error?.message ?? (result.stderr.trim() || `factory exited with ${result.code}`),
      };
    return value === undefined ? { error: "factory returned invalid JSON" } : { value };
  } catch (error) {
    return { error: `factory cannot be run: ${error instanceof Error ? error.message : error}` };
  }
}

/** @param {RunView} run */
function isRunning(run) {
  return run.status === "running" && run.pid !== null;
}

/** @param {RunView} run */
function runLine(run) {
  const max = run.settings?.maxIterations;
  const iteration = max === undefined ? `#${run.iteration}` : `${run.iteration}/${max}`;
  const state = isRunning(run)
    ? STEP_LABELS[run.step]
    : run.status === "running"
      ? "stalled"
      : run.status;
  return `${run.project} · ${iteration} · ${state} · ${duration(run.createdAt, run.status === "running" ? null : run.updatedAt)}`;
}

function statusDot(t, run) {
  const stalled = run.status === "running" && run.pid === null;
  const color = t[stalled ? "blocked" : STATUS_COLORS[run.status]];
  const dot = div().size(8).flex_none().rounded(4).bg(color);
  return isRunning(run) ? dot.loop("opacity", { from: 0.35, to: 1, period: 1200 }) : dot;
}

/** @param {RunView} run */
function currentLogo(run) {
  if (!isRunning(run)) return div();
  const current = run.history.at(-1);
  if (!current?.harness) return div();
  return logo(harnessLogo(current.harness), 16);
}

function agentsSection(t, run) {
  const settings = run.settings;
  if (settings === null) return note("factory.json cannot be read", t.blocked);
  return v_flex()
    .gap(6)
    .child(sectionTitle(t, "Agents"))
    .child(agentRow(t, "Coder", settings.coder))
    .child(agentRow(t, "Reviewer", settings.reviewer));
}

function agentRow(t, role, agent) {
  const harness = harnessLogo(agent.harness);
  const model = modelLogo(agent.model);
  return h_flex()
    .gap(8)
    .items_center()
    .child(div().w(64).text_color(t.muted).child(role))
    .child(logo(harness, 14))
    .child(div().child(harness.name))
    .child(div().text_color(t.dim).child("·"))
    .child(logo(model, 14))
    .child(
      div()
        .truncate()
        .text_color(agent.model ? t.foreground : t.muted)
        .child(agent.model ?? "default model"),
    );
}

/** @param {RunView} run */
function timeline(t, run) {
  const iterations = [...new Set(run.history.map((record) => record.iteration))];
  return v_flex()
    .gap(6)
    .child(sectionTitle(t, "Steps"))
    .children(
      iterations.map((iteration) =>
        v_flex()
          .gap(2)
          .child(div().text_size(11).text_color(t.dim).child(`Iteration ${iteration}`))
          .children(
            run.history
              .filter((record) => record.iteration === iteration)
              .map((record) => stepRow(t, record, isRunning(run))),
          ),
      ),
    );
}

/** @param {StepRecord} record */
function stepRow(t, record, runAlive) {
  const live = record.finishedAt === null && runAlive;
  const summary = record.summary?.split("\n").find((line) => line.trim() !== "") ?? "";
  return h_flex()
    .gap(8)
    .items_center()
    .child(stepMarker(t, record, live))
    .child(div().w(64).flex_none().child(STEP_LABELS[record.step]))
    .when(record.harness !== null, (el) => el.child(logo(harnessLogo(record.harness), 12)))
    .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(summary))
    .child(
      div()
        .flex_none()
        .text_size(11)
        .text_color(t.dim)
        .child(duration(record.startedAt, record.finishedAt)),
    );
}

function stepMarker(t, record, live) {
  const box = div().size(14).flex_none().flex().items_center().justify_center();
  if (live) return box.text_size(12).text_color(t.working).frames(SPINNER, 80).child(SPINNER[0]);
  const color = GOOD_OUTCOMES.includes(record.outcome)
    ? t.done
    : record.outcome === "interrupted" || record.outcome === null
      ? t.idle
      : t.blocked;
  return box.child(div().size(8).rounded(4).bg(color));
}

/** @param {RunView} run */
function conclusion(t, run) {
  const lastCommit =
    run.lastCommit === null
      ? ""
      : `\n\nLast commit: \`${run.lastCommit.slice(0, 7)}\` on \`${run.branch}\``;
  const reviewer = [...run.history]
    .reverse()
    .find((record) => record.step === "reviewer" && record.outcome === "accepted");
  const text =
    run.status === "succeeded"
      ? `**Accepted by the reviewer.**${lastCommit}${reviewer?.summary ? `\n\n${reviewer.summary}` : ""}`
      : run.status === "failed"
        ? `**Failed:** ${run.error ?? "unknown error"}${run.feedback ? `\n\n${run.feedback}` : ""}`
        : run.status === "interrupted"
          ? `**Stopped.** Resume it to continue from the ${STEP_LABELS[run.step].toLowerCase()} step.`
          : run.pid === null
            ? "**Stalled:** no process runs it anymore. Resume it."
            : run.feedback
              ? `**Working on feedback:**\n\n${run.feedback}`
              : null;
  if (text === null) return div();
  return v_flex()
    .gap(6)
    .child(sectionTitle(t, "Conclusion"))
    .child(
      TextView.markdown(`conclusion-${run.id}-${run.updatedAt}`, text)
        .selectable(true)
        .text_size(12.5),
    );
}

/** @param {string} harness */
function harnessLogo(harness) {
  return HARNESSES[harness] ?? { name: harness, icon: "icons/agent.svg", tint: true };
}

/** @param {string | undefined | null} model */
function modelLogo(model) {
  if (!model) return UNKNOWN_MODEL;
  return MODEL_PROVIDERS.find(([pattern]) => pattern.test(model))?.[1] ?? UNKNOWN_MODEL;
}

/** @param {Logo} entry */
function logo(entry, size) {
  const t = theme();
  return entry.tint
    ? svg(entry.icon).size(size).flex_none().text_color(t.foreground)
    : image(entry.icon).w(size).h(size).flex_none();
}

function button(t, id, label, busy, onClick) {
  return div()
    .id(id)
    .px(10)
    .py(4)
    .rounded(6)
    .border(1)
    .border_color(t.border)
    .text_size(12)
    .text_color(busy ? t.dim : t.foreground)
    .hover((s) => s.bg(t.hover))
    .on_click((_event, cx) => {
      if (!busy) onClick(cx);
    })
    .child(busy ? "…" : label);
}

function sectionTitle(t, label) {
  return div().text_size(11).font_semibold().text_color(t.muted).child(label.toUpperCase());
}

function note(text, color) {
  return div().p(12).text_color(color).child(text);
}

function duration(from, to) {
  const ms = (to === null ? Date.now() : Date.parse(to)) - Date.parse(from);
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}
