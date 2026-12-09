# BillMate

Automated daily Sri Lanka utility bill checker (Water Board & LECO) that:

1. Fetches customer name, address, and outstanding amount from:
   - **Water Board** (`ebis.waterboard.lk`) via headless Chromium (Playwright).
   - **LECO** (`ipg.leco.lk/Token/GetDetails`) via direct JSON `POST` API.
2. Logs every daily check to `data/bills.json` and `logs/bills.log`.
3. Sends a WhatsApp notification via your self-hosted **GOWA** (`go-whatsapp-web-multidevice`) instance.
4. Serves a static web dashboard (`index.html`) compatible with **GitHub Pages**.

## GitHub Secrets & Variables

Configure these in **Settings → Secrets and variables → Actions** in your GitHub repository:

| Name | Type | Required | Description |
| --- | --- | --- | --- |
| `WATERBOARD_ACCOUNT_NO` | Secret | Optional* | Water Board account number(s), e.g. `10/21/843/321/16` (comma-separated for multiple) |
| `LECO_ACCOUNT_NO` | Secret | Optional* | LECO account number(s), e.g. `0705763509` (comma-separated for multiple) |
| `GOWA_URL` | Secret | Yes | Base URL of your GOWA instance, e.g. `https://gowa.example.com` |
| `WHATSAPP_TO` | Secret | Yes | Recipient phone number(s) or JID(s), e.g. `94771234567` (comma-separated) |
| `GOWA_USERNAME` | Secret | Optional | Basic Auth username if enabled on GOWA |
| `GOWA_PASSWORD` | Secret | Optional | Basic Auth password if enabled on GOWA |
| `GOWA_API_KEY` | Secret | Optional | API key sent in `X-Api-Key` header if used |
| `NOTIFY_ONLY_IF_DUE` | Variable | Optional | Set to `true` to only send WhatsApp alerts when outstanding > 0 (default: `false`) |

## GitHub Pages Setup

1. Go to **Settings → Pages** in your GitHub repository.
2. Set **Source** to **Deploy from a branch**, select `main` and `/ (root)`.
3. Each daily GitHub Actions run commits updated `data/bills.json` and `logs/bills.log`, which updates the dashboard automatically.

## Local Usage

```sh
npm install
npx playwright install chromium
WATERBOARD_ACCOUNT_NO="10/21/843/321/16" LECO_ACCOUNT_NO="0705763509" npm run check
```
