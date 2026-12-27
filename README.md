# Quorum

**Autonomous back-office operations that only act when independent agents agree.**

Quorum resolves operational tickets end to end, such as refunds, exchanges, cancellations and address changes. Each ticket goes to several independent agents. Each agent runs on a different model provider and works in its own copy-on-write fork of the business database. Quorum compares the *state changes* the agents propose, not their prose. A change is committed atomically only when the agents converge on the same canonical change and that change passes deterministic policy invariants. If they disagree, the ticket goes to a human with the exact points of divergence highlighted, and the human's decision becomes precedent memory for future tickets.

> Status: under active development for the Zyrelyx Global AI Hackathon (Dec 2026). See [docs/01-research-and-ideation.md](docs/01-research-and-ideation.md) for the research and the project-selection process.

## Third-party data

`data/retail/` contains the retail domain database, policy and tasks from [τ²-bench](https://github.com/sierra-research/tau2-bench) by Sierra Research, used under the MIT License (see `data/retail/LICENSE-tau2-bench`). The data is synthetic. The Quorum implementation in this repository is original work written for the hackathon.
