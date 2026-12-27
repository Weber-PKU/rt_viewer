# Development

## How the channel is computed

For each path, `port_response` of the engine (`sim/data/synth.py`) says what every port of the station's antenna and of the user's makes of the traced ports. These are the per-path terms of its `synthesize`, for arrays and for lists of elements. The viewer (`engine.py`) then sums the paths on the GPU in chunks over paths and frames, because `synthesize` would hold a paths × frames × frequencies array (several GB for 100,000 diffuse paths and 100 frames). What the antennas may be is decided by the engine's `exportspec.plan`, for Explore as for an export (`antennas_of`). It computes only what the views use: the RBG centres for the metrics, the PRBs for the views (frames thinned when frames × PRBs × ports exceeds 700,000), and one pair of ports for time × frequency. A request whose outputs would exceed 1.5 GB on the GPU is refused with the reason. At the run's settings the result equals `H.npy` (see Tests).

The paths fall into four exclusive classes, so their shares add up to one. A path is *diffuse* if it has a diffuse interaction, *diffraction* if it has a diffraction and no diffuse interaction, *specular* if it has only specular reflections, and *line of sight* if it has none. Transmission through thin sheets, traced in a third pass, counts as specular.

The first pass was traced with V/H ports at both ends, so any antenna and orientation at either end applies to it. The diffuse pass was traced at the station's real orientation with the station's polarisation (±45° by default). Where its elements are and how they radiate may change, but Sionna's diffuse model depends on the incident polarisation. When an element of the station has another polarisation or orientation than was traced (`channel.mismatched` of the engine), the whole diffuse pass, recognised by its trace settings, is therefore left out of the channel. The page says so, and the panel shares then cover the first pass only. Any other failure to apply the antennas to a pass is reported as an error, never as an exclusion.

The carrier phase uses one reference delay per link, kept over all frames. *Absolute* (the default) uses zero, as `H.npy` does. *LOS delay* uses the line-of-sight distance divided by c, which removes the steep phase ramp over frequency and is the same for every run over that link.

Before a station is used, the viewer checks its pass files against the run: the carrier, the pack format (format 1 or unpacked), the port descriptions, and the row order, by comparing each row's receiver position in the pass sidecar with the link that row is assigned to. A station that fails is refused with the reason, so a misaligned producer cannot show the rays of another user.

**Path gain** is the power for a V-polarised isotropic transmitter, summed over both receive ports (`v_port` in `sim/data/metrics.py`). A diffuse pass traced with ±45° ports has no V port and cannot be mixed into one, so its two slants stand in with equal shares. One traced with H alone counts as zero.

**SNR** is that of one layer over all ports (`engine.layer_gain`): per resource-block group the largest eigenvalue of H Hᴴ in double precision, averaged over the groups. For a user with one port this is maximum-ratio transmission. The training datasets of an export combine a user's ports the same way.

## Sites with sectors

A job holds a site as one station with `sectors: 3`, and the engine makes three stations of it. The page follows both sides. In Simulation a site is one entry of the draft, and `sectorsOf` in `draft.js` gives the stations it stands for, by the engine's rule for names and directions (`test_sites.py` compares them). In a run the sectors are stations like any other, and `sites.js` puts them together by the `site` and `sector` of their records. All sectors stand at one point, where their paths begin. The scene therefore draws the panels a little before the mast, so that they do not run through each other.

## Polarisation in the page

A path was traced with V and H ports at both ends, so its 2 × 2 matrix gives the arriving field for any station antenna. `/api/link` sends the matrix and the two directions with every drawn path, and `static/js/polar.js` computes the rest in the page, which is why it follows a slider without a request. It works with complex vectors in the world frame. A port has the field f in the direction of a path, summed over its elements. The arriving field E is the sum of the traced ports with the station port's share in each, and a port of the user receives f · E, without a conjugate. `tests/test_polar.py` checks the ellipse with hand-made fields and the received power against the engine's path powers.

## The antenna designer

`static/js/antenna.js` holds what the page has to know of an antenna without asking: the elements of an array, the numbering of ports, how elements radiate, which of them do not fit the diffuse paths, and how large the antenna is. It repeats rules of the engine (`sim/data/antenna.py`), because the picture and the hints have to follow a drag. `tests/test_antennas.py` compares it with the engine for every pattern, polarisation and preset, so a change of either is noticed. Presets and what is allowed come from the engine itself.

