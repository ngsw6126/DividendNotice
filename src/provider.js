// Quote providers.
// Every provider returns this shape:
// { symbol, name, price, currency, forwardDividend, trailingDividend, earningsDate (YYYY-MM-DD | null) }

const UA = 'Mozilla/5.0 (compatible; dividend-alert/1.0)';

// Turn a 4-digit Japanese stock code into a Yahoo Finance symbol (7203 -> 7203.T).
export function normalizeSymbol(input) {
  const s = String(input).trim().toUpperCase();
  if (/^\d{4}$/.test(s) || /^\d{3}[A-Z]$/.test(s)) return `${s}.T`;
  return s;
}

function toDate(unixSec) {
  if (!unixSec) return null;
  // Use JST
  return new Date((unixSec + 9 * 3600) * 1000).toISOString().slice(0, 10);
}

// ---- Yahoo Finance ----
// quoteSummary needs a cookie and a crumb. If it fails, we fall back to the chart API (price and past dividends only).
class YahooProvider {
  constructor() {
    this.cookie = null;
    this.crumb = null;
  }

  async ensureCrumb() {
    if (this.crumb) return;
    const r1 = await fetch('https://fc.yahoo.com', { headers: { 'User-Agent': UA }, redirect: 'manual' });
    const setCookie = r1.headers.getSetCookie?.() ?? [r1.headers.get('set-cookie')].filter(Boolean);
    this.cookie = setCookie.map((c) => c.split(';')[0]).join('; ');
    const r2 = await fetch('https://query2.finance.yahoo.com/v1/test/getcrumb', {
      headers: { 'User-Agent': UA, Cookie: this.cookie },
    });
    if (!r2.ok) throw new Error(`crumb ${r2.status}`);
    this.crumb = (await r2.text()).trim();
  }

  async summary(symbol) {
    await this.ensureCrumb();
    const url = `https://query2.finance.yahoo.com/v10/finance/quoteSummary/${encodeURIComponent(symbol)}` +
      `?modules=price,summaryDetail,calendarEvents&crumb=${encodeURIComponent(this.crumb)}`;
    const res = await fetch(url, { headers: { 'User-Agent': UA, Cookie: this.cookie } });
    if (res.status === 401 || res.status === 403) this.crumb = null; // Get a new crumb next time
    if (!res.ok) throw new Error(`quoteSummary ${res.status}`);
    const json = await res.json();
    const r = json.quoteSummary?.result?.[0];
    if (!r) throw new Error('銘柄が見つかりません');
    const sd = r.summaryDetail ?? {};
    const pr = r.price ?? {};
    const earn = r.calendarEvents?.earnings?.earningsDate?.[0]?.raw;
    return {
      symbol,
      name: pr.longName || pr.shortName || symbol,
      price: pr.regularMarketPrice?.raw ?? sd.previousClose?.raw ?? null,
      currency: pr.currency ?? 'JPY',
      forwardDividend: sd.dividendRate?.raw ?? null,
      trailingDividend: sd.trailingAnnualDividendRate?.raw ?? null,
      earningsDate: toDate(earn),
    };
  }

  async chart(symbol) {
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=1y&interval=1d&events=div`;
    const res = await fetch(url, { headers: { 'User-Agent': UA } });
    if (!res.ok) throw new Error(`chart ${res.status}`);
    const json = await res.json();
    const r = json.chart?.result?.[0];
    if (!r) throw new Error('銘柄が見つかりません');
    const divs = Object.values(r.events?.dividends ?? {});
    const trailing = divs.length ? divs.reduce((a, d) => a + d.amount, 0) : null;
    return {
      symbol,
      name: r.meta.longName || r.meta.shortName || symbol,
      price: r.meta.regularMarketPrice ?? null,
      currency: r.meta.currency ?? 'JPY',
      forwardDividend: null,
      trailingDividend: trailing,
      earningsDate: null,
    };
  }

  async getQuote(symbol) {
    try {
      return await this.summary(symbol);
    } catch (e) {
      if (e.message === '銘柄が見つかりません') throw e;
      return await this.chart(symbol);
    }
  }
}

// ---- For testing and demos: prices move randomly over time ----
class MockProvider {
  constructor() {
    this.base = {
      '7203.T': { name: 'トヨタ自動車', price: 2800, div: 90 },
      '8306.T': { name: '三菱UFJフィナンシャル・グループ', price: 1800, div: 64 },
      '9433.T': { name: 'KDDI', price: 2500, div: 75 },
      '2914.T': { name: '日本たばこ産業', price: 4300, div: 200 },
      '8058.T': { name: '三菱商事', price: 2900, div: 100 },
    };
  }

  async getQuote(symbol) {
    const b = this.base[symbol] ?? { name: `${symbol}（デモ）`, price: 1000, div: 30 };
    // Swing within ±8% on a cycle of a few minutes
    const t = Date.now() / 60000;
    const wobble = 1 + 0.08 * Math.sin(t + symbol.length);
    const earnings = new Date(Date.now() + 9 * 3600e3 + 14 * 86400e3).toISOString().slice(0, 10);
    return {
      symbol,
      name: b.name,
      price: Math.round(b.price * wobble),
      currency: 'JPY',
      forwardDividend: b.div,
      trailingDividend: b.div,
      earningsDate: earnings,
    };
  }
}

// Japanese company name (Japanese stocks only). Read from the title of the Yahoo!ファイナンス (Japan) page.
// Example title: "トヨタ自動車(株)【7203】：株価・株式情報 - Yahoo!ファイナンス" → "トヨタ自動車"
export function parseJapaneseName(html) {
  const m = String(html).match(/<title[^>]*>\s*([^<【]+?)\s*【[0-9A-Z]{4}】/);
  if (!m) return null;
  const name = m[1]
    .normalize('NFKC') // Convert full-width letters and digits to half-width (ＫＤＤＩ → KDDI)
    .replace(/&amp;/g, '&')
    .replace(/[（(]株[）)]/g, '')
    .replace(/^株式会社\s*|\s*株式会社$/g, '')
    .trim();
  return name || null;
}

export async function fetchJapaneseName(symbol) {
  if (!/^[0-9]{3}[0-9A-Z]\.T$/.test(symbol)) return null;
  const res = await fetch(`https://finance.yahoo.co.jp/quote/${encodeURIComponent(symbol)}`, {
    headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36', 'Accept-Language': 'ja' },
  });
  if (!res.ok) return null;
  return parseJapaneseName(await res.text());
}

export function createProvider(kind = process.env.PROVIDER) {
  return kind === 'mock' ? new MockProvider() : new YahooProvider();
}
