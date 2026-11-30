// Checks alert conditions. evaluate() is a pure function, which keeps it easy to test.

export function annualDividend(item, quote) {
  if (item.customDividend != null && item.customDividend !== '') return Number(item.customDividend);
  return quote.forwardDividend ?? quote.trailingDividend ?? null;
}

export function dividendYield(item, quote) {
  const d = annualDividend(item, quote);
  if (d == null || !quote.price) return null;
  // Round to 4 decimal places so floating-point error does not make "exactly 3.6%" fall short of the target
  return Math.round((d / quote.price) * 1e6) / 1e4;
}

function jstToday(now) {
  return new Date(now.getTime() + 9 * 3600e3).toISOString().slice(0, 10);
}

const fmt = (n, digits = 0) => Number(n).toLocaleString('ja-JP', { maximumFractionDigits: digits, minimumFractionDigits: digits });

/**
 * @returns {{ events: {type,title,body}[], state: object }}
 * Price and yield conditions notify only once, when they change from "not met" to "met".
 * After the condition stops being met, they can notify again.
 */
export function evaluate(item, quote, prevState = {}, now = new Date()) {
  const state = { ...prevState, met: { ...(prevState.met ?? {}) } };
  const events = [];
  const label = item.name || quote.name || item.symbol;
  const y = dividendYield(item, quote);
  const price = quote.price;

  const conds = [
    {
      key: 'yield',
      enabled: item.targetYield != null && item.targetYield !== '',
      met: () => y != null && y >= Number(item.targetYield),
      title: `${label} 利回り${fmt(y, 2)}%`,
      body: `配当利回りが目標の${fmt(item.targetYield, 2)}%以上になりました（株価 ${fmt(price)}円）`,
    },
    {
      key: 'priceBelow',
      enabled: item.priceBelow != null && item.priceBelow !== '',
      met: () => price != null && price <= Number(item.priceBelow),
      title: `${label} 株価${fmt(price)}円`,
      body: `株価が目標の${fmt(item.priceBelow)}円以下になりました（利回り ${y != null ? fmt(y, 2) + '%' : '—'}）`,
    },
    {
      key: 'priceAbove',
      enabled: item.priceAbove != null && item.priceAbove !== '',
      met: () => price != null && price >= Number(item.priceAbove),
      title: `${label} 株価${fmt(price)}円`,
      body: `株価が目標の${fmt(item.priceAbove)}円以上になりました`,
    },
  ];

  for (const c of conds) {
    if (!c.enabled) { delete state.met[c.key]; continue; }
    const isMet = c.met();
    if (isMet && !state.met[c.key]) events.push({ type: c.key, title: c.title, body: c.body });
    state.met[c.key] = isMet;
  }

  // Dividend raised or cut (company forecast changed)
  const div = quote.forwardDividend ?? quote.trailingDividend;
  if (item.notifyDividend !== false && div != null) {
    if (state.lastDividend != null && div !== state.lastDividend) {
      const up = div > state.lastDividend;
      events.push({
        type: up ? 'dividendUp' : 'dividendDown',
        title: `${label} ${up ? '増配' : '減配'}`,
        body: `年間配当予想が ${fmt(state.lastDividend, 2)}円 → ${fmt(div, 2)}円 に変わりました`,
      });
    }
    state.lastDividend = div;
  }

  // Earnings date: notify when it is announced or changed, and on the day itself
  if (item.notifyEarnings !== false && quote.earningsDate) {
    const today = jstToday(now);
    if (quote.earningsDate !== state.earningsDate && quote.earningsDate >= today && state.initialized) {
      events.push({
        type: 'earningsScheduled',
        title: `${label} 決算発表日`,
        body: `決算発表予定日: ${quote.earningsDate}`,
      });
    }
    if (quote.earningsDate === today && state.earningsDayNotified !== today) {
      events.push({ type: 'earningsToday', title: `${label} 本日決算発表`, body: '今日は決算発表予定日です' });
      state.earningsDayNotified = today;
    }
    state.earningsDate = quote.earningsDate;
  }

  state.initialized = true;
  state.lastPrice = price;
  state.lastYield = y;
  state.checkedAt = now.toISOString();
  return { events, state };
}
