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

## Python's web server turns connections away while Python is busy

- **Evidence.** `http.server` keeps five waiting connections. Two pages opened at the same moment ask for twelve files at once, and while a thread computes, nobody accepts them: `app.css` and `main.js` failed after 5 ms, and the page stayed empty. `tests/test_server.py` opens 40 connections before the server starts to accept. With the default of five they time out, with 64 all are answered.
- **Do.** Set `request_queue_size` of a server that computes to at least the number of files of a page, and bound the requests that are answered at the same time separately.

## The order of links is part of a run

- **Evidence.** The rows of `raw/<station>_pass<k>` belong to the station's links in the order of `links.json`. The first trial server wrote the rows in the order in which the links were asked for and `links.json` by id, so the paths of one user would have been shown for another. The viewer compares the position of every row with its link and refused the answer.
- **Do.** Whoever writes a run sorts the links once, before tracing. Whoever reads one compares positions before using a row.

## A picture that rests shows the last frame, and three.js may have drawn it with old data

- **Evidence.** three.js r160 uploads changed data once per frame number, looks for it before it raises the number, and draws shadow maps after that. An object that was drawn into a shadow map therefore keeps its old data for the whole next render. The realistic view draws all trees into the sun's map once, after loading and after every change of quality, and rests after the next frame: no tree in it, 60,666 of 418,000 pixels wrong, all of them right one frame later. While anything moves nobody sees it.
- **Do.** Raise `renderer.info.render.frame` by one before a render that follows changes. Check a view by comparing the picture that rests with the same frame drawn again: any difference is a fault (`tests/realistic_check.mjs`).

## A near plane that never moves loses roads from above

- **Evidence.** With the near plane at 0.3 m, 24 bits of depth resolve 3 cm at 380 m, and on the campus lanes lie 2.5 to 4.3 cm and pavement 0.1 to 5.8 cm above the ground. From the first camera, 267 m up, most of the crossing had vanished in the pavement.
- **Do.** Let the near plane grow with the height of the camera above the highest thing in the scene.

## Switching one mechanism off can make another one dearer

- **Evidence.** A wall sends a ray on as a mirror or scatters it. With specular reflection off it can only scatter, so the diffuse launch of 4 million rays found 5.1 million paths for two users instead of 0.4 million, and took 14 s instead of 0.3 s (campus, one station, second launch). The first trial of diffuse scattering alone gave no answer for three minutes.
- **Do.** Try every combination that the page offers with the real engine once, not only the usual one. Here the page takes 1 million rays for this combination, and the engine says why.

## Ending Git Bash on Windows leaves its ssh and tar at work

- **Evidence.** A script that runs `sleep 60` was ended with `taskkill /F /T` on its bash: ten seconds later the program that read its output was still waiting, because `sleep` lived on and held the pipe. Git Bash starts programs in a way that Windows does not record as parent and child. With the script in a job object, all of it is gone at once (`processtree.py`, `tests/test_runs.py`).
- **Do.** Put a script that may have to be ended into a job object before it runs its first line. On Linux a process group does the same.

## A path that a server reports is not a path that a person typed

- **Evidence.** `fetch_project.sh` turned a leading home of this computer into `~`, because the shell here has already filled in a `~` that somebody typed. The full path from `sim status` of a server on which another person has the home then pointed to the wrong place. The test on Linux with two homes found it. On Windows, where the homes never look alike, it stayed hidden. The script now takes full paths as they are (engine 32ef438).
- **Do.** Run tests of copying on Linux as well, with a home on the other side that looks like the one here.

## A figure that is computed elsewhere needs to know what it is about

- **Evidence.** The page showed "16 links, 13 min" beside one station and two users. With all but one station left out, the old page went on to say "16 links, 14 min" until the engine had answered, and then "4 links, 4 min". Nothing told the two states apart.
- **Do.** Keep with every answer what it was asked about, and show it as current only while that is still what is chosen.

## Asking whether a lock is free must not take it

- **Evidence.** An export that had just been started was now and then held by nobody. The viewer asks every 50 ms who writes a folder, and the question took the lock for a moment. With two threads asking without pause, 157 of 500 writers found a free folder taken (engine 38ec6cb), and 0 of 500 since the question no longer locks and a writer waits briefly (19e275c). `tests/test_track.py` repeats this.
- **Do.** Ask the system about a lock without taking it, and let whoever wants it try for a moment before giving up.

## Two programs that append to one file lose lines on Windows

- **Evidence.** Four stand-ins for ssh noted their calls in one file at the same moment, and one of the lines was missing.
- **Do.** Give each its own file, or one writer.

## What is cut away in a shader has to be cut in every pass

- **Evidence.** The upper floors of a house were left out by its materials. As long as the shadow map still held them, the open floor lay in their shadow, with a mean brightness of 113 instead of 164 of 255. The pass that shades corners draws all meshes with a material of its own as well. Both take the same code now, and the shadow map of what stands is drawn anew when a building is opened.
- **Do.** For each effect that draws the scene once more, ask with which material it does.
