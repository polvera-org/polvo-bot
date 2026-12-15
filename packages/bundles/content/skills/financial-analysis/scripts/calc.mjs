#!/usr/bin/env node
// Deterministic money calculator for the "Financial analysis" skill. Node built-ins only.
// Every command prints one JSON object on stdout. Bad input prints {"error": "..."} on stderr and
// exits 1; an unknown command or option exits 2. Run `node scripts/calc.mjs --help` for usage.

import { parseArgs } from "node:util";

const USAGE = `Usage (every command takes --currency CODE and --period LABEL, default "mo";
runway and unit-econ count months and take only --period mo; budget takes mo or yr):
  node scripts/calc.mjs runway      --cash N --burn N [--revenue 0]
  node scripts/calc.mjs unit-econ   --price N --cogs N --monthly-churn 0.04 [--cac 0]
  node scripts/calc.mjs price       --cogs N --margin 0.75
  node scripts/calc.mjs token-cost  --in-tokens N --out-tokens N --in-per-m N --out-per-m N
                                    [--cached-in-tokens 0 --cached-in-per-m 0] [--users 1]
  node scripts/calc.mjs budget      --item name:quantity:unit_cost [--item ...] [--users N]
  node scripts/calc.mjs npv         --rate 0.1 --flows -1000,500,500,500
  node scripts/calc.mjs scenarios   --price N --cogs N --users N [--fixed-cost 0]
                                    [--vary users|price] [--low 0.7] [--high 1.4]`;

const COMMANDS = new Set(["runway", "unit-econ", "price", "token-cost", "budget", "npv", "scenarios"]);

class InputError extends Error {}

const round = (v, d = 2) => (v === null ? null : Number(v.toFixed(d)));

function num(values, name, { required = true, fallback, min, max, minExclusive, maxExclusive, integer } = {}) {
  const raw = values[name];
  if (raw === undefined) {
    if (required && fallback === undefined) throw new InputError(`--${name} is required`);
    if (fallback === undefined) return undefined;
    return fallback;
  }
  const n = Number(raw);
  if (raw.trim() === "" || !Number.isFinite(n)) throw new InputError(`--${name} must be a number`);
  if (integer && !Number.isInteger(n)) throw new InputError(`--${name} must be a whole number`);
  if (min !== undefined && n < min) throw new InputError(`--${name} must be at least ${min}`);
  if (max !== undefined && n > max) throw new InputError(`--${name} must be at most ${max}`);
  if (minExclusive !== undefined && n <= minExclusive) throw new InputError(`--${name} must be more than ${minExclusive}`);
  if (maxExclusive !== undefined && n >= maxExclusive) throw new InputError(`--${name} must be less than ${maxExclusive}`);
  return n;
}

// Refuse a --period the command cannot honour, instead of mislabelling its figures.
function periodIn(v, allowed, message) {
  const period = v.period ?? "mo";
  if (!allowed.includes(period)) throw new InputError(`${message} (got --period ${period})`);
  return period;
}

function runway(v) {
  // Burn and revenue are per month: the answer is in months.
  periodIn(v, ["mo"], "runway counts months: pass monthly --burn and --revenue with --period mo");
  const cash = num(v, "cash", { min: 0 });
  const burn = num(v, "burn", { min: 0 });
  const revenue = num(v, "revenue", { fallback: 0, min: 0 });
  const net = burn - revenue;
  if (net <= 0) return { cash, gross_burn: burn, revenue, net_burn: round(net), runway_months: null, status: "cash_flow_positive" };
  const months = cash / net;
  return {
    cash, gross_burn: burn, revenue, net_burn: round(net),
    runway_months: round(months), runway_years: round(months / 12),
    status: cash === 0 ? "out_of_cash" : "burning",
  };
}

