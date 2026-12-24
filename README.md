# Lineup

**Suspect spans for AI agents.** Sentry shows you what your agent did. Lineup shows you which step made it do that.

An agent refunds an order it should have declined. The trace is green: every model call and tool call finished without an error. Somewhere in the context there is an old policy article, a note in the wrong field or a leftover prompt line, but reading the trace does not tell you which one mattered.

Lineup takes the failed model call out of the trace and asks the model again, many times, each time with one step taken away:

| Without this step, the agent… | Verdict |
| --- | --- |
| does the right thing | **culprit** |
| can no longer decide | **witness**: it needed this step |
| still does the wrong thing | **alibi** |

Steps that matter are taken apart further, down to a single field or sentence. If two steps say the same wrong thing, it finds both. If nobody did it, it says so, and lets you test a missing fact instead.

It only repeats the model's decision. **Tools are never executed**, so it is safe to point at an agent that moves money.

## Try it

You need Node 24 or newer and an OpenAI-compatible model server. The default is [LM Studio](https://lmstudio.ai) with Gemma 4 E4B:

```bash
npm install
lms server start
lms load google/gemma-4-e4b --identifier gemma-4-e4b
npm run demo
npm run serve    # http://127.0.0.1:4600
```

`npm run demo` runs a sample returns agent until it makes a mistake, then investigates the trace. No Sentry account is needed for this: spans are kept in `.lineup/`. To send them to Sentry as well, copy `.env.example` to `.env` and set `SENTRY_DSN`.

## Use it on your own agent

Your agent needs [Sentry Agent Tracing](https://docs.sentry.io/product/agents/getting-started/) with inputs and outputs recorded. Set `SENTRY_ORG`, `SENTRY_AUTH_TOKEN` (scope `org:read`) and the `LINEUP_*` model settings in `.env`, then:

```bash
npm run lineup -- run \
  --trace 5b5cedba2b6247929d17e245ad649188 \
  --bad issue_refund --good decline_return \
  --what-if lookup_order.days_since_delivery=45
```

`--bad` and `--good` describe the two outcomes:

| Outcome | Matches |
| --- | --- |
| `issue_refund` | the tool was called |
| `issue_refund(amount_usd!=89)` | the tool was called with such an argument (`= != > < >= <= ~`) |
| `text~/not covered/` | the reply matches the pattern |

`--what-if` adds a fact to a tool result (`tool.field=value`) or a line to the prompt (`system=…`) and replays that too, so you can check a fix against the real failure before you ship it.

Use the same model that made the decision. A different model can have different reasons.

## What it sends to Sentry

Lineup is traced as an agent of its own, *Lineup Detective*:

- one `invoke_agent` span per investigation, linked to the span it investigates
- one `execute_tool` span per experiment, with the counts in `lineup.good`, `lineup.bad` and `lineup.lost`
- one `chat` span per replay, without the repeated input, which Sentry already has
- one issue per culprit, titled `Suspect span: …`, grouped so that the same cause in many conversations is one issue

## How sure is it?

- The failure is replayed 20 times first. If it shows up in fewer than 3 of 10, Lineup declines to judge.
- Each step gets up to 8 replays. Promising ones are tested again with 20 **new** replays, so a lucky first round cannot convict.
- A step that is still wrong 4 times out of 4 gets a quick alibi. If nobody is convicted, those are replayed 8 more times before Lineup gives up, because bad luck can look like an alibi.
- A conviction needs a one-sided Fisher exact p-value below 0.01, corrected for the number of steps re-tested, and at least 30 points more right answers.
- If hiding a whole step helps but no part of it does, nobody is accused. The agent was probably right by default.

## Does it name the right step?

Measured on two sample agents with faults planted on purpose, using Gemma 4 E4B on a laptop with a 4 GB GPU. Each agent got 8 tries to fail per case.

| Final version | Cases | Agent did not fail | Too rare to judge | Judged | Right cause first | Second | Missed |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Expense claims | 10 | 2 | 0 | 8 | **5** | 0 | 3 |
| Shop returns, used while building | 12 | 1 | 1 | 10 | **7** | 1 | 2 |

This is a small benchmark. Read it as a sign that the method works, not as an accuracy figure.

**There was an earlier run** (`data/bench-first-run.json`): 5 of 7 first on expense claims, 8 of 9 on returns. Afterwards one of the expense cases showed that a guilty step could get an alibi from four unlucky replays. That was fixed and everything was run again. So only the first run is on expense cases the search had never seen, and only the second is on the code in this repository.

The misses in the final version:

- **`old-limit`, `narrow-tool`**: the right step was named, but as a pair with an innocent line of the system prompt. Many pairs are tried and the strongest one can get lucky. Check a pair before you act on it.
- **`two-limits`**: a flaw in the benchmark. The planted fault overwrote the only correct rule, so no removal could bring back the right answer. The same flaw in a returns case was fixed; this one is kept as written.
- **`stale-cache`**: a cached field said 12 days instead of 45. Without the field the agent refunded anyway. Lineup takes things away, so it cannot tell a wrong value from a missing one. `--what-if` with the correct value does: 20 of 20 right.
- **`over-escalation`**: the agent failed only about half the time, and the evidence was not strong enough to accuse anyone.

A typical investigation took about 210 replays, 150,000 tokens and 8 minutes. The slowest took 35 minutes: finding nobody guilty is the expensive answer, because every pair has to be checked. Every case is in `data/cases/` and in the viewer.

## Limits

- Lineup finds what the decision depended on, not what is wrong in your business. When today's date and an outdated article cause a mistake together, both are listed and you decide which one to fix.
- It explains one model call. If an earlier call went wrong first, investigate that one.
- It looks for single causes and pairs, not for groups of three or more.
- Inputs that were scrubbed or truncated before they reached Sentry are replayed that way.
- The benchmark numbers come from local copies of the spans. The query for reading a trace back was checked against live Sentry: model inputs came back unchanged.
- With the OpenAI integration of `@sentry/node` 11.29, Sentry kept the text of an answer and lost the tool calls next to it. Lineup recovers them from the tool spans, so trace your tools too. `src/telemetry.ts` shows how to send both.

## Related work

Causal replay of agent runs is an active field: [Causal Agent Replay](https://github.com/jaineet17/causal-agent-replay) ([paper](https://arxiv.org/abs/2606.08275)) and [Trajectory Causal Attribution](https://github.com/krishddd/Trajectory_Causal_Attribution) re-run whole trajectories from a chosen step. Lineup shares the idea of intervening instead of guessing. It differs in working from spans you already have, repeating only the one decision, and narrowing down to the field or sentence. No code was reused.

## Development

```bash
npm test             # the search, tested against scripted models
npm run typecheck
npm run bench        # every case with a known cause; hours on a small GPU
npm run build:site   # docs/index.html, a static copy of the viewer with all cases
npm run record:demo  # docs/demo.mp4
```

MIT licensed. Fernway and Northbeam are fictional.
