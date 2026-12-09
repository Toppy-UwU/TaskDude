# Third-party notices

TaskDude itself is licensed under the MIT License (see `LICENSE`).
It bundles or installs the following third-party components, each under its own license.

## Bundled in this repository (`app/static/vendor/`)

| Component | Version | License | License file |
|---|---|---|---|
| [SortableJS](https://github.com/SortableJS/Sortable) | 1.15.7 | MIT | `app/static/vendor/SORTABLE-LICENSE` |
| [Nunito](https://github.com/googlefonts/nunito) variable font, packaged by [Fontsource](https://fontsource.org) | 5.3.0 | SIL Open Font License 1.1 | `app/static/vendor/fonts/NUNITO-LICENSE` |
| Patrick Hand font (Patrick Wagesreiter), packaged by [Fontsource](https://fontsource.org), latin 400 | 5.3.1 | SIL Open Font License 1.1 | `app/static/vendor/fonts/PATRICK-HAND-LICENSE` |

The Nunito and Patrick Hand fonts are used unmodified. Under the OFL they may be bundled with software but not sold on their own.

## Installed at build time (`requirements.lock`, not stored in this repository)

| Package | Version | License |
|---|---|---|
| fastapi | 0.165.0 | MIT |
| starlette | 1.10.0 | BSD-3-Clause |
| uvicorn | 0.54.0 | BSD-3-Clause |
| pydantic | 2.13.5 | MIT |
| pydantic_core | 2.46.5 | MIT |
| anyio | 4.16.0 | MIT |
| h11 | 0.16.0 | MIT |
| click | 8.5.1 | BSD-3-Clause |
| idna | 3.21 | BSD-3-Clause |
| opentelemetry-api | 1.46.1 | Apache-2.0 |
| typing_extensions | 4.16.0 | PSF-2.0 |
| typing-inspection | 0.4.5 | MIT |
| annotated-types | 0.8.0 | MIT |
| annotated-doc | 0.0.7 | MIT |

Their full license texts ship inside each installed package (`site-packages/<name>-<version>.dist-info/`).
The Docker base image (`python:3.13-slim`, Debian) contains further OS packages under their own licenses.
