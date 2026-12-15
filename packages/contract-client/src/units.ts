/**
 * Exact decimal conversion helpers for Stellar and Soroban token amounts.
 *
 * Stellar assets use fixed-point decimal representations while Soroban
 * contracts store token quantities as scaled integers (`i128`). Converting
 * between the two using JavaScript `number` arithmetic can silently lose
 * precision, so every operation in this module is performed with `bigint`
 * and decimal-string parsing.
 *
 * @packageDocumentation
 */

/**
 * Default number of decimal places used by Stellar token amounts.
 *
 * A single stroop is `10^-7` of the base unit, so one whole token equals
 * `10_000_000` stroops.
 */
export const DEFAULT_TOKEN_DECIMALS = 7;

/**
 * Maximum number of decimal places accepted by {@link toStroops} and
 * {@link fromStroops}.
 *
 * Matches the standard 18-decimal precision ceiling across Soroban/ERC-20
 * compatible tokens while keeping scaled quantities inside Soroban `i128`
 * bounds.
 */
export const MAX_TOKEN_DECIMALS = 18;

/** Minimum value representable by a signed 128-bit Soroban `i128` integer. */
export const SOROBAN_I128_MIN = -(1n << 127n);

/** Maximum value representable by a signed 128-bit Soroban `i128` integer. */
export const SOROBAN_I128_MAX = (1n << 127n) - 1n;

/**
 * Maximum length of a decimal input string.
 *
 * This guards against pathological inputs while comfortably exceeding the
 * 39-digit range of a signed 128-bit integer plus decimal places.
 */
const MAX_DECIMAL_INPUT_LENGTH = 4_096;

/** Strict decimal string pattern (scientific notation strings are rejected). */
const STRICT_DECIMAL_PATTERN = /^([+-]?)(?:(\d+)(?:\.(\d*))?|\.(\d+))$/;

/** Pattern matching scientific notation strings so they fail with a clear message. */
const SCIENTIFIC_STRING_PATTERN =
  /^([+-]?)(?:(\d+)(?:\.(\d*))?|\.(\d+))[eE]([+-]?\d+)$/;

/** Pattern used solely for finite JavaScript `number` inputs via `String(amount)`. */
const NUMBER_DECIMAL_PATTERN =
  /^([+-]?)(?:(\d+)(?:\.(\d*))?|\.(\d+))(?:[eE]([+-]?\d+))?$/;

function assertValidDecimals(decimals: number): void {
  if (
    typeof decimals !== "number" ||
    !Number.isInteger(decimals) ||
    decimals < 0 ||
    decimals > MAX_TOKEN_DECIMALS
  ) {
    throw new Error(
      `decimals must be an integer between 0 and ${MAX_TOKEN_DECIMALS}`
    );
  }
}

function assertI128Range(value: bigint, label: string): void {
  if (value < SOROBAN_I128_MIN || value > SOROBAN_I128_MAX) {
    throw new Error(
      `${label} overflows Soroban i128 range (${SOROBAN_I128_MIN}..${SOROBAN_I128_MAX})`
    );
  }
}

/**
 * Converts a human-readable token amount into its scaled Soroban `i128` integer
 * representation.
 *
 * The conversion is exact: the input is parsed as a decimal string and scaled
 * strictly with `bigint` arithmetic, never through binary floating-point math.
 * Strings must be plain base-10 decimals (scientific notation strings are
 * rejected). Numbers are accepted for convenience, except non-finite values
 * and unsafe integers outside `Number.MAX_SAFE_INTEGER`.
 *
 * Fractional digits beyond `decimals` are allowed only when they are trailing
 * zeroes. Any value that cannot be represented without losing precision (a
 * sub-stroop amount) or that exceeds Soroban `i128` bounds throws an error.
 *
 * @param amount - Non-negative decimal amount, such as `"10.50"`, `10.5`, or
 *   `"10500000"`.
 * @param decimals - Number of decimal places used by the token. Defaults to
 *   {@link DEFAULT_TOKEN_DECIMALS} (`7`). Must be an integer in `0..18`.
 * @returns The amount scaled by `10^decimals` as a `bigint` within Soroban
 *   `i128` bounds.
 * @throws {Error} If the amount is negative, empty, malformed, a scientific
 *   notation string, not finite, has non-zero precision below `decimals`, or
 *   overflows Soroban `i128`.
 * @throws {Error} If `decimals` is not an integer between `0` and
 *   {@link MAX_TOKEN_DECIMALS} (`18`).
 *
 * @example
 * ```ts
 * toStroops("10.50"); // 105_000_000n
 * toStroops(10.5, 7); // 105_000_000n
 * toStroops("0.0000001"); // 1n
 * toStroops("1.2345678", 7); // 12_345_678n
 * ```
 */
