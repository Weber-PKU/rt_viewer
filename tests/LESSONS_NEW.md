# New lessons from the viewer, version 2

For worker B to merge. Each entry says what, on what evidence, and what to do.

## A linear user antenna can miss most of a single path; two crossed elements miss none

- **Evidence.** The share a user element takes of a path is the squared cosine of the angle between its field direction and the arriving field. `tests/test_polar.py` checks this against the engine's path powers for four sets of patterns, polarisations and orientations (up to 60 paths each, equal within 0.01 dB). On `static_32`, link 696, the strongest reflection arrives upright and linear, and the two ±45° elements of the user take 46 % and 54 % of it. One orientation of one element can take nothing.
- **Do.** Give the user a crossed pair unless a single port is what you study. For a single element, compare several orientations before you read anything into the power of one link.

## Without an NVIDIA GPU on Windows, Dr.Jit now and then ends the process

- **Evidence.** drjit 1.5.0 with mitsuba 3.9.1 on the LLVM backend stops with "jit_llvm_compile(): could not resolve symbol: Failed to materialize symbols". Fresh processes, six at a time: 10 of 30 with LLVM 19.1.7, 1 of 12 with 17.0.6, 2 of 12 with 21.1.8. A kernel cache of its own for each process does not help (4 of 12, against 5 of 12 with a shared one). On CUDA it was not seen.
- **Do.** Run it again. The result of a run that completes is right (the viewer's synthesis equals the engine's within 4e-8 on this backend). For anything long, use a GPU.

## Frame rates measured in a hidden browser tab say nothing

- **Evidence.** An empty animation loop got 2 frames per second in a tab that was not on screen, while the same page reached 200 in a window of its own on the same card.
- **Do.** Measure a page that draws in a visible window, and time single frames as well (docs/DEVELOPMENT.md, "The realistic view").
