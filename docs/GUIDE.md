# User guide

What each part of the page does and what each number means. The page has three views: [Explore](#explore) for one link, [Simulation](#simulation) for preparing and running simulations, and [Export](#export) for writing files. Most controls explain themselves when the pointer rests on them. The round button in the header switches between light and dark.

## Two kinds of run

A **tracking** run is a stretch of a moving world. Every path is stored at a fixed step, usually every millisecond, so the timeline is the time of the world.

A **static** run is one snapshot of users at fixed positions. Its timeline shows what the Doppler shift of each path would do for a speed and heading you set. That holds over about 0.25 m, after which the timeline turns orange.

## Explore

### Choosing what to look at

The **Links** card lists every station–user pair. Click one, or step through them with the arrow buttons. In the scene, *Link* mode selects the nearest user and *Path* mode selects the ray under the pointer.

| Key | Tracking run | Static run |
|---|---|---|
| ← → | one step back or forward (Shift 10 ms, Ctrl 100 ms) | previous or next link |
| ↑ ↓ | previous or next link | |
| Space, tapped | play or pause | play or pause |

### Moving about

Drag with the left mouse button to turn the scene and with the right one to shift it, and use the wheel to come nearer. On a plan both buttons shift it. The keyboard moves you through it, in all three views of the page:

| Key | Moves |
|---|---|
| W A S D | ahead, left, back and right over the ground, in the direction you look |
| Space or E, held | up |
| Q | down |
| Shift with them | four times as fast |

The button with the four arrows in the corner of the scene sets the speed, which the browser remembers. The keys rest while you type into a field.

If a run counted tree crowns, *Rays* and *Plan* draw them as pale green balls, brown for bare branches: each path that crosses one is weakened. *Layers* takes them away.

The violet shapes at the station and at the user of the link are the gain of all ports of their antennas together, in every direction and in the way the antenna looks. They are 4 m and 2 m long at their peak, and drawn over everything that is translucent. Their length counts the dB down to 40 dB below the peak, so what a panel sends backwards is seen as well. *Gain of the antennas* under *Layers* hides them.

The user of the link is drawn with its antenna: a board that is light where it looks and dark behind, or a small ball for a single element without a front. The coloured lines are the field directions. All other users are dots.

**Sites with three sectors.** The sectors `M-1`, `M-2` and `M-3` of a site are three stations on one mast, and each has links of its own. In the filter of the *Links* card they stand in one frame: *M* shows the links of the whole site, 1 to 3 those of one sector. In the scene the numbers stand where the sectors look.

*Rays*, *Plan* and *Realistic* show the same place when you switch between them. *Plan* keeps what is in the middle and how much of it you see. When you go back from it, the camera has its earlier angle, over the place that the plan shows now.

### Designing an antenna

![The antenna designer: subarrays for one station, with the gain of all ports](../screenshots/designer.png)

Click the antenna of a station or of the user in the scene, or its row under *Parameters*. A panel opens that can be moved by its head. The page takes over what you set there when you press *Apply*, and *Reset* returns to the antenna of the run.

**Presets** come first. The buttons are ready-made antennas, for example *2 × 2 V/H, 8 ports* for the user. The list below them has every kind: one element, an array, a line, a ring, several panels, subarrays whose elements share ports, the phone of 3GPP with eight places and the losses by a hand, and a fixed terminal. Each shows its few settings. When a setting does not go with the others, for example panels that would overlap, the panel says why and keeps what you typed, and the antenna stays the last one that could be made.

**The picture** shows the elements on the thing they stand on. The coloured lines are the field directions, one colour for each polarisation, and a ring with an arrow head is a circular one. x is where the antenna looks, y its left, z up. *Gain* draws the radiation of the chosen element or of all ports sent together with equal shares. Length and colour count the dB down to 40 dB below the peak. For very many elements of your own the peak is marked *about*, because a very narrow beam can lie between the directions that are tried.

**Elements and ports** opens the numbers behind it. A change here turns the preset into elements of your own.

| Do | With |
|---|---|
| Choose elements | click one, Shift to add more, Shift and drag for a frame around several, Ctrl A for all |
| Move them | drag, or the arrow keys. They keep to the grid unless you hold Alt |
| Turn them | drag the ball in front of the first one, in steps of 15° unless you hold Alt |
| Copy, delete | Ctrl D, Del |
| Undo, redo | Ctrl Z, Ctrl Y |
| Let elements share a port | *Wire together*. *Separate* gives each its own again |

**Each station its own**, at the top for stations, lists them. A station either takes the common antenna or gets one that you design for it alone.

**Keep as…** saves the antenna under a name. It then stands under *My antennas* in every project. One marked *unusable* was damaged or comes from another version: choose it to see why, and delete it if you like. Loading the page again forgets the antennas that were applied, and those kept under a name stay.

A draft that you have not applied stays when you close the panel or look at something else. The row under *Parameters* then says *draft*, and the designer goes on with it, undo included.

**Far field.** One direction per path holds for all elements only if the waves come from far enough. The line below the antenna gives the distance it needs, 2D²/λ, and the nearest path that carries at least 1% of the power. For the line of sight and mirrors the length of the whole path counts, for an edge or a rough surface the way to it. Where a path comes from nearer, the line is orange and says how far the phase of the outermost element is off. Phones often show this, because the body beside them diffracts waves.

### Changing the antennas and the channel

**Parameters** starts at the values of the run. A group that differs is shown in violet, and *Reset* brings the run's values back. The carrier stays that of the run, because the materials were evaluated there.

The main paths (line of sight, reflection, diffraction) hold for any antenna. Diffuse paths hold only for station elements with the polarisation and orientation they were traced with, because diffuse scattering depends on the incoming polarisation. If one element differs, the page leaves the diffuse paths out. The designer marks such elements in orange and says how many there are, and *Fit again*, there and in *Paths & Contribution*, gives them the traced polarisation and orientation. It also takes back an orientation that you had set for the station. An export of a tracking run can solve the diffuse paths again for the new antenna, except for circular elements.

### Choosing paths

**Paths & Contribution** lists each mechanism, number of interactions and material with its share of the power. Untick one and every number and chart is computed without it. *Panel* weighs a path through a station element and the user antenna. *Omni* uses isotropic antennas.

The display button at the lower left of the scene sets how many rays are drawn, their colour and width, and the height above which buildings are cut away. *Prune the channel too* applies the same limit to the channel.

### Polarisation

The short lines on the panel and at the user are the polarisation directions of their elements, one colour for each of two polarisations. They turn with the antenna while you drag a slider under *Parameters*.

The **Polarisation** card first gives the power between the ports of each polarisation, as the mean over the elements. Click a value to see that pair in the antenna charts and in the path powers. *Each of … ports* below it opens a map of all single pairs, where a click does the same. Then select a path, with *Path* in the corner of the scene, and the card describes how its wave arrives:

| Entry | Meaning |
|---|---|
| Drawing | The curve that the tip of the electric field runs along, as the user sees it looking into the wave. The dashed lines are the user's element, a dashed circle a circular one |
| Axial ratio, tilt | Long over short axis of that ellipse, and the angle of its long axis from the vertical. Above 30 dB the card says *linear* |
| Cross-polar | How much of a wave sent vertical (V) or horizontal (H) arrives in the same polarisation, over the other |
| User takes | The share of the arriving power that each polarisation of the user's element takes |

The scene draws the same ellipse near the user, across the path.

A wave that comes along the vertical has no up, so the card gives it no tilt. A cross-polar ratio beyond 99 dB is given as a limit.

A diffuse path was traced for one station polarisation and orientation. After you change either of them, the card says *unavailable* in place of the ellipse and the shares, and keeps the cross-polar ratio as traced.

### Realistic

*Realistic* is offered when the project brings the finely modelled scene. It shows no rays. People, cyclists and cars move as they do in the run, at real speed unless you choose another, and the numbers beside the scene follow when you stop. A dot marks each user, and the selected one is drawn with its antenna: a phone, a panel with its patches, or a ball with the field directions of a single element. It has the orientation of the run or the one you set, and is drawn larger than it is and in front of the person who carries it. Click a user to select it, or let the camera *follow* the selected one, which brings it down to the street when it is far away. It stops following when you move with the keys or switch to another view. The target button goes to the selected user at street level.

*Low*, *Medium* and *High* set the resolution, the shadows, the detail of the trees and how far one sees. The viewer starts with Medium on a graphics card of its own and with Low otherwise, and it remembers your choice.

### Users inside buildings and in cars

![Explore: the building of a user is opened, and the paths come through its wall](../screenshots/indoors.png)

When the user of a link is on a floor of a building or sits in a car, the *User* card says so. For somebody inside it names the building and the floor. It also gives the kind of wall and the distance to the nearest outer wall, each with its loss, and how much the loss differs from room to room.

The building of such a user is opened: everything above the floor is taken off, in *Rays*, *Plan* and *Realistic* alike. The house button in the corner of the scene closes it and opens it again. The line round the floor has the colour of the kind of wall, blue for low loss and red for high loss.

Rooms are not modelled. The engine takes the building away while it looks for the paths of a user inside, and then weakens them by the wall and by how deep inside the user is. So the rays are drawn straight through the wall, and *Line of sight* means a straight path through it.

### Comparing

*Save reference* keeps the present run, parameters and choice of paths. Then change anything: the charts show both side by side, and the metrics become a table with the difference. In a tracking run the reference follows the time. In a static run it can also be another run of the same links. *Side by side* and *Split* compare the 3D scene as well.

### What the metrics mean

| Metric | Meaning |
|---|---|
| Path gain | Power of the selected paths for a vertically polarised isotropic transmitter, summed over two receive polarisations. The power chart and the export table use the same definition without the diffuse paths |
| SNR | One data layer sent over all station ports with full channel knowledge and received along the user's strongest direction. The noise model is set in *Parameters*: 44 dBm and a 9 dB noise figure (TR 38.901 Table 7.8-1), and one fixed allowance of 20 dB for interference, which is not computed from other cells |
| Panel power | Mean power of one station port |
| Delay spread, K-factor, ASD, ASA, ZSD, ZSA | As defined in TR 38.901, for isotropic antennas |
| eType II loss | Share of the channel's direction that a Rel-16 eType II report misses, in dB. It needs a 4 × 8 panel |
| Particip. ratio | Effective number of directions the channel uses across the band |

Panel power, eType II loss and the antenna charts show one user port and the station ports of one polarisation, chosen under *Ports*. The SNR always uses every port.

### Diffuse paths and rays in a tracking run

Diffuse paths are too many to store at every step. A run keeps the strongest ones every 100 ms, and the page shows those nearest in time, for example as "5,000 (preview, 57%)": they hold 57% of the diffuse power. The interaction points that rays are drawn from are stored every 100 ms too. Power, delay and phase of the main paths are exact at every step.

### Charts

| Chart | Shows |
|---|---|
| Antenna domain | Magnitude or phase of every element at the centre of the band, for stations with rows and columns |
| Beam domain | The same channel seen as beams (2D Fourier transform of the panel). Paths going down appear below the centre. It also needs rows and columns |
| Antenna × frequency, Time × frequency | Magnitude over the band |
| Power delay profile, Angular spectrum | Where the power lies, by mechanism |
| Doppler spectrum | The same over the Doppler shift. In a tracking run the shifts are the solved ones, which include the motion of the bodies that a path meets, and the axis covers all of them. The dotted lines mark what the speed of the user alone can cause. Diffuse previews store no shift, so the chart names their share of the power and leaves them out |
| Over time | Tracking runs, over the whole window: path gain by mechanism, the strongest single paths, the SNR, delay and angular spread, K factor, largest Doppler shift, and the share of power that appeared or vanished since the step before. Click to move the time |
| Over frames | Static runs: power, SNR, eType II loss or participation ratio over the frames |

Most of *Over time* is stored with the run and appears at once. The strongest single paths are read from the run, and the SNR is computed when the antennas or the choice of paths differ from the run's. A run checked before 2026-12-22 stores only its power; `sim/cli.py check <run> --series` of the engine adds the rest.

*Save view*, at the top right, saves the scene and the charts as images, or the numbers as JSON or CSV.

### Details and checks

The button in the Run card opens a window about the run: what it holds, how it was made, the results of the acceptance check that ran after the simulation, and whose data the realistic view shows. *Show it* goes to the moment with the largest power step. Versions, file locations and the raw records are folded away under *Records and versions*.

## Simulation

Prepares a simulation step by step. Each step shows its effect on the map, and the card *What it takes* on the right says how long the run takes on the chosen graphics cards, how much disk it needs, and what is wrong or risky. While the engine counts, the card is pale and still shows the result of the last choice. The last step runs it. Below the card stands the list of all [runs](#runs).

The page holds what shapes the paths. The panel, the bandwidth and the user's antenna do not. You choose them after the run, in *Explore* and *Export*.

1. **Scene.** A *moving world* follows every path over time. A *still scene* is one instant. The line under *Mesh detail* compares what *full* adds with the wavelength of your carrier. Leave it at *simple* unless you study the mesh itself.
2. **Stations.** Tick the stations that take part. Drag one on the map to move it, pick it to turn it or to type its place. The buttons with a + add one: choose a kind and click its place on the map. A *site with three sectors* has three panels on one mast, 120° apart. It is moved, turned and removed as one, and the run has a station for each sector. The [carrier](#choosing-the-carrier) is chosen here, because every surface reflects differently at another one.
3. **Users and movement.** Choose a world and play it. Drag the violet range below the map to choose the time that is simulated, and click users to take them or leave them out. In a still scene, users come from a file or are placed by a click. Users can also be [inside buildings or in cars](#placing-users-inside-buildings-and-in-cars).
4. **Mechanisms.** Switches for the ways in which waves reach a user, each with what it adds and what it costs: line of sight, specular reflection, diffraction, diffuse scattering, and transmission through glass. What is off is nowhere in the run, and at least one way must stay on. Tree crowns, people and cars weaken or block the paths, and you choose how. Diffuse paths keep the polarisation and orientation of the panel they were traced with, so the polarisation is chosen here while they are on.
5. **Try one instant.** Traces the present draft at one moment and draws the rays of each link. The page says on which computer and graphics card this runs, and what is being done at the moment. The first trial takes about a minute and the next ones a few seconds, until a mechanism is switched and has to be compiled. *Cancel* ends it, and so does leaving the page. This step needs a viewer that runs on the computer with the GPU, on localhost or with the access key.
6. **Accuracy and cost.** How often rays look for new paths, how many there are, and how far each goes. Rays also start at the users, because they find edges that rays from a station hardly ever meet. The green part of a scale is the recommended range. A value beyond it that is risky turns the scale red, and the page says why.
7. **Save and run.** Says in words what will be simulated, saves the job file into the site folder and [runs it](#running-a-job).

**Setting back.** *Back to the recommended settings* above the steps sets everything back and asks before it does. A step in which something differs has a button of its own for that step alone. Name, note and server stay.

Two times of a moving world are easily confused:

- **Time between launches** is how often rays are sent out to discover paths that are not known yet. Beyond 20 ms, paths that are strong for a moment are missed or found late. The simulated time must hold a whole number of these intervals. The scale offers only intervals that suit, and for any other the page names the nearest that do.
- **Time step** is how often every known path is computed for the positions of that moment. This is the time step of the channel, and it is exact at every step. Take the finest step you will need, because an export can use a coarser one but not a finer one.

*Advanced settings* in a step hold the fields of a job that few need, each with a sentence. The reasons behind the recommended ranges are in [Parameters](https://github.com/Weber-PKU/sionna-rt-weber/blob/weber/main/doc/source/simulation/parameters.md). The page needs the site folder (the one holding `.rtsite`) next to the viewer, or `RTV_SITE`. It keeps the draft while the browser tab is open.

### Choosing the carrier

Take a band, or type any other frequency. The wavelength stands beside it. Where the data of materials end before your carrier, those of the nearest known frequency are used, and a line below the carrier says for how many. Above 10 GHz it also says how many are estimates. Rest the pointer on it for the details.

*Material data by band* opens a table with the permittivity and the conductivity of every material in each band, or with how strongly it scatters. Under each value stands its kind: *measured*, from a *formula* such as that of ITU-R P.2040, *estimated*, or *assumed*. The number behind it leads to the source below the table. Windows are glazings of several layers, but rays meet one sheet that reflects like them. The table gives the values of that sheet, so they are not those of glass. It always shows the newest library, and a line above it says so when your job takes another one.

### Changing materials

*Change…* beside *Materials* in the first step opens the same table. Click a material to type its permittivity, conductivity, thickness and scattering for this simulation. The column *This simulation* shows what differs from the library. The values take part in the tracing, so they hold for the next run and not for finished ones.

Once you change the permittivity, the conductivity or the thickness, all three are fixed at every carrier, while the library's may change with it. Scattering keeps its direction and polarisation when you change *S*.

**Keep as…** saves all changes together under a name. They then stand under *My materials* in every project, and a click takes them in place of the present changes. The page says so when they were made for another carrier. *As in the library* undoes one material, *All as in the library* every change.

### Placing users inside buildings and in cars

![Step 3: a user is placed on the plan of the third floor](../screenshots/users.png)

Click a building on the map, or choose it by name. It opens down to the chosen floor, and a plan of that floor appears. Click the place on the plan or on the floor in the map, and a user stands there. A line then says where they are, for example "3rd floor of West / limestone wings, 6 m behind the wall, low-loss walls". The wall is the nearest one of that floor with air behind it, also where it looks out over the roof of a lower part.

*Waves enter* is switched on with the first user inside, also when a world brings one. Below it you choose what the walls let through:

| Choice | Meaning |
|---|---|
| Buildings with high-loss walls | The share of the buildings with coated glass. The others have plain glass and lose less. The map shows both kinds in their colours, with the loss at your carrier |
| Draw again | Other buildings get the high-loss walls, and the rooms other differences |
| Walls, in the card of a building | The kind of this one building, whatever the draw gives it |
| Height of a storey, differences from room to room | Under *Advanced settings* |

**In a still scene** choose *Placed by hand* first. A file of users can also be drawn at random by the rule of 3GPP TR 38.901, with the share of them that is inside.

**In a moving scene** floors and cars belong to the world. New people are collected in a list, with whether they stand or walk. For a user in a car, choose the type, the speed and the direction, then click its place on the map. Cars drive at most 20 km/h. If you choose more, up to 60, this car gets a limit of its own, and the page says which setting to change for it. The loss beside each type was measured with the engine. *Make this world* writes a new world with everybody of the old one and those in the list, and takes it for the job. If somebody would touch a wall or another body, the engine says so and nothing is made. Waves reach a user in a car through its windows, so transmission through glass is switched on with the first car. One kind of car window is enough to open all windows of all cars.

Every building with users needs launches of its own. *What it takes* says how much longer the run becomes. In a still scene one launch misses more of the power for users inside than for those outside. Four launches, `[7, 8, 9, 10]` under *Several launches* in the advanced settings of step 6, find most of it.

### Running a job

First choose where it runs. *A server* is named as you name it after `ssh`, which must connect without asking for a password. *This computer* is the one the viewer runs on. Its graphics cards appear with their free memory and how busy they are, and a job can use several of them. *Folders* says where the projects go and, on a server, where the engine and the site lie. The browser remembers all this for the next job.

Then there are three ways to run it:

- **Run it here.** One press on *Start* does everything. For a server, the viewer copies the engine, the site and the job, which takes some seconds once they are there. The engine's doctor looks at the job, and it starts. Each step says what came of it. If one fails, it says why and what to do. When the doctor only advises to wait, *Start anyway* appears.
- **Commands.** The same steps as text for a terminal, each with its own *Copy*.
- **For an AI agent.** A page to give to an agent, which then starts the job, watches it and fetches the result.

The run belongs to the computer it runs on. It goes on when you close the page or the viewer, and when the connection breaks.

If a run is at work on the server with another version of the engine, copying stops and says so, because the run still needs its own. Wait for it, or name another folder under *Engine and site in*.

### Runs

![The list of runs, one of them opened](../screenshots/runs.png)

The card *Runs* on the right lists the runs of every computer in use, whichever step is open. Each run shows its state, how much is done, the time left, its cards and its size. A click on it opens the rest: which of the four parts it is in (run, check, pack, doctor), the last lines of its log, its warnings, and what the doctor says about it now. For a finished run this includes a table of its links.

| Button | Does |
|---|---|
| Pause | The run saves its state after the step at hand and frees the card |
| Resume | It goes on from there, on the same card or on another one |
| Stop | Ends it now, after asking. It can be resumed from its last checkpoint |
| Fetch | Copies a finished project from the server to this computer and checks every file. The copy takes its place only after the doctor has looked at it. A project that is here already is never written over |
| Open in Explore | Opens a finished project that is on this computer |

No button deletes a project. *Hide* takes a server off the list, and its runs go on. *Another server* adds one whose runs were started in another way.

The list asks every few seconds while *Simulation* is open. A run itself writes down now and then how far it is, and *as of* tells when that was more than a minute ago. A server that does not answer is asked less and less often, and the page keeps showing what it said last.

Starting and steering need the same right as saving: a viewer on this computer, or the access key. So does the doctor, who reads every file of a run. A read-only viewer lists the runs in the folders it was started with, without buttons and without the doctor.

Without a site folder nothing can be simulated from here. The page then shows this list alone, and runs on servers can be followed, steered and fetched as usual.

## Export

The view starts with the link you were looking at and one second from the present time. *All*, *Strongest per user* and *Whole run* widen it.

1. **Links and time.** Tick links in the table or click users on the plan. A chosen user is drawn with the antenna that is exported and its gain, the others are dots, and so are all of them when more than 60 are chosen. The name of a site above its sectors takes all of them at once. Drag on the power curve to choose the time. For chosen users who are inside a building or in a car, a line below the table says where.
2. **What to write.** Channels, path tables or both. *One per link* writes one array for each link. *Training dataset* writes one file with episodes, users and resource blocks as axes. The exact files are described in [Export files](https://github.com/Weber-PKU/sionna-rt-weber/blob/weber/main/doc/source/simulation/export.md). In a run with three-sector sites, *Sectors* decides what a site is. With *three cells* every sector is a station of its own. With *one cell* the site is one station that sends over all three panels, with the ports of sector 1 first, then 2, then 3. It then needs the links to all three sectors, so choosing one takes the others along.
3. **Interference.** *Power from every station* also writes how strongly each chosen user receives each station of the run, including those whose links you do not export. From this you compute the interference of the stations that serve others. It is on for a training dataset and off otherwise, until you choose. The links that are not exported have to be computed for it, and the page says how much longer that takes.
4. **Diffuse paths.** *None* leaves them out. *Preview* uses the strongest ones kept every 100 ms. *Full* solves all of them again at every step, which needs a GPU and the environment of the engine.
5. **Frequency and antennas.** The antennas start at 64 station ports (4 × 8, ±45°) and a user with one ±45° pair, whatever the run was made with. Click a row to design another one, or take those of the other view with *As in Explore*. When *Explore* has other orientations or a choice of paths, a switch offers to use them. The line *Facing* says which way each station is exported.

The page runs a small piece first and shows the time and size of the whole. For *full*, which takes the GPU for about a minute, it waits for *Try now*.

**A long export** can be stopped, continued and discarded in the list at the left. It goes on when the page is closed or the viewer is restarted, and it is never started twice. *Same settings* fills the form from an earlier export.

**A finished export.** When the viewer runs on the computer you sit at, *Open folder* shows its files. When it runs on a server, *Download* brings them to you as one zip. If the connection breaks, start it again. For very large exports, *Copy path* gives the folder for `rsync` or `scp`, which can go on where they stopped.

**For the server** gives the same export as commands for the machine that made the run.

## Opening projects

`--projects-root <folder>` opens every project in a folder. Reload the page to see projects that arrived later. The + next to *Project* opens or closes single ones. Without options the viewer opens the projects of the last session. A viewer that others can reach opens only what you name.

| Option | Use |
|---|---|
| `--project <folder>` | open one project (repeatable) |
| `--port`, `--open` | another port, open the browser |
| `--host`, with `--key-file` or `--read-only` | listen on an address that others reach, see [On a server](#on-a-server) |
| `--cache-gb` | memory for loaded stations, 6 by default |
| `RTV_ENGINE` | the engine, `src/sionna/rt/sim` of sionna-rt-weber, when it is not next to the viewer |
| `RTV_SITE` | the site folder for Simulation, when it is not next to the viewer |
| `RTV_ENGINE_PYTHON` | the Python with sionna-rt-weber installed, for simulations on this computer, the full diffuse pass and trying an instant |
| `RT_PROJECTS` | the folder that fetched projects go to, when it is not `rt_projects` beside the site folder |
| `RTV_SETTINGS` | the folder in which the viewer remembers open projects, servers and your antennas, `~/.rtviewer` by default |

A page address keeps the run, link, time and view, so it can be sent to a colleague or saved.

## On a server

```bash
./deploy.sh <host>                                  # here: copy the committed viewer to ~/rt_viewer
ssh <host> '~/rt_viewer/serve.sh <projects_root> 36'  # there: run it for 36 hours
```

`serve.sh` makes an access key on its first start. Open `http://<server>:8765/?key=<key>` once and the browser keeps it. The connection is not encrypted, so use it inside a network you trust or through an SSH tunnel. From other machines, projects cannot be opened or closed in the page.

Without a key the viewer listens on its own computer only. To show runs to anyone who reaches the address, start it with `--host <address> --read-only` and the projects they are to see, `--projects-root <folder>` or `--project <folder>`. Every view works then, and nothing can be exported, tried, saved, started, stopped or deleted. No other computer is asked or named, and no other project of yours. The Simulation view shows the site folder, so set `RTV_SITE` to an empty folder if that is not for everybody.

After an update, a viewer that is still running says at the top of the page that it is older than its files. Restart it then.

## When something is wrong

| The page says | Do |
|---|---|
| The viewer on disk is newer than the running one | Close the viewer and start it again |
| No run can be read: this viewer reads runs with the simulation engine | Clone sionna-rt-weber next to the viewer, or set `RTV_ENGINE` |
| The engine is older than this viewer needs | Update sionna-rt-weber |
| A project has skipped runs | Rest the pointer on it in the Project menu to see why. A run of an earlier format is not read: simulate it again with the present engine |
| A server cannot be reached | Type `ssh <name>` in a terminal. It must connect without a question; if it asks about the server's key or for a password, settle that first |
| A run is at work with another engine | Wait until that run is done, or name another folder under *Engine and site in* |
| User … is not in the scene at this time | The body that carries the user has left, or has not come yet. Move the time |
| Cannot listen on port 8765 | A viewer is already running there. Use it, close it or choose another `--port` |
