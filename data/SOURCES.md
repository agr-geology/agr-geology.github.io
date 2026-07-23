# Newberry Volcano data sources

The hero visualizer uses public Newberry data in NAD83 / UTM zone 10N
(`EPSG:26910`) as geographic context for a synthetic inversion demonstration.

## Synthetic density volume

The visible subsurface volume is not a scientific result and is not the
published PNNL inversion. It is a deterministic, procedurally generated field
of 881,664 voxels (`128 × 123 × 56`) designed only to demonstrate the appearance
and interaction of a high-resolution gravity inversion. Its caldera, ring,
intrusion, dike, fault, and background-density features are illustrative.

## Gravity-density inversion

Bonneville, A. (2016). *Newberry FORGE: 3D Gravity Density Model for Newberry
Volcano*. Pacific Northwest National Laboratory, Geothermal Data Repository.
DOI: [10.15121/1405035](https://doi.org/10.15121/1405035). Licensed under
[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).

The model supplies eight named frustum bodies with upper vertices, thickness,
and density anomaly in g/cm³. The compact browser asset retains every published
vertex for provenance and possible future comparison, but the current hero does
not render those bodies.

## Terrain and bathymetry

Bard, J. A., & Ramsey, D. W. (2016). *High-resolution digital elevation dataset
for Newberry Volcano and vicinity, Oregon, based on lidar survey of
August–September, 2010 and bathymetric survey of June, 2001*. U.S. Geological
Survey. DOI: [10.5066/F7J38QNV](https://doi.org/10.5066/F7J38QNV). USGS work
marked [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/).

The UTM GeoTIFF distributed with the NREL DEEPEN collection is cropped to the
gravity-model footprint with 1.5 km of context and resampled to a compact
`96 × 92` grid for browser rendering. Elevations are stored as rounded meters.
The renderer applies a hypsometric color ramp and computes hill shade from this
grid; the source data remain unchanged under `data/raw/` and are excluded from
version control.
