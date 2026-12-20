import { h_flex, Input, InputState, TextView, v_flex } from "gpui-base";
import { div, image, svg, View } from "gpui-kit";
import { checking, knownAgents, notify, run as runCommand, theme, window } from "herdr";
import {
  agentOf,
  conclusion,
  duration,
  factory,
  firstLine,
  isAlive,
  isStalled,
  iterations,
  nodeState,
  recordTone,
  STEP_LABELS,
  STEPS,
  sentBackBy,
} from "./factory.js";

/** @typedef {import("./factory.js").RunView} RunView */
/** @typedef {import("./factory.js").ProjectView} ProjectView */
/** @typedef {{ name: string, icon: string, tint: boolean }} Logo */

const POLL_MS = 3000;
const STOP_TIMEOUT_MS = 60000;
const CHROME = "mods/workspace-chrome";
const NODE_WIDTH = 56;
const FLOW_MIN_WIDTH = 5 * NODE_WIDTH + 4 * 12 + 24;

const HARNESS_PROGRAMS = { "claude-code": "claude", pi: "pi" };

/** @type {Record<string, Logo>} */
const FALLBACK_LOGOS = {
  "claude-code": { name: "Claude Code", icon: "icons/claude.svg", tint: false },
  pi: { name: "Pi", icon: "icons/pi.svg", tint: true },
};

const STEP_GLYPHS = {
  setup: `${CHROME}/folder.svg`,
  gates: `${CHROME}/circle-check.svg`,
  commit: `${CHROME}/git-branch.svg`,
};

const TONES = {
  done: "done",
  active: "working",
  failed: "blocked",
  stopped: "idle",
  pending: "dim",
};

const STATUS_TONES = {
  running: "working",
  succeeded: "done",
  failed: "blocked",
  interrupted: "idle",
};

/** @type {Record<string, "success" | "error" | "warning">} */
const FINISH_LEVELS = { succeeded: "success", failed: "error", interrupted: "warning" };

export default class Factory extends View {
  init(_props, cx) {
    this.tab = "runs";
    this.width = 0;
    /** @type {RunView[]} */
    this.runs = [];
    /** @type {ProjectView[]} */
    this.projects = [];
    this.projectId = null;
    this.selected = null;
    this.error = null;
    this.settingsError = null;
    this.busy = null;
    this.loading = false;
    /** @type {Map<string, string>} */
    this.lastStatus = new Map();
    /** @type {Record<string, Logo>} */
    this.logos = { ...FALLBACK_LOGOS };
    this.inputs = {
      coder: InputState.new({ placeholder: "default model" }),
      reviewer: InputState.new({ placeholder: "default model" }),
      gate: InputState.new({ placeholder: "Add a gate, e.g. pnpm test" }),
    };
    for (const agent of /** @type {const} */ (["coder", "reviewer"])) {
      this.inputs[agent].on("submit", (_event, cx) => this.saveModel(agent, cx));
      this.inputs[agent].on("blur", (_event, cx) => this.saveModel(agent, cx));
    }
    this.inputs.gate.on("submit", (_event, cx) => this.addGate(cx));
    if (checking()) return;
    cx.timer.every(POLL_MS, (cx) => {
      if (window()?.visible) this.load(cx);
    });
    this.load(cx);
    this.loadLogos(cx);
  }

  loadLogos(cx) {
    cx.spawn(async (cx) => {
      try {
        const programs = await knownAgents();
        for (const [harness, key] of Object.entries(HARNESS_PROGRAMS)) {
          const program = programs.find((entry) => entry.key === key);
          if (program?.icon)
            this.logos[harness] = { name: program.name, icon: program.icon, tint: program.tint };
        }
        cx.notify();
      } catch {}
    });
  }

