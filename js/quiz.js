/* quiz.js — pre-test and post-test self-check quizzes (5 questions each). */
(function () {
  "use strict";

  const QUIZZES = {
    pre: [
      {
        q: "What does the mode bit of the CPU tell us?",
        options: ["Whether the cache is on", "Whether the CPU is in user mode or kernel mode", "Which process is running", "Whether an interrupt is pending"],
        answer: 1,
        why: "The mode bit is set by hardware: kernel mode allows every instruction, user mode does not allow privileged ones.",
      },
      {
        q: "Which of these is a privileged instruction?",
        options: ["ADD RBX, 1", "MOV RAX, 5", "CLI (disable interrupts)", "JMP label"],
        answer: 2,
        why: "Turning interrupts off would let a program keep the CPU forever, so only the kernel may do it.",
      },
      {
        q: "An interrupt is…",
        options: ["a bug in the program", "a signal from hardware that makes the CPU stop what it is doing and run a handler", "a function call inside the same program", "a compiler error"],
        answer: 1,
        why: "Devices and the timer raise interrupts; the CPU saves its place and runs the kernel's handler.",
      },
      {
        q: "Which part of the OS decides which process runs next?",
        options: ["The scheduler", "The compiler", "The file system", "The shell"],
        answer: 0,
        why: "The scheduler picks the next ready process; the dispatcher then does the context switch.",
      },
      {
        q: "What does a Process Control Block (PCB) store?",
        options: ["Only the program's source code", "The saved PC, registers, state and other details of a process", "The contents of the hard disk", "The list of system calls"],
        answer: 1,
        why: "The PCB holds everything needed to stop a process and resume it later.",
      },
    ],
    post: [
      {
        q: "When a user program executes SYSCALL, the CPU…",
        options: ["jumps to any address the program chooses", "switches to kernel mode and jumps to a fixed kernel entry point", "starts a new process", "turns off the timer"],
        answer: 1,
        why: "The entry point is set by the kernel, so a program cannot jump into arbitrary kernel code.",
      },
      {
        q: "A program calls write(fd = 7, buf, 6) but file descriptor 7 is not open. What is returned in RAX?",
        options: ["6", "0", "-9 (EBADF)", "-14 (EFAULT)"],
        answer: 2,
        why: "The kernel checks the file descriptor first and returns -EBADF. EFAULT is for a bad buffer address.",
      },
      {
        q: "A user program executes CLI. What happens?",
        options: ["Interrupts are disabled", "The CPU ignores it and continues", "The CPU raises a General Protection fault and the kernel terminates the program", "The program is moved to kernel mode permanently"],
        answer: 2,
        why: "Privileged instructions are refused in user mode; the fault handler kills the process (SIGSEGV on Linux).",
      },
      {
        q: "Which statement correctly compares a mode switch and a context switch?",
        options: [
          "They are the same thing",
          "A mode switch changes the privilege level of the same process; a context switch changes which process runs",
          "A context switch happens on every system call",
          "A mode switch saves all registers into a different process's PCB",
        ],
        answer: 1,
        why: "Every system call or interrupt needs a mode switch, but a context switch happens only when the scheduler picks another process.",
      },
      {
        q: "In scenario 4, the keyboard interrupt arrives while P2 is running. After the handler wakes P1, the CPU returns to…",
        options: ["P1, because its data is ready", "P2, the interrupted process, with no context switch", "the idle loop", "a new process"],
        answer: 1,
        why: "The handler only moves P1 to the ready queue; P2 continues, so there are two mode switches and no context switch.",
      },
    ],
  };

  function render(container, key) {
    const qs = QUIZZES[key];
    container.innerHTML = "";
    qs.forEach((item, i) => {
      const div = document.createElement("div");
      div.className = "q";
      div.innerHTML = `<p class="q-text"><strong>${i + 1}.</strong> ${item.q}</p>` +
        item.options.map((o, j) =>
          `<label class="opt"><input type="radio" name="${key}-${i}" value="${j}"> <span class="ol">${"abcd"[j]})</span> <span>${o}</span></label>`
        ).join("") + `<p class="feedback"></p>`;
      container.appendChild(div);
    });
    const bar = document.createElement("div");
    bar.className = "quiz-bar";
    bar.innerHTML = `<button class="primary">Submit Quiz</button> <button class="ghost">Try again</button> <span class="score"></span>`;
    container.appendChild(bar);
    const [submit, retry] = bar.querySelectorAll("button");
    const score = bar.querySelector(".score");

    submit.addEventListener("click", () => {
      let correct = 0, unanswered = 0;
      container.querySelectorAll(".q").forEach((qd, i) => {
        const picked = qd.querySelector("input:checked");
        const fb = qd.querySelector(".feedback");
        qd.classList.remove("right", "wrong");
        if (!picked) { unanswered++; fb.textContent = "Not answered."; return; }
        const ok = +picked.value === qs[i].answer;
        if (ok) correct++;
        qd.classList.add(ok ? "right" : "wrong");
        fb.innerHTML = (ok ? "✔ Correct. " : `✘ Correct answer: <strong>${"abcd"[qs[i].answer]}) ${qs[i].options[qs[i].answer]}</strong>. `) + qs[i].why;
      });
      score.textContent = `Score: ${correct} / ${qs.length}` + (unanswered ? ` (${unanswered} unanswered)` : "");
    });
    retry.addEventListener("click", () => render(container, key));
  }

  document.querySelectorAll(".quiz").forEach((c) => render(c, c.dataset.quiz));
})();
