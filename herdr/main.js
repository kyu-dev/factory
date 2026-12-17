import { View, div } from "gpui-kit";
import { v_flex, h_flex, TextView } from "gpui-base";
import { checking, closeOverlay, exec, nextCommand, notify, openOverlay, props, readTextFile, setBadge, settings, theme, watchFolder, window } from "herdr";
import {
  actionArgs,
  endedRuns,
  flowNodes,
  formatDuration,
  orderRuns,
  parseVerdict,
  readCliResult,
  runActions,
  runDuration,
  runsFolders,
  statusColor,
  touchesRuns,
} from "./model.js";

const MOD = "factory";
const SELECT = "select-";
const RELIST_MS = 10000;
const ACTION_TIMEOUT_MS = 60000;
const SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
const ACTION_LABELS = { resume: "Resume", stop: "Stop", abandon: "Abandon" };
const NODE_COLORS = { pending: "dim", running: "working", passed: "done", rejected: "blocked", errored: "blocked" };
const NOTIFY_LEVELS = { succeeded: "success", failed: "error", interrupted: "warning" };
const FILES = [
  { name: "agent.output.md", label: "Output" },
  { name: "gate.log", label: "Gate log" },
  { name: "verdict.json", label: "Verdict" },
  { name: "commit-message.txt", label: "Commit message" },
  { name: "agent.prompt.md", label: "Prompt" },
];

async function factory(args, timeout) {
  try {
    return readCliResult(await exec("factory", args, { timeout }));
  } catch (error) {
    return { error: `factory cannot be run: ${error?.message ?? error}` };
  }
}

async function perform(action, runId) {
  const result = await factory(actionArgs(action, runId), ACTION_TIMEOUT_MS);
  if ("error" in result) notify({ title: `${ACTION_LABELS[action]} failed`, body: result.error, level: "error" });
}

const oneLine = (text) => String(text).replace(/\s+/g, " ").trim();
const monospace = () => settings().font_family ?? "monospace";

function statusMark(t, status) {
  const color = t[statusColor(status)];
  const dot = div().size(8).flex_none().rounded(4);
  if (status === "running") return dot.bg(color).loop("opacity", { from: 0.35, to: 1, period: 1200 });
  if (statusColor(status) === "idle") return dot.border(1.5).border_color(color);
  return dot.bg(color);
}

function nodeMarker(t, state) {
  const box = div().size(14).flex_none().flex().items_center().justify_center();
  if (state === "running") return box.text_size(12).text_color(t.working).frames(SPINNER, 80).child(SPINNER[0]);
  if (state === "pending") return box.child(div().size(9).rounded(5).border(1.5).border_color(t.dim));
  return box.child(div().size(9).rounded(5).bg(t[NODE_COLORS[state]]));
}

export default class Factory extends View {
  init(_props, cx) {
    const p = props() ?? {};
    if (p.execution) {
      this.loadExecution(p.execution, cx);
      return;
    }
    if (p.abandon) {
      this.handle = cx.focus_handle();
      this.handle.focus();
      return;
    }
    this.runs = [];
    this.details = null;
    this.picked = null;
    this.error = null;
    this.loaded = false;
    this.busy = null;
    this.seenRunning = new Set();
    this.watches = new Map();
    if (checking()) return;
    cx.timer.every(RELIST_MS, (cx) => {
      if (window()?.visible) this.reload(cx);
    });
    cx.spawn(async (cx) => {
      for (;;) {
        const command = await nextCommand();
        if (command.startsWith(SELECT)) this.select(command.slice(SELECT.length), cx);
      }
    });
    this.reload(cx);
  }

  close() {
    if (!this.watches) return;
    this.closed = true;
    for (const watch of this.watches.values()) watch?.cancel();
    setBadge(null);
  }

  reload(cx) {
    if (this.loading) {
      this.again = true;
      return;
    }
    this.loading = true;
    cx.spawn(async (cx) => {
      try {
        do {
          this.again = false;
          await this.load(cx);
          cx.notify();
        } while (this.again);
      } finally {
        this.loading = false;
      }
    });
  }

  async load(cx) {
    const listing = await factory(["runs", "--all", "--json"]);
    const runs = "error" in listing ? null : listing.value?.runs;
    if (!Array.isArray(runs)) {
      this.error = "error" in listing ? listing.error : "factory returned no list of runs";
      return;
    }
    this.error = null;
    this.loaded = true;
    this.announce(runs);
    this.runs = runs;
    this.watchFolders(runs, cx);
    const selected = this.selected();
    if (selected === null) {
      this.details = null;
      return;
    }
    const status = await factory(["status", selected.id, "--json"]);
    if ("error" in status) this.error = status.error;
    else this.details = status.value;
  }

