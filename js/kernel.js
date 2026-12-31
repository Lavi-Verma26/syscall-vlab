/*
 * kernel.js — a small simulated CPU and kernel for the
 * "System Calls and Mode Switching" virtual lab.
 *
 * Model
 *  - One CPU with a mode bit: 1 = user mode (ring 3), 0 = kernel mode (ring 0).
 *  - Each process has its own PC, registers (RAX, RBX, RDI, RSI, RDX) and a small
 *    data memory. Valid user addresses are 0x1000 to 0x1FFF.
 *  - System calls follow the Linux x86-64 convention: number in RAX,
 *    arguments in RDI, RSI, RDX, return value in RAX (negative = -errno).
 *      0 read(fd, buf, len)   1 write(fd, buf, len)   39 getpid()   60 exit(code)
 *  - Privileged instructions (CLI, STI, HLT, IN, OUT, MOV CR3) are allowed only in
 *    kernel mode. In user mode they raise a General Protection fault.
 *  - Interrupts (timer, I/O) are taken only between user instructions or while the
 *    CPU is idle; kernel handlers run with interrupts disabled.
 *
 * Every step() performs ONE event and appends it to the trace, so the UI can
 * show the run one event at a time.
 */
(function (root) {
  "use strict";

  const USER_LO = 0x1000, USER_HI = 0x2000;     // valid user range [lo, hi)
  const MAX_LEN = 4096;
  const ERR = { EBADF: -9, EFAULT: -14, EINVAL: -22, ENOSYS: -38 };
  const ERRNAME = { "-9": "EBADF", "-14": "EFAULT", "-22": "EINVAL", "-38": "ENOSYS" };
  const SYSCALLS = { 0: "read", 1: "write", 39: "getpid", 60: "exit" };
  const PRIVILEGED = ["CLI", "STI", "HLT", "IN", "OUT", "MOV_CR3"];
  const REGS = ["RAX", "RBX", "RDI", "RSI", "RDX"];
  const KEYBOARD_INPUT = "abc\n";

  const hex = (v) => "0x" + (v >>> 0).toString(16).toUpperCase();
  const pcAddr = (pc) => hex(0x400000 + pc * 4);

  function instrText(ins) {
    switch (ins.op) {
      case "MOV": return `MOV ${ins.r}, ${ins.v >= 256 ? hex(ins.v) : ins.v}`;
      case "ADD": return `ADD ${ins.r}, ${ins.v}`;
      case "SUB": return `SUB ${ins.r}, ${ins.v}`;
      case "SYSCALL": return "SYSCALL";
      case "OUT": return `OUT ${hex(ins.port || 0x60)}, AL`;
      case "IN": return `IN AL, ${hex(ins.port || 0x60)}`;
      case "MOV_CR3": return "MOV CR3, RAX";
      default: return ins.op;
    }
  }
  function instrClass(ins) {
    if (PRIVILEGED.includes(ins.op)) return "privileged";
    if (ins.op === "SYSCALL") return "syscall";
    return "ordinary";
  }

  function createMachine(scenario, config = {}) {
    const cfg = {
      quantum: config.quantum ?? 0,           // timer interrupt every q user instructions (0 = off)
      ioLatency: config.ioLatency ?? 6,       // time units for the keyboard to deliver data
      modeCost: config.modeCost ?? 1,         // time units per mode switch
      ctxCost: config.ctxCost ?? 5,           // time units per context switch
    };
    const procs = scenario.procs.map((p, i) => ({
      pid: 101 + i, name: p.name || `P${i + 1}`,
      prog: p.prog.map((x) => ({ ...x })),
      pc: 0, regs: { RAX: 0, RBX: 0, RDI: 0, RSI: 0, RDX: 0 },
      mem: { ...(p.mem || {}) },
      state: i === 0 ? "Running" : "Ready",
      slice: 0, exit: null, status: "",
    }));

    const m = {
      cfg, procs, time: 0, mode: "user", cur: 0, done: false,
      kq: [],                    // queued kernel events (closures)
      handler: null,             // { name, steps:[...], at }
      pendingTimer: false, pendingIO: false,
      device: { busy: false, waiters: [], doneAt: 0 },
      console: "",
      trace: [], results: [], faults: [],
      count: { mode: 0, ctx: 0, syscalls: 0, timer: 0, io: 0, faults: 0 },
      tUser: 0, tKernel: 0, tOverhead: 0,
    };
    const P = (i = m.cur) => (i == null ? null : m.procs[i]);
    const procName = (i = m.cur) => (i == null ? "idle" : m.procs[i].name);

    function log(kind, text, detail = "", extra = {}) {
      m.trace.push({ n: m.trace.length + 1, t: m.time, proc: procName(), mode: m.mode, kind, text, detail, ...extra });
    }
    function setHandler(name, steps) { m.handler = { name, steps, at: -1 }; }
    function hstep(i) { if (m.handler) m.handler.at = i; }
    const k = (fn) => m.kq.push(fn);
    const kFront = (fns) => m.kq.unshift(...fns);

    /* ---------- mode switch and context switch ---------- */
    function modeToKernel(reason) {
      m.mode = "kernel"; m.count.mode++; m.time += cfg.modeCost; m.tOverhead += cfg.modeCost;
      log("mode", `Mode switch: user → kernel (${reason})`,
        `CPU saves ${procName()}'s user PC and flags on its kernel stack, sets mode bit = 0 and jumps to the handler. Same process, same address space.`);
    }
    function modeToUser(note) {
      const p = P();
      m.mode = "user"; m.count.mode++; m.time += cfg.modeCost; m.tOverhead += cfg.modeCost;
      log("mode", `Mode switch: kernel → user (return to ${p.name})`,
        `${note ? note + " " : ""}CPU restores PC = ${pcAddr(p.pc)} and flags, sets mode bit = 1.`);
      m.handler = null;
    }
    function contextSwitch(to, why) {
      const from = m.cur;
      const fromName = procName(from);
      m.count.ctx++; m.time += cfg.ctxCost; m.tOverhead += cfg.ctxCost;
      m.cur = to;
      const tp = P(to);
      tp.state = "Running"; tp.slice = 0;
      log("ctx", `Context switch: ${fromName} → ${tp.name}`,
        `${why} Save PC and registers of ${fromName} into its PCB; load PC = ${pcAddr(tp.pc)} and registers of ${tp.name} from its PCB; load ${tp.name}'s page table (CR3).`);
    }
    function nextReady(exclude) {
      const n = m.procs.length;
      const start = exclude == null ? 0 : exclude + 1;
      for (let j = 0; j < n; j++) {
        const i = (start + j) % n;
        if (i !== exclude && m.procs[i].state === "Ready") return i;
      }
      return null;
    }
    /* after the current process stopped running (blocked / exited / killed) */
    function schedule(reason) {
      k(() => {
        hstep(m.handler ? m.handler.steps.length - 1 : 0);
        const nx = nextReady(null);
        if (nx != null) {
          m.time += 1; m.tKernel += 1;
          log("kernel", `Scheduler: ${reason}; next ready process is ${m.procs[nx].name}`, "Kernel code (scheduler) running in kernel mode.");
          k(() => { contextSwitch(nx, "Different process will run."); });
          k(() => { modeToUser(returnNoteFor(m.cur)); });
        } else if (m.procs.some((p) => p.state === "Blocked")) {
          m.time += 1; m.tKernel += 1;
          log("kernel", `Scheduler: ${reason}; no ready process, CPU goes idle`, "The kernel idle loop runs (HLT in kernel mode) until an interrupt arrives.");
          m.cur = null; m.handler = null;
        } else {
          m.time += 1; m.tKernel += 1;
          log("halt", "All processes have terminated. Kernel halts (HLT in kernel mode).", "End of simulation.");
          m.cur = null; m.done = true; m.handler = null;
        }
      });
    }
    function returnNoteFor(i) {
      const p = m.procs[i];
      if (p.pendingReturn != null) {
        const r = p.pendingReturn; p.pendingReturn = null;
        return `${p.name} resumes after its system call with RAX = ${r}.`;
      }
      return "";
    }

    /* ---------- system call ---------- */
    function startSyscall(implicit) {
      const p = P();
      const num = implicit ? 60 : p.regs.RAX;
      const args = implicit ? { RDI: 0, RSI: 0, RDX: 0 } : { RDI: p.regs.RDI, RSI: p.regs.RSI, RDX: p.regs.RDX };
      const name = SYSCALLS[num];
      m.count.syscalls++;
      const label = name ? `${name}` : `syscall ${num}`;
      const steps = ["Trap and mode switch", "Save user registers", "Look up system call table", "Validate arguments", "Run handler", "Set return value", "Return to user mode"];
      setHandler(`System call handler: ${name ? "sys_" + name : "unknown (" + num + ")"}`, steps);
      if (!implicit) p.pc++;     // return address = instruction after SYSCALL
      log("trap", implicit ? `End of program: implicit exit(0) system call` : `SYSCALL executed with RAX = ${num} (${label})`,
        "A system call is a deliberate trap from user mode into the kernel.");
      hstep(0);
      k(() => { hstep(0); modeToKernel("system call"); });
      k(() => { hstep(1); m.time += 1; m.tKernel += 1; log("kernel", "Save user registers on the kernel stack", `RAX=${num}, RDI=${fmtArg(args.RDI)}, RSI=${fmtArg(args.RSI)}, RDX=${fmtArg(args.RDX)}`); });
      k(() => {
        hstep(2); m.time += 1; m.tKernel += 1;
        if (!name) {
          log("kernel", `System call table: entry ${num} does not exist`, "No handler for this number.");
          finishSyscall(p, num, label, args, ERR.ENOSYS);
          return;
        }
        log("kernel", `System call table[${num}] → sys_${name}`, "The kernel dispatches on the number in RAX.");
        validate(p, num, name, args);
      });
    }
    function fmtArg(v) { return v >= 256 ? hex(v) : String(v); }
    function bufOK(b, len) { return b >= USER_LO && b + len <= USER_HI && b < USER_HI; }

    function validate(p, num, name, a) {
      const checks = [];
      if (name === "write" || name === "read") {
        const fdOK = name === "write" ? (a.RDI === 1 || a.RDI === 2) : a.RDI === 0;
        checks.push({ ok: fdOK, text: `fd = ${a.RDI}: ${fdOK ? (name === "write" ? "open for writing" : "open for reading (keyboard)") : (a.RDI <= 2 ? `not open for ${name === "write" ? "writing" : "reading"}` : "no such open file")}`, err: ERR.EBADF });
        const lenOK = a.RDX >= 0 && a.RDX <= MAX_LEN;
        checks.push({ ok: lenOK, text: `len = ${a.RDX}: ${lenOK ? `within 0..${MAX_LEN}` : `larger than ${MAX_LEN}`}`, err: ERR.EINVAL });
        const bOK = bufOK(a.RSI, Math.max(a.RDX, 0));
        checks.push({ ok: bOK, text: `buffer ${hex(a.RSI)}..${hex(a.RSI + Math.max(a.RDX, 0))}: ${bOK ? "inside user space (0x1000–0x1FFF)" : "outside user space"}`, err: ERR.EFAULT });
      } else if (name === "exit") {
        checks.push({ ok: true, text: `exit code = ${a.RDI}: any value accepted`, err: 0 });
      } else {
        checks.push({ ok: true, text: "no arguments to check", err: 0 });
      }
      for (const c of checks) {
        const cc = c;
        k(() => {
          hstep(3); m.time += 1; m.tKernel += 1;
          log("kernel", `Validate: ${cc.text} ${cc.ok ? "✔" : "✘"}`, cc.ok ? "Argument accepted." : `Rejected: return ${cc.err} (${ERRNAME[cc.err]}).`);
          if (!cc.ok) { m.kq.length = 0; finishSyscall(p, num, name, a, cc.err); }
        });
      }
      k(() => runHandler(p, num, name, a));
    }

    function runHandler(p, num, name, a) {
      hstep(4); m.time += 1; m.tKernel += 1;
      if (name === "getpid") {
        log("kernel", `sys_getpid: read PID from ${p.name}'s PCB`, `PID = ${p.pid}`);
        finishSyscall(p, num, name, a, p.pid);
      } else if (name === "write") {
        const data = readMem(p, a.RSI, a.RDX);
        m.console += data;
        log("kernel", `sys_write: copy ${a.RDX} bytes from user buffer, OUT to console device`, `Output "${visible(data)}". OUT is privileged, allowed here because the CPU is in kernel mode.`);
        finishSyscall(p, num, name, a, a.RDX);
      } else if (name === "read") {
        m.handler.steps = ["Trap and mode switch", "Save user registers", "Look up system call table", "Validate arguments", "Run handler (start keyboard read)", "Block process", "Scheduler and context switch"];
        log("kernel", "sys_read: no input ready, start keyboard read (OUT to device controller)", "OUT is privileged, allowed in kernel mode. The data will arrive later with an I/O interrupt.");
        m.device.waiters.push({ idx: m.cur, buf: a.RSI, len: a.RDX, a });
        if (!m.device.busy) { m.device.busy = true; m.device.doneAt = m.time + cfg.ioLatency; }
        else log("kernel", `Keyboard is busy with an earlier request; ${p.name}'s read is queued`, `${m.device.waiters.length} requests now waiting for the keyboard.`);
        k(() => {
          hstep(5); m.time += 1; m.tKernel += 1;
          p.state = "Blocked";
          log("kernel", `${p.name}: Running → Blocked (waiting for keyboard)`, "The system call cannot finish yet, so the process sleeps.");
        });
        schedule(`${p.name} is blocked`);
      } else if (name === "exit") {
        m.handler.steps = ["Trap and mode switch", "Save user registers", "Look up system call table", "Validate arguments", "Terminate process", "Scheduler decision"];
        p.state = "Terminated"; p.exit = a.RDI; p.status = `exited with code ${a.RDI}`;
        log("kernel", `sys_exit: ${p.name} Running → Terminated (status ${a.RDI})`, "Kernel frees the process's resources. sys_exit does not return.");
        m.results.push({ pid: p.pid, proc: p.name, call: "exit", args: `code=${a.RDI}`, ret: "does not return", status: "Process terminated" });
        schedule(`${p.name} has exited`);
      }
    }

    function finishSyscall(p, num, name, a, ret) {
      k(() => {
        hstep(5); m.time += 1; m.tKernel += 1;
        p.regs.RAX = ret;
        log("kernel", `Set return value: RAX ← ${ret}${ret < 0 ? " (-" + ERRNAME[ret] + ")" : ""}`, ret < 0 ? "Negative value = error code." : "Non-negative value = success.");
        m.results.push({ pid: p.pid, proc: p.name, call: name || `syscall ${num}`, args: argText(name, a), ret, status: ret < 0 ? `Error ${ERRNAME[ret]}` : "Success" });
      });
      k(() => { hstep(6); modeToUser(`SYSRET to ${p.name}.`); });
    }
    function argText(name, a) {
      if (name === "write" || name === "read") return `fd=${a.RDI}, buf=${hex(a.RSI)}, len=${a.RDX}`;
      if (name === "exit") return `code=${a.RDI}`;
      if (name === "getpid") return "–";
      return `RDI=${fmtArg(a.RDI)}, RSI=${fmtArg(a.RSI)}, RDX=${fmtArg(a.RDX)}`;
    }
    function readMem(p, addr, len) {
      const s = p.mem[addr];
      if (s == null) return "\0".repeat(Math.max(0, len)).replace(/\0/g, "·");
      return s.slice(0, len).padEnd(len, "·");
    }
    function visible(s) { return s.replace(/\n/g, "\\n"); }

    /* ---------- interrupts ---------- */
    function timerInterrupt() {
      m.pendingTimer = false; m.count.timer++;
      const p = P();
      setHandler("Timer interrupt handler (IRQ 0)", ["Interrupt and mode switch", "Save registers", "Acknowledge timer", "Check time slice", "Scheduler decision", "Return to user mode"]);
      log("interrupt", `Timer interrupt (IRQ 0) while ${p.name} is running`, "Hardware interrupt: the current instruction finishes, then the CPU enters the kernel.");
      hstep(0);
      k(() => { hstep(0); modeToKernel("timer interrupt"); });
      k(() => { hstep(1); m.time += 1; m.tKernel += 1; log("kernel", `Save ${p.name}'s registers on the kernel stack`, ""); });
      k(() => { hstep(2); m.time += 1; m.tKernel += 1; log("kernel", "Acknowledge timer: OUT to interrupt controller", "Privileged instruction, allowed in kernel mode."); });
      k(() => {
        hstep(3); m.time += 1; m.tKernel += 1;
        const nx = nextReady(m.cur);
        if (nx != null) {
          log("kernel", `Time slice of ${p.name} used up; ${m.procs[nx].name} is ready`, "The scheduler preempts the running process.");
          k(() => { hstep(4); m.time += 1; m.tKernel += 1; p.state = "Ready"; log("kernel", `${p.name}: Running → Ready`, "Goes to the back of the ready queue."); });
          k(() => { hstep(4); contextSwitch(nx, "Timer preemption."); });
          k(() => { hstep(5); modeToUser(returnNoteFor(m.cur)); });
        } else {
          log("kernel", `No other ready process; ${p.name} continues`, "No context switch is needed.");
          p.slice = 0;
          k(() => { hstep(5); modeToUser("IRET to the same process."); });
        }
      });
    }
    function ioInterrupt() {
      m.pendingIO = false; m.count.io++;
      const d = m.device.waiters[0]; const w = m.procs[d.idx];
      const fromIdle = m.cur == null;
      setHandler("Keyboard interrupt handler (IRQ 1)", ["Interrupt and mode switch", "Read data from device", "Copy data to waiting process", "Wake waiting process", fromIdle ? "Scheduler decision" : "Return to interrupted process"]);
      log("interrupt", `I/O interrupt (IRQ 1): keyboard data ready${fromIdle ? " (CPU was idle)" : ` while ${procName()} is running`}`, "The device controller signals that the transfer is complete.");
      hstep(0);
      if (!fromIdle) k(() => { hstep(0); modeToKernel("I/O interrupt"); });
      const data = KEYBOARD_INPUT.slice(0, d.len);
      k(() => { hstep(1); m.time += 1; m.tKernel += 1; log("kernel", `IN from keyboard data register: "${visible(data)}"`, "IN is privileged, allowed in kernel mode."); });
      k(() => {
        hstep(2); m.time += 1; m.tKernel += 1;
        w.mem[d.buf] = data; w.regs.RAX = data.length; w.pendingReturn = data.length;
        log("kernel", `Copy ${data.length} bytes to ${w.name}'s buffer ${hex(d.buf)}; ${w.name}'s RAX ← ${data.length}`, "This completes the earlier read() system call.");
        m.results.push({ pid: w.pid, proc: w.name, call: "read", args: argText("read", d.a), ret: data.length, status: "Success (after I/O interrupt)" });
      });
      k(() => {
        hstep(3); m.time += 1; m.tKernel += 1;
        w.state = "Ready";
        m.device.waiters.shift();
        if (m.device.waiters.length) { m.device.doneAt = m.time + cfg.ioLatency; }
        else { m.device.busy = false; }
        log("kernel", `${w.name}: Blocked → Ready`, m.device.waiters.length ? `Placed on the ready queue. The keyboard now starts the next queued read (for ${m.procs[m.device.waiters[0].idx].name}).` : "Placed on the ready queue.");
      });
      if (fromIdle) {
        k(() => { hstep(4); m.time += 1; m.tKernel += 1; log("kernel", `Scheduler: ${w.name} is the only ready process`, ""); });
        k(() => { hstep(4); contextSwitch(m.procs.indexOf(w), "Leaving the idle loop."); });
        k(() => { hstep(4); modeToUser(returnNoteFor(m.cur)); });
      } else {
        k(() => { hstep(4); modeToUser(`IRET to ${procName()} (the interrupted process; no context switch).`); });
      }
    }

    /* ---------- privileged instruction fault ---------- */
    function privFault(ins) {
      const p = P();
      m.count.faults++;
      setHandler("General protection fault handler (vector 13)", ["Fault and mode switch", "Identify cause", "Terminate process", "Scheduler decision"]);
      log("fault", `${instrText(ins)} attempted in user mode: privileged instruction ✘`, "The CPU does not execute it and raises a General Protection fault (#GP).");
      hstep(0);
      k(() => { hstep(0); modeToKernel("#GP exception"); });
      k(() => { hstep(1); m.time += 1; m.tKernel += 1; log("kernel", `Fault handler: ${p.name} tried a privileged instruction at PC ${pcAddr(p.pc)}`, "A user program is not allowed to do this."); });
      k(() => {
        hstep(2); m.time += 1; m.tKernel += 1;
        p.state = "Terminated"; p.status = "killed by SIGSEGV"; p.exit = "SIGSEGV";
        log("kernel", `Send SIGSEGV: ${p.name} Running → Terminated`, "Default action of the signal is to kill the process.");
        m.faults.push({ proc: p.name, instr: instrText(ins), pc: pcAddr(p.pc), result: "Killed by SIGSEGV" });
        m.results.push({ pid: p.pid, proc: p.name, call: instrText(ins), args: "–", ret: "fault", status: "#GP → killed by SIGSEGV" });
      });
      schedule(`${p.name} was terminated`);
    }

    /* ---------- one user instruction ---------- */
    function execUser() {
      const p = P();
      if (p.pc >= p.prog.length) { startSyscall(true); return; }
      const ins = p.prog[p.pc];
      if (PRIVILEGED.includes(ins.op)) { privFault(ins); return; }
      if (ins.op === "SYSCALL") { startSyscall(false); return; }
      const before = p.regs[ins.r];
      if (ins.op === "MOV") p.regs[ins.r] = ins.v;
      if (ins.op === "ADD") p.regs[ins.r] += ins.v;
      if (ins.op === "SUB") p.regs[ins.r] -= ins.v;
      const at = pcAddr(p.pc);
      p.pc++; m.time += 1; m.tUser += 1; p.slice++;
      log("user", `${instrText(ins)} (ordinary instruction)`, `At ${at}: ${ins.r} ${fmtArg(before)} → ${fmtArg(p.regs[ins.r])}. Runs directly in user mode.`);
      if (cfg.quantum > 0 && p.slice >= cfg.quantum) m.pendingTimer = true;
    }

    /* ---------- public step ---------- */
    function step() {
      if (m.done) return false;
      if (m.kq.length) { const fn = m.kq.shift(); fn(); return true; }
      if (m.device.busy && m.time >= m.device.doneAt) m.pendingIO = true;
      if (m.cur == null) {
        if (m.pendingIO) { ioInterrupt(); return true; }
        if (m.device.busy) {
          const wait = m.device.doneAt - m.time;
          m.time = m.device.doneAt; m.tKernel += wait;
          log("idle", `CPU idle in kernel mode for ${wait} time units`, "No process can run; waiting for the keyboard interrupt.");
          return true;
        }
        m.done = true; return false;
      }
      if (m.pendingIO) { ioInterrupt(); return true; }
      if (m.pendingTimer) { timerInterrupt(); return true; }
      execUser();
      return true;
    }
    function injectTimer() { if (!m.done && m.cur != null) m.pendingTimer = true; }
    function completeIO() { if (m.device.busy) m.device.doneAt = m.time; }
    function runToEnd(limit = 2000) { let i = 0; while (step() && i++ < limit); return m; }

    m.step = step; m.injectTimer = injectTimer; m.completeIO = completeIO; m.runToEnd = runToEnd;
    log("start", `Start: ${procs[0].name} running in user mode`, `${procs.map((p) => `${p.name} (PID ${p.pid})`).join(", ")} loaded. Timer quantum = ${cfg.quantum || "off"}.`);
    return m;
  }

  /* ---------- preset scenarios ---------- */
  const I = {
    mov: (r, v) => ({ op: "MOV", r, v }), add: (r, v) => ({ op: "ADD", r, v }),
    sys: () => ({ op: "SYSCALL" }), op: (op, extra = {}) => ({ op, ...extra }),
  };
  const exitSeq = (code = 0) => [I.mov("RAX", 60), I.mov("RDI", code), I.sys()];
  const SCENARIOS = {
    getpid: {
      title: "1. getpid() – a simple system call",
      desc: "P1 asks the kernel for its process ID, uses the result and exits. Watch the two mode switches around the system call. There is no context switch because only one process runs.",
      config: { quantum: 0 },
      procs: [{ name: "P1", prog: [I.mov("RAX", 39), I.sys(), I.add("RBX", 1), ...exitSeq(0)] }],
    },
    write: {
      title: "2. write() – argument validation and output",
      desc: "P1 writes \"Hello\\n\" from its buffer at 0x1200 to the screen (fd 1). The kernel checks fd, length and buffer address before copying the data.",
      config: { quantum: 0 },
      procs: [{ name: "P1", mem: { 0x1200: "Hello\n" }, prog: [I.mov("RAX", 1), I.mov("RDI", 1), I.mov("RSI", 0x1200), I.mov("RDX", 6), I.sys(), ...exitSeq(0)] }],
    },
    badargs: {
      title: "3. Invalid arguments – EBADF, EFAULT, ENOSYS",
      desc: "P1 makes three bad system calls: write to fd 7 (not open), write from a kernel address 0xC0000000, and system call number 999 (does not exist). Each call fails with a negative error code and P1 continues.",
      config: { quantum: 0 },
      procs: [{ name: "P1", mem: { 0x1200: "Hello\n" }, prog: [
        I.mov("RAX", 1), I.mov("RDI", 7), I.mov("RSI", 0x1200), I.mov("RDX", 6), I.sys(),
        I.mov("RAX", 1), I.mov("RDI", 1), I.mov("RSI", 0xC0000000), I.mov("RDX", 6), I.sys(),
        I.mov("RAX", 999), I.sys(), ...exitSeq(0)] }],
    },
    blocking: {
      title: "4. Blocking read() and an I/O interrupt",
      desc: "P1 reads 3 characters from the keyboard and blocks, so the kernel switches to P2. When the keyboard interrupt arrives the handler wakes P1 but returns to P2 (mode switch only). P1 runs again after P2 exits and prints what it read.",
      config: { quantum: 0, ioLatency: 12 },
      procs: [
        { name: "P1", prog: [I.mov("RAX", 0), I.mov("RDI", 0), I.mov("RSI", 0x1300), I.mov("RDX", 3), I.sys(),
          I.mov("RAX", 1), I.mov("RDI", 1), I.mov("RSI", 0x1300), I.mov("RDX", 3), I.sys(), ...exitSeq(0)] },
        { name: "P2", prog: [I.add("RBX", 1), I.add("RBX", 1), I.add("RBX", 1), I.add("RBX", 1), I.add("RBX", 1), I.add("RBX", 1), ...exitSeq(0)] },
      ],
    },
    timer: {
      title: "5. Timer interrupts and context switching",
      desc: "P1 and P2 each run five ordinary instructions. The timer interrupts every 2 user instructions, and each time the scheduler switches to the other process.",
      config: { quantum: 2 },
      procs: [
        { name: "P1", prog: [I.add("RBX", 1), I.add("RBX", 1), I.add("RBX", 1), I.add("RBX", 1), I.add("RBX", 1)] },
        { name: "P2", prog: [I.add("RBX", 10), I.add("RBX", 10), I.add("RBX", 10), I.add("RBX", 10), I.add("RBX", 10)] },
      ],
    },
    illegal: {
      title: "6. Illegal privileged instruction",
      desc: "P1 tries to disable interrupts with CLI, which only the kernel may do. The CPU raises a General Protection fault, the kernel kills P1 and switches to P2.",
      config: { quantum: 0 },
      procs: [
        { name: "P1", prog: [I.mov("RBX", 5), I.op("CLI"), I.add("RBX", 1), ...exitSeq(0)] },
        { name: "P2", prog: [I.add("RBX", 1), I.add("RBX", 1), ...exitSeq(0)] },
      ],
    },
  };

  const api = { createMachine, SCENARIOS, instrText, instrClass, pcAddr, hex, PRIVILEGED, REGS, SYSCALLS, ERRNAME, I, exitSeq };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.Kernel = api;
})(typeof window !== "undefined" ? window : globalThis);