export function toStroops(
  amount: string | number,
  decimals: number = DEFAULT_TOKEN_DECIMALS
): bigint {
  assertValidDecimals(decimals);

  let match: RegExpExecArray | null;
  if (typeof amount === "number") {
    if (!Number.isFinite(amount)) {
      throw new Error(`Token amount must be a finite number: ${amount}`);
    }
    if (Number.isInteger(amount) && !Number.isSafeInteger(amount)) {
      throw new Error(
        "Unsafe integer token amount; pass large values as strings to preserve precision"
      );
    }
    const text = String(amount).trim();
    match = NUMBER_DECIMAL_PATTERN.exec(text);
    if (!match) {
      throw new Error(`Invalid token amount: ${amount}`);
    }
  } else if (typeof amount === "string") {
    const text = amount.trim();
    if (text === "") {
      throw new Error("Invalid token amount: amount cannot be empty");
    }
    if (text.length > MAX_DECIMAL_INPUT_LENGTH) {
      throw new Error("Token amount is too long to convert safely");
    }
    if (SCIENTIFIC_STRING_PATTERN.test(text)) {
      throw new Error(
        `Invalid token amount (scientific notation strings are not supported): ${amount}`
      );
    }
    match = STRICT_DECIMAL_PATTERN.exec(text);
    if (!match) {
      throw new Error(`Invalid token amount: ${amount}`);
    }
  } else {
    throw new Error("Token amount must be a string or number");
  }

  const sign = match[1];
  const integerDigits = match[2] ?? "0";
  const fractionalDigits = match[3] ?? match[4] ?? "";
  const exponent = match[5] === undefined ? 0n : BigInt(match[5]);

  const coefficient = BigInt(integerDigits + fractionalDigits);
  if (sign === "-" && coefficient !== 0n) {
    throw new Error("Token amount cannot be negative");
  }
  if (coefficient === 0n) {
    return 0n;
  }

  const scale = BigInt(fractionalDigits.length) - exponent;
  const targetScale = BigInt(decimals);
  if (scale <= targetScale) {
    const shift = targetScale - scale;
    if (shift >= 39n) {
      throw new Error(
        `Token amount overflows Soroban i128 range (${SOROBAN_I128_MIN}..${SOROBAN_I128_MAX})`
      );
    }
    const scaled = coefficient * 10n ** shift;
    assertI128Range(scaled, "Token amount");
    return scaled;
  }

  const excessPlaces = scale - targetScale;
  if (excessPlaces > BigInt(MAX_DECIMAL_INPUT_LENGTH + 400)) {
    throw new Error("Token amount has sub-stroop precision");
  }
  const divisor = 10n ** excessPlaces;
  if (coefficient % divisor !== 0n) {
    throw new Error(
      `Token amount has more than ${decimals} decimal places (sub-stroop precision)`
    );
  }
  const scaled = coefficient / divisor;
  assertI128Range(scaled, "Token amount");
  return scaled;
}

/**
 * Formats a scaled integer token amount as an exact, human-readable decimal
 * string.
 *
 * Trailing fractional zeroes are removed, so `10_500_000n` becomes `"10.5"` at
 * the default seven decimal places. The output can be passed back to
 * {@link toStroops} without losing precision.
 *
 * @param amount - Non-negative scaled integer amount, as a Soroban `i128`
 *   value (`0n..SOROBAN_I128_MAX`).
 * @param decimals - Number of decimal places used by the token. Defaults to
 *   {@link DEFAULT_TOKEN_DECIMALS} (`7`). Must be an integer in `0..18`.
 * @returns The decimal string representation of `amount`.
 * @throws {Error} If `amount` is not a `bigint`, is negative, overflows Soroban
 *   `i128`, or if `decimals` is not an integer between `0` and
 *   {@link MAX_TOKEN_DECIMALS} (`18`).
 *
 * @example
 * ```ts
 * fromStroops(105_000_000n); // "10.5"
 * fromStroops(1n); // "0.0000001"
 * fromStroops(1_050n, 2); // "10.5"
 * ```
 */
export function fromStroops(
  amount: bigint,
  decimals: number = DEFAULT_TOKEN_DECIMALS
): string {
  if (typeof amount !== "bigint") {
    throw new Error("Scaled token amount must be a bigint");
  }
  if (amount < 0n) {
    throw new Error("Scaled token amount cannot be negative");
  }
  assertI128Range(amount, "Scaled token amount");
  assertValidDecimals(decimals);

  const digits = amount.toString().padStart(decimals + 1, "0");
  const integerPart = digits.slice(0, digits.length - decimals);
  const fractionalPart = digits
    .slice(digits.length - decimals)
    .replace(/0+$/, "");

  return fractionalPart === ""
    ? integerPart
    : `${integerPart}.${fractionalPart}`;
}
