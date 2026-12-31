# System Calls and Mode Switching — Virtual Lab

EEM727 Operating Systems · Additional Assignment · **Problem 11**

Team: Lavi Verma (S. No. 21, 2301381) and Daya Kumari (S. No. 17, 2301368)

Live demo: https://syscall-vlab.vercel.app/

Source code: https://github.com/Lavi-Verma26/syscall-vlab

An interactive lab that simulates a small CPU and kernel. It shows user and kernel
mode, ordinary and privileged instructions, system calls with argument validation and
return values or error codes, timer and I/O interrupts, an illegal privileged
instruction, and the difference between a mode switch and a process context switch.

## Run locally

No installation or build step is needed.

1. Unzip the project.
2. Open `index.html` in any modern browser (Chrome, Edge, Firefox, Safari).

## Run the tests

Requires Node.js (any recent version).

    node tests/verify.js

It runs all six preset scenarios and compares the number of mode switches, context
switches, system calls, interrupts and faults, and the return values, with the
hand-traced values. It also checks that every privileged instruction faults in user mode.

## Deploy to Vercel

1. Create a new public repository on GitHub (do not add a README there).
2. Open **this folder** (the one that contains `index.html`) in VS Code and run:

        git init
        git add .
        git commit -m "System calls VLab"
        git branch -M main
        git remote add origin https://github.com/<your-username>/<repo-name>.git
        git push -u origin main

3. On vercel.com/new, click **Import** next to the repository, set Framework Preset to
   **Other**, leave everything else as it is, and click **Deploy**.

## Project structure

    index.html          Page in the Virtual Labs format: Aim, Theory, Objective, Pretest,
                        Procedure, Simulation, Posttest, References, Feedback
    css/style.css       Page layout and Virtual Labs style
    css/sim.css         CPU, program, kernel, counter and trace panels
    js/kernel.js        Simulated CPU and kernel, and the six preset scenarios
    js/app.js           Scenario selection, program builder, stepping controls, rendering
    js/quiz.js          Pretest and posttest (5 questions each) with explanations
    tests/verify.js     Automatic checks against hand-traced results
    docs/               Report and hand-traced test cases

## Using the simulation

1. Choose a scenario, or "Custom program" to build programs for P1 and P2.
2. Set the timer quantum (0 = off), I/O latency and switching costs, then click **Load**.
3. Use **Next step**, **Play** or **Run to end**. **Timer interrupt** raises a timer
   interrupt at any time; **Complete I/O now** finishes a waiting keyboard read.
4. Read the event trace, the counters, and the results table at the end.

## Scenarios

1. getpid() – a simple system call
2. write() – argument validation and output
3. Invalid arguments – EBADF, EFAULT, ENOSYS
4. Blocking read() and an I/O interrupt
5. Timer interrupts and context switching
6. Illegal privileged instruction
7. Custom program
