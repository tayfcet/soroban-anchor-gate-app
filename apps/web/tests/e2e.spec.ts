import { test, expect } from "@playwright/test";

test.use({ headless: true });

test.describe("Soroban Anchor Gate Web Dashboard", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/");
    await expect(page).toHaveTitle(/SorobanAnchor/);
  });

  test.describe("Escrow creation flow", () => {
    test("renders the escrow creation form and wallet connect button", async ({
      page,
    }) => {
      await expect(
        page.getByRole("button", { name: /Connect Freighter/ })
      ).toBeVisible();
      await expect(
        page.getByPlaceholder(/Beneficiary Stellar Public Key/)
      ).toBeVisible();
      await expect(page.getByPlaceholder(/100\.00/)).toBeVisible();
      await expect(
        page.getByPlaceholder(/e\.g\. IBAN:/)
      ).toBeVisible();
    });

    test("fills escrow creation form and reports wallet required on submit", async ({
      page,
    }) => {
      await page
        .getByPlaceholder(/Beneficiary Stellar Public Key/)
        .fill("GAAAAA1111111111111111111111111111111111111111111111111111");
      await page.getByPlaceholder(/100\.00/).fill("100");
      await page.getByPlaceholder(/e\.g\. IBAN:/).fill("IBAN: DE89370400440532013000");
      await page.getByPlaceholder(/7/).fill("7");

      await page.getByRole("button", { name: /Initialize Escrow on Testnet/ }).click();

      await expect(page.getByText(/Status: failed/)).toBeVisible({ timeout: 10000 });
      await expect(
        page.getByText(/Invalid payer wallet address/)
      ).toBeVisible({ timeout: 10000 });
    });

    test("connect wallet button opens the wallet connection flow", async ({
      page,
    }) => {
      await page.getByRole("button", { name: /Connect Freighter/ }).click();
      await expect(
        page.getByText(/Freighter wallet extension not found/)
      ).toBeVisible({ timeout: 10000 });
    });
  });

  test.describe("Filterable dashboard table", () => {
    test("renders all sample escrow rows by default", async ({ page }) => {
      await expect(page.getByRole("heading", { name: /Escrow Dashboard/ })).toBeVisible();
      for (const id of ["E-001", "E-002", "E-003", "E-004", "E-005"]) {
        await expect(page.getByText(id, { exact: true })).toBeVisible();
      }
    });

    test("filters rows by status", async ({ page }) => {
      await page.getByRole("button", { name: "Disbursed" }).click();
      await expect(page.getByText("E-002", { exact: true })).toBeVisible();
      await expect(page.getByText("E-001", { exact: true })).not.toBeVisible();
      await expect(page.getByText("E-003", { exact: true })).not.toBeVisible();
      await expect(page.getByText("E-004", { exact: true })).not.toBeVisible();
      await expect(page.getByText("E-005", { exact: true })).not.toBeVisible();
    });

    test("searches rows by escrow id", async ({ page }) => {
      await page
        .getByPlaceholder(/Escrow ID, recipient, or token\.\.\./)
        .fill("E-003");
      await expect(page.getByText("E-003", { exact: true })).toBeVisible();
      await expect(page.getByText("E-001", { exact: true })).not.toBeVisible();
    });

    test("clears filters and restores all rows", async ({ page }) => {
      await page.getByRole("button", { name: "Disbursed" }).click();
      await expect(page.getByText("E-001", { exact: true })).not.toBeVisible();
      await page.getByRole("button", { name: /Clear/ }).click();
      for (const id of ["E-001", "E-002", "E-003", "E-004", "E-005"]) {
        await expect(page.getByText(id, { exact: true })).toBeVisible();
      }
    });
  });

  test.describe("Multi-page navigation", () => {
    test.use({ viewport: { width: 1280, height: 800 } });

    test("navigates between Dashboard, Create Escrow, and Disputes via primary nav", async ({
      page,
    }) => {
      const primaryNav = page.getByRole("navigation", { name: "Primary" });
      await primaryNav.getByRole("link", { name: "Create Escrow" }).click();
      await expect(page).toHaveURL(/\/create$/);
      await expect(page.getByRole("heading", { name: "Create Escrow" })).toBeVisible();

      await primaryNav.getByRole("link", { name: "Disputes" }).click();
      await expect(page).toHaveURL(/\/disputes$/);
      await expect(
        page.getByRole("heading", { name: "Arbiter Dispute Resolution" })
      ).toBeVisible();

      await primaryNav.getByRole("link", { name: "Dashboard" }).click();
      await expect(page).toHaveURL(/\/$/);
      await expect(page.getByRole("heading", { name: /Escrow Dashboard/ })).toBeVisible();
    });
  });

  test.describe("Create escrow wizard (/create)", () => {
    test("validates amount on step 1, advances to step 2, and preserves input on back", async ({
      page,
    }) => {
      await page.goto("/create");
      await expect(page.getByRole("heading", { name: "Create Escrow" })).toBeVisible();
      await expect(page.getByRole("button", { name: "Connect Freighter" })).toBeVisible();
      await expect(page.getByTestId("escrow-wizard")).toBeVisible();

      const progressList = page.getByRole("list", { name: "Wizard progress" });
      await expect(progressList.locator('[aria-current="step"]')).toContainText("1. Token & Amount");

      // Empty amount blocks progression and surfaces an accessible validation alert
      await page.getByRole("button", { name: "Next" }).click();
      await expect(page.getByRole("alert")).toBeVisible();
      await expect(progressList.locator('[aria-current="step"]')).toContainText("1. Token & Amount");

      await page.locator("#wiz-amount").fill("125.5");
      await page.getByRole("button", { name: "Next" }).click();

      await expect(progressList.locator('[aria-current="step"]')).toContainText("2. Recipient");
      await expect(page.locator("#wiz-ben")).toBeVisible();
      await expect(page.locator("#wiz-bank")).toBeVisible();
      await expect(page.getByText(/profile_hash/)).toBeVisible();

      await page.getByRole("button", { name: "Back" }).click();
      await expect(progressList.locator('[aria-current="step"]')).toContainText("1. Token & Amount");
      await expect(page.locator("#wiz-amount")).toHaveValue("125.5");
    });
  });

  test.describe("Dispute slider & resolution (/disputes)", () => {
    test("validates arbiter address, updates split slider, submits, and resets", async ({
      page,
    }) => {
      await page.goto("/disputes");
      await expect(
        page.getByRole("heading", { name: "Arbiter Dispute Resolution" })
      ).toBeVisible();
      await expect(page.getByText("60.00% / 40.00%")).toBeVisible();

      // Missing arbiter key triggers assertive validation error
      await page.getByRole("button", { name: /Execute Settlement/ }).click();
      await expect(page.getByRole("alert")).toContainText(
        "A valid arbiter Stellar public key (G...) is required."
      );
      await expect(page.getByRole("status")).toContainText("error");

      // Adjusting slider updates both payer and beneficiary split readouts
      await page
        .getByRole("slider", { name: "Settlement split percentage for payer" })
        .fill("5000");
      await expect(page.getByText("50.00% / 50.00%")).toBeVisible();

      // Valid Ed25519 test public key (no secret key) submits cleanly
      await page
        .locator("#arbiter-address")
        .fill("GDHLBBQ3SW5HUYDQ7JWQUMNMOIT2PPR7I6NO62NUYVPRXTNJF7FOXMVJ");
      await page.getByRole("button", { name: /Execute Settlement/ }).click();

      await expect(page.getByRole("status")).toContainText("success", { timeout: 10000 });
      await expect(page.getByRole("status")).toContainText("resolve_dispute_3");

      await page.getByRole("button", { name: "Reset" }).click();
      await expect(page.getByRole("status")).toContainText("idle");
      await expect(page.getByText("60.00% / 40.00%")).toBeVisible();
    });
  });

  test.describe("Escrow detail & timeline (/escrow/E-001)", () => {
    test("renders escrow details and lifecycle timeline without runtime errors", async ({
      page,
    }) => {
      const pageErrors: string[] = [];
      page.on("pageerror", (err) => pageErrors.push(err.message));

      const response = await page.goto("/escrow/E-001");
      expect(response?.status()).toBeLessThan(400);

      await expect(page.getByRole("heading", { name: /Escrow #E-001/ })).toBeVisible();
      await expect(page.getByTestId("escrow-record-id")).toHaveText("E-001");
      await expect(page.getByTestId("escrow-timeline")).toBeVisible();
      await expect(page.getByTestId("timeline-step-created")).toBeVisible();
      await expect(page.getByTestId("timeline-step-funded")).toBeVisible();
      await expect(page.getByTestId("timeline-step-disbursed")).toBeVisible();
      await expect(page.getByRole("link", { name: /Back to dashboard/ })).toHaveAttribute(
        "href",
        "/"
      );
      expect(pageErrors).toEqual([]);
    });
  });
});
