import assert from "node:assert";
import { test, describe } from "node:test";
import {
  DEFAULT_TOKEN_DECIMALS,
  MAX_TOKEN_DECIMALS,
  SOROBAN_I128_MAX,
  SOROBAN_I128_MIN,
  fromStroops,
  toStroops,
} from "./units";

describe("toStroops", () => {
  test("uses seven decimal places by default", () => {
    assert.strictEqual(DEFAULT_TOKEN_DECIMALS, 7);
    assert.strictEqual(MAX_TOKEN_DECIMALS, 18);
    assert.strictEqual(toStroops("10.50"), 105_000_000n);
    assert.strictEqual(toStroops(10.5), 105_000_000n);
    assert.strictEqual(toStroops("1"), 10_000_000n);
    assert.strictEqual(toStroops("0"), 0n);
    assert.strictEqual(toStroops("0.0000001"), 1n);
    assert.strictEqual(toStroops("0.00000010"), 1n);
    assert.strictEqual(toStroops("1.23000000"), 12_300_000n);
  });

  test("supports custom decimal places up to 18 decimals", () => {
    assert.strictEqual(toStroops("10.50", 2), 1_050n);
    assert.strictEqual(toStroops("10", 0), 10n);
    assert.strictEqual(toStroops("10.0", 0), 10n);
    assert.throws(() => toStroops("10.5", 0), /sub-stroop/);
    assert.strictEqual(
      toStroops("1.234567890123456789", 18),
      1_234_567_890_123_456_789n
    );
    assert.strictEqual(toStroops("0.000000000000000001", 18), 1n);
    assert.strictEqual(
      toStroops("1.00000000000000000000", 18),
      1_000_000_000_000_000_000n
    );
    assert.strictEqual(toStroops("1", MAX_TOKEN_DECIMALS), 10n ** 18n);
    assert.throws(() => toStroops("0.0000000000000000001", 18), /sub-stroop/);
  });

  test("handles small finite JavaScript numbers while rejecting scientific notation strings", () => {
    assert.strictEqual(toStroops(1e-7), 1n);
    for (const sci of ["1e-7", "1.5e-6", "1.23e2", "123e-6", "1E18", "1e10001"]) {
      assert.throws(() => toStroops(sci), /Invalid token amount.*scientific notation/i);
    }
  });

  test("rejects sub-stroop precision and malformed amounts", () => {
    assert.throws(() => toStroops("0.00000001"), /sub-stroop/);
    assert.throws(() => toStroops("1.23456789"), /sub-stroop/);
    assert.throws(() => toStroops(0.00000001), /sub-stroop/);

    for (const invalid of ["", " ", "abc", "1.2.3", ".", "1e", "1e+", "0x10", "1,000", "--1"]) {
      assert.throws(() => toStroops(invalid), /Invalid token amount/);
    }
    assert.throws(() => toStroops("-1"), /negative/);
    assert.throws(() => toStroops(-1), /negative/);
    assert.throws(() => toStroops("-0.0000001"), /negative/);
  });

  test("rejects non-finite and unsafe numeric inputs", () => {
    assert.throws(() => toStroops(Number.NaN), /finite/);
    assert.throws(() => toStroops(Number.POSITIVE_INFINITY), /finite/);
    assert.throws(() => toStroops(Number.NEGATIVE_INFINITY), /finite/);
    assert.throws(() => toStroops(Number.MAX_SAFE_INTEGER + 1), /Unsafe integer/);
    assert.throws(() => toStroops(1e21), /Unsafe integer/);
  });

  test("rejects invalid decimal settings", () => {
    for (const badDecimals of [-1, 1.5, 19, MAX_TOKEN_DECIMALS + 1, Number.NaN, Number.POSITIVE_INFINITY]) {
      assert.throws(() => toStroops("1", badDecimals), /decimals/);
    }
  });

  test("enforces exact Soroban i128 boundary and rejects overflow without precision loss", () => {
    assert.strictEqual(SOROBAN_I128_MAX, (1n << 127n) - 1n);
    assert.strictEqual(SOROBAN_I128_MIN, -(1n << 127n));

    assert.strictEqual(toStroops(SOROBAN_I128_MAX.toString(), 0), SOROBAN_I128_MAX);
    assert.throws(() => toStroops((SOROBAN_I128_MAX + 1n).toString(), 0), /i128/i);
    assert.throws(() => toStroops(SOROBAN_I128_MAX.toString(), 7), /i128/i);

    assert.strictEqual(
      toStroops("17014118346046923173168730371588.4105727", 7),
      SOROBAN_I128_MAX
    );
    assert.throws(
      () => toStroops("17014118346046923173168730371588.4105728", 7),
      /i128/i
    );

    assert.strictEqual(
      toStroops("170141183460469231731.687303715884105727", 18),
      SOROBAN_I128_MAX
    );
    assert.throws(
      () => toStroops("170141183460469231731.687303715884105728", 18),
      /i128/i
    );

    assert.strictEqual(
      toStroops("9999999999999999999999999999999.1234567", 7),
      9_999_999_999_999_999_999_999_999_999_999_123_456_7n
    );
    assert.strictEqual(toStroops("000000000000000000000000000000001"), 10_000_000n);
  });
});

describe("fromStroops", () => {
  test("formats scaled integers with trailing zeroes removed", () => {
    assert.strictEqual(fromStroops(0n), "0");
    assert.strictEqual(fromStroops(1n), "0.0000001");
    assert.strictEqual(fromStroops(10n), "0.000001");
    assert.strictEqual(fromStroops(10_000_000n), "1");
    assert.strictEqual(fromStroops(105_000_000n), "10.5");
    assert.strictEqual(fromStroops(12_345_678n), "1.2345678");
    assert.strictEqual(fromStroops(10_000_001n), "1.0000001");
  });

  test("supports custom decimal places up to 18 decimals", () => {
    assert.strictEqual(fromStroops(1_050n, 2), "10.5");
    assert.strictEqual(fromStroops(42n, 0), "42");
    assert.strictEqual(fromStroops(1n, 18), "0.000000000000000001");
    assert.strictEqual(
      fromStroops(1_234_567_890_123_456_789n, 18),
      "1.234567890123456789"
    );
    assert.strictEqual(fromStroops(10n ** 18n, MAX_TOKEN_DECIMALS), "1");
  });

  test("round-trips i128 boundary values exactly", () => {
    const vectors = [
      0n,
      1n,
      9n,
      10n,
      99_999_999n,
      100_000_001n,
      SOROBAN_I128_MAX,
    ];
    for (const value of vectors) {
      assert.strictEqual(toStroops(fromStroops(value)), value);
      assert.strictEqual(toStroops(fromStroops(value, 18), 18), value);
    }
  });

  test("rejects negative, i128-overflowing, or non-bigint values and invalid decimals", () => {
    assert.throws(() => fromStroops(-1n), /negative/);
    assert.throws(() => fromStroops(SOROBAN_I128_MIN), /negative/);
    assert.throws(() => fromStroops(SOROBAN_I128_MIN - 1n), /negative/);
    assert.throws(() => fromStroops(SOROBAN_I128_MAX + 1n), /i128/i);
    assert.throws(() => fromStroops(1 as never), /bigint/);
    for (const badDecimals of [-1, 1.5, 19, MAX_TOKEN_DECIMALS + 1, Number.NaN]) {
      assert.throws(() => fromStroops(1n, badDecimals), /decimals/);
    }
  });
});
