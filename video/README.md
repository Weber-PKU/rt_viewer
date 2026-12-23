# The film

`make.mjs` drives the running viewer through a storyboard, takes every picture of the film from it, and puts words and lines on top. After a new release the same command renders the film again.

## What is needed

Node 22, Chrome, a graphics card, ffmpeg on the PATH, and the Python environment of the viewer. The project, the engine and the site are found beside the viewer. When they are elsewhere, name them in `video/.env`, which stays out of git:

```
RT_PROJECTS=<folder of the project named in the storyboard>
RTV_ENGINE=<sionna-rt-weber>/src/sionna/rt/sim
RTV_SITE=<site folder, campus_pku_v05>
RTV_PYTHON=<python of the viewer>
FILM_OUT=<where the film goes, video/work/out by default>
```

The project is copied to `video/work/` first, so the original stays as it is. Nothing is simulated, and no server is asked.

## Commands

| Command | Makes |
|---|---|
| `node video/make.mjs` | the film with its sound, `rt_viewer_film.mp4`, 1920 x 1080 at about 46 MB, and `poster.png` |
| `node video/make.mjs --also=best,small,silent` | beside it the best quality, one of 1280 x 720 below the 10 MB that GitHub takes in a text, or one without sound |
| `node video/make.mjs --preview` | every second frame of it at 1280 x 720. The film takes these frames over later |
| `node video/make.mjs --preview --smooth` | the same with all frames |
| `node video/make.mjs --draft` | small and coarse, for a quick look at the movement |
| `node video/make.mjs --stills` | the finished frames of the moments listed as `stills` |
| `node video/make.mjs --sound` | only the sound: the track anew, put under the finished films. It takes about 20 s |
| `node video/listen.mjs` | the measurements of the sound, and `sound_check.png` |
| `node video/check.mjs` | both sides of every change of scene, and a list of jumps |

The name of a scene, or a stretch in seconds such as `6-12`, after these limits them to it, and `--as=<word>` adds a word to the name. Pictures are kept in `video/work/`, and only those that changed are taken again. The folder can be deleted at any time.

A full render of the film of 99.5 s from nothing takes about 25 minutes on a desktop with one graphics card. This is added up from its parts: the map with the rays of the search took 9 minutes, the other pictures about 13, and putting them together, the sound and the file 6. Two viewers run meanwhile, one for each browser. It leaves about 7 GB in `video/work/`.

The sizes are set at the top of `compose.mjs`. Below 10 MB, 1280 x 720 looked better on a full screen than 960 x 540, above all text and charts. The contact sheet lies in `video/work/`.

## Changing the film

Everything that is seen stands in `storyboard.mjs`. Each scene has a `length`, and seconds count from its start.

- **`views`** are pictures of the program, each with its place in the frame. `link` is the station and the user, `time` the moment of the run, `camera` where one looks from and to, and `parts` the scene, the charts and the cards that are shown. `do` holds clicks and drags. A view may come before its scene or stay after it, which carries a picture over from one scene to the next.
- **`guides`** are what leads the eye: `say` a statement, `label` a word at a thing, `spot` a thing that stays bright while the rest grows pale, `join` a line between two things, `ring`, `key` and `clock`. The pointer goes by itself to what is clicked. They name a view and a point in it, such as `['charts', 'power.drop']`, and follow it as it moves.
- **Keys** `[[second, value], ...]` change a value softly: `place`, `window`, `edges` (soft borders), `pale`, `wave` (how far the model has come over the street), `grow` (how far the rays have come), `clip` (the height at which all buildings are cut), `open` (the same for the building of the user, down to their floor).
- **`camera`** goes through its keys in one smooth way. A key is `from` and `to`, or `to` with `far`, `az` and `el`, for a flight round a place or up to a view from above.
- **`time`** is a clock, `[[second, ms of the run], ...]`. Every view may have its own. `paced` makes one from paces, 1000 being the true speed. A time that is written in the picture is always that of the picture.

The number under each antenna is what the cyclist receives compared with the first one, in dB. All antennas send the same power, with the weights that give this user the most over the band; the last panel keeps the weights it had before it was turned. The number is the mean of the received power over half a second of the run around the moment shown. Both the number and the lobe, whose radius is the amplitude of the beam over the azimuth, come from the channel that the viewer computes (`drawLobe` in `page.js`), without the diffuse paths.

The labels of the opening carry values that the propagation of the run is computed with, each with its source (`SOURCES`). They were looked up in the engine (`sim/propagation/`) and in `run.json` of the run, for the very thing that is pointed at: the point of the brick wall lies on the mesh `brick_wall` of the radio scene and not on one of its windows, and the building is the one of the user inside. With another run or carrier, look them up again.

The pictures of the channels in Export are the size of H in dB for every antenna and PRB, without the diffuse paths, as an export holds it by default. How fast such a picture changes depends on the speed of the user and also on how many strong paths there are: here the walking user, who stands beside the beam of the station, has one that changes about as fast as that of the cyclist.

To change the order, move a scene in the list. To add one, copy one that is similar, give its views other names, and look at it with `--stills`.

## The sound

`sound.mjs` makes it from the storyboard, without samples: chords that move slowly, the open air of the street, which goes as the model comes, a few single notes, and small events that are tied to what is seen. The times are those of the scenes, views and guides, so they move with them. `LAYERS` at the top says how loud each kind is: the background compared with the chords, events in dB over the background around them. `off: true` leaves one out. `CHORDS` and `NOTES` are the background, `VOICE` how things sound, `eventsOf` what sounds when. The layers lie one by one in `video/work/sound/`. After a change, `make.mjs --sound` puts the new track under the films, whose pictures are copied as they are.

## A new release

1. Set `viewer` at the top of the storyboard to the new version, and `project` if there is a better run.
2. Look at `--stills`. If a card or a button is no longer found, the message names it.
3. Render, then look at the results of `check.mjs`.
4. Publish: the film goes to the release. The front pages play the one of 1280 x 720 (`--also=small`), since GitHub plays in a README only what was attached to an issue: `gh issue comment 1 --attach <file>` prints it there, and its address stands alone on a line of both READMEs.

Two processes are told again from records, at the pace of the film, and nothing is started. The run at work is an answer of `sim status --json` with the whole log of the run, kept in `run_at_work.json` without the folders of the server: its bar and the time in the strip are the simulated time that the log gives. The export at work is what the viewer told while it wrote a real export, in `export_at_work.json`.

In the view from above, the reflection off the ground passes under the stair that blocks the direct path, and would look as if it went through it. All paths that pass there are therefore drawn thinner and paler in this shot (`under` of the view), and the bounce is named.

While the run is at work, rays are seen over the map (`search.js`). The coloured ones are found paths of the run: the strongest between this station and each user at the simulated time. The coloured ones come for one user after the other, so that one can follow, while in the run every launch serves all users. The violet ones show the search and are no result: they are sent out here, evenly in all directions from the station in the picture, and thrown back by the surfaces of the radio scene as by mirrors. The run itself sends out 256 million from every station (`pass1` in `run.json`).