`antennadraft.js` holds what is being designed, without drawing anything. A draft has an entry for the common antenna and one for each station with its own. All that belongs to one antenna is in its entry: the antenna as the engine made it last, the preset and its settings, the kept antenna it is, and what is typed and not made yet, either under way or refused. Three rules follow from that:

- An answer of the engine names its draft, its station and a number. It finds them also when something else is shown by then, and does nothing if the entry has gone on.
- As long as an entry has something typed that is not made, nothing is applied, and that antenna is not kept. So what is sent is always what the fields show.
- A step of undo holds everything an action can change, the orientation of the stations and the choice of *Facing* included. It does not hold what was changed elsewhere meanwhile.

*Apply* writes the draft into `S.settings`, where fields equal to the run's stay null, or into the form of Export. A draft that is not applied is laid aside when the panel closes, one for each run, view and side.

`designer.js` shows the draft. It is drawn anew after every change, and `steady` gives the focus back to the control that had it, with what was typed there. While a control is pressed or a field tells its change, drawing waits, because the click or the Tab would find other controls. `antennaview.js` draws the antenna and tells the panel about picks, moves and turns. `antennadraw.js` is shared with the scene, so an antenna looks alike in both.

**The gain.** `lobeOf` in `antenna.js` samples all directions as finely as the aperture asks and the number of elements allows. It also tries the directions into which the phases of neighbouring elements steer, and climbs to the top from the best of all. For arrays this finds the beam however narrow it is. A free list of many elements can have a beam between the samples, and the page then says *about*.

**In the scene** the lobe of a station is made once for each antenna and wavelength and kept (`lobeFor` in `antennadraw.js`). It is made in the frame of the antenna, so turning a station, changing the link and playing only place it anew. What is kept is marked, so that `clearGroup` does not free it.

**Kept antennas** are in `antennas.json` in the settings folder of the viewer (`antennas.py`; the file and its list are the work of `kept.py`, which sets of materials share). One that is a preset is kept as its settings and made anew for the carrier of the run. One of single elements keeps its places in metres. An array may leave fields out, which are then the run's. Every one is checked by the engine when it is saved and when the file is read. One that cannot be used stays in the file, is listed with the reason, and can be deleted. Each answer about them carries the whole list and a growing number, and the page (`antennashelf.js`) takes only a list newer than its own.

**Near or far.** `wave_centres` in `engine.py` finds where the nearest wave of a link begins: for a path with only mirrors or thin sheets as far away as the path is long, for one with diffraction or diffuse scattering at the nearest such point along it. The power that decides which paths count is the one between all ports.

## The realistic view

`static/js/realistic.js` and its parts are loaded when the view is first opened, and three.js r160 draws it. What costs time is done once. The shadows of everything that stands are drawn into one large map at the start, materials without a texture are merged, and all trees of one model and level of detail are one draw call. Each frame then only chooses the trees by distance and view, moves the bodies, and draws the bodies' shadows into a second, small map. That map belongs to a second light that gives no light, and every material multiplies both shadows into the sun (`realparts.js`, `dress`). Leaves are cut out of a picture by its alpha. Its smaller versions keep the share of each region that is leaf (`cutout.js`), so a sprig neither turns into a blob nor vanishes far away, and at Medium and High an edge covers as many samples of a pixel as it should. Where one level of detail takes over from the next, a tree is drawn in both, each in its share of the pixels. Bodies follow the cubic by which the world itself is stored (`motion.js`), and people walk in the vertex shader in step with the way they have covered.

The antenna of the selected user (`realantenna.js`) is drawn with the depth it would have if it were nearer to the camera by 1.5 m, or by its own size if that is more. The body that carries it then does not hide it, while walls and trees do. The factor is one for the whole antenna, because a shift computed for each vertex would let large and small faces cut through each other.

Two things keep a resting picture right. three.js r160 looks for changed data before it counts a render, so after a render that drew an object into a shadow map its next change is skipped once. `frame` therefore counts once more beforehand. The nearest drawn distance grows with the height of the camera above the highest thing, because otherwise the depth cannot tell a road from the pavement a few centimetres off it when seen from above.

Nothing is drawn while nothing moves, so the last frame is the one that stays. `tests/realistic_check.mjs` looks at exactly that one, in Chrome, on any project with a realistic view:

```
node tests/realistic_check.mjs http://localhost:8765/ --gpu --starts 3 --slow      # cold starts, files arriving late
```

To measure, open the view in a browser window of its own, because a hidden tab gets only a few frames per second, and run in its console:

