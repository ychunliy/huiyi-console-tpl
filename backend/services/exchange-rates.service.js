const SOURCE = 'Frankfurter';
const LATEST_URL = 'https://api.frankfurter.dev/v2/rates?base=USD';
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const MAX_AGE = 7 * DAY;
const RETRY_DELAY = 5 * 60 * 1000;

const quoteDay = now => Math.floor((now + 8 * HOUR) / DAY) * DAY;

function isRecent(date, today) {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const ms = Date.parse(date + 'T00:00:00Z');
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === date &&
    ms <= today && today - ms < MAX_AGE;
}

function parseRates(payload, today) {
  if (!Array.isArray(payload)) return null;
  const quotes = new Map();
  // Latest quotes may have different reference dates, e.g. during local holidays.
  for (const row of payload) {
    if (row?.base !== 'USD' || typeof row.quote !== 'string' || !/^[A-Z]{3}$/.test(row.quote) ||
      row.quote === 'USD' || !Number.isFinite(row.rate) || row.rate <= 0 || !isRecent(row.date, today)) continue;
    if (!quotes.has(row.quote) || row.date > quotes.get(row.quote).date) {
      quotes.set(row.quote, { date: row.date, rate: row.rate });
    }
  }
  return quotes.size ? quotes : null;
}

function createRateReader({ fetchRates = (...args) => fetch(...args), now = Date.now } = {}) {
  let cached = null, nextAttempt = 0, inFlight = null;
  let refreshFailed = false;
  return async function readExchangeRates() {
    if (!inFlight && now() >= nextAttempt) {
      const started = now();
      inFlight = Promise.resolve().then(async () => {
        try {
          const response = await fetchRates(LATEST_URL, {
            redirect: 'error',
            signal: AbortSignal.timeout(4000)
          });
          if (response.status === 429) {
            refreshFailed = true;
            nextAttempt = started + HOUR;
            return;
          }
          const parsed = response.ok && parseRates(await response.json(), quoteDay(now()));
          if (!parsed) throw new Error('Invalid FX snapshot');
          // Reject regressions rather than presenting an older quote as an update.
          for (const [code, previous] of cached ?? []) {
            if (parsed.has(code) && previous.date > parsed.get(code).date && isRecent(previous.date, quoteDay(now()))) {
              throw new Error('FX quote date regressed');
            }
          }
          cached = parsed;
          refreshFailed = false;
          nextAttempt = started + HOUR;
        } catch {
          refreshFailed = true;
          nextAttempt = started + RETRY_DELAY;
        }
      }).finally(() => { inFlight = null; });
    }
    await inFlight;
    const today = quoteDay(now());
    const current = [...(cached ?? [])].filter(([, { date }]) => isRecent(date, today));
    if (!current.length) return { source: SOURCE, status: 'unavailable' };
    return {
      source: SOURCE,
      status: refreshFailed ? 'stale' : 'fresh',
      rates: Object.freeze({ USD: 1, ...Object.fromEntries(current.map(([code, { rate }]) => [code, rate])) }),
      dates: Object.freeze(Object.fromEntries(current.map(([code, { date }]) => [code, date])))
    };
  };
}

// Use decimal arithmetic and round converted orders to 14 decimal places,
// matching the B2B order precision. The screen rounds only for display.
const SCALE = 14n;
const FACTOR = 10n ** SCALE;

function decimalFraction(value) {
  const match = String(value).trim().match(/^\+?(\d*)(?:\.(\d*))?(?:e([+-]?\d+))?$/i);
  if (!match || (!match[1] && !match[2])) return null;
  const digits = BigInt(match[1] + (match[2] || ''));
  if (digits === 0n) return [0n, 1n];
  const scale = (match[2]?.length || 0) - Number(match[3] || 0);
  if (Math.abs(scale) > 400) return null;
  return scale < 0 ? [digits * 10n ** BigInt(-scale), 1n] : [digits, 10n ** BigInt(scale)];
}

function createConverter(rates, target) {
  const fractions = new Map();
  function rate(code) {
    if (!fractions.has(code)) {
      const value = rates?.[code];
      fractions.set(code, Number.isFinite(value) && value > 0 ? decimalFraction(value) : null);
    }
    return fractions.get(code);
  }
  return (amount, from) => {
    if (from === target) return amount;
    if (Number(amount) === 0) return '0';
    const value = decimalFraction(amount);
    const sourceRate = rate(from), targetRate = rate(target);
    if (!value || !sourceRate || !targetRate) return null;
    const denominator = value[1] * sourceRate[0] * targetRate[1];
    const numerator = value[0] * sourceRate[1] * targetRate[0] * FACTOR;
    const scaled = (numerator + denominator / 2n) / denominator;
    const converted = `${scaled / FACTOR}.${String(scaled % FACTOR).padStart(Number(SCALE), '0')}`;
    return Number.isFinite(Number(converted)) ? converted : null;
  };
}

module.exports = { SOURCE, createConverter, createRateReader, readExchangeRates: createRateReader() };
