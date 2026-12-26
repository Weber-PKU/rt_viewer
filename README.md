# RT viewer

See what a ray-tracing simulation computed: which paths reach a user, what channel they make, and how both change while people and cars move. The viewer is a local web page. It reads runs made with [sionna-rt-weber](https://github.com/Weber-PKU/sionna-rt-weber), our build of Sionna RT, prepares and runs new ones and exports their channels.

https://github.com/user-attachments/assets/06b0ad4c-65eb-434c-8db0-804e51b207b6

*What the engine and this viewer do, in 100 seconds with sound. In full quality: [1080p, 46 MB](https://github.com/Weber-PKU/rt_viewer/releases/download/v2.1.1/rt_viewer_film.mp4). [`video/`](video/README.md) makes it anew from the running viewer.*

![Explore: one link at one millisecond, with its paths, channel and metrics](screenshots/explore.png)

A run stores its paths, not a channel. The viewer computes the channel from them when you look, so the antennas, the frequency grid and the choice of paths can be changed without tracing again.

## Start

To have everything set up for you, up to a first simulation on this page, give an AI agent [this text](https://github.com/Weber-PKU/sionna-rt-weber#with-an-ai-agent). By hand:

You need Python 3.11 or 3.12, an NVIDIA GPU and a project to open. Without the GPU, Mitsuba needs an LLVM library to run on the processor.

```bash
git clone https://github.com/Weber-PKU/rt_viewer
git clone https://github.com/Weber-PKU/sionna-rt-weber        # next to it: the engine, which reads the runs, simulates and exports
pip install -r rt_viewer/requirements.txt
cd rt_viewer
python -s server.py --projects-root <folder with projects> --open
```

On Windows, `start_viewer.cmd` does the last step for the projects in `../rt_projects`.

A project is a folder with one run and all that belongs to it. The engine makes one from a job file ([first simulation](https://github.com/Weber-PKU/sionna-rt-weber/blob/weber/main/doc/source/simulation/start.md)), and the Simulation page writes that file for you. The viewer reads a project and runs nothing from it, so you can open one that somebody else made.

## Three views

**Explore** shows one link in detail. Move the time, change the antennas, switch a mechanism or a material off, and the paths, the channel and the metrics follow. *Save reference* keeps the present state, so that the next change is shown against it. *Details and checks* says how the run was made and whether it passed its checks.

![Compare: the same link with and without diffuse scattering](screenshots/compare.png)

Click an antenna in the scene to design it: a regular array, a phone, subarrays, or single elements that you place and turn yourself. The page shows its gain, and whether the paths come from far enough away for its size.

Select a path to see how its wave arrives. The Polarisation card draws the ellipse as the user sees it and says how much of it the user's antenna takes, and both follow while you turn an antenna.

![Polarisation: the ellipse of a path, and the power of every pair of ports](screenshots/polarisation.png)

A project can also bring its scene as it looks in daylight. *Realistic* shows it with the people and vehicles of the run moving through it.

![Realistic: the same place and moment in daylight](screenshots/realistic.png)

A user may be inside a building or in a car. The building is then opened down to their floor, and the page says how far they are behind which wall.

![A user on the third floor: the building is opened, and the paths come through its wall](screenshots/indoors.png)

**Simulation** prepares the next run step by step on a map: the scene, the stations, the users and their movement, and the mechanisms by which waves reach them. Users are placed in the street, on a floor of a building or in a car. The time, the disk space and the risks stand beside every choice. On a computer with a GPU you can try one instant before you decide. Then start it from the page, on this computer or on a server that you reach with ssh. The list of runs shows how each one stands, and pauses, resumes, stops and fetches them. The same is there as commands, and as a page for an AI agent.

![Simulation: a station is moved on the map, the estimate follows](screenshots/simulation.png)

![Runs: one at work on a server, with its stage, its log and the doctor's word](screenshots/runs.png)

**Export** writes channels or path tables. Tick links on the plan, drag a time range, and the page tells the time and size before you start. An export can be stopped and continued.

![Export: chosen links, time range, frequency grid and antennas](screenshots/export.png)

## Read on

| If you want to | Read |
|---|---|
| know what a control or a number means | [User guide](docs/GUIDE.md) |
| run the viewer on a server | [User guide, On a server](docs/GUIDE.md#on-a-server) |
| make your own data readable here | [Project format](docs/PROJECT_FORMAT.md) |
| use the numbers from a script | [API](docs/API.md) |
| change the viewer, or know how the channel is computed and tested | [Development](docs/DEVELOPMENT.md) |

## Versions

This is v2.2.0. The number is shown next to the name in the page. The viewer checks that the engine it finds fits it, and says what to update when it does not. What changed in each version is in the [releases](https://github.com/Weber-PKU/rt_viewer/releases).

License: Apache-2.0. The building outlines in the pictures are © OpenStreetMap contributors, [ODbL](https://www.openstreetmap.org/copyright). Bundled third-party files are listed in [static/vendor/README.md](static/vendor/README.md).
