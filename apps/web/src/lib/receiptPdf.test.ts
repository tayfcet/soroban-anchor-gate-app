import assert from "node:assert";
import { describe, test } from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  RECEIPT_BRAND,
  RECEIPT_DISCLAIMER,
  ReceiptPDF,
  buildReceiptPdf,
  formatReceiptTimestamp,
  isStellarAddress,
  receiptFileName,
  truncateStellarAddress,
  validateReceipt,
  wrapText,
  type ReceiptTransaction,
} from "../components/ReceiptPDF";

const MOCK: ReceiptTransaction = {
  transactionHash:
    "9f2c1b7d4e6a8c0d2f4b6a8c0e2d4f6a8b0c2e4d6f8a0b2c4d6e8f0a2b4c6d8e",
  timestamp: "2026-11-20T10:15:00.000Z",
  payer: "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
  beneficiary: "GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB",
  anchorId: "anchor-ngn-001",
  amount: "1250.0000000",
  token: "USDC",
  feePaid: "0.0001000",
  escrowId: "42",
  network: "Stellar Testnet",
};

function pdfText(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("latin1");
}

describe("ReceiptPDF document structure", () => {
  test("emits a well-formed single-page PDF", () => {
    const text = pdfText(buildReceiptPdf(MOCK));
    assert.ok(text.startsWith("%PDF-1.4"));
    assert.ok(text.trimEnd().endsWith("%%EOF"));
    assert.ok(text.includes("/Count 1"));
    assert.ok(text.includes("/MediaBox"));
  });

  test("every xref offset points at its object", () => {
    const text = pdfText(buildReceiptPdf(MOCK));
    const xrefStart = text.lastIndexOf("xref\n0 ");
    assert.ok(xrefStart > 0);

    const header = text.slice(xrefStart).split("\n");
    const count = Number(header[1].split(" ")[1]);
    assert.strictEqual(count, 8);

    // header: ["xref", "0 <count>", free entry (object 0), object 1, ...]
    for (let id = 1; id < count; id++) {
      const entry = header[2 + id];
      const offset = Number(entry.slice(0, 10));
      assert.ok(
        text.startsWith(`${id} 0 obj`, offset),
        `xref entry ${id} does not point at object ${id}`
      );
    }
  });

  test("records the content length matching the stream body", () => {
    const text = pdfText(buildReceiptPdf(MOCK));
    const declared = Number(/\/Length (\d+)/.exec(text)?.[1]);
    const body = text.slice(text.indexOf("stream\n") + "stream\n".length, text.indexOf("endstream"));
    assert.strictEqual(declared, body.length);
  });
});

describe("ReceiptPDF content", () => {
  test("includes branding, settlement details, and the transaction proof", () => {
    const text = pdfText(buildReceiptPdf(MOCK));
    assert.ok(text.includes(RECEIPT_BRAND));
    assert.ok(text.includes("Escrow Settlement Receipt"));
    assert.ok(text.includes(MOCK.transactionHash));
    assert.ok(text.includes(MOCK.payer));
    assert.ok(text.includes(MOCK.beneficiary));
    assert.ok(text.includes(MOCK.anchorId));
    assert.ok(text.includes("1250.0000000 USDC"));
    assert.ok(text.includes("2026-11-20 10:15:00 UTC"));
    assert.ok(text.includes("anchor-ngn-001"));
  });

  test("includes the legal disclaimer", () => {
    const text = pdfText(buildReceiptPdf(MOCK));
    assert.ok(text.includes("LEGAL DISCLAIMER"));
    assert.ok(text.includes("not a licensed money transmitter"));
    assert.ok(text.includes(RECEIPT_DISCLAIMER.slice(0, 40)));
  });

  test("omits optional rows that were not provided", () => {
    const text = pdfText(
      buildReceiptPdf({ ...MOCK, feePaid: undefined, escrowId: undefined, network: undefined })
    );
    assert.ok(!text.includes("FEES PAID"));
    assert.ok(!text.includes("ESCROW ID"));
  });

  test("escapes parentheses and strips non-ASCII characters", () => {
    const text = pdfText(buildReceiptPdf({ ...MOCK, anchorId: "(G)ABC\\", payer: "Ünicode" }));
    assert.ok(text.includes("\\(G\\)ABC\\\\"));
    assert.ok(text.includes("?nicode"));
  });
});

describe("ReceiptPDF validation", () => {
  test("accepts a complete transaction", () => {
    assert.deepStrictEqual(validateReceipt(MOCK), []);
  });

  test("reports every missing required field", () => {
    const errors = validateReceipt({});
    assert.strictEqual(errors.length, 6);
    assert.ok(errors.some((error) => error.includes("transaction hash")));
    assert.ok(errors.some((error) => error.includes("timestamp")));
  });

  test("rejects a receipt with an unparseable timestamp", () => {
    assert.ok(
      validateReceipt({ ...MOCK, timestamp: "not-a-date" }).some((error) =>
        error.includes("timestamp")
      )
    );
    assert.strictEqual(formatReceiptTimestamp("not-a-date"), "");
  });

  test("throws instead of producing a corrupt document", () => {
    assert.throws(
      () => buildReceiptPdf({ ...MOCK, transactionHash: "" }),
      /Cannot build receipt PDF/
    );
  });
});

