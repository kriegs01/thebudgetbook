import * as XLSX from 'xlsx';
import type { StandardTransaction } from './maribank';

export interface UnionBankStatementSummary {
  statementBalance?: number;
  previousBalance?: number;
  purchasesAndAdvances?: number;
  paymentsAndCredits?: number;
  minimumAmountDue?: number;
  statementDate?: string;
  paymentDueDate?: string;
}

export interface UnionBankExcelParseResult {
  /** Distinguishes a monthly statement from the live/unbilled transaction export. */
  format: 'statement' | 'unbilled';
  transactions: StandardTransaction[];
  summary: UnionBankStatementSummary;
  validationMessage: string;
  isValidated: boolean | null;
}

const normalizeLabel = (value: unknown) =>
  String(value ?? '').trim().toUpperCase().replace(/\s+/g, ' ');

const parseAmount = (value: unknown): number | undefined => {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (value === null || value === undefined || value === '') return undefined;

  const raw = String(value).trim();
  const isNegative = /^\(.*\)$/.test(raw) || raw.startsWith('-');
  const cleaned = raw.replace(/[(),\s]|PHP|₱/gi, '').replace(/,/g, '');
  const parsed = Number(cleaned);
  if (!Number.isFinite(parsed)) return undefined;
  return isNegative ? -Math.abs(parsed) : parsed;
};

const toIsoDate = (value: unknown): string | null => {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return new Date(Date.UTC(value.getFullYear(), value.getMonth(), value.getDate())).toISOString();
  }

  if (typeof value === 'number' && Number.isFinite(value)) {
    const parts = XLSX.SSF.parse_date_code(value);
    if (parts) return new Date(Date.UTC(parts.y, parts.m - 1, parts.d)).toISOString();
  }

  const raw = String(value ?? '').trim();
  if (!raw) return null;

  // UnionBank's supplied workbook uses MM/DD/YYYY.
  const mdy = raw.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (mdy) {
    const month = Number(mdy[1]);
    const day = Number(mdy[2]);
    const year = Number(mdy[3]);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return new Date(Date.UTC(year, month - 1, day)).toISOString();
    }
  }

  const parsed = new Date(raw);
  if (!Number.isNaN(parsed.getTime())) {
    return new Date(Date.UTC(parsed.getFullYear(), parsed.getMonth(), parsed.getDate())).toISOString();
  }
  return null;
};

const findSummaryValue = (rows: unknown[][], label: string): unknown => {
  for (const row of rows) {
    const index = row.findIndex(cell => normalizeLabel(cell) === label);
    if (index >= 0) return row[index + 2] ?? row[index + 1] ?? row[index + 3];
  }
  return undefined;
};

export const parseUnionBankCreditExcel = (arrayBuffer: ArrayBuffer): UnionBankExcelParseResult => {
  const workbook = XLSX.read(arrayBuffer, { type: 'array', cellDates: true });
  const rows: unknown[][] = [];

  for (const sheetName of workbook.SheetNames) {
    const sheet = workbook.Sheets[sheetName];
    const sheetRows = XLSX.utils.sheet_to_json<unknown[]>(sheet, {
      header: 1,
      raw: true,
      defval: null,
      blankrows: false,
    });
    rows.push(...sheetRows);
  }

  return parseUnionBankCreditRows(rows);
};