```js
const v = (await import(document.querySelector('script[type=module]').src.replace('main.js', 'shape.js'))).realView();
v.setLevel('medium'); await v.measure()      // median and 95th percentile of the frame time, draw calls, triangles
```

## Looking into a building

A user inside is hidden by the building, so it is opened (`house.js`). The scene has one mesh for each material, shared by all buildings, and cutting meshes for every choice of a floor would be slow. The cut is therefore made where pixels are drawn: a material leaves out what lies above the ceiling of the chosen floor and within the boxes of the building, 1 m further than the engine's outline to take the eaves along. Everything else keeps the height of *Clip*. In a run, the engine has made the buildings that hold users objects of their own, named `…-house<k>`, and then exactly these are cut.

The floors come from the engine's boxes and storey height, and `indoors.js` holds the geometry: which walls are outer walls when boxes touch or overlap, and how far a place is from the nearest. The engine counts boxes that touch as one room. A box takes part on a floor if it has that storey, so a wall above the roof of a lower box is an outer one. `test_bench.py` compares both on every floor.

In the realistic view three more things have to know of the cut: the shadow map of what stands, which is drawn anew, the shade in corners, which has a material of its own for all meshes, and the search for a free place for the camera. The inner sides of the walls are drawn only while a building is open.

## Runs on other computers

`computers.py` asks, `runs.py` decides what is asked. The engine's command line answers in JSON (`sim start`, `pause`, `resume`, `stop`, `status`, `cards`, `doctor`), here in a process of its own and on a server over ssh. The states and the words of the page are its answers.

**No shell line holds anything from the page.** The line that ssh carries is always the same. It starts Python on the server, which reads one line of JSON and runs the program in it, `there.py`. Names and paths travel as data in that JSON. Only the engine's two scripts for copying put a host and folders into a line of their own, so `Computer.of` accepts nothing but letters, digits and a few signs there.

**A slow server holds nobody up.** What the page asks again and again is answered from the last answer (`Watch`), while a thread asks for the next one. There is never more than one question at a time to a computer, and one that fails is asked less often, up to once a minute. Answers can overtake each other, for example when somebody pauses a run during a look. The one that was asked for last counts.

**Copying is a task** with steps, in the memory of the viewer. If the viewer ends in between, the start is not made and can be made again. A project that is fetched is first copied beside its place and moved there once the doctor has checked it. Its word and the exit code of the script have to agree, because a script that breaks off prints something too. `processtree.py` ends a script together with its ssh and tar.

A run that really starts needs a graphics card, so the tests stop where the doctor refuses. Before a release, start a job of 100 ms on a server from the page, pause it, restart the viewer, resume, fetch and open it. Name folders of your own under *Folders*, so that nothing else on that server is touched.

## One camera for three views

`camera.js` holds the field of view that Rays and Realistic share, and how the keys walk. Plan is tied to the camera when it opens (`tie` in `scene3d.js`): the middle and the height of the picture become its middle and extent, and the way back applies what has changed since. `views_check.mjs` compares where points of the scene lie in each picture.

## Working with sionna-rt-weber

The two repositories meet in these places, and each is checked:

| Meeting point | Checked by |
|---|---|
| run formats, named in `sim/data/formats.py` | the viewer reads what the engine reads, one format for still and one for moving scenes, and says why it skips a run |
| the reader `sim/data/`, with which `reader.py` opens every run, and the command line `sim/cli.py` for new simulations, runs, exports and trials | `INTERFACE` in `sim/data/exportspec.py` against `NEEDS` in `reader.py` |

