import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluate, dividendYield } from '../src/checker.js';
import { normalizeSymbol } from '../src/provider.js';

const q = (over = {}) => ({ symbol: '7203.T', name: 'トヨタ', price: 2500, forwardDividend: 100, trailingDividend: 90, earningsDate: null, ...over });
const now = new Date('2026-11-30T01:00:00Z'); // JST 2026-11-30 10:00

test('銘柄コードの正規化', () => {
  assert.equal(normalizeSymbol('7203'), '7203.T');
  assert.equal(normalizeSymbol(' 130a '), '130A.T');
  assert.equal(normalizeSymbol('aapl'), 'AAPL');
});

test('利回りは予想配当 / 株価、手入力が優先', () => {
  assert.equal(dividendYield({}, q()), 4);
  assert.equal(dividendYield({ customDividend: 125 }, q()), 5);
  assert.equal(dividendYield({}, q({ forwardDividend: null })), 3.6);
});

test('利回り目標: 達成した時だけ1回通知、外れたら再通知できる', () => {
  const item = { targetYield: 4 };
  let r = evaluate(item, q({ price: 2600 }), {}, now); // 3.85%
  assert.equal(r.events.length, 0);
  r = evaluate(item, q({ price: 2500 }), r.state, now); // 4.00%
  assert.deepEqual(r.events.map((e) => e.type), ['yield']);
  r = evaluate(item, q({ price: 2400 }), r.state, now); // still met
  assert.equal(r.events.length, 0);
  r = evaluate(item, q({ price: 2700 }), r.state, now); // no longer met
  r = evaluate(item, q({ price: 2450 }), r.state, now); // met again
  assert.deepEqual(r.events.map((e) => e.type), ['yield']);
});

test('株価の上限・下限', () => {
  const item = { priceBelow: 2400, priceAbove: 3000, notifyDividend: false };
  let r = evaluate(item, q({ price: 2399 }), {}, now);
  assert.deepEqual(r.events.map((e) => e.type), ['priceBelow']);
  r = evaluate(item, q({ price: 3000 }), r.state, now);
  assert.deepEqual(r.events.map((e) => e.type), ['priceAbove']);
});

test('増配・減配', () => {
  const item = {};
  let r = evaluate(item, q(), {}, now);
  assert.equal(r.events.length, 0); // No comparison on the first run
  r = evaluate(item, q({ forwardDividend: 110 }), r.state, now);
  assert.deepEqual(r.events.map((e) => e.type), ['dividendUp']);
  r = evaluate(item, q({ forwardDividend: 80 }), r.state, now);
  assert.deepEqual(r.events.map((e) => e.type), ['dividendDown']);
  r = evaluate({ notifyDividend: false }, q({ forwardDividend: 200 }), r.state, now);
  assert.equal(r.events.length, 0);
});

test('決算発表: 日程確定と当日', () => {
  const item = {};
  let r = evaluate(item, q(), {}, now);
  r = evaluate(item, q({ earningsDate: '2026-12-05' }), r.state, now);
  assert.deepEqual(r.events.map((e) => e.type), ['earningsScheduled']);
  r = evaluate(item, q({ earningsDate: '2026-12-05' }), r.state, now);
  assert.equal(r.events.length, 0);
  const day = new Date('2026-12-05T00:30:00Z');
  r = evaluate(item, q({ earningsDate: '2026-12-05' }), r.state, day);
  assert.deepEqual(r.events.map((e) => e.type), ['earningsToday']);
  r = evaluate(item, q({ earningsDate: '2026-12-05' }), r.state, day);
  assert.equal(r.events.length, 0);
});

test('日本語の会社名を取り出す', async () => {
  const { parseJapaneseName } = await import('../src/provider.js');
  assert.equal(parseJapaneseName('<title>トヨタ自動車(株)【7203】：株価・株式情報 - Yahoo!ファイナンス</title>'), 'トヨタ自動車');
  assert.equal(parseJapaneseName('<title>ＫＤＤＩ（株）【9433】：株価</title>'), 'KDDI');
  assert.equal(parseJapaneseName('<title>(株)三菱UFJフィナンシャル・グループ【8306】</title>'), '三菱UFJフィナンシャル・グループ');
  assert.equal(parseJapaneseName('<title>Yahoo!ファイナンス</title>'), null);
});