  load(cx) {
    if (this.loading) return;
    this.loading = true;
    cx.spawn(async (cx) => {
      try {
        const [runs, projects] = await Promise.all([
          factory(["runs", "--all"]),
          factory(["projects"]),
        ]);
        if ("error" in runs) this.error = runs.error;
        else {
          this.error = null;
          this.runs = runs.value.runs;
          this.announceFinishedRuns();
          this.selected ??= this.runs.find(isAlive)?.id ?? this.runs[0]?.id ?? null;
        }
        if ("value" in projects) this.setProjects(projects.value.projects);
      } finally {
        this.loading = false;
        cx.notify();
      }
    });
  }

  /** @param {ProjectView[]} projects */
  setProjects(projects) {
    const first = this.projectId === null;
    this.projects = projects;
    if (!projects.some((project) => project.project === this.projectId)) {
      this.projectId = projects[0]?.project ?? null;
    }
    if (first) this.fillInputs();
  }

  fillInputs() {
    const config = this.project()?.config;
    this.inputs.coder.set_value(config?.coder.model ?? "");
    this.inputs.reviewer.set_value(config?.reviewer.model ?? "");
  }

  project() {
    return this.projects.find((project) => project.project === this.projectId) ?? null;
  }

  announceFinishedRuns() {
    for (const run of this.runs) {
      const previous = this.lastStatus.get(run.id);
      this.lastStatus.set(run.id, run.status);
      if (previous !== "running" || run.status === "running") continue;
      notify({
        title: `Factory run ${run.status}`,
        body: run.task,
        level: FINISH_LEVELS[run.status] ?? "info",
        action: { name: "mod.open", args: { name: "factory" } },
      });
    }
  }

  act(run, args, cx) {
    this.busy = run.id;
    cx.spawn(async (cx) => {
      const result = await factory([...args, run.id], STOP_TIMEOUT_MS);
      this.busy = null;
      if ("error" in result) notify({ title: "Factory", body: result.error, level: "error" });
      this.load(cx);
    });
  }

  saveConfig(change, cx) {
    const project = this.project();
    if (project === null) return;
    cx.spawn(async (cx) => {
      const result = await factory([
        "config",
        "--project",
        project.project,
        "--set",
        JSON.stringify(change),
      ]);
      if ("error" in result) this.settingsError = result.error;
      else {
        this.settingsError = null;
        project.config = result.value.config;
        project.error = null;
      }
      cx.notify();
    });
  }

  /** @param {"coder" | "reviewer"} agent */
  saveModel(agent, cx) {
    const current = this.project()?.config?.[agent];
    if (!current) return;
    const model = this.inputs[agent].value().trim();
    if (model === (current.model ?? "")) return;
    this.saveConfig(
      { [agent]: model ? { harness: current.harness, model } : { harness: current.harness } },
      cx,
    );
  }

  /** @param {"coder" | "reviewer"} agent */
  saveHarness(agent, harness, cx) {
    const current = this.project()?.config?.[agent];
    if (!current || current.harness === harness) return;
    this.saveConfig(
      { [agent]: current.model ? { harness, model: current.model } : { harness } },
      cx,
    );
  }

  addGate(cx) {
    const config = this.project()?.config;
    const gate = this.inputs.gate.value().trim();
    if (!config || gate === "") return;
    this.inputs.gate.set_value("");
    this.saveConfig({ gates: [...config.gates, gate] }, cx);
  }

  render(_cx) {
    const t = theme();
    return v_flex()
      .id("factory")
      .size_full()
      .on_size_change((size, cx) => {
        if (size.width === this.width) return;
        this.width = size.width;
        cx.notify();
      })
      .bg(t.surface)
      .text_size(13)
      .text_color(t.foreground)
      .child(this.header(t))
      .child(
        v_flex()
          .id("factory-body")
          .flex_1()
          .min_h(0)
          .overflow_y_scrollbar()
          .child(this.tab === "runs" ? this.runsTab(t) : this.settingsTab(t)),
      );
  }

