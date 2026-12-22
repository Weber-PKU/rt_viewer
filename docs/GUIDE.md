# User guide

What each part of the page does and what each number means. The page has four views: [Explore](#explore) for one link, [Export](#export) for writing files, [Overview](#overview) for what the run is, and [New simulation](#new-simulation) for preparing the next one. Most controls explain themselves when the pointer rests on them.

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
| Space | play or pause | play or pause |

### Changing the antennas and the channel

**Parameters** starts at the values of the run. A group that differs is shown in violet, and *Reset* brings the run's values back. The carrier stays that of the run, because the materials were evaluated there.

The main paths (line of sight, reflection, diffraction) hold for any antenna. Diffuse paths hold only for the station polarisation and orientation they were traced with, because diffuse scattering depends on the incoming polarisation. When these change, the page leaves the diffuse paths out and says so. An export of a tracking run can solve them again for the new antennas.

### Choosing paths

**Paths & Contribution** lists each mechanism, number of interactions and material with its share of the power. Untick one and every number and chart is computed without it. *Panel* weighs a path through a station element and the user antenna. *Omni* uses isotropic antennas.

The display button at the lower left of the scene sets how many rays are drawn, their colour and width, and the height above which buildings are cut away. *Prune the channel too* applies the same limit to the channel.

### Comparing

*Save reference* keeps the present run, parameters and choice of paths. Then change anything: the charts show both side by side, and the metrics become a table with the difference. In a tracking run the reference follows the time. In a static run it can also be another run of the same links. *Side by side* and *Split* compare the 3D scene as well.

### What the metrics mean

| Metric | Meaning |
|---|---|
| Path gain | Power of the selected paths for a vertically polarised isotropic transmitter, summed over two receive polarisations. The power chart and the export table use the same definition without the diffuse paths |
| SNR | One data layer sent over all station ports with full channel knowledge and received along the user's strongest direction. The noise model is set in *Parameters*: 44 dBm and a 9 dB noise figure (TR 38.901 Table 7.8-1), and one fixed allowance of 20 dB for interference, which is not computed from other cells |
| Panel power | Mean power of one station element |
| Delay spread, K-factor, ASD, ASA, ZSD, ZSA | As defined in TR 38.901, for isotropic antennas |
| eType II loss | Share of the channel's direction that a Rel-16 eType II report misses, in dB. It needs a 4 × 8 panel |
| Particip. ratio | Effective number of directions the channel uses across the band |

With two polarisations at either end, panel power, eType II loss and the antenna charts show one pair of polarisations, chosen under *Ports*. The SNR always uses every port.

### Diffuse paths and rays in a tracking run

Diffuse paths are too many to store at every step. A run keeps the strongest ones every 100 ms, and the page shows those nearest in time, for example as "5,000 (preview, 57%)": they hold 57% of the diffuse power. The interaction points that rays are drawn from are stored every 100 ms too. Power, delay and phase of the main paths are exact at every step.

### Charts

| Chart | Shows |
|---|---|
| Antenna domain | Magnitude or phase of every element at the centre of the band |
| Beam domain | The same channel seen as beams (2D Fourier transform of the panel). Paths going down appear below the centre |
| Antenna × frequency, Time × frequency | Magnitude over the band |
| Power delay profile, Angular spectrum, Doppler spectrum | Where the power lies, by mechanism |
| Over time | Tracking runs, over the whole window: path gain by mechanism, the strongest single paths, the SNR, delay and angular spread, K factor, largest Doppler shift, and the share of power that appeared or vanished since the step before. Click to move the time |
| Over frames | Static runs: power, SNR, eType II loss or participation ratio over the frames |

Most of *Over time* is stored with the run and appears at once. The strongest single paths are read from the run, and the SNR is computed when the antennas or the choice of paths differ from the run's. A run checked before 2026-12-22 stores only its power; `sim/cli.py check <run> --series` of the engine adds the rest.

*Save view*, at the top right, saves the scene and the charts as images, or the numbers as JSON or CSV.

## Export

The view starts with the link you were looking at and one second from the present time. *All*, *Strongest per user* and *Whole run* widen it.

1. **Links and time.** Tick links in the table or click users on the plan. Drag on the power curve to choose the time.
2. **What to write.** Channels, path tables or both. *One per link* writes one array for each link. *Training dataset* writes one file with episodes, users and resource blocks as axes. The exact files are described in [EXPORT_FORMAT.md](https://github.com/Weber-PKU/sionna-rt-weber/blob/weber/main/rtflow/docs/EXPORT_FORMAT.md).
3. **Diffuse paths.** *None* leaves them out. *Preview* uses the strongest ones kept every 100 ms. *Full* solves all of them again at every step, which needs a GPU and sionna-rt weber.3.
4. **Frequency and antennas.** They start at 64 station ports (4 × 8, ±45°) and a user with one ±45° pair, whatever the run was made with. When *Explore* has other orientations or a choice of paths, a switch offers to use them.

The page runs a small piece first and shows the time and size of the whole. For *full*, which takes the GPU for about a minute, it waits for *Try now*.

**A long export** can be stopped, continued and discarded in the list at the left. It goes on when the page is closed or the viewer is restarted, and it is never started twice. *Same settings* fills the form from an earlier export.

**For the server** gives the same export as commands for the machine that made the run.

## Overview

*Checks* are the results of the acceptance check that ran after the simulation. *Show it* opens the moment with the largest power step in Explore. Versions, file locations and the raw records are folded away under *Records and versions*.

## New simulation

Prepares a simulation; it does not start one. Choose the kind, the world and its users, or the users of a static run. The page starts from the production settings and shows at once how long the simulation takes on one GPU, how much disk it needs, what is wrong and what is risky.

**Time steps** of a tracking run are two different things:

- **Find paths**: how often rays are sent out to discover paths that are not known yet. 5–10 ms is recommended. Above 20 ms, paths that are strong for a moment are missed or found late, and the page says so.
- **CSI step**: how often every known path is computed for the positions of that moment. This is the time step of the channel, and the channel is exact at every step. Take the finest step you will need, for example the slot length. An export can use a coarser one, not a finer one.

The evidence is in [LESSONS.md](https://github.com/Weber-PKU/sionna-rt-weber/blob/weber/main/rtflow/docs/LESSONS.md) 58, 65, 69 and 70.

**Send rays** *again when needed* repeats a launch while it still finds a noticeable share of some link's power for the first time. It roughly halves what is missed.

**Moving bodies** either cut a path the moment they touch it, or shade it gradually (3GPP TR 38.901, blockage model B).

*Save the job* writes the job file into the site folder and shows the commands that copy it to a server, start it, follow it and bring the finished project back. Simulations under way in the opened folders are listed with their progress. The page needs the site folder (the one holding `.rtsite`) next to the viewer, or `RTV_SITE`.

## Opening projects

`--projects-root <folder>` opens every project in a folder. Reload the page to see projects that arrived later. The + next to *Project* opens or closes single ones. Without options the viewer opens the projects of the last session.

| Option | Use |
|---|---|
| `--project <folder>` | open one project (repeatable) |
| `--port`, `--open` | another port, open the browser |
| `--cache-gb` | memory for loaded stations, 6 by default |
| `RTV_ENGINE` | the engine, `src/sionna/rt/sim` of sionna-rt-weber, when it is not next to the viewer |
| `RTV_SITE` | the site folder for New simulation, when it is not next to the viewer |
| `RTV_ENGINE_PYTHON` | the Python with sionna-rt weber.3, for the full diffuse pass |

A page address keeps the run, link, time and view, so it can be sent to a colleague or saved.

## On a server

```bash
./deploy.sh <host>                                  # here: copy the committed viewer to ~/rt_viewer
ssh <host> '~/rt_viewer/serve.sh <projects_root> 36'  # there: run it for 36 hours
```

`serve.sh` makes an access key on its first start. Open `http://<server>:8765/?key=<key>` once and the browser keeps it. The connection is not encrypted, so use it inside a network you trust or through an SSH tunnel. From other machines, projects cannot be opened or closed in the page, because that would run their code.

After an update, a viewer that is still running says at the top of the page that it is older than its files. Restart it then.

## When something is wrong

| The page says | Do |
|---|---|
| The viewer on disk is newer than the running one | Close the viewer and start it again |
| This needs the simulation engine | Clone sionna-rt-weber next to the viewer, or set `RTV_ENGINE` |
| The engine is older than this viewer needs | Update sionna-rt-weber |
| Cannot listen on port 8765 | A viewer is already running there. Use it, close it or choose another `--port` |
