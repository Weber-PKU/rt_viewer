# RT viewer

See what a ray-tracing simulation computed: which paths reach a user, what channel they make, and how both change while people and cars move. The viewer is a local web page. It reads runs made with [sionna-rt-weber](https://github.com/Weber-PKU/sionna-rt-weber), our build of Sionna RT, and exports their channels.

![Explore: one link at one millisecond, with its paths, channel and metrics](screenshots/explore.png)

A run stores its paths, not a channel. The viewer computes the channel from them when you look, so the antennas, the frequency grid and the choice of paths can be changed without tracing again.

## Start

You need Python 3.11 or 3.12, an NVIDIA GPU and a project to open. Without the GPU, Mitsuba needs an LLVM library to run on the processor.

```bash
git clone https://github.com/Weber-PKU/rt_viewer
git clone https://github.com/Weber-PKU/sionna-rt-weber        # next to it: the tools that export
pip install -r rt_viewer/requirements.txt
cd rt_viewer
python -s server.py --projects-root <folder with projects> --open
```

On Windows, `start_viewer.cmd` does the last step for the projects in `../rt_projects`.

A project is a folder with one run and everything needed to read it. sionna-rt-weber makes one from a job file, for [moving scenes](https://github.com/Weber-PKU/sionna-rt-weber/blob/weber/main/rtflow/docs/TRACK_PIPELINE.md) and for [still scenes](https://github.com/Weber-PKU/sionna-rt-weber/blob/weber/main/rtflow/docs/STATIC_PIPELINE.md). Open only projects you trust, because a project brings its own reader code, which runs with your permissions.

## Four views

**Explore** shows one link in detail. Move the time, change the antennas, switch a mechanism or a material off, and the paths, the channel and the metrics follow. *Save reference* keeps the present state, so that the next change is shown against it.

![Compare: the same link with and without diffuse scattering](screenshots/compare.png)

**Export** writes channels or path tables. Tick links on the plan, drag a time range, and the page tells the time and size before you start. An export can be stopped and continued.

![Export: chosen links, time range, frequency grid and antennas](screenshots/export.png)

**Overview** says what the run is, how it was made and whether it passed its checks.

![Overview: the run, its set-up and its checks in plain words](screenshots/overview.png)

**New simulation** prepares the next run: choose the world, the users, the time steps and the antennas, and see at once how long it will take, how much disk it needs and which choices are risky. It saves the job file and gives the commands that run it on a server.

![New simulation: the choices on the left, what they take on the right](screenshots/new.png)

## Read on

| If you want to | Read |
|---|---|
| know what a control or a number means | [User guide](docs/GUIDE.md) |
| run the viewer on a server | [User guide, On a server](docs/GUIDE.md#on-a-server) |
| make your own data readable here | [Project format](docs/PROJECT_FORMAT.md) |
| use the numbers from a script | [API](docs/API.md) |
| change the viewer, or know how the channel is computed and tested | [Development](docs/DEVELOPMENT.md) |

## Versions

This is v1.8.0. The number is shown next to the name in the page. The viewer checks that the export tools it finds fit it, and says what to update when they do not. What changed in each version is in the [releases](https://github.com/Weber-PKU/rt_viewer/releases).

License: Apache-2.0. Bundled third-party files are listed in [static/vendor/README.md](static/vendor/README.md).
