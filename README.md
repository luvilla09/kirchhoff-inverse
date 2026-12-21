# Kirchhoff⁻¹

[![tests](https://github.com/luvilla09/kirchhoff-inverse/actions/workflows/test.yml/badge.svg)](https://github.com/luvilla09/kirchhoff-inverse/actions/workflows/test.yml)
![dependencies: none](https://img.shields.io/badge/dependencies-none-brightgreen)
![licence: MIT](https://img.shields.io/badge/licence-MIT-blue)

**A circuit simulator that runs backwards.** Sketch the voltage you want to see on the scope. Kirchhoff⁻¹ picks the circuit, works out the resistor, inductor and capacitor values that make it produce your sketch, and snaps them to parts you can buy.

- **Live demo:** https://luvilla09.github.io/kirchhoff-inverse/
- **Demo video:** _link added after upload_
- Built solo for **Arbiter Hacks V1** (General Track) on 20 December 2026.

![A ringing waveform is sketched on the RC tab; the search tries every circuit, switches to the series RLC, walks the trace onto the sketch and snaps the parts to stock values](docs/demo.gif)

## Try it in 30 seconds

**One click:** open the live demo and press **Play the demo**. It sketches a ringing curve on the wrong circuit, picks the right one, finds the parts and rounds them to stock values, in about ten seconds.

Or by hand:

1. Draw a curve on the screen (or press **Load the example sketch**).
2. Press **Pick the circuit for me**. It fits all five built-in circuits to your sketch, switches to the simplest one that matches, and walks the yellow trace onto your white sketch.
3. Press **Snap to E12 values** to round the answer to real stock parts and see what that costs in accuracy.
4. Press **Copy SPICE netlist** and paste the design into LTspice or ngspice to check it in another simulator.

Already know the circuit? Choose its tab and press **Find the parts**. Have a circuit of your own? Type it under **Your own netlist**.

## What it does

| | |
|---|---|
| **Inverse design** | Tunes component values by gradient until the simulated output matches a hand-drawn waveform. |
| **Circuit selection** | Fits every built-in topology and keeps the one with the fewest parts among the near-best fits. |
| **Any linear circuit** | A small SPICE-like netlist language: any network of R, L, C and step sources, with `?` marking the parts to solve for. |
| **Stock parts** | Searches the neighbouring E12 values jointly for the best buildable set. |
| **Tolerance band** | Shows how far the output can move if every part is off by 5 %, computed from exact sensitivities. |
| **Frequency response** | A Bode magnitude plot of the current design, from the same circuit equations solved on complex numbers. |
| **Honest answers** | Detects when a sketch cannot pin down every part (an RC filter only depends on R·C) and names the parts that trade off. When a drawing is out of a circuit's reach it returns the closest curve and says why, for example "your sketch levels off near 5.33 V, but this circuit always comes to rest at 5.00 V". |
| **Export** | Copies the design as a SPICE netlist. |
| **Glass box** | Live MNA matrix with per-part stamps, sensitivity curves, error per solver step, and the numerical checks running in the page. |

## How it works

Ordinary circuit simulators (SPICE, LTspice, Falstad's CircuitJS) answer "what does this circuit do?". This project answers the inverse question, "which circuit does this?", with a simulator whose every arithmetic step is differentiable.

Everything is written from scratch in plain JavaScript. There is no simulation, linear-algebra, autodiff, optimisation or charting library, no framework and no build step.

**One solver, three number systems.** The circuit equations are written once against a tiny arithmetic interface. Feed them plain numbers and you get the waveform. Feed them dual numbers and you also get its exact derivatives. Feed them complex numbers and you get the frequency response.

```mermaid
flowchart LR
  N[Netlist] --> M["MNA stamps<br/>A·x = z"]
  M --> C["Companion models<br/>C → 2C/h, L → h/2L"]
  C --> LU["LU factorisation<br/>(once per run)"]
  LU --> T["Time stepping<br/>v(t) and ∂v/∂θ"]
  T --> E["Error against<br/>the sketch"]
  E --> O["Levenberg–Marquardt<br/>on ln(values)"]
  O -->|new values| M
  O --> S[E12 snap]
  O --> P[Pick topology]
  T --> B[Tolerance band]
  M -.->|complex numbers| F[Frequency response]
```

| Piece | File | What it does |
|---|---|---|
| Number algebras | `src/core/algebra.js` | Plain floats, dual numbers and complex numbers behind one interface |
| Linear algebra | `src/core/linalg.js` | LU with partial pivoting, generic over the algebra; Jacobi eigen-solver |
| Netlist model | `src/core/circuit.js` | Nodes, R, L, C, voltage sources, source waveforms |
| Simulator | `src/core/transient.js` | Modified nodal analysis, trapezoidal and backward-Euler integration |
| Inverse design | `src/core/optimize.js` | Halton sweep, Levenberg–Marquardt, Adam, E12 snapping, circuit selection, tolerance band, identifiability test |
| Frequency response | `src/core/ac.js` | AC analysis: the same stamping and LU code on complex numbers |
| Out-of-reach sketches | `src/core/diagnose.js` | Resting voltage from a DC solve, and the reason a closest fit still falls short |
| Netlist text | `src/core/netlist.js` | Parser with line-numbered errors, SPICE export |
| Ground truth | `src/core/verify.js` | Checks shared by the test suite and the page |
| Page | `src/ui/*`, `src/presets.js` | Drawable oscilloscope screen, schematic, charts, matrix inspector |

The core has no DOM code. The browser and `node --test` import the same modules.

### 1. Kirchhoff's laws as a matrix

Modified nodal analysis writes Kirchhoff's current law at every node, plus one equation per voltage source, as `A·x = z`. `x` holds the node voltages and the source currents. Each part "stamps" a few entries: a resistor between nodes *i* and *j* adds `+1/R` to `A[i][i]` and `A[j][j]` and `−1/R` to `A[i][j]` and `A[j][i]`. The page shows the live matrix, and pointing at a part highlights its stamp.

### 2. Stepping through time

Capacitors and inductors relate voltage to a rate of change, so each time step replaces them by a *companion model*: a conductance in parallel with a current source that carries the history.

| Rule | Capacitor | Inductor | Order |
|---|---|---|---|
| Backward Euler | `G = C/h` | `G = h/L` | 1 |
| Trapezoidal (default) | `G = 2C/h` | `G = h/2L` | 2 |

With a fixed step `h` the matrix never changes, so it is LU-factorised **once** and each of the 1,200 steps is a single forward/back substitution. After every jump of the source, one micro-step of backward Euler (`h × 10⁻⁶`) establishes the consistent post-jump capacitor currents and inductor voltages that the trapezoidal rule needs.

### 3. Exact derivatives with dual numbers

A dual number is `a + b·ε` with `ε² = 0`. Arithmetic on duals applies the product and quotient rules automatically, so `b` is always the exact derivative of `a`. Here `b` is a small vector: one slot per free component.

The simulator never touches a raw `+` or `*`. It calls `alg.add`, `alg.mul`, `alg.div` on whichever algebra it is given. Run with `Real`, it is a fast float simulator. Run with `dualAlgebra(k)`, the **same code** (assembly, LU, every time step) returns the output and its derivative with respect to every free part at every instant: the full Jacobian in one pass.

Forward mode is the right choice here. There are 1 to 8 parameters and about 1,200 time steps, so forward mode costs a few times one simulation and needs no memory of the past. Reverse mode would have to record every step on a tape. Finite differences would need one extra simulation per parameter and only give approximate slopes.

### 4. Fitting the sketch

- Values are optimised as `u = ln(value)`. They stay positive, and a step means "multiply by a factor", which suits parts that span six decades.
- A **Halton sweep** of 300 candidates (plain floats) finds good starting points, because ringing waveforms have many local minima.
- **Levenberg–Marquardt** refines the best three starts and the user's current values. It solves `(JᵀJ + λ·diag(JᵀJ))·δ = −Jᵀr` with the exact Jacobian from step 3, and typically converges in about ten steps or fewer. Adam is included for comparison and runs 250.
- **Circuit selection** runs that pipeline on every built-in topology. Among the circuits whose error is within 15 % of the best (plus a small margin), the one with the fewest parts wins, so a plain exponential gets an RC filter and not a four-part ladder that happens to fit equally well.
- **E12 snapping** simulates every combination of the two nearest stock values for each free part and keeps the best, because rounding parts independently can push errors in the same direction.
- **Tolerance band.** One dual-number run with every part as a variable gives `S_j(t) = ∂v/∂ln(value_j)`. If each part may be off by a factor `1 ± tol`, the output moves by at most `Σ|S_j(t)|·ln(1 + tol)` to first order. A test compares this with brute-force simulation of every corner.
- **Identifiability.** If a sketch cannot pin down every free part, the smallest eigenvalue of the scaled `JᵀJ` is zero. The page detects this and says which parts trade off against each other.

### 5. Frequency response

For a sine wave at angular frequency `ω`, a capacitor is the admittance `jωC` and an inductor `1/(jωL)`. Kirchhoff's laws keep the form `A·x = z`, now with complex entries. `ac.js` passes a `Complex` algebra to the stamping routine and LU solver the time-domain simulator already uses, so the Bode plot costs about forty lines. Tests check it against textbook values: 3.01 dB down and 45° of lag at an RC filter's cutoff, a gain of Q at resonance, 20 dB per decade of roll-off, and agreement between the DC gain and where the step response settles.

### Your own netlist

```
* Third-order low-pass filter.
V1 in 0 step 5
Rs in a 50
L1 a b 10m ?
C1 b 0 1u
L2 b out 4.7m ?
Rl out 0 50 ?
.probe out
```

One part per line: name, two nodes, value. `?` after a value lets the solver choose it. Node `0` is ground. Mistakes come back with the line number and a fix ("Line 3: "Q7" is not a part I know. Part names start with R, L, C or V."), and a circuit with no unique solution is rejected before it reaches the simulator.

## Verification

`node --test` runs 53 tests, and GitHub Actions runs them on every push. Twelve of them are ground-truth checks (closed-form responses, finite differences, residuals); the page runs the same twelve in your browser under **Numerical checks**.

| Check | Measured | Limit |
|---|---|---|
| RC step response against `V(1 − e^(−t/RC))` | 0.012 mV | 0.10 mV |
| Underdamped RLC against the closed-form response | 3.0 mV (0.06 % of the step) | 5.0 mV |
| Two-stage RC ladder against its two-pole solution | 0.030 mV | 0.10 mV |
| Source jump mid-run (charge, then discharge) | 0.017 mV | 0.10 mV |
| Backward Euler observed order of accuracy | 0.96 | 1 ± 0.15 |
| Trapezoidal observed order of accuracy | 2.00 | 2 ± 0.15 |
| Dual-number gradient against central finite differences | 2.5 × 10⁻⁹ relative | 10⁻⁶ |
| `∂v/∂ln R` against `−V(t/τ)e^(−t/τ)` | 0.026 mV | 0.10 mV |
| Hidden R and L recovered from the waveform alone | 4.9 × 10⁻¹⁵ relative | 10⁻⁶ |
| Levenberg–Marquardt error never increases | holds | |
| Frequency response at RC cutoff and RLC resonance | 2.2 × 10⁻¹⁶ relative | 10⁻¹² |
| LU residual on a 6×6 system | 2.7 × 10⁻¹⁵ | 10⁻¹² |

The other tests cover:

- **Circuit selection:** given only the waveform of an RLC, RC, band-pass or divider circuit, the search picks that circuit.
- **Custom netlists:** a third-order filter typed as text is tuned back to hidden values from its waveform alone; the netlist form of a preset simulates bit-for-bit like the preset; eight kinds of mistake are reported with a usable message.
- **Tolerance band** against brute-force corner simulation.
- **Frequency response:** complex arithmetic, gain and phase at cutoff, roll-off slope, band-pass peak, and time-domain against frequency-domain agreement.
- **Out-of-reach sketches:** the resting voltage against a long simulation, and a sketch that levels off above the input is fitted to a local optimum and reported with the right reason.
- **Search in slices:** the pausing search returns exactly the values, error and step count of the one-shot search.
- Dual-number arithmetic, LU on duals, singular-matrix reporting, MNA stamps, DC behaviour, unit parsing and formatting, the E12 series, fitting a partial noisy sketch, E12 snapping, identifiability, SPICE export.

## Run it locally

```bash
git clone https://github.com/luvilla09/kirchhoff-inverse.git
cd kirchhoff-inverse
python3 -m http.server 8080   # then open http://localhost:8080
node --test                   # Node 20 or newer, no install step
```

A local server is needed because browsers do not load ES modules from `file://`. There are no dependencies to install.

## Limitations

- **Linear parts only**: resistors, capacitors, inductors and step voltage sources. No diodes, transistors or op-amps yet.
- **Circuit selection is a search over five built-in topologies.** It does not invent a new one. A custom netlist is tuned, not restructured.
- **Custom netlists have no drawn schematic.** The built-in circuits do.
- **Fixed time step.** Accuracy is second order in `h`; very stiff value combinations inside one screen are resolved only as well as 1,200 steps allow.
- **Not every drawing is a possible waveform.** A circuit of R, L and C fed a 5 V step cannot hover at 5.5 V, or ring at two unrelated speeds. The yellow trace is then the closest curve the circuit can make, the shaded area is what is left over, and the status line says which part of the drawing is out of reach. It never copies a sketch exactly unless a real circuit can.
- **The tolerance band is first order** and worst case. It is a guide, not a Monte Carlo yield figure.
- **E12 is coarse** (values about 20 % apart). When a fixed part leaves the search little room, snapping can cost a lot of accuracy, and the page reports the before and after error.
- The **example sketches** are synthetic: the response of a hidden set of values plus a small wobble that imitates a hand. Freehand sketches go through exactly the same code.
- Tested by automated runs in Chrome, Firefox and WebKit (Safari's engine) on desktop, at laptop window sizes down to 1280×665, and at phone widths down to 320 px in Chrome. Not tested on a physical phone or tablet, or with a screen reader.
- **The search shares the page's thread.** It runs in short slices and hands control back between them, so the page keeps painting and listening; the longest pause measured on a slow two-core machine was about 0.2 s while comparing five circuits. A Web Worker would remove the pauses entirely. Adam, the comparison method, still runs as one slice.

## Prior art and what is new here

- Falstad's **CircuitJS**, **LTspice** and **ngspice** simulate forwards: values in, waveform out.
- Teaching simulators such as **microspice** already expose MNA stamps, so the matrix inspector here is not new.
- Differentiable circuit simulation exists as research tooling in Python (for example **Circulax** on JAX, and a PyTorch framework described in arXiv:2503.18479).

As far as I could find, a zero-install browser tool that picks and tunes an analog circuit by gradient from a hand-drawn waveform, with a from-scratch differentiable simulator, does not exist yet. This was a quick search, not an exhaustive one.

## How AI was used

This project was built with Claude (Anthropic's AI assistant) in a single session on 20 December 2026. Claude proposed the idea, wrote the code, tests and documentation, ran the automated tests and browser checks, and recorded the captioned demo. I chose the track, directed the work, tested the app by hand, reported what looked wrong or unfinished, asked for the audits and the redesign, and decided what to fix. Nothing was reused from earlier projects.

## What I would do next

- Diodes and transistors through Newton–Raphson iteration with nonlinear companion models.
- Targets in the frequency domain: draw the Bode plot you want, get the filter. The frequency response is already computed; fitting it needs dual-complex numbers.
- Monte Carlo yield on top of the first-order tolerance band.
- A drawn schematic for custom netlists, and topology search beyond the built-in five.

## Licence

Code: MIT, see [LICENSE](LICENSE). Fonts: Syne, IBM Plex Sans and JetBrains Mono, each under the SIL Open Font License 1.1; see the `OFL-*.txt` files in `assets/fonts/`.