describe("ReceiptPDF helpers", () => {
  test("derives a filename from the transaction hash", () => {
    assert.strictEqual(
      receiptFileName(MOCK),
      "soroban-anchor-receipt-9f2c1b7d4e6a.pdf"
    );
    assert.strictEqual(receiptFileName({ ...MOCK, transactionHash: "" }), "soroban-anchor-receipt-escrow.pdf");
  });

  test("wraps long text on word boundaries", () => {
    const lines = wrapText("one two three four five", 9);
    assert.deepStrictEqual(lines, ["one two", "three", "four five"]);
    assert.deepStrictEqual(wrapText("", 10), []);
  });

  test("hard-breaks unbroken 56-character Stellar C... and G... addresses within maxChars", () => {
    const contractAddr = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";
    const lines = wrapText(contractAddr, 20);
    assert.ok(lines.length > 1);
    assert.ok(lines.every((line) => line.length <= 20));
    assert.strictEqual(lines.join(""), contractAddr);
    assert.deepStrictEqual(wrapText("hello", 0), []);
  });

  test("identifies and truncates Stellar G... and C... addresses safely", () => {
    const contractAddr = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";
    assert.strictEqual(isStellarAddress(MOCK.payer), true);
    assert.strictEqual(isStellarAddress(contractAddr), true);
    assert.strictEqual(isStellarAddress("anchor-ngn-001"), false);
    assert.strictEqual(truncateStellarAddress(contractAddr), "CDLZFC3S...2HHGCYSC");
    assert.strictEqual(truncateStellarAddress("short-id"), "short-id");
  });

  test("formats timestamps as UTC strings", () => {
    assert.strictEqual(
      formatReceiptTimestamp(new Date("2026-01-02T03:04:05.678Z")),
      "2026-01-02 03:04:05 UTC"
    );
  });
});

describe("ReceiptPDF long address overflow & print CSS guards", () => {
  test("wraps unbroken 100-char identifiers in PDF text stream without corrupting xref", () => {
    const contractAddr = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";
    const longId = "C".repeat(100);
    const bytes = buildReceiptPdf({
      ...MOCK,
      payer: contractAddr,
      beneficiary: MOCK.beneficiary,
      escrowId: longId,
    });
    const text = pdfText(bytes);
    assert.ok(text.startsWith("%PDF-1.4"));
    assert.ok(text.includes(contractAddr));

    const xrefStart = text.lastIndexOf("xref\n0 ");
    const header = text.slice(xrefStart).split("\n");
    assert.strictEqual(Number(header[1].split(" ")[1]), 8);

    const streamBody = text.slice(text.indexOf("stream\n") + "stream\n".length, text.indexOf("endstream"));
    const declared = Number(/\/Length (\d+)/.exec(text)?.[1]);
    assert.strictEqual(declared, streamBody.length);

    for (const match of streamBody.matchAll(/\(([^)]*)\) Tj/g)) {
      if (!match[1].includes(" ")) {
        assert.ok(match[1].length <= 72, `unwrapped PDF token exceeded 72 chars: ${match[1].length}`);
      }
    }
  });

  test("renders <ReceiptPDF /> with break-all, overflow-wrap, min-w-0, and Stellar address markers", () => {
    const contractAddr = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";
    const html = renderToStaticMarkup(
      React.createElement(ReceiptPDF, {
        transaction: { ...MOCK, beneficiary: contractAddr, escrowId: contractAddr },
      })
    );
    assert.ok(html.includes("receipt-pdf"));
    assert.ok(html.includes("overflow-hidden"));
    assert.ok(html.includes("min-w-0"));
    assert.ok(html.includes("font-mono"));
    assert.ok(html.includes("break-all"));
    assert.ok(html.includes("[overflow-wrap:anywhere]"));
    assert.ok(html.includes('data-stellar-address="true"'));
    assert.ok(html.includes(contractAddr));
    assert.ok(html.includes("Escrow id"));

    const invalidHtml = renderToStaticMarkup(
      React.createElement(ReceiptPDF, {
        transaction: { ...MOCK, transactionHash: "" },
      })
    );
    assert.ok(invalidHtml.includes("disabled"));
  });

  test("print.css enforces A4 boundaries and wrapping for long StrKey addresses", () => {
    const css = readFileSync(join(process.cwd(), "src/app/escrow/[id]/print.css"), "utf-8");
    assert.match(css, /@page\s*\{[^}]*size:\s*A4\s+portrait/s);
    assert.match(css, /box-sizing:\s*border-box\s*!important/);
    assert.match(css, /max-width:\s*170mm\s*!important/);
    assert.match(css, /min-width:\s*0\s*!important/);
    assert.match(css, /word-break:\s*break-all\s*!important/);
    assert.match(css, /overflow-wrap:\s*anywhere\s*!important/);
  });
});