  header(t) {
    const running = this.runs.filter(isAlive).length;
    return h_flex()
      .px(12)
      .h(40)
      .flex_none()
      .gap(6)
      .items_center()
      .border_b(1)
      .border_color(t.border)
      .child(div().font_semibold().child("Factory"))
      .when(running > 0, (el) =>
        el.child(div().text_size(12).text_color(t.working).child(`${running} running`)),
      )
      .child(div().flex_1())
      .child(this.tabButton(t, "runs", "Runs", `${CHROME}/layers.svg`))
      .child(this.tabButton(t, "settings", "Settings", `${CHROME}/settings.svg`));
  }

  tabButton(t, tab, label, icon) {
    const active = this.tab === tab;
    return h_flex()
      .id(`tab-${tab}`)
      .gap(5)
      .px(8)
      .h(26)
      .items_center()
      .rounded(6)
      .cursor_pointer()
      .text_size(12)
      .text_color(active ? t.foreground : t.muted)
      .when(active, (el) => el.bg(t.selected))
      .hover((s) => s.bg(t.hover))
      .on_click((_event, cx) => {
        this.tab = tab;
        if (tab === "settings") this.fillInputs();
        cx.notify();
      })
      .child(
        svg(icon)
          .size(13)
          .flex_none()
          .text_color(active ? t.foreground : t.muted),
      )
      .child(label);
  }

  runsTab(t) {
    if (this.error !== null) return note(this.error, t.blocked);
    if (this.runs.length === 0)
      return note('No runs yet. Start one with factory run "<task>".', t.muted);
    return v_flex().children(this.runs.map((run) => this.runCard(t, run)));
  }

  runCard(t, run) {
    const open = run.id === this.selected;
    const working = run.step === "reviewer" ? "reviewer" : "coder";
    return v_flex()
      .border_b(1)
      .border_color(t.border)
      .child(
        h_flex()
          .id(`run-${run.id}`)
          .px(12)
          .py(8)
          .gap(10)
          .items_center()
          .cursor_pointer()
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
          .when(isAlive(run), (el) => el.child(this.logo(agentOf(run, working).harness, 16))),
      )
      .when(open, (el) => el.child(this.runDetail(t, run)));
  }

  runDetail(t, run) {
    const text = conclusion(run);
    return v_flex()
      .px(12)
      .pt(4)
      .pb(14)
      .gap(14)
      .child(this.pipeline(t, run))
      .child(this.actions(t, run))
      .when(text !== null, (el) =>
        el.child(
          section(t, "Conclusion").child(
            TextView.markdown(`conclusion-${run.id}-${run.updatedAt}`, text)
              .selectable(true)
              .text_size(12.5),
          ),
        ),
      )
      .child(this.history(t, run));
  }

  pipeline(t, run) {
    const max = run.settings?.maxIterations ?? run.iteration;
    const by = run.iteration > 1 ? sentBackBy(run) : null;
    const horizontal = this.width === 0 || this.width >= FLOW_MIN_WIDTH;
    /** @type {any[]} */
    const nodes = [];
    STEPS.forEach((step, index) => {
      if (index > 0) {
        const done = nodeState(run, STEPS[index - 1]) === "done";
        nodes.push(horizontal ? horizontalLink(t, done) : verticalLink(t, done));
      }
      nodes.push(horizontal ? this.horizontalNode(t, run, step) : this.verticalNode(t, run, step));
    });
    return section(t, "Flow")
      .child(horizontal ? h_flex().items_start().children(nodes) : v_flex().children(nodes))
      .child(
        h_flex()
          .gap(6)
          .items_center()
          .text_size(11.5)
          .text_color(t.muted)
          .child(
            svg(`${CHROME}/chevron-left.svg`)
              .size(12)
              .flex_none()
              .text_color(by ? t.working : t.dim),
          )
          .child(`Iteration ${run.iteration} of ${max}`)
          .when(by !== null, (el) =>
            el.child(div().text_color(t.dim).child(`· sent back by ${by}`)),
          ),
      );
  }

