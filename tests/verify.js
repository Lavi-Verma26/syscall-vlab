// Checks every preset scenario against hand-traced expected results.
// Run with:  node tests/verify.js
const K = require("../js/kernel.js");

const expected = {
  getpid:   { mode: 3,  ctx: 0, syscalls: 2, timer: 0, io: 0, faults: 0, rets: [101], console: "" },
  write:    { mode: 3,  ctx: 0, syscalls: 2, timer: 0, io: 0, faults: 0, rets: [6], console: "Hello\n" },
  badargs:  { mode: 7,  ctx: 0, syscalls: 4, timer: 0, io: 0, faults: 0, rets: [-9, -14, -38], console: "" },
  blocking: { mode: 9,  ctx: 2, syscalls: 4, timer: 0, io: 1, faults: 0, rets: [3, 3], console: "abc" },
  timer:    { mode: 11, ctx: 5, syscalls: 2, timer: 4, io: 0, faults: 0, rets: [], console: "" },
  illegal:  { mode: 3,  ctx: 1, syscalls: 1, timer: 0, io: 0, faults: 1, rets: [], console: "" },
};

let fails = 0;
for (const [key, exp] of Object.entries(expected)) {
  const s = K.SCENARIOS[key];
  const m = K.createMachine(s, s.config).runToEnd();
  const rets = m.results.filter((r) => typeof r.ret === "number").map((r) => r.ret);
  const got = { mode: m.count.mode, ctx: m.count.ctx, syscalls: m.count.syscalls, timer: m.count.timer, io: m.count.io, faults: m.count.faults, rets, console: m.console };
  const ok = m.done && JSON.stringify(got) === JSON.stringify(exp);
  if (!ok) fails++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${key.padEnd(9)} mode=${got.mode} ctx=${got.ctx} syscalls=${got.syscalls} timer=${got.timer} io=${got.io} faults=${got.faults} returns=[${rets}]`);
  if (!ok) console.log("      expected", JSON.stringify(exp), "\n      got     ", JSON.stringify(got));
}

// Extra checks: privileged instructions always fault in user mode; every context switch
// lies between a user->kernel and a kernel->user mode switch.
for (const op of K.PRIVILEGED) {
  const m = K.createMachine({ procs: [{ name: "P1", prog: [K.I.op(op)] }] }, {}).runToEnd();
  const ok = m.count.faults === 1 && m.procs[0].status === "killed by SIGSEGV";
  if (!ok) fails++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${op.padEnd(9)} in user mode -> #GP, process killed`);
}
for (const key of Object.keys(expected)) {
  const s = K.SCENARIOS[key];
  const m = K.createMachine(s, s.config).runToEnd();
  let mode = "user", bad = false;
  for (const e of m.trace) { if (e.kind === "ctx" && mode !== "kernel") bad = true; mode = e.mode; }
  if (bad) { fails++; console.log(`FAIL  ${key}: context switch outside kernel mode`); }
}
// Two processes reading the keyboard at the same time: the second read is queued, both complete.
{
  const I = K.I;
  const rd = (buf, len) => [I.mov("RAX", 0), I.mov("RDI", 0), I.mov("RSI", buf), I.mov("RDX", len), I.sys()];
  const m = K.createMachine({ procs: [{ name: "P1", prog: rd(0x1300, 3) }, { name: "P2", prog: rd(0x1400, 2) }] }, { ioLatency: 40 }).runToEnd();
  const reads = m.results.filter((r) => r.call === "read").map((r) => r.proc + "=" + r.ret).join(",");
  const ok = m.done && reads === "P1=3,P2=2" && m.count.io === 2;
  if (!ok) fails++;
  console.log(`${ok ? "PASS" : "FAIL"}  two readers queued: ${reads}, I/O interrupts=${m.count.io}`);
}
// Boundary arguments: len > 4096 -> EINVAL, buffer crossing 0x2000 -> EFAULT, len 0 -> 0
{
  const I = K.I;
  const wr = (buf, len) => [I.mov("RAX", 1), I.mov("RDI", 1), I.mov("RSI", buf), I.mov("RDX", len), I.sys()];
  const m = K.createMachine({ procs: [{ name: "P1", mem: { 0x1200: "Hello\n" }, prog: [...wr(0x1200, 5000), ...wr(0x1FFE, 6), ...wr(0x1200, 0)] }] }, {}).runToEnd();
  const rets = m.results.filter((r) => r.call === "write").map((r) => r.ret).join(",");
  const ok = rets === "-22,-14,0";
  if (!ok) fails++;
  console.log(`${ok ? "PASS" : "FAIL"}  boundary arguments: returns ${rets} (expected -22,-14,0)`);
}
console.log(fails ? `${fails} check(s) failed.` : "All checks passed.");
process.exit(fails ? 1 : 0);