/** Shared row parser for ordinary SheetJS files and decrypted hucre workbooks. */
export const parseUnionBankCreditRows = (rows: unknown[][]): UnionBankExcelParseResult => {
  const headerIndex = rows.findIndex(row => {
    const labels = row.map(normalizeLabel);
    return labels.includes('DATE') && labels.includes('DESCRIPTION') && labels.includes('AMOUNT');
  });

  if (headerIndex < 0) {
    throw new Error('This does not look like a supported UnionBank credit-card Excel statement. The DATE, DESCRIPTION, and AMOUNT columns were not found.');
  }

  const headers = rows[headerIndex].map(normalizeLabel);
  const dateIndex = headers.indexOf('DATE');
  const descriptionIndex = headers.indexOf('DESCRIPTION');
  const amountIndex = headers.indexOf('AMOUNT');

  // UnionBank uses two layouts:
  // 1) Monthly statement: the numeric value is in the AMOUNT column.
  // 2) Unbilled export: AMOUNT contains the currency label (e.g. PHP),
  //    while the numeric value is in the immediately following cell.
  // Score the AMOUNT column and its neighbors using actual transaction rows.
  // This deliberately ignores currency labels and selects the numeric column.
  const transactionRows = rows.slice(headerIndex + 1).filter(row =>
    Boolean(String(row[descriptionIndex] ?? '').trim()) && Boolean(toIsoDate(row[dateIndex]))
  );
  const candidateIndexes = [amountIndex, amountIndex + 1, amountIndex + 2];
  const amountScores = candidateIndexes.map(index => ({
    index,
    score: transactionRows.reduce((score, row) => {
      const value = row[index];
      return score + (parseAmount(value) !== undefined ? 1 : 0);
    }, 0),
  }));
  amountScores.sort((a, b) => b.score - a.score || a.index - b.index);
  const numericAmountIndex = amountScores[0]?.score > 0 ? amountScores[0].index : amountIndex;

  const transactions: StandardTransaction[] = [];
  for (const row of rows.slice(headerIndex + 1)) {
    const description = String(row[descriptionIndex] ?? '').trim();
    const date = toIsoDate(row[dateIndex]);
    const statementAmount = parseAmount(row[numericAmountIndex]);

    if (!description || !date || statementAmount === undefined || statementAmount === 0) continue;

    // JuiceBox's existing parser convention is negative for card charges
    // and positive for money credited back to the card.
    const isCredit = statementAmount < 0;
    transactions.push({
      name: description,
      date,
      amount: -statementAmount,
      transaction_type: isCredit ? 'credit_payment' : 'payment',
      notes: isCredit ? 'UnionBank credit-card payment or credit' : 'UnionBank credit-card charge',
      raw_text: description,
    });
  }

  if (transactions.length === 0) {
    throw new Error('The UnionBank statement was recognized, but no valid dated transactions were found.');
  }

  const summary: UnionBankStatementSummary = {
    statementBalance: parseAmount(findSummaryValue(rows, 'STATEMENT BALANCE')),
    previousBalance: parseAmount(findSummaryValue(rows, 'PREVIOUS BALANCE')),
    purchasesAndAdvances: parseAmount(findSummaryValue(rows, 'PURCHASES & ADVANCES')),
    paymentsAndCredits: parseAmount(findSummaryValue(rows, 'PAYMENTS & CREDITS')),
    minimumAmountDue: parseAmount(findSummaryValue(rows, 'MINIMUM AMOUNT DUE')),
    statementDate: toIsoDate(findSummaryValue(rows, 'STATEMENT DATE')) ?? undefined,
    paymentDueDate: toIsoDate(findSummaryValue(rows, 'PAYMENT DUE DATE')) ?? undefined,
  };
  const hasMonthlySummary = [
    'STATEMENT BALANCE', 'PREVIOUS BALANCE', 'PURCHASES & ADVANCES',
    'PAYMENTS & CREDITS', 'MINIMUM AMOUNT DUE',
  ].some(label => rows.some(row => row.some(cell => normalizeLabel(cell) === label)));
  const format: UnionBankExcelParseResult['format'] = hasMonthlySummary ? 'statement' : 'unbilled';

  const transactionNet = transactions.reduce((sum, tx) => sum - tx.amount, 0);
  const summaryNet =
    summary.purchasesAndAdvances !== undefined && summary.paymentsAndCredits !== undefined
      ? summary.purchasesAndAdvances + summary.paymentsAndCredits
      : undefined;

  let isValidated: boolean | null = null;
  let validationMessage = format === 'unbilled'
    ? 'Unbilled transactions extracted. Amounts were read from the numeric cells; no monthly statement totals are expected.'
    : 'Transactions extracted. Statement totals were not available for validation.';

  if (summaryNet !== undefined) {
    const matchesTransactions = Math.abs(transactionNet - summaryNet) < 0.011;
    const matchesEndingBalance =
      summary.statementBalance !== undefined &&
      summary.previousBalance !== undefined &&
      Math.abs(summary.previousBalance + summaryNet - summary.statementBalance) < 0.011;

    const hasBalanceBridge = summary.statementBalance !== undefined && summary.previousBalance !== undefined;
    isValidated = matchesTransactions && (!hasBalanceBridge || matchesEndingBalance);
    validationMessage = isValidated
      ? 'Statement totals validated against the extracted transactions and balance summary.'
      : 'Warning: the extracted transaction totals do not fully match the statement summary. Review the rows and statement before importing.';
  }

  return { format, transactions, summary, validationMessage, isValidated };
};
