const cardsEl = document.getElementById("latest-cards");
const historyBodyEl = document.getElementById("bill-history-body");
const lastUpdatedEl = document.getElementById("last-updated");

function formatTimestamp(iso) {
  if (!iso) return "—";
  const date = new Date(iso);
  return Number.isNaN(date.getTime())
    ? iso
    : date.toLocaleString(undefined, {
        dateStyle: "medium",
        timeStyle: "short",
      });
}

function escapeHtml(str) {
  return String(str ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function renderLatestCards(entries) {
  const latestByAccount = new Map();
  for (const entry of entries) {
    const biller = entry.biller || "Water Board";
    latestByAccount.set(`${biller}:${entry.accountNo}`, { ...entry, biller });
  }

  if (latestByAccount.size === 0) {
    cardsEl.innerHTML = '<p class="muted">No bill checks recorded yet.</p>';
    return;
  }

  cardsEl.innerHTML = Array.from(latestByAccount.values())
    .map((item) => {
      const numericAmount = parseFloat(String(item.outstandingAmount).replace(/,/g, "")) || 0;
      const statusClass = numericAmount > 0 ? "is-due" : "is-ok";
      return `
        <article class="bill-card">
          <div class="bill-card-header">
            <div>
              <div class="muted">${escapeHtml(item.biller)}</div>
              <span class="account-badge">${escapeHtml(item.accountNo)}</span>
            </div>
            <span class="amount ${statusClass}">Rs. ${escapeHtml(item.outstandingAmount)}</span>
          </div>
          <dl class="bill-meta">
            <div><dt>Customer</dt><dd>${escapeHtml(item.customerName)}</dd></div>
            <div><dt>Address</dt><dd>${escapeHtml(item.address)}</dd></div>
            <div><dt>Checked</dt><dd>${escapeHtml(formatTimestamp(item.checkedAt))}</dd></div>
          </dl>
        </article>
      `;
    })
    .join("");
}

function renderHistoryTable(entries) {
  if (entries.length === 0) {
    historyBodyEl.innerHTML = '<tr><td colspan="6" class="muted">No history yet.</td></tr>';
    return;
  }

  const newestFirst = [...entries].reverse();
  historyBodyEl.innerHTML = newestFirst
    .map(
      (item) => `
      <tr>
        <th scope="row">${escapeHtml(formatTimestamp(item.checkedAt))}</th>
        <td>${escapeHtml(item.biller || "Water Board")}</td>
        <td>${escapeHtml(item.accountNo)}</td>
        <td>${escapeHtml(item.customerName)}</td>
        <td>${escapeHtml(item.address)}</td>
        <td>Rs. ${escapeHtml(item.outstandingAmount)}</td>
      </tr>
    `
    )
    .join("");
}

async function init() {
  try {
    const res = await fetch("./data/bills.json", { cache: "no-store" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    const entries = Array.isArray(data.entries) ? data.entries : [];

    lastUpdatedEl.textContent = data.lastUpdated
      ? `Last updated: ${formatTimestamp(data.lastUpdated)}`
      : "";
    renderLatestCards(entries);
    renderHistoryTable(entries);
  } catch (err) {
    cardsEl.innerHTML = `<p class="muted">Could not load bill data (${escapeHtml(err.message)}).</p>`;
    historyBodyEl.innerHTML = `<tr><td colspan="6" class="muted">Failed to load history.</td></tr>`;
  }
}

init();
