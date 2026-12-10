/**
 * Exact Kuwaiti Dinar (KWD) integer-fils arithmetic utilities.
 *
 * 1 KWD = 1,000 fils. Storing/accumulating monetary values as integer fils
 * eliminates IEEE-754 floating-point drift (e.g., 0.1 + 0.2 !== 0.3) and
 * guarantees double-entry Trial Balance reconciliation (Debits === Credits)
 * to the exact 0.001 KWD fils.
 */

export const FILS_PER_KWD = 1000;

/**
 * Converts a KWD decimal (string or number) to signed integer fils (rounded half-away-from-zero).
 */
export const toFils = (value) => {
  if (value === null || value === undefined || value === "") return 0;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return 0;
    const sign = value < 0 ? -1 : 1;
    // Small epsilon avoids binary float representation glitches like 1.005 * 1000 = 1004.9999999999999
    return sign * Math.round(Math.abs(value) * FILS_PER_KWD + 1e-9);
  }
  const str = String(value).trim();
  if (!str) return 0;
  const num = Number(str);
  if (!Number.isFinite(num)) return 0;
  const sign = num < 0 ? -1 : 1;
  return sign * Math.round(Math.abs(num) * FILS_PER_KWD + 1e-9);
};

/**
 * Converts integer fils back to a KWD JS number with exact 3-decimal representation.
 */
export const fromFils = (fils) => {
  const n = Math.trunc(Number(fils) || 0);
  if (n === 0) return 0;
  return n / FILS_PER_KWD;
};

/**
 * Formats integer fils as a fixed 3-decimal KWD string (e.g. "125.500").
 */
export const formatFils = (fils) => fromFils(fils).toFixed(3);

/**
 * Rounds any KWD amount to exact 3 decimal places via integer fils.
 */
export const roundKwd = (value) => fromFils(toFils(value));

/**
 * Sums an array of KWD values (or numbers/strings) using exact integer fils.
 * Returns integer fils.
 */
export const sumToFils = (values = []) => {
  let total = 0;
  for (const v of values) {
    total += toFils(v);
  }
  return total;
};

/**
 * Computes exact line gross amount in fils: meters * pricePerMeter * quantity.
 */
export const computeLineGrossFils = (meters, pricePerMeter, quantity = 1) => {
  const m = Number(meters) || 0;
  const p = Number(pricePerMeter) || 0;
  const q = Math.max(1, parseInt(quantity, 10) || 1);
  if (m <= 0 || p <= 0) return 0;
  return toFils(m * p * q);
};

/**
 * Computes exact IAS 2 Weighted Average Cost per meter (returned in KWD, 3 decimals)
 * when merging incoming fabric meters into an existing inventory batch.
 *
 * Edge cases:
 * - If existing stock has 0 meters (e.g., previously Sold Out), adopts incoming cost.
 * - If incoming cost is 0 and existing cost > 0, preserves existing cost (avoids accidental wipeout).
 * - If both have positive meters and costs, computes (oldM * oldCost + incM * incCost) / (oldM + incM).
 */
export const computeWeightedAverageCost = (
  existingMeters,
  existingCostPerMeter,
  incomingMeters,
  incomingCostPerMeter,
) => {
  const oldM = Math.max(0, Number(existingMeters) || 0);
  const oldC = Math.max(0, Number(existingCostPerMeter) || 0);
  const incM = Math.max(0, Number(incomingMeters) || 0);
  const incC = Math.max(0, Number(incomingCostPerMeter) || 0);

  if (incM <= 0) return roundKwd(oldC);
  if (oldM <= 0) return roundKwd(incC);
  if (incC <= 0 && oldC > 0) return roundKwd(oldC);
  if (oldC <= 0 && incC > 0) return roundKwd(incC);

  const totalMeters = oldM + incM;
  if (totalMeters <= 0) return 0;
  return roundKwd((oldM * oldC + incM * incC) / totalMeters);
};
