# Formulas and traps

The formulas `scripts/calc.mjs` uses, so you can explain a number and spot a wrong input. Read this before you build a model by hand.

## Keep three blocks apart

1. **Inputs you checked:** a balance the owner gave you, a vendor's price list with its date, real revenue and spend.
2. **Assumptions:** conversion, churn, tokens per user, growth. Each with a one-line reason.
3. **Outputs:** computed by the script from the two blocks above, never typed in.

## Formulas

| Measure | Formula | Command |
| --- | --- | --- |
| Net burn | monthly spend − monthly revenue. At zero or below there is no runway limit. | `runway` |
| Runway (months) | cash ÷ net burn, from monthly figures (`runway` refuses any `--period` but `mo`) | `runway` |
| Gross profit per unit | price − variable cost per unit | `unit-econ` |
| Gross margin | (price − variable cost) ÷ price | `unit-econ` |
| Average lifetime (months) | 1 ÷ monthly churn | `unit-econ` |
| Lifetime value (simple) | gross profit per month × lifetime; none when gross profit is zero or below | `unit-econ` |
| CAC payback (months) | acquisition cost ÷ gross profit per month; none when gross profit is zero or below. `unit-econ` takes monthly figures only (`--period mo`) | `unit-econ` |
| Price for a target margin | variable cost ÷ (1 − margin) | `price` |
| Token cost per user | in ÷ 1M × input rate + cached ÷ 1M × cached rate + out ÷ 1M × output rate | `token-cost` |
| Budget | Σ quantity × unit cost; per year × 12 with `--period mo` (the default), × 1 with `--period yr`, any other period refused; ÷ users for per user | `budget` |
| NPV | Σ flow_t ÷ (1 + rate)^t, t from 0 (flow_0 is usually the outlay, negative) | `npv` |
| Payback period | first period where the running total of flows is back at zero or above after going below zero; the discounted one uses present values. None when the running total never goes below zero | `npv` |
| Break-even volume | fixed cost ÷ (price − variable cost); none when price is not above variable cost | `scenarios` |

Rules of thumb, not laws: a subscription business often aims for lifetime value at least 3 times acquisition cost and payback within 12 months. Say "rule of thumb" when you use one.

## Model tokens

- Output tokens usually cost several times input tokens. Price both.
- An agent loop sends the whole conversation again on every turn: tokens per task grow with the number of turns, not with the length of the answer. Measure a real task when you can.
- Cached input is cheaper only when the provider's cache applies; count it separately and only when the price list says so.
- Model prices change often. Recheck the price list and date it.

## Servers and tools

- Split fixed costs (a server, a plan with a flat fee) from costs that grow per user or per call. Fixed costs go in `--fixed-cost` of `scenarios`; per-user costs go in `--cogs`.
- Include the small items people forget: backups, domains, email sending, monitoring, payment fees.
- A free tier is a price of zero up to a limit. Write the limit down as an input.

## Common traps

- Lifetime value or payback computed on revenue instead of gross profit.
- Two currencies in one table, or a conversion with no dated rate.
- Monthly and yearly figures mixed in one column.
- A base case shown alone, with no break-even and no downside.
- Churn entered as a percentage (4) where the script wants a fraction (0.04).
- A vendor price quoted from memory instead of the current price list.