  announce(runs) {
    for (const run of endedRuns(this.seenRunning, runs)) {
      notify({
        title: `Run ${run.status}`,
        body: `${run.project}: ${oneLine(run.task)}`,
        level: NOTIFY_LEVELS[run.status] ?? "info",
        action: { name: `${MOD}.${SELECT}${run.id}` },
      });
    }
    this.seenRunning = new Set(runs.filter((run) => run.status === "running").map((run) => run.id));
    setBadge(this.seenRunning.size > 0 ? String(this.seenRunning.size) : null);
  }

  watchFolders(runs, cx) {
    for (const folder of runsFolders(runs)) {
      if (!this.watches.has(folder)) this.watch(folder, cx);
    }
  }

  watch(folder, cx) {
    this.watches.set(folder, null);
    cx.spawn(async (cx) => {
      try {
        while (!this.closed) {
          const watch = watchFolder(folder);
          this.watches.set(folder, watch);
          const paths = await watch;
          if (this.closed || paths.length === 0) break;
          if (touchesRuns(paths, folder)) this.reload(cx);
        }
      } catch {}
      this.watches.delete(folder);
    });
  }

  selected() {
    return this.runs.find((run) => run.id === this.picked) ?? orderRuns(this.runs)[0] ?? null;
  }

  select(runId, cx) {
    this.picked = runId;
    this.reload(cx);
    cx.notify();
  }

  act(action, run, cx) {
    if (action === "abandon") {
      openOverlay({ mod: MOD, kind: "dialog", width: 420, height: 190, props: { abandon: { id: run.id, task: oneLine(run.task) } } });
      return;
    }
    this.busy = run.id;
    cx.spawn(async (cx) => {
      await perform(action, run.id);
      this.busy = null;
      this.reload(cx);
      cx.notify();
    });
  }

  abandon(abandon, cx) {
    if (this.busy) return;
    this.busy = true;
    const overlay = props().overlay;
    cx.spawn(async () => {
      await perform("abandon", abandon.id);
      closeOverlay(overlay);
    });
    cx.notify();
  }

  openExecution(run, node) {
    openOverlay({
      mod: MOD,
      kind: "dialog",
      width: 0.7,
      height: 0.8,
      props: { execution: { title: `${node.title} · ${run.project}`, directory: node.directory } },
    });
  }

  loadExecution(execution, cx) {
    this.files = null;
    cx.spawn(async (cx) => {
      const texts = await Promise.all(FILES.map((file) => readTextFile(`${execution.directory}/${file.name}`).catch(() => null)));
      this.files = FILES.map((file, i) => ({ ...file, text: texts[i] })).filter((file) => typeof file.text === "string");
      this.tab = this.files[0]?.name ?? null;
      cx.notify();
    });
  }

  render(_cx) {
    const t = theme();
    const p = props() ?? {};
    if (p.execution) return this.executionView(t, p.execution);
    if (p.abandon) return this.abandonView(t, p.abandon);
    const now = Date.now();
    const runs = orderRuns(this.runs);
    const selected = this.selected();
    return v_flex()
      .id("factory")
      .size_full()
      .min_h(0)
      .bg(t.chrome)
      .text_size(13)
      .text_color(t.foreground)
      .child(div().flex_none().px(14).pt(12).pb(6).text_size(11.5).font_medium().text_color(t.dim).child("Factory runs"))
      .when(this.error !== null, (el) => el.child(div().flex_none().px(14).pb(6).truncate().text_size(12).text_color(t.blocked).child(oneLine(this.error))))
      .when(!this.loaded && this.error === null, (el) => el.child(div().px(14).text_size(12).text_color(t.dim).child("Loading runs…")))
      .when(this.loaded && runs.length === 0, (el) => el.child(div().px(14).text_size(12).text_color(t.dim).child("No runs yet.")))
      .child(v_flex().id("runs").flex_none().max_h(280).overflow_y_scrollbar().px(6).pb(6).children(runs.map((run) => this.runRow(t, run, selected, now))))
      .when(selected !== null, (el) => el.child(this.runView(t, selected, now)));
  }

