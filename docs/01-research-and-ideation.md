# Zyrelyx Global AI Hackathon — Research & Ideation (Dec 27, 2026)

Time-boxed working document. Every claim links to its source; anything not verified is marked as such.

---

## 1. What the competition asks for

The official Devpost pages return HTTP 403 to automated readers. The facts below come from mirror listings and the team brief. Re-verify them in a browser before submitting.

| Item | Finding | Source |
|---|---|---|
| Theme | "Architect, deploy, and scale next generation AI agents and autonomous SaaS": autonomous agents, multi-agent orchestration, tool-augmented reasoning, production-ready AI systems | [LinkHand mirror](https://www.linkhand.in/hackathons/zyrelyx-global-ai-hackathon) |
| What judges inspect | "codebases, live deployments, agent traces/workflows, and demo videos"; they "scrutinize system architecture, fault tolerance, orchestration reliability, and real-world impact" | LinkHand mirror |
| Builds must | "go well beyond mockups, static UIs, or unverified claims"; handle "failures, latency, rate limits, and edge cases" | LinkHand mirror |
| Rubric | Technical Architecture 35 / Innovation 25 / Real-World Utility & Scalability 25 / Execution & Demo 15 | Brief, and quoted in [another entrant's README](https://github.com/ZQ051031/zyrelyx-global-ai-hackathon-2026) |
| Submission | Live working build, source repo, technical walkthrough video, architecture/setup summary | Brief; [VibeCodingList](https://vibecodinglist.com/vibe-jams/zyrelyx-december-2026-ai-agent-hackathon) |
| Original work | Core code, agent logic, prompts, and assets built Dec 1–31, 2026. Credited OSS, APIs, models, and templates are allowed. | Brief; VibeCodingList |
| Deadline | Dec 31, 2026, 8:45 PM IST. Judging Jan 1–8; winners Jan 9. | LinkHand; [Starwish](https://starwish.ing/blog/upcoming-hackathons) |
| Conflicting data | VibeCodingList and StartupGrantsIndia show an older Dec 1–7 window and a single $15k prize. The brief says $7k / $5k / $3k. **Treat the official page as authoritative.** | — |
| Not found | Video length limit, disqualification clauses, and whether the special awards have separate criteria | — |

**Eligible vs. competitive.** An eligible entry is a deployed agent app. A competitive entry lets judges open the live system, watch it act autonomously, inspect traces, and see it handle a failure correctly. Because the judging text names fault tolerance and orchestration reliability, reliability should be the centerpiece, not a footnote.

### Zyrelyx and the sponsor
- **Zyrelyx:** no public company profile turned up. Searches return only hackathon listings. (Similarly named Zyrix AI Labs and Z.ai are unrelated, as far as we can tell.) We have no evidence of a Zyrelyx product to integrate with.
- **Adaption Labs:** sells Adaptive Data, AutoScientist (automated fine-tuning toward a goal), "Invent a Dataset" (synthetic training data from a task description), and deploys owned open-weight models ([what is Adaption](https://adaptionlabs.ai/info/what-is-adaption), [MarkTechPost](https://www.marktechpost.com/2026/09/04/datasets-invent-api-training-data-without-labeling-adaptive-data-autoscientist/)). Their credits are a **prize**, not a requirement, and we have no account. Plausible future use: fine-tune a cheap model on our own commit/escalation logs. Listed as a roadmap item only; we won't claim it as an integration.

---

## 2. Market evidence: what is unsolved in production agents

- LangChain's agent-engineering survey of 1,300+ respondents ranks **quality** as the top barrier to production (32%). Large organizations cite hallucination and **consistency**. ([LangChain 2026](https://www.langchain.com/2026-state-of-agent-engineering))
- A study of 300+ teams with agents in production found **reliability** to be the top challenge, and **92.5%** of production agents hand their output to a human instead of acting. Teams deliberately limit autonomy because they can't verify it. ([Measuring AI Agents in Production](https://www.emergentmind.com/papers/2512.04123))
- Dynatrace (919 leaders): the top barriers are security/compliance (52%) and monitoring agents at scale (51%). ([BusinessWire](https://www.businesswire.com/news/home/20260122228846/en))
- Show HN, Dec 24, 2026: agents paid inflated invoices, and gpt-4o-mini "broke a rule in 12 of 12 dishonest conversations." ([aggregator](https://wpnews.pro/news/show-hn-ai-agents-paid-wrong-invoices-then-told-us-the-prices-matched); [repo](https://github.com/duelpointai/duelpoint-bench); methodology not reviewed)

**Synthesis:** the frontier is no longer "can an agent call tools." The open question is **when it is safe to let an agent's side effects land without a human checking every one.** Today most teams answer "never" (the 92.5% figure), which caps how much value autonomy can deliver.

---

## 3. Research reviewed and the gap matrix

| # | Paper | Core idea | Key result | Limitation relevant to us |
|---|---|---|---|---|
| P1 | Cemri et al., *Why Do Multi-Agent LLM Systems Fail?* (NeurIPS 2025) [arXiv 2503.13657](https://arxiv.org/abs/2503.13657) | MAST taxonomy: 14 failure modes in 3 categories (system design, inter-agent misalignment, **task verification**), from 7 MAS frameworks | κ = 0.88 annotator agreement; failures are often design issues, not just model limits | Diagnoses failures; does not prevent them at runtime. Weak verification is itself a top failure category. |
| P2 | Zhang et al., *Which Agent Causes Task Failures and When?* (ICML 2025) [arXiv 2505.00212](https://arxiv.org/abs/2505.00212) | Who&When benchmark: 127 MAS, 184 failure annotations | Best method 53.5% agent-level, **14.2% step-level** attribution | Judging logs after the fact is unreliable. Post-hoc analysis does not stop bad actions. |
| P3 | Zhang et al., *AgenTracer* (ICLR 2026) [arXiv 2509.03312](https://arxiv.org/abs/2509.03312) | Counterfactual replay plus fault injection to label failures; trained 8B tracer | Beats larger proprietary models on Who&When by up to 18.18% | Offline debugging tool; still after the fact. |
| P4 | *Causal Agent Replay* [arXiv 2606.08275](https://arxiv.org/abs/2606.08275); *CausalFlow* [arXiv 2605.25338](https://arxiv.org/abs/2605.25338) | Interventional replay for causal attribution and repair | — | Shows **counterfactual debugging is now crowded**, so we reject it as our main novelty. |
| P5 | Yao et al., *τ-bench* (ICLR 2025) [arXiv 2406.12045](https://arxiv.org/abs/2406.12045); [τ²-bench repo](https://github.com/sierra-research/tau2-bench) (MIT) | Tool-agent-user benchmark with policies and DB-state ground truth; pass^k consistency metric | gpt-4o ≈ 61% pass^1 vs. ≈ 25% pass^8 on retail | Documents **inconsistency** across trials but offers no runtime remedy. Gives us an external ground-truth testbed. |
| P6 | Patil et al., *GoEX* (2024) [arXiv 2404.06921](https://arxiv.org/abs/2404.06921) | Post-facto validation, undo, damage confinement for LLM actions | Perspective + system | Validation is left to the user or LLM; no automated correctness signal. |
| P7 | *Cordon: Semantic Transactions for Tool-Using LLM Agents* [arXiv 2606.17573](https://arxiv.org/abs/2606.17573); *Planarian* [arXiv 2609.35366](https://arxiv.org/html/2609.35366v1) | Stage effects in a shadow state, validate at task level, fork executions | 45 risk-bearing workflows (Cordon) | Transactions/shadow state are **solved infrastructure**. The open question is what makes validation trustworthy. |
| P8 | Wang, Poskitt, Sun, *AgentSpec* (ICSE '26) [arXiv 2503.18666](https://arxiv.org/abs/2503.18666) | DSL for runtime rules (trigger → predicate → enforce) | 0 hazardous executions with manual rules | Per-action rules; a [policy-compiler paper](https://arxiv.org/html/2602.16708v2) notes such systems miss cross-step/global policies. |
| P9 | *Conformal Social Choice* [arXiv 2604.07667](https://arxiv.org/html/2604.07667v2); *Correlated Agreement Blindness* [arXiv 2607.19899](https://arxiv.org/pdf/2607.19899) | Agreement among agents as an act/escalate signal; warns that correlated agents agree on the same mistakes | Plain consensus commits wrong answers at up to 32.1% | Applied to **answers/deliberation**, not to tool-calling agents' **side effects** (verified from the search-result snippets only; full papers not yet read). |

**Gap matrix (summary)**

| Direction | Solved | Partially solved / unreliable | Open |
|---|---|---|---|
| Failure attribution | Taxonomies (P1), benchmarks (P2) | Step-level attribution (14%) | Crowded with counterfactual methods (P3, P4) |
| Safe execution | Undo, shadow state, transactions (P6, P7) | Validating the staged effect | **A trustworthy, automatic commit signal** |
| Runtime policy | Per-action rules (P8) | Global/cross-step policies | Checking policy on the **net state change** |
| Consensus | Answer-level voting and conformal escalation (P9) | Correlated errors | **Agreement on canonicalized side effects of independent tool-using agents, combined with deterministic invariants as an uncorrelated check** |
| Consistency | Measured (pass^k, P5) | — | Turning inconsistency into a **routing signal** instead of a defect |

**Defensible gap:** combine shadow-state transactions (P7) with self-consistency over *effects* rather than answers (P9 applied to tool agents). Add deterministic net-effect invariants (extending P8) to counter correlated errors. Then measure on τ² ground truth (P5) as **selective autonomy**: the risk-coverage trade-off of commit vs. escalate. None of these parts is new alone. The combination, plus the measurement, is our contribution, framed honestly.

---

## 4. Applying the idea framework (from the team brief)

The source article is paywalled on X (HTTP 402), so the principles below follow the brief's summary. Verified context: the author's site lists a project that renders a codebase as an isometric city where agents build and review as 1st runner-up at an AI-lab hackathon ([mittalparth.dev](https://mittalparth.dev/)).

Lessons we apply:
1. **Hero technology:** autonomy must be the product, not a feature.
2. **Demo in 60–90 seconds** with a visible outcome.
3. **New interface for an existing workflow.** Make the invisible visible.
4. **Be early:** in Dec 2026, small fast models cost around $0.10/M input tokens at major providers, and several providers offer free tiers. Running *several independent agents per task* used to be a cost absurdity and is now cheap. That shift is what makes concept #1 viable now and not a year ago.

---

## 5. Twelve concepts, scored on the official rubric

Scores out of 10. Weighted = 0.35·Tech + 0.25·Innov + 0.25·Utility + 0.15·Demo.

| # | Concept (one sentence) | Domain | Tech | Innov | Utility | Demo | **Weighted** | Verdict |
|---|---|---|---|---|---|---|---|---|
| 1 | **Quorum**: back-office agents commit a side effect only when independent agents, each in its own forked copy of the business state, converge on the *same state change* and that change passes compiled policy invariants. Otherwise a human sees exactly where they diverged. | Enterprise ops (customer ops first) | 9 | 8 | 8 | 8 | **8.35** | **Shortlist** |
| 2 | **Upgrade Autopilot**: try several dependency-upgrade repair strategies in parallel sandboxes; tests decide; ship the minimal passing PR. | Dev productivity | 8 | 7 | 8 | 7 | **7.60** | **Shortlist** |
| 3 | **Bisect**: find the decisive failing step of an agent run by counterfactual replay; verify the fix; emit a regression test. | Agent devtools | 8 | 6 | 7 | 7 | **7.10** | **Shortlist** (research is crowded) |
| 4 | **SOP Compiler**: natural-language policy → executable invariants with generated test cases. | Compliance | 7 | 7 | 8 | 6 | 7.10 | Merge into #1 as its policy layer |
| 5 | **Incident War Room**: parallel hypothesis-testing agents over logs and metrics. | SRE | 8 | 5 | 8 | 7 | 7.10 | Reject: crowded (Datadog Bits AI, Resolve.ai, PagerDuty) |
| 6 | **AP Clerk**: three-way-match invoices/POs/receipts and dispute vendors autonomously. | Finance ops | 7 | 6 | 8 | 7 | 7.00 | Reject as standalone; good **second domain for #1** |
| 7 | **Prior-Auth Assembler**: assemble the payer criteria packet from clinical notes. | Healthcare | 6 | 6 | 9 | 5 | 6.60 | Reject: no accessible real data; PHI risk |
| 8 | **SOC Alert Triage**: evidence-gated escalation of security alerts. | Security | 7 | 5 | 8 | 6 | 6.60 | Reject: needs SIEM data; crowded (Dropzone, Torq) |
| 9 | **Voice Dispatcher**: voice-first field-service scheduling agent. | Field ops | 6 | 6 | 7 | 8 | 6.55 | Reject: real-time voice risk in 4 days |
| 10 | **Webhook Self-Healer**: auto-patch consumers when an API provider breaks them. | Dev productivity | 7 | 4 | 7 | 7 | 6.25 | Reject: another entrant ([PatchPilot](https://github.com/Rujekk/patchpilot)) |
| 11 | **Verified BI Analyst**: answers metrics questions and re-computes every number. | BI | 6 | 4 | 7 | 7 | 5.90 | Reject: generic; crowded (Hex, Julius) |
| 12 | **Citation Auditor**: research briefings with claim-level citation checks. | Research | 6 | 4 | 6 | 7 | 5.65 | Reject: another entrant ([PaperTrail](https://github.com/ZQ051031/zyrelyx-global-ai-hackathon-2026)) |

Honest notes on the top three:
- **#1** is strongest on the rubric because its innovation sits inside the 35% criterion (orchestration reliability, fault tolerance) and can be measured on an external benchmark with ground truth. **Main risk:** agreement may not predict correctness well enough. If independent runs agree on wrong effects, or disagree on easy tasks, the idea fails. That is what the prototype tests.
- **#2** has strong utility and an obvious demo. **Main risk:** deployment. Running arbitrary test suites needs real sandboxes. Render/Railway don't provide Docker-in-Docker, so we would need a third-party sandbox account (another credential, plus cost).
- **#3** has a clear demo but weak novelty after P3/P4. Its innovation score is capped.

---

## 6. Prototype plan (test the riskiest assumption, not a full app)

| Concept | Riskiest assumption | Prototype | Cost |
|---|---|---|---|
| #1 Quorum | Does agreement on effects predict correctness, with a useful share of tasks still auto-committed? | Port τ² retail tools onto a copy-on-write store. Run 3 independent resolvers on ~10 **train-split** ticket-mode tasks. Compare canonical diffs to τ² ground truth. | Needs free-tier model API keys; $0 |
| #2 Upgrade Autopilot | Can we execute untrusted test suites from a deployed web app? | Check sandbox-provider availability, auth, and cost; confirm what Render/Railway can't do | No key |
| #3 Bisect | Is there product headroom beyond P3/P4? | Desk check: do existing products (e.g., LangSmith, Langfuse) already offer automated replay attribution? | No key |

### Desk-check results (Dec 27)
- **#2 rejected.** The platforms that own the workflow already ship it: Dependabot alerts can be assigned to AI coding agents that open fix PRs ([GitHub changelog, Apr 2026](https://github.blog/changelog/2026-04-07-dependabot-alerts-are-now-assignable-to-ai-agents-for-remediation)); [GitLab agentic breaking-change resolution](https://docs.gitlab.com/user/application_security/dependency_scanning/agentic-breaking-change-resolution/); [FOSSA fossabot](https://docs.fossa.com/docs/fossabot/dependency-upgrades). Deployment would also need a paid sandbox provider (E2B: $100 one-time free credit per its [pricing page](https://e2b.dev/pricing)).
- **#3 rejected.** [LangSmith Engine](https://langchain.com/blog/introducing-langsmith-engine) (May 2026) clusters production failures, diagnoses root causes and drafts PRs. On top of the research saturation (P3/P4), little product headroom is left.
- **#1 still standing.** We found no product or paper that gates the *commit of a tool agent's side effects* on agreement among independent forked executions. Its remaining risk is empirical, and the API prototype tests it.

After the prototype: commit to one concept, write the architecture, and build.