  horizontalNode(t, run, step) {
    const state = nodeState(run, step);
    const agent = step === "coder" || step === "reviewer" ? agentOf(run, step) : null;
    return v_flex()
      .w(NODE_WIDTH)
      .flex_none()
      .items_center()
      .gap(4)
      .child(this.stepCircle(t, state, step, agent))
      .child(stepLabel(t, state, step))
      .when(agent !== null, (el) =>
        el.child(
          div()
            .max_w(NODE_WIDTH)
            .truncate()
            .text_size(10.5)
            .text_color(t.dim)
            .child(agent?.model ?? "default"),
        ),
      );
  }

  verticalNode(t, run, step) {
    const state = nodeState(run, step);
    const agent = step === "coder" || step === "reviewer" ? agentOf(run, step) : null;
    const harness = agent ? (this.logos[agent.harness]?.name ?? agent.harness) : null;
    return h_flex()
      .gap(10)
      .items_center()
      .child(this.stepCircle(t, state, step, agent))
      .child(
        v_flex()
          .min_w(0)
          .child(stepLabel(t, state, step))
          .when(agent !== null, (el) =>
            el.child(
              div()
                .truncate()
                .text_size(11)
                .text_color(t.dim)
                .child(`${harness} · ${agent?.model ?? "default model"}`),
            ),
          ),
      );
  }

  stepCircle(t, state, step, agent) {
    const color = t[TONES[state]];
    const icon = agent
      ? this.logo(agent.harness, 18)
      : svg(STEP_GLYPHS[step]).size(16).text_color(color);
    return div()
      .size(36)
      .flex_none()
      .rounded(18)
      .border(state === "pending" ? 1 : 2)
      .border_color(color)
      .bg(t.surface)
      .flex()
      .items_center()
      .justify_center()
      .when(state === "active", (el) => el.loop("opacity", { from: 0.55, to: 1, period: 1100 }))
      .child(icon);
  }

  actions(t, run) {
    const busy = this.busy === run.id;
    const buttons = [];
    if (run.pid !== null) {
      buttons.push(
        button(t, `stop-${run.id}`, "Stop", `${CHROME}/square.svg`, busy, (cx) =>
          this.act(run, ["stop"], cx),
        ),
      );
    } else if (run.status !== "succeeded") {
      buttons.push(
        button(t, `resume-${run.id}`, "Resume", `${CHROME}/chevron-right.svg`, busy, (cx) =>
          this.act(run, ["resume", "--detach"], cx),
        ),
      );
    }
    buttons.push(
      button(t, `open-${run.id}`, "Open worktree", `${CHROME}/terminal.svg`, false, () => {
        runCommand("tab.new", { folder: run.worktree, name: run.id });
      }),
    );
    return h_flex().gap(6).children(buttons);
  }

  history(t, run) {
    return section(t, "Steps").children(
      iterations(run).map(({ iteration, records }) =>
        v_flex()
          .gap(3)
          .child(div().text_size(11).text_color(t.dim).child(`Iteration ${iteration}`))
          .children(records.map((record) => this.historyRow(t, run, record))),
      ),
    );
  }

  historyRow(t, run, record) {
    const tone = recordTone(record);
    const live = tone === "active" && isAlive(run);
    const marker = live
      ? svg(`${CHROME}/spinner.svg`).size(12).flex_none().text_color(t.working).spin(900)
      : div().size(7).mx(2).flex_none().rounded(4).bg(t[TONES[tone]]);
    return h_flex()
      .gap(8)
      .items_center()
      .child(marker)
      .child(div().w(60).flex_none().child(STEP_LABELS[record.step]))
      .when(record.harness !== null, (el) => el.child(this.logo(record.harness, 12)))
      .child(
        div().flex_1().min_w(0).truncate().text_color(t.muted).child(firstLine(record.summary)),
      )
      .child(
        div()
          .flex_none()
          .text_size(11)
          .text_color(t.dim)
          .child(duration(record.startedAt, record.finishedAt)),
      );
  }

