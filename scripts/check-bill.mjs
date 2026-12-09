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
 * Fetch bill details for a single LECO account number via the Token/GetDetails endpoint.
 * @param {string} accountNo
 */
async function fetchLecoDetails(accountNo) {
  const res = await fetch(LECO_ENDPOINT, {
    method: "POST",
    headers: {
      "Content-Type": "application/json; charset=UTF-8",
      "X-Requested-With": "XMLHttpRequest",
      Accept: "application/json, text/javascript, */*; q=0.01",
      Referer: `https://ipg.leco.lk/arn/${encodeURIComponent(accountNo)}`,
    },
    body: JSON.stringify({ type: "ARN", payno: accountNo }),
  });

  if (!res.ok) {
    throw new Error(`LECO API error (${res.status}) for account ${accountNo}`);
  }

  const json = await res.json();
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

/**
 * Send a WhatsApp notification via a self-hosted GOWA instance.
 * @param {Array<object>} records
 */
async function sendGowaNotification(records) {
  const baseUrl = (process.env.GOWA_URL ?? "").replace(/\/+$/, "");
  const recipientsRaw = process.env.WHATSAPP_TO ?? "";

  if (!baseUrl || !recipientsRaw) {
    console.warn("GOWA_URL or WHATSAPP_TO not set; skipping WhatsApp notification.");
    return;
  }

  const notifyOnlyIfDue = process.env.NOTIFY_ONLY_IF_DUE === "true";
  const toNotify = notifyOnlyIfDue
    ? records.filter((r) => parseFloat(r.outstandingAmount.replace(/,/g, "")) > 0)
    : records;

  if (toNotify.length === 0) {
    console.log("Outstanding amount is 0.00 and NOTIFY_ONLY_IF_DUE=true; skipping notification.");
    return;
  }

  const message = toNotify
    .map((r) => {
      const icon = r.biller === "LECO" ? "⚡" : "💧";
      return (
        `${icon} *${r.biller} Bill Update*\n` +
        `• *Account:* ${r.accountNo}\n` +
        `• *Customer:* ${r.customerName}\n` +
        `• *Address:* ${r.address}\n` +
        `• *Outstanding:* Rs. ${r.outstandingAmount}\n` +
        `• *Checked:* ${r.checkedAt}`
      );
    })
    .join("\n\n");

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

  const recipients = recipientsRaw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

  for (const recipient of recipients) {
    const res = await fetch(`${baseUrl}/send/message`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        phone: formatRecipient(recipient),
        message,
      }),
    });

    if (!res.ok) {
      const body = await res.text();
      throw new Error(`GOWA request failed (${res.status}): ${body}`);
    }
    console.log(`WhatsApp notification sent to ${recipient}`);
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

  if (waterboardAccounts.length > 0) {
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
    } finally {
      await browser.close();
    }
  }

  for (const accountNo of lecoAccounts) {
    console.log(`Checking LECO account ${accountNo}...`);
    const record = await fetchLecoDetails(accountNo);
    console.log(
      `Fetched LECO: ${record.customerName} | ${record.address} | Rs. ${record.outstandingAmount}`
    );
    records.push(record);
  }

  await persistRecords(records);
  await sendGowaNotification(records);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
