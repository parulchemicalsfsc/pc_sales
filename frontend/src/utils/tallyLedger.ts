import type { TallyVoucher, TallyCustomerLedger } from "../types";

export function summarizeCustomerLedger(
  vouchers: TallyVoucher[],
  ledger: TallyCustomerLedger | null,
  dateFrom: string,
  dateTo: string,
  search: string,
) {
  const grandOpeningBalance = ledger ? Number(ledger.opening_balance) : NaN;
  const type = (value: number) => value >= 0 ? "Dr" : "Cr";
  const sorted = [...vouchers].sort((a, b) => (a.date || "").localeCompare(b.date || "") || a.id - b.id);
  const debit = (v: TallyVoucher) => Number(v.debit || 0);
  const credit = (v: TallyVoucher) => Number(v.credit || 0);
  const grandTotalDebit = sorted.reduce((sum, v) => sum + debit(v), 0);
  const grandTotalCredit = sorted.reduce((sum, v) => sum + credit(v), 0);
  const grandClosingBalance = grandOpeningBalance + grandTotalDebit - grandTotalCredit;
  const prior = dateFrom ? sorted.filter(v => (v.date || "") < dateFrom) : [];
  const beforeBooks = Boolean(ledger && dateTo && dateTo < ledger.books_beginning_date);
  const periodOpeningBalance = beforeBooks ? 0 : grandOpeningBalance +
    prior.reduce((sum, v) => sum + debit(v) - credit(v), 0);
  const period = sorted.filter(v =>
    (!dateFrom || (v.date || "") >= dateFrom) && (!dateTo || (v.date || "") <= dateTo));
  let running = periodOpeningBalance;
  let periodTotalDebit = 0;
  let periodTotalCredit = 0;
  const rows = period.map(v => {
    periodTotalDebit += debit(v);
    periodTotalCredit += credit(v);
    running += debit(v) - credit(v);
    return { ...v, running_balance: running };
  });
  const q = search.trim().toLowerCase();
  const records = q ? rows.filter(v =>
    [v.voucher_no, v.customer_name, v.particulars, v.narration, v.items_summary]
      .some(value => (value || "").toLowerCase().includes(q))) : rows;
  const cloudClosingAsOf = ledger ? grandOpeningBalance + sorted
    .filter(v => (v.date || "") <= ledger.balance_as_of)
    .reduce((sum, v) => sum + debit(v) - credit(v), 0) : NaN;
  return {
    customerGroup: ledger?.customer_group || "Sundry Debtors",
    grandOpeningBalance, grandOpeningBalanceType: type(grandOpeningBalance),
    grandTotalDebit, grandTotalCredit, grandClosingBalance,
    grandClosingBalanceType: type(grandClosingBalance),
    hasDateFilter: Boolean(dateFrom || dateTo),
    periodOpeningBalance, periodOpeningBalanceType: type(periodOpeningBalance),
    periodTotalDebit, periodTotalCredit,
    periodClosingBalance: running, periodClosingBalanceType: type(running),
    records, cloudClosingAsOf,
  };
}