  settingsTab(t) {
    const project = this.project();
    if (project === null)
      return note("No projects yet. Run factory init in a repository.", t.muted);
    const body = v_flex().px(12).py(12).gap(16);
    if (this.projects.length > 1) {
      body.child(
        h_flex()
          .gap(6)
          .children(
            this.projects.map((entry) =>
              pill(
                t,
                `project-${entry.project}`,
                entry.project,
                entry.project === this.projectId,
                (cx) => {
                  this.projectId = entry.project;
                  this.settingsError = null;
                  this.fillInputs();
                  cx.notify();
                },
              ),
            ),
          ),
      );
    }
    body.child(
      v_flex()
        .gap(2)
        .child(div().font_semibold().child(project.project))
        .child(
          div()
            .text_size(11)
            .text_color(t.dim)
            .truncate()
            .child(project.config?.project ?? project.file),
        ),
    );
    if (project.config === null)
      return body.child(note(project.error ?? "factory.json cannot be read", t.blocked));
    const { config } = project;
    return body
      .child(this.agentSettings(t, "coder", "Coder", config.coder.harness))
      .child(this.agentSettings(t, "reviewer", "Reviewer", config.reviewer.harness))
      .child(
        section(t, "Iterations").child(
          h_flex()
            .gap(8)
            .items_center()
            .child(
              iconButton(
                t,
                "iterations-less",
                `${CHROME}/minus.svg`,
                config.maxIterations <= 1,
                (cx) => this.saveConfig({ maxIterations: config.maxIterations - 1 }, cx),
              ),
            )
            .child(div().w(24).text_center().font_semibold().child(String(config.maxIterations)))
            .child(
              iconButton(t, "iterations-more", `${CHROME}/plus.svg`, false, (cx) =>
                this.saveConfig({ maxIterations: config.maxIterations + 1 }, cx),
              ),
            )
            .child(div().text_size(11.5).text_color(t.muted).child("coder passes per run")),
        ),
      )
      .child(
        section(t, "Gates")
          .child(
            div()
              .text_size(11.5)
              .text_color(t.muted)
              .child("Run in order from the worktree root; the work moves on only when all pass."),
          )
          .children(
            config.gates.map((gate, index) =>
              h_flex()
                .gap(8)
                .items_center()
                .px(8)
                .py(5)
                .rounded(6)
                .border_1()
                .border_color(t.border)
                .child(
                  div()
                    .w(14)
                    .flex_none()
                    .text_size(11)
                    .text_color(t.dim)
                    .child(String(index + 1)),
                )
                .child(
                  div()
                    .flex_1()
                    .min_w(0)
                    .truncate()
                    .font_family("monospace")
                    .text_size(12)
                    .child(gate),
                )
                .child(
                  iconButton(t, `gate-remove-${index}`, `${CHROME}/x.svg`, false, (cx) =>
                    this.saveConfig(
                      { gates: config.gates.filter((_, other) => other !== index) },
                      cx,
                    ),
                  ),
                ),
            ),
          )
          .child(field(t, "gate-input", Input.new(this.inputs.gate))),
      )
      .when(this.settingsError !== null, (el) => el.child(note(this.settingsError, t.blocked)))
      .child(div().text_size(11).text_color(t.dim).child(`Saved to ${project.file}`));
  }

  /** @param {"coder" | "reviewer"} agent */
  agentSettings(t, agent, label, harness) {
    return section(t, label)
      .child(
        h_flex()
          .gap(6)
          .children(
            Object.keys(FALLBACK_LOGOS).map((name) =>
              pill(
                t,
                `${agent}-${name}`,
                this.logos[name].name,
                name === harness,
                (cx) => this.saveHarness(agent, name, cx),
                this.logo(name, 14),
              ),
            ),
          ),
      )
      .child(field(t, `${agent}-model`, Input.new(this.inputs[agent])));
  }

