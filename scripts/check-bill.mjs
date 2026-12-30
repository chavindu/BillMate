import fs from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright";

const WATERBOARD_URL = "https://ebis.waterboard.lk/smartzone/English/OnlinePayments";
const LECO_ENDPOINT = "https://ipg.leco.lk/Token/GetDetails";
const DATA_FILE = path.resolve("data/bills.json");
const LOG_FILE = path.resolve("logs/bills.log");

const SELECTORS = {
  name: "#ASPxRoundPanel1_ContentPlaceHolder1_ASPxRoundPanel2_apDetails_lblName",
  address: "#ASPxRoundPanel1_ContentPlaceHolder1_ASPxRoundPanel2_apDetails_lblAddress",
  amount: "#ASPxRoundPanel1_ContentPlaceHolder1_ASPxRoundPanel2_apDetails_lblAmount",
};

/**
 * Fetch bill details for a single Water Board account number using Playwright.
 * @param {import("playwright").Browser} browser
 * @param {string} accountNo
 */
async function fetchBillDetails(browser, accountNo) {
  const context = await browser.newContext({
    userAgent:
      "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  });
  const page = await context.newPage();

  try {
    await page.goto(WATERBOARD_URL, { waitUntil: "networkidle", timeout: 45_000 });

    if ((await page.locator("#atbRefNo_I").count()) === 0) {
      await Promise.all([
        page.waitForNavigation({ waitUntil: "networkidle", timeout: 30_000 }),
        page.locator("#ASPxRoundPanel1_ContentPlaceHolder1_cmdProceed").click(),
      ]);
    }

    const input = page.locator("#atbRefNo_I");
    await input.waitFor({ state: "visible", timeout: 20_000 });
    await input.click();
    await input.press("Home");
    await input.pressSequentially(accountNo.replace(/\//g, ""), { delay: 30 });
    await input.press("Tab");

    await page.waitForSelector(SELECTORS.name, { state: "visible", timeout: 30_000 });

    const details = await page.evaluate((sel) => {
      const text = (s) => (document.querySelector(s)?.textContent ?? "").trim();
      return {
        customerName: text(sel.name),
        address: text(sel.address),
        outstandingAmount: text(sel.amount),
      };
    }, SELECTORS);

    if (!details.customerName) {
      throw new Error(`No customer details returned for account ${accountNo}`);
    }

    return {
      biller: "Water Board",
      accountNo,
      ...details,
      checkedAt: new Date().toISOString(),
    };
  } finally {
    await context.close();
  }
}

/**
 * Fetch bill details for a single LECO account number using Playwright.
 * @param {import("playwright").Browser} browser
 * @param {string} accountNo
 */
async function fetchLecoDetails(browser, accountNo) {
  const context = await browser.newContext({
    userAgent:
      "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  });
  const page = await context.newPage();

  try {
    const refererUrl = `https://ipg.leco.lk/arn/${encodeURIComponent(accountNo)}`;
    await page.goto(refererUrl, { waitUntil: "networkidle", timeout: 45_000 });

    const result = await page.evaluate(
      async ({ endpoint, accNo }) => {
        const res = await fetch(endpoint, {
          method: "POST",
          headers: {
            "Content-Type": "application/json; charset=UTF-8",
            "X-Requested-With": "XMLHttpRequest",
            Accept: "application/json, text/javascript, */*; q=0.01",
          },
          body: JSON.stringify({ type: "ARN", payno: accNo }),
        });

        if (!res.ok) {
          return { ok: false, status: res.status };
        }

        return { ok: true, json: await res.json() };
      },
      { endpoint: LECO_ENDPOINT, accNo: accountNo }
    );

    if (!result.ok) {
      throw new Error(`LECO API error (${result.status}) for account ${accountNo}`);
    }

    const json = result.json;
    const desc = json?.data?.responseStatusDesc;
    if (json?.data?.responseStatus !== "1" || !desc) {
      throw new Error(`Unexpected LECO response for account ${accountNo}: ${JSON.stringify(json)}`);
    }

    return {
      biller: "LECO",
      accountNo: (desc.ACCOUNT_NO || accountNo).trim(),
      customerName: (desc.NAME || "").trim(),
      address: (desc.ADDRESS || "").trim(),
      outstandingAmount: (desc.ACC_BALANCE ?? "0.00").toString().trim(),
      checkedAt: new Date().toISOString(),
    };
  } finally {
    await context.close();
  }
}

/**
 * Append bill records to data/bills.json and logs/bills.log.
 * @param {Array<object>} records
 */
async function persistRecords(records) {
  await fs.mkdir(path.dirname(DATA_FILE), { recursive: true });
  await fs.mkdir(path.dirname(LOG_FILE), { recursive: true });

  let store = { lastUpdated: null, entries: [] };
  try {
    const raw = await fs.readFile(DATA_FILE, "utf8");
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed.entries)) {
      store = parsed;
    }
  } catch {
    // First run or missing file: initialize fresh store.
  }

  store.lastUpdated = new Date().toISOString();
  store.entries.push(...records);

  await fs.writeFile(DATA_FILE, JSON.stringify(store, null, 2) + "\n", "utf8");

  const logLines = records
    .map(
      (r) =>
        `[${r.checkedAt}] [${r.biller}] ${r.accountNo} | ${r.customerName} | ${r.address} | Rs. ${r.outstandingAmount}`
    )
    .join("\n");
  await fs.appendFile(LOG_FILE, logLines + "\n", "utf8");
}

/**
 * Normalize a phone number or JID for GOWA's /send/message endpoint.
 * @param {string} recipient
 */
function formatRecipient(recipient) {
  const trimmed = recipient.trim();
  if (trimmed.includes("@")) return trimmed;
  return `${trimmed.replace(/[^\d]/g, "")}@s.whatsapp.net`;
}

const BILLMATE_URL = (process.env.BILLMATE_URL || "https://billmate.bitlab.lk").replace(
  /\/+$/,
  ""
);

/**
 * Parse a formatted currency string (e.g. "1,234.50") into a number.
 * @param {string|number} rawAmount
 */
function parseAmount(rawAmount) {
  const num = parseFloat(String(rawAmount ?? "").replace(/,/g, ""));
  return Number.isFinite(num) ? num : 0;
}

/**
 * Build the payment page URL for a bill record.
 * @param {object} record
 */
function buildPaymentUrl(record) {
  if (record.biller === "LECO") {
    return `https://ipg.leco.lk/arn/${encodeURIComponent(record.accountNo)}`;
  }

  const amount = parseAmount(record.outstandingAmount).toFixed(2);
  const params = new URLSearchParams({
    account_no: record.accountNo,
    order_amount: amount,
  });
  return `${BILLMATE_URL}/pay.html?${params.toString()}`;
}

/**
 * Format the interactive card body text for a single bill record.
 * @param {object} r
 */
function formatBillCardBody(r) {
  const icon = r.biller === "LECO" ? "⚡" : "💧";
  return (
    `${icon} *${r.biller} Bill Update*\n` +
    `• *Account:* ${r.accountNo}\n` +
    `• *Customer:* ${r.customerName}\n` +
    `• *Address:* ${r.address}\n` +
    `• *Outstanding:* Rs. ${r.outstandingAmount}\n` +
    `• *Checked:* ${r.checkedAt}`
  );
}

/**
 * Send a WhatsApp interactive card notification via a self-hosted GOWA instance.
 * @param {Array<object>} records
 */
async function sendGowaNotification(records) {
  const baseUrl = (process.env.GOWA_URL ?? "").replace(/\/+$/, "");
  const recipientsRaw = process.env.WHATSAPP_TO ?? "";

  if (!baseUrl || !recipientsRaw) {
    console.warn("GOWA_URL or WHATSAPP_TO not set; skipping WhatsApp notification.");
    return;
  }

  const toNotify = records.filter((r) => parseAmount(r.outstandingAmount) > 0);

  if (toNotify.length === 0) {
    console.log("No outstanding balance (all amounts <= 0); skipping WhatsApp notification.");
    return;
  }

  const headers = { "Content-Type": "application/json" };
  const user = process.env.GOWA_USERNAME;
  const pass = process.env.GOWA_PASSWORD;
  if (user && pass) {
    const token = Buffer.from(`${user}:${pass}`).toString("base64");
    headers.Authorization = `Basic ${token}`;
  }
  if (process.env.GOWA_API_KEY) {
    headers["X-Api-Key"] = process.env.GOWA_API_KEY;
  }
  if (process.env.GOWA_DEVICE_ID) {
    headers["X-Device-Id"] = process.env.GOWA_DEVICE_ID;
  }

  const recipients = recipientsRaw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

  for (const recipient of recipients) {
    const phone = formatRecipient(recipient);
    for (const record of toNotify) {
      const paymentUrl = buildPaymentUrl(record);
      const res = await fetch(`${baseUrl}/send/interactive`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          phone,
          body: formatBillCardBody(record),
          footer: "BillMate",
          buttons: [
            {
              name: "cta_url",
              params: {
                display_text: `Pay Rs. ${record.outstandingAmount}`,
                url: paymentUrl,
              },
            },
          ],
        }),
      });

      if (!res.ok) {
        const body = await res.text();
        throw new Error(`GOWA interactive request failed (${res.status}): ${body}`);
      }
      console.log(`WhatsApp interactive card sent to ${recipient} for ${record.biller} (${record.accountNo})`);
    }
  }
}

function parseAccounts(raw) {
  return (raw || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

async function main() {
  const waterboardAccounts = parseAccounts(process.env.WATERBOARD_ACCOUNT_NO);
  const lecoAccounts = parseAccounts(process.env.LECO_ACCOUNT_NO);

  if (waterboardAccounts.length === 0 && lecoAccounts.length === 0) {
    throw new Error(
      "No account numbers provided. Set WATERBOARD_ACCOUNT_NO and/or LECO_ACCOUNT_NO."
    );
  }

  const records = [];

  if (waterboardAccounts.length > 0 || lecoAccounts.length > 0) {
    const browser = await chromium.launch({ headless: true });
    try {
      for (const accountNo of waterboardAccounts) {
        console.log(`Checking Water Board account ${accountNo}...`);
        const record = await fetchBillDetails(browser, accountNo);
        console.log(
          `Fetched Water Board: ${record.customerName} | ${record.address} | Rs. ${record.outstandingAmount}`
        );
        records.push(record);
      }

      for (const accountNo of lecoAccounts) {
        console.log(`Checking LECO account ${accountNo}...`);
        try {
          const record = await fetchLecoDetails(browser, accountNo);
          console.log(
            `Fetched LECO: ${record.customerName} | ${record.address} | Rs. ${record.outstandingAmount}`
          );
          records.push(record);
        } catch (err) {
          console.warn(`Skipping LECO account ${accountNo}: ${err.message}`);
        }
      }
    } finally {
      await browser.close();
    }
  }

  await persistRecords(records);
  await sendGowaNotification(records);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
