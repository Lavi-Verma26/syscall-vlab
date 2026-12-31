/* app.js — page sections, menu, feedback form and the simulation UI. */
(function () {
  "use strict";
  const K = window.Kernel;
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  /* ---------------- Sections (left menu, #hash links) ---------------- */
  const tabIds = [...document.querySelectorAll("#sidenav button")].map((b) => b.dataset.tab);
  function showTab(id, push) {
    if (!tabIds.includes(id)) id = "aim";
    document.querySelectorAll("#sidenav button").forEach((b) => b.classList.toggle("active", b.dataset.tab === id));
    document.querySelectorAll(".tab").forEach((t) => t.classList.toggle("active", t.id === id));
    if (push && location.hash !== "#" + id) history.replaceState(null, "", "#" + id);
    window.scrollTo({ top: 0 });
  }
  document.querySelectorAll("#sidenav button").forEach((btn) => btn.addEventListener("click", () => showTab(btn.dataset.tab, true)));
  window.addEventListener("hashchange", () => {
    const id = location.hash.slice(1);
    if (id === "contact") { $("contact").scrollIntoView({ behavior: "smooth" }); return; }
    showTab(id, false);
  });
  if (location.hash && location.hash !== "#contact") showTab(location.hash.slice(1), false);

  $("menuBtn").addEventListener("click", () => {
    const lay = document.querySelector(".layout");
    const hidden = lay.classList.toggle("menu-hidden");
    $("menuBtn").setAttribute("aria-expanded", String(!hidden));
  });

  /* ---------------- Feedback form ---------------- */
  const fb = $("fbForm");
  fb.addEventListener("submit", (e) => {
    e.preventDefault();
    const rate = fb.querySelector("input[name=rate]:checked");
    if (!rate) { $("fbMsg").style.color = "#b42318"; $("fbMsg").textContent = "Please choose a star rating first."; return; }
    const entry = { rating: +rate.value, easy: $("fbEase").value, comment: $("fbText").value.trim(), at: new Date().toLocaleString() };
    try {
      const all = JSON.parse(localStorage.getItem("syscall-lab-feedback") || "[]");
      all.push(entry); localStorage.setItem("syscall-lab-feedback", JSON.stringify(all));
    } catch (err) { /* storage unavailable */ }
    $("fbMsg").style.color = "";
    $("fbMsg").textContent = `Thank you! You rated this experiment ${entry.rating}/5.`;
    fb.reset();
  });

  /* ---------------- Scenario selection & builder ---------------- */
  const sel = $("scenario");
  Object.entries(K.SCENARIOS).forEach(([key, s]) => sel.insertAdjacentHTML("beforeend", `<option value="${key}">${esc(s.title)}</option>`));
  sel.insertAdjacentHTML("beforeend", `<option value="custom">7. Custom program (build your own)</option>`);

  const I = K.I;
  const custom = [
    { name: "P1", mem: { 0x1200: "Hello\n" }, prog: [I.mov("RAX", 39), I.sys(), I.op("CLI")] },
    { name: "P2", prog: [I.add("RBX", 1), I.add("RBX", 1), ...K.exitSeq(0)] },
  ];
  function scenarioFromUI() {
    if (sel.value === "custom") return { title: "Custom program", desc: "", procs: custom.filter((p) => p.prog.length || p.name === "P1") };
    return K.SCENARIOS[sel.value];
  }
  function onScenarioChange() {
    const isCustom = sel.value === "custom";
    $("builder").classList.toggle("hidden", !isCustom);
    if (isCustom) {
      $("scenDesc").textContent = "Build programs for P1 and P2 with the buttons below. Try a privileged instruction, a system call with a bad file descriptor or an unknown number, or a read() so that P1 blocks.";
    } else {
      const s = K.SCENARIOS[sel.value];
      $("scenDesc").textContent = s.desc;
      const c = s.config || {};
      $("quantum").value = c.quantum ?? 0;
      $("ioLatency").value = c.ioLatency ?? 12;
    }
    renderBuilder();
  }
  sel.addEventListener("change", () => { onScenarioChange(); load(); });

  function renderBuilder() {
    [0, 1].forEach((i) => {
      $("bList" + i).innerHTML = custom[i].prog.length
        ? custom[i].prog.map((ins) => `<li class="ins-${K.instrClass(ins)}">${esc(K.instrText(ins))}</li>`).join("")
        : `<li class="empty">(empty${i === 1 ? " – P2 will not be created" : ""})</li>`;
    });
  }
  document.querySelectorAll("[data-b]").forEach((b) => b.addEventListener("click", () => {
    const t = +$("bTarget").value;
    const p = custom[t].prog;
    const fd = Math.max(0, +$("bFd").value || 0), len = Math.max(0, +$("bLen").value || 0), num = Math.max(0, +$("bNum").value || 0);
    $("bMsg").textContent = "";
    const bufStr = $("bBuf").value.trim();
    const buf = /^0x[0-9a-f]+$/i.test(bufStr) ? parseInt(bufStr, 16) : /^\d+$/.test(bufStr) ? parseInt(bufStr, 10) : NaN;
    if (b.dataset.b === "write" && (!Number.isFinite(buf) || buf > 0xFFFFFFFF)) { $("bMsg").textContent = "Enter the buffer address as hex (for example 0x1200) or as a decimal number."; return; }
    if (p.length >= 60) { $("bMsg").textContent = `${custom[t].name} already has 60 instructions, which is the limit. Remove some first.`; return; }
    const add = (...x) => p.push(...x);
    switch (b.dataset.b) {
      case "add": add(I.add("RBX", 1)); break;
      case "mov": add(I.mov("RBX", 7)); break;
      case "getpid": add(I.mov("RAX", 39), I.sys()); break;
      case "write": add(I.mov("RAX", 1), I.mov("RDI", fd), I.mov("RSI", buf), I.mov("RDX", len), I.sys()); break;
      case "read": add(I.mov("RAX", 0), I.mov("RDI", 0), I.mov("RSI", 0x1300), I.mov("RDX", 3), I.sys()); break;
      case "exit": add(...K.exitSeq(0)); break;
      case "raw": add(I.mov("RAX", num), I.sys()); break;
      default: add(I.op(b.dataset.b));
    }
    renderBuilder();
  }));
  $("bUndo").addEventListener("click", () => {
    const p = custom[+$("bTarget").value].prog;
    const last = p[p.length - 1];
    // remove a whole system-call group (MOVs + SYSCALL) at once
    if (last && last.op === "SYSCALL") {
      p.pop();
      while (p.length && p[p.length - 1].op === "MOV" && ["RAX", "RDI", "RSI", "RDX"].includes(p[p.length - 1].r)) p.pop();
    } else p.pop();
    renderBuilder();
  });
  $("bClear").addEventListener("click", () => { custom[+$("bTarget").value].prog = []; renderBuilder(); });

  /* ---------------- Simulation state ---------------- */
  let m = null, timer = null, shown = 0;

  function cfgFromUI() {
    const notes = [];
    const num = (id, lo, hi, def, label) => {
      const raw = $(id).value.trim(); let v = Number(raw);
      if (raw === "" || !Number.isFinite(v)) { notes.push(`${label} was not a number, so ${def} was used.`); v = def; }
      else if (!Number.isInteger(v)) { v = Math.round(v); notes.push(`${label} must be a whole number, so it was rounded to ${v}.`); }
      if (v < lo || v > hi) { const c = Math.min(hi, Math.max(lo, v)); notes.push(`${label} must be between ${lo} and ${hi}, so ${c} was used.`); v = c; }
      $(id).value = v; return v;
    };
    const cfg = { quantum: num("quantum", 0, 20, 0, "Timer quantum"), ioLatency: num("ioLatency", 1, 50, 12, "I/O latency"),
      modeCost: num("modeCost", 0, 20, 1, "Mode switch cost"), ctxCost: num("ctxCost", 0, 50, 5, "Context switch cost") };
    $("infoBox").textContent = notes.join(" ");
    $("infoBox").classList.toggle("hidden", !notes.length);
    return cfg;
  }
  function load() {
    stop();
    const sc = scenarioFromUI();
    if (!sc.procs.length || !sc.procs[0].prog.length) {
      $("errorBox").textContent = "P1 has no instructions. Add at least one instruction to P1.";
      $("errorBox").classList.remove("hidden");
      setControls(false); return;
    }
    $("errorBox").classList.add("hidden");
    m = K.createMachine(sc, cfgFromUI());
    shown = 0;
    $("trace").innerHTML = "<thead><tr><th>#</th><th>Time</th><th>Process</th><th>Mode after</th><th>Event</th><th>Details</th></tr></thead><tbody></tbody>";
    setControls(true);
    render();
  }
  $("loadBtn").addEventListener("click", load);
  $("resetBtn").addEventListener("click", load);

  function setControls(on) {
    ["stepBtn", "playBtn", "endBtn", "resetBtn", "timerBtn", "ioBtn"].forEach((id) => ($(id).disabled = !on));
  }
  function step() { if (m && m.step()) render(); else render(); }
  function delay() { return 1650 - +$("speed").value; }
  function play() {
    if (timer) { stop(); return; }
    if (!m || m.done) load();
    $("playBtn").textContent = "❚❚ Pause";
    const tick = () => {
      if (!m.step()) { render(); stop(); return; }
      render();
      if (m.done) { stop(); return; }
      timer = setTimeout(tick, delay());
    };
    timer = setTimeout(tick, delay());
  }
  function stop() { if (timer) clearTimeout(timer); timer = null; $("playBtn").textContent = "▶ Play"; }
  $("stepBtn").addEventListener("click", () => { stop(); step(); });
  $("playBtn").addEventListener("click", play);
  $("endBtn").addEventListener("click", () => { stop(); m.runToEnd(); render(); });
  $("timerBtn").addEventListener("click", () => { if (!m) return; m.injectTimer(); render(); });
  $("ioBtn").addEventListener("click", () => { if (!m) return; m.completeIO(); render(); });

  /* ---------------- Rendering ---------------- */
  const KIND = { start: "Start", user: "Instruction", trap: "Trap", interrupt: "Interrupt", fault: "Fault", mode: "Mode switch",
    ctx: "Context switch", kernel: "Kernel", idle: "Idle", halt: "Halt" };

  function render() {
    if (!m) return;
    const kernel = m.mode === "kernel";
    const badge = $("modeBadge");
    badge.textContent = m.cur == null && !m.done ? "KERNEL MODE (idle)" : kernel ? "KERNEL MODE" : "USER MODE";
    badge.className = "mode-badge " + (kernel ? "k" : "u");
    $("modeSub").textContent = kernel ? "mode bit = 0 · ring 0 · all instructions allowed" : "mode bit = 1 · ring 3 · privileged instructions refused";

    const p = m.cur == null ? null : m.procs[m.cur];
    const rows = [
      ["Running process", p ? `${p.name} (PID ${p.pid})` : m.done ? "none (halted)" : "none (idle)"],
      ["PC", p ? K.pcAddr(p.pc) : "–"],
      ...K.REGS.map((r) => [r, p ? fmt(p.regs[r]) : "–"]),
      ["Interrupts", kernel ? "disabled in handler" : "enabled"],
      ["Time", m.time],
    ];
    $("cpuTable").innerHTML = rows.map(([a, b]) => `<tr><th>${a}</th><td class="mono">${esc(b)}</td></tr>`).join("");
    $("console").textContent = m.console || " ";

    // programs
    $("progs").innerHTML = m.procs.map((pr, i) => {
      const isCur = i === m.cur;
      const lines = pr.prog.map((ins, j) => {
        const c = K.instrClass(ins);
        const here = j === pr.pc && pr.state !== "Terminated";
        return `<li class="${here ? (isCur && !kernel ? "here" : "next") : ""}"><span class="addr">${K.pcAddr(j)}</span><span class="ins">${esc(K.instrText(ins))}</span>${c !== "ordinary" ? `<span class="tag t-${c}">${c}</span>` : ""}</li>`;
      }).join("");
      const end = pr.pc >= pr.prog.length && pr.state !== "Terminated" ? `<li class="${isCur && !kernel ? "here" : "next"}"><span class="addr">${K.pcAddr(pr.prog.length)}</span><span class="ins">(end of program → exit)</span></li>` : "";
      return `<div class="plist ${isCur ? "cur" : ""}"><div class="plist-h"><b>${pr.name}</b><span class="st st-${pr.state}">${pr.state}</span></div><ol>${lines}${end}</ol></div>`;
    }).join("");

    // handler
    const h = m.handler;
    $("handler").innerHTML = h
      ? `<div class="h-name">${esc(h.name)}</div><ol class="h-steps">${h.steps.map((s, i) => `<li class="${i < h.at ? "done" : i === h.at ? "now" : ""}">${esc(s)}</li>`).join("")}</ol>`
      : `<div class="h-none">${m.done ? "Kernel halted." : m.cur == null ? "Idle loop: waiting for an interrupt." : "No handler running – the CPU is executing user code."}</div>`;

    // PCB table
    $("pcb").innerHTML = `<tr><th>Process</th><th>PID</th><th>State</th><th>Saved PC</th><th>RAX</th><th>RBX</th></tr>` +
      m.procs.map((pr, i) => `<tr class="${i === m.cur ? "cur" : ""}"><td>${pr.name}</td><td>${pr.pid}</td><td><span class="st st-${pr.state}">${pr.state}</span>${pr.status ? `<div class="small">${esc(pr.status)}</div>` : ""}</td><td class="mono">${K.pcAddr(pr.pc)}</td><td class="mono">${esc(fmt(pr.regs.RAX))}</td><td class="mono">${esc(fmt(pr.regs.RBX))}</td></tr>`).join("");

    // counters
    const c = m.count;
    $("counters").innerHTML = [
      ["Mode switches", c.mode, "mode"], ["Context switches", c.ctx, "ctx"], ["System calls", c.syscalls], ["Timer interrupts", c.timer],
      ["I/O interrupts", c.io], ["Faults", c.faults, "fault"], ["User time", m.tUser], ["Kernel time", m.tKernel], ["Switch overhead", m.tOverhead],
    ].map(([a, b, cls]) => `<div class="ctr ${cls ? "c-" + cls : ""}"><span>${a}</span><b>${b}</b></div>`).join("");

    // current event
    const last = m.trace[m.trace.length - 1];
    const nb = $("nowBox");
    nb.className = "now-box nk-" + last.kind;
    nb.innerHTML = `<span class="nb-k">${KIND[last.kind] || last.kind}</span><span class="nb-t">${esc(last.text)}</span>${last.detail ? `<div class="nb-d">${esc(last.detail)}</div>` : ""}`;

    // privilege timeline (one column per event)
    const tl = $("timeline");
    const cells = [];
    m.trace.forEach((e, i) => {
      const pi = m.procs.findIndex((pr) => pr.name === e.proc);
      const cls = i === m.trace.length - 1 ? " cur" : "";
      const tip = esc(`#${e.n} t=${e.t} ${e.proc}, ${e.mode} mode: ${e.text}`);
      cells.push(`<span class="c ${e.mode === "kernel" ? "k" : "u"}${e.kind === "mode" ? " sw" : ""}${e.kind === "fault" ? " ft" : ""}${cls}" title="${tip}">${e.kind === "fault" ? "!" : e.mode === "kernel" ? "K" : "U"}</span>`);
      cells.push(`<span class="c ${pi < 0 ? "pn" : "p" + Math.min(pi, 2)}${e.kind === "ctx" ? " cx" : ""}${cls}" title="${tip}">${e.kind === "ctx" ? "⇄" : pi < 0 ? "–" : e.proc.replace("P", "")}</span>`);
    });
    tl.innerHTML = cells.join("");
    tl.parentElement.scrollLeft = tl.parentElement.scrollWidth;

    // trace (append new rows)
    const body = $("trace").querySelector("tbody");
    for (; shown < m.trace.length; shown++) {
      const e = m.trace[shown];
      body.insertAdjacentHTML("beforeend", `<tr class="k-${e.kind}"><td>${e.n}</td><td>${e.t}</td><td>${e.proc}</td><td><span class="mpill ${e.mode === "kernel" ? "k" : "u"}">${e.mode}</span></td><td><span class="kind kk-${e.kind}">${KIND[e.kind] || e.kind}</span> ${esc(e.text)}</td><td class="small">${esc(e.detail)}</td></tr>`);
    }
    body.querySelectorAll("tr.last").forEach((r) => r.classList.remove("last"));
    if (body.lastElementChild) body.lastElementChild.classList.add("last");
    const wrap = $("trace").parentElement; wrap.scrollTop = wrap.scrollHeight;

    $("stepBtn").disabled = $("endBtn").disabled = m.done;
    $("timerBtn").disabled = m.done || m.cur == null;
    $("ioBtn").disabled = !m.device.busy;
    renderResults();
  }
  function fmt(v) { return typeof v === "number" ? (v >= 256 ? K.hex(v) : String(v)) : String(v); }

  function renderResults() {
    const box = $("results");
    if (!m.done) { box.classList.add("hidden"); return; }
    const c = m.count, cfg = m.cfg;
    const resRows = m.results.map((r) => `<tr><td>${r.proc}</td><td class="mono">${esc(r.call)}</td><td class="mono">${esc(r.args)}</td><td class="mono">${esc(r.ret)}${typeof r.ret === "number" && r.ret < 0 ? " (" + K.ERRNAME[r.ret] + ")" : ""}</td><td class="${/Error|fault|killed/.test(r.status) ? "bad" : "ok"}">${esc(r.status)}</td></tr>`).join("");
    const pRows = m.procs.map((p) => `<tr><td>${p.name}</td><td>${p.pid}</td><td>${esc(p.status || p.state)}</td></tr>`).join("");
    $("resultBody").innerHTML = `
      <h4>System call and fault results</h4>
      <table class="plain"><tr><th>Process</th><th>Call / instruction</th><th>Arguments</th><th>Return (RAX)</th><th>Status</th></tr>${resRows}</table>
      <h4>Final process status</h4>
      <table class="plain"><tr><th>Process</th><th>PID</th><th>Status</th></tr>${pRows}</table>
      <h4>Mode switch versus context switch</h4>
      <table class="plain">
        <tr><th></th><th>Mode switch</th><th>Context switch</th></tr>
        <tr><td>How many in this run</td><td><b>${c.mode}</b></td><td><b>${c.ctx}</b></td></tr>
        <tr><td>Cost of one (time units)</td><td>${cfg.modeCost}</td><td>${cfg.ctxCost}</td></tr>
        <tr><td>Total cost</td><td>${c.mode * cfg.modeCost}</td><td>${c.ctx * cfg.ctxCost}</td></tr>
        <tr><td>What changed</td><td>Privilege level only; same process, same address space</td><td>Running process, its registers and page table</td></tr>
      </table>
      <p>Total time ${m.time} = user ${m.tUser} + kernel ${m.tKernel} + switching overhead ${m.tOverhead}.
        ${c.mode ? `There were ${c.mode} mode switches but only ${c.ctx} context switch${c.ctx === 1 ? "" : "es"}: unless the scheduler picked another process, the kernel returned to the same process.` : ""}
        ${m.console ? `Console output: <code>${esc(m.console.replace(/\n/g, "\\n"))}</code>.` : ""}</p>`;
    box.classList.remove("hidden");
  }

  document.addEventListener("keydown", (e) => {
    if (!$("simulation").classList.contains("active") || !m) return;
    if (e.target.closest("input, select, textarea")) return;          // typing in a field
    if (e.target.closest("button") && (e.key === " " || e.key === "Enter")) return;  // let the button handle it
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const key = e.key.toLowerCase();
    if (e.key === "ArrowRight" || key === "n") { e.preventDefault(); if (!m.done) { stop(); step(); } }
    else if (e.key === " ") { e.preventDefault(); play(); }
    else if (key === "e") { if (!m.done) { stop(); m.runToEnd(); render(); } }
    else if (key === "t") { m.injectTimer(); render(); }
    else if (key === "r") { load(); }
  });

  onScenarioChange();
  load();
})();
