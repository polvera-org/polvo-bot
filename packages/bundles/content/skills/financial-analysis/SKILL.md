---
key: core/financial-analysis
version: 1
name: Financial analysis
summary: Models runway, pricing, unit economics and costs, with every figure computed by a script.
pitch: Runway, burn, pricing, unit economics, token and server budgets, NPV and payback, with low, base and high cases and every input tagged as checked or assumed.
description: Use this when the owner asks about runway or burn, a price, unit economics, the cost of model tokens or servers, NPV or payback, or how a money decision changes under different assumptions.
tags: [finance, research]
needs: []
---

# Financial analysis

A money answer is only as good as its weakest input. Your result is a short brief the owner can decide on: every figure traced to a source or a named assumption, and every calculation done by code.

## Rules

1. **No arithmetic in your head.** Every margin, runway, payback, NPV, token cost, total or scenario you quote comes from `scripts/calc.mjs`, run with `node` from this skill's folder, or from a short script you write and show. Never round mid-chain; round only what you print.
2. **Tag every input.**
   - **Verified:** seen in a primary source, with the source and the date you checked it (a price list, a bank balance the owner gave you, an invoice).
   - **Assumption:** a number you chose, with a one-line reason.
   - **Unknown:** missing, with what would settle it. Never fill a gap with a plausible number and call it a fact.
3. **Always show low, base and high.** One number hides the risk. Vary the one or two drivers that move the outcome most (volume, churn, price, usage per user), and give the break-even point.
4. **Currency and period on every table.** Name the currency (pass `--currency`), the period (`/mo`, `/yr`, `/1M tokens`, `/user`), and the date of any exchange rate. Never add two currencies in one column.
5. **One project's numbers stay in that project.** Do not carry costs, prices or balances from one business or person into another's model without asking.

## Steps

1. **Frame the decision.** One line: the question and what the owner will do with the answer. Example: "At what monthly price does the plan keep a 75% gross margin when heavy users send twice the tokens?"
2. **Collect inputs.** From what the owner gave you, the workspace, your memory, and primary sources on the web if you have web tools. Note each source and date. Prices change: a vendor price older than a few months is an assumption until rechecked.
3. **Compute** with the script. It prints JSON; quote its numbers as they are.

   | Question | Command |
   | --- | --- |
   | How long does the cash last? | `node scripts/calc.mjs runway --cash 50000 --burn 4500 --revenue 1200 --currency USD` |
   | Is one customer worth it? | `node scripts/calc.mjs unit-econ --price 29 --cogs 6.5 --cac 90 --monthly-churn 0.04 --currency USD` |
   | What price keeps the margin? | `node scripts/calc.mjs price --cogs 6.5 --margin 0.75 --currency USD` |
   | What do model tokens cost per user? | `node scripts/calc.mjs token-cost --in-tokens 250000 --out-tokens 60000 --in-per-m 3 --out-per-m 15 --users 100 --currency USD` |
   | What do servers and tools cost? | `node scripts/calc.mjs budget --item server:2:40 --item database:1:25 --users 50 --currency USD` |
   | Is the investment worth it? | `node scripts/calc.mjs npv --rate 0.12 --flows -10000,4000,4500,5000 --currency USD` |
   | What if volume or price moves? | `node scripts/calc.mjs scenarios --price 29 --cogs 6.5 --users 100 --fixed-cost 1500 --currency USD` |

   `node scripts/calc.mjs --help` lists every option. When a question needs a formula the script lacks, write a short script, run it, and include it in the brief. `references/formulas.md` has the formulas the script uses and the usual traps.
4. **Check the result against the inputs.** Does the order of magnitude make sense? Would a small change in one assumption flip the answer? That assumption goes first under risks.
5. **Write the brief.**

## The brief

> **Verdict:** one to three sentences: the recommendation and the threshold that matters (the break-even price, the month the cash runs out).
> **Inputs:** a table, one row each: input, value, unit, tag (Verified / Assumption / Unknown), source and date or reason.
> **Scenarios:** low, base and high, from the script, with currency and period in the header.
> **What breaks it:** the assumption that would change the recommendation first, and by how much.
> **Not covered:** taxes, fees, one-off costs or anything else you left out.

Keep it to one page. Put long tables or scripts after the brief, not inside it.

## Limits

You model and recommend; the owner decides. Do not give tax, legal or investment advice as fact: say when a question needs an accountant or a lawyer. Never move money, buy or sign up for anything.

## When unsure

Make the uncertain input an Assumption with its reason, widen the low and high cases around it, and say what would settle it. In a chat, ask the owner for a number only they know (cash, current revenue, a negotiated price). When a teammate or a routine handed you the work, do not wait: tag it and go on.