A project carries a copy of the reader for Python on other computers. The viewer never imports it, so no code of a project is run. The trial server, the files a running simulation writes (`progress.json`, `summary.log`), the answers of the command line and the folder `visual/` are described in the manual of the engine, [For developers](https://github.com/Weber-PKU/sionna-rt-weber/blob/weber/main/doc/source/simulation/developing.md).

A change that the other side must follow raises `INTERFACE` and `NEEDS` together.

**Releasing.** Raise `VERSION`, run the tests, name the version in this repository's README and in the two READMEs of sionna-rt-weber, tag and release, then run `deploy.sh` for each server.

## Tests

```
python -s -m pytest tests -q -p no:cacheprovider        # about ten minutes, three projects and the engine needed (below)
```

The tests read three projects, `static_32`, `pilot_8s` and `demo_8s`, from `../rt_projects` (`RTVIEWER_TEST_PROJECTS` for another folder). They are not public, because they contain our scene. Without them only `test_dsp.py` runs. The engine is the one next to the viewer, or `RTV_ENGINE`.

Without an NVIDIA GPU the tests run on the processor. On Windows, LLVM then sometimes fails to link a kernel and Dr.Jit ends the process ("could not resolve symbol"), which says nothing about the viewer. Run the file again.

| File | Checks |
|---|---|
| `test_engine.py` | the channel equals the engine's `synthesize` within 3e-6 for other panels, polarisations, orientations, speeds and grids, and equals the stored `H.npy` at the run's settings; a changed station polarisation or orientation leaves the diffuse pass out |
| `test_cases.py` | single answers: empty selections, links without paths, pruning, slant pairs, the SNR against a singular value decomposition, refused settings, runs with damaged files |
| `test_track.py`, `export_check.mjs` | tracking runs against the reader; an export equals the page's channel; stopping, continuing and restarting give the same files; an export whose viewer is gone |
| `test_steps.py` | runs solved every 0.4, 0.5 and 4 ms, curves stored with a run against its blocks, the stored SNR against the metrics, a user who leaves the scene, users who walk without bodies |
| `test_antennas.py`, `designer_check.mjs`, `designer_state_check.mjs`, `designer_race_check.mjs` | on `demo_8s`: page, export and `run.channel` give one channel for an 8-port array, a phone, subarrays, a mixed antenna with circular elements and a station of its own; the run's antennas give the numbers of v2.1.1; the page's antenna model against the engine; the far-field distances on made-up paths; own antennas; the designer in Chrome with a real mouse and real keys, what it keeps, what it does when answers come late or in another order, and that an export holds stations turned as its page says |
| `test_polar.py` | ellipses of hand-made fields, path powers computed in the page against the engine, power of every pair of ports |
| `test_bench.py` | Simulation: floors and depth against the engine's buildings, a user on a floor as a job that the engine takes, worlds with more people, what the site offers, that every field of a job is on the page or left out for a reason, the job a draft stands for, the switches of the mechanisms, times that fit, setting back, the commands of a saved job, movement in the page against the stored world, the trial client with `fake_trial.py` in place of a GPU and how it is cancelled |
| `test_runs.py` | what a page may name, the list of runs while servers are slow or away, the steps of a start and what each failure says, giving up, fetching, and who may do it, with the real engine and `fake_ssh.py` in place of a server |
| `steady_check.mjs`, run by `test_realistic.py` | nothing jumps: with real scrollbars, a panel is as wide with its bar as without, and no choice moves the cards beside it |
| `test_realistic.py` | the realistic view in Chrome on a small scene made by the test, drawn in software: after cold starts, also with late files, and at every quality the resting picture holds every tree, trunk and crown, and a road seen from high above is whole. `views_check.mjs`: Rays, Plan and Realistic show the same place, and the keys move evenly in every view. `users_check.mjs`: step 3 from the click on a building to the user on its floor, and an opened building in the plain and in the realistic scene. Skipped without Chrome |
| `test_sites.py`, `sites_check.mjs` | sites with sectors: the draft against the engine, the plan of a joined export, and in Chrome one site placed, moved, turned and removed, the filter of Explore and the table of Export; bands: the warning beside the carrier, also when answers come late, and the table of materials; antennas in the scene: the lobe with its back, made once, a user's board, and the phone in the realistic view, which its carrier does not hide and a wall does. `siterun.py` makes a run with a site out of a plain one |
| `test_materials.py` | sets of changed materials: keeping, replacing, renaming, deleting, damaged files, over HTTP. The window is in `sites_check.mjs` |
| `test_visual.py` | which projects offer the realistic view, what is served from their folder, the first guess of the quality |
| `test_server.py` | status codes, same-origin rules, the access key and what works without one, slow and too many requests, manifests, a project whose own code must not run, runs that are not read, engines that do not fit, a still export against the page |
| `test_dsp.py` | the page's beam-domain code against numpy |

## Files

| File | Content |
|---|---|
| `server.py` | HTTP server (standard library): static files, the API, the same-origin rules |
| `projects.py` | the `.rtviewer` manifest, recent projects |
| `reader.py` | finds the engine, checks that it fits, and opens runs with its reader |
| `track.py` | tracking runs: who is where in the world, decoded blocks and previews with their caches, a link at a time as engine paths, curves over time |
| `tools.py` | how the command line of the engine is called, and the site folder |
| `newrun.py` | Simulation: passes the page's job to the engine, has it make worlds and files of users, reads meshes and worlds for the map, writes the commands |
| `antennas.py` | the designer: presets of the engine, and the antennas kept under a name |
| `materials.py` | sets of changed materials kept under a name |
| `kept.py` | a list of things kept under a name, in a file of the settings folder |
| `computers.py`, `there.py` | this computer and the servers: how their engines are asked, which ones are in use, and the program that a server runs for it |
| `runs.py`, `processtree.py` | the list of runs, starting, steering and fetching; ending a script with all it started |
| `trial.py` | keeps the engine's trial server and opens its answers as runs outside every project |
| `engine.py` | run discovery and checks, station cache, per-link paths, antenna terms, channel sum, metrics, shares, spectra, drawn paths |
| `export.py` | exports: plans, trials, jobs; it starts the engine's `cli.py export` and looks after its folder |
| `VERSION`, `serve.sh`, `deploy.sh`, `start_viewer.cmd` | version, and starting it on a server or on Windows |
| `static/index.html`, `static/css/app.css` | page layout and style |
| `static/js/main.js`, `tabs.js`, `run.js`, `state.js` | the start of the page (imported by no other module), its three views, opening a run, and the state all modules share |
| `static/js/request.js` | asks the server for the current link and draws the answer everywhere |
| `static/js/links.js`, `params.js`, `cards.js`, `timeline.js`, `channelviews.js`, `overtime.js` | the parts of Explore, one file each |
| `static/js/world.js`, `reference.js`, `projectmenu.js`, `saveview.js`, `controls.js` | a tracking run in the scene, comparing, the project menu, saving images and numbers, small form controls |
| `static/js/dsp.js` | the computations of the channel views (beam domain, antenna grids), also run by the tests |
| `static/js/exportview.js`, `overview.js` | the Export view, and the window with the details and checks of a run |
| `static/js/antenna.js`, `antennadraw.js` | what an antenna is and how it radiates, and how it is drawn |
| `static/js/designer.js`, `antennadraft.js`, `antennashelf.js`, `antennaview.js`, `antennarow.js` | the antenna designer: its panel, what is being designed, the kept antennas, its picture, and the row in Parameters and Export that opens it |
| `static/js/sites.js`, `bands.js` | which stations are sectors of one site; the carrier with its bands and warnings, and the line about the mesh |
| `static/js/materials.js` | the table of materials, changing them, and the kept sets |
| `static/js/polar.js`, `polarview.js` | polarisation: the computations, and its card and signs in the scene |
| `static/js/bench.js`, `benchsteps.js`, `benchscene.js` | Simulation: the frame, the content of the steps, the map |
| `static/js/benchusers.js`, `floorplan.js` | step 3: who takes part, the buildings, the plan of a floor, and whoever is to be added to a world |
| `static/js/waysview.js`, `trialview.js`, `runview.js`, `runsview.js` | the steps with a file of their own: mechanisms, one tried instant, saving and running, the list of runs |
| `static/js/placeview.js`, `taskview.js` | the choice of computer and cards, and the steps of what is copied or started |
| `static/js/jobfields.js`, `fields.js`, `benchrows.js` | which step holds which field of a job and which are left out, controls made from the engine's field table, rows and *Advanced settings* |
| `static/js/draft.js`, `bodies.js` | the draft and its job file, plain shapes of people and vehicles |
| `static/js/shape.js`, `realistic.js`, `realparts.js`, `realtrees.js`, `realactors.js`, `realantenna.js`, `realquality.js`, `cutout.js` | Rays, Plan or Realistic, and the realistic view |
| `static/js/indoors.js`, `house.js`, `inside.js` | buildings and floors: geometry and words, the opened building in the scene, its switch |
| `static/js/userplace.js` | where the user of a link is, for Explore and Export |
| `static/js/motion.js`, `theme.js` | movement between two sent moments, light and dark and every colour |
| `static/js/scene3d.js` | the 3D scene (three.js) |
| `static/js/camera.js`, `fly.js` | what the cameras of all views share, and moving with the keyboard |
| `static/js/charts.js`, `static/js/util.js` | canvas charts, helpers |
| `static/vendor/` | third-party files, see its README |
| `tests/` | the checks above (`conftest.py` builds the synthetic runs) |
| `screenshots/` | pictures of the running page, which `make.mjs` there takes from the example of a release |
