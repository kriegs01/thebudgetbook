/**
 * Shared paycheck transaction logic.
 *
 * A paycheck begins on the calendar day its primary income is recorded and
 * remains open until the next primary paycheck income for the same user.
 */
export type PaycheckTransaction = {
  id?: string;
  user_id?: string;
  date: string | Date;
  amount: number | string;
  transaction_type?: string;
  notes?: string | null;
  name?: string | null;
  payment_method_id?: string | null;
};

const normalizeIncomeNotes = (notes?: string | null) =>
  String(notes || '').split('|')[0].trim();

export const getUserTransactions = <T extends { user_id?: string }>(
  transactions: T[] = [],
  userId?: string
): T[] => {
  if (!userId) return transactions;
  return transactions.filter(tx => tx.user_id === userId);
};

export const isPrimaryPaycheckIncome = (tx: PaycheckTransaction): boolean => {
  if (tx.transaction_type !== 'income') return false;

  const notes = normalizeIncomeNotes(tx.notes);
  const name = String(tx.name || '').trim().toLowerCase();

  return notes.startsWith('Income -') ||
    notes.startsWith('Income Record') ||
    name === 'salary' ||
    name === 'income';
};

const isSameCalendarDay = (a: Date, b: Date) =>
  a.getFullYear() === b.getFullYear() &&
  a.getMonth() === b.getMonth() &&
  a.getDate() === b.getDate();

export const findPaycheckIncomeForTab = (
  transactions: PaycheckTransaction[] = [],
  month: string,
  year: number,
  tabIndex: number,
  scheduledStart?: Date,
  scheduledEnd?: Date,
  userId?: string
): PaycheckTransaction[] => {
  const monthIndex = [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December'
  ].indexOf(month);

  const periodNames = ['First', 'Second', 'Third', 'Fourth', 'Fifth'];
  const periodName = periodNames[tabIndex - 1]
    ? `${periodNames[tabIndex - 1]} Paycheck`
    : `Paycheck ${tabIndex}`;
  const targetLabel = `Income - ${month} (${periodName})`;
  const legacyLabel = tabIndex === 1 ? '1/2' : tabIndex === 2 ? '2/2' : `${tabIndex}/${tabIndex}`;

  const scoped = getUserTransactions(transactions, userId)
    .filter(isPrimaryPaycheckIncome)
    .filter(tx => {
      const date = new Date(tx.date);
      return !Number.isNaN(date.getTime()) &&
        date.getMonth() === monthIndex &&
        date.getFullYear() === year;
    });

  const tagged = scoped.filter(tx => {
    const notes = normalizeIncomeNotes(tx.notes);
    return notes === targetLabel ||
      ((notes.startsWith('Income Record') || notes.startsWith('Income -')) &&
        (notes.endsWith(`- ${legacyLabel}`) || notes.endsWith(`-${legacyLabel}`)));
  });

  if (tagged.length > 0) {
    return tagged.sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());
  }

  // Legacy untagged Salary/Income transactions use the scheduled tab window.
  if (!scheduledStart || !scheduledEnd) return [];
  return scoped.filter(tx => {
    const date = new Date(tx.date);
    return !normalizeIncomeNotes(tx.notes).startsWith('Income -') &&
      !normalizeIncomeNotes(tx.notes).startsWith('Income Record') &&
      date >= scheduledStart &&
      date <= scheduledEnd;
  }).sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());
};

export const getPaycheckDateWindow = (
  transactions: PaycheckTransaction[] = [],
  startDate: Date,
  userId?: string
): { startBoundary: Date; endBoundary: Date; nextIncome?: PaycheckTransaction } => {
  const startBoundary = new Date(startDate);
  startBoundary.setHours(0, 0, 0, 0);

  const nextIncome = getUserTransactions(transactions, userId)
    .filter(isPrimaryPaycheckIncome)
    .filter(tx => {
      const date = new Date(tx.date);
      return !Number.isNaN(date.getTime()) &&
        date.getTime() > startBoundary.getTime() &&
        !isSameCalendarDay(date, startBoundary);
    })
    .sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime())[0];

  let endBoundary = new Date(8640000000000000);
  if (nextIncome) {
    const nextDate = new Date(nextIncome.date);
    nextDate.setHours(0, 0, 0, 0);
    endBoundary = new Date(nextDate.getTime() - 1);
  }

  return { startBoundary, endBoundary, nextIncome };
};

export const calculatePaycheckDebitSpend = (
  transactions: PaycheckTransaction[] = [],
  accounts: any[] = [],
  startBoundary: Date,
  endBoundary: Date,
  userId?: string
): number => getUserTransactions(transactions, userId)
  .filter(tx => {
    const date = new Date(tx.date);
    if (Number.isNaN(date.getTime()) || date < startBoundary || date > endBoundary) return false;

    const amount = Number.parseFloat(String(tx.amount ?? 0));
    const isIncome = tx.transaction_type === 'income' || tx.transaction_type === 'cash_in';
    if (isIncome || !(amount > 0) || tx.notes === 'VAULT_STASH') return false;

    const account = accounts.find(a => a.id === tx.payment_method_id);
    const isCreditPurchase = account &&
      (account.type === 'Credit' || account.classification === 'Credit Card');

    return !isCreditPurchase;
  })
  .reduce((sum, tx) => sum + Math.abs(Number.parseFloat(String(tx.amount ?? 0)) || 0), 0);