function unitEcon(v) {
  // Churn is monthly, so price and cost are per month and the lifetime is in months.
  periodIn(v, ["mo"], "unit-econ counts months from --monthly-churn: pass monthly --price and --cogs with --period mo");
  const price = num(v, "price", { minExclusive: 0 });
  const cogs = num(v, "cogs", { min: 0 });
  const churn = num(v, "monthly-churn", { minExclusive: 0, max: 1 });
  const cac = num(v, "cac", { fallback: 0, min: 0 });
  const gp = price - cogs;
  const life = 1 / churn;
  // With no gross profit a customer never earns back anything: no lifetime value, ratio or payback.
  const profitable = gp > 0;
  const ltv = profitable ? gp * life : null;
  return {
    price, cogs, cac,
    gross_profit_per_month: round(gp), gross_margin_pct: round((gp / price) * 100),
    monthly_churn_pct: round(churn * 100), avg_lifetime_months: round(life), ltv: round(ltv),
    ltv_to_cac: profitable && cac > 0 ? round(ltv / cac) : null,
    cac_payback_months: profitable && cac > 0 ? round(cac / gp) : null,
    ...(profitable ? {} : { ltv_note: "no gross profit: the price is not above the variable cost, so there is no lifetime value or payback" }),
  };
}

function price(v) {
  const cogs = num(v, "cogs", { min: 0 });
  const margin = num(v, "margin", { min: 0, maxExclusive: 1 });
  const p = cogs / (1 - margin);
  return { cogs, target_margin_pct: round(margin * 100), price: round(p), gross_profit: round(p - cogs) };
}

function tokenCost(v) {
  const perM = (tokens, rate) => (tokens / 1_000_000) * rate;
  const input = perM(num(v, "in-tokens", { min: 0 }), num(v, "in-per-m", { min: 0 }));
  const cached = perM(num(v, "cached-in-tokens", { fallback: 0, min: 0 }), num(v, "cached-in-per-m", { fallback: 0, min: 0 }));
  const output = perM(num(v, "out-tokens", { min: 0 }), num(v, "out-per-m", { min: 0 }));
  const users = num(v, "users", { fallback: 1, min: 1, integer: true });
  const total = input + cached + output;
  return {
    users,
    per_user_input_cost: round(input, 4), per_user_cached_cost: round(cached, 4),
    per_user_output_cost: round(output, 4), per_user_total_cost: round(total, 4),
    total_cost: round(total * users),
  };
}

function budget(v) {
  // The items cost this much per period; a year is twelve monthly periods or one yearly one.
  const period = periodIn(v, ["mo", "yr"], "budget needs --period mo or --period yr to give the cost per year");
  if (!v.item?.length) throw new InputError("--item is required (name:quantity:unit_cost)");
  const items = v.item.map((spec) => {
    const parts = spec.split(":");
    if (parts.length !== 3 || !parts[0].trim()) throw new InputError(`--item "${spec}" must be name:quantity:unit_cost`);
    const [name, q, u] = parts;
    const quantity = num({ q }, "q", { min: 0 });
    const unit = num({ u }, "u", { min: 0 });
    return { name: name.trim(), quantity, unit_cost: unit, cost: round(quantity * unit) };
  });
  const total = items.reduce((s, i) => s + i.quantity * i.unit_cost, 0);
  const users = num(v, "users", { required: false, min: 1, integer: true });
  return {
    items, total: round(total), total_per_year: round(period === "yr" ? total : total * 12),
    users: users ?? null, per_user: users ? round(total / users) : null,
  };
}

function npv(v) {
  const rate = num(v, "rate", { minExclusive: -1 });
  if (!v.flows) throw new InputError("--flows is required");
  const flows = v.flows.split(",").map((s) => (s.trim() === "" ? NaN : Number(s)));
  if (flows.some((n) => !Number.isFinite(n))) throw new InputError("--flows must be numbers separated by commas");
  const pvs = flows.map((cf, t) => cf / (1 + rate) ** t);
  // First period at which the running total is back at zero or above after having gone below zero.
  // A running total that never goes below zero has nothing to pay back.
  const dips = (series) => {
    let sum = 0;
    return series.some((x) => (sum += x) < 0);
  };
  const outlay = dips(flows);
  const payback = (series) => {
    let sum = 0;
    let below = false;
    for (let t = 0; t < series.length; t += 1) {
      sum += series[t];
      if (sum < 0) below = true;
      else if (below) return t;
    }
    return null;
  };
  return {
    rate, periods: flows.length, cash_flows: flows,
    present_values: pvs.map((x) => round(x)), npv: round(pvs.reduce((a, b) => a + b, 0)),
    undiscounted_sum: round(flows.reduce((a, b) => a + b, 0)),
    payback_period: payback(flows), discounted_payback_period: payback(pvs),
    ...(outlay ? {} : { payback_note: "the running total of flows never goes below zero: there is nothing to pay back" }),
  };
}

