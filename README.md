# Applied Gravity Research

A lightweight, single-page landing hero for Applied Gravity Research.

The hero includes an interactive, dependency-free WebGL rendering of Newberry
Volcano. It combines real USGS lidar terrain and lake bathymetry with a clearly
labeled synthetic gravity-inversion demonstration. The synthetic field models
and renders all 881,664 density voxels (`128 × 123 × 56`) with caldera fill,
ring structures, intrusions, dikes, faults, and correlated background texture.
The real DEM is resampled to a `96 × 92` mesh and rendered with elevation color
and computed hill shade. Visitors can drag to rotate above or below the terrain,
scroll to scale, change the cutaway depth, and adjust anomaly emphasis without
removing the background density volume.

## Preview locally

```sh
python3 -m http.server 8000
```

Then open `http://localhost:8000`.

## Add a hero video

1. Add the video as `assets/hero.mp4`.
2. Add this source inside the empty `<video>` element in `index.html`:

```html
<source src="assets/hero.mp4" type="video/mp4" />
```

The existing gradients, grid, and overlays are already layered above the video so text remains legible.

## Python preprocessing

The project-local virtual environment is excluded from git. To recreate it and
regenerate the compact browser dataset:

```sh
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
.venv/bin/python scripts/process_newberry.py
```

The processor downloads the source CSV and UTM GeoTIFF to the ignored
`data/raw/` directory, preserves every published inversion-body vertex for
reference, crops and resamples the terrain, and writes
`data/newberry-data.js`. The current renderer uses the terrain but generates its
dense demonstration density field procedurally in the browser. See
`data/SOURCES.md` for provenance, licenses, and DOI links.