  runRow(t, run, selected, now) {
    return h_flex()
      .id(`run-${run.id}`)
      .flex_none()
      .gap(9)
      .px(8)
      .py(5)
      .rounded(7)
      .cursor_pointer()
      .when(run.id === selected?.id, (el) => el.bg(t.selected))
      .hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => this.select(run.id, cx))
      .child(statusMark(t, run.status))
      .child(
        v_flex()
          .flex_1()
          .min_w(0)
          .child(div().truncate().child(oneLine(run.task)))
          .child(div().truncate().text_size(11).text_color(t.dim).child(run.step === null ? run.project : `${run.project} · ${run.step}`)),
      )
      .child(div().flex_none().text_size(11).text_color(t.dim).child(formatDuration(runDuration(run, now))));
  }

  runView(t, run, now) {
    const commits = run.checkpoints.length;
    const details = this.details?.id === run.id ? this.details : null;
    return v_flex()
      .id("run")
      .flex_1()
      .min_h(0)
      .overflow_y_scrollbar()
      .border_t(1)
      .border_color(t.border)
      .px(14)
      .py(12)
      .gap(6)
      .child(div().font_semibold().child(run.task))
      .child(
        h_flex()
          .gap(6)
          .text_size(12)
          .text_color(t.muted)
          .child(div().text_color(t[statusColor(run.status)]).child(run.status))
          .child(`· ${commits} ${commits === 1 ? "commit" : "commits"}`)
          .child(`· ${formatDuration(runDuration(run, now))}`),
      )
      .when(run.branch !== null, (el) => el.child(div().truncate().text_size(12).text_color(t.dim).child(run.branch)))
      .when(run.error !== null, (el) => el.child(div().text_size(12).text_color(t.blocked).child(run.error?.message ?? "")))
      .child(this.actions(t, run))
      .child(this.flow(t, run, details, now));
  }

  actions(t, run) {
    const busy = this.busy === run.id;
    return h_flex()
      .gap(6)
      .pt(4)
      .children(
        runActions(run.status).map((action) =>
          h_flex()
            .id(`action-${action}`)
            .h(26)
            .px(10)
            .items_center()
            .rounded(6)
            .border_1()
            .border_color(t.input)
            .bg(t.raised)
            .text_size(12)
            .text_color(action === "abandon" ? t.blocked : t.foreground)
            .when(busy, (el) => el.opacity(0.5))
            .when(!busy, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, cx) => this.act(action, run, cx)))
            .child(ACTION_LABELS[action]),
        ),
      );
  }

  flow(t, run, details, now) {
    const note = (text) => div().pt(6).text_size(12).text_color(t.dim).child(text);
    if (details === null) return note("Loading the flow…");
    if (!Array.isArray(details.flow) || !Array.isArray(details.executions)) return note("The flow of this run is unavailable.");
    const nodes = flowNodes(details, now);
    return v_flex()
      .pt(8)
      .children(nodes.map((node, i) => this.node(t, run, node, i === 0, i === nodes.length - 1)));
  }

  node(t, run, node, first, last) {
    const loop = node.loop;
    return h_flex()
      .items_stretch()
      .gap(10)
      .child(
        v_flex()
          .w(14)
          .flex_none()
          .items_center()
          .child(div().w(1.5).h(10).when(!first, (el) => el.bg(t.border)))
          .child(nodeMarker(t, node.state))
          .child(div().w(1.5).flex_1().when(!last, (el) => el.bg(t.border))),
      )
      .child(
        v_flex()
          .id(`node-${node.id}`)
          .flex_1()
          .min_w(0)
          .mb(last ? 0 : 8)
          .px(10)
          .py(7)
          .gap(3)
          .rounded(8)
          .border_1()
          .border_color(t.border)
          .bg(t.surface)
          .when(node.directory !== null, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover)).on_click(() => this.openExecution(run, node)))
          .child(
            h_flex()
              .gap(8)
              .items_center()
              .child(div().flex_1().min_w(0).truncate().font_medium().child(node.title))
              .when(node.executions > 1, (el) => el.child(div().flex_none().text_size(11).text_color(t.muted).child(`×${node.executions}`)))
              .when(node.duration !== null, (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child(formatDuration(node.duration ?? 0))))
              .child(div().flex_none().text_size(11).text_color(t[NODE_COLORS[node.state]]).child(node.state)),
          )
          .children(node.commands.map((command) => div().truncate().font_family(monospace()).text_size(11.5).text_color(t.muted).child(command)))
          .when(loop !== null, (el) =>
            el.child(
              h_flex()
                .gap(6)
                .text_size(11.5)
                .text_color(t.muted)
                .child(loop.retry ? "↻ retry" : `↩ ${loop.target}`)
                .child(div().text_color(loop.failures > 0 ? t.foreground : t.dim).child(`${loop.failures}/${loop.max}`)),
            ),
          ),
      );
  }

  executionView(t, execution) {
    const files = this.files ?? [];
    const file = files.find((candidate) => candidate.name === this.tab);
    return v_flex()
      .id("execution")
      .size_full()
      .min_h(0)
      .p(16)
      .gap(10)
      .bg(t.popover)
      .text_size(13)
      .text_color(t.foreground)
      .child(
        h_flex()
          .items_center()
          .gap(8)
          .child(div().flex_1().min_w(0).truncate().text_size(15).font_semibold().child(execution.title))
          .child(div().text_size(11).text_color(t.dim).child("Esc")),
      )
      .child(
        h_flex()
          .gap(4)
          .children(
            files.map((candidate) =>
              h_flex()
                .id(`file-${candidate.name}`)
                .h(26)
                .px(10)
                .items_center()
                .rounded(6)
                .text_size(12)
                .cursor_pointer()
                .text_color(candidate === file ? t.foreground : t.muted)
                .when(candidate === file, (el) => el.bg(t.selected))
                .hover((s) => s.bg(t.hover))
                .on_click((_e, cx) => {
                  this.tab = candidate.name;
                  cx.notify();
                })
                .child(candidate.label),
            ),
          ),
      )
      .child(
        v_flex()
          .id("execution-file")
          .flex_1()
          .min_h(0)
          .overflow_y_scrollbar()
          .p(12)
          .rounded(8)
          .border_1()
          .border_color(t.border)
          .bg(t.background)
          .child(this.fileView(t, file)),
      );
  }

  fileView(t, file) {
    if (this.files === null) return div().text_color(t.dim).child("Loading…");
    if (file === undefined) return div().text_color(t.dim).child("This step has no file yet.");
    if (file.name === "agent.output.md") return TextView.markdown("execution-output", file.text).raw_html(false).selectable(true);
    if (file.name === "verdict.json") return this.verdictView(t, file.text);
    if (file.name === "gate.log") return div().font_family(monospace()).text_size(12).child(file.text);
    return div().child(file.text);
  }

  verdictView(t, text) {
    const verdict = parseVerdict(text);
    if (verdict === null) return div().font_family(monospace()).text_size(12).child(text);
    return v_flex()
      .gap(10)
      .child(div().font_semibold().text_color(verdict.pass ? t.done : t.blocked).child(verdict.pass ? "Approved" : "Rejected"))
      .when(verdict.findings.length === 0, (el) => el.child(div().text_color(t.dim).child("No findings.")))
      .children(
        verdict.findings.map((finding) =>
          v_flex()
            .gap(2)
            .when(finding.file !== null, (el) =>
              el.child(
                div()
                  .font_family(monospace())
                  .text_size(11.5)
                  .text_color(t.muted)
                  .child(finding.line === null ? finding.file : `${finding.file}:${finding.line}`),
              ),
            )
            .child(div().child(finding.issue)),
        ),
      );
  }

  abandonView(t, abandon) {
    const button = (id, label, bg, fg, onClick) =>
      h_flex()
        .id(id)
        .h(32)
        .px(14)
        .items_center()
        .rounded(8)
        .border_1()
        .border_color(id === "cancel" ? t.input : bg)
        .bg(bg)
        .text_color(fg)
        .cursor_pointer()
        .hover((s) => s.opacity(0.88))
        .on_click(onClick)
        .child(label);
    return v_flex()
      .id("abandon")
      .track_focus(this.handle)
      .on_key_down((e, cx) => {
        if (e.key === "enter") this.abandon(abandon, cx);
        else if (e.key === "escape") closeOverlay(props().overlay);
        else return;
        cx.stop_propagation();
      })
      .size_full()
      .min_h(0)
      .p(18)
      .gap(10)
      .bg(t.popover)
      .text_size(13)
      .child(div().text_size(15).font_semibold().text_color(t.foreground).child("Abandon this run?"))
      .child(div().truncate().text_color(t.muted).child(abandon.task))
      .child(div().flex_1().text_color(t.muted).child("It will never be resumed."))
      .child(
        h_flex()
          .justify_end()
          .gap(8)
          .text_size(12)
          .child(button("cancel", "Cancel", t.raised, t.foreground, () => closeOverlay(props().overlay)))
          .child(button("confirm", this.busy ? "Abandoning…" : "Abandon", t.solid, t.solid_foreground, (_e, cx) => this.abandon(abandon, cx))),
      );
  }
}