function scenarios(v) {
  const basePrice = num(v, "price", { min: 0 });
  const cogs = num(v, "cogs", { min: 0 });
  const baseUsers = num(v, "users", { min: 0, integer: true });
  const fixed = num(v, "fixed-cost", { fallback: 0, min: 0 });
  const vary = v.vary ?? "users";
  if (vary !== "users" && vary !== "price") throw new InputError("--vary must be users or price");
  const low = num(v, "low", { fallback: 0.7, min: 0, max: 1 });
  const high = num(v, "high", { fallback: 1.4, min: 1 });
  const rows = [["low", low], ["base", 1], ["high", high]].map(([label, mult]) => {
    const users = vary === "users" ? Math.round(baseUsers * mult) : baseUsers;
    const p = vary === "price" ? basePrice * mult : basePrice;
    const revenue = users * p;
    const gp = revenue - users * cogs;
    return {
      case: label, multiplier: mult, users, price: round(p),
      revenue: round(revenue), variable_cost: round(users * cogs), gross_profit: round(gp),
      gross_margin_pct: revenue > 0 ? round((gp / revenue) * 100) : null, net_after_fixed: round(gp - fixed),
    };
  });
  const unit = basePrice - cogs;
  // Each user adds the unit contribution: with none, no number of users covers the costs.
  return {
    vary, fixed_cost: fixed, unit_contribution: round(unit),
    breakeven_users: unit > 0 ? round(fixed / unit) : null,
    ...(unit > 0 ? {} : { breakeven_note: "no break-even: the price is not above the variable cost, so every user loses money" }),
    scenarios: rows,
  };
}

const RUN = { runway, "unit-econ": unitEcon, price, "token-cost": tokenCost, budget, npv, scenarios };

// parseArgs reads "--flows -1000,..." as two options; join a flag with a negative value first
// ("-5", "-.5" and "-0.5" alike).
function joinNegatives(argv) {
  const out = [];
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i].startsWith("--") && /^-[\d.]/.test(argv[i + 1] ?? "")) {
      out.push(`${argv[i]}=${argv[i + 1]}`);
      i += 1;
    } else out.push(argv[i]);
  }
  return out;
}

function main(argv) {
  const [cmd, ...rest] = argv;
  if (!cmd || cmd === "--help" || cmd === "-h") {
    console.log(USAGE);
    return 0;
  }
  const fail = (code, message) => {
    console.error(JSON.stringify({ error: message }));
    return code;
  };
  if (!COMMANDS.has(cmd)) return fail(2, `unknown command "${cmd}"; run with --help`);
  const str = { type: "string" };
  let values;
  try {
    ({ values } = parseArgs({
      args: joinNegatives(rest),
      options: Object.fromEntries([
        ...["cash", "burn", "revenue", "price", "cogs", "cac", "monthly-churn", "margin", "in-tokens", "out-tokens", "in-per-m",
          "out-per-m", "cached-in-tokens", "cached-in-per-m", "users", "rate", "flows", "fixed-cost", "vary", "low", "high",
          "currency", "period"].map((k) => [k, str]),
        ["item", { type: "string", multiple: true }],
      ]),
    }));
  } catch (err) {
    return fail(2, err.message);
  }
  try {
    const out = RUN[cmd](values);
    const warnings = values.currency ? [] : ["no --currency given: name the currency of every figure"];
    console.log(JSON.stringify({ command: cmd, currency: values.currency ?? null, period: values.period ?? "mo", ...out, ...(warnings.length ? { warnings } : {}) }, null, 2));
    return 0;
  } catch (err) {
    if (err instanceof InputError) return fail(1, err.message);
    throw err;
  }
}

process.exit(main(process.argv.slice(2)));
