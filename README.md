# Target & Biomarker Exploration Portal V2

[![DOI](https://zenodo.org/badge/DOI/10.5281/zenodo.16742136.svg)](https://doi.org/10.5281/zenodo.16742136)

## Table of Contents

- [About](#about)
- [Getting Started](#getting-started)
- [Citation](#citation)
- [Changelog](#changelog)
- [License](#license)

## About

We present a novel web-based bio-informatics tool designed to facilitate the identification of novel therapeutic targets and biomarkers for drug discovery. The tool integrates multi-omics datasets rooted in human genetics and utilizes experimentally validated protein-protein interaction (PPI) networks to perform genome-wide analyses of proteins that physically interact with genes responsible for disease phenotypes. A key feature of this tool is its real-time large-scale data processing capability, enabled by its efficient architecture and cloud-based framework. Additionally, the tool incorporates an integrated large language model (LLM) to assist scientists in exploring biological insights from the generated network and multi-omics data. The LLM enhances the interpretation and exploration of complex biological relationships, offering a more interactive and intuitive analysis experience. This integration of multi-omics data, PPI networks, and AI-driven exploration provides a powerful framework for accelerating the discovery of novel drug targets and biomarkers.

## Getting Started

For the system structure, project responsibilities, research workflows, and inferred requirements, see the [architecture and workflow guide](docs/architecture/README.md).

TBEP runs as a set of Docker containers (frontend, NestJS backend, Neo4j, ClickHouse, Redis, GSEA, graph backend and an optional ToolUniverse MCP service). Everything is installed by `./setup.sh` and checked by `./verify.sh`.

**See [DEPLOYMENT.md](DEPLOYMENT.md)** for the full guide: prerequisites, env files, install and verify, and troubleshooting (including the manual Neo4j / ClickHouse data load, export and import steps).

## Citation

TBEP is published at [Zenodo](https://doi.org/10.5281/zenodo.16742136) as [![DOI](https://zenodo.org/badge/DOI/10.5281/zenodo.16742136.svg)](https://doi.org/10.5281/zenodo.16742136)

To cite:

> Bhupesh Dewangan. (2025). Target and Biomarker Exploration Portal for Drug Discovery. Zenodo. https://doi.org/10.5281/zenodo.16742136

## Changelog

A complete changelog can be found on [website](https://tbep.missouri.edu/docs/CHANGELOG) or on [github](https://github.com/mizzoudbl/tbep-frontend/blob/main/content/CHANGELOG.mdx).

## License

Shield: [![CC BY-NC 4.0][cc-by-nc-shield]][cc-by-nc]

This work is licensed under a
[Creative Commons Attribution-NonCommercial 4.0 International License][cc-by-nc].

[![CC BY-NC 4.0][cc-by-nc-image]][cc-by-nc]

[cc-by-nc]: https://creativecommons.org/licenses/by-nc/4.0/
[cc-by-nc-image]: https://licensebuttons.net/l/by-nc/4.0/88x31.png
[cc-by-nc-shield]: https://img.shields.io/badge/License-CC%20BY--NC%204.0-lightgrey.svg