  /** @param {string} harness */
  logo(harness, size) {
    const entry = this.logos[harness];
    if (!entry) return svg("icons/agent.svg").size(size).flex_none().text_color(theme().muted);
    return entry.tint
      ? svg(entry.icon).size(size).flex_none().text_color(theme().foreground)
      : image(entry.icon).w(size).h(size).flex_none();
  }
}

/** @param {RunView} run */
function runLine(run) {
  const max = run.settings?.maxIterations;
  const iteration = max === undefined ? `#${run.iteration}` : `${run.iteration}/${max}`;
  const state = isAlive(run) ? STEP_LABELS[run.step] : isStalled(run) ? "stalled" : run.status;
  const end = run.status === "running" ? null : run.updatedAt;
  return `${run.project} · ${iteration} · ${state} · ${duration(run.createdAt, end)}`;
}

function statusDot(t, run) {
  const color = t[isStalled(run) ? "blocked" : STATUS_TONES[run.status]];
  const dot = div().size(8).flex_none().rounded(4).bg(color);
  return isAlive(run) ? dot.loop("opacity", { from: 0.35, to: 1, period: 1200 }) : dot;
}

function horizontalLink(t, done) {
  return div()
    .flex_1()
    .min_w(4)
    .h(2)
    .mt(17)
    .bg(done ? t.done : t.border);
}

function verticalLink(t, done) {
  return div()
    .w(2)
    .h(12)
    .ml(17)
    .bg(done ? t.done : t.border);
}

function stepLabel(t, state, step) {
  return div()
    .text_size(11.5)
    .text_color(state === "pending" ? t.muted : t.foreground)
    .child(STEP_LABELS[step]);
}

function section(t, title) {
  return v_flex()
    .gap(8)
    .child(div().text_size(11).font_semibold().text_color(t.muted).child(title.toUpperCase()));
}

function note(text, color) {
  return div().p(12).text_color(color).child(String(text));
}

function field(t, id, input) {
  return div()
    .id(id)
    .h(30)
    .px(10)
    .flex()
    .items_center()
    .rounded(6)
    .border_1()
    .border_color(t.border)
    .cursor_text()
    .child(input.h_full().w_full().text_size(12.5).text_color(t.foreground));
}

function button(t, id, label, icon, busy, onClick) {
  return h_flex()
    .id(id)
    .gap(6)
    .px(10)
    .h(28)
    .items_center()
    .rounded(6)
    .border_1()
    .border_color(t.border)
    .bg(t.surface)
    .text_size(12)
    .cursor_pointer()
    .text_color(busy ? t.dim : t.foreground)
    .hover((s) => s.bg(t.hover))
    .on_click((_event, cx) => {
      if (!busy) onClick(cx);
    })
    .child(
      svg(icon)
        .size(12)
        .flex_none()
        .text_color(busy ? t.dim : t.muted),
    )
    .child(busy ? "Working…" : label);
}

function iconButton(t, id, icon, disabled, onClick) {
  return div()
    .id(id)
    .size(24)
    .flex_none()
    .flex()
    .items_center()
    .justify_center()
    .rounded(6)
    .when(!disabled, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover)))
    .on_click((_event, cx) => {
      if (!disabled) onClick(cx);
    })
    .child(
      svg(icon)
        .size(13)
        .text_color(disabled ? t.dim : t.muted),
    );
}

function pill(t, id, label, active, onClick, icon) {
  return h_flex()
    .id(id)
    .gap(6)
    .px(10)
    .h(28)
    .items_center()
    .rounded(14)
    .border_1()
    .border_color(active ? t.accent : t.border)
    .when(active, (el) => el.bg(t.selected))
    .cursor_pointer()
    .hover((s) => s.bg(t.hover))
    .text_size(12)
    .on_click((_event, cx) => onClick(cx))
    .when(icon !== undefined, (el) => el.child(icon))
    .child(label);
}
