// pages/Budget.tsx
import { useSearchParams } from 'react-router-dom';
import { useNavigate } from 'react-router-dom';
import React, { useState, useEffect, useCallback, useRef } from 'react';
import { BudgetItem, Account, Biller, PaymentSchedule, CategorizedSetupItem, SavedBudgetSetup, BudgetCategory, Installment, Wallet } from '../types';
import { Plus, ChartPie, Check, ChevronDown, Trash2, Save, Wallet as WalletIcon, ArrowLeft, Upload, ZoomIn, Eye, ZoomOut, Download, CheckCircle2, X, AlertTriangle, Info, Archive, RotateCcw, List, Hand, Sparkles, ReceiptText, ArrowDownToLine, BanknoteArrowDown, Menu, Pencil } from 'lucide-react';
import { PinProtectedAction } from '../src/components/PinProtectedAction';
import { createBudgetSetupFrontend, updateBudgetSetupFrontend } from '../src/services/budgetSetupsService';
import { createTransaction, getAllTransactions, updateTransaction, updateTransactionAndSyncSchedule, createPaymentScheduleTransaction, uploadTransactionReceipt, getTransactionsByPaymentSchedule, getReceiptSignedUrl, deleteTransactionAndRevertSchedule, getAllStashTransactions, createTransfer } from '../src/services/transactionsService';
import type { SupabaseTransaction, SupabaseMonthlyPaymentSchedule } from '../src/types/supabase';
import { aggregateCreditCardPurchases } from '../src/utils/paymentStatus';
import { getScheduleExpectedAmount } from '../src/utils/linkedAccountUtils';
import { getBillerAmountForDate } from '../src/utils/billers';
import { getPaymentSchedulesByPeriod, recordPaymentViaTransaction } from '../src/services/paymentSchedulesService';
import { combineDateWithCurrentTime, getTodayIso, toLocalDateInputValue } from '../src/utils/dateUtils';
import { getWalletsForCurrentUser } from '../src/services/walletsService';
import { useTheme } from '../src/contexts/ThemeContext';
import useMediaQuery from '../src/hooks/useMediaQuery';
import { BudgetSetupsList } from '../src/components/BudgetSetupsList';
import { PageHeader } from '../src/components/PageHeader';
import { guardFundStashOverdraft } from '../pages/transactions';
import { useIncomeSlicer } from '../src/components/useIncomeSlicer'; 
import { recordCreditPayment } from '../src/services/transactionsService';
import { calculateBillingCycles } from '../src/utils/billingCycles';
import { getPayScheduleRules, PayScheduleRule } from '../src/services/payScheduleService';
import { getActiveRuleForMonth, generatePayPeriodsForMonth, findPayPeriodForDueDate, PayPeriod } from '../src/utils/payPeriodUtils';
import { getPayPeriodLabel } from '../src/utils/payPeriodUtils'; // Or ensure it's imported correctly from your utils path
import { fetchPaySchedules } from '../src/services/payScheduleService'; 
import { SandboxView } from '../src/components/SandboxView';
import { processBudeeTransaction } from '../src/services/budeeService';
import { determineItemPeriod } from '../src/utils/budgetEngine';
import { findPaycheckIncomeForTab, getPaycheckDateWindow, getUserTransactions, isPrimaryPaycheckIncome } from '../src/utils/paycheckCalculations';
import { processCreditAccount } from '../src/utils/statementAggregator';
import { generateCreditBuckets, getBucketForMonth } from '../src/utils/bucketEngine';
import { getCreditStatementTotal } from '../src//utils/creditEngines/creditEngineRouter';
import { SyncIndicator, SyncStatus } from '../src/components/SyncIndicator';
import { createPortal } from 'react-dom';
import { getCreditStatementsByPeriod } from '../src/services/statementsService';
import { useAuth } from '../src/contexts/AuthContext';

interface BudgetProps {
  items: BudgetItem[];
  accounts: Account[];
  billers: Biller[];
  categories: BudgetCategory[];
  savedSetups: SavedBudgetSetup[];
  setSavedSetups: React.Dispatch<React.SetStateAction<SavedBudgetSetup[]>>;
  onAdd: (item: BudgetItem) => void;
  onUpdateBiller: (biller: Biller) => Promise<void>;
  onMoveToTrash?: (setup: SavedBudgetSetup) => void;
  onReloadSetups?: () => Promise<void>;
  onReloadBillers?: () => Promise<void>;
  onUpdateInstallment?: (installment: Installment) => Promise<void>;
  installments?: Installment[];
  onTransactionCreated?: () => void;
  onTransactionDeleted?: () => void;
  onArchiveBudget?: (setup: SavedBudgetSetup) => Promise<void>;
  onReopenBudget?: (setup: SavedBudgetSetup) => Promise<void>;
  userProfile?: any;
  // 🟢 NEW: Allow the component to receive the people table
  people?: { id: string; name: string; [key: string]: any }[]; 
  onTransactionClick?: (transaction: SupabaseTransaction) => void;
}

// Add this type definition near the top of your file
type TimelineNode = {
  id: string;
  name: string;
  amount: number;
  type: 'bill' | 'installment' | 'credit' | 'stash' | 'expense';
  dueDate: number;
  displayDueDate: string; 
  isPaid: boolean;
  isIncluded: boolean;
  isTargetMet?: boolean;
  partialTargetAmount?: number;
  categoryName?: string;
  rawItem: any;
  subItems?: TimelineNode[]; 
  frontedInfo?: { txId: string; accountId: string } | null; // 🟢 NEW: Tracks if we owe savings!
  periodAmountPaid?: number;
};




const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

const getNextAvailableDate = (existingSetups: SavedBudgetSetup[]) => {
  // 1. If no budgets exist, default to the current real-world month
  if (!existingSetups || existingSetups.length === 0) {
    const now = new Date();
    return { 
      month: MONTHS[now.getMonth()], 
      year: now.getFullYear() 
    };
  }

  // 2. Find the absolute latest setup
  const latestSetup = existingSetups.reduce((latest, current) => {
    const currentYear = current.data?._year || new Date().getFullYear();
    const currentMonthIdx = MONTHS.indexOf(current.month);
    
    const latestYear = latest.data?._year || new Date().getFullYear();
    const latestMonthIdx = MONTHS.indexOf(latest.month);

    if (currentYear > latestYear) return current;
    if (currentYear === latestYear && currentMonthIdx > latestMonthIdx) return current;
    return latest;
  });

  const latestYear = latestSetup.data?._year || new Date().getFullYear();
  const latestMonthIdx = MONTHS.indexOf(latestSetup.month);

  // 3. Calculate the next month (handling the December -> January rollover)
  let nextMonthIdx = latestMonthIdx + 1;
  let nextYear = latestYear;

  if (nextMonthIdx > 11) {
    nextMonthIdx = 0;
    nextYear += 1;
  }

  return { 
    month: MONTHS[nextMonthIdx], 
    year: nextYear 
  };
};


const isBillerActiveForPeriod = (biller: Biller, month: string, year: number): boolean => {
  const monthIdx = MONTHS.indexOf(month);
  if (monthIdx === -1) return false;

  const actYear = parseInt(biller.activationDate.year);
  const actMonthIdx = MONTHS.indexOf(biller.activationDate.month);
  if (isNaN(actYear) || actMonthIdx === -1) return false;

  if (year < actYear || (year === actYear && monthIdx < actMonthIdx)) {
    return false;
  }

  if (biller.deactivationDate) {
    const deactYear = parseInt(biller.deactivationDate.year);
    const deactMonthIdx = MONTHS.indexOf(biller.deactivationDate.month);
    if (!isNaN(deactYear) && deactMonthIdx !== -1) {
      if (year > deactYear || (year === deactYear && monthIdx >= deactMonthIdx)) {
        return false;
      }
    }
  }

  return true;
};

const BUDGET_SETUP_STATUS = {
  SAVED: 'Saved',
  ACTIVE: 'Active',
  COMPLETED: 'Completed'
} as const;

const AUTO_SAVE_DEBOUNCE_MS = 3000;
const AUTO_SAVE_STATUS_TIMEOUT_MS = 3000;

const TRANSACTION_AMOUNT_TOLERANCE = 1;
const TRANSACTION_MIN_NAME_LENGTH = 3;
const TRANSACTION_DATE_GRACE_DAYS = 7;
type BudgetScheduleTx = { id: string; name: string; amount: number; date: string; paymentMethodId: string; receiptUrl?: string | null };

const STASH_GO_LIVE = new Date(2026, 2, 1);
const isLegacyBudget = (year: number, month: string): boolean => {
  const monthIdx = MONTHS.indexOf(month);
  if (monthIdx === -1) return false;
  const budgetStart = new Date(year, monthIdx, 1);
  return budgetStart < STASH_GO_LIVE;
};


const parseIsoMonthStart = (iso: any): Date | null => {
  if (!iso || typeof iso !== 'string' || !iso.includes('-')) return null;
  try {
    const parts = iso.split('-');
    const y = parseInt(parts[0], 10);
    const m = parseInt(parts[1], 10);
    if (isNaN(y) || isNaN(m)) return null;
    return new Date(y, m - 1, 1);
  } catch (e) {
    return null;
  }
};


const isCategoryActiveForBudget = (
  cat: BudgetCategory,
  selectedYear: number,
  selectedMonthName: string
): boolean => {
  try {
    if (!cat) return false;
    const monthIndex = MONTHS.indexOf(selectedMonthName);
    if (monthIndex < 0) return cat.active !== false;

    const budgetMonthStart = new Date(selectedYear, monthIndex, 1);
    const deactivationDate = cat.deactivatedAt ? parseIsoMonthStart(cat.deactivatedAt) : null;
    const reactivationDate = cat.reactivatedFrom ? parseIsoMonthStart(cat.reactivatedFrom) : null;
    
    if (!deactivationDate && !reactivationDate) return cat.active !== false;
    if (deactivationDate && !reactivationDate) return budgetMonthStart < deactivationDate;
    if (!deactivationDate && reactivationDate) return budgetMonthStart >= reactivationDate;

    if (deactivationDate && budgetMonthStart < deactivationDate) return true;
    if (reactivationDate && budgetMonthStart >= reactivationDate) return true;
    return false;
  } catch (e) {
    return true; 
  }
};

const shouldRenderCategorySection = (
  cat: BudgetCategory,
  hasData: boolean,
  selectedYear: number,
  selectedMonthName: string
): boolean => {
  try {
    if (!cat) return false;
    const isActive = isCategoryActiveForBudget(cat, selectedYear, selectedMonthName);
    
    if (cat.deactivatedAt) {
      const monthIndex = MONTHS.indexOf(selectedMonthName);
      if (monthIndex >= 0) {
        const budgetMonthStart = new Date(selectedYear, monthIndex, 1);
        const deactivationDate = parseIsoMonthStart(cat.deactivatedAt);
        const reactivationDate = cat.reactivatedFrom ? parseIsoMonthStart(cat.reactivatedFrom) : null;
        
        if (deactivationDate) {
          const inGap = budgetMonthStart >= deactivationDate && (!reactivationDate || budgetMonthStart < reactivationDate);
          if (inGap) return false;
        }
      }
    }

    if (cat.flexiMode === false && !hasData) return false;
    return isActive || hasData;
  } catch (e) {
    return true; 
  }
};

const isCategoryLegacyForBudget = (
  cat: BudgetCategory,
  selectedYear: number,
  selectedMonthName: string
): boolean => {
  try {
    if (!cat || !cat.deactivatedAt) return false;
    const monthIndex = MONTHS.indexOf(selectedMonthName);
    if (monthIndex < 0) return false;

    const budgetMonthStart = new Date(selectedYear, monthIndex, 1);
    const deactivationDate = parseIsoMonthStart(cat.deactivatedAt);

    if (deactivationDate && budgetMonthStart >= deactivationDate) return false;

    if (cat.legacyFrom) {
      const legacyFromDate = parseIsoMonthStart(cat.legacyFrom);
      if (legacyFromDate) return budgetMonthStart >= legacyFromDate;
    }

    return true;
  } catch (e) {
    return false;
  }
};

const calculateBudgetRemaining = (
  setup: SavedBudgetSetup,
  transactions: SupabaseTransaction[],
  selectedYear: number,
  accounts: Account[] = [] // 🟢 Added accounts to filter out credit swipes
): number => {
  try {
    if (!setup || !setup.data) return 0;
    
    const monthName = setup.month;
    const monthIndex = MONTHS.indexOf(monthName);
    if (monthIndex === -1) return 0;

    // 1. Find actual income transactions for this specific month & year
    const monthIncomes = (transactions || []).filter(tx => {
      if (tx.transaction_type !== 'income') return false;
      const txDate = new Date(tx.date);
      return txDate.getMonth() === monthIndex && txDate.getFullYear() === selectedYear;
    });

    const hasLiveIncome = monthIncomes.length > 0 || (setup.data._actualSalary && setup.data._actualSalary.trim() !== '');

    // 2. Calculate the Income baseline
    let totalIncome = 0;
    if (monthIncomes.length > 0) {
      totalIncome = monthIncomes.reduce((sum, tx) => sum + Math.abs(parseFloat(tx.amount as any) || 0), 0);
    } else {
      const actualStr = setup.data._actualSalary;
      const projectedStr = setup.data._projectedSalary;
      const actualValue = actualStr && actualStr.trim() !== '' ? parseFloat(actualStr) : null;
      const baseSalary = projectedStr !== undefined ? parseFloat(projectedStr) || 0 : 0;
      totalIncome = actualValue !== null && !isNaN(actualValue) ? actualValue : baseSalary;
    }

    // 3. TRACKING MODE: If actual income exists, calculate live debit spend
    if (hasLiveIncome) {
      const actualDebitSpend = (transactions || []).filter(tx => {
        const txDate = new Date(tx.date);
        if (txDate.getMonth() !== monthIndex || txDate.getFullYear() !== selectedYear) return false;
        
        // Exclude inflows and hidden system transfers
        if (tx.transaction_type === 'income' || tx.transaction_type === 'cash_in' || tx.notes === 'VAULT_STASH') return false;
        
        // Exclude manual transfers and credit payments (moving money, not spending it)
        if (tx.transaction_type === 'transfer' || tx.transaction_type === 'credit_payment') return false;

        // 🟢 Exclude Credit Card purchases to get true Cash Remaining
        const linkedAccount = accounts.find(a => a.id === tx.payment_method_id);
        if (linkedAccount && (linkedAccount.type === 'Credit' || linkedAccount.classification === 'Credit Card')) return false;

        return tx.amount > 0;
      }).reduce((sum, tx) => sum + Math.abs(parseFloat(tx.amount as any) || 0), 0);

      return totalIncome - actualDebitSpend;
    }

    // 4. PLANNING MODE: Fallback to Projected Income - Budgeted Spend
    const totalSpend = setup.totalAmount || 0;
    return totalIncome - totalSpend;
  } catch (e) {
    return 0;
  }
};


const Portal: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [mounted, setMounted] = React.useState(false);

  React.useEffect(() => {
    setMounted(true);
    return () => setMounted(false);
  }, []);

  return mounted ? createPortal(children, document.body) : null;
};


const TimelineCard = ({ 
  item, 
  isSettled, 
  onToggle, 
  onPay,
  onInfo,
  onTogglePartial,         // 🟢 MUST BE HERE
  onUpdatePartialAmount,    // 🟢 MUST BE HERE
  onDelete
}: { 
  item: TimelineNode, 
  isSettled: boolean, 
  onToggle: () => void, 
  onPay: () => void,
  onInfo: (subItemId?: string) => void,
  onTogglePartial?: () => void,                  // 🟢 MUST BE HERE
  onUpdatePartialAmount?: (amount: number) => void, // 🟢 MUST BE HERE
  onDelete?: () => void
}) => {


    // 🟢 Local state for the accordion toggle
    const [isExpanded, setIsExpanded] = React.useState(false);
  
    // 🟢 NEW: Reference to programmatically control the swipe menu
    const scrollRef = React.useRef<HTMLDivElement>(null);
  

  // 🟢 Detect if this card is in "Reimbursement Mode"
  const isFronted = !!item.frontedInfo;
  const hasSubItems = item.subItems && item.subItems.length > 0;

  return (
    <div className="relative w-full">
      
            {/* 🟢 LEFT GUTTER: CALENDAR BADGE & MENU BUTTON */}
            <div className="absolute top-4 -left-[45px] z-20 flex flex-col items-center gap-3">
        
        {/* CALENDAR BADGE */}
        <div className="flex flex-col items-center justify-center w-10 bg-white dark:bg-gray-800 border-2 border-black rounded-lg overflow-hidden shadow-[2px_2px_0px_0px_rgba(0,0,0,1)]">
          <span className={`w-full text-white text-[9px] font-black uppercase text-center py-0.5 tracking-widest border-b-2 border-black ${isSettled ? 'bg-gray-500' : 'bg-red-500'}`}>Due</span>
          <span className={`text-[14px] leading-tight font-black py-1 ${isSettled ? 'text-gray-500' : 'text-gray-900 dark:text-gray-100'}`}>{item.dueDate}</span>
        </div>

        {/* 🟢 PROGRAMMATIC MENU BUTTON */}
        {!isSettled && (
          <button 
            type="button"
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              if (scrollRef.current) {
                const isOpened = scrollRef.current.scrollLeft > 20;
                scrollRef.current.scrollTo({ 
                  left: isOpened ? 0 : scrollRef.current.scrollWidth, 
                  behavior: 'smooth' 
                });
              }
            }}
            className="w-7 h-7 bg-amber-400 hover:bg-amber-500 text-black border-2 border-black rounded-full flex items-center justify-center shadow-[1.5px_1.5px_0px_0px_rgba(0,0,0,1)] active:shadow-none active:translate-x-[1px] active:translate-y-[1px] transition-all"
            title="Toggle Options"
          >
            <Menu className="w-3.5 h-3.5 stroke-[3]" />
          </button>
        )}

      </div>


      {/* 📦 THE SWIPEABLE TIMELINE WRAPPER */}
      <div className="relative w-full mb-1">

                        {/* 🟠 UNDERLYING REVEAL TRAY (Clickable) */}
        <div className="absolute top-[2px] right-2 w-[90px] bottom-[12px] rounded-[1.25rem] border-[3px] border-black shadow-[4px_4px_0px_0px_rgba(0,0,0,1)] flex flex-col transition-colors z-0 overflow-hidden bg-gray-100 dark:bg-gray-800">
          
          {/* Top Half: Include Toggle */}
          <div className={`flex flex-col items-center justify-center transition-colors ${item.type === 'credit' ? 'flex-1 border-b-[3px] border-black' : 'h-full'} ${item.isIncluded ? 'bg-[#E8F5E9]' : 'bg-[#FFEBEE]'}`}>
            <span className={`text-[9px] font-black uppercase tracking-wider mb-1 ${item.isIncluded ? 'text-[#2E7D32]' : 'text-[#C62828]'}`}>
              {item.isIncluded ? 'Included' : 'Skipped'}
            </span>
            <div className={`w-[32px] h-[18px] rounded-full border-2 border-black relative transition-colors ${item.isIncluded ? 'bg-indigo-600' : 'bg-gray-300 dark:bg-gray-600'}`}>
              <span className={`absolute top-[1px] w-[12px] h-[12px] rounded-full border-2 border-black bg-white transition-transform ${item.isIncluded ? 'left-[15px]' : 'left-[1px]'}`} />
            </div>
          </div>

          {/* Bottom Half: Partial Toggle (ONLY FOR CREDIT CARDS) */}
          {item.type === 'credit' && (
            <div className={`flex flex-col items-center justify-center flex-1 transition-colors ${item.isPartialOverride ? 'bg-yellow-100' : 'bg-gray-200 dark:bg-gray-700'}`}>
              <span className={`text-[9px] font-black uppercase tracking-wider mb-1 ${item.isPartialOverride ? 'text-yellow-800' : 'text-gray-500'}`}>
                {item.isPartialOverride ? 'Partial' : 'Full Pay'}
              </span>
              <div className={`w-[32px] h-[18px] rounded-full border-2 border-black relative transition-colors ${item.isPartialOverride ? 'bg-yellow-500' : 'bg-gray-400 dark:bg-gray-600'}`}>
                <span className={`absolute top-[1px] w-[12px] h-[12px] rounded-full border-2 border-black bg-white transition-transform ${item.isPartialOverride ? 'left-[15px]' : 'left-[1px]'}`} />
              </div>
            </div>
          )}

        </div>


        {/* 🔵 FOREGROUND SCROLLER */}
<div ref={scrollRef} className="flex overflow-x-auto snap-x snap-mandatory scrollbar-hide pb-2 w-full relative z-10">

          
                              {/* MAIN CARD CONTENT */}
          {/* 🟢 ADDED 'relative' to this div so the button locks to its bottom corner */}
          <div className={`snap-start w-[calc(100%-8px)] ml-[2px] shrink-0 p-4 rounded-[1.25rem] border-[3px] flex flex-col transition-all shadow-[4px_4px_0px_0px_rgba(0,0,0,1)] relative ${
            !item.isIncluded ? 'bg-gray-100 dark:bg-gray-900 border-black grayscale-[0.5]' : 
            isFronted ? 'bg-blue-50 dark:bg-[#0f172a] border-blue-600 shadow-[4px_4px_0px_0px_rgba(37,99,235,1)]' : 
            isSettled ? 'bg-gray-100 dark:bg-gray-800 shadow-none border-black' : 'bg-white dark:bg-gray-800 border-black'
          }`}>
            
            {/* TOP HEADER ROW: Name & Amount */}
            <div className={`flex justify-between items-start gap-4 transition-opacity ${item.isIncluded ? (isSettled ? 'opacity-75 hover:opacity-100' : 'opacity-100') : 'opacity-60'}`}>
              
              {/* LEFT COLUMN: Title & Subtitle */}
              <div className="flex flex-col justify-center gap-1 min-w-0 flex-1">
                <h4 className={`text-sm md:text-base font-black truncate leading-tight ${
                  isSettled ? 'text-gray-600 dark:text-gray-400 line-through' : 
                  isFronted ? 'text-blue-800 dark:text-blue-300' : 'text-gray-900 dark:text-gray-100'
                }`}>
                  {item.name}
                </h4>
                
                {/* Clean, uncrowded subtitle row */}
                <div className="flex items-center mt-0.5">
                  {isFronted ? (
                    <span className="text-[11px] font-bold text-blue-600/90 dark:text-blue-400/90 whitespace-nowrap">
                      Paid using Savings
                    </span>
                  ) : (
                    <span className={`w-fit text-[9px] font-black px-2 py-0.5 border rounded uppercase tracking-wider ${
                      item.type === 'credit' ? 'bg-purple-100 text-purple-700 border-black' :
                      item.type === 'installment' ? 'bg-indigo-100 text-indigo-700 border-black' :
                      item.type === 'expense' ? 'bg-red-100 text-red-700 border-black' :
                      'bg-gray-100 text-gray-700 border-black'
                    }`}>
                      {item.type}
                    </span>
                  )}
                </div>
              </div>

                            {/* RIGHT COLUMN: Amount & Actions */}
                            <div className="flex flex-col items-end gap-1 shrink-0">
                
                {/* 🟢 EDITABLE AMOUNT TOGGLE */}
                {item.isPartialOverride && !isSettled ? (
                  <div className="flex flex-col items-end">
                    <div className="flex items-center">
                      <span className="text-sm md:text-base font-black text-gray-400 mr-0.5">₱</span>
                      <input 
                        type="number"
                        defaultValue={item.partialTargetAmount || item.amount}
                        onBlur={(e) => onUpdatePartialAmount?.(Number(e.target.value))}
                        onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }}
                        onClick={(e) => e.stopPropagation()}
                        className="w-[80px] text-right bg-transparent border-b-2 border-dashed border-gray-400 focus:border-indigo-600 focus:border-solid outline-none text-sm md:text-base font-black text-gray-900 dark:text-gray-100"
                      />

                    </div>
                    <span className="text-[8px] font-bold text-gray-500 uppercase tracking-wider mt-0.5">
                      of ₱{item.amount.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                    </span>
                  </div>
                ) : (
                  <span className={`text-sm md:text-base font-black text-right ${isSettled ? 'text-gray-500' : isFronted ? 'text-blue-800 dark:text-blue-300' : 'text-gray-900 dark:text-gray-100'}`}>
                    ₱{(item.isTargetMet && item.partialTargetAmount ? item.partialTargetAmount : item.amount).toLocaleString(undefined, { minimumFractionDigits: 2 })}
                  </span>
                )}
              {/* 🟢 NEW: Delete Button for Rollovers */}
                {item.rawItem?.isRollover && !isSettled && (
                  <button 
                    onClick={(e) => { e.preventDefault(); e.stopPropagation(); onDelete?.(); }} 
                    className="p-1.5 text-gray-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-900/30 rounded-lg transition-colors ml-1" 
                    title="Remove Rollover"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                )}


                
<div className="flex flex-col md:flex-row items-end md:items-center gap-2 md:mt-0">
                
                {/* Partially Paid Indicator */}
                {(item.periodAmountPaid || 0) > 0 && !isSettled && (
                  <div className="flex flex-col items-end mr-1 mt-1 md:mt-0">
                    <span className="text-[8px] font-black text-indigo-700 bg-indigo-100 border border-indigo-300 px-1.5 py-0.5 rounded shadow-[1px_1px_0px_0px_rgba(0,0,0,1)] uppercase tracking-wider mb-0.5">
                      Partially Paid
                    </span>
                    <span className="text-[9px] font-bold text-indigo-700 whitespace-nowrap">
                      Paid ₱{(item.periodAmountPaid || 0).toLocaleString(undefined, { minimumFractionDigits: 2 })} of ₱{item.amount.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                    </span>
                  </div>
                )}

                {isSettled ? (
                  <div className="flex items-center gap-1.5 h-6">
                    {/* The Badge Ternary */}
                    {item.isTargetMet && !item.isPaid ? (
                      <span className="text-[10px] font-black text-yellow-600 bg-yellow-100 px-2 py-0.5 rounded uppercase tracking-wider border border-yellow-300">
                        Target Met
                      </span>
                    ) : (
                      <span className="text-[10px] font-black text-green-600 flex items-center gap-1 uppercase tracking-wider">
                        <Check className="w-3 h-3" /> Paid
                      </span>
                    )}
                    
                    {/* The Receipt Button (Always shows for settled items) */}
                    <button onClick={(e) => { e.preventDefault(); e.stopPropagation(); onInfo(); }} className="p-1 text-gray-400 hover:text-indigo-600 transition-colors" title="View Payment Records">
                      <ReceiptText className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ) : (
                  <div className="flex items-center gap-2 h-6">
                    
                    {/* 🟢 THE FIX: Add the Receipt Button for Partially Paid items! */}
                    {(item.periodAmountPaid || 0) > 0 && (
                      <button onClick={(e) => { e.preventDefault(); e.stopPropagation(); onInfo(); }} className="p-1 text-gray-400 hover:text-indigo-600 transition-colors" title="View Payment Records">
                        <ReceiptText className="w-3.5 h-3.5" />
                      </button>
                    )}

                    <button 
                      type="button"
                      onClick={(e) => { e.preventDefault(); e.stopPropagation(); onPay(); }}
                      disabled={!item.isIncluded}
                      className={`px-3 h-6 text-white text-[10px] font-black uppercase rounded-lg border-2 shadow-[2px_2px_0px_0px_rgba(0,0,0,1)] transition-all flex items-center justify-center ${
                        !item.isIncluded ? 'bg-gray-400 border-gray-500 shadow-none cursor-not-allowed opacity-50' :
                        isFronted ? 'bg-blue-600 border-blue-800 shadow-[2px_2px_0px_0px_rgba(30,64,175,1)] hover:shadow-none hover:translate-x-[1px] hover:translate-y-[1px]' : 
                        'bg-indigo-600 border-black hover:shadow-none hover:translate-x-[1px] hover:translate-y-[1px]'
                      }`}
                    >
                      {isFronted ? 'Reimburse' : 'Pay'}
                    </button>
                  </div>
                )}

                </div>

              </div>
            </div>

            {/* 🟢 BOTTOM ACCORDION TRIGGER (Full-width & coherent) */}
            {hasSubItems && (
              <button 
                type="button"
                onClick={(e) => { e.preventDefault(); e.stopPropagation(); setIsExpanded(!isExpanded); }}
                className={`mt-3 pt-2 border-t flex items-center justify-between w-full text-[10px] font-black uppercase tracking-wider transition-colors ${
                  isFronted 
                    ? 'border-blue-500/20 text-blue-700/80 hover:text-blue-800 dark:text-blue-400/80 dark:hover:text-blue-300' 
                    : 'border-black/5 dark:border-white/10 text-gray-400 hover:text-indigo-600 dark:hover:text-indigo-400'
                }`}
              >
                <span>{item.subItems!.length} {item.subItems!.length === 1 ? 'item' : 'items'}</span>
                <ChevronDown className={`w-3.5 h-3.5 transition-transform duration-300 ${isExpanded ? 'rotate-180' : ''}`} />
              </button>
            )}

            {/* NESTED SUB-ITEMS ACCORDION */}
            {hasSubItems && (
              <div className={`transition-all duration-300 ease-in-out overflow-hidden ${isExpanded ? 'max-h-[1000px] opacity-100' : 'max-h-0 opacity-0'}`}>
                {/* ... (leave your sub-items content exactly as it is) ... */}

                <div className={`mt-4 pt-3 border-t-2 border-dashed flex flex-col gap-3 pl-1 ${isFronted ? 'border-blue-300' : 'border-black/10'}`}>
                  
                  {/* --- ME SECTION --- */}
                  <div className="flex flex-col gap-1.5">
                    <div className="flex justify-between items-center text-[10px] font-black uppercase tracking-wider text-blue-600 dark:text-blue-400">
                      <span>Me (Personal Share)</span>
                      <span className="text-blue-600 dark:text-blue-400 font-black">
                        ₱{item.subItems!.reduce((s, sub) => s + sub.amount, 0).toLocaleString(undefined, { minimumFractionDigits: 2 })}
                      </span>
                    </div>

                    <div className="flex flex-col gap-1.5 pl-2">
                      {item.subItems!.map(subItem => {
                        const isSubFronted = !!subItem.frontedInfo;
                        return (
                          <div key={subItem.id} className={`flex justify-between items-center text-xs group transition-opacity ${item.isIncluded ? 'opacity-100' : 'opacity-60'}`}>
                            <div className="flex items-center gap-2">
                              {/* 🟢 Bullet matches Budee's bg-blue-500 */}
                              <span className="w-1.5 h-1.5 rounded-full shrink-0 bg-blue-500" />
                              <span className={`font-bold ${isSettled || subItem.isPaid || !subItem.isIncluded ? 'text-gray-400 line-through' : 'text-gray-700 dark:text-gray-300'}`}>
                                {isSubFronted ? `Reimburse: ${subItem.name}` : subItem.name}
                              </span>

                            </div>

                            <div className="flex items-center gap-2">
                              {/* 🟢 Amount text matches Budee's text-blue-800 dark:text-blue-200 */}
                              <span className={`font-black ${isSettled || subItem.isPaid || !subItem.isIncluded ? 'text-gray-400 line-through' : 'text-blue-800 dark:text-blue-200'}`}>
                                ₱{subItem.amount.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                              </span>


                              {/* Settled status badge & receipt viewer shortcut */}
                              {subItem.isPaid && (
                                <div className="flex items-center gap-1">
                                  <span className="text-[9px] font-black text-green-600 flex items-center gap-0.5 uppercase tracking-wider">
                                    <svg xmlns="http://www.w3.org/2000/svg" width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
                                      <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14" />
                                      <polyline points="22 4 12 14.01 9 11.01" />
                                    </svg> 
                                    Settled
                                  </span>
                                  <button 
                                    onClick={(e) => { e.preventDefault(); e.stopPropagation(); onInfo(subItem.id); }} 
                                    className="p-0.5 text-gray-400 hover:text-indigo-600 transition-colors" 
                                    title="View Payment Records"
                                  >
                                    <ReceiptText className="w-3 h-3" />
                                  </button>
                                </div>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>

                                    {/* --- BUDEE SECTION (Reimbursable shares on this statement) --- */}
                                    {item.rawItem?.reimbursableItems && item.rawItem.reimbursableItems.length > 0 && (
                    <div className="flex flex-col gap-1.5 pt-2 border-t border-dashed border-gray-200 dark:border-gray-700">
                      <div className="flex justify-between items-center text-[10px] font-black uppercase tracking-wider text-blue-600 dark:text-blue-400">
                        <span>Budee (Reimbursable)</span>
                        <span>
                          ₱{item.rawItem.reimbursableItems.reduce((s: number, b: any) => s + b.amount, 0).toLocaleString(undefined, { minimumFractionDigits: 2 })}
                        </span>
                      </div>

                      <div className="flex flex-col gap-1.5 pl-2">
                      {item.rawItem.reimbursableItems.map((budeeItem: any) => {
                          const isBudeeFronted = !!budeeItem.frontedInfo;
                          return (
                            <div key={budeeItem.id} className="flex justify-between items-center text-xs">
                              <div className="flex items-center gap-2">
                                <span className="w-1.5 h-1.5 rounded-full bg-blue-500 shrink-0" />
                                <span className={`font-bold ${isSettled || budeeItem.isPaid ? 'text-gray-400 line-through' : 'text-gray-700 dark:text-gray-300'}`}>
                                  {isBudeeFronted ? `Reimburse: ${budeeItem.name}` : budeeItem.name}
                                </span>
                              </div>
                              <div className="flex items-center gap-2">
                                <span className={`font-black ${isSettled || budeeItem.isPaid ? 'text-gray-400 line-through' : 'text-blue-800 dark:text-blue-200'}`}>
                                  ₱{budeeItem.amount.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                                </span>
                                {budeeItem.isPaid && (
                                  <div className="flex items-center gap-1">
                                    <span className="text-[9px] font-black text-green-600 flex items-center gap-0.5 uppercase tracking-wider">
                                      <svg xmlns="http://www.w3.org/2000/svg" width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
                                        <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14" />
                                        <polyline points="22 4 12 14.01 9 11.01" />
                                      </svg> 
                                      Settled
                                    </span>
                                    <button 
                                      onClick={(e) => { e.preventDefault(); e.stopPropagation(); onInfo(budeeItem.id); }} 
                                      className="p-0.5 text-gray-400 hover:text-indigo-600 transition-colors" 
                                      title="View Payment Records"
                                    >
                                      <ReceiptText className="w-3 h-3" />
                                    </button>
                                  </div>
                                )}
                              </div>
                            </div>
                          );
                        })}

                      </div>
                    </div>
                  )}


                  {/* --- TOTAL STATEMENT BILL FOOTER --- */}
                  {item.rawItem?.totalStatementBalance && item.rawItem.totalStatementBalance > item.amount && (
                    <div className="pt-2 border-t-2 border-black/10 flex justify-between items-center text-xs font-black">
                      <span className="text-[10px] uppercase tracking-widest text-gray-400">Total Statement Bill</span>
                      <span className="text-gray-900 dark:text-gray-100">
                        ₱{item.rawItem.totalStatementBalance.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                      </span>
                    </div>
                  )}

                </div>
              </div>
            )}

                          


          </div>

                                                  {/* INVISIBLE SCROLL SPACER (Click Targets) */}
          <div className={`snap-end w-[90px] shrink-0 grid z-20 ${item.type === 'credit' ? 'grid-rows-2' : 'grid-rows-1'}`}>
            
            {/* Top Half: Include Toggle */}
            <div 
              className={`w-full h-full cursor-pointer ${item.type === 'credit' ? 'min-h-[55px]' : 'min-h-[110px]'}`}
              onClick={(e) => { 
                e.stopPropagation(); 
                onToggle(); 
              }}
            />

            {/* Bottom Half: Partial Toggle (ONLY FOR CREDIT CARDS) */}
            {item.type === 'credit' && (
              <div 
                className="w-full h-full min-h-[55px] cursor-pointer" 
                onClick={(e) => { 
                  e.stopPropagation(); 
                  onTogglePartial?.(); 
                }}
              />
            )}
          </div>



        </div>
      </div>
    </div>
  );
};









const Budget: React.FC<BudgetProps> = ({ 
  accounts = [], 
  billers = [], 
  categories = [], 
  savedSetups = [], 
  setSavedSetups, 
  onUpdateBiller, 
  onMoveToTrash, 
  onReloadSetups, 
  onReloadBillers, 
  onUpdateInstallment, 
  installments = [], 
  onTransactionCreated, 
  onTransactionDeleted, 
  onArchiveBudget, 
  onReopenBudget, 
  userProfile,
  people = [],
  onTransactionClick 
}) => {
// Safe console log
console.log("Budget Setup Categories:", (categories || []).map(c => c?.name));

const { getAccentClasses } = useTheme();
const { userProfile: authProfile } = useAuth();
const currentUserId = authProfile?.user_id || userProfile?.user_id || authProfile?.id || userProfile?.id;

const isMobile = useMediaQuery('(max-width: 767px)');
const [view, setView] = useState<'summary' | 'setup'>('summary');
const [selectedMonth, setSelectedMonth] = useState(MONTHS[new Date().getMonth()]);
const [selectedTiming, setSelectedTiming] = useState<'1/2' | '2/2'>('1/2');
const [selectedYear, setSelectedYear] = useState(new Date().getFullYear());

const [creditStatements, setCreditStatements] = useState<any[]>([]);

    // 🟢 BUDGET ENGINE: Fetch the exact statement dates for this month
    useEffect(() => {
      const loadStatements = async () => {
        const monthIndex = MONTHS.indexOf(selectedMonth) + 1;
        const statementPeriod = `${selectedYear}-${String(monthIndex).padStart(2, '0')}`;
        
        console.log(`[TRACER 1] Fetching DB statements for period: ${statementPeriod}`);
        
        const { data } = await getCreditStatementsByPeriod(statementPeriod);
        
        console.log(`[TRACER 2] DB returned:`, data);
        
        if (data) {
          setCreditStatements(data);
        }
      };
  
      loadStatements();
    }, [selectedMonth, selectedYear]);
  


  // 🟢 NEW: Transaction Viewer State
  const [selectedTx, setSelectedTx] = useState<SupabaseTransaction | null>(null);
  const [receiptSignedUrl, setReceiptSignedUrl] = useState<string | null | undefined>(undefined);
  const [previewReceiptUrl, setPreviewReceiptUrl] = useState<string | null>(null);
  const [zoom, setZoom] = useState(0.5);

  // Fetch signed URL when a transaction with a receipt is opened
  useEffect(() => {
    if (selectedTx?.receipt_url) {
      setReceiptSignedUrl(undefined);
      getReceiptSignedUrl(selectedTx.receipt_url)
        .then(url => setReceiptSignedUrl(url))
        .catch(() => setReceiptSignedUrl(null));
    } else {
      setReceiptSignedUrl(null);
    }
  }, [selectedTx]);


const [showSandbox, setShowSandbox] = useState(false);

const [timelinePage, setTimelinePage] = useState<'upcoming' | 'ledger'>('upcoming');



const [isSlicerExpanded, setIsSlicerExpanded] = useState(false);

const [summaryBreakdownModal, setSummaryBreakdownModal] = useState<{ 
  category: string, 
  total: number, 
  breakdown: { 
    id: string, 
    name: string, 
    amount: number, 
    type: string, 
    subItems?: { id: string, name: string, amount: number, type: string }[],
    reimbursableItems?: { id: string, name: string, amount: number, type: string }[]
  }[] 
} | null>(null);

const [expandedBreakdownIds, setExpandedBreakdownIds] = useState<Set<string>>(new Set());




const sortedSetups = React.useMemo(() => {
  return [...(savedSetups || [])].sort((a, b) => {
    const yearA = parseInt(a.data?._year || new Date().getFullYear().toString());
    const yearB = parseInt(b.data?._year || new Date().getFullYear().toString());
    
    if (yearA !== yearB) return yearA - yearB;
    return MONTHS.indexOf(a.month) - MONTHS.indexOf(b.month);
  });
}, [savedSetups]);

const budgetInstallments = React.useMemo(
  () => (installments || []).filter(installment => installment.status !== 'pending'),
  [installments]
);

{/* TO: Expand the filter to include Loans and Liabilities */}
const creditBudgetAccounts = React.useMemo(() => {
  return (accounts || [])
    .filter(acc => 
      acc?.type === 'Credit' || 
      acc?.classification === 'Credit Card' || 
      acc?.type === 'Loan' || 
      acc?.classification === 'Loan' || 
      acc?.type === 'Liability'
    )
    .map(acc => {
      // 🟢 THE FIX: Inject the date into a custom safe property so we don't break the Bucket Math!
      const savedStatement = creditStatements.find(s => s.account_id === acc.id);
      if (savedStatement && savedStatement.due_date) {
        const exactDay = savedStatement.due_date.split('-')[2];
        const dayString = String(parseInt(exactDay, 10));
        
        return { 
          ...acc, 
          exactStatementDueDay: dayString, // <-- Safe property
          hasExactStatementDue: true 
        };
      }
      return acc;
    });
}, [accounts, creditStatements]); 








const effectiveCategories = React.useMemo(() => {
  const list = [...(categories || [])];
  
  // 🟢 NEW: Force inject 'Fixed' so rollovers always have a home in the UI!
  if (!list.some(c => c?.name === 'Fixed')) {
    list.push({
      id: 'system-fixed-category',
      name: 'Fixed',
      active: true,
      flexiMode: false
    });
  }

  if (!list.some(c => c?.name === 'Credit')) {
    list.push({
      id: 'system-credit-category',
      name: 'Credit',
      active: true,
      flexiMode: false
    });
  }
  // ... rest of the code ...
  
    // 🟢 Inject Budee In (Receivables) and Budee Out (Payables)
    if (!list.some(c => c?.name === 'Budee Out')) {
      list.push({
        id: 'system-budee-out-category',
        name: 'Budee Out',
        active: true,
        flexiMode: false
      });
    }
  
    if (!list.some(c => c?.name === 'Budee In')) {
      list.push({
        id: 'system-budee-in-category',
        name: 'Budee In',
        active: true,
        flexiMode: false
      });
    }
  
  
  return list;
}, [categories]);

  
  
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
    
// 🟢 THE PHANTOM FIX: Reload setups on month/year change — but NEVER while a
// local edit's auto-save is still pending, or it will clobber the toggle.
useEffect(() => {
  if (onReloadSetups && !autoSaveTimeoutRef.current) {
    onReloadSetups();
  }
}, [selectedMonth, selectedYear, onReloadSetups]);

// 🟢 NEW: Also reload transactions when switching months to prevent stale state
useEffect(() => {
  reloadTransactions();
}, [selectedMonth, selectedYear]);


  useEffect(() => {
    const viewParam = searchParams.get('view');
    const monthParam = searchParams.get('month');
    const yearParam = searchParams.get('year');
    const timingParam = searchParams.get('timing');

    if (viewParam === 'setup') {
      if (monthParam) setSelectedMonth(monthParam);
      if (yearParam) setSelectedYear(parseInt(yearParam, 10));
      if (timingParam === '1/2' || timingParam === '2/2') setSelectedTiming(timingParam);
      
      setView('setup');
    }
  }, []);

  useEffect(() => {
    if (view === 'setup') {
      const params = new URLSearchParams();
      params.set('view', 'setup');
      params.set('month', selectedMonth);
      params.set('year', String(selectedYear));
      params.set('timing', selectedTiming);
      
      // 🟢 GUARD 1: Only update the URL if the parameters actually changed
      if (searchParams.toString() !== params.toString()) {
        navigate(`?${params.toString()}`, { replace: true });
      }
    } else {
      // 🟢 GUARD 2: Only clear the URL if we are actively leaving a setup view.
      // This stops the Budget page from cancelling your clicks to other pages!
      if (searchParams.has('view')) {
        navigate('', { replace: true });
      }
    }
  }, [view, selectedMonth, selectedYear, selectedTiming, navigate, searchParams]);

  

  const [setupData, setSetupData] = useState<{ [key: string]: CategorizedSetupItem[] }>({});
  const [removedIds, setRemovedIds] = useState<Set<string>>(new Set());
  
    // 🟢 UPDATED: Supports Budee and Fronted flags
    const [showCreditPayModal, setShowCreditPayModal] = useState<{ 
      accountId: string; 
      totalCount?: number;
      bank: string; 
      items: { 
        id: string; 
        name: string; 
        amount: number; 
        type: 'base' | 'installment'; 
        frontedInfo?: any; 
        isBudee?: boolean; 
        debtorName?: string; 
      }[];
    } | null>(null);
  

  
  const [showBudeeCarousel, setShowBudeeCarousel] = useState<{
    installment: Installment;
    scheduleId: string;
    budeeName: string;
    budeeId: string;
    amount: number;
    direction: 'user_owes_budee' | 'budee_owes_user' | 'reimburse';
    hasUnappliedCollection?: boolean;
    totalCollected?: number;
    collectionAccountId?: string;
    frontedTxId?: string; // 🟢 NEW: Tracks the original transaction so we can untag it!
  } | null>(null);



  
  
  // Around line 316
  const [excludedCreditIds, setExcludedCreditIds] = useState<Set<string>>(new Set());
// 🟢 NEW: State to store custom targets. Saves as { "credit-id-period": 5000 }
const [creditOverrides, setCreditOverrides] = useState<Record<string, number>>({}); 



  const isFocusedRef = useRef(false);
  const [excludedInstallmentIds, setExcludedInstallmentIds] = useState<Set<string>>(new Set());

  const [projectedSalary, setProjectedSalary] = useState<string>('11000');
  const [actualSalary, setActualSalary] = useState<string>('');

// The new tab-mapped income states
const [projectedSalaryByPeriod, setProjectedSalaryByPeriod] = useState<Record<number, string>>({ 1: '11000' });
const [actualSalaryByPeriod, setActualSalaryByPeriod] = useState<Record<number, string>>({});

// The master control for which tab is currently active
const [activePeriodIndex, setActivePeriodIndex] = useState<number>(1);

  // 🟢 ENGINE WAKE-UP: Forces the math to calculate immediately when the Budget opens!
  React.useEffect(() => {
    if (view === 'setup') {
      setActivePeriodIndex(1);
    }
  }, [view, selectedMonth]);



  // 🟢 ENGINE ADAPTER: Catches any leftover old function calls and safely routes them to the new unified engine!
  const getAccountPeriodIndex = (item: any) => {
    if (!item) return 1;
    return determineItemPeriod(item, currentPeriods, selectedMonth, selectedYear);
  };


  const [isProjectedFocused, setIsProjectedFocused] = useState(false);
  const [isActualFocused, setIsActualFocused] = useState(false);

  const [transactions, setTransactions] = useState<SupabaseTransaction[]>([]);

 





  
  const [wallets, setWallets] = useState<Wallet[]>([]);
  const [stashTopUps, setStashTopUps] = useState<SupabaseTransaction[]>([]);
  const [excludedWalletIds, setExcludedWalletIds] = useState<Set<string>>(new Set());
  const [flippedStashId, setFlippedStashId] = useState<string | null>(null); // 🟢 NEW STATE


  const [fundModal, setFundModal] = useState<{ wallet: Wallet } | null>(null);
  const [fundForm, setFundForm] = useState({ amount: '', date: '', notes: '', sourceAccountId: '' });
  const [fundSubmitting, setFundSubmitting] = useState(false);
  const [stashInfoModal, setStashInfoModal] = useState<{ wallet: Wallet } | null>(null);
  const [stashRepairModal, setStashRepairModal] = useState<{ wallet: Wallet; tx: SupabaseTransaction } | null>(null);
  const [stashRepairForm, setStashRepairForm] = useState({ sourceAccountId: '' });
  const [stashRepairSubmitting, setStashRepairSubmitting] = useState(false);
  const [stashStatusMsg, setStashStatusMsg] = useState<{ msg: string; type: 'success' | 'error' } | null>(null);

  const [creditInfoModal, setCreditInfoModal] = useState<{ account: Account } | null>(null);

  // Overdraft prompt state for Fund Stash operations
  const [overdraftPrompt, setOverdraftPrompt] = useState<{
    mode: 'block' | 'warn';
    accountId: string;
    accountName: string;
    currentBalance: number;
    transactionAmount: number;
    projectedBalance: number;
  } | null>(null);
  const [pendingFundAction, setPendingFundAction] = useState<(() => Promise<void>) | null>(null);

  const [archiveStatusMsg, setArchiveStatusMsg] = useState<{ msg: string; type: 'success' | 'error' } | null>(null);
  const [archiveSubmitting, setArchiveSubmitting] = useState(false);

  const [showArchived, setShowArchived] = useState(false);

  const [paymentSchedules, setPaymentSchedules] = useState<SupabaseMonthlyPaymentSchedule[]>([]);

  // 🟢 Rollover Prompt State for Budget Page
  const [rolloverPrompt, setRolloverPrompt] = useState<{
    show: boolean;
    accountId: string;
    accountName: string;
    remainingBalance: number;
    interestRate: number;
  }>({
    show: false,
    accountId: '',
    accountName: '',
    remainingBalance: 0,
    interestRate: 0
  });


 //Dynamic budget item distribution by due date
  const [payRules, setPayRules] = useState<PayScheduleRule[]>([]);
  const [currentPeriods, setCurrentPeriods] = useState<PayPeriod[]>([]);

         // 🟢 AUTO-EXPAND TODAY'S LEDGER CARD
  const [expandedLedgerIds, setExpandedLedgerIds] = useState<Set<string>>(() => {
    const todayStr = new Date().toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
    return new Set([`day-${todayStr}`]);
  });


      const dailyLedger = React.useMemo(() => {
    if (!transactions || transactions.length === 0) return [];

    const currentMonthIdx = MONTHS.indexOf(selectedMonth);
    const userTransactions = getUserTransactions(transactions, currentUserId);

    // The scheduled dates are only a fallback until the actual paycheck income
    // is recorded. Once recorded, the actual income date anchors the period.
    const scheduledPeriod = currentPeriods[activePeriodIndex - 1];
    let startBoundary = new Date(
      scheduledPeriod?.startDate || new Date(selectedYear, currentMonthIdx, 1)
    );
    startBoundary.setHours(0, 0, 0, 0);

    const scheduledEnd = new Date(
      scheduledPeriod?.endDate || new Date(selectedYear, currentMonthIdx + 1, 0)
    );
    scheduledEnd.setHours(23, 59, 59, 999);

    const currentTabIncomes = findPaycheckIncomeForTab(
      userTransactions,
      selectedMonth,
      selectedYear,
      activePeriodIndex,
      startBoundary,
      scheduledEnd,
      currentUserId
    );

    if (currentTabIncomes.length > 0) {
      startBoundary = new Date(currentTabIncomes[0].date);
      startBoundary.setHours(0, 0, 0, 0);
    }

    // Additional income records assigned to this same paycheck do not start
    // a new period. Only the next distinct paycheck assignment closes it.
    const currentPaycheckAssignment = currentTabIncomes[0]?.notes || undefined;
    const { endBoundary } = getPaycheckDateWindow(
      userTransactions,
      startBoundary,
      currentUserId,
      currentPaycheckAssignment
    );

    // 3. Filter transactions strictly within these dynamic boundaries
    const periodTransactions = userTransactions.filter(tx => {
      const txDate = new Date(tx.date);
      return txDate >= startBoundary && txDate <= endBoundary;
    }).sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());

    const groups: Record<string, { date: Date, dateStr: string, txs: any[], totalIncome: number, totalSpent: number }> = {};
    
    periodTransactions.forEach(tx => {
      const isIncome = tx.transaction_type === 'income' || tx.transaction_type === 'cash_in';
      const isExpense = !isIncome && tx.amount > 0 && tx.notes !== 'VAULT_STASH';
      
      if (isIncome || isExpense) {
        const txDate = new Date(tx.date);
        const dateStr = txDate.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
        
        const linkedAccount = accounts.find(a => a.id === tx.payment_method_id);
        const isCreditPurchase = isExpense && linkedAccount && (linkedAccount.type === 'Credit' || linkedAccount.classification === 'Credit Card');
        
        const processedTx = { ...tx, isCreditPurchase };

        if (!groups[dateStr]) {
          groups[dateStr] = { date: txDate, dateStr, txs: [], totalIncome: 0, totalSpent: 0 };
        }
        
        groups[dateStr].txs.push(processedTx);
        
        if (isIncome) {
          groups[dateStr].totalIncome += Math.abs(tx.amount);
        } else if (isExpense && !isCreditPurchase) { 
          groups[dateStr].totalSpent += Math.abs(tx.amount);
        }
      }
        // ... existing periodTransactions.forEach loop ...
      });

      // 🟢 INJECT "TODAY" PLACEHOLDER (Only if Today falls within this tab's boundaries)
      const today = new Date();
      const todayMidnight = new Date(today.getFullYear(), today.getMonth(), today.getDate());
      
      // Check if real-world "Today" belongs in the active view
      if (todayMidnight >= startBoundary && todayMidnight <= endBoundary) {
        const todayStr = today.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
        
        // If no transactions exist for today, create the temporary shell
        if (!groups[todayStr]) {
          groups[todayStr] = { 
            date: today, 
            dateStr: todayStr, 
            txs: [], 
            totalIncome: 0, 
            totalSpent: 0 
          };
        }
      }
  
      return Object.values(groups).sort((a, b) => b.date.getTime() - a.date.getTime());
    }, [transactions, activePeriodIndex, currentPeriods, accounts, selectedMonth, selectedYear, currentUserId]);
  

   
    
  
        // 🟢 THE UNIFIED BUDGET ENGINE
        const processedBudgetMap = React.useMemo(() => {
          const periodMap: Record<number, Record<string, CategorizedSetupItem[]>> = {
            1: {}, 2: {}, 3: {}, 4: {}
          };
      
          if (Array.isArray(effectiveCategories)) {
            effectiveCategories.forEach(cat => {
              periodMap[1][cat.name] = [];
              periodMap[2][cat.name] = [];
              periodMap[3][cat.name] = [];
              periodMap[4][cat.name] = [];
            });
          }
      
          if (setupData && typeof setupData === 'object') {
            Object.entries(setupData).forEach(([categoryName, items]) => {
              if (categoryName.startsWith('_') || !Array.isArray(items)) return;
      
              items.forEach(item => {
                if (!item) return; // 🟢 Let unchecked items pass through to the UI
      
                const linkedBiller = item.isBiller && Array.isArray(billers) ? billers.find(b => b.id === item.id) : null;
                const linkedInstallment = Array.isArray(installments) ? installments.find(i => i.id === item.id) : null;
                
                let targetPeriod = determineItemPeriod({ ...item, ...linkedBiller, ...linkedInstallment }, currentPeriods, selectedMonth, selectedYear);
    
// 🟢 GEMINI FIX: Force rollovers to the exact tab they were pushed to!
if (item.isRollover && item.amountsByPeriod && Object.keys(item.amountsByPeriod).length > 0) {
  const rolloverTab = parseInt(Object.keys(item.amountsByPeriod)[0], 10);
  if (!isNaN(rolloverTab)) targetPeriod = rolloverTab;
}

                // 🟢 FOOLPROOF BYPASS: If it is a manual item, strictly use its stamped data!
                if (!linkedBiller && !linkedInstallment) {
                  // Check the amountsByPeriod stamp first (100% reliable)
                  if (item.amountsByPeriod && Object.keys(item.amountsByPeriod).length > 0) {
                    const stampedTab = parseInt(Object.keys(item.amountsByPeriod)[0], 10);
                    if (!isNaN(stampedTab)) targetPeriod = stampedTab;
                  } 
                  // Fallback to timing string
                  else if (item.timing) {
                    const explicitTab = parseInt(String(item.timing).split('/')[0], 10);
                    if (!isNaN(explicitTab)) targetPeriod = explicitTab;
                  }
                }
      
                if (!periodMap[targetPeriod]) periodMap[targetPeriod] = {};
                if (!periodMap[targetPeriod][categoryName]) periodMap[targetPeriod][categoryName] = [];
      
                periodMap[targetPeriod][categoryName].push(item);
              });
            });
          }
      
          return periodMap;
        }, [setupData, effectiveCategories, billers, installments, currentPeriods, selectedMonth, selectedYear]);
    
    
  

  // Fetch pay rules on mount
  useEffect(() => {
    const fetchRules = async () => {
      const { data } = await getPayScheduleRules();
      if (data && data.length > 0) {
        setPayRules(data);
      } else {
        // Fallback default rule if none created yet (Standard semi-monthly 1st and 15th anchor)
        setPayRules([{
          effectiveFromDate: '2000-01-01',
          frequency: 'semi-monthly',
          firstPaycheckDate: `${selectedYear}-01-15`
        }]);
      }
    };
    fetchRules();
  }, [selectedYear]);

  const timingOptions = React.useMemo(() => {
    const safePeriods = currentPeriods || [];
    return safePeriods.map((period, index) => {
      const periodNumber = index + 1;
      const totalPeriods = safePeriods.length;
      
      // Format the dates nicely (e.g., "Aug 1")
      const formattedStart = period?.startDate ? new Date(period.startDate).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : '';
      const formattedEnd = period?.endDate ? new Date(period.endDate).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : '';
      
      return {
        value: `${periodNumber}/${totalPeriods}`,
        label: getPayPeriodLabel ? getPayPeriodLabel(index, totalPeriods) : `Period ${periodNumber}`,
        dateRange: formattedStart && formattedEnd ? `${formattedStart} to ${formattedEnd}` : ''
      };
    });
  }, [currentPeriods]);



  // Load dynamic periods safely via useEffect
  useEffect(() => {
    let isMounted = true;
    async function loadDynamicPeriods() {
      const monthIndex = MONTHS.indexOf(selectedMonth);
      try {
        // 1. Fetch the rules directly from the database!
        // (Make sure to pass userProfile.user_id if your function requires it)
        const response = await getPayScheduleRules(); // Add userProfile?.user_id inside the () if needed
        const rulesArray = response.data || [];
        
        console.log("Fetched Rules Array:", rulesArray);
        
        // 2. Pass the fetched array into your active rule checker
        const activeRule = getActiveRuleForMonth(selectedYear, monthIndex, rulesArray);
        const periods = generatePayPeriodsForMonth(selectedYear, monthIndex, activeRule);
        
        if (isMounted) {
          if (periods && periods.length > 0) {
            setCurrentPeriods(periods);
            if (!periods.some((_, idx) => `${idx + 1}/${periods.length}` === selectedTiming)) {
              setSelectedTiming('1/4'); // Or '1/2' depending on what you want the default to be
            }
          } else {
            setCurrentPeriods([
              { startDate: '', endDate: '', label: 'First Pay' },
              { startDate: '', endDate: '', label: 'Second Pay' }
            ]);
          }
        }
      } catch (e) {
        console.error("Failed to load active pay rules for month:", e);
      }
    }
    loadDynamicPeriods();
    return () => { isMounted = false; };
  }, [selectedMonth, selectedYear]);



  useEffect(() => {
    // 1. Find ALL setups for the currently selected month & year
    const setupsForMonth = savedSetups.filter(s => 
      s.month === selectedMonth && 
      parseInt(s.data?._year || new Date().getFullYear().toString()) === selectedYear
    );
  
    // Helper to inject active billers into a category map if missing
    const injectActiveBillers = (baseData: { [key: string]: CategorizedSetupItem[] }) => {
      const merged = { ...baseData };
      effectiveCategories.forEach(c => {
        if (!merged[c.name]) merged[c.name] = [];
      });

            // 1. Inject active non-zero billers
            (billers || []).forEach(biller => {
              if (biller.isArchived) return;
              if (isBillerActiveForPeriod(biller, selectedMonth, selectedYear)) {
                
                // 🟢 SMART RESOLVER: Feed this into the engine to catch Scheduled Increases & Linked Accounts
                let baseAmount = biller.expectedAmount || biller.amount || biller.monthlyAmount || 0;
                
                const dummySchedule = { 
                  id: 'temp', 
                  month: selectedMonth, 
                  year: selectedYear.toString(), 
                  expectedAmount: baseAmount 
                };
                
                const { amount: calculatedAmount } = getScheduleExpectedAmount(biller, dummySchedule as any, accounts, transactions);
                const resolvedAmount = calculatedAmount > 0 ? calculatedAmount : baseAmount;
      
                if (resolvedAmount <= 0) return;
      

          let targetCat = biller.category;
          if (!merged[targetCat]) {
            const matchedCat = effectiveCategories.find(c => c.name.toLowerCase() === targetCat?.toLowerCase());
            targetCat = matchedCat ? matchedCat.name : 'Fixed';
          }
          if (!merged[targetCat]) merged[targetCat] = [];

          const existingItemIndex = merged[targetCat].findIndex(item => item.id === biller.id || item.name.toLowerCase() === biller.name.toLowerCase());
          
                    if (existingItemIndex === -1) {
            merged[targetCat].push({
              id: biller.id,
              name: biller.name,
              amount: String(resolvedAmount),
              included: true,
              isBiller: true,
              timing: biller.timing,
              dueDay: biller.dueDate
            });
          } else {
            // 🟢 NEW: Always pull the live rate for Active budgets!
            const isArchived = setupsForMonth.some(s => s.isArchived);
            
            // Protect historical integrity: Only auto-update if the budget is NOT archived
            if (!isArchived) {
              const existingItem = merged[targetCat][existingItemIndex];
              
              // 1. Update the legacy fallback amount
              existingItem.amount = String(resolvedAmount);
              
              // 2. Update the Unified Multi-Tab Engine amount
              if (existingItem.amountsByPeriod) {
                // Find which paycheck tab this biller is currently assigned to
                const stampedTab = parseInt(Object.keys(existingItem.amountsByPeriod)[0], 10);
                if (!isNaN(stampedTab)) {
                  existingItem.amountsByPeriod[stampedTab] = String(resolvedAmount);
                }
              }
            }
          }

        }
      });

      // 2. 🔥 Clean up: Remove any biller items that ended up with 0 or empty amounts
      Object.keys(merged).forEach(cat => {
        merged[cat] = merged[cat].filter(item => {
          if (item.isBiller) {
            const val = parseFloat(item.amount || '0');
            return !isNaN(val) && val > 0;
          }
          return true; // Keep regular non-biller items intact
        });
      });

      return merged;
    };




    // 🟢 Check for _periodTotals so the loader knows this is an upgraded multi-tab budget!
    // 🟢 Check for _periodTotals so the loader knows this is an upgraded multi-tab budget!
    const unifiedSetup = setupsForMonth.find(s => s.timing === 'unified' || s.data?._periodTotals);

    // 🟢 ANTI-BLEED FIX: If this is a brand new month, force a perfectly clean slate!
    const hasLegacyFiles = setupsForMonth.some(s => s.timing === '1/2' || s.timing === '2/2');
    
    if (!unifiedSetup && !hasLegacyFiles) {
      let cleanSlate: any = {};
      if (Array.isArray(effectiveCategories)) {
        effectiveCategories.forEach(cat => {
          cleanSlate[cat.name] = [];
        });
      }
      setSetupData(injectActiveBillers(cleanSlate));
      
      // 🟢 Find the most recent budget to inherit its projected salary
      const latestSetup = savedSetups.length > 0 
        ? [...savedSetups].sort((a, b) => {
            const yearA = parseInt(a.data?._year || new Date().getFullYear().toString());
            const yearB = parseInt(b.data?._year || new Date().getFullYear().toString());
            if (yearA !== yearB) return yearB - yearA;
            return MONTHS.indexOf(b.month) - MONTHS.indexOf(a.month);
          })[0] 
        : null;
      
      const inheritedProjectedByPeriod = latestSetup?.data?._projectedSalaryByPeriod || { 1: '11000' };
      const inheritedProjectedLegacy = latestSetup?.data?._projectedSalary || '11000';

      // 🟢 Force memory wipe for actuals, but INHERIT projections!
      setProjectedSalaryByPeriod(inheritedProjectedByPeriod);
      setProjectedSalary(inheritedProjectedLegacy);
      
      setActualSalaryByPeriod({});
      setActualSalary('');
      setExcludedInstallmentIds(new Set());
      setExcludedWalletIds(new Set());
      setExcludedCreditIds(new Set());

      return; // Stop the loader, the pristine new budget is ready!
    }

    


  
    if (unifiedSetup && unifiedSetup.data) {
      // 🟢 PATH A: Load Unified Setup with auto-injected active billers
      const rawData = Object.fromEntries(
        Object.entries(unifiedSetup.data).filter(([key]) => !key.startsWith('_'))
      );
      const incomingData = injectActiveBillers(rawData);
      // Preserve planned expenses as setup metadata; they are intentionally excluded
      // from the regular category/budget-spend aggregator.
      if (Array.isArray(unifiedSetup.data._plannedExpenses)) {
        (incomingData as any)._plannedExpenses = unifiedSetup.data._plannedExpenses;
      }
      
      setSetupData(incomingData);
      setProjectedSalary(unifiedSetup.data._projectedSalary ?? '11000');
      setActualSalary(unifiedSetup.data._actualSalary ?? '');
      setProjectedSalaryByPeriod(unifiedSetup.data._projectedSalaryByPeriod || { 1: unifiedSetup.data._projectedSalary ?? '11000' });
      setActualSalaryByPeriod(unifiedSetup.data._actualSalaryByPeriod || { 1: unifiedSetup.data._actualSalary ?? '' });
  
      setExcludedInstallmentIds(new Set(unifiedSetup.data._excludedInstallmentIds || []));
      setExcludedWalletIds(new Set(unifiedSetup.data._excludedWalletIds || []));
      setExcludedCreditIds(new Set(unifiedSetup.data._excludedCreditIds || []));
      setCreditOverrides(unifiedSetup.data._creditOverrides || {}); // 🟢 ADD THIS

  
    } else if (setupsForMonth.length > 0) {
      // 🟡 PATH B: LAZY MERGE with auto-injected active billers
      const mergedData: { [key: string]: CategorizedSetupItem[] } = {};
      const mergedPlannedExpenses: any[] = [];
      const mergedProjected: Record<number, string> = {};
      const mergedActual: Record<number, string> = {};
      
      effectiveCategories.forEach(c => mergedData[c.name] = []);
  
      setupsForMonth.forEach(setup => {
        const periodIndex = setup.timing === '1/2' ? 1 : setup.timing === '2/2' ? 2 : parseInt(setup.timing?.split('/')[0] || '1');
        
        mergedProjected[periodIndex] = setup.data._projectedSalary ?? '11000';
        if (setup.data._actualSalary) {
            mergedActual[periodIndex] = setup.data._actualSalary;
        }
 
        if (Array.isArray(setup.data._plannedExpenses)) {
          setup.data._plannedExpenses.forEach((item: any) => {
            if (!mergedPlannedExpenses.some(existing => existing.id === item.id)) {
              mergedPlannedExpenses.push({ ...item, periodIndex: item.periodIndex || periodIndex });
            }
          });
        }

        Object.entries(setup.data).forEach(([category, items]) => {
          if (category.startsWith('_') || !Array.isArray(items)) return;
          if (!mergedData[category]) mergedData[category] = [];
          
          items.forEach((oldItem: any) => {
            // 🟢 BUG FIX: Only merge by name if it is a system Biller. 
            // This stops manual "New Item"s from aggressively eating each other across tabs!
            let existingItem = mergedData[category].find(i => 
              i.id === oldItem.id || (i.isBiller && i.name === oldItem.name)
            );
            if (!existingItem) {
              // 🟢 Safely copy over any existing amountsByPeriod from the saved item
              existingItem = { ...oldItem, amountsByPeriod: { ...(oldItem.amountsByPeriod || {}) } };
              mergedData[category].push(existingItem);
            } else if (oldItem.amountsByPeriod) {
              // 🟢 Merge them together so we don't lose data from other tabs during Auto-Save!
              existingItem.amountsByPeriod = { ...existingItem.amountsByPeriod, ...oldItem.amountsByPeriod };
            }
            
            // 🟢 Only use the legacy fallback if the period map is totally empty
            if (!existingItem.amountsByPeriod[periodIndex]) {
                existingItem.amountsByPeriod[periodIndex] = oldItem.amount || '0';
            }
            
            if (periodIndex === activePeriodIndex) {
                existingItem.amount = existingItem.amountsByPeriod[activePeriodIndex] || oldItem.amount || '0';
            }
          });
        });
     });


      const finalMergedData = injectActiveBillers(mergedData);
      if (mergedPlannedExpenses.length > 0) (finalMergedData as any)._plannedExpenses = mergedPlannedExpenses;
      setSetupData(finalMergedData);
      
      setProjectedSalaryByPeriod(mergedProjected);
      setActualSalaryByPeriod(mergedActual);
      setProjectedSalary(mergedProjected[1] || '11000');
      setActualSalary(mergedActual[1] || '');
  
      const baseSetup = setupsForMonth[0].data;
      setExcludedInstallmentIds(new Set(baseSetup._excludedInstallmentIds || []));
      setExcludedWalletIds(new Set(baseSetup._excludedWalletIds || []));
      setExcludedCreditIds(new Set(baseSetup._excludedCreditIds || []));
      setCreditOverrides(baseSetup._creditOverrides || {}); // 🟢 ADD THIS

    } else {
      // ⚪ PATH C: Empty State with auto-injected active billers
      const initialEmpty: { [key: string]: CategorizedSetupItem[] } = {};
      effectiveCategories.forEach(c => initialEmpty[c.name] = []);
      const finalEmptyData = injectActiveBillers(initialEmpty);

      setSetupData(finalEmptyData);
      setProjectedSalary('11000');
      setActualSalary('');
      setProjectedSalaryByPeriod({ 1: '11000' });
      setActualSalaryByPeriod({});
      setExcludedInstallmentIds(new Set());
      setExcludedWalletIds(new Set());
      setExcludedCreditIds(new Set()); 
      setCreditOverrides({}); // 🟢 ADD THIS
    }
  }, [selectedMonth, selectedYear, savedSetups, effectiveCategories, activePeriodIndex, billers]);

  

  useEffect(() => {
    const loadTransactions = async () => {
      try {
        const { data, error } = await getAllTransactions();
        if (error) {
          console.error('[Budget] Failed to load transactions:', error);
        } else if (data) {
          const twoYearsAgo = new Date();
          twoYearsAgo.setFullYear(twoYearsAgo.getFullYear() - 2);
          
          const recentTransactions = data.filter(tx => {
            const txDate = new Date(tx.date);
            return txDate >= twoYearsAgo;
          });
          
          setTransactions(recentTransactions);
        }
      } catch (error) {
        console.error('[Budget] Error loading transactions:', error);
      }
    };

    loadTransactions();
  }, []);

  useEffect(() => {
    const loadWalletsAndStash = async () => {
      try {
        const [walletsResult, stashResult] = await Promise.all([
          getWalletsForCurrentUser(),
          getAllStashTransactions(),
        ]);
        if (walletsResult.error) {
          console.error('[Budget] Failed to load wallets:', walletsResult.error);
        } else {
          setWallets(walletsResult.data || []);
        }
        if (stashResult.error) {
          console.error('[Budget] Failed to load stash transactions:', stashResult.error);
        } else {
          setStashTopUps((stashResult.data as SupabaseTransaction[]) || []);
        }
      } catch (error) {
        console.error('[Budget] Error loading wallets/stash:', error);
      }
    };
    loadWalletsAndStash();
  }, []);

  const reloadStashTopUps = useCallback(async () => {
    try {
      const { data, error } = await getAllStashTransactions();
      if (error) {
        console.error('[Budget] Failed to reload stash transactions:', error);
      } else {
        setStashTopUps((data as SupabaseTransaction[]) || []);
      }
    } catch (error) {
      console.error('[Budget] Error reloading stash transactions:', error);
    }
  }, []);

  const getStashTopUps = useCallback((walletId: string): SupabaseTransaction[] => {
    const monthIndex = MONTHS.indexOf(selectedMonth);
    return stashTopUps.filter(tx => {
      if (tx.wallet_id !== walletId) return false;
      const txDate = new Date(tx.date);
      return txDate.getMonth() === monthIndex && txDate.getFullYear() === selectedYear;
    });
  }, [stashTopUps, selectedMonth, selectedYear]);

  const getStashAggregates = useCallback((wallet: Wallet) => {
    const topUps = getStashTopUps(wallet.id);
    const funded = topUps.reduce((sum, tx) => sum + Math.abs(tx.amount), 0);
    const remaining = Math.max(0, wallet.amount - funded);
    const isFunded = funded >= wallet.amount;
    return { funded, remaining, isFunded, topUps };
  }, [getStashTopUps]);

  const isLegacyStashTopUp = useCallback((tx: SupabaseTransaction) => {
    return tx.transaction_type === 'cash_in' && tx.amount < 0;
  }, []);

  const getDefaultStashSourceAccountId = useCallback((wallet: Wallet, tx?: SupabaseTransaction) => {
    const fundingAccounts = accounts.filter(a => a.type === 'Debit');
    const preferredId = tx?.payment_method_id || wallet.accountId;
    if (fundingAccounts.some(a => a.id === preferredId)) return preferredId;
    if (fundingAccounts.some(a => a.id === wallet.accountId)) return wallet.accountId;
    return fundingAccounts[0]?.id || '';
  }, [accounts]);

  const handleOpenFundModal = useCallback((wallet: Wallet) => {
    const { funded } = getStashAggregates(wallet);
    const periodCount = currentPeriods.length || 2;
    
    // 🟢 Calculate how much should be funded by the end of this tab
    const targetSoFar = (!wallet.timing || wallet.timing === 'split')
      ? (wallet.amount / periodCount) * activePeriodIndex
      : (parseInt(wallet.timing, 10) <= activePeriodIndex ? wallet.amount : 0);
      
    // 🟢 Only preload what is missing for THIS tab's target
    const remainingForTab = Math.max(0, targetSoFar - funded);

    const defaultSourceAccountId = getDefaultStashSourceAccountId(wallet);
    const now = new Date();
    const selectedMonthIndex = MONTHS.indexOf(selectedMonth);
    const isCurrentPeriod = now.getFullYear() === selectedYear && now.getMonth() === selectedMonthIndex;
    
    let defaultDate: string;
    if (isCurrentPeriod) {
      defaultDate = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    } else {
      defaultDate = `${selectedYear}-${String(selectedMonthIndex + 1).padStart(2, '0')}-01`;
    }
    
    setFundForm({
      amount: remainingForTab > 0 ? remainingForTab.toFixed(2) : '',
      date: defaultDate,
      notes: '',
      sourceAccountId: defaultSourceAccountId,
    });
    
    setFundModal({ wallet });
  }, [getDefaultStashSourceAccountId, getStashAggregates, selectedMonth, selectedYear, activePeriodIndex, currentPeriods]);


  const handleOpenStashRepairModal = useCallback((wallet: Wallet, tx: SupabaseTransaction) => {
    setStashRepairForm({
      sourceAccountId: getDefaultStashSourceAccountId(wallet, tx),
    });
    setStashRepairModal({ wallet, tx });
  }, [getDefaultStashSourceAccountId]);

  const handleRepairStashTopUp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!stashRepairModal) return;
    if (!stashRepairForm.sourceAccountId) return;

    setStashRepairSubmitting(true);
    try {
      const correctedAmount = Math.abs(stashRepairModal.tx.amount);
      const { error } = await updateTransaction(stashRepairModal.tx.id, {
        payment_method_id: stashRepairForm.sourceAccountId,
        amount: correctedAmount,
        transaction_type: 'withdraw',
      });
      if (error) throw error;

      await Promise.all([reloadStashTopUps(), reloadTransactions()]);
      setStashRepairModal(null);
      setStashStatusMsg({ msg: `Repaired stash top-up '${stashRepairModal.tx.name}'`, type: 'success' });
      setTimeout(() => setStashStatusMsg(null), 3000);
      if (onTransactionCreated) onTransactionCreated();
    } catch (err) {
      console.error('[Budget] Error repairing stash top-up:', err);
      setStashStatusMsg({ msg: 'Failed to repair stash top-up. Please try again.', type: 'error' });
      setTimeout(() => setStashStatusMsg(null), 3000);
    } finally {
      setStashRepairSubmitting(false);
    }
  };

    // Helper: Calculate current balance for an account
    const calculateCurrentBalance = (account: Account): number => {
      const accountTxs = transactions.filter(tx => tx.payment_method_id === account.id);
      const startingBalance = account.openingBalance || 0;
      
      {/* TO: Expand the isCredit check */}
const balance = accountTxs.reduce((sum, tx) => {
  const isCredit = account.type === 'Credit' || 
                   account.classification === 'Credit Card' || 
                   account.type === 'Loan' || 
                   account.classification === 'Loan' || 
                   account.type === 'Liability';
  if (isCredit) {

          return sum + tx.amount; 
        } else {
          return tx.amount < 0 ? sum + Math.abs(tx.amount) : sum - tx.amount;
        }
      }, startingBalance);
      
      // Return the absolute value so it displays as a positive amount owed
      return Math.abs(balance);
    };

        // Powered by the new Bucket Waterfall Engine
const getFrozenCycleAmount = (account: Account): number => {
  try {
    const frozenTransactions = transactions.filter(tx => {
      if (tx.payment_method_id !== account.id) return true;
      
      const txDate = new Date(tx.date);
      const isThisMonth = txDate.getMonth() === MONTHS.indexOf(selectedMonth) && txDate.getFullYear() === selectedYear;
      
      // 🟢 THE REAL FIX: Payments are logged as negative amounts.
      // Ignore ALL negative transactions for this month to permanently freeze the balance!
      if (isThisMonth && tx.amount < 0) {
         return false; 
      }
      return true;
    });

    if (account.provider_config?.type) {
      const monthIdx = MONTHS.indexOf(selectedMonth) + 1;
      const targetStatementId = `${selectedYear}-${String(monthIdx).padStart(2, '0')}`;
      return getCreditStatementTotal(account, frozenTransactions, budgetInstallments, targetStatementId);
    }

    if (!account.billingDate && account.subtype !== 'Loan_Bundle' && account.classification !== 'Loan') {
      const accountTxs = frozenTransactions.filter(tx => tx.payment_method_id === account.id);
      const startingBalance = account.openingBalance || 0;
      const targetBal = accountTxs.reduce((sum, tx) => sum + tx.amount, startingBalance);
      return targetBal > 0 ? targetBal : Math.abs(account.openingBalance || 0);
    }

    const buckets = generateCreditBuckets(account, frozenTransactions, budgetInstallments, selectedYear, selectedMonth);
    const targetBucket = getBucketForMonth(buckets, selectedMonth, selectedYear);

    if (targetBucket && targetBucket.personalBreakdown) {
      return targetBucket.personalEndingBalance;
    }

    return 0;
  } catch (err) {
    console.error("Critical Math Error in getFrozenCycleAmount:", err);
    return 0;
  }
};




    




            // Helper: Get payments made towards the card this month
    const getPaymentsThisMonth = (account: Account): number => {
      const monthIndex = MONTHS.indexOf(selectedMonth);
      return transactions
        .filter(tx => {
          if (!tx?.date || tx?.payment_method_id !== account.id) return false;
          const txDate = new Date(tx.date);
          return txDate.getMonth() === monthIndex && 
                 txDate.getFullYear() === selectedYear &&
                 tx.transaction_type === 'credit_payment';
        })
        .reduce((sum, tx) => sum + Math.abs(tx.amount), 0);
    };

    // Helper: Calculate how much of the statement is left to pay
    const getRemainingCycleAmount = (account: Account): number => {
      const frozenTarget = getFrozenCycleAmount(account);
      const payments = getPaymentsThisMonth(account);
      return Math.max(0, frozenTarget - payments);
    };

        // Helper: Determine credit payment status for the month
        const getCreditPaymentStatus = (account: Account): 'paid' | 'partial' | 'unpaid' => {
          const frozenTarget = getFrozenCycleAmount(account);
          const payments = getPaymentsThisMonth(account);
          
          if (frozenTarget <= 0) return 'unpaid';
          if (payments >= frozenTarget) return 'paid';
          if (payments > 0) return 'partial';
          return 'unpaid';
        };
    

  // Guard function: Check for overdraft before funding stash
  const guardFundStashOverdraft = (sourceAccountId: string, fundAmount: number, action: () => Promise<void>) => {
    const sourceAccount = accounts.find(a => a.id === sourceAccountId);
    if (!sourceAccount || sourceAccount.type !== 'Debit' || fundAmount <= 0) {
      action();
      return;
    }

    const overdraftMode = sourceAccount.overdraftMode || 'allow';
    const currentBalance = calculateCurrentBalance(sourceAccount);
    const projectedBalance = currentBalance - fundAmount;

    if (projectedBalance >= 0 || overdraftMode === 'allow') {
      action();
      return;
    }

    setOverdraftPrompt({
      mode: overdraftMode === 'block' ? 'block' : 'warn',
      accountId: sourceAccountId,
      accountName: sourceAccount.bank,
      currentBalance,
      transactionAmount: fundAmount,
      projectedBalance,
    });
    setPendingFundAction(() => action);
  };

  const closeOverdraftPrompt = () => {
    setOverdraftPrompt(null);
    setPendingFundAction(null);
  };

  const confirmFundDespiteOverdraft = async () => {
    if (pendingFundAction) {
      await pendingFundAction();
    }
    closeOverdraftPrompt();
  };

  const handleFundSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!fundModal) return;
    const amount = parseFloat(fundForm.amount);
    if (isNaN(amount) || amount <= 0) return;
    const sourceAccountId = fundForm.sourceAccountId;
    if (!sourceAccountId) return;

    // Guard against overdraft
    const performFund = async () => {
      setFundSubmitting(true);
      try {
        await guardFundStashOverdraft(sourceAccountId, amount, async () => {
          await executeFundStash(amount, sourceAccountId);
        });
      } catch (err) {
        console.error('[Budget] Error funding stash:', err);
        setStashStatusMsg({ msg: 'Failed to fund stash. Please try again.', type: 'error' });
        setTimeout(() => setStashStatusMsg(null), 3000);
      } finally {
        setFundSubmitting(false);
      }
    };

    performFund();
  };

  const processBudgetPayment = async (
    accountId: string, 
    amount: number, 
    description: string, 
    date: string
  ) => {
    // This matches the pattern in Accounts.tsx:
    // It creates a transaction record linked to a specific account[span_4](start_span)[span_4](end_span)
    const transaction = {
      name: description,
      amount: amount, // Positive for outgoing payment/reduction
      date: date,
      payment_method_id: accountId,
      transaction_type: 'payment', // Or 'credit_payment' based on account type
      notes: `Budget Payment: ${description}`
    };
  
    const { data, error } = await createTransaction(transaction as any);
    if (error) throw error;
    
    // Refresh data just like the Accounts page does
    await reloadTransactions();
    if (onTransactionCreated) onTransactionCreated();
  };
  

  const executeFundStash = async (amount: number, sourceAccountId: string) => {
    if (!fundModal) return;
    const walletId = fundModal.wallet.id;
    const walletName = fundModal.wallet.name;
    
    const destAccountId = fundModal.wallet.accountId;
    const walletTxDate = combineDateWithCurrentTime(fundForm.date);
    let incomingTx: SupabaseTransaction | null = null;

    if (destAccountId && destAccountId !== sourceAccountId) {
      const transferResult = await createTransfer(
        sourceAccountId,
        destAccountId,
        amount,
        walletTxDate,
        0,
        walletId
      );
      if (transferResult.error) throw transferResult.error;
      incomingTx = transferResult.data?.incoming || null;
    } else {
      const stashTxBase = {
        name: `Stash top-up - ${walletName} (${selectedMonth} ${selectedYear})`,
        amount,
        date: walletTxDate,
        payment_method_id: sourceAccountId,
        transaction_type: 'withdraw' as const,
        // 🟢 Permanently stamp the intended tab into the notes
        notes: `Stash Allocation: ${activePeriodIndex} | ${fundForm.notes || ''}`.trim(),
        payment_schedule_id: null,
        related_transaction_id: null,
        receipt_url: null,
      };

      let creationResult = await createTransaction({ ...stashTxBase, wallet_id: walletId });
      if (creationResult.error) {
        const errMsg = JSON.stringify(creationResult.error).toLowerCase();
        if (errMsg.includes('wallet_id') || errMsg.includes('42703') || errMsg.includes('column')) {
          creationResult = await createTransaction(stashTxBase);
        }
      }
      const { data: newTx, error } = creationResult;
      if (error) throw error;
      incomingTx = newTx ? { ...(newTx as SupabaseTransaction), wallet_id: walletId } : null;
    }

    const safeNewTx: SupabaseTransaction | null = incomingTx;
    if (safeNewTx) {
      setStashTopUps(prev => [safeNewTx, ...prev.filter(t => t.id !== safeNewTx.id)]);
    }
    setFundModal(null);
    setStashStatusMsg({ msg: `Funded stash '${walletName}' by ${formatCurrency(amount)}`, type: 'success' });
    setTimeout(() => setStashStatusMsg(null), 3000);
    
    const existingSetup = savedSetups.find(s => s.month === selectedMonth && s.timing === selectedTiming);
    if (existingSetup && existingSetup.status !== BUDGET_SETUP_STATUS.ACTIVE) {
      const { error: statusError } = await updateBudgetSetupFrontend({
        ...existingSetup,
        status: BUDGET_SETUP_STATUS.ACTIVE,
      });
      if (statusError) {
        console.error('[Budget] Failed to update budget status after stash fund:', statusError);
      } else if (onReloadSetups) {
        await onReloadSetups();
      }
    }
    
    const [stashResult] = await Promise.all([
      getAllStashTransactions(),
      reloadTransactions(),
    ]);
    const { data: freshData, error: reloadError } = stashResult;
    if (!reloadError && freshData !== null) {
      const freshTopUps = freshData as SupabaseTransaction[];
      if (safeNewTx && !freshTopUps.some(t => t.id === safeNewTx.id)) {
        setStashTopUps([safeNewTx, ...freshTopUps]);
      } else {
        setStashTopUps(freshTopUps);
      }
    }
    if (onTransactionCreated) onTransactionCreated();
  };

  const handleWalletIncludeToggle = useCallback((walletId: string, periodIndex: number) => {
    setExcludedWalletIds(prev => {
      const next = new Set(prev);
      const key = `${walletId}-${periodIndex}`; // 🟢 Now tab-specific!
      if (next.has(key)) {
        next.delete(key);
      } else {
        next.add(key);
      }
      return next;
    });
  }, []);


  const getDynamicDate = (fakeDateStr: string | undefined, monthStr: string, yearNum: number) => {
    if (!fakeDateStr) return 'Not set';
    
    // Extract the day number from the "2000-01-DD" string
    const day = new Date(fakeDateStr).getDate();
    const paddedDay = day.toString().padStart(2, '0');
    
    // Get the numerical month based on your selectedMonth string
    const monthIndex = MONTHS.indexOf(monthStr) + 1; 
    const paddedMonth = monthIndex.toString().padStart(2, '0');
    
    // Return it in YYYY-MM-DD format (or you can adjust this to 'MMM DD, YYYY')
    return `${yearNum}-${paddedMonth}-${paddedDay}`;
  };

  // 🟢 SMART DUAL-DELETE: Finds and deletes both halves of a credit/debit transaction pair
  const handleDeleteTransactionPair = async (txId: string) => {
    const targetTx = transactions.find(t => t.id === txId);
    if (!targetTx) return;

    // Hunt for the twin using the related_transaction_id
    const pairedTx = transactions.find(t =>
      (targetTx.related_transaction_id && t.id === targetTx.related_transaction_id) ||
      (t.related_transaction_id && t.related_transaction_id === targetTx.id)
    );

    const { error } = await deleteTransactionAndRevertSchedule(targetTx.id);
    if (error) throw error;
    
    if (pairedTx) {
       await deleteTransactionAndRevertSchedule(pairedTx.id);
    }
  };


  const handleDeleteStashTopUp = (txId: string, amount: number) => {
    const absAmount = Math.abs(amount);
    setConfirmModal({
      show: true,
      title: 'Delete Top-up',
      message: `Delete this stash top-up of ${formatCurrency(absAmount)}? This will remove the underlying transaction.`,
      onConfirm: async () => {
        setConfirmModal(p => ({ ...p, show: false }));
        const { error } = await deleteTransactionAndRevertSchedule(txId);
        if (error) {
          console.error('[Budget] Error deleting stash top-up:', error);
          setStashStatusMsg({ msg: 'Failed to delete top-up.', type: 'error' });
        } else {
          setStashStatusMsg({ msg: 'Top-up deleted.', type: 'success' });
          await Promise.all([reloadStashTopUps(), reloadTransactions()]);
          if (onTransactionDeleted) onTransactionDeleted();
        }
        setTimeout(() => setStashStatusMsg(null), 3000);
      },
    });
  };
  

  

  useEffect(() => {
    const loadPaymentSchedules = async () => {
      try {
        const currMonthIdx = MONTHS.indexOf(selectedMonth);
        const prevDate = new Date(selectedYear, currMonthIdx - 1, 1);
        const prevMonth = MONTHS[prevDate.getMonth()];
        const prevYear = prevDate.getFullYear();

        // 🟢 LOAD BOTH MONTHS: Grab current month and previous month simultaneously
        const [currRes, prevRes] = await Promise.all([
          getPaymentSchedulesByPeriod(selectedMonth, selectedYear),
          getPaymentSchedulesByPeriod(prevMonth, prevYear)
        ]);
        
        if (currRes.error) console.error('[Budget] Failed to load current schedules:', currRes.error);
        if (prevRes.error) console.error('[Budget] Failed to load prev schedules:', prevRes.error);
        
        const combined = [...(currRes.data || []), ...(prevRes.data || [])];
        setPaymentSchedules(combined);
      } catch (error) {
        console.error('[Budget] Error loading payment schedules:', error);
      }
    };
    
    loadPaymentSchedules();
  }, [selectedMonth, selectedYear]);


  const [saveStatus, setSaveStatus] = useState<SyncStatus>('idle');
  const autoSaveTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  const lastSavedDataRef = useRef<string>('');

  const handleAmountUpdate = (category: string, id: string, periodIndex: number, value: string) => {
    setSetupData(prev => ({
      ...prev,
      [category]: prev[category].map(item => 
        item.id === id 
          ? { 
              ...item, 
              amount: value, // 🟢 Keeps the legacy fallback happy!
              amountsByPeriod: {
                ...(item.amountsByPeriod || {}),
                [periodIndex]: value
              }
            } 
          : item
      )
    }));
  };



  const [showPayModal, setShowPayModal] = useState<{ 
    biller: Biller, 
    schedule: PaymentSchedule;
    expectedAmount?: number;
  } | null>(null);
  const [payFormData, setPayFormData] = useState({
    transactionId: '',
    amount: '',
    receipt: '',
    datePaid: getTodayIso(),
    accountId: accounts[0]?.id || '',
    isFronted: false // 🟢 Added this!
  });

  const [payReceiptFile, setPayReceiptFile] = useState<File | null>(null);

  const [showTransactionModal, setShowTransactionModal] = useState(false);
  const getDefaultTransactionFormData = () => ({
    id: '',
    name: '',
    date: getTodayIso(),
    amount: '',
    accountId: accounts[0]?.id || '',
    paymentScheduleId: '',
    transactionType: 'payment'
  });
  const [transactionFormData, setTransactionFormData] = useState(getDefaultTransactionFormData());

  // Planned expenses are stored inside the saved paycheck setup, but are kept out of the normal budget aggregator.
  const [showPlannedExpenses, setShowPlannedExpenses] = useState(false);
  const [plannedExpenseName, setPlannedExpenseName] = useState('');
  const [plannedExpenseAmount, setPlannedExpenseAmount] = useState('');
  const [plannedExpenseDueDate, setPlannedExpenseDueDate] = useState('');
  const [plannedExpenseAccountId, setPlannedExpenseAccountId] = useState(accounts.find(a => a.type === 'Debit')?.id || accounts[0]?.id || '');
  const [editingPlannedExpenseId, setEditingPlannedExpenseId] = useState<string | null>(null);
  const [recordingPlannedExpenseId, setRecordingPlannedExpenseId] = useState<string | null>(null);

  const [showSalaryModal, setShowSalaryModal] = useState(false);
  const [showIncomeRecordsModal, setShowIncomeRecordsModal] = useState(false);
  const [salaryFormData, setSalaryFormData] = useState({
    name: 'Income',
    amount: '',
    date: getTodayIso(),
    accountId: ''
  });
  const [confirmModal, setConfirmModal] = useState<{
    show: boolean;
    title: string;
    message: string;
    onConfirm: () => void;
  }>({
    show: false,
    title: '',
    message: '',
    onConfirm: () => {},
  });
  const [schedulePaymentsModal, setSchedulePaymentsModal] = useState<{ label: string; scheduleId: string | null; transactions: BudgetScheduleTx[] } | null>(null);
  const [loadingScheduleTx, setLoadingScheduleTx] = useState(false);
  const [, setScheduleSignedUrls] = useState<Record<string, string | null>>({});

  const formatDueDate = (due: string | number | null | undefined) => {
    if (!due) return ''; // Safely exit if missing
    
    // Force it into a string so .toLowerCase() never crashes!
    const dueStr = String(due).toLowerCase();
    const isNextMonth = dueStr.includes('n') || dueStr.includes('next');
    const day = String(due).replace(/[^0-9]/g, ''); 
    
    if (!day) return String(due);
  
    const d = parseInt(day);
    const suffix = (d % 10 === 1 && d !== 11) ? 'st' : 
                   (d % 10 === 2 && d !== 12) ? 'nd' : 
                   (d % 10 === 3 && d !== 13) ? 'rd' : 'th';
                   
    const dateStr = `${d}${suffix}`;
    return isNextMonth ? `${dateStr} Next Month` : dateStr;
  };

  
  const currentBudgetPeriodIso = `${selectedYear}-${(MONTHS.indexOf(selectedMonth) + 1).toString().padStart(2, '0')}`;
  

    // =========================================================
  // ⚡ STEP 2: THE INCOME SLICER HOOK (Wired with real state)
  // =========================================================
    
      // ⚡ MASTER BUDGET AGGREGATOR FOR THE SLICER
  const flattenedBudgetItems = React.useMemo(() => {
    // 1. STANDARD ITEMS & BILLERS (From the Budget Engine)
    const currentPeriodItems = processedBudgetMap[activePeriodIndex] || {};
    const baseItems = Object.values(currentPeriodItems)
      .flat()
      .filter((item): item is BudgetItem => !!(item && typeof item === 'object' && item.id && item.included))
      .map((item: any) => ({
        id: item.id,
        name: item.name,
        amount: item.amountsByPeriod?.[activePeriodIndex] !== undefined 
          ? item.amountsByPeriod[activePeriodIndex] 
          : item.amount
      }));

                // 2. INSTALLMENTS (Loans)
        const installmentItems = (installments || [])
        .filter(inst => {
          if (inst.isArchived || excludedInstallmentIds.has(inst.id)) return false;
          
          // 🔴 NEW: Exclude "To Collect" from the Slicer tray (where you are the lender)
          if (!inst.funding_friend_id && (inst.debtor_friend_id || (inst as any).friend_user_id)) return false;

          // 🟢 FIX: Prevent Double Counting! 
          // Check if this installment is already swallowed by a Credit Card parent.
          const linkedId = inst.accountId || inst.account_id || inst.linkedAccountId || inst.linked_account_id;
          const isSwallowedByCreditAccount = creditBudgetAccounts.some(acc => acc.id === linkedId);
          const isBudee = !!(inst.funding_friend_id || inst.debtor_friend_id || (inst as any).friend_user_id);
          
          // Normal installments are swallowed by the parent. Budee items stay independent!
          if (!isBudee && isSwallowedByCreditAccount) return false;

          const targetPeriod = determineItemPeriod(inst, currentPeriods, selectedMonth, selectedYear);
          
          if (targetPeriod !== activePeriodIndex) return false;
          
          // INLINED: Find Payment Schedule safely
          const scheduleForMonth = paymentSchedules.find(
              s => s.source_type === 'installment' && 
                   s.source_id === inst.id && 
                   s.month === selectedMonth && 
                   s.year === selectedYear
          );

  

        // INLINED: Check if the date is active
        let isDateActive = true;
        if (inst.startDate) {
            const [startYear, startMonth] = inst.startDate.split('-').map(Number);
            const selectedMonthIndex = MONTHS.indexOf(selectedMonth);
            const startMonthAbs = startYear * 12 + (startMonth - 1);
            const selectedMonthAbs = selectedYear * 12 + selectedMonthIndex;
            
            if (selectedMonthIndex !== -1 && startMonthAbs > selectedMonthAbs) {
                isDateActive = false;
            } else {
                const termMonths = parseInt(inst.termDuration, 10);
                if (!isNaN(termMonths) && termMonths > 0) {
                    const lastPaymentMonthAbs = startMonthAbs + (termMonths - 1);
                    if (selectedMonthAbs > lastPaymentMonthAbs) isDateActive = false;
                }
            }
        }

        const isActiveForPeriod = scheduleForMonth !== undefined || isDateActive;
        const isFinished = !scheduleForMonth && inst.totalAmount > 0 && inst.paidAmount >= inst.totalAmount;
        
        return isActiveForPeriod && !isFinished;
      })
      .map(inst => ({
        id: inst.id,
        name: inst.name,
        amount: inst.monthlyAmount
      }));

    // 3. CREDIT CARDS
    const creditItems = creditBudgetAccounts
      .filter(acc => {
        if (excludedCreditIds.has(acc.id)) return false;
        return determineItemPeriod(acc, currentPeriods, selectedMonth, selectedYear) === activePeriodIndex;
      })
      .map(acc => ({
        id: acc.id,
        name: `${acc.bank} (Credit)`,
        amount: getFrozenCycleAmount(acc)
      }))
      .filter(item => item.amount >= 0.01);

        // 4. STASH (Wallets)
        const periodCount = currentPeriods.length || 2;
        const stashItems = wallets
          .filter(w => !excludedWalletIds.has(w.id))
          .map(w => {
            let allocatedAmount = 0;
            
            // 🟢 FIX: Route the stash amount based on user preference
            if (!w.timing || w.timing === 'split') {
              allocatedAmount = w.amount / periodCount;
            } else if (parseInt(w.timing, 10) === activePeriodIndex) {
              allocatedAmount = w.amount;
            }
            
            return {
              id: w.id,
              name: `${w.name} (Stash)`,
              amount: allocatedAmount
            };
          })
          .filter(item => item.amount > 0);
    

    // 5. MERGE ALL ACTIVE ITEMS
    return [...baseItems, ...installmentItems, ...creditItems, ...stashItems];
  }, [
    processedBudgetMap, 
    activePeriodIndex, 
    installments, 
    excludedInstallmentIds,
    paymentSchedules, 
    selectedMonth, 
    selectedYear,
    creditBudgetAccounts, 
    excludedCreditIds, 
    wallets, 
    excludedWalletIds,
    transactions // 🟢 Added this so credit balances still update live!
  ]);


    // Call the hook and destructure everything cleanly in one go
    const { 
      availableIncomes, 
      trayTxIds, 
      totalTrayPool, 
      remainingToAllocate, 
      allocations, 
      toggleTrayTransaction, 
      updateAllocation, 
      executeSlice 
    } = useIncomeSlicer({
      transactions: transactions,
      currentBudgetPeriod: currentBudgetPeriodIso,
      currentBudgetTiming: `${activePeriodIndex}/${(typeof currentPeriods !== 'undefined' && currentPeriods?.length > 0) ? currentPeriods.length : 2}`,
      budgetItems: flattenedBudgetItems || [], // 👈 Pass the array variable directly (no parentheses!)
      accounts: accounts
    });
  
  // =========================================================
  // ⚡ SLICER: REAL-WORLD TRANSFER AGGREGATOR
  // =========================================================
  const allocationsByAccount = React.useMemo(() => {
    const totals: Record<string, number> = {};
    
    allocations.forEach(alloc => {
      if (alloc.targetAccountId && alloc.amount > 0) {
        totals[alloc.targetAccountId] = (totals[alloc.targetAccountId] || 0) + alloc.amount;
      }
    });

    return Object.entries(totals)
      .map(([accountId, amount]) => {
        const acc = accounts.find(a => a.id === accountId);
        return {
          accountId,
          name: acc ? `${acc.bank} (${acc.classification})` : 'Unknown Account',
          amount
        };
      })
      .sort((a, b) => b.amount - a.amount); // Sort largest to smallest
  }, [allocations, accounts]);

  const PIE_COLORS = ['#34d399', '#818cf8', '#fbbf24', '#f472b6', '#60a5fa', '#a78bfa', '#fb923c'];


  // =========================================================
  // ⚡ STEP 3: THE EXECUTION HANDLER FOR THE SLICER
  // =========================================================
    // 🟢 Make sure the "async" keyword is right here!
      // ⚡ STEP 3: THE EXECUTION HANDLER FOR THE SLICER
  const handleSliceSubmit = async () => {
    if (trayTxIds.length === 0) {
      alert("Your distribution tray is empty! Add some income transactions first.");
      return;
    }

    // Wrap the actual processing logic in a helper function
    const processSlice = async () => {
      await executeSlice(
        async (params: { sourceAccountId: string, destinationAccountId: string, amount: number, description: string, date: string }) => {
          const result = await createTransfer(
            params.sourceAccountId,
            params.destinationAccountId,
            params.amount,
            params.date,
            0 
          );
          if (result && result.error) {
            throw new Error(`Transfer failed: ${result.error.message || 'Unknown database error'}`);
          }
          return result;
        }, 
        async (ids: string[], status: boolean) => {
          const updatePromises = ids.map(id => updateTransaction(id, { is_sliced: status }));
          const results = await Promise.all(updatePromises);
          const failedUpdate = results.find(res => res && res.error);
          if (failedUpdate) {
            throw new Error(`Failed to update transaction status: ${failedUpdate.error.message}`);
          }
        }
      );

      // Refresh transactions
      const { data, error } = await getAllTransactions();
      if (!error && data) {
        const twoYearsAgo = new Date();
        twoYearsAgo.setFullYear(twoYearsAgo.getFullYear() - 2);
        const recentTransactions = data.filter(tx => new Date(tx.date) >= twoYearsAgo);
        setTransactions(recentTransactions);
      }
    };

    // 🟢 THE GUARD: Check if there are unallocated funds
    if (remainingToAllocate > 0) {
      setConfirmModal({
        show: true,
        title: 'Unallocated Funds',
        message: "Some items' account are not yet allocated. Sure you want to proceed?",
        onConfirm: async () => {
          setConfirmModal(prev => ({ ...prev, show: false }));
          await processSlice();
        }
      });
    } else {
      // If perfectly allocated, proceed instantly
      await processSlice();
    }
  };

  // =========================================================

  const getLinkedInstallmentsAmount = useCallback((biller: Biller): number | null => {
    if (!biller.category.startsWith('Loans')) return null;
    const linked = installments.filter(inst => inst.billerId === biller.id);
    if (linked.length === 0) return null;
    return linked.reduce((sum, inst) => sum + inst.monthlyAmount, 0);
  }, [installments]);

  const matchesCurrentPayPeriod = useCallback((dueDayValue: string | number | undefined): boolean => {
    if (!dueDayValue || currentPeriods.length === 0) return true;
    const dayNum = typeof dueDayValue === 'string' ? parseInt(dueDayValue.replace(/[^0-9]/g, ''), 10) : dueDayValue;
    if (isNaN(dayNum)) return true;

    const monthIndex = MONTHS.indexOf(selectedMonth);
    const matchedPeriod = findPayPeriodForDueDate(dayNum, selectedYear, monthIndex, currentPeriods);
    
    const activeIndex = parseInt(selectedTiming.split('/')[0], 10) || 1;
    return matchedPeriod?.periodIndex === activeIndex;
  }, [currentPeriods, selectedMonth, selectedYear, selectedTiming]);

  useEffect(() => {
  
  }, [selectedMonth, selectedTiming, selectedYear, billers, view, removedIds, categories, getLinkedInstallmentsAmount, accounts, transactions]);

  const formatCurrency = (val: number) => {
    return new Intl.NumberFormat('en-PH', { 
      style: 'currency', 
      currency: 'PHP',
      minimumFractionDigits: 2,
      maximumFractionDigits: 2 
    }).format(val);
  };

  const shouldShowInstallment = useCallback((installment: Installment, month: string, year?: number): boolean => {
    if (!installment.startDate) return true;
    
    const [startYear, startMonth] = installment.startDate.split('-').map(Number);
    
    const selectedMonthIndex = MONTHS.indexOf(month);
    if (selectedMonthIndex === -1) return false;
    
    const targetYear = year || new Date().getFullYear();

    const startMonthAbs = startYear * 12 + (startMonth - 1);
    const selectedMonthAbs = targetYear * 12 + selectedMonthIndex;

    if (startMonthAbs > selectedMonthAbs) return false;

    const termMonths = parseInt(installment.termDuration, 10);
    if (!isNaN(termMonths) && termMonths > 0) {
      const lastPaymentMonthAbs = startMonthAbs + (termMonths - 1);
      if (selectedMonthAbs > lastPaymentMonthAbs) return false;
    }

    return true;
  }, []);

  const getPaymentSchedule = useCallback((
    sourceType: 'biller' | 'installment',
    sourceId: string,
    month?: string,
    year?: number
  ): SupabaseMonthlyPaymentSchedule | undefined => {
    let targetMonth = month;
    let targetYear = year;

    // 🟢 SPAYLATER INTERCEPTOR: If cash flow crosses a month, look back 1 month for the Statement!
    if (sourceType === 'installment' && month && year) {
      const inst = installments?.find(i => i.id === sourceId);
      if (inst && inst.budee_billing_date && inst.budee_days_to_pay) {
        if (inst.budee_billing_date + inst.budee_days_to_pay > 30) {
          const currMonthIdx = MONTHS.indexOf(month);
          // Look back exactly one month to find the original generated statement
          const prevDate = new Date(year, currMonthIdx - 1, 1);
          targetMonth = MONTHS[prevDate.getMonth()];
          targetYear = prevDate.getFullYear();
        }
      }
    }

    return paymentSchedules.find(
      schedule =>
        schedule.source_type === sourceType &&
        schedule.source_id === sourceId &&
        (targetMonth === undefined || schedule.month === targetMonth) &&
        (targetYear === undefined || schedule.year === targetYear)
    );
  }, [paymentSchedules, installments]);

  
  const checkIfPaidBySchedule = useCallback((
    sourceType: 'biller' | 'installment',
    sourceId: string,
    month: string = selectedMonth,
    year: number = selectedYear
  ): boolean => {
    const schedule = getPaymentSchedule(sourceType, sourceId, month, year);
    if (!schedule) return false;
    return schedule.status === 'paid';
  }, [getPaymentSchedule, selectedMonth, selectedYear]);

  const checkIfPartialBySchedule = useCallback((
    sourceType: 'biller' | 'installment',
    sourceId: string,
    month: string = selectedMonth,
    year: number = selectedYear
  ): boolean => {
    const schedule = getPaymentSchedule(sourceType, sourceId, month, year);
    if (!schedule) return false;
    return schedule.status === 'partial' && schedule.amount_paid > 0;
  }, [getPaymentSchedule, selectedMonth, selectedYear]);

  const checkIfPaidByTransaction = useCallback((
    itemName: string, 
    itemAmount: string | number, 
    month: string,
    year?: number,
    timing?: '1/2' | '2/2'
  ): boolean => {
    // 1. Instantly exit if the item somehow lost its name
    if (!itemName) return false; 

    const amount = typeof itemAmount === 'string' ? parseFloat(itemAmount) : itemAmount;
    if (isNaN(amount) || amount <= 0) return false;

    const monthIndex = MONTHS.indexOf(month);
    if (monthIndex === -1) return false;

    const targetYear = year || new Date().getFullYear();

    const matchingTransaction = transactions.find(tx => {
      // 2. Instantly skip transactions that are missing names
      if (!tx || !tx.name) return false; 

      // 3. Safely cast both to strings before comparing
      const itemNameLower = String(itemName).toLowerCase();
      const txNameLower = String(tx.name).toLowerCase();
      
      const nameMatch = (
        (txNameLower.includes(itemNameLower) && itemNameLower.length >= TRANSACTION_MIN_NAME_LENGTH) ||
        (itemNameLower.includes(txNameLower) && txNameLower.length >= TRANSACTION_MIN_NAME_LENGTH)
      );

      
      const amountMatch = Math.abs(tx.amount - amount) <= TRANSACTION_AMOUNT_TOLERANCE;
      
      const txDate = new Date(tx.date);
      const txMonth = txDate.getMonth();
      const txYear = txDate.getFullYear();
      
      let dateMatch = false;
      let dateMatchType: 'same' | 'prev_dec_for_jan' | 'grace_next' | null = null;
      
      if (txMonth === monthIndex && txYear === targetYear) {
        dateMatch = true;
        dateMatchType = 'same';
      } else if (monthIndex === 0 && txMonth === 11 && txYear === targetYear - 1) {
        dateMatch = true;
        dateMatchType = 'prev_dec_for_jan';
      } else if (txMonth === (monthIndex + 1) % 12) {
        const budgetMonthEnd = new Date(targetYear, monthIndex + 1, 0);
        const daysDifference = Math.floor((txDate.getTime() - budgetMonthEnd.getTime()) / (1000 * 60 * 60 * 24));
        if (daysDifference > 0 && daysDifference <= TRANSACTION_DATE_GRACE_DAYS) {
          const expectedYear = monthIndex === 11 ? targetYear + 1 : targetYear;
          if (txYear === expectedYear) {
            dateMatch = true;
            dateMatchType = 'grace_next';
          }
        }
      }

      const normalizedTxNotes = (tx.notes || '').toLowerCase();
      const notesTimingMatch = normalizedTxNotes.match(/budget timing:\s*(1\/2|2\/2)/);
      const notesTiming = notesTimingMatch?.[1] as ('1/2' | '2/2' | undefined);

      let txTiming: '1/2' | '2/2' | undefined;
      if (notesTiming) {
        txTiming = notesTiming;
      } else if (dateMatchType === 'same') {
        txTiming = txDate.getDate() <= 15 ? '1/2' : '2/2';
      } else if (dateMatchType === 'grace_next') {
        txTiming = '2/2';
      } else if (dateMatchType === 'prev_dec_for_jan') {
        txTiming = '1/2';
      }

      const timingMatch = !timing || txTiming === timing;

      return nameMatch && amountMatch && dateMatch && timingMatch;
    });

    return !!matchingTransaction;
  }, [transactions]);

    // Removed the useCallback to ensure we are not hitting a stale cached version 
  // if something in the outer scope changed, though usually keeping it is fine 
  // if you have the correct dependencies.
  const reloadTransactions = async () => {
    try {
      console.log("[Budget] Manually reloading transactions...");
      const { data, error } = await getAllTransactions();
      if (error) {
        console.error('[Budget] Failed to reload transactions:', error);
      } else if (data) {
        // Explicitly update the state with the new data
        setTransactions(data);
      }
    } catch (error) {
      console.error('[Budget] Error reloading transactions:', error);
    }
  };


  const reloadPaymentSchedules = useCallback(async () => {
    try {
      const currMonthIdx = MONTHS.indexOf(selectedMonth);
      const prevDate = new Date(selectedYear, currMonthIdx - 1, 1);
      const prevMonth = MONTHS[prevDate.getMonth()];
      const prevYear = prevDate.getFullYear();

      // 🟢 LOAD BOTH MONTHS: Grab current month and previous month simultaneously
      const [currRes, prevRes] = await Promise.all([
        getPaymentSchedulesByPeriod(selectedMonth, selectedYear),
        getPaymentSchedulesByPeriod(prevMonth, prevYear)
      ]);
      
      if (currRes.error) console.error('[Budget] Failed to reload current schedules:', currRes.error);
      if (prevRes.error) console.error('[Budget] Failed to reload prev schedules:', prevRes.error);
      
      const combined = [...(currRes.data || []), ...(prevRes.data || [])];
      setPaymentSchedules(combined);
    } catch (error) {
      console.error('[Budget] Error reloading payment schedules:', error);
    }
  }, [selectedMonth, selectedYear]);


  const openSchedulePaymentsModal = async (scheduleId: string, label: string) => {
    setLoadingScheduleTx(true);
    setScheduleSignedUrls({});
    setSchedulePaymentsModal({ label, scheduleId, transactions: [] });
    try {
      const { data } = await getTransactionsByPaymentSchedule(scheduleId);
      const txs: BudgetScheduleTx[] = (data || []).map((t: SupabaseTransaction) => ({
        id: t.id, name: t.name, amount: t.amount, date: t.date, paymentMethodId: t.payment_method_id, receiptUrl: t.receipt_url ?? null
      }));
      setSchedulePaymentsModal({ label, scheduleId, transactions: txs });
      const urls: Record<string, string | null> = {};
      await Promise.all(txs.filter(tx => tx.receiptUrl).map(async tx => {
        urls[tx.id] = await getReceiptSignedUrl(tx.receiptUrl as string).catch(() => null);
      }));
      setScheduleSignedUrls(urls);
    } finally {
      setLoadingScheduleTx(false);
    }
  };

  // Outstanding planned expenses are projections until their payment is recorded.
  // Keep them separate from transaction-based actual spending.
  const getOutstandingPlannedExpenseTotal = (period: number) =>
    ((setupData._plannedExpenses || []) as (CategorizedSetupItem & {
      periodIndex?: number;
      recordedTransactionId?: string | null;
    })[])
      .filter(item => (item.periodIndex || 1) === period)
      .filter(item => !(item.recordedTransactionId && (transactions || []).some((tx: any) => tx.id === item.recordedTransactionId)))
      .reduce((sum, item) => sum + (Number(item.amount) || 0), 0);

  const autoSave = useCallback(async () => {
    if (view !== 'setup') return;
    
           // 🟢 NEW UNIFIED MATH PAYLOAD (Perfectly Synced with UI)
    const _periodTotals: Record<number, number> = {};
    const stashTotal = wallets.filter(w => !excludedWalletIds.has(w.id)).reduce((s, w) => s + Math.max(w.amount, getStashAggregates(w).funded), 0);

    [1, 2, 3, 4].forEach(period => {
      let itemsTotal = 0;
      if (processedBudgetMap[period]) {
        Object.values(processedBudgetMap[period]).forEach(catItems => {
          if (!Array.isArray(catItems)) return;
          
          catItems.forEach(item => {
            if (!item || !item.included) return; 

            // 🟢 THE FIX: Perfectly mirror the Paycheck Summary UI logic!
            const isBillerItem = item.isBiller || (billers && billers.some(b => b.id === item.id));
            const isInstallmentItem = item.isInstallment || (installments && installments.some(i => i.id === item.id));

            let finalAmount = 0;
            if (!isBillerItem && !isInstallmentItem && !item.isCredit) {
               if (item.amountsByPeriod && item.amountsByPeriod[period] !== undefined && item.amountsByPeriod[period] !== '') {
                 finalAmount = parseFloat(item.amountsByPeriod[period]) || 0;
               } else if (item.amountsByPeriod && Object.keys(item.amountsByPeriod).filter(k => item.amountsByPeriod[k] !== '').length > 0) {
                 finalAmount = 0; 
               } else {
                 const legacyTab = item.timing ? parseInt(String(item.timing).split('/')[0], 10) : 1;
                 if (legacyTab === period) finalAmount = parseFloat(item.amount) || 0;
               }
            } else {
               const val = item.amountsByPeriod?.[period] !== undefined ? item.amountsByPeriod[period] : item.amount;
               finalAmount = parseFloat(val) || 0;
            }
            
            itemsTotal += finalAmount;
          });
        });
      }




      const instTotal = (installments || []).filter(inst => {
        if (inst.isArchived || excludedInstallmentIds.has(inst.id)) return false;
                // Guard against saving receivables into the total expense payload
        if (!inst.funding_friend_id && (inst.debtor_friend_id || (inst as any).friend_user_id)) return false;

        const linkedId = inst.accountId || inst.account_id || inst.linkedAccountId || inst.linked_account_id;
        const isSwallowedByCreditAccount = creditBudgetAccounts.some(acc => acc.id === linkedId);
        const isBudee = !!(inst.funding_friend_id || inst.debtor_friend_id || (inst as any).friend_user_id);
        if (!isBudee && isSwallowedByCreditAccount) return false;

        // 🟢 FIX: Strictly use the unified engine for mapping (No hardcoded legacy '1/2' logic)
        const targetPeriod = determineItemPeriod(inst, currentPeriods, selectedMonth, selectedYear);
        if (targetPeriod !== period) return false;

        const scheduleForMonth = getPaymentSchedule('installment', inst.id, selectedMonth, selectedYear);
        const isActiveForPeriod = scheduleForMonth !== undefined || shouldShowInstallment(inst, selectedMonth, selectedYear);
        const isFinished = !scheduleForMonth && inst.totalAmount > 0 && inst.paidAmount >= inst.totalAmount;
        return isActiveForPeriod && !isFinished;
      }).reduce((s, inst) => s + inst.monthlyAmount, 0);

      const creditTotal = creditBudgetAccounts.filter(acc => !excludedCreditIds.has(`${acc.id}-${period}`) && (acc.subtype === 'Loan_Bundle' || getAccountPeriodIndex(acc) === period)).reduce((sum, account) => {
        if (account.subtype === 'Loan_Bundle') {
          const bundleInsts = (installments || []).filter(inst => {
            if (inst.isArchived || excludedInstallmentIds.has(inst.id)) return false;
            const isBudee = !!(inst.funding_friend_id || inst.debtor_friend_id || (inst as any).friend_user_id);
            if (isBudee) return false;
            if (inst.accountId !== account.id && inst.account_id !== account.id && inst.linkedAccountId !== account.id && inst.linked_account_id !== account.id) return false;
            
            // 🟢 FIX: Strictly use the unified engine for mapping
            const targetPeriod = determineItemPeriod(inst, currentPeriods, selectedMonth, selectedYear);
            if (targetPeriod !== period) return false;

            const scheduleForMonth = getPaymentSchedule('installment', inst.id, selectedMonth, selectedYear);
            return (scheduleForMonth !== undefined || shouldShowInstallment(inst, selectedMonth, selectedYear)) && !(!scheduleForMonth && inst.totalAmount > 0 && inst.paidAmount >= inst.totalAmount);
          });
          return sum + bundleInsts.reduce((s, i) => s + i.monthlyAmount, 0);
        } else {
          let amt = getFrozenCycleAmount(account);
        
          // 🟢 Mirror UI math: calculate sub-items so parent never drops below children
          const buckets = generateCreditBuckets(account, transactions || [], budgetInstallments, selectedYear, selectedMonth);
          const targetBucket = getBucketForMonth(buckets, selectedMonth, selectedYear);
          const pb = targetBucket?.personalBreakdown;
        
          if (pb) {
            const baseAmount = (pb.unpaidRollover || 0) + (pb.newSwipesTotal || 0);
            const activeInstSum = (pb.activeInstallments || [])
              .filter((inst: any) => !excludedInstallmentIds.has(inst.id))
              .reduce((s: number, inst: any) => s + (Number(inst.monthlyAmount) || Number(inst.amount) || 0), 0);
        
            const subTotal = baseAmount + activeInstSum;
            if (amt < subTotal) {
              amt = subTotal;
            }
          }
            // 🟢 ADD THIS: Apply the partial override to the background math!
        const exclusionKey = `${account.id}-${period}`;
        const overrideAmount = creditOverrides[exclusionKey];
        if (overrideAmount !== undefined) {
           amt = overrideAmount;
        }
        
          return amt >= 0.01 ? sum + amt : sum;
      }
      }, 0);

      const periodCount = currentPeriods.length || 2;

      // 🟢 FIX: Calculate this specific period's stash requirement dynamically
      const periodStashTotal = wallets.filter(w => !excludedWalletIds.has(`${w.id}-${period}`)).reduce((s, w) => {
        
        // 🟢 PREVENT LEAKS: Stop stash math from bleeding into non-existent tabs (e.g., Tabs 3 & 4)
        if (period > periodCount) return s;
        
        const targetAmount = Math.max(w.amount, getStashAggregates(w).funded);
        
        if (!w.timing || w.timing === 'split') return s + (targetAmount / periodCount);
        if (parseInt(w.timing, 10) === period) return s + targetAmount;
        return s;
      }, 0);


      _periodTotals[period] = itemsTotal + instTotal + creditTotal + periodStashTotal + getOutstandingPlannedExpenseTotal(period);

    });


    const dynamicActualByPeriod = { ...actualSalaryByPeriod };
    const currentMonthIdx = MONTHS.indexOf(selectedMonth);
    
    [1, 2, 3, 4, 5].forEach(periodNum => {
      const pName = ['First', 'Second', 'Third', 'Fourth', 'Fifth'][periodNum - 1] ? `${['First', 'Second', 'Third', 'Fourth', 'Fifth'][periodNum - 1]} Paycheck` : `Paycheck ${periodNum}`;
      const targetLabel = `Income - ${selectedMonth} (${pName})`;
      const legacyLabel = periodNum === 1 ? '1/2' : '2/2';
      
      const incomesForPeriod = (transactions || []).filter(tx => {
        if (tx.transaction_type !== 'income') return false;
        const txDate = new Date(tx.date);
        if (txDate.getMonth() !== currentMonthIdx || txDate.getFullYear() !== selectedYear) return false;
        
        const isTaggedIncome = tx.notes?.startsWith('Income -') || tx.notes?.startsWith('Income Record');
        const nameLower = (tx.name || '').trim().toLowerCase(); 
        const isPrimaryIncome = isTaggedIncome || nameLower === 'salary' || nameLower === 'income';

        if (isPrimaryIncome) {
          if (isTaggedIncome) return tx.notes === targetLabel || tx.notes.includes(`- ${legacyLabel}`);
          return getPeriodIndexForDate(txDate.getDate()) === periodNum;
        } else {
          return getPeriodIndexForDate(txDate.getDate()) === periodNum;
        }
      });

      if (incomesForPeriod.length > 0) {
        const sum = incomesForPeriod.reduce((s, tx) => s + Math.abs(parseFloat(tx.amount) || 0), 0);
        dynamicActualByPeriod[periodNum] = sum.toString();
      }
    });

    const _actualSpendByPeriod: Record<number, number> = {};
    [1, 2, 3, 4].forEach(periodNum => {
      const tabPeriod = currentPeriods[periodNum - 1];
      if (!tabPeriod) return;
      const pStart = new Date(tabPeriod.startDate); pStart.setHours(0,0,0,0);
      const pEnd = new Date(tabPeriod.endDate); pEnd.setHours(23,59,59,999);
    
      _actualSpendByPeriod[periodNum] = (transactions || []).filter(tx => {
        const txDate = new Date(tx.date);
        if (txDate < pStart || txDate > pEnd) return false;
        if (['income', 'cash_in', 'transfer', 'credit_payment'].includes(tx.transaction_type) || tx.notes === 'VAULT_STASH') return false;
        if (tx.amount <= 0) return false;
        const acc = accounts?.find(a => a.id === tx.payment_method_id);
        if (acc && (acc.type === 'Credit' || acc.classification === 'Credit Card')) return false;
        return true;
      }).reduce((sum, tx) => sum + Math.abs(tx.amount), 0);
    });
    
    // Include _actualSpendByPeriod: _actualSpendByPeriod inside dataToSave
    
        
    
        // 🟢 2. INJECT INTO THE DATABASE PAYLOAD
        const dataToSave = {
          ...JSON.parse(JSON.stringify(setupData)),
          _year: selectedYear,
          _projectedSalary: projectedSalary,
          _actualSalary: actualSalary,
          _projectedSalaryByPeriod: projectedSalaryByPeriod,
          _actualSalaryByPeriod: dynamicActualByPeriod,
          _periodTotals: _periodTotals,
          _actualSpendByPeriod: _actualSpendByPeriod, // <-- Stored permanently in DB!
          _excludedInstallmentIds: [...excludedInstallmentIds],
          _excludedWalletIds: [...excludedWalletIds],
          _excludedCreditIds: [...excludedCreditIds],
          _creditOverrides: creditOverrides,
          _actualSpendByPeriod: _actualSpendByPeriod,
        };
    


        // Calculate absolute grand total from our clean period totals!
        const total = Object.values(_periodTotals).reduce((sum, val) => sum + (val as number), 0);
    
        const currentDataString = JSON.stringify(dataToSave);
        
        if (currentDataString === lastSavedDataRef.current) {
          return;
        }
    
        try {
          setSaveStatus('syncing');
    
          const isSameMonthAndYear = (s: SavedBudgetSetup) =>
            s.month === selectedMonth &&
            parseInt(s.data?._year || new Date().getFullYear().toString(), 10) === selectedYear;
    
          const unifiedExisting = savedSetups.find(s => isSameMonthAndYear(s) && (s.timing === 'unified' || s.data?._periodTotals));
          const fallbackExisting = savedSetups.find(s => isSameMonthAndYear(s) && s.timing === selectedTiming);
          const existingSetup = unifiedExisting || fallbackExisting;
    
          if (existingSetup) {
            const updatedSetup: SavedBudgetSetup = {
              ...existingSetup,
              totalAmount: total,
              timing: 'unified', 
              data: dataToSave,
              status: 'Saved'
            };
            const { error } = await updateBudgetSetupFrontend(updatedSetup);
            
            // 🟢 INSTANT UI SYNC: Updates Global Cards immediately!
            if (!error) {
               setSavedSetups(prev => prev.map(s => s.id === updatedSetup.id ? updatedSetup : s));
            }
    
            if (error) {
              setSaveStatus('error');
              setTimeout(() => setSaveStatus('idle'), AUTO_SAVE_STATUS_TIMEOUT_MS);
              return;
            }
          } else {
            const newSetup: Omit<SavedBudgetSetup, 'id'> = {
              month: selectedMonth,
              timing: selectedTiming,
              status: BUDGET_SETUP_STATUS.SAVED,
              totalAmount: total,
              data: dataToSave
            };
            const { error, data: createdSetup } = await createBudgetSetupFrontend(newSetup);
            
            // 🟢 INSTANT UI SYNC for new budgets
            if (!error && createdSetup) {
               setSavedSetups(prev => [...prev, createdSetup]);
            }
    
            if (error) {
              setSaveStatus('error');
              setTimeout(() => setSaveStatus('idle'), AUTO_SAVE_STATUS_TIMEOUT_MS);
              return;
            }
          }
          
          lastSavedDataRef.current = currentDataString;
          if (onReloadSetups) await onReloadSetups();
          
          setSaveStatus('saved');
          setTimeout(() => setSaveStatus('idle'), 2000);
        } catch (error) {
          console.error('[Budget] Error in auto-save:', error);
          setSaveStatus('error');
          setTimeout(() => setSaveStatus('idle'), AUTO_SAVE_STATUS_TIMEOUT_MS);
        }
    
    
  }, [view, setupData, projectedSalary, actualSalary, projectedSalaryByPeriod, actualSalaryByPeriod, selectedMonth, selectedYear, selectedTiming, savedSetups, excludedInstallmentIds, excludedWalletIds, excludedCreditIds, wallets, getStashAggregates, onReloadSetups, installments, getPaymentSchedule, shouldShowInstallment, transactions, creditBudgetAccounts, currentPeriods, billers, processedBudgetMap, currentUserId]);

  const triggerAutoSave = useCallback(() => {
    if (autoSaveTimeoutRef.current) {
      clearTimeout(autoSaveTimeoutRef.current);
    }
    
    autoSaveTimeoutRef.current = setTimeout(() => {
      autoSave();
    }, AUTO_SAVE_DEBOUNCE_MS);
  }, [autoSave]);

  useEffect(() => {
    if (view === 'setup') {
      triggerAutoSave();
    }
  }, [setupData, projectedSalary, actualSalary, excludedInstallmentIds, excludedWalletIds, excludedCreditIds, creditOverrides, view, triggerAutoSave]); 
  // 🟢 Added creditOverrides to the array above


   useEffect(() => {
    return () => {
      if (autoSaveTimeoutRef.current) {
        clearTimeout(autoSaveTimeoutRef.current);
      }
    };
  }, []);

  // 🟢 NEW: Refresh the local transaction cache when any page deletes/updates transactions
  useEffect(() => {
    const handleTxUpdated = () => { reloadTransactions(); };
    window.addEventListener('transactions_updated', handleTxUpdated);
    return () => window.removeEventListener('transactions_updated', handleTxUpdated);
  }, []);

  const [syncSlot, setSyncSlot] = useState<HTMLElement | null>(null);

    // 🟢 SAFE MOBILE BACK LISTENER
    useEffect(() => {
      const handleMobileBack = async () => {
        const currentSetup = savedSetups.find(s => s.month === selectedMonth && s.timing === selectedTiming);
        const isCurrentlyReadOnly = currentSetup?.isArchived ?? false;
        
        if (!isCurrentlyReadOnly) await autoSave();
        setView('summary');
      };
      window.addEventListener('budget_mobile_back', handleMobileBack);
      return () => window.removeEventListener('budget_mobile_back', handleMobileBack);
    }, [autoSave, savedSetups, selectedMonth, selectedTiming, view]);
  

  const handleSetupToggle = (category: string, id: string) => {
  // 🟢 Use functional update to guarantee we work with the latest state
  setSetupData(prev => {
    const updatedCategoryItems = prev[category].map(item =>
      item.id === id ? { ...item, included: !item.included } : item
    );
    return {
      ...prev,
      [category]: updatedCategoryItems
    };
  });
  // 🟢 FIX: Let the useEffect (which watches setupData) handle the save.
  // Direct autoSave() call uses stale closure data and overwrites the toggle!
  // The useEffect at line ~1195 will trigger triggerAutoSave() with the correct data.
};


  const handleSetupUpdate = (category: string, id: string, field: keyof CategorizedSetupItem, value: any) => {
    setSetupData(prev => ({
      ...prev,
      [category]: prev[category].map(item => 
        item.id === id ? { ...item, [field]: value } : item
      )
    }));
  };



  const addItemToCategory = (category: string) => {
    // 🟢 Forcefully grab the current active tab number
    const currentTab = activePeriodIndex || 1;
    
    const newItem: CategorizedSetupItem = {
      id: `item-${Date.now()}-${Math.random().toString(36).substring(2, 9)}`,
      name: 'New Item',
      amount: '',
      included: true,
      timing: selectedTiming as string,
      amountsByPeriod: {
        [currentTab]: '' // 🟢 Strictly stamp the active tab into the object
      }
    };
    
    setSetupData(prev => ({
      ...prev,
      [category]: [...(prev[category] || []), newItem]
    }));
  };




  const removeItemFromCategory = (category: string, id: string, name: string) => {
    setConfirmModal({
      show: true,
      title: 'Exclude Item',
      message: `Are you sure you want to exclude "${name}" from this month's budget? This will NOT delete the biller or payment schedule.`,
      onConfirm: () => {
        setRemovedIds(prev => new Set([...prev, id]));
        setSetupData(prev => ({
          ...prev,
          [category]: prev[category].filter(item => item.id !== id)
        }));
        setConfirmModal(prev => ({ ...prev, show: false }));
      }
    });
  };

  const plannedExpenses = (setupData._plannedExpenses || []) as (CategorizedSetupItem & {
    isPlannedExpense?: boolean;
    periodIndex?: number;
    dueDate?: string;
    recordedTransactionId?: string | null;
  })[];

  const activePlannedExpenses = plannedExpenses.filter(item => (item.periodIndex || 1) === activePeriodIndex);

  const resetPlannedExpenseForm = () => {
    setPlannedExpenseName('');
    setPlannedExpenseAmount('');
    setPlannedExpenseDueDate('');
    setPlannedExpenseAccountId(accounts.find(a => a.type === 'Debit')?.id || accounts[0]?.id || '');
    setEditingPlannedExpenseId(null);
  };

  const savePlannedExpense = () => {
    const name = plannedExpenseName.trim();
    const amount = Number(plannedExpenseAmount);
    if (!name || !Number.isFinite(amount) || amount <= 0) return;

    setSetupData(prev => {
      const current = (prev._plannedExpenses || []) as any[];
      if (editingPlannedExpenseId) {
        return {
          ...prev,
          _plannedExpenses: current.map(item => item.id === editingPlannedExpenseId
            ? { ...item, name, amount: String(amount), dueDate: plannedExpenseDueDate || null }
            : item)
        };
      }

      const newItem = {
        id: `planned-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        name,
        amount: String(amount),
        included: true,
        isPlannedExpense: true,
        periodIndex: activePeriodIndex,
        timing: selectedTiming,
        dueDate: plannedExpenseDueDate || null,
        recordedTransactionId: null
      };
      return { ...prev, _plannedExpenses: [...current, newItem] };
    });
    resetPlannedExpenseForm();
  };

  const editPlannedExpense = (item: any) => {
    setEditingPlannedExpenseId(item.id);
    setPlannedExpenseName(item.name || '');
    setPlannedExpenseAmount(String(item.amount || ''));
    setPlannedExpenseDueDate(item.dueDate || '');
  };

  const deletePlannedExpense = (itemId: string) => {
    setSetupData(prev => ({
      ...prev,
      _plannedExpenses: (prev._plannedExpenses || []).filter((item: any) => item.id !== itemId)
    }));
    if (editingPlannedExpenseId === itemId) resetPlannedExpenseForm();
  };

  const recordPlannedExpensePayment = async (item: any) => {
    if (recordingPlannedExpenseId === item.id) return;
    if (!plannedExpenseAccountId) {
      alert('Please select the account used for this payment.');
      return;
    }
    const amount = Number(item.amount);
    if (!Number.isFinite(amount) || amount <= 0) {
      alert('Please enter a valid planned expense amount.');
      return;
    }

    setRecordingPlannedExpenseId(item.id);
    try {
      const transactionDate = getTodayIso();
      const marker = `PLANNED_EXPENSE:${item.id}`;
      const result = await createTransaction({
        name: item.name,
        date: combineDateWithCurrentTime(transactionDate),
        amount: Math.abs(amount),
        payment_method_id: plannedExpenseAccountId,
        transaction_type: 'payment',
        notes: marker
      } as any);

      if (result.error || !result.data?.id) {
        console.error('[Budget] Could not record planned expense:', result.error);
        alert('The payment could not be recorded. Please try again.');
        return;
      }

      setSetupData(prev => ({
        ...prev,
        _plannedExpenses: (prev._plannedExpenses || []).map((entry: any) =>
          entry.id === item.id ? { ...entry, recordedTransactionId: result.data.id, recordedAt: new Date().toISOString() } : entry
        )
      }));
      if (onTransactionCreated) onTransactionCreated();
      await reloadTransactions();
    } finally {
      setRecordingPlannedExpenseId(null);
    }
  };

  const handleSaveSetup = async () => {
    const isSameMonthAndYear = (s: SavedBudgetSetup) =>
      s.month === selectedMonth &&
      parseInt(s.data?._year || new Date().getFullYear().toString(), 10) === selectedYear;

    const unifiedExisting = savedSetups.find(s => isSameMonthAndYear(s) && (s.timing === 'unified' || s.data?._periodTotals));
    const fallbackExisting = savedSetups.find(s => isSameMonthAndYear(s) && s.timing === selectedTiming);
    const existingSetup = unifiedExisting || fallbackExisting;

    const dynamicActualByPeriod = { ...actualSalaryByPeriod };
    const currentMonthIdx = MONTHS.indexOf(selectedMonth);
    
    [1, 2, 3, 4, 5].forEach(periodNum => {
      const pName = ['First', 'Second', 'Third', 'Fourth', 'Fifth'][periodNum - 1] ? `${['First', 'Second', 'Third', 'Fourth', 'Fifth'][periodNum - 1]} Paycheck` : `Paycheck ${periodNum}`;
      const targetLabel = `Income - ${selectedMonth} (${pName})`;
      const legacyLabel = periodNum === 1 ? '1/2' : '2/2';
      
      const incomesForPeriod = (transactions || []).filter(tx => {
        if (tx.transaction_type !== 'income') return false;
        const txDate = new Date(tx.date);
        if (txDate.getMonth() !== currentMonthIdx || txDate.getFullYear() !== selectedYear) return false;
        
        const isTaggedIncome = tx.notes?.startsWith('Income -') || tx.notes?.startsWith('Income Record');
        const nameLower = (tx.name || '').trim().toLowerCase(); 
        const isPrimaryIncome = isTaggedIncome || nameLower === 'salary' || nameLower === 'income';

        if (isPrimaryIncome) {
          if (isTaggedIncome) return tx.notes === targetLabel || tx.notes.includes(`- ${legacyLabel}`);
          return getPeriodIndexForDate(txDate.getDate()) === periodNum;
        } else {
          return getPeriodIndexForDate(txDate.getDate()) === periodNum;
        }
      });

      if (incomesForPeriod.length > 0) {
        const sum = incomesForPeriod.reduce((s, tx) => s + Math.abs(parseFloat(tx.amount) || 0), 0);
        dynamicActualByPeriod[periodNum] = sum.toString();
      }
    });

    const _periodTotals: Record<number, number> = {};

    [1, 2, 3, 4].forEach(period => {
      let itemsTotal = 0;
      if (processedBudgetMap[period]) {
        Object.values(processedBudgetMap[period]).forEach(catItems => {
          if (!Array.isArray(catItems)) return;
          
          catItems.forEach(item => {
            if (!item || !item.included) return; 

            const isBillerItem = item.isBiller || (billers && billers.some(b => b.id === item.id));
            const isInstallmentItem = item.isInstallment || (installments && installments.some(i => i.id === item.id));

            let finalAmount = 0;
            if (!isBillerItem && !isInstallmentItem && !item.isCredit) {
               if (item.amountsByPeriod && item.amountsByPeriod[period] !== undefined && item.amountsByPeriod[period] !== '') {
                 finalAmount = parseFloat(item.amountsByPeriod[period]) || 0;
               } else if (item.amountsByPeriod && Object.keys(item.amountsByPeriod).filter(k => item.amountsByPeriod[k] !== '').length > 0) {
                 finalAmount = 0; 
               } else {
                 const legacyTab = item.timing ? parseInt(String(item.timing).split('/')[0], 10) : 1;
                 if (legacyTab === period) finalAmount = parseFloat(item.amount) || 0;
               }
            } else {
               const val = item.amountsByPeriod?.[period] !== undefined ? item.amountsByPeriod[period] : item.amount;
               finalAmount = parseFloat(val) || 0;
            }
            
            itemsTotal += finalAmount;
          });
        });
      }

      const instTotal = (installments || []).filter(inst => {
        if (inst.isArchived || excludedInstallmentIds.has(inst.id)) return false;
        if (!inst.funding_friend_id && (inst.debtor_friend_id || (inst as any).friend_user_id)) return false;
        const linkedId = inst.accountId || inst.account_id || inst.linkedAccountId || inst.linked_account_id;
        const isSwallowedByCreditAccount = creditBudgetAccounts.some(acc => acc.id === linkedId);
        const isBudee = !!(inst.funding_friend_id || inst.debtor_friend_id || (inst as any).friend_user_id);
        if (!isBudee && isSwallowedByCreditAccount) return false;

        const targetPeriod = determineItemPeriod(inst, currentPeriods, selectedMonth, selectedYear);
        if (targetPeriod !== period) return false;

        const scheduleForMonth = getPaymentSchedule('installment', inst.id, selectedMonth, selectedYear);
        const isActiveForPeriod = scheduleForMonth !== undefined || shouldShowInstallment(inst, selectedMonth, selectedYear);
        const isFinished = !scheduleForMonth && inst.totalAmount > 0 && inst.paidAmount >= inst.totalAmount;
        return isActiveForPeriod && !isFinished;
      }).reduce((s, inst) => s + inst.monthlyAmount, 0);

      const creditTotal = creditBudgetAccounts.filter(acc => !excludedCreditIds.has(`${acc.id}-${period}`) && (acc.subtype === 'Loan_Bundle' || getAccountPeriodIndex(acc) === period)).reduce((sum, account) => {
        if (account.subtype === 'Loan_Bundle') {
          const bundleInsts = (installments || []).filter(inst => {
            if (inst.isArchived || excludedInstallmentIds.has(inst.id)) return false;
            const isBudee = !!(inst.funding_friend_id || inst.debtor_friend_id || (inst as any).friend_user_id);
            if (isBudee) return false;
            if (inst.accountId !== account.id && inst.account_id !== account.id && inst.linkedAccountId !== account.id && inst.linked_account_id !== account.id) return false;
            
            const targetPeriod = determineItemPeriod(inst, currentPeriods, selectedMonth, selectedYear);
            if (targetPeriod !== period) return false;

            const scheduleForMonth = getPaymentSchedule('installment', inst.id, selectedMonth, selectedYear);
            return (scheduleForMonth !== undefined || shouldShowInstallment(inst, selectedMonth, selectedYear)) && !(!scheduleForMonth && inst.totalAmount > 0 && inst.paidAmount >= inst.totalAmount);
          });
          return sum + bundleInsts.reduce((s, i) => s + i.monthlyAmount, 0);
        } else {
          let amt = getFrozenCycleAmount(account);
        
          const buckets = generateCreditBuckets(account, transactions || [], budgetInstallments, selectedYear, selectedMonth);
          const targetBucket = getBucketForMonth(buckets, selectedMonth, selectedYear);
          const pb = targetBucket?.personalBreakdown;
        
          if (pb) {
            const baseAmount = (pb.unpaidRollover || 0) + (pb.newSwipesTotal || 0);
            const activeInstSum = (pb.activeInstallments || [])
              .filter((inst: any) => !excludedInstallmentIds.has(inst.id))
              .reduce((s: number, inst: any) => s + (Number(inst.monthlyAmount) || Number(inst.amount) || 0), 0);
        
            const subTotal = baseAmount + activeInstSum;
            if (amt < subTotal) {
              amt = subTotal;
            }
          }
          
          const exclusionKey = `${account.id}-${period}`;
          const overrideAmount = creditOverrides[exclusionKey];
          if (overrideAmount !== undefined) {
             amt = overrideAmount;
          }
        
          return amt >= 0.01 ? sum + amt : sum;
        }
      }, 0);

      const periodCount = currentPeriods.length || 2;
      const periodStashTotal = wallets.filter(w => !excludedWalletIds.has(`${w.id}-${period}`)).reduce((s, w) => {
        if (period > periodCount) return s;
        const targetAmount = Math.max(w.amount, getStashAggregates(w).funded);
        if (!w.timing || w.timing === 'split') return s + (targetAmount / periodCount);
        if (parseInt(w.timing, 10) === period) return s + targetAmount;
        return s;
      }, 0);

      _periodTotals[period] = itemsTotal + instTotal + creditTotal + periodStashTotal + getOutstandingPlannedExpenseTotal(period);
    });

    const total = Object.values(_periodTotals).reduce((sum, val) => sum + (val as number), 0);

    const _actualSpendByPeriod: Record<number, number> = {};
    [1, 2, 3, 4].forEach(periodNum => {
      const tabPeriod = currentPeriods[periodNum - 1];
      if (!tabPeriod) return;
      const pStart = new Date(tabPeriod.startDate); pStart.setHours(0,0,0,0);
      const pEnd = new Date(tabPeriod.endDate); pEnd.setHours(23,59,59,999);
    
      _actualSpendByPeriod[periodNum] = (transactions || []).filter(tx => {
        const txDate = new Date(tx.date);
        if (txDate < pStart || txDate > pEnd) return false;
        if (['income', 'cash_in', 'transfer', 'credit_payment'].includes(tx.transaction_type) || tx.notes === 'VAULT_STASH') return false;
        if (tx.amount <= 0) return false;
        const acc = accounts?.find(a => a.id === tx.payment_method_id);
        if (acc && (acc.type === 'Credit' || acc.classification === 'Credit Card')) return false;
        return true;
      }).reduce((sum, tx) => sum + Math.abs(tx.amount), 0);
    });
    
    // Include _actualSpendByPeriod: _actualSpendByPeriod inside dataToSave
    
        // 🟢 2. INJECT INTO THE DATABASE PAYLOAD
        const dataToSave = {
          ...JSON.parse(JSON.stringify(setupData)),
          _year: selectedYear,
          _projectedSalary: projectedSalary,
          _actualSalary: actualSalary,
          _projectedSalaryByPeriod: projectedSalaryByPeriod,
          _actualSalaryByPeriod: dynamicActualByPeriod,
          _periodTotals: _periodTotals,
          _actualSpendByPeriod: _actualSpendByPeriod, // <-- Stored permanently in DB!
          _excludedInstallmentIds: [...excludedInstallmentIds],
          _excludedWalletIds: [...excludedWalletIds],
          _excludedCreditIds: [...excludedCreditIds],
          _creditOverrides: creditOverrides,
          _actualSpendByPeriod: _actualSpendByPeriod,
        };
    

    try {
      if (existingSetup) {
        const updatedSetup: SavedBudgetSetup = {
          ...existingSetup,
          totalAmount: total,
          data: dataToSave,
          status: BUDGET_SETUP_STATUS.SAVED
        };
        const { error } = await updateBudgetSetupFrontend(updatedSetup);
        
        // 🟢 INSTANT UI SYNC: Updates Global Cards immediately!
        if (!error) {
           setSavedSetups(prev => prev.map(s => s.id === updatedSetup.id ? updatedSetup : s));
        }

        if (error) {
          alert(`Failed to save budget setup: ${error?.message || 'Unknown error occurred'}`);
          return;
        }
        
        if (onReloadSetups) await onReloadSetups();
        
      } else {
        const newSetup: Omit<SavedBudgetSetup, 'id'> = {
          month: selectedMonth,
          timing: selectedTiming,
          status: BUDGET_SETUP_STATUS.SAVED,
          totalAmount: total,
          data: dataToSave
        };
        const { error, data: createdSetup } = await createBudgetSetupFrontend(newSetup);
        
        // 🟢 INSTANT UI SYNC for new budgets
        if (!error && createdSetup) {
           setSavedSetups(prev => [...prev, createdSetup]);
        }

        if (error) {
          alert(`Failed to save budget setup: ${error?.message || 'Unknown error occurred'}`);
          return;
        }
        
        if (onReloadSetups) await onReloadSetups();
      }
      
      setView('summary');
    } catch (error) {
      alert(`Failed to save budget setup: ${(error as any)?.message || 'Unknown error occurred'}`);
    }
  };


        
       

  const handleTransactionSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    
    const isEditing = !!transactionFormData.id;
    const paymentScheduleId = transactionFormData.paymentScheduleId;
    
    try {
      let transactionData, transactionError;
      
      let finalAmount = parseFloat(transactionFormData.amount);
      if (transactionFormData.transactionType === 'cash_in') {
        finalAmount = -Math.abs(finalAmount);
      } else {
        finalAmount = Math.abs(finalAmount);
      }

      const txTypeForForm = transactionFormData.transactionType === 'cash_in'
        ? 'cash_in'
        : 'payment';

      // 🚀 BUDEE FORK: Check if this transaction belongs to a Budee installment
      let isBudeeTransfer = false;
      let budeeInstallment = null;
      let targetBudeeId = null;

      if (paymentScheduleId) {
        // Find the installment that owns this schedule
        budeeInstallment = (installments || []).find(inst => {
          const schedule = getPaymentSchedule('installment', inst.id, selectedMonth, selectedYear);
          return schedule && schedule.id === paymentScheduleId;
        });

        if (budeeInstallment) {
          targetBudeeId = budeeInstallment.funding_friend_id || budeeInstallment.debtor_friend_id || (budeeInstallment as any).friend_user_id;
          if (targetBudeeId) isBudeeTransfer = true;
        }
      }

      // 1. IF IT IS A BUDEE TRANSFER
      if (isBudeeTransfer && !isEditing && budeeInstallment) {
        // Lookup the name
        const personProfile = (people || []).find(p => p.id === targetBudeeId || p.friend_user_id === targetBudeeId);
        const displayBudeeName = personProfile && personProfile.name ? personProfile.name : 'Budee User';

        // Process via our dedicated Budee Manager
        const result = await processBudeeTransaction({
          installmentId: budeeInstallment.id,
          scheduleId: paymentScheduleId,
          budeeId: targetBudeeId,
          budeeName: displayBudeeName,
          accountId: transactionFormData.accountId,
          amount: Math.abs(finalAmount), // Service formats it based on type
          date: combineDateWithCurrentTime(transactionFormData.date),
          transactionType: txTypeForForm as 'payment' | 'cash_in',
          description: transactionFormData.name
        });

        if (!result.success) throw result.error;
        transactionData = result.transaction;
      } 
      // 2. IF WE ARE EDITING AN EXISTING TRANSACTION
      else if (isEditing) {
        const transaction = {
          name: transactionFormData.name,
          date: combineDateWithCurrentTime(transactionFormData.date),
          amount: finalAmount,
          payment_method_id: transactionFormData.accountId,
          transaction_type: txTypeForForm as any,
          notes: `Budget Timing: ${selectedTiming}`
        };
        const result = await updateTransactionAndSyncSchedule(transactionFormData.id, transaction);
        transactionData = result.data;
        transactionError = result.error;
      } 
      // 3. IF IT IS A STANDARD SCHEDULED PAYMENT (Appliance loan, biller, etc)
      else if (paymentScheduleId) {
        const result = await createPaymentScheduleTransaction(
          paymentScheduleId,
          {
            name: transactionFormData.name,
            date: combineDateWithCurrentTime(transactionFormData.date),
            amount: finalAmount,
            paymentMethodId: transactionFormData.accountId,
            notes: `Budget Timing: ${selectedTiming}`,
            transactionType: txTypeForForm,
          }
        );
        transactionData = result.data;
        transactionError = result.error;
        if (!transactionError && transactionData) {
          const { error: scheduleError } = await recordPaymentViaTransaction(
            paymentScheduleId,
            {
              transactionName: transactionFormData.name,
              amountPaid: Math.abs(finalAmount),
              datePaid: transactionFormData.date,
              accountId: transactionFormData.accountId,
              receipt: undefined
            }
          );
          if (scheduleError) {
            console.error('[Budget] Failed to update payment schedule:', scheduleError);
          }

          const linkedSchedule = paymentSchedules.find(s => s.id === paymentScheduleId);
          if (linkedSchedule?.source_type === 'installment') {
            const inst = installments.find(i => i.id === linkedSchedule.source_id);
            const amountPaidDelta = parseFloat(transactionFormData.amount);
            if (inst && !isNaN(amountPaidDelta) && onUpdateInstallment) {
              await onUpdateInstallment({
                ...inst,
                paidAmount: inst.paidAmount + amountPaidDelta
              });
            } else if (!onUpdateInstallment) {
              console.warn('[Budget] onUpdateInstallment callback not provided; installment paidAmount will not be synced');
            }
          }
        }
      } 
      // 4. FALLBACK: STANDARD UNLINKED TRANSACTION
      else {
        const transaction = {
          name: transactionFormData.name,
          date: combineDateWithCurrentTime(transactionFormData.date),
          amount: finalAmount,
          payment_method_id: transactionFormData.accountId,
          transaction_type: txTypeForForm as any,
          notes: `Budget Timing: ${selectedTiming}`
        };
        const result = await createTransaction(transaction as any);
        transactionData = result.data;
        transactionError = result.error;
      }
      
      if (transactionError) {
        const code = (transactionError as any)?.code;
        if (code === '23514') {
          alert('Failed to save transaction: your database is rejecting the transaction type. Please run the latest Supabase migrations (including credit_payment transaction type).');
          return;
        }
        alert(`Failed to ${isEditing ? 'update' : 'save'} transaction. Please try again.`);
        return;
      }
      
      await reloadTransactions();
      await reloadPaymentSchedules();
      
      setShowTransactionModal(false);
      setTransactionFormData(getDefaultTransactionFormData());
    } catch (e) {
      alert('Failed to save transaction. Please try again.');
    }
  };

  const handleSalaryCashIn = async (e: React.FormEvent) => {
    e.preventDefault();
    
    if (!salaryFormData.accountId) {
      alert("Please select an account to receive this income.");
      return;
    }
    
    const rawAmount = parseFloat(salaryFormData.amount);
    if (isNaN(rawAmount) || rawAmount <= 0) return;

    const periodNames = ['First', 'Second', 'Third', 'Fourth', 'Fifth'];
    const pIndex = Number(activePeriodIndex) - 1;
    const pName = periodNames[pIndex] ? `${periodNames[pIndex]} Paycheck` : `Paycheck ${activePeriodIndex}`;
    const targetLabel = `Income - ${selectedMonth} (${pName})`;

    const transaction = {
      name: salaryFormData.name,
      amount: -Math.abs(rawAmount), 
      date: combineDateWithCurrentTime(salaryFormData.date),
      payment_method_id: salaryFormData.accountId,
      transaction_type: 'income' as const,
      notes: targetLabel
    };

    try {
      // Check the service result: Supabase errors may be returned without throwing.
      const { data, error } = await createTransaction(transaction as any);
      if (error) {
        console.error('[Budget] Failed to save income record:', error);
        alert('Unable to save this income record. Please try again.');
        return;
      }

      // Refresh only after the database confirms the save.
      await reloadTransactions();
      if (onTransactionCreated) onTransactionCreated();

      setShowSalaryModal(false);
      setSalaryFormData(prev => ({ ...prev, name: 'Salary', amount: '' }));
    } catch (err) {
      console.error('[Budget] Error saving income record:', err);
      alert('Unable to save this income record. Please try again.');
    }
  }




  const handlePaySubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!showPayModal) return;
    try {
      const { biller, schedule } = showPayModal;
      const isEditing = !!payFormData.transactionId;
      const paymentScheduleId = schedule.id;
      
      let transactionData, transactionError;
      
      {/* TO: Force all biller payments to act as positive expenses */}
      const parsedAmount = parseFloat(payFormData.amount) || 0;
      const selectedAccount = accounts.find(a => a.id === payFormData.accountId);
      
      const finalAmount = Math.abs(parsedAmount); 
      const payTransactionType = 'payment';

      
      console.log('[Budget] handlePaySubmit starting:', {
        billerId: biller.id,
        billerName: biller.name,
        isEditing,
        paymentScheduleId,
        accountId: payFormData.accountId,
        selectedAccountType: selectedAccount?.type,
        parsedAmount,
        finalAmount,
        payTransactionType
      });

      if (isEditing) {
        console.log('[Budget] Updating existing transaction:', payFormData.transactionId);
        const transaction = {
          name: `${biller.name} - ${schedule.month} ${schedule.year}`,
          date: combineDateWithCurrentTime(payFormData.datePaid),
          amount: finalAmount,
          payment_method_id: payFormData.accountId,
          notes: payFormData.isFronted ? `FRONTED_FROM_SAVINGS|${payFormData.accountId}` : `Budget Timing: ${selectedTiming}`

        };
        const result = await updateTransaction(payFormData.transactionId, transaction);
        transactionData = result.data;
        transactionError = result.error;
        console.log('[Budget] Update result:', { transactionData, transactionError });
      } else if (paymentScheduleId) {
        console.log('[Budget] Creating payment schedule transaction:', {
          paymentScheduleId,
          amount: finalAmount,
          transaction_type: payTransactionType
        });
        const result = await createPaymentScheduleTransaction(
          paymentScheduleId,
          {
            name: `${biller.name} - ${schedule.month} ${schedule.year}`,
            date: combineDateWithCurrentTime(payFormData.datePaid),
            amount: finalAmount,
            paymentMethodId: payFormData.accountId,
            notes: payFormData.isFronted ? `FRONTED_FROM_SAVINGS|${payFormData.accountId}` : `Budget Timing: ${selectedTiming}`,

            transaction_type: payTransactionType
          } as any
        );
        transactionData = result.data;
        transactionError = result.error;
        console.log('[Budget] Create payment schedule result:', { transactionData, transactionError });
      } else {
        console.log('[Budget] Creating standalone transaction:', { amount: finalAmount, transaction_type: payTransactionType });
        const transaction = {
          name: `${biller.name} - ${schedule.month} ${schedule.year}`,
          date: combineDateWithCurrentTime(payFormData.datePaid),
          amount: finalAmount,
          payment_method_id: payFormData.accountId,
          notes: payFormData.isFronted ? `FRONTED_FROM_SAVINGS|${payFormData.accountId}` : `Budget Timing: ${selectedTiming}`

        };
        const result = await createTransaction({ ...transaction, transaction_type: payTransactionType } as any);
        transactionData = result.data;
        transactionError = result.error;
        console.log('[Budget] Create standalone result:', { transactionData, transactionError });
      }
      
      if (transactionError) {
        console.error('[Budget] Transaction error:', transactionError);
        alert(`Failed to ${isEditing ? 'update' : 'create'} transaction. Please try again.`);
        return;
      }
      
      console.log('[Budget] Transaction created successfully:', transactionData?.id);
      
      if (payReceiptFile && transactionData?.id) {
        const { path, error: uploadError } = await uploadTransactionReceipt(transactionData.id, payReceiptFile);
        if (uploadError || !path) {
          alert('Payment saved, but receipt upload failed. You can re-attach it from the transaction details.');
        } else {
          await updateTransaction(transactionData.id, { receipt_url: path });
        }
      }

      {/* TO: Include Loans and Liabilities */}
      if (!isEditing && biller.linkedAccountId && transactionData?.id) {
        const linkedAccount = accounts.find(a => a.id === biller.linkedAccountId);
        if (linkedAccount?.type === 'Credit' || linkedAccount?.classification === 'Credit Card' || linkedAccount?.type === 'Loan' || linkedAccount?.classification === 'Loan') {

          const { error: creditPaymentError } = await createTransaction({
            name: `${biller.name} - ${schedule.month} ${schedule.year}`,
            date: combineDateWithCurrentTime(payFormData.datePaid),
            amount: -Math.abs(parseFloat(payFormData.amount)),
            payment_method_id: biller.linkedAccountId,
            transaction_type: 'credit_payment',
            notes: null,
            payment_schedule_id: null,
            related_transaction_id: transactionData.id,
            receipt_url: null,
          });
          const code = (creditPaymentError as any)?.code;
          if (code === '23514') {
            alert('Payment saved, but the credit card adjustment transaction failed because your database does not allow the credit_payment transaction type. Please run the latest Supabase migrations.');
          }
        }
      }
      
      if (paymentScheduleId) {
        await recordPaymentViaTransaction(
          paymentScheduleId,
          {
            transactionName: `${biller.name} - ${schedule.month} ${schedule.year}`,
            amountPaid: parseFloat(payFormData.amount),
            datePaid: payFormData.datePaid,
            accountId: payFormData.accountId,
            receipt: payFormData.receipt || undefined,
            expectedAmount: showPayModal.expectedAmount ?? schedule.expectedAmount,
          }
        );
      }
      
      const updatedSchedules = biller.schedules.map(s => {
        const isMatch = (schedule.id != null) ? 
          (s.id === schedule.id) : 
          (s.month === schedule.month && s.year === schedule.year);
          
        if (isMatch) {
          return { 
            ...s, 
            amountPaid: parseFloat(payFormData.amount), 
            receipt: payFormData.receipt || `${biller.name}_${schedule.month}`, 
            datePaid: payFormData.datePaid, 
            accountId: payFormData.accountId 
          };
        }
        return s;
      });
      await onUpdateBiller({ ...biller, schedules: updatedSchedules });
      
      if (biller.category.startsWith('Loans') && installments && installments.length > 0) {
        const linkedInstallment = installments.find(inst => inst.billerId === biller.id);
        if (linkedInstallment && onUpdateInstallment) {
          const updatedInstallment: Installment = {
            ...linkedInstallment,
            paidAmount: linkedInstallment.paidAmount + parseFloat(payFormData.amount)
          };
          await onUpdateInstallment(updatedInstallment);
        }
      }
      
      const existingSetup = savedSetups.find(s => 
        s.month === schedule.month && s.timing === selectedTiming
      );
      if (existingSetup) {
        const updatedSetup: SavedBudgetSetup = {
          ...existingSetup,
          status: BUDGET_SETUP_STATUS.ACTIVE
        };
        await updateBudgetSetupFrontend(updatedSetup);
        
        if (onReloadSetups) {
          await onReloadSetups();
        }
      }
      
      await reloadTransactions();
      await reloadPaymentSchedules();
      
      if (onReloadBillers) {
        await onReloadBillers();
      }
      
      setShowPayModal(null);
      setPayFormData({
        transactionId: '',
        amount: '',
        receipt: '',
        datePaid: getTodayIso(),
        accountId: accounts[0]?.id || ''
      });
      setPayReceiptFile(null);
    } catch (error) {
      console.error('[Budget] handlePaySubmit error:', error);
      alert('Failed to process payment. Please try again.');
    }
  };

  const handleOpenNew = () => {
    // 🟢 FIX 3A: Kill any pending auto-saves before creating a new budget
    if (autoSaveTimeoutRef.current) clearTimeout(autoSaveTimeoutRef.current);

    // 1. Calculate the next available date based on your existing setups
    const { month, year } = getNextAvailableDate(savedSetups); 
  
    // 2. Update your component's state so the UI dropdowns reflect this new date
    setSelectedMonth(month); 
    setSelectedYear(year);

    // 🟢 NEW: Find the most recent budget to inherit its projected salary
    const latestSetup = savedSetups.length > 0 
      ? [...savedSetups].sort((a, b) => {
          const yearA = parseInt(a.data?._year || new Date().getFullYear().toString());
          const yearB = parseInt(b.data?._year || new Date().getFullYear().toString());
          if (yearA !== yearB) return yearB - yearA;
          return MONTHS.indexOf(b.month) - MONTHS.indexOf(a.month);
        })[0] 
      : null;
    
    // Safely extract the previous projections, or fallback to default
    const inheritedProjectedByPeriod = latestSetup?.data?._projectedSalaryByPeriod || { 1: '11000' };
    const inheritedProjectedLegacy = latestSetup?.data?._projectedSalary || '11000';
  
    // 3. Keep your existing initialization code
    const initialSetup: { [key: string]: CategorizedSetupItem[] } = {};
  
    effectiveCategories.forEach(c => {
      initialSetup[c.name] = [];
    });
  
    (billers || []).forEach(biller => {
      if (biller.isArchived) return;
      
      if (isBillerActiveForPeriod(biller, month, year)) {
        let targetCat = biller.category;
        if (!initialSetup[targetCat]) {
          const matchedCat = effectiveCategories.find(c => c.name.toLowerCase() === targetCat?.toLowerCase());
          targetCat = matchedCat ? matchedCat.name : 'Fixed';
        }

        if (!initialSetup[targetCat]) {
          initialSetup[targetCat] = [];
        }

        let baseAmount = biller.expectedAmount || biller.amount || biller.monthlyAmount || 0;
        const dummySchedule = { id: 'temp', month: month, year: year.toString(), expectedAmount: baseAmount };
        const { amount: calculatedAmount } = getScheduleExpectedAmount(biller, dummySchedule as any, accounts, transactions);
        const resolvedAmount = calculatedAmount > 0 ? calculatedAmount : baseAmount;

        initialSetup[targetCat].push({
          id: biller.id,
          name: biller.name,
          amount: String(resolvedAmount),
          included: true,
          isBiller: true,
          timing: biller.timing,
          dueDay: biller.dueDate
        });
      }
    });

    setSetupData(initialSetup);
    setRemovedIds(new Set());
    setSelectedTiming('1/2');
    setView('setup');

    // 🟢 FIX 3B: Memory wipe for actuals, but INHERIT projections!
    setProjectedSalaryByPeriod(inheritedProjectedByPeriod);
    setProjectedSalary(inheritedProjectedLegacy);
    
        // Everything else gets strictly wiped
        setActualSalaryByPeriod({});
        setActualSalary('');
        setExcludedInstallmentIds(new Set());
        setExcludedWalletIds(new Set());
        setExcludedCreditIds(new Set());
        setCreditOverrides ({});
      };
    
      // 🟢 Listen for the mobile floating bar "+" button
      useEffect(() => {
        const handleOpenAddBudget = () => handleOpenNew();
        window.addEventListener('open_add_budget_modal', handleOpenAddBudget);
        return () => window.removeEventListener('open_add_budget_modal', handleOpenAddBudget);
      }, [savedSetups, billers, accounts, transactions, effectiveCategories]);
    

      const handleLoadSetup = (setup: SavedBudgetSetup) => {
    
    if (typeof setup.data !== 'object' || setup.data === null || Array.isArray(setup.data)) {
      alert('Cannot load this setup: data structure is invalid');
      return;
    }
    
    const loadedData = JSON.parse(JSON.stringify(setup.data));
    
    setSetupData(loadedData);
    setRemovedIds(new Set());
    if (Array.isArray(loadedData._excludedInstallmentIds)) {
      setExcludedInstallmentIds(new Set(loadedData._excludedInstallmentIds));
    } else {
      setExcludedInstallmentIds(new Set());
    }
    setCreditOverrides(loadedData._creditOverrides || {}); // 🟢 ADD THIS

    setSelectedMonth(setup.month);
    setSelectedYear(parseInt(setup.data?._year || new Date().getFullYear().toString(), 10));
    setSelectedTiming(setup.timing as '1/2' | '2/2');
    setActivePeriodIndex(setup.timing === '2/2' ? 2 : parseInt(setup.timing?.split('/')[0] || '1', 10));
    setView('setup');

  };

  const handleArchiveSetup = (setupData: SavedBudgetSetup | SavedBudgetSetup[]) => {
    const setupsToProcess = Array.isArray(setupData) ? setupData : [setupData];
    const mainSetup = setupsToProcess[0];

    setConfirmModal({
      show: true,
      title: 'Close Budget',
      message: `Close the ${mainSetup.month} budget and move it to archives?`,
      onConfirm: () => {
        setConfirmModal(prev => ({ ...prev, show: false }));
        setArchiveSubmitting(true);

        Promise.all(setupsToProcess.map(setup => onArchiveBudget?.(setup)))
          .then(() => setArchiveStatusMsg({ msg: 'Budget closed and archived.', type: 'success' }))
          .catch(() => setArchiveStatusMsg({ msg: 'Could not close budget. Please try again.', type: 'error' }))
          .finally(() => {
            setArchiveSubmitting(false);
            setTimeout(() => setArchiveStatusMsg(null), 3000);
          });
      }
    });
  };


  const handleReopenSetup = (setupData: SavedBudgetSetup | SavedBudgetSetup[]) => {
    // 1. Force into an array to handle groups
    const setupsToProcess = Array.isArray(setupData) ? setupData : [setupData];
    const mainSetup = setupsToProcess[0]; // For the modal text

    setConfirmModal({
      show: true,
      title: 'Reopen Budget',
      message: `Reopen the ${mainSetup.month} budget? You'll be able to make changes again. This may affect your projections.`,
      onConfirm: () => {
        setConfirmModal(prev => ({ ...prev, show: false }));
        setArchiveSubmitting(true);

        // 2. Loop through all setups in the group
        Promise.all(setupsToProcess.map(setup => onReopenBudget?.(setup)))
          .then(() => setArchiveStatusMsg({ msg: 'Budget reopened. You can edit this budget again.', type: 'success' }))
          .catch(() => setArchiveStatusMsg({ msg: 'Could not reopen budget. Please try again.', type: 'error' }))
          .finally(() => {
            setArchiveSubmitting(false);
            setTimeout(() => setArchiveStatusMsg(null), 3000);
          });
      }
    });
  };

        // 1. MASTER TIMELINE ENGINE
  const sortedTimelineItems = React.useMemo(() => {
    const getSafeDay = (due: any) => {
      if (!due) return 1;
      const str = String(due);
      if (str.includes('-')) {
        const parts = str.split('-');
        return parseInt(parts[parts.length - 1].substring(0, 2), 10) || 1;
      }
      const numStr = str.replace(/[^0-9]/g, '');
      if (numStr.length >= 8) return parseInt(numStr.slice(-2), 10) || 1;
      const day = parseInt(numStr, 10);
      return (isNaN(day) || day < 1 || day > 31) ? 1 : day;
    };

    const getDisplayDate = (due: any) => {
      if (!due) return 'N/A';
      const d = getSafeDay(due);
      const suffix = (d % 10 === 1 && d !== 11) ? 'st' : (d % 10 === 2 && d !== 12) ? 'nd' : (d % 10 === 3 && d !== 13) ? 'rd' : 'th';
      return String(due).toLowerCase().includes('n') ? `${d}${suffix} Next Mo` : `${d}${suffix}`;
    };

            // 🟢 HELPER: Calculates visual due date for Budee (30-day math)
    const getInstallmentDueDay = (inst: any) => {
      if (inst.budee_billing_date && inst.budee_days_to_pay !== undefined && inst.budee_days_to_pay !== null) {
        const calcDate = new Date(2024, 3, parseInt(inst.budee_billing_date, 10) || 1);
        calcDate.setDate(calcDate.getDate() + (parseInt(inst.budee_days_to_pay, 10) || 0));
        return String(calcDate.getDate());
      }
      return inst.dueDate || inst.due_date || '1';
    };

        // 🟢 HELPER: Calculates visual due date (Prioritizes Direct DB Handoff)
        const getCreditDueDay = (acc: any) => {
          // 1. DIRECT HANDOFF: Check if the Statement Page saved an exact date
          const savedStatement = creditStatements.find(s => s.account_id === acc.id);
          
          if (savedStatement && savedStatement.due_date) {
            // Extract the exact day (e.g., "2026-11-05" becomes "5")
            // We use split('-')[2] to strictly extract the day string without time zone shifts
            const exactDay = savedStatement.due_date.split('-')[2];
            return String(parseInt(exactDay, 10));
          }
    
          // 2. FALLBACK: The legacy 30-day math for cards without generated statements
          const stmtRaw = acc.billingDate || acc.billing_date || acc.statementDate || acc.statement_date;
          const dueRaw = acc.dueDate || acc.due_date;
          
          if (stmtRaw && dueRaw) {
            const stmtDay = getSafeDay(stmtRaw);
            const graceDays = getSafeDay(dueRaw);
            
            const calcDate = new Date(2024, 3, stmtDay);
            calcDate.setDate(calcDate.getDate() + graceDays);
            return String(calcDate.getDate());
          }
          return String(getSafeDay(dueRaw || stmtRaw || '15'));
        };
    


    

    const isInstActiveForTimeline = (inst: any) => {
      if (inst.status === 'pending') return false;
      
      const isBudee = !!(inst.funding_friend_id || inst.debtor_friend_id || inst.friend_user_id);
      if (inst.isArchived && !isBudee) return false;
    
      // 1. Verify that this installment actually has a payment schedule or is active for this month/year
      const scheduleForMonth = getPaymentSchedule('installment', inst.id, selectedMonth, selectedYear);
      const isActiveForMonth = scheduleForMonth !== undefined || shouldShowInstallment(inst, selectedMonth, selectedYear);
      if (!isActiveForMonth) return false;
    
      // 2. Filter out installments that are already finished
      const isFinished = !scheduleForMonth && inst.totalAmount > 0 && inst.paidAmount >= inst.totalAmount;
      if (isFinished) return false;
    
      // 3. Match the current active paycheck period (1st half vs 2nd half)
      return determineItemPeriod(inst, currentPeriods, selectedMonth, selectedYear) === activePeriodIndex;
    };
    

            // 🟢 SCANS FOR THE TOGGLE'S TAG!
    const getFrontedData = (itemName?: string) => {
      if (!itemName) return null; // Abort if the budget item itself has no name
      
      const tx = transactions.find(t => {
        if (!t.notes?.includes('FRONTED_FROM_SAVINGS')) return false;
        
        // 🟢 THE FIX: Safely cast both names to strings to prevent null-crashes!
        const safeTxName = String(t.name || '').toLowerCase();
        const safeItemName = String(itemName).toLowerCase();
        
        const nameMatch = safeTxName.includes(safeItemName) || safeItemName.includes(safeTxName);
        
        const txDate = new Date(t.date);
        const dateMatch = txDate.getMonth() === MONTHS.indexOf(selectedMonth) && txDate.getFullYear() === selectedYear;
        const labelMatch = safeTxName.includes(selectedMonth.toLowerCase());
        
        return nameMatch && (dateMatch || labelMatch);
      });
      
      if (tx) return { txId: tx.id, accountId: tx.notes.split('|')[1] || '' };
      return null;
    };



    const timeline: TimelineNode[] = [];

                // Extract Standard Bills & Expenses
                Object.keys(processedBudgetMap[activePeriodIndex] || {}).forEach(catName => {
                  const items = processedBudgetMap[activePeriodIndex][catName] || [];
                  
                  // 🟢 THE FIX: Safely check if items is an array before looping!
                  if (!Array.isArray(items)) return;
                  
                  items.forEach(item => {
                     if (!item) return; // 🟢 Safe item check
        
                    const val = item.amountsByPeriod?.[activePeriodIndex] !== undefined ? item.amountsByPeriod[activePeriodIndex] : item.amount;
        
            const amount = parseFloat(val) || 0;
            if (amount <= 0 && catName !== 'Fixed') return;
    
               const isBillerItem = item.isBiller || billers.some(b => b.id === item.id);
                const isRolloverItem = item.isRollover === true; // 🟢 NEW: Catch rollovers!
                const linkedBiller = isBillerItem ? billers.find(b => b.id === item.id) : null;
                const rawDue = linkedBiller?.dueDate || item.dueDay || '1';
                // 🟢 FRONTING MATH FOR BILLERS
                let frontedInfo = getFrontedData(item.name);
                const schedule = getPaymentSchedule('biller', item.id, selectedMonth, selectedYear);
                let isPaid = false;
                let periodAmountPaid = 0;
                // 🟢 ROLLOVER SETTLEMENT: Strictly match the Statement UUID in transaction notes
if (item.isRollover) {
  const rolloverAccountId = item.accountId;
  const statementId = item.statementId; // 🟢 The UUID from the DB push

  isPaid = transactions.some(tx => {
    if (tx.payment_method_id !== rolloverAccountId) return false;
    if (tx.transaction_type !== 'credit_payment') return false;
    
    const notes = (tx.notes || '').toLowerCase();
    
    // 🟢 Match by the exact Statement UUID, regardless of transaction date!
    if (statementId && notes.includes(`statementid: ${statementId.toLowerCase()}`)) {
      return true;
    }
    return false;
  });


} else if (schedule) {
  isPaid = checkIfPaidBySchedule('biller', item.id);
  periodAmountPaid = schedule.amount_paid || 0;
} else {
  isPaid = checkIfPaidByTransaction(item.name, amount, selectedMonth, selectedYear, selectedTiming);
}
            
            if (frontedInfo) isPaid = false; // Force it to stay active!

    
            timeline.push({
  id: item.id, name: item.name, amount, type: (isBillerItem || isRolloverItem) ? 'bill' : 'expense',
  dueDate: getSafeDay(rawDue), displayDueDate: getDisplayDate(rawDue),
              isPaid, isIncluded: item.included, categoryName: catName, rawItem: item, frontedInfo, // 🟢 Inject fronted state
              periodAmountPaid
            });
          });
        });
    

    const activeCredit = creditBudgetAccounts.filter(acc => {
      if (acc.subtype === 'Loan_Bundle') {
        return (installments || []).some(inst => {
          const linkedId = inst.accountId || inst.account_id || inst.linkedAccountId || inst.linked_account_id;
          return linkedId === acc.id && isInstActiveForTimeline(inst);
        });
      } else {
        const hasActiveInsts = (installments || []).some(inst => {
          const linkedId = inst.accountId || inst.account_id || inst.linkedAccountId || inst.linked_account_id;
          return linkedId === acc.id && isInstActiveForTimeline(inst);
        });
        return getAccountPeriodIndex(acc) === activePeriodIndex && (getFrozenCycleAmount(acc) > 0.01 || hasActiveInsts);
      }
    });

    activeCredit.forEach(acc => {
      const exclusionKey = `${acc.id}-${activePeriodIndex}`;
      let amount = 0; 
      let isPaid = false; 
      const subItems: TimelineNode[] = [];
      let cardReimbursableItems: any[] = [];
      let totalStatementBalance = 0;

      const linkedInsts = budgetInstallments.filter(inst => {
        const linkedId = inst.accountId || inst.account_id || inst.linkedAccountId || inst.linked_account_id;
        return linkedId === acc.id && isInstActiveForTimeline(inst);
      });

      let rawDue = '15'; 

      if (acc.subtype === 'Loan_Bundle') {
        linkedInsts.forEach(inst => {
          const isBudee = !!(inst.funding_friend_id || inst.debtor_friend_id || (inst as any).friend_user_id);
          
          let frontedInfo = getFrontedData(inst.name);
          const schedule = getPaymentSchedule('installment', inst.id, selectedMonth, selectedYear);
          const isSchedulePaid = schedule ? schedule.status === 'paid' : false;
          
          let subIsPaid = false;
          if (schedule) subIsPaid = isSchedulePaid;
          else subIsPaid = checkIfPaidByTransaction(inst.name, inst.monthlyAmount || inst.amount, selectedMonth, selectedYear, selectedTiming);
          if (frontedInfo) subIsPaid = false;

          subItems.push({
            id: inst.id, 
            name: isBudee ? `${inst.name} (Budee)` : inst.name, 
            amount: Number(inst.monthlyAmount) || Number(inst.amount) || 0,
            type: 'installment', 
            dueDate: getSafeDay(getInstallmentDueDay(inst)), 
            displayDueDate: getDisplayDate(getInstallmentDueDay(inst)),
            isPaid: subIsPaid, 
            isIncluded: !excludedInstallmentIds.has(inst.id), 
            rawItem: inst, 
            frontedInfo 
          });
        });

        amount = linkedInsts.reduce((s, i) => s + (Number(i.monthlyAmount) || Number(i.amount) || 0), 0);
        totalStatementBalance = amount;
        isPaid = subItems.length > 0 && subItems.every(s => s.isPaid);
        rawDue = subItems.length > 0 ? String(subItems[0].dueDate) : '15';
        
      } else {
        const frozenTxs = transactions.filter(tx => {
          if (tx.payment_method_id !== acc.id) return true;
          const txDate = new Date(tx.date);
          const isThisMonth = txDate.getMonth() === MONTHS.indexOf(selectedMonth) && txDate.getFullYear() === selectedYear;
          if (isThisMonth && tx.amount < 0) return false;
          return true;
        });

        isPaid = getCreditPaymentStatus(acc) === 'paid';
        
        const buckets = generateCreditBuckets(acc, frozenTxs, budgetInstallments, selectedYear, selectedMonth);
        const targetBucket = getBucketForMonth(buckets, selectedMonth, selectedYear);
        const personalBreakdown = targetBucket?.personalBreakdown;

                // Personal Base Charges
                let baseAmount = 0;
                if (personalBreakdown) {
                  baseAmount = (personalBreakdown.unpaidRollover || 0) + (personalBreakdown.newSwipesTotal || 0);
                  if (baseAmount > 0) {
                    const baseName = 'Previous Balance + New Charges';
                    let frontedInfo = getFrontedData(baseName);
                    
                    // 🟢 Robust matching: Check if any transaction paid toward base charges on this card
                    const isBasePaid = transactions.some(tx => {
                      if (tx.payment_method_id !== acc.id) return false;
                      if (tx.transaction_type !== 'credit_payment') return false;
                      const txName = (tx.name || '').toLowerCase();
                      const isBaseTx = txName.includes('previous balance') || txName.includes('new charges') || txName.includes('base');
                      const txDate = new Date(tx.date);
                      const isSameMonth = txDate.getMonth() === MONTHS.indexOf(selectedMonth) && txDate.getFullYear() === selectedYear;
                      return isBaseTx && isSameMonth;
                    }) || checkIfPaidByTransaction(baseName, baseAmount, selectedMonth, selectedYear, selectedTiming);
        
                    subItems.push({
                      id: `${acc.id}-base`,
                      name: baseName,
                      amount: baseAmount,
                      type: 'expense',
                      dueDate: 0,
                      displayDueDate: '',
                      isPaid: !frontedInfo && isBasePaid,
                      isIncluded: true,
                      rawItem: null,
                      frontedInfo
                    });
                  }
                }
        

        // Personal Installments
        (personalBreakdown?.activeInstallments || []).forEach((inst: any) => {
          if (!excludedInstallmentIds.has(inst.id)) {
            let frontedInfo = getFrontedData(inst.name);
            const schedule = getPaymentSchedule('installment', inst.id, selectedMonth, selectedYear);
            let subIsPaid = false;
            if (schedule) subIsPaid = schedule.status === 'paid';
            else subIsPaid = checkIfPaidByTransaction(inst.name, inst.monthlyAmount || inst.amount, selectedMonth, selectedYear, selectedTiming);
            
            if (frontedInfo) subIsPaid = false;

            subItems.push({
              id: inst.id,
              name: inst.name,
              amount: Number(inst.monthlyAmount) || Number(inst.amount) || 0,
              type: 'Installment',
              dueDate: 0,
              displayDueDate: '',
              isPaid: subIsPaid,
              isIncluded: true, // Stops premature strikethrough
              rawItem: inst,
              frontedInfo
            });
          }
        });

                    // 🟢 NEW: Scoop up injected 'Fixed' Rollovers so they appear on the timeline!
const fixedItems = processedBudgetMap[activePeriodIndex]?.['Fixed'] || [];
fixedItems.forEach((item: any) => {
  if (item && item.isRollover && item.accountId === acc.id) {
    const rolloverAmount = parseFloat(item.amountsByPeriod?.[activePeriodIndex] || item.amount) || 0;
    
    // 🟢 CHECK IF PAID: Look for a credit_payment on this account this month
const rolloverIsPaid = transactions.some(tx => {
  if (tx.payment_method_id !== acc.id) return false;
  if (tx.transaction_type !== 'credit_payment') return false;
  const txDate = new Date(tx.date);
  if (txDate.getMonth() !== MONTHS.indexOf(selectedMonth) || txDate.getFullYear() !== selectedYear) return false;
  // Match by amount (allow small tolerance)
  return Math.abs(tx.amount) >= (rolloverAmount - TRANSACTION_AMOUNT_TOLERANCE);
});

// 🟢 DEBUG: Log what we found
console.log('[Rollover Check]', {
  accId: acc.id,
  accBank: acc.bank,
  rolloverAmount,
  rolloverIsPaid,
  matchingTxs: transactions.filter(tx => 
    tx.payment_method_id === acc.id && 
    tx.transaction_type === 'credit_payment' &&
    new Date(tx.date).getMonth() === MONTHS.indexOf(selectedMonth) &&
    new Date(tx.date).getFullYear() === selectedYear
  ).map(tx => ({ name: tx.name, amount: tx.amount, date: tx.date }))
});
    
    subItems.push({
      id: item.id,
      name: item.name,
      amount: rolloverAmount,
      type: 'expense',
      dueDate: 0,
      displayDueDate: '',
      isPaid: rolloverIsPaid, // 🟢 Now dynamically checks for payment!
      isIncluded: true,
      rawItem: item,
      frontedInfo: null
    });
  }
});


                // Budee Reimbursables on this statement
                cardReimbursableItems = (targetBucket?.budeeBreakdown || []).map((item: any) => {
                  let bFrontedInfo = getFrontedData(item.name);
                  
                  // Check if paid via transaction this month
                  const isBudeePaid = transactions.some(tx => {
                    const txName = (tx.name || '').toLowerCase();
                    const targetName = (item.name || '').toLowerCase();
                    const isMatch = txName.includes(targetName);
                    const txDate = new Date(tx.date);
                    const isSameMonth = txDate.getMonth() === MONTHS.indexOf(selectedMonth) && txDate.getFullYear() === selectedYear;
                    return isMatch && isSameMonth;
                  });
        
                  return {
                    id: item.id,
                    name: item.name,
                    amount: item.amount,
                    type: item.isReceivable ? 'Owed to Me' : 'Budee Expense',
                    isPaid: !bFrontedInfo && isBudeePaid,
                    frontedInfo: bFrontedInfo
                  };
                });
        

                const budeeSum = cardReimbursableItems.reduce((s: number, b: any) => s + (Number(b.amount) || 0), 0);
        amount = getFrozenCycleAmount(acc);
        totalStatementBalance = targetBucket?.newChargesTotal || (amount + budeeSum);
        rawDue = getCreditDueDay(acc, targetBucket);
        
        // 1. Check if all personal and budee items are individually paid
        const allPersonalPaid = subItems.length === 0 || subItems.every((sub: any) => sub.isPaid);
        const allBudeePaid = cardReimbursableItems.length === 0 || cardReimbursableItems.every((sub: any) => sub.isPaid);
        
        // 2. The card is ONLY fully paid if BOTH shares are completely settled
        isPaid = (subItems.length > 0 || cardReimbursableItems.length > 0) && allPersonalPaid && allBudeePaid;

        // 3. Find any active fronted/reimburse items to trigger the Reimburse UI state
        const frontedBudee = cardReimbursableItems.find((b: any) => b.frontedInfo && !b.isPaid);
        const frontedPersonal = subItems.find((s: any) => s.frontedInfo && !s.isPaid);
        const activeFrontedItem = frontedPersonal || frontedBudee;

      } // <-- (Your closing bracket)

      const overrideAmount = creditOverrides[exclusionKey];
      const hasOverride = overrideAmount !== undefined && overrideAmount > 0;
      
      // Calculate how much they've paid so far this month
      const paymentsMade = transactions.filter(tx => {
        const txDate = new Date(tx.date);
        return tx.payment_method_id === acc.id && 
               tx.transaction_type === 'credit_payment' &&
               txDate.getMonth() === MONTHS.indexOf(selectedMonth) &&
               txDate.getFullYear() === selectedYear;
      }).reduce((sum, tx) => sum + Math.abs(tx.amount), 0);

      // 🟢 Check if they hit their custom goal
      const isTargetMet = hasOverride && (paymentsMade >= overrideAmount);

      // If an override exists, the budget amount becomes the override amount!
      const effectiveBudgetAmount = hasOverride ? overrideAmount : amount;


      const subItemsTotal = subItems.reduce((sum: number, item: any) => sum + (Number(item.amount) || 0), 0);
      if (amount < subItemsTotal) {
        amount = subItemsTotal;
      }

      // 🟢 SCOPE FIX: Calculate fronted info out here in the main loop scope
      const safeSubItems = Array.isArray(subItems) ? subItems : [];
      const safeReimbursableItems = Array.isArray(cardReimbursableItems) ? cardReimbursableItems : [];
      
      const frontedBudee = safeReimbursableItems.find((b: any) => b.frontedInfo && !b.isPaid);
      const frontedPersonal = safeSubItems.find((s: any) => s.frontedInfo && !s.isPaid);
      const activeFrontedInfo = (frontedPersonal || frontedBudee)?.frontedInfo;

      // 4. Push directly to timeline
      timeline.push({
        id: `credit-${acc.id}`,
        type: 'credit',
        name: acc.bank,
        amount: effectiveBudgetAmount, // 🟢 Make sure this uses the effective amount you calculated earlier!
        dueDate: getSafeDay(rawDue),
        displayDueDate: getDisplayDate(rawDue),
        isPaid: isPaid, 
        isIncluded: !excludedCreditIds.has(exclusionKey),
        
        // 🟢 Pass the flags directly using the variables you already declared higher up
        isPartialOverride: hasOverride,
        partialTargetAmount: hasOverride ? overrideAmount : undefined,

        rawItem: { 
          ...acc, 
          reimbursableItems: cardReimbursableItems,
          totalStatementBalance: totalStatementBalance 
        },
        subItems: subItems,
        frontedInfo: activeFrontedInfo 
      });




          

    }); // Closes activeCredit.forEach



  

        const orphanedInst = budgetInstallments.filter(inst => {
      const linkedId = inst.accountId || inst.account_id || inst.linkedAccountId || inst.linked_account_id;
      if (creditBudgetAccounts.some(acc => acc.id === linkedId)) return false; 
      
      // Guard: Exclude receivables (where you are the lender) from the "To Pay" timeline
      if (!inst.funding_friend_id && (inst.debtor_friend_id || (inst as any).friend_user_id)) return false;
      
      return isInstActiveForTimeline(inst);
    });


   orphanedInst.forEach(inst => {
  const rawDue = getInstallmentDueDay(inst);
  const isBudee = !!(inst.funding_friend_id || inst.debtor_friend_id || (inst as any).friend_user_id);
  let frontedInfo = getFrontedData(inst.name);
  const schedule = getPaymentSchedule('installment', inst.id, selectedMonth, selectedYear);
  const isSchedulePaid = schedule ? schedule.status === 'paid' : false;
  let isPaid = false;
  let periodAmountPaid = 0;
  if (schedule) {
    isPaid = isSchedulePaid;
    periodAmountPaid = schedule.amount_paid || 0;
  } else {
    isPaid = checkIfPaidByTransaction(inst.name, inst.monthlyAmount, selectedMonth, selectedYear, selectedTiming);
  }
  if (frontedInfo) isPaid = false;
  
  // 🟢 FIX: Use the correct variables from THIS loop's scope (inst), not the outer loop's (item)
  timeline.push({
    id: inst.id,
    name: isBudee ? `${inst.name} (Budee)` : inst.name,
    amount: inst.monthlyAmount,
    type: 'installment',
    dueDate: getSafeDay(rawDue),
    displayDueDate: getDisplayDate(rawDue),
    isPaid,
    isIncluded: !excludedInstallmentIds.has(inst.id),
    rawItem: inst,
    frontedInfo,
    periodAmountPaid
  });
});

    return timeline.sort((a, b) => a.dueDate - b.dueDate);
    }, [processedBudgetMap, activePeriodIndex, billers, budgetInstallments, selectedMonth, selectedYear, selectedTiming, getPaymentSchedule, checkIfPaidBySchedule, checkIfPaidByTransaction, excludedInstallmentIds, creditBudgetAccounts, excludedCreditIds, creditOverrides, creditStatements]); // 🟢 ADDED creditStatements





  // Add this debug log
console.log('[DEBUG] sortedTimelineItems:', sortedTimelineItems.map(item => ({
  id: item.id,
  name: item.name,
  type: item.type,
  isPaid: item.isPaid,
  isRollover: item.rawItem?.isRollover,
  categoryName: item.categoryName
})));

// Upcoming Commitments shows only items that still need attention.
// Once a commitment is paid or its target is met, hide its card from this tray.
const timelineCommitments = React.useMemo(() => sortedTimelineItems.filter(item => {
  if (item.type === 'expense' && !item.rawItem?.isRollover) return false;
  if (item.isPaid || item.isTargetMet) return false;
  return true;
}), [sortedTimelineItems]);


  



  if (showSandbox) {
    const sandboxSetup = savedSetups.find(s => s.month === selectedMonth && s.timing === selectedTiming);
    const sandboxIncomes = transactions.filter(tx => 
      tx.transaction_type === 'income' && 
      new Date(tx.date).getMonth() === MONTHS.indexOf(selectedMonth) && 
      new Date(tx.date).getFullYear() === selectedYear
    );

    return (
      <SandboxView 
        onClose={() => setShowSandbox(false)}
        liveIncomeTxs={sandboxIncomes}
        liveSpendTxs={transactions.filter(t => t.transaction_type === 'cash_out')}
        activeSetup={sandboxSetup}
        allSetups={savedSetups} 
        currentYear={selectedYear}
        accounts={accounts}
        billers={billers}               // 🟢 CABLE 1: Feeds the DB so it can see the 15th!
        currentPeriods={currentPeriods} // 🟢 CABLE 2: Feeds the Engine so it knows the boundaries!
      />
    );
  }

    
  


  if (view === 'summary') {
    const activeSetups = sortedSetups.filter(s => !s.isArchived);
    const archivedSetups = sortedSetups.filter(s => s.isArchived);


  

  

    return (
// ... keep everything else underneath the exact same (the <div className="space-y-8... block)
<div className="space-y-2 lg:space-y-8 animate-in fade-in duration-500 w-full max-w-7xl mx-auto pb-28 lg:pb-10">

<PageHeader 
              title="Budget"
              subtitle="Vibe check for the Month"
              icon={
                <div className={`w-12 h-12 rounded-2xl flex items-center justify-center text-white border-[3px] border-black shadow-[4px_4px_0px_0px_rgba(0,0,0,1)] -rotate-3 transition-all hover:rotate-0 hover:scale-110 z-10 relative ${getAccentClasses('bg')}`}>
                  <ChartPie className="w-5 h-5" />
                </div>
              }
              actions={!isMobile && (
                <button type="button" onClick={handleOpenNew} className={`flex items-center gap-2 text-white px-5 py-3 rounded-xl font-bold text-sm border-[3px] border-black shadow-[4px_4px_0px_0px_rgba(0,0,0,1)] transition-all duration-200 hover:translate-x-[2px] hover:translate-y-[2px] hover:shadow-none ${getAccentClasses('bg')}`}>
                  <Plus className="w-4 h-4" />
                  <span className="hidden sm:inline">Open New</span>
                </button>
              )}
            />

                      {/* Add this inside your header actions area! */}
                      <button 
  type="button" // 🟢 Add this to prevent any default form behavior
  onClick={() => {
    console.log("Sandbox button clicked!"); // 🟢 Let's force a log to see if it fires
    setShowSandbox(true);
  }}
  className="hidden lg:block px-4 py-2 bg-amber-100 text-amber-700 border-2 border-black rounded-lg font-bold shadow-[2px_2px_0px_0px_rgba(0,0,0,1)] hover:translate-x-[1px] hover:translate-y-[1px] hover:shadow-none transition-all mr-2">
  🔮 Crystal Ball
</button>


{/* 📱 MOBILE-ONLY 3-WAY TAB BAR */}
<div className="flex lg:hidden w-full border-[3px] border-black rounded-xl overflow-hidden mb-5 bg-white dark:bg-gray-900 shadow-[4px_4px_0px_0px_rgba(0,0,0,1)] text-xs sm:text-sm font-black uppercase tracking-wider transition-colors">
  
  {/* ACTIVE TAB */}
  <button 
    onClick={() => setShowArchived(false)}
    className={`flex-1 py-3 transition-colors ${
      !showArchived 
        ? 'bg-indigo-200 dark:bg-indigo-600 text-indigo-900 dark:text-white' 
        : 'bg-white dark:bg-gray-800 text-gray-500 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-gray-700'
    }`}
  >
    Active
  </button>
  
  {/* ARCHIVED TAB */}
  <button 
    onClick={() => setShowArchived(true)}
    className={`flex-1 py-3 border-l-[3px] border-black transition-colors ${
      showArchived 
        ? 'bg-indigo-200 dark:bg-indigo-600 text-indigo-900 dark:text-white' 
        : 'bg-white dark:bg-gray-800 text-gray-500 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-gray-700'
    }`}
  >
    Archived
  </button>
  
  {/* CRYSTAL BALL TRIGGER */}
  <button 
    onClick={() => setShowSandbox(true)}
    className="flex-1 py-3 border-l-[3px] border-black bg-[#F4F3EF] dark:bg-gray-800 text-gray-700 dark:text-gray-400 hover:bg-gray-200 dark:hover:bg-gray-700 flex items-center justify-center gap-1.5 transition-colors"
  >
    {/* 🟢 Replaced the emoji with the Lucide Sparkles icon and sized it! */}
    <Sparkles className="w-4 h-4" />
    <span className="hidden sm:inline">Forecast</span>
  </button>


</div>


            {archiveStatusMsg && (
              <div className={`flex items-center space-x-3 px-6 py-4 rounded-2xl text-sm font-bold mb-6 ${archiveStatusMsg.type === 'success' ? 'bg-green-50 text-green-700' : 'bg-red-50 text-red-700'}`}>
                {archiveStatusMsg.type === 'success' ? <Check className="w-4 h-4 flex-shrink-0" /> : <AlertTriangle className="w-4 h-4 flex-shrink-0" />}
                <span>{archiveStatusMsg.msg}</span>
              </div>
            )}

            {/* --- BUDGET LISTS WRAPPER --- */}
            <div className="w-full flex flex-col gap-0 lg:gap-8 mt-6">

  
  {/* 1. ACTIVE BUDGETS */}
  <div className={showArchived ? 'hidden lg:block' : 'block'}>
    <BudgetSetupsList
      setups={activeSetups}
      title="Active Budgets"
      isArchived={false}
      onLoadSetup={handleLoadSetup}
      onArchiveSetup={handleArchiveSetup}
      onMoveToTrash={(setupData) => {
        const setupsToProcess = Array.isArray(setupData) ? setupData : [setupData];
        const mainSetup = setupsToProcess[0];

        setConfirmModal({
          show: true,
          title: 'Move to Trash',
          message: `Are you sure you want to move the ${mainSetup.month} budget history entry to Trash?`,
          onConfirm: () => {
            setupsToProcess.forEach(setup => {
              onMoveToTrash?.(setup);
            });
            setConfirmModal(prev => ({ ...prev, show: false }));
          }
        });
      }}
      formatCurrency={formatCurrency}
      // 🟢 PASS BOTH transactions AND accounts into the function!
      calculateBudgetRemaining={(setup) => calculateBudgetRemaining(setup, transactions, selectedYear, accounts)}
      archiveSubmitting={archiveSubmitting}
      // 🟢 ALSO PASS THE ARRAYS DOWN AS DIRECT PROPS:
      transactions={transactions} 
      accounts={accounts}
      userId={currentUserId}
    />
  </div>

  {/* 2. ARCHIVED BUDGETS */}
  {archivedSetups.length > 0 && (
    <div className={showArchived ? 'block' : 'hidden lg:block'}>
      
      {/* Desktop Accordion Button (Hidden on Mobile) */}
      <button
        type="button"
        onClick={() => setShowArchived(prev => !prev)}
        className="hidden lg:flex w-full items-center justify-between p-8 pl-12 pr-12 bg-white dark:bg-gray-900 border-[3px] border-black shadow-[8px_8px_0px_0px_rgba(0,0,0,1)] hover:bg-amber-50/40 dark:hover:bg-amber-900/20 transition-colors rounded-[2.5rem]"
      >
        <div className="flex items-center space-x-3">
          <Archive className="w-5 h-5 text-amber-500" />
          <span className="text-xs font-black text-amber-700 dark:text-amber-500 uppercase tracking-[0.25em]">Archived Budgets ({archivedSetups.length})</span>
        </div>
        <ChevronDown className={`w-5 h-5 text-amber-400 transition-transform ${showArchived ? 'rotate-180' : ''}`} />
      </button>
      
      {/* The Actual Archived List */}
      <div className={`lg:mt-8 ${showArchived ? 'block' : 'hidden'}`}>
      <BudgetSetupsList
        setups={archivedSetups}
        title="Archived Budgets"
        isArchived={true}
        onLoadSetup={handleLoadSetup}
        onReopenSetup={handleReopenSetup}
        formatCurrency={formatCurrency}
      // 🟢 PASS BOTH transactions AND accounts into the function!
      calculateBudgetRemaining={(setup) => calculateBudgetRemaining(setup, transactions, selectedYear, accounts)}
      archiveSubmitting={archiveSubmitting}
      // 🟢 ALSO PASS THE ARRAYS DOWN AS DIRECT PROPS:
      transactions={transactions} 
      accounts={accounts}
      userId={currentUserId}
    />

      </div>
      
    </div>
  )}
  
</div>
{/* --- END BUDGET LISTS WRAPPER --- */}

            

        
            {confirmModal.show && <ConfirmDialog {...confirmModal} onClose={() => setConfirmModal(p => ({ ...p, show: false }))} />}
        </div>
    );
  }

                // 🟢 ENGINE-POWERED CATEGORY SUMMARY
                const categorySummary = effectiveCategories
                .filter(cat => {
                  const hasRegularData = processedBudgetMap[activePeriodIndex]?.[cat.name]?.length > 0;
                  const isBudeeCat = cat.name === 'Budee' || cat.name === 'Budee In' || cat.name === 'Budee Out';
                  const hasLoansData = (cat.name === 'Loans' || isBudeeCat) && installments.some(inst => !inst.isArchived);
                  const hasCreditData = cat.name === 'Credit' && creditBudgetAccounts.length > 0;
                  return shouldRenderCategorySection(cat, hasRegularData || hasLoansData || hasCreditData, selectedYear, selectedMonth);
                })
                .map((cat) => {
                  const periodItems = processedBudgetMap[activePeriodIndex]?.[cat.name] || [];
                  const breakdown: { id: string, name: string, amount: number, type: string, reimbursableItems?: { id: string, name: string, amount: number, type: string }[] }[] = [];
            
                  const itemsTotal = periodItems.reduce((sum, item) => {
        if (!item.included) return sum; 
        
        const isBillerItem = item.isBiller || (billers && billers.some(b => b.id === item.id));
        const isInstallmentItem = item.isInstallment || (installments && installments.some(i => i.id === item.id));

        let finalAmount = 0;
        if (!isBillerItem && !isInstallmentItem && !item.isCredit) {
           if (item.amountsByPeriod && item.amountsByPeriod[activePeriodIndex] !== undefined && item.amountsByPeriod[activePeriodIndex] !== '') {
             finalAmount = parseFloat(item.amountsByPeriod[activePeriodIndex]) || 0;
           } else if (item.amountsByPeriod && Object.keys(item.amountsByPeriod).filter(k => item.amountsByPeriod[k] !== '').length > 0) {
             finalAmount = 0; 
           } else {
             const legacyTab = item.timing ? parseInt(String(item.timing).split('/')[0], 10) : 1;
             if (legacyTab === activePeriodIndex) finalAmount = parseFloat(item.amount) || 0;
           }
        } else {
           const val = item.amountsByPeriod?.[activePeriodIndex] !== undefined ? item.amountsByPeriod[activePeriodIndex] : item.amount;
           finalAmount = parseFloat(val) || 0;
        }

        if (finalAmount > 0) {
          breakdown.push({ id: item.id, name: item.name, amount: finalAmount, type: isBillerItem ? 'Bill' : 'Expense' });
        }

        return sum + finalAmount;
      }, 0);

      let installmentsTotal = 0;
      const isBudeeOut = cat.name === 'Budee Out' || cat.name === 'Budee';
      const isBudeeIn = cat.name === 'Budee In';

      if (cat.name === 'Loans' || isBudeeOut || isBudeeIn) {
        installmentsTotal = budgetInstallments
          .filter(inst => {
            if (inst.isArchived || excludedInstallmentIds.has(inst.id)) return false;

            const isBudee = !!(inst.funding_friend_id || inst.debtor_friend_id || (inst as any).friend_user_id);
            if (cat.name === 'Loans' && isBudee) return false;

            // 🟢 Strict Direction Check:
            if (isBudeeOut && (!isBudee || !inst.funding_friend_id)) return false; // You owe them
            if (isBudeeIn && (!isBudee || !!inst.funding_friend_id)) return false;  // They owe you

            const linkedId = inst.accountId || inst.account_id || inst.linkedAccountId || inst.linked_account_id;
            const isSwallowedByCreditAccount = creditBudgetAccounts.some(acc => acc.id === linkedId);
            if (cat.name === 'Loans' && isSwallowedByCreditAccount) return false;

            const targetPeriod = determineItemPeriod(inst, currentPeriods, selectedMonth, selectedYear);
            if (targetPeriod !== activePeriodIndex) return false;
  
            const scheduleForMonth = getPaymentSchedule('installment', inst.id, selectedMonth, selectedYear);
            const isActiveForPeriod = scheduleForMonth !== undefined || shouldShowInstallment(inst, selectedMonth, selectedYear);
            const isFinished = !scheduleForMonth && inst.totalAmount > 0 && inst.paidAmount >= inst.totalAmount;
            
            return isActiveForPeriod && !isFinished;
          })
          .reduce((s, inst) => {
            const isOwedToMe = !inst.funding_friend_id;
            breakdown.push({ 
              id: inst.id, 
              name: inst.name, 
              amount: inst.monthlyAmount, 
              type: isOwedToMe ? 'Owed to Me' : 'I Owe' 
            });
            
            return s + inst.monthlyAmount;
          }, 0);
      }


      let creditTotal = 0;
      if (cat.name === 'Credit') {
        creditTotal = creditBudgetAccounts.filter(acc => {
          
          // 🟢 THE FIX: Strip 'credit-' from the ID so it correctly matches the UI toggle state!
          const rawId = String(acc.id).replace('credit-', '');
          const exclusionKey = `${rawId}-${activePeriodIndex}`;
          
          if (excludedCreditIds.has(exclusionKey)) return false;
          
          const isLoanBundle = acc.subtype === 'Loan_Bundle';
          return isLoanBundle || getAccountPeriodIndex(acc) === activePeriodIndex;
        }).reduce((sum, account) => {

          let accountAmt = 0;
          // 🟢 Prepare to catch subItems!
          const subItems: { id: string, name: string, amount: number, type: string }[] = [];
          let reimbursableItems: { id: string, name: string, amount: number, type: string }[] = [];
          
          if (account.subtype === 'Loan_Bundle') {
            const bundleInsts = budgetInstallments.filter(inst => {
              if (inst.isArchived || excludedInstallmentIds.has(inst.id)) return false;
              const isBudee = !!(inst.funding_friend_id || inst.debtor_friend_id || (inst as any).friend_user_id);
              if (isBudee) return false;
              if (inst.accountId !== account.id && inst.account_id !== account.id && inst.linkedAccountId !== account.id && inst.linked_account_id !== account.id) return false;
              
              if (determineItemPeriod(inst, currentPeriods, selectedMonth, selectedYear) !== activePeriodIndex) return false;
              
              const scheduleForMonth = getPaymentSchedule('installment', inst.id, selectedMonth, selectedYear);
              return (scheduleForMonth !== undefined || shouldShowInstallment(inst, selectedMonth, selectedYear)) && !(!scheduleForMonth && inst.totalAmount > 0 && inst.paidAmount >= inst.totalAmount);
            });
            
            accountAmt = bundleInsts.reduce((s, i) => s + (Number(i.monthlyAmount) || Number(i.amount) || 0), 0);
            
            // Push Loan Bundle items
            bundleInsts.forEach(inst => {
              subItems.push({ id: inst.id, name: inst.name, amount: Number(inst.monthlyAmount) || Number(inst.amount) || 0, type: 'Installment' });
            });
            
          } else {
            accountAmt = getFrozenCycleAmount(account);
            
            const buckets = generateCreditBuckets(account, transactions || [], budgetInstallments, selectedYear, selectedMonth);
            const targetBucket = getBucketForMonth(buckets, selectedMonth, selectedYear);
            reimbursableItems = (targetBucket?.budeeBreakdown || []).map(item => ({
              id: item.id,
              name: item.name,
              amount: item.amount,
              type: item.isReceivable ? 'Owed to Me' : 'Budee Expense'
            }));

                        if (targetBucket && targetBucket.personalBreakdown) {
              const pb = targetBucket.personalBreakdown;
              const baseAmount = (pb.unpaidRollover || 0) + (pb.newSwipesTotal || 0);

              if (baseAmount > 0) {
                subItems.push({ id: `${account.id}-base`, name: 'Previous Balance + New Charges', amount: baseAmount, type: 'Base Charges' });
              }

              (pb.activeInstallments || []).forEach((inst: any) => {
                if (!excludedInstallmentIds.has(inst.id)) {
                  subItems.push({ id: inst.id, name: inst.name, amount: Number(inst.monthlyAmount) || Number(inst.amount) || 0, type: 'Installment' });
                }
              });
            }
          }

          


          // 🟢 FIX 1: Apply the bulletproof math override to the Category Summary too!
          const subItemsTotal = subItems.reduce((s, i) => s + (Number(i.amount) || 0), 0);
          if (accountAmt < subItemsTotal) {
             accountAmt = subItemsTotal;
          }

            // 🟢 ADD THIS: Apply the partial override to the summary!
            const exclusionKey = `${account.id}-${activePeriodIndex}`;
            const overrideAmount = creditOverrides[exclusionKey];
            if (overrideAmount !== undefined) {
               accountAmt = overrideAmount;
            }

          if (accountAmt >= 0.01) {
             breakdown.push({ 
               id: account.id, 
               name: account.bank, 
               amount: accountAmt, 
               type: account.subtype === 'Loan_Bundle' ? 'Loan Bundle' : 'Credit Account',
               subItems: subItems.length > 0 ? subItems : undefined,
               reimbursableItems: reimbursableItems?.length > 0 ? reimbursableItems : undefined
             });
             return sum + accountAmt;
          }
          return sum;
        }, 0);
      }



      return { 
        category: cat.name, 
        total: itemsTotal + installmentsTotal + creditTotal,
        breakdown
      };
    });



      
                  // 🟢 FIX: Calculate the stash total dynamically for the active UI tab
const periodCount = currentPeriods.length || 2;
const periodStashTotal = wallets.filter(w => !excludedWalletIds.has(`${w.id}-${activePeriodIndex}`)).reduce((s, w) => {
  const targetAmount = Math.max(w.amount, getStashAggregates(w).funded);
  
  if (!w.timing || w.timing === 'split') return s + (targetAmount / periodCount);
  if (parseInt(w.timing, 10) === activePeriodIndex) return s + targetAmount;
  return s;
}, 0);


const grandTotal = categorySummary
  .filter(cat => cat.category !== 'Budee In') // 🟢 Omit inflows from expense total
  .reduce((sum, cat) => sum + cat.total, 0) + periodStashTotal;
const plannedExpenseTotal = getOutstandingPlannedExpenseTotal(activePeriodIndex);

      
  
  
  const currentMonthIndex = MONTHS.indexOf(selectedMonth);
  const activeScheduledPeriod = currentPeriods[activePeriodIndex - 1];
  const activeScheduledStart = new Date(
    activeScheduledPeriod?.startDate || new Date(selectedYear, currentMonthIndex, 1)
  );
  activeScheduledStart.setHours(0, 0, 0, 0);
  const activeScheduledEnd = new Date(
    activeScheduledPeriod?.endDate || new Date(selectedYear, currentMonthIndex + 1, 0)
  );
  activeScheduledEnd.setHours(23, 59, 59, 999);

  const userTransactionsForSummary = getUserTransactions(transactions || [], currentUserId);
  const allIncomeTxs = findPaycheckIncomeForTab(
    userTransactionsForSummary,
    selectedMonth,
    selectedYear,
    Number(activePeriodIndex),
    activeScheduledStart,
    activeScheduledEnd,
    currentUserId
  );


    // 🟢 NEW ENGINE: Independent Other Income (Side hustles, refunds, etc.)
        // 🟢 Independent Other Income (Side hustles, refunds, etc.)
        const otherIncomeTxs = userTransactionsForSummary.filter(tx => {
          // 1. MUST be the new dedicated 'income' type!
          if (tx.transaction_type !== 'income') return false;
      
          // 2. Must be in the currently selected month and year
          const txDate = new Date(tx.date);
          if (txDate.getMonth() !== currentMonthIndex || txDate.getFullYear() !== selectedYear) return false;
      
          // 3. EXPLICITLY EXCLUDE PRIMARY PAYCHECKS (so they don't get counted twice)
          const isPrimaryIncome = isPrimaryPaycheckIncome(tx);
          
          if (isPrimaryIncome) return false;
      
          // 4. ISOLATE BY TAB: Push this extra income into the correct tab based on its date
          return getPeriodIndexForDate(txDate.getDate()) === Number(activePeriodIndex);
        });
    

  const totalOtherIncome = otherIncomeTxs.reduce((sum, tx) => sum + Math.abs(tx.amount), 0);
  const hasIncomeRecords = allIncomeTxs.length > 0;
  const actualSalaryValue = actualSalary.trim() !== '' ? parseFloat(actualSalary) : null;
  const projectedSalaryValue = parseFloat(projectedSalary) || 0;
  
      // 🟢 LIVE INCOME CALCULATOR (Tab-Aware)
  let salaryToUse = 0;

  if (allIncomeTxs && allIncomeTxs.length > 0) {
    salaryToUse = allIncomeTxs.reduce((sum, tx) => sum + (parseFloat(tx.amount as any) || 0), 0);
  } else {
    const actualTab = parseFloat(actualSalaryByPeriod[activePeriodIndex]);
    const projectedTab = parseFloat(projectedSalaryByPeriod[activePeriodIndex]);
    salaryToUse = !isNaN(actualTab) ? actualTab : (projectedTab || 0);
  }

  const netIncome = Math.abs(salaryToUse) + totalOtherIncome;

    // 🟢 USAGE BAR FIX: Pull exact debit spend from the strictly bound Daily Ledger
    const actualDebitSpend = dailyLedger.reduce((sum, dayGroup) => sum + dayGroup.totalSpent, 0);
  
    
  

  // 🟢 SMART REMAINING OVERRIDE (Planning Mode vs Tracking Mode)
  const hasActualIncome = allIncomeTxs.length > 0 || !!actualSalaryByPeriod[activePeriodIndex];
  // Planned expenses affect projected totals only; live tracking remains transaction-based.
  const budgetSummaryTotal = grandTotal + (hasActualIncome ? 0 : plannedExpenseTotal);
  const totalSpend = budgetSummaryTotal;
  const remaining = hasActualIncome ? (netIncome - actualDebitSpend) : (netIncome - totalSpend);

  // 🟢 PROGRESS BAR MATH
  const periodTxs = userTransactionsForSummary.filter(tx => {
    const txDate = new Date(tx.date);
    return txDate.getMonth() === MONTHS.indexOf(selectedMonth) && txDate.getFullYear() === selectedYear;
  });

  const actualCreditSpend = periodTxs
    .filter(tx => tx.amount > 0 && tx.transaction_type !== 'income' && tx.transaction_type !== 'transfer')
    .filter(tx => {
      const acc = accounts.find(a => a.id === tx.payment_method_id);
      return acc && (acc.type === 'Credit' || acc.classification === 'Credit Card');
    })
    .reduce((sum, tx) => sum + tx.amount, 0);

  const budgetedCreditSpend = categorySummary.find(c => c.category === 'Credit')?.total || 0;
  const budgetedDebitSpend = totalSpend - budgetedCreditSpend; 

  // 🟢 UNCAPPED MATH
  const usagePercent = netIncome > 0 ? (actualDebitSpend / netIncome) * 100 : 0;
  const debitPercent = budgetedDebitSpend > 0 ? (actualDebitSpend / budgetedDebitSpend) * 100 : (actualDebitSpend > 0 ? 100 : 0);
  const creditPercent = budgetedCreditSpend > 0 ? (actualCreditSpend / budgetedCreditSpend) * 100 : (actualCreditSpend > 0 ? 100 : 0);
  // 🟢 RESTORED UI STATE VARIABLES
  const currentSetup = savedSetups.find(s => s.month === selectedMonth && s.timing === selectedTiming);
  const isReadOnly = currentSetup?.isArchived ?? false;
  const legacyMode = isLegacyBudget(selectedYear, selectedMonth);


 

      // ⚡ UNIVERSAL PAY ROUTER
  const handleTimelinePay = (item: TimelineNode) => {
          // 1. STANDARD BILLERS
    if (item.type === 'bill') {
      // 🟢 Intercept fronted bills to launch the Reimbursement flow
      if (item.frontedInfo) {
            setShowBudeeCarousel({
               installment: item.rawItem,
               scheduleId: getPaymentSchedule('biller', item.id, selectedMonth, selectedYear)?.id || '',
               budeeName: 'Your Savings', budeeId: 'self', amount: Number(item.amount) || 0,
               direction: 'reimburse', collectionAccountId: item.frontedInfo.accountId,
               frontedTxId: item.frontedInfo.txId
            });
             return;
      }

      // 🟢 NEW: Intercept "Push to Budget" rollovers → route to the Credit Pay flow.
      // These are synthetic items (no biller record, no payment schedule), so the
      // standard biller branch below can never match them.
      if (item.rawItem?.isRollover) {
        const creditAcc = accounts.find(a => a.id === item.rawItem.accountId);
        if (!creditAcc) {
          alert('This rollover is not linked to a credit account.');
          return;
        }
        setShowCreditPayModal({
          accountId: creditAcc.id,
          bank: creditAcc.bank,
          totalCount: 1,
          items: [{
            id: item.id,
            name: item.name,
            amount: item.amount,
            type: 'base',
            isBudee: false,
            itemIndex: 1,
            // 🟢 Carry the statement ID from your Push to Budget payload
            scheduleId: item.rawItem.statementId || null
          }]
        });
        return;
      }

      const linkedBiller = billers.find(b => b.id === item.id);
      const paymentSchedule = getPaymentSchedule('biller', item.id, selectedMonth, selectedYear);
          // ... keep the rest of this block exactly as it is
    
      if (linkedBiller && paymentSchedule) {
        const isPartial = checkIfPartialBySchedule('biller', item.id);
        const scheduleForModal = {
          id: paymentSchedule.id, month: paymentSchedule.month, year: paymentSchedule.year.toString(),
          expectedAmount: paymentSchedule.expected_amount, amountPaid: paymentSchedule.amount_paid,
          datePaid: paymentSchedule.date_paid || undefined, receipt: paymentSchedule.receipt || undefined, accountId: paymentSchedule.account_id || undefined
        };
        const linkedTransactions = transactions.filter(tx => tx.payment_schedule_id === paymentSchedule.id).sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
        const existingTx = linkedTransactions[0];
        
        setShowPayModal({ biller: linkedBiller, schedule: scheduleForModal, expectedAmount: parseFloat(String(item.amount)) });
        setPayFormData({
          transactionId: isPartial ? '' : (existingTx?.id || ''),
          amount: isPartial ? Math.max(0, item.amount - paymentSchedule.amount_paid).toFixed(2) : existingTx?.amount.toFixed(2) || String(item.amount),
          receipt: (!isPartial && existingTx) ? 'Receipt on file' : '',
          datePaid: (!isPartial && existingTx) ? toLocalDateInputValue(existingTx.date) : getTodayIso(),
          accountId: existingTx?.payment_method_id || accounts[0]?.id || ''
        });
      }
    } 
       // 2. FLEXI EXPENSES
    else if (item.type === 'expense') {
      setTransactionFormData({
        id: '', name: item.name, date: getTodayIso(), amount: String(item.amount), accountId: accounts[0]?.id || '', paymentScheduleId: '', transactionType: 'cash_out'
      });
      setShowTransactionModal(true);
    } 
    // 3. CREDIT CARDS (Carousel)
    else if (item.type === 'credit') {
      const acc = item.rawItem as any;
      const carouselItems: any[] = [];
      let counter = 1;

      // 🟢 DEBUG: Check if the DB actually returned the statement for this account
      console.log('[Credit Carousel] Building for:', acc.bank, '| Acc ID:', acc.id);
      console.log('[Credit Carousel] Loaded Statements:', creditStatements);

      // 1. Add unpaid Personal Share items
      if (item.subItems) {
        item.subItems.forEach(sub => {
          if (sub.amount > 0 && !sub.isPaid) {
            const isBase = sub.id.includes('-base');
            
            // 🟢 LOOKUP LOGIC: Grab Statement ID for base, Schedule ID for installments
            let targetId: string | null = null;
            if (isBase) {
              const statement = creditStatements.find(s => s.account_id === acc.id);
              targetId = statement?.id || null;
              if (!targetId) console.warn(`[Credit Carousel] No statement found in DB for account: ${acc.id}`);
            } else {
              const schedule = getPaymentSchedule('installment', sub.id, selectedMonth, selectedYear);
              targetId = schedule?.id || null;
            }

            carouselItems.push({
              id: sub.id,
              name: sub.name,
              amount: sub.amount,
              type: isBase ? 'base' : 'installment',
              frontedInfo: sub.frontedInfo,
              isBudee: false,
              itemIndex: counter++,
              scheduleId: targetId // 🟢 INJECT THE ID HERE
            });
          }
        });
      }
      // 2. Add unpaid Budee items
      const reimbursableList = acc?.reimbursableItems || [];
      reimbursableList.forEach((budeeItem: any) => {
        if (budeeItem.amount > 0 && !budeeItem.isPaid) {
          const budeeScheduleId = getPaymentSchedule('installment', budeeItem.id, selectedMonth, selectedYear)?.id || null;
          carouselItems.push({
            id: budeeItem.id,
            name: budeeItem.name,
            amount: budeeItem.amount,
            type: 'installment',
            frontedInfo: budeeItem.frontedInfo,
            isBudee: true,
            debtorName: budeeItem.debtorName || budeeItem.friendName || 'Budee',
            itemIndex: counter++,
            scheduleId: budeeScheduleId
          });
        }
      });

      // 🟢 THIS WAS MISSING — opens the carousel modal
      setShowCreditPayModal({
        accountId: acc.id,
        bank: acc.bank,
        totalCount: carouselItems.length,
        items: carouselItems
      });
    } // 🟢 THIS CLOSING BRACE WAS MISSING — ends the credit block
    // 4. INSTALLMENTS & BUDEE
    else if (item.type === 'installment') {
      
      // 🟢 If they clicked "Reimburse", hijack the click and open the Reimbursement Carousel!
      if (item.frontedInfo) {
        setShowBudeeCarousel({
           installment: item.rawItem,
           scheduleId: getPaymentSchedule('installment', item.id, selectedMonth, selectedYear)?.id || '',
           budeeName: 'Your Savings',
           budeeId: 'self',
           amount: Number(item.amount) || 0,
           direction: 'reimburse',
           collectionAccountId: item.frontedInfo.accountId,
           frontedTxId: item.frontedInfo.txId
        });
        return; 
      }

      const inst = item.rawItem as Installment;
      const instSchedule = getPaymentSchedule('installment', inst.id, selectedMonth, selectedYear);
      const isBudee = !!(inst.funding_friend_id || inst.debtor_friend_id || (inst as any).friend_user_id);
      
      if (isBudee) {
        const budeeId = inst.funding_friend_id || inst.debtor_friend_id || (inst as any).friend_user_id;
        const personProfile = (people || []).find(p => p.id === budeeId || p.friend_user_id === budeeId);
        const isPartial = instSchedule && checkIfPartialBySchedule('installment', inst.id);
        const collectedTxs = transactions.filter(tx => tx.payment_schedule_id === instSchedule?.id && tx.transaction_type === 'cash_in');
        const totalCollected = collectedTxs.reduce((sum, tx) => sum + Math.abs(tx.amount), 0);
        const unappliedAmount = Math.max(0, totalCollected - (instSchedule?.amount_paid || 0));
        
        const direction = inst.funding_friend_id ? 'user_owes_budee' : 'budee_owes_user';
        const hasUnappliedCollection = direction === 'budee_owes_user' && unappliedAmount > 0 && !checkIfPaidBySchedule('installment', inst.id);

        setShowBudeeCarousel({
          installment: inst, scheduleId: instSchedule?.id || '',
          budeeName: personProfile?.name || 'Budee User', budeeId: budeeId,
          amount: isPartial && instSchedule ? Math.max(0, instSchedule.expected_amount - instSchedule.amount_paid) : inst.monthlyAmount,
          direction,
          hasUnappliedCollection,
          totalCollected: hasUnappliedCollection ? unappliedAmount : totalCollected,
          collectionAccountId: collectedTxs.length > 0 ? collectedTxs[0].payment_method_id : undefined
        });
      } else {
        const isPartial = instSchedule && checkIfPartialBySchedule('installment', inst.id);
        const labelMonth = instSchedule ? instSchedule.month : selectedMonth;
        
        setTransactionFormData({ 
          id: '', name: `${inst.name} - ${labelMonth}`, date: getTodayIso(), 
          amount: isPartial && instSchedule ? Math.max(0, instSchedule.expected_amount - instSchedule.amount_paid).toFixed(2) : String(inst.monthlyAmount), 
          accountId: inst.accountId || accounts[0]?.id || '', paymentScheduleId: instSchedule?.id || '', transactionType: 'payment' 
        });
        setShowTransactionModal(true);
      }
    }
  };

  

     // ⚡ UNIVERSAL INFO ROUTER
  const handleTimelineInfo = (item: TimelineNode, subItemId?: string) => {
    let targetId = subItemId || item.id;
    let targetType = item.type;
    let targetName = item.name;

    // 1. Check if clicked inside personal sub-items
    if (subItemId && item.subItems) {
      const sub = item.subItems.find(s => s.id === subItemId);
      if (sub) {
        targetType = sub.type?.toLowerCase() === 'installment' ? 'installment' : 'expense';
        targetName = sub.name;
      }
    }

    // 2. Check if clicked inside Budee reimbursable items
    if (subItemId && item.rawItem?.reimbursableItems) {
      const bItem = item.rawItem.reimbursableItems.find((b: any) => b.id === subItemId);
      if (bItem) {
        targetType = 'installment';
        targetName = bItem.name;
      }
    }

    // 3. Try finding linked schedule modal
    if (targetType === 'bill' || targetType === 'expense') {
      const schedule = getPaymentSchedule('biller', targetId, selectedMonth, selectedYear);
      if (schedule) {
        openSchedulePaymentsModal(schedule.id, `${targetName} - ${selectedMonth}`);
        return;
      }
    } 
    
    if (targetType === 'installment') {
      const schedule = getPaymentSchedule('installment', targetId, selectedMonth, selectedYear);
      if (schedule) {
        openSchedulePaymentsModal(schedule.id, `${targetName} - ${selectedMonth}`);
        return;
      }
    }

    // 4. If credit card sub-item has no independent schedule (e.g., base charges or direct card swipe), open Credit Info Modal
    const parentAccountId = item.id.replace('credit-', '');
    const acc = accounts.find(a => a.id === targetId || a.id === parentAccountId || a.id === item.rawItem?.id);
    if (acc) {
      setCreditInfoModal({ account: acc });
    }
  };

  



  // Month/year choices for the Budget Plan heading. Include saved budget years
  // plus a small forward/backward range so year transitions (e.g. Dec -> Jan)
  // are always available without creating a budget automatically.
  // This is intentionally a plain calculation, not a React hook.
  // Budget can return early for the Summary/Sandbox views, so adding a hook
  // here would change the hook order when switching between views.
  const budgetMonthOptions = (() => {
    const years = new Set<number>([
      selectedYear - 2,
      selectedYear - 1,
      selectedYear,
      selectedYear + 1,
      selectedYear + 2,
      new Date().getFullYear()
    ]);
    (savedSetups || []).forEach((setup: SavedBudgetSetup) => {
      const year = parseInt(setup.data?._year || String(new Date().getFullYear()), 10);
      if (Number.isFinite(year)) years.add(year);
    });
    return Array.from(years)
      .sort((a, b) => b - a)
      .flatMap(year => [...MONTHS].reverse().map(month => ({
        month,
        year,
        value: `${year}-${String(MONTHS.indexOf(month) + 1).padStart(2, '0')}`,
        label: `${month} ${year}`
      })));
  })();

  const selectedMonthValue = `${selectedYear}-${String(MONTHS.indexOf(selectedMonth) + 1).padStart(2, '0')}`;
  const handleBudgetMonthChange = (value: string) => {
    if (autoSaveTimeoutRef.current) clearTimeout(autoSaveTimeoutRef.current);
    const [yearPart, monthPart] = value.split('-');
    const nextYear = parseInt(yearPart, 10);
    const nextMonthIndex = parseInt(monthPart, 10) - 1;
    if (!Number.isFinite(nextYear) || nextMonthIndex < 0 || nextMonthIndex > 11) return;
    setSelectedYear(nextYear);
    setSelectedMonth(MONTHS[nextMonthIndex]);
    setActivePeriodIndex(1);
    setSelectedTiming('1/2');
  };

  return (
    <div className={`space-y-8 animate-in slide-in-from-right-4 duration-500 pb-20 w-full ${isMobile ? 'p-2' : 'p-4 md:p-8'} relative`}>
                  <div className="flex flex-col space-y-4 md:space-y-6">
        {isMobile ? (
          // Compact heading shared with the desktop month selector.
          <div className="flex items-start justify-between w-full mb-0 mt-1 relative z-[70] min-h-[3.5rem]">
            <div className="flex min-w-0 flex-1 items-start gap-3">

              <div className="min-w-0 flex-1">
              <div className="group relative inline-flex items-center gap-1 max-w-full">
                <span className={`text-3xl font-black tracking-tight drop-shadow-sm ${getAccentClasses('text')}`}>
                  {selectedMonth} {selectedYear}
                </span>
                <ChevronDown className="w-5 h-5 shrink-0 text-gray-500 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100" />
                <select
                  aria-label="Select budget month and year"
                  value={selectedMonthValue}
                  onChange={(e) => handleBudgetMonthChange(e.target.value)}
                  disabled={isReadOnly}
                  className="absolute inset-0 z-10 h-full w-full cursor-pointer opacity-0 disabled:cursor-not-allowed"
                >
                  {budgetMonthOptions.map(option => (
                    <option key={option.value} value={option.value}>{option.label}</option>
                  ))}
                </select>
              </div>
              <div className="mt-1 text-sm font-bold italic text-gray-500 dark:text-gray-400">
                {isReadOnly ? 'Archived – Read Only' : 'Your Money-Pie for the month'}
              </div>
              <div className={`mt-2 h-[6px] w-[120px] rounded-sm ${getAccentClasses('bg')}`} />
              {legacyMode && (
                <span className="mt-2 inline-block text-[10px] font-black text-gray-400 bg-gray-100 dark:bg-gray-800 border-2 border-black px-3 py-1 rounded-full uppercase tracking-widest">Legacy Budget</span>
              )}
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-2">
              <button
                type="button"
                onClick={async () => {
                  if (!isReadOnly) await autoSave();
                  setView('summary');
                }}
                aria-label="Back to budget overview"
                title="Back to budget overview"
                className="flex h-10 w-10 items-center justify-center rounded-xl bg-gray-50 dark:bg-gray-800 text-gray-600 dark:text-gray-300 border-2 border-black shadow-[2px_2px_0px_0px_rgba(0,0,0,1)]"
              >
                <ArrowLeft className="w-5 h-5" />
              </button>
              {!isReadOnly && (
                <PinProtectedAction featureId="budget_modifications" onVerified={handleSaveSetup} actionLabel="Save Budget">
                  <button type="button" onClick={(e) => e.preventDefault()} aria-label="Save budget" title="Save budget" className={`flex h-10 w-10 items-center justify-center rounded-xl text-white border-2 border-black shadow-[2px_2px_0px_0px_rgba(0,0,0,1)] ${getAccentClasses('bg')}`}>
                    <Save className="w-5 h-5" />
                  </button>
                </PinProtectedAction>
              )}
              <button
                type="button"
                onClick={async () => {
                  await reloadTransactions();
                  await reloadPaymentSchedules();
                  setSaveStatus('saved');
                  setTimeout(() => setSaveStatus('idle'), 2000);
                }}
                aria-label="Refresh budget data"
                title="Refresh budget data"
                className="flex h-10 w-10 items-center justify-center rounded-xl bg-white dark:bg-gray-800 text-gray-700 dark:text-gray-300 border-2 border-black shadow-[2px_2px_0px_0px_rgba(0,0,0,1)]"
              >
                <RotateCcw className="w-5 h-5" />
              </button>
            </div>

            {!isReadOnly && createPortal(
              <div className="fixed top-4 right-4 z-[9999] pointer-events-auto flex items-center justify-center [&>*]:!static [&>*]:!transform-none [&>*]:!m-0">
                <SyncIndicator status={saveStatus} />
              </div>,
              document.body
            )}
          </div>
        ) : (
          // Desktop heading: month/year is the title and the selector itself.
          <div className="flex items-start justify-between gap-4 w-full">
            <div className="flex min-w-0 flex-1 items-start gap-3">

              <div className="min-w-0 flex-1">
              <div className="group relative inline-flex items-center gap-2 max-w-full">
                <span className="text-4xl md:text-5xl font-black tracking-tight leading-none relative z-10 text-gray-900 dark:text-white">
                {selectedMonth} {selectedYear}
                </span>
                <ChevronDown className="w-6 h-6 shrink-0 text-gray-500 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100" />
                <select
                  aria-label="Select budget month and year"
                  value={selectedMonthValue}
                  onChange={(e) => handleBudgetMonthChange(e.target.value)}
                  disabled={isReadOnly}
                  className="absolute inset-0 z-10 h-full w-full cursor-pointer opacity-0 disabled:cursor-not-allowed"
                >
                  {budgetMonthOptions.map(option => (
                    <option key={option.value} value={option.value}>{option.label}</option>
                  ))}
                </select>
              </div>
              <div className="mt-1 text-base font-bold italic text-gray-500 dark:text-gray-400">
                {isReadOnly ? 'Archived – Read Only' : 'Your Money-Pie for the month'}
              </div>
              <div className={`mt-3 h-[7px] w-[120px] rounded-sm ${getAccentClasses('bg')}`} />
              {legacyMode && (
                <span className="mt-3 inline-block text-[10px] font-black text-gray-400 dark:text-gray-500 bg-gray-100 dark:bg-gray-800 border-2 border-black px-4 py-2 rounded-full uppercase tracking-widest">Legacy Budget</span>
              )}
              </div>
            </div>

            <div className="flex items-center gap-3 flex-wrap justify-end shrink-0">
              {!isReadOnly && <SyncIndicator status={saveStatus} />}
              {currentSetup && isReadOnly && (
                <PinProtectedAction featureId="budget_modifications" onVerified={() => handleReopenSetup(currentSetup)} actionLabel="Reopen Budget">
                  <button onClick={(e) => e.preventDefault()} disabled={archiveSubmitting} className="flex items-center gap-2 bg-indigo-50 text-indigo-700 px-5 py-3 rounded-xl font-bold text-sm border-2 border-black shadow-[2px_2px_0px_0px_rgba(0,0,0,1)] hover:shadow-none hover:translate-x-[1px] hover:translate-y-[1px] transition-all disabled:opacity-50">
                    <RotateCcw className="w-4 h-4" /><span className="hidden sm:inline">Reopen</span>
                  </button>
                </PinProtectedAction>
              )}
              {currentSetup && !isReadOnly && (
                <PinProtectedAction featureId="budget_modifications" onVerified={() => handleArchiveSetup(currentSetup)} actionLabel="Close Budget">
                  <button onClick={(e) => e.preventDefault()} disabled={archiveSubmitting} className="flex items-center gap-2 bg-amber-50 text-amber-700 px-5 py-3 rounded-xl font-bold text-sm border-2 border-black shadow-[2px_2px_0px_0px_rgba(0,0,0,1)] hover:shadow-none hover:translate-x-[1px] hover:translate-y-[1px] transition-all disabled:opacity-50">
                    <Archive className="w-4 h-4" /><span className="hidden sm:inline">Close</span>
                  </button>
                </PinProtectedAction>
              )}
              <button
                type="button"
                onClick={async () => {
                  if (!isReadOnly) await autoSave();
                  setView('summary');
                }}
                aria-label="Back to budget overview"
                title="Back to budget overview"
                className="flex h-11 w-11 items-center justify-center rounded-xl bg-gray-50 dark:bg-gray-800 text-gray-600 dark:text-gray-300 border-2 border-black shadow-[3px_3px_0px_0px_rgba(0,0,0,1)] hover:shadow-none hover:translate-x-[1px] hover:translate-y-[1px] transition-all"
              >
                <ArrowLeft className="w-5 h-5" />
              </button>
              {!isReadOnly && (
                <PinProtectedAction featureId="budget_modifications" onVerified={handleSaveSetup} actionLabel="Save Budget">
                  <button type="button" onClick={(e) => e.preventDefault()} aria-label="Save budget" title="Save budget" className={`flex h-11 w-11 items-center justify-center rounded-xl text-white transition-all border-2 border-black shadow-[3px_3px_0px_0px_rgba(0,0,0,1)] hover:shadow-none hover:translate-x-[1px] hover:translate-y-[1px] ${getAccentClasses('bg')}`}>
                    <Save className="w-5 h-5" />
                  </button>
                </PinProtectedAction>
              )}
              <button
                type="button"
                onClick={async () => {
                  await reloadTransactions();
                  await reloadPaymentSchedules();
                  setSaveStatus('saved');
                  setTimeout(() => setSaveStatus('idle'), 2000);
                }}
                aria-label="Refresh budget data"
                title="Refresh budget data"
                className="flex h-11 w-11 items-center justify-center rounded-xl bg-white dark:bg-gray-800 text-gray-700 dark:text-gray-300 border-2 border-black shadow-[3px_3px_0px_0px_rgba(0,0,0,1)] hover:shadow-none hover:translate-x-[1px] hover:translate-y-[1px] transition-all"
              >
                <RotateCcw className="w-5 h-5" />
              </button>
            </div>
          </div>
        )}
      </div>

  
                        {/* 2. PAYCHECK PAGINATION CONTROLS */}
        <div className="relative flex items-center justify-center w-full max-w-full -mt-4 z-10 px-2 space-x-3 sm:space-x-6">
          
          {/* LEFT ARROW (Circular) */}
          <button
            type="button"
            onClick={() => {
              const newIndex = activePeriodIndex - 1;
              setActivePeriodIndex(newIndex);
              setSelectedTiming(`${newIndex}/${currentPeriods.length || 2}` as any);
            }}
            disabled={activePeriodIndex <= 1 || isReadOnly}
            className={`flex items-center justify-center w-10 h-10 sm:w-11 sm:h-11 rounded-full transition-all shrink-0 ${
              activePeriodIndex <= 1 
                ? 'opacity-0 pointer-events-none' 
                : 'bg-white dark:bg-gray-900 border-[3px] border-black shadow-[3px_3px_0px_0px_rgba(0,0,0,1)] active:translate-y-[2px] active:translate-x-[2px] active:shadow-none hover:bg-gray-50 dark:hover:bg-gray-800'
            }`}
          >
            <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"><path d="m15 18-6-6 6-6"/></svg>
          </button>

          {/* CURRENT ACTIVE PAYCHECK PILL */}
          {currentPeriods[activePeriodIndex - 1] && (() => {
            const period = currentPeriods[activePeriodIndex - 1];
            const formattedStart = period?.startDate ? new Date(period.startDate).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : '';
            const formattedEnd = period?.endDate ? new Date(period.endDate).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : '';

            return (
              <div className="w-full max-w-[260px] sm:max-w-[320px] flex flex-col items-center justify-center text-center px-4 py-3 border-[3px] border-black rounded-2xl bg-indigo-600 text-white drop-shadow-sm overflow-hidden shrink-0">
                <span className="block w-full truncate text-[11px] sm:text-xs md:text-sm font-black uppercase tracking-wider">
                  {period.label || `Period ${activePeriodIndex}`}
                </span>
                {formattedStart && formattedEnd && (
                  <span className="block w-full truncate text-[9px] sm:text-[10px] font-bold mt-1 text-indigo-200">
                    {formattedStart} - {formattedEnd}
                  </span>
                )}
              </div>
            );
          })()}

          {/* RIGHT ARROW (Circular) */}
          <button
            type="button"
            onClick={() => {
              const newIndex = activePeriodIndex + 1;
              setActivePeriodIndex(newIndex);
              setSelectedTiming(`${newIndex}/${currentPeriods.length || 2}` as any);
            }}
            disabled={activePeriodIndex >= currentPeriods.length || isReadOnly}
            className={`flex items-center justify-center w-10 h-10 sm:w-11 sm:h-11 rounded-full transition-all shrink-0 ${
              activePeriodIndex >= currentPeriods.length 
                ? 'opacity-0 pointer-events-none' 
                : 'bg-white dark:bg-gray-900 border-[3px] border-black shadow-[3px_3px_0px_0px_rgba(0,0,0,1)] active:translate-y-[2px] active:translate-x-[2px] active:shadow-none hover:bg-gray-50 dark:hover:bg-gray-800'
            }`}
          >
            <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"><path d="m9 18 6-6-6-6"/></svg>
          </button>

        </div>


        {/* ========================================= */}
        {/* 3 & 4. SWIPEABLE SUMMARY CAROUSEL         */}
        {/* ========================================= */}
        <div className="relative w-full z-10 mt-4 md:mt-4">
          
                              {/* Scrollable Snap Container (Using gap instead of space-x to fix desktop grid) */}
          <div className="flex items-start lg:grid lg:grid-cols-2 overflow-x-auto lg:overflow-visible snap-x snap-mandatory scrollbar-hide gap-4 lg:gap-8 pb-6 lg:pb-0 w-[calc(100%+2rem)] -mx-4 px-4 sm:w-full sm:mx-0 sm:px-0">

            {/* CARD 1: BUDGET SUMMARY */}
            <div className="snap-center shrink-0 w-[88vw] lg:w-full h-auto flex flex-col">
              <div className="bg-white dark:bg-gray-900 rounded-2xl border-4 border-black shadow-[8px_8px_0px_0px_rgba(0,0,0,1)] overflow-hidden w-full transition-colors flex-1">
                <div className="p-4 border-b-4 border-black bg-gray-50/30 dark:bg-gray-800/30"><h3 className="text-xs font-black text-gray-900 dark:text-gray-100 uppercase tracking-[0.25em] text-center">BUDGET SUMMARY</h3></div>
                
                <table className="w-full text-left">
                  <thead><tr className="text-[10px] font-black text-gray-400 dark:text-gray-500 uppercase border-b border-gray-100 dark:border-gray-800"><th className="p-3 pl-6">Category</th><th className="p-3 pr-6 text-right">Amount</th></tr></thead>
                  <tbody className="divide-y divide-gray-100 dark:divide-gray-800">
                    {categorySummary
                      .filter((item) => item.total >= 0.01)
                      .map((item) => (
                        <tr 
                        key={item.category} 
                        onClick={() => {
                          setExpandedBreakdownIds(new Set());
                          setSummaryBreakdownModal(item);
                        }}
                        className="cursor-pointer hover:bg-indigo-50/50 dark:hover:bg-indigo-900/20 transition-colors group"
                      >

                        <td className="p-3 pl-6 font-bold text-gray-700 dark:text-gray-300 group-hover:text-indigo-600 dark:group-hover:text-indigo-400 text-sm transition-colors">
                          {item.category}
                        </td>
                        <td className="p-3 pr-6 text-right font-black text-gray-900 dark:text-gray-100 group-hover:text-indigo-600 dark:group-hover:text-indigo-400 text-sm transition-colors">
                          {formatCurrency(item.total)}
                        </td>
                      </tr>
                    ))}
                    
                    {periodStashTotal > 0 && (
                      <tr 
                      onClick={() => {
                        const stashBreakdown = wallets.filter(w => !excludedWalletIds.has(`${w.id}-${activePeriodIndex}`)).map(w => {

                            const periodCount = currentPeriods.length || 2;
                            const targetAmount = Math.max(w.amount, getStashAggregates(w).funded);
                            const amt = (!w.timing || w.timing === 'split') ? (targetAmount / periodCount) : (parseInt(w.timing, 10) === activePeriodIndex ? targetAmount : 0);
                            return amt > 0 ? { id: w.id, name: w.name, amount: amt, type: 'Stash Target' } : null;
                          }).filter(Boolean) as any[];

                          setSummaryBreakdownModal({ category: 'Stash', total: periodStashTotal, breakdown: stashBreakdown });
                          setExpandedBreakdownIds(new Set());
                        }}
                        className="cursor-pointer hover:bg-indigo-50/50 dark:hover:bg-indigo-900/20 transition-colors group"
                      >
                        <td className="p-3 pl-6 font-bold text-gray-700 dark:text-gray-300 group-hover:text-indigo-600 dark:group-hover:text-indigo-400 text-sm transition-colors">
                          Stash
                        </td>
                        <td className="p-3 pr-6 text-right font-black text-gray-900 dark:text-gray-100 group-hover:text-indigo-600 dark:group-hover:text-indigo-400 text-sm transition-colors">
                          {formatCurrency(periodStashTotal)}
                        </td>
                      </tr>
                    )}
                    {plannedExpenseTotal > 0 && (
                      <tr
                        onClick={() => {
                          const plannedBreakdown = activePlannedExpenses
                            .filter(item => !(item.recordedTransactionId && (transactions || []).some((tx: any) => tx.id === item.recordedTransactionId)))
                            .map(item => ({
                              id: item.id,
                              name: item.name,
                              amount: Number(item.amount) || 0,
                              type: 'Planned Expense'
                            }));
                          setExpandedBreakdownIds(new Set());
                          setSummaryBreakdownModal({ category: 'Planned Expenses', total: plannedExpenseTotal, breakdown: plannedBreakdown });
                        }}
                        className="cursor-pointer hover:bg-indigo-50/50 dark:hover:bg-indigo-900/20 transition-colors group"
                      >
                        <td className="p-3 pl-6 font-bold text-gray-700 dark:text-gray-300 group-hover:text-indigo-600 dark:group-hover:text-indigo-400 text-sm transition-colors">Planned Expenses</td>
                        <td className="p-3 pr-6 text-right font-black text-gray-900 dark:text-gray-100 group-hover:text-indigo-600 dark:group-hover:text-indigo-400 text-sm transition-colors">{formatCurrency(plannedExpenseTotal)}</td>
                      </tr>
                    )}
                  </tbody>
                  <tfoot>
                    <tr className="bg-indigo-50/30 dark:bg-indigo-900/20 border-t-2 border-black">
                      <td className="p-3 pl-6 align-top text-xs font-black text-indigo-600 dark:text-indigo-400 uppercase">
                        Grand Total
                      </td>
                      <td className="p-3 pr-6 text-right">
                        <span className="text-lg font-black text-indigo-600 dark:text-indigo-400 block leading-tight">
                          {formatCurrency(budgetSummaryTotal)}
                        </span>
                        {categorySummary.some(c => c.category === 'Budee In' && c.total > 0) && (
                          <span className="text-[10px] font-bold text-gray-400 dark:text-gray-500 block mt-0.5">
                            Excluding {formatCurrency(categorySummary.find(c => c.category === 'Budee In')?.total || 0)} for Budee In
                          </span>
                        )}
                      </td>
                    </tr>
                  </tfoot>


                </table>

              </div>
            </div>

            {/* CARD 2: MONTH SUMMARY */}
            <div className="snap-center shrink-0 w-[88vw] lg:w-full h-auto flex flex-col">
              <div className="bg-white dark:bg-gray-900 rounded-2xl border-4 border-black shadow-[8px_8px_0px_0px_rgba(0,0,0,1)] overflow-hidden w-full transition-colors flex-1">
                <div className="p-4 border-b-4 border-black bg-gray-50/30 dark:bg-gray-800/30"><h3 className="text-xs font-black text-gray-900 dark:text-gray-100 uppercase tracking-[0.25em] text-center">
  {currentPeriods[activePeriodIndex - 1]?.label 
    ? `${currentPeriods[activePeriodIndex - 1].label.toUpperCase()} SUMMARY` 
    : `PAYCHECK ${activePeriodIndex} SUMMARY`}
</h3></div>
                
                <table className="w-full text-left">
                  
                  <tbody className="divide-y divide-gray-100 dark:divide-gray-800">
                                        {/* 🟢 HIDES PROJECTED INCOME ONCE ACTUALS ARE LOGGED */}
                                        {!(allIncomeTxs.length > 0 || actualSalaryByPeriod[activePeriodIndex]) && (
                      <tr>
                        <td className="p-3 pl-6 font-bold text-gray-700 dark:text-gray-300 text-sm">Projected Income</td>
                        <td className="p-3 pr-6 text-right">
                          <div className="flex items-center justify-end">
                            {!isProjectedFocused ? (
                              <span 
                                className={`text-sm font-black text-gray-900 dark:text-gray-100 ${!isReadOnly ? 'cursor-pointer hover:text-indigo-600 dark:hover:text-indigo-400' : ''} transition-colors`}
                                onClick={() => !isReadOnly && setIsProjectedFocused(true)}
                              >
                                {formatCurrency(parseFloat(projectedSalaryByPeriod[activePeriodIndex] || '0'))}
                              </span>
                            ) : (
                              <div className="flex items-center justify-end space-x-1">
                                <span className="text-gray-400 dark:text-gray-500 font-bold text-sm">₱</span>
                                <input 
                                  autoFocus
                                  type="number" 
                                  min="0"
                                  step="0.01"
                                  value={projectedSalaryByPeriod[activePeriodIndex] || ''} 
                                  onChange={(e) => setProjectedSalaryByPeriod(prev => ({ ...prev, [activePeriodIndex]: e.target.value }))} 
                                  onFocus={() => { isFocusedRef.current = true; }}
                                  onBlur={() => { isFocusedRef.current = false; setIsProjectedFocused(false); }}
                                  disabled={isReadOnly}
                                  className="bg-transparent border-none text-sm font-black text-gray-900 dark:text-gray-100 w-28 text-right outline-none focus:bg-indigo-50 dark:focus:bg-indigo-900/30 rounded px-1 disabled:opacity-60 disabled:cursor-not-allowed"
                                />
                              </div>
                            )}
                          </div>
                        </td>
                      </tr>
                    )}

                    <tr>
                      <td className="p-3 pl-6 font-bold text-gray-700 dark:text-gray-300 text-sm">Actual Income</td>
                      <td className="p-3 pr-6 text-right">
                        <div className="flex items-center justify-end space-x-2">
                          {!isActualFocused ? (
                            <span 
                              className={`text-sm font-black ${
                                allIncomeTxs.length > 0 || actualSalaryByPeriod[activePeriodIndex] 
                                  ? 'text-gray-900 dark:text-gray-100' 
                                  : 'text-gray-400 dark:text-gray-500 italic'
                              } ${!isReadOnly && allIncomeTxs.length === 0 ? 'cursor-pointer hover:text-indigo-600 dark:hover:text-indigo-400' : ''} transition-colors`}
                              onClick={() => {
                                if (!isReadOnly && allIncomeTxs.length === 0) setIsActualFocused(true);
                              }}
                              title={allIncomeTxs.length > 0 ? "Locked to recorded transactions" : ""}
                            >
                              {allIncomeTxs.length > 0 
                                ? formatCurrency(allIncomeTxs.reduce((sum, tx) => sum + Math.abs(parseFloat(tx.amount as any) || 0), 0))
                                : (actualSalaryByPeriod[activePeriodIndex] ? formatCurrency(parseFloat(actualSalaryByPeriod[activePeriodIndex])) : 'Click to add...')
                              }
                            </span>
                          ) : (
                            <div className="flex items-center justify-end space-x-1">
                              <span className="text-gray-400 dark:text-gray-500 font-bold text-sm">₱</span>
                              <input 
                                autoFocus
                                type="number" 
                                min="0"
                                step="0.01"
                                value={actualSalaryByPeriod[activePeriodIndex] || ''} 
                                onChange={(e) => setActualSalaryByPeriod(prev => ({ ...prev, [activePeriodIndex]: e.target.value }))} 
                                onFocus={() => { isFocusedRef.current = true; }}
                                onBlur={() => { isFocusedRef.current = false; setIsActualFocused(false); }}
                                disabled={isReadOnly}
                                placeholder="Enter actual"
                                className="bg-transparent border-none text-sm font-black text-gray-900 dark:text-gray-100 w-28 text-right outline-none focus:bg-indigo-50 dark:focus:bg-indigo-900/30 rounded px-1 placeholder:text-gray-300 dark:placeholder:text-gray-600 disabled:opacity-60 disabled:cursor-not-allowed"
                              />
                            </div>
                          )}
                          
                          {!isReadOnly && (
                            allIncomeTxs.length > 0 ? (
                              <button onClick={() => setShowIncomeRecordsModal(true)} className="p-1.5 bg-blue-50 dark:bg-blue-900/20 text-blue-600 dark:text-blue-400 rounded-lg border border-black shadow-[1px_1px_0px_0px_rgba(0,0,0,1)] hover:shadow-none hover:translate-x-[0.5px] hover:translate-y-[0.5px] transition-all" title="View Income Records">
                                <List className="w-4 h-4" />
                              </button>
                            ) : (
                              <button onClick={() => {
                                  const debitAccounts = accounts.filter(a => a.type === 'Debit');
                                  const yyyy = selectedYear;
                                  const mm = String(MONTHS.indexOf(selectedMonth) + 1).padStart(2, '0');
                                  const dd = activePeriodIndex === 1 ? '01' : '16';
                                  
                                  setSalaryFormData({
                                    name: 'Income',
                                    amount: actualSalaryByPeriod[activePeriodIndex] || projectedSalaryByPeriod[activePeriodIndex] || '',
                                    date: `${yyyy}-${mm}-${dd}`, 
                                    accountId: debitAccounts[0]?.id || ''
                                  });
                                  setShowSalaryModal(true);
                                }}
                                className="p-1.5 bg-green-50 dark:bg-green-900/20 text-green-600 dark:text-green-400 rounded-lg border border-black shadow-[1px_1px_0px_0px_rgba(0,0,0,1)] hover:shadow-none hover:translate-x-[0.5px] hover:translate-y-[0.5px] transition-all" title="Record as Cash In transaction">
                                <WalletIcon className="w-4 h-4" />
                              </button>
                            )
                          )}
                        </div>
                      </td>
                    </tr>
                    {totalOtherIncome > 0 && (
                      <>
                        <tr>
                          <td className="p-3 pl-6 font-bold text-gray-700 dark:text-gray-300 text-sm">Other Income</td>
                          <td className="p-3 pr-6 text-right">
                            <span className="text-sm font-black text-gray-900 dark:text-gray-100">{formatCurrency(totalOtherIncome)}</span>
                          </td>
                        </tr>
                        <tr className="bg-green-50/30 dark:bg-green-900/10">
                          <td className="p-3 pl-6 font-bold text-green-700 dark:text-green-400 text-sm">Net Income</td>
                          <td className="p-3 pr-6 text-right font-black text-green-700 dark:text-green-400 text-sm">{formatCurrency(netIncome)}</td>
                        </tr>
                      </>
                    )}
                    <tr>
                      <td className="p-3 pl-6 font-bold text-gray-700 dark:text-gray-300 text-sm">Total Spend</td>
                      <td className="p-3 pr-6 text-right font-black text-gray-900 dark:text-gray-100 text-sm">{formatCurrency(totalSpend)}</td>
                    </tr>

                                        {/* 🟢 3-WAY PROGRESS BARS (Only visible when actual income is recorded) */}
                                        {(allIncomeTxs.length > 0 || actualSalaryByPeriod[activePeriodIndex]) && netIncome > 0 && (
                      <tr>
                        <td colSpan={2} className="p-4 pt-6 pb-2 border-t-2 border-dashed border-gray-200 dark:border-gray-800">
                          <div className="space-y-4">

                            
                                                        {/* BAR 1: USAGE (Debit vs Actual Income) */}
                                                        <div>
                              <div className="flex justify-between items-end mb-1.5">
                                <span className="text-[9px] font-black uppercase tracking-widest text-gray-500">Usage (Debit vs Income)</span>
                                <span className={`text-[9px] font-black uppercase tracking-widest ${usagePercent > 100 ? 'text-red-600' : 'text-gray-900 dark:text-gray-100'}`}>
                                  {usagePercent.toFixed(0)}%
                                </span>
                              </div>
                              <div className="h-3.5 w-full bg-gray-100 dark:bg-gray-800 border-2 border-black rounded-full overflow-hidden shadow-[inset_1px_1px_0px_0px_rgba(0,0,0,0.1)]">
                                <div className={`h-full border-r-2 border-black transition-all duration-500 ${usagePercent > 100 ? 'bg-red-500' : 'bg-emerald-400'}`} style={{ width: `${Math.min(100, usagePercent)}%` }} />
                              </div>
                              <div className="mt-1 flex justify-end">
                                <span className="text-[10px] font-black text-gray-900 dark:text-gray-100">
                                  {formatCurrency(actualDebitSpend)} <span className="text-gray-400">/ {formatCurrency(netIncome)}</span>
                                </span>
                              </div>
                            </div>

                            {/* BAR 2: DEBIT (Actual vs Budget) */}
                            <div>
                              <div className="flex justify-between items-end mb-1.5">
                                <span className="text-[9px] font-black uppercase tracking-widest text-gray-500">Debit (Actual vs Budget)</span>
                                <span className={`text-[9px] font-black uppercase tracking-widest ${debitPercent > 100 ? 'text-red-600' : 'text-gray-900 dark:text-gray-100'}`}>
                                  {debitPercent.toFixed(0)}%
                                </span>
                              </div>
                              <div className="h-3.5 w-full bg-gray-100 dark:bg-gray-800 border-2 border-black rounded-full overflow-hidden shadow-[inset_1px_1px_0px_0px_rgba(0,0,0,0.1)]">
                                <div className={`h-full border-r-2 border-black transition-all duration-500 ${debitPercent > 100 ? 'bg-red-500' : 'bg-blue-400'}`} style={{ width: `${Math.min(100, debitPercent)}%` }} />
                              </div>
                              <div className="mt-1 flex justify-end">
                                <span className="text-[10px] font-black text-gray-900 dark:text-gray-100">
                                  {formatCurrency(actualDebitSpend)} <span className="text-gray-400">/ {budgetedDebitSpend > 0 ? formatCurrency(budgetedDebitSpend) : '∞'}</span>
                                </span>
                              </div>
                            </div>

                            {/* BAR 3: CREDIT (Actual vs Budget) */}
                            <div>
                              <div className="flex justify-between items-end mb-1.5">
                                <span className="text-[9px] font-black uppercase tracking-widest text-gray-500">Credit (Actual vs Budget)</span>
                                <span className={`text-[9px] font-black uppercase tracking-widest ${creditPercent > 100 ? 'text-red-600' : 'text-gray-900 dark:text-gray-100'}`}>
                                  {creditPercent.toFixed(0)}%
                                </span>
                              </div>
                              <div className="h-3.5 w-full bg-gray-100 dark:bg-gray-800 border-2 border-black rounded-full overflow-hidden shadow-[inset_1px_1px_0px_0px_rgba(0,0,0,0.1)]">
                                <div className={`h-full border-r-2 border-black transition-all duration-500 ${creditPercent > 100 ? 'bg-red-500' : 'bg-purple-400'}`} style={{ width: `${Math.min(100, creditPercent)}%` }} />
                              </div>
                              <div className="mt-1 flex justify-end">
                                <span className="text-[10px] font-black text-gray-900 dark:text-gray-100">
                                  {formatCurrency(actualCreditSpend)} <span className="text-gray-400">/ {budgetedCreditSpend > 0 ? formatCurrency(budgetedCreditSpend) : '∞'}</span>
                                </span>
                              </div>
                            </div>

                          </div>
                        </td>
                      </tr>
                    )}


                  </tbody>
                  <tfoot>
                                        {/* REMAINING ROW */}
                                        <tr>
                      <td className="p-3 pl-6 font-bold text-gray-700 dark:text-gray-300 text-sm">Remaining</td>
                      <td className="p-3 pr-6 text-right">
                        <div className="flex flex-col items-end">
                          <span className={`text-sm font-black ${remaining < 0 ? 'text-red-600 dark:text-red-400' : 'text-gray-900 dark:text-gray-100'}`}>
                            {formatCurrency(remaining)}
                          </span>
                          {/* 🟢 ONLY SHOWS IN LIVE TRACKING MODE */}
                          {hasActualIncome && (
                            <span className="text-[9px] font-bold text-gray-400 tracking-wider uppercase mt-0.5">
                              As of {new Date().toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}
                            </span>
                          )}
                        </div>
                      </td>
                    </tr>

                  </tfoot>
                </table>

              </div>
            </div>

          </div>
          
          {/* Subtle Mobile Swipe Hint */}
          <div className="flex justify-center w-full -mt-2 mb-6 lg:hidden opacity-40">
            <span className="text-[9px] font-black uppercase tracking-[0.2em] flex items-center gap-2">
              <svg xmlns="http://www.w3.org/2000/svg" width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"><path d="m15 18-6-6 6-6"/></svg>
              Swipe to compare
              <svg xmlns="http://www.w3.org/2000/svg" width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"><path d="m9 18 6-6-6-6"/></svg>
            </span>
          </div>

        </div>

    
              {/* ========================================================= */}
          {/* ⚡ INCOME SLICER WORKSPACE PANEL                          */}
          {/* ========================================================= */}
          {(userProfile?.settings?.useIncomeSlicer !== false) && (availableIncomes || []).length > 0 && (
            <div className="mt-0 bg-[#F4F3EF] dark:bg-gray-900 border-[3px] md:border-4 border-black p-4 md:p-6 rounded-2xl shadow-[4px_4px_0px_0px_rgba(0,0,0,1)] transition-colors">
              
              {/* Header Section - 🟢 COMPACT & CLICKABLE */}
              <div 
                className="flex items-center justify-between border-b-2 md:border-b-4 border-black pb-3 mb-3 md:pb-4 md:mb-4 cursor-pointer hover:bg-black/5 dark:hover:bg-white/5 rounded-xl transition-colors -mx-2 px-2"
                onClick={() => setIsSlicerExpanded(!isSlicerExpanded)}
              >
                <div className="flex-1 min-w-0 pr-2 md:pr-4">
                  
                  {/* Title & Badge Row */}
                  <div className="flex items-center gap-2 md:gap-3">
                    <span className="bg-amber-300 text-black border-2 border-black px-1.5 py-0.5 md:px-2.5 md:py-1 rounded-md text-[8px] md:text-[10px] font-black uppercase tracking-wider shadow-[1px_1px_0px_0px_rgba(0,0,0,1)] shrink-0">
                      Slicer
                    </span>
                    <h2 className="text-sm md:text-xl font-black text-gray-900 dark:text-gray-100 uppercase tracking-tight truncate">
                      Distribute Income
                    </h2>
                    <ChevronDown className={`w-4 h-4 md:w-6 md:h-6 text-gray-900 dark:text-gray-100 transition-transform duration-300 shrink-0 ${isSlicerExpanded ? 'rotate-180' : ''}`} />
                  </div>
                  
                  {/* Desktop Description (Hidden on Mobile) */}
                  <p className="hidden md:block text-xs text-gray-500 dark:text-gray-400 font-medium mt-1">
                    Select which recorded income transactions to slice and allocate to your budgets.
                  </p>
                  
                  {/* 📱 MOBILE INLINE STATS (Replaces the chunky boxed cards!) */}
                  <div className="flex md:hidden items-center gap-3 mt-1.5 text-[10px] font-black uppercase tracking-wider">
                    <span className="text-gray-500 dark:text-gray-400">
                      Pool: <span className="text-emerald-600">₱{totalTrayPool.toLocaleString()}</span>
                    </span>
                    <span className="text-gray-500 dark:text-gray-400">
                      Left: <span className={remainingToAllocate === 0 ? 'text-blue-500' : 'text-red-500'}>₱{remainingToAllocate.toLocaleString()}</span>
                    </span>
                  </div>
                </div>

                {/* 💻 DESKTOP QUICK STATS (Hidden on Mobile) */}
                <div className="hidden md:flex items-center space-x-3 shrink-0">
                  <div className="bg-white dark:bg-gray-800 border-2 border-black px-3 py-1.5 rounded-xl shadow-[2px_2px_0px_0px_rgba(0,0,0,1)]">
                    <p className="text-[9px] uppercase font-black tracking-wider text-gray-400">Selected Pool</p>
                    <p className="text-sm font-black text-emerald-600">₱{totalTrayPool.toLocaleString()}</p>
                  </div>
                  <div className="bg-white dark:bg-gray-800 border-2 border-black px-3 py-1.5 rounded-xl shadow-[2px_2px_0px_0px_rgba(0,0,0,1)]">
                    <p className="text-[9px] uppercase font-black tracking-wider text-gray-400">Remaining</p>
                    <p className={`text-sm font-black ${remainingToAllocate === 0 ? 'text-blue-500' : 'text-red-500'}`}>
                      ₱{remainingToAllocate.toLocaleString()}
                    </p>
                  </div>
                </div>
              </div>

              {/* 🟢 THE EXPANDABLE CONTENT */}

              {isSlicerExpanded && (
                <div className="animate-in slide-in-from-top-4 fade-in duration-300 pt-2">
                  {/* STEP 1: Select Income Transactions to Load Into Tray */}
                  <div className="mb-6">
                    <h3 className="text-xs font-black uppercase tracking-wider text-gray-400 mb-3">
                      1. Select Income to Slice
                    </h3>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                      {availableIncomes.map((tx) => {
                        const isSelected = trayTxIds.includes(tx.id);
                        const account = accounts.find(a => a.id === tx.payment_method_id);
                        const accountName = account ? `${account.bank} (${account.classification})` : 'Unknown Account';
                        
                        return (
                          <button
                            key={tx.id}
                            type="button"
                            onClick={() => toggleTrayTransaction(tx.id)}
                            className={`w-full text-left p-4 border-2 border-black rounded-xl flex items-center justify-between transition-all transform active:scale-[0.98] ${
                              isSelected
                                ? 'bg-emerald-100 dark:bg-emerald-950/40 shadow-[2px_2px_0px_0px_rgba(0,0,0,1)]'
                                : 'bg-white dark:bg-gray-800 hover:bg-gray-50 shadow-[1px_1px_0px_0px_rgba(0,0,0,1)] hover:shadow-[2px_2px_0px_0px_rgba(0,0,0,1)]'
                            }`}
                          >
                            <div>
                              <p className="font-black text-sm text-gray-900 dark:text-gray-100">{tx.notes || 'Income Record'}</p>
                              <p className="text-[10px] font-bold uppercase text-gray-400 mt-0.5">Origin: {accountName}</p>
                            </div>
                            <div className="flex items-center space-x-3">
                              <span className="font-black text-emerald-600">₱{Math.abs(tx.amount).toLocaleString()}</span>
                              <div className={`w-6 h-6 border-2 border-black rounded-md flex items-center justify-center ${isSelected ? 'bg-emerald-500' : 'bg-white'}`}>
                                {isSelected && <Check className="w-4 h-4 text-white stroke-[4]" />}
                              </div>
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* STEP 2: Allocate to Setup Items */}
                  {trayTxIds.length > 0 && (
                    <div className="space-y-4 border-t-2 border-dashed border-gray-400 pt-6">
                      <h3 className="text-xs font-black uppercase tracking-wider text-gray-400">
                        2. Distribute to Budget Items
                      </h3>
                      
                      <div className="overflow-x-auto border-2 border-black rounded-xl bg-white dark:bg-gray-800 shadow-[2px_2px_0px_0px_rgba(0,0,0,1)]">
                        <table className="w-full text-left border-collapse">
                          <thead>
                            <tr className="bg-gray-100 dark:bg-gray-700 border-b-2 border-black text-xs font-black uppercase text-gray-600 dark:text-gray-300">
                              <th className="p-3">Budget Line Item</th>
                              <th className="p-3">Target Amount</th>
                              <th className="p-3">Allocate Amount</th>
                              <th className="p-3">Destination Account</th>
                              <th className="p-3">Transfer Type</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-gray-200 dark:divide-gray-700 text-sm font-medium">
                            {flattenedBudgetItems.map((item) => {
                              const currentAlloc = allocations.find(a => a.budgetItemId === item.id) || { amount: 0, targetAccountId: '' };
                              
                              // Determine if we need an actual bank transfer
                              const activeIncomesInTray = transactions.filter(t => trayTxIds.includes(t.id));
                              const matchesAllSources = activeIncomesInTray.every(t => t.payment_method_id === currentAlloc.targetAccountId);
                              const isLocal = activeIncomesInTray.length > 0 && matchesAllSources;

                              return (
                                <tr key={item.id} className="hover:bg-gray-50 dark:hover:bg-gray-750 transition-colors">
                                  {/* Item Name */}
                                  <td className="p-3 font-black text-gray-900 dark:text-gray-100">
                                    {item.name}
                                  </td>

                                  {/* Target/Goal */}
                                  <td className="p-3 text-gray-500">
                                    ₱{(item.amount || 0).toLocaleString()}
                                  </td>

                                  {/* Allocation Input */}
                                  <td className="p-3">
                                    <div className="relative max-w-[140px]">
                                      <span className="absolute left-3 top-1/2 -translate-y-1/2 font-black text-gray-400 text-xs">₱</span>
                                      <input
                                        type="number"
                                        value={currentAlloc.amount || ''}
                                        onChange={(e) => updateAllocation(item.id, item.name, { amount: Number(e.target.value) })}
                                        placeholder="0"
                                        className="w-full pl-6 pr-2 py-1.5 border-2 border-black rounded-lg text-sm font-black focus:outline-none focus:ring-2 focus:ring-emerald-400 bg-white dark:bg-gray-900"
                                      />
                                    </div>
                                  </td>

                                  {/* Destination Account Selection */}
                                  <td className="p-3">
                                    <select 
                                      value={currentAlloc.targetAccountId || ""} 
                                      onChange={(e) => updateAllocation(item.id, item.name, { targetAccountId: e.target.value })}
                                      className="w-full bg-white dark:bg-gray-900 border-2 border-black rounded-lg text-sm font-black px-2 py-1.5 focus:outline-none focus:ring-2 focus:ring-emerald-400"
                                    >
                                      <option value="" disabled>Select Account</option>
                                      {accounts
                                        .filter(a => a.type !== 'Credit')
                                        .map(acc => (
                                          <option key={acc.id} value={acc.id}>
                                            {acc.bank} ({acc.classification})
                                          </option>
                                      ))}
                                    </select>
                                  </td>

                                  {/* Local vs Transfer Indicator */}
                                  <td className="p-3">
                                    {currentAlloc.amount > 0 ? (
                                      isLocal ? (
                                        <span className="bg-blue-100 text-blue-800 border border-blue-300 text-[10px] px-2 py-0.5 rounded font-black uppercase">
                                          ⚡ Local (No Swap)
                                        </span>
                                      ) : (
                                        <span className="bg-amber-100 text-amber-800 border border-amber-300 text-[10px] px-2 py-0.5 rounded font-black uppercase">
                                          💸 Auto Transfer
                                        </span>
                                      )
                                    ) : (
                                      <span className="text-gray-300 text-xs">—</span>
                                    )}
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>

                                            {/* STEP 3: Real-World Transfer Reference */}
                                            {allocationsByAccount.length > 0 && (
                        <div className="pt-6 mt-6 border-t-2 border-dashed border-gray-400">
                          <h3 className="text-xs font-black uppercase tracking-wider text-gray-400 mb-4">
                            3. So, how much to transfer actually?
                          </h3>
                          
                          <div className="flex flex-col md:flex-row items-center gap-8 bg-white dark:bg-gray-800 p-6 rounded-2xl border-4 border-black shadow-[4px_4px_0px_0px_rgba(0,0,0,1)]">
                            
                            {/* CSS Pie Chart */}
                            <div 
                              className="w-32 h-32 md:w-40 md:h-40 rounded-full border-4 border-black shadow-[4px_4px_0px_0px_rgba(0,0,0,1)] shrink-0"
                              style={{ 
                                background: `conic-gradient(${
                                  allocationsByAccount.map((item, index) => {
                                    const totalAllocated = allocationsByAccount.reduce((sum, i) => sum + i.amount, 0);
                                    const percentage = (item.amount / totalAllocated) * 100;
                                    
                                    // Calculate starting point based on previous slices
                                    const prevPercentage = allocationsByAccount
                                      .slice(0, index)
                                      .reduce((sum, i) => sum + ((i.amount / totalAllocated) * 100), 0);
                                      
                                    return `${PIE_COLORS[index % PIE_COLORS.length]} ${prevPercentage}% ${prevPercentage + percentage}%`;
                                  }).join(', ')
                                })`
                              }}
                            />

                            {/* Legend & Totals */}
                            <div className="w-full flex-1 space-y-3">
                              <p className="text-[10px] font-black text-gray-400 uppercase tracking-widest border-b-2 border-black/10 pb-2 mb-3">
                                Transfer Guide
                              </p>
                              {allocationsByAccount.map((item, idx) => (
                                <div key={item.accountId} className="flex items-center justify-between">
                                  <div className="flex items-center gap-3">
                                    <div 
                                      className="w-4 h-4 rounded-md border-2 border-black shadow-[1px_1px_0px_0px_rgba(0,0,0,1)]" 
                                      style={{ backgroundColor: PIE_COLORS[idx % PIE_COLORS.length] }} 
                                    />
                                    <span className="text-sm font-bold text-gray-900 dark:text-gray-100">{item.name}</span>
                                  </div>
                                  <span className="text-sm font-black text-gray-900 dark:text-gray-100">
                                    ₱{item.amount.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                                  </span>
                                </div>
                              ))}
                            </div>
                            
                          </div>
                        </div>
                      )}


                      {/* Action Button */}
                      <div className="flex justify-end pt-4">
                        <button
                          type="button"
                          onClick={handleSliceSubmit}
                          // Disable ONLY if tray is empty OR no valid allocation exists
                          disabled={
                            trayTxIds.length === 0 || 
                            !allocations.some(a => a.amount > 0 && a.targetAccountId)
                          }
                          className={`px-6 py-3 rounded-xl font-black uppercase tracking-wider text-xs border-2 border-black shadow-[3px_3px_0px_0px_rgba(0,0,0,1)] transition-all ${
                            // Apply active styling if there is a valid allocation
                            trayTxIds.length > 0 && allocations.some(a => a.amount > 0 && a.targetAccountId)
                              ? 'bg-emerald-400 text-black hover:bg-emerald-500 active:translate-x-[2px] active:translate-y-[2px] active:shadow-[1px_1px_0px_0px_rgba(0,0,0,1)]'
                              : 'bg-gray-200 dark:bg-gray-700 text-gray-400 cursor-not-allowed border-gray-300 dark:border-gray-600 shadow-none'
                          }`}
                        >
                          Execute Slice & Fund
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}


      <div className="grid grid-cols-1 lg:grid-cols-[minmax(260px,0.82fr)_minmax(0,1.18fr)] gap-6 items-stretch">
        <div className="min-w-0 min-h-0 space-y-6">
                  {/* ========================================= */}
      {/* 🟢 STASH HORIZONTAL CAROUSEL              */}
      {/* ========================================= */}
      {wallets.length > 0 && (
        <section className="rounded-2xl border-[3px] border-black bg-white/80 dark:bg-gray-900 p-4 shadow-[4px_4px_0px_0px_rgba(0,0,0,1)]">
        <div className="w-full relative group">
          
          {/* COMPACT DASHBOARD HEADER */}
          <div className="flex items-center justify-between pl-2 border-l-4 border-indigo-500 mb-2">
            <div className="pl-2">
              <h3 className="text-xs font-black text-gray-900 dark:text-gray-100 uppercase tracking-widest leading-none">
                Stash Targets
              </h3>
              <p className="text-[10px] text-gray-500 font-bold mt-1 uppercase tracking-wider flex items-center gap-2">
                {formatCurrency(periodStashTotal)} Expected
                
                {stashStatusMsg && (
                  <span className={`px-1.5 py-0.5 rounded shadow-[1px_1px_0px_0px_rgba(0,0,0,1)] text-[8px] font-black border-2 border-black ${stashStatusMsg.type === 'success' ? 'bg-green-100 text-green-700' : 'bg-red-100 text-red-700'}`}>
                    {stashStatusMsg.msg}
                  </span>
                )}
              </p>
            </div>
          </div>

                    {/* 🟢 HORIZONTAL SWIPE CAROUSEL (Center-staged for mobile) */}
                    <div 
            id="stash-carousel"
            className="flex max-h-[440px] flex-col overflow-y-auto overflow-x-hidden scrollbar-hide py-3 px-2 gap-4"
          >
            {[...wallets].sort((a, b) => {
              const aIncluded = !excludedWalletIds.has(`${a.id}-${activePeriodIndex}`);
              const bIncluded = !excludedWalletIds.has(`${b.id}-${activePeriodIndex}`);
              return aIncluded === bIncluded ? 0 : aIncluded ? -1 : 1;
            }).map((wallet) => {
              const linkedAccount = accounts.find(a => a.id === wallet.accountId);
              const { funded, isFunded, topUps } = getStashAggregates(wallet);
              
              // 🟢 Check the specific tab's inclusion status
              const isIncluded = !excludedWalletIds.has(`${wallet.id}-${activePeriodIndex}`);

              const isFlipped = flippedStashId === wallet.id;

              const periodCount = currentPeriods.length || 2;
              const allocatedAmount = (!wallet.timing || wallet.timing === 'split') 
                ? (wallet.amount / periodCount) 
                : (parseInt(wallet.timing, 10) === activePeriodIndex ? wallet.amount : 0);

                            // 🟢 1. Calculate what should be funded up to THIS tab
              const targetSoFar = (!wallet.timing || wallet.timing === 'split')
                ? (wallet.amount / periodCount) * activePeriodIndex
                : (parseInt(wallet.timing, 10) <= activePeriodIndex ? wallet.amount : 0);

              // 🟢 2. Calculate what was ACTUALLY funded during this tab's date range
              const activePeriod = currentPeriods[activePeriodIndex - 1];
              const periodStart = activePeriod?.startDate ? new Date(activePeriod.startDate) : new Date(selectedYear, MONTHS.indexOf(selectedMonth), 1);
              const periodEnd = activePeriod?.endDate ? new Date(activePeriod.endDate) : new Date(selectedYear, MONTHS.indexOf(selectedMonth) + 1, 0);
              
              periodStart.setHours(0, 0, 0, 0);
              periodEnd.setHours(23, 59, 59, 999);

              const tabFundedAmount = topUps.reduce((sum, tx) => {
                const isStampedForThisTab = tx.notes?.includes(`Stash Allocation: ${activePeriodIndex}`);
                const hasAnyStamp = tx.notes?.includes('Stash Allocation:');

                if (isStampedForThisTab) {
                  return sum + Math.abs(tx.amount);
                } 
                
                if (!hasAnyStamp) {
                  const txDate = new Date(tx.date);
                  if (txDate >= periodStart && txDate <= periodEnd) {
                    return sum + Math.abs(tx.amount);
                  }
                }
                
                return sum;
              }, 0);

              // 🟢 3. Compare the TAB funded amount against the TARGET so far
              const isOverFunded = tabFundedAmount > (allocatedAmount + 0.01) && allocatedAmount > 0;
              const isTabFunded = tabFundedAmount >= (allocatedAmount - 0.01) && allocatedAmount > 0; 

              return (
                <div key={wallet.id} className="relative w-full shrink-0">
                  
                  {/* AMBER MENU BUTTON */}
                  {!isReadOnly && (
                    <button 
                      onClick={() => setFlippedStashId(isFlipped ? null : wallet.id)}
                      className="absolute top-2 right-2 w-7 h-7 bg-amber-400 hover:bg-amber-500 text-black border-2 border-black rounded-full flex items-center justify-center shadow-[2px_2px_0px_0px_rgba(0,0,0,1)] active:shadow-none active:translate-x-[2px] active:translate-y-[2px] transition-all z-20"
                      title={isFlipped ? "Close options" : "Options"}
                    >
                      {isFlipped ? <X className="w-3.5 h-3.5 stroke-[3]" /> : <Menu className="w-3.5 h-3.5 stroke-[3]" />}
                    </button>
                  )}

                  {/* CARD BODY */}
                  <div 
                    className={`h-[110px] p-4 pr-12 rounded-[1.25rem] border-[3px] border-black flex flex-col justify-center transition-all ${
                      isIncluded && !isFlipped
                        ? 'bg-white dark:bg-gray-800 shadow-[4px_4px_0px_0px_rgba(0,0,0,1)]' 
                        : isFlipped
                        ? (isIncluded ? 'bg-[#E8F5E9] shadow-[4px_4px_0px_0px_rgba(0,0,0,1)]' : 'bg-[#FFEBEE] shadow-[4px_4px_0px_0px_rgba(0,0,0,1)]')
                        : 'bg-gray-100 dark:bg-gray-900 shadow-none grayscale-[0.5] opacity-75'
                    }`}
                  >
                    
                    {isFlipped ? (
                                            // 🔄 FLIPPED BACK VIEW (Toggle)
                                            <div 
                                            className="flex flex-col items-center justify-center h-full w-full cursor-pointer"
                                            onClick={() => handleWalletIncludeToggle(wallet.id, activePeriodIndex)}
                                          >
                    
                        <span className={`text-[11px] font-black uppercase tracking-widest mb-2 ${isIncluded ? 'text-[#2E7D32]' : 'text-[#C62828]'}`}>
                          {isIncluded ? 'Stash Included' : 'Stash Skipped'}
                        </span>
                        {/* 🟢 RESIZED TO 32x18 (Matches Timeline Cards) */}
                        <div className={`w-[32px] h-[18px] rounded-full border-2 border-black relative transition-colors ${isIncluded ? 'bg-indigo-600' : 'bg-gray-300 dark:bg-gray-600'}`}>
                          <span className={`absolute top-[1px] w-[12px] h-[12px] rounded-full border-2 border-black bg-white transition-transform ${isIncluded ? 'left-[15px]' : 'left-[1px]'}`} />
                        </div>
                      </div>
                    ) : (

                      // 💳 STANDARD FRONT VIEW
                      <div className="flex flex-col h-full justify-between">
                        {/* Top Row: Info */}
                        <div className="flex flex-col gap-0.5">
                          <span className="text-sm font-black text-gray-900 dark:text-gray-100 leading-tight line-clamp-1 pr-4" title={wallet.name}>
                            {wallet.name}
                          </span>
                          {linkedAccount && (
                            <span className="text-[9px] font-bold text-gray-400 truncate w-[180px]">
                              {linkedAccount.bank}
                            </span>
                          )}
                        </div>

                        {/* Bottom Row: Math & Button */}
                        <div className="flex items-end justify-between mt-auto pt-2 border-t-2 border-dashed border-gray-200 dark:border-gray-700">
                          <div className="flex flex-col">
                            <span className="text-[9px] font-black uppercase tracking-widest text-gray-400 mb-0.5">
                              Target
                            </span>
                            <span className={`text-base font-black leading-none ${isIncluded ? 'text-indigo-600 dark:text-indigo-400' : 'text-gray-500'}`}>
                              {formatCurrency(allocatedAmount)}
                            </span>
                          </div>

                          <div className="flex items-center gap-2">
                             {/* Status Badges */}
                             {isOverFunded ? (
                                <span className="text-[9px] font-black text-blue-700 px-1.5 py-0.5 bg-blue-100 border-2 border-black rounded uppercase shadow-[1px_1px_0px_0px_rgba(0,0,0,1)]">
                                  Over
                                </span>
                              ) : isTabFunded ? (
                                <span className="text-[9px] font-black text-green-700 px-1.5 py-0.5 bg-green-100 border-2 border-black rounded uppercase shadow-[1px_1px_0px_0px_rgba(0,0,0,1)]">
                                  Funded
                                </span>
                              ) : null}

                            <button onClick={() => setStashInfoModal({ wallet })} className="text-gray-400 hover:text-indigo-600 transition-colors bg-gray-50 dark:bg-gray-800 p-1.5 rounded-lg border-2 border-transparent hover:border-black shadow-none hover:shadow-[2px_2px_0px_0px_rgba(0,0,0,1)]">
                              <Info className="w-4 h-4" />
                            </button>

                            {!isReadOnly && (
                              <button 
                                onClick={() => handleOpenFundModal(wallet)} 
                                disabled={!isIncluded}
                                className={`w-8 h-8 rounded-lg border-2 border-black flex items-center justify-center transition-all ${isIncluded ? 'bg-indigo-600 text-white shadow-[2px_2px_0px_0px_rgba(0,0,0,1)] hover:shadow-none hover:translate-x-[1px] hover:translate-y-[1px]' : 'bg-gray-200 dark:bg-gray-700 text-gray-400 cursor-not-allowed shadow-none'}`}
                              >
                                <Plus className="w-4 h-4 stroke-[3]" />
                              </button>
                            )}
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
        </section>
      )}




        {/* PLANNED EXPENSES TRAY — independent from dated timeline commitments. */}
        <section className="rounded-2xl border-[3px] border-black bg-white/80 dark:bg-gray-900 p-4 shadow-[4px_4px_0px_0px_rgba(0,0,0,1)]">
          <div className="mb-3 flex items-center justify-between gap-2 border-l-4 border-amber-400 pl-3">
            <div>
              <h3 className="text-xs font-black uppercase tracking-widest text-gray-900 dark:text-gray-100">Planned Expenses</h3>
              <p className="mt-1 text-[10px] font-bold uppercase tracking-wide text-gray-500">
                {formatCurrency(activePlannedExpenses.filter(item => !(item.recordedTransactionId && (transactions || []).some((tx: any) => tx.id === item.recordedTransactionId))).reduce((sum, item) => sum + (Number(item.amount) || 0), 0))} outstanding
              </p>
            </div>
            <button type="button" onClick={() => { resetPlannedExpenseForm(); setShowPlannedExpenses(true); }} disabled={isReadOnly} className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border-2 border-black bg-amber-400 text-black shadow-[2px_2px_0px_0px_rgba(0,0,0,1)] disabled:opacity-40" aria-label="Add planned expense"><Plus className="h-4 w-4 stroke-[3]" /></button>
          </div>
          <div className="space-y-2">
            {activePlannedExpenses.length === 0 ? (
              <div className="rounded-xl border-2 border-dashed border-gray-300 px-3 py-5 text-center text-[11px] font-semibold text-gray-400">No planned expenses yet.</div>
            ) : activePlannedExpenses.map(item => {
              const isRecorded = !!item.recordedTransactionId && (transactions || []).some((tx: any) => tx.id === item.recordedTransactionId);
              return (
                <div key={item.id} className={`rounded-xl border-2 border-black p-3 transition-colors ${isRecorded ? 'bg-gray-100/80 dark:bg-gray-800/70 opacity-75' : 'bg-white dark:bg-gray-800'}`}>
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2"><p className="break-words text-xs font-black text-gray-900 dark:text-gray-100">{item.name}</p><span className={`rounded border border-black px-1.5 py-0.5 text-[8px] font-black uppercase ${isRecorded ? 'bg-green-100 text-green-800' : 'bg-amber-100 text-amber-800'}`}>{isRecorded ? 'Recorded' : 'Planned'}</span></div>
                      <p className="mt-1 text-[10px] font-bold text-gray-500">{formatCurrency(Number(item.amount) || 0)}{item.dueDate ? ` · Due ${new Date(`${item.dueDate}T00:00:00`).toLocaleDateString()}` : ' · No date set'}</p>
                    </div>
                    {!isReadOnly && <div className="flex shrink-0 gap-1"><button type="button" onClick={() => { editPlannedExpense(item); setShowPlannedExpenses(true); }} className="rounded-md border border-black p-1" title="Edit planned expense"><Pencil className="h-3 w-3" /></button><button type="button" onClick={() => deletePlannedExpense(item.id)} className="rounded-md border border-black p-1 text-red-600" title="Delete planned expense"><Trash2 className="h-3 w-3" /></button></div>}
                  </div>
                  {!isRecorded && !isReadOnly && <div className="mt-2 flex gap-2"><select value={plannedExpenseAccountId} onChange={e => setPlannedExpenseAccountId(e.target.value)} className="min-w-0 flex-1 rounded-lg border-2 border-black bg-white px-2 py-1.5 text-[10px] font-bold dark:bg-gray-900"><option value="">Payment account</option>{accounts.map(account => <option key={account.id} value={account.id}>{account.bank}</option>)}</select><button type="button" onClick={() => recordPlannedExpensePayment(item)} disabled={recordingPlannedExpenseId === item.id} className="shrink-0 rounded-lg border-2 border-black bg-emerald-400 px-2 py-1.5 text-[9px] font-black uppercase text-black disabled:opacity-50">{recordingPlannedExpenseId === item.id ? 'Saving…' : 'Record'}</button></div>}
                </div>
              );
            })}
          </div>
        </section>
        </div>

        {/* TIMELINE TRAY — constrained to the left column's grid-row height. */}
        <section className="min-w-0 min-h-0 overflow-hidden rounded-2xl border-[3px] border-black bg-white/80 dark:bg-gray-900 p-4 shadow-[4px_4px_0px_0px_rgba(0,0,0,1)] flex flex-col">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-l-4 border-indigo-500 pl-3">
            <h3 className="text-base sm:text-lg font-black uppercase tracking-wider text-gray-900 dark:text-gray-100">{timelinePage === 'upcoming' ? 'Upcoming Commitments' : 'Daily Ledger'}</h3>
            <div className="flex rounded-lg border-2 border-black bg-gray-100 p-0.5 dark:bg-gray-800">
              <button type="button" onClick={() => setTimelinePage('upcoming')} className={`rounded-md px-2.5 py-1.5 text-[9px] font-black uppercase tracking-wide ${timelinePage === 'upcoming' ? 'bg-indigo-600 text-white' : 'text-gray-500'}`}>Upcoming</button>
              <button type="button" onClick={() => setTimelinePage('ledger')} className={`rounded-md px-2.5 py-1.5 text-[9px] font-black uppercase tracking-wide ${timelinePage === 'ledger' ? 'bg-indigo-600 text-white' : 'text-gray-500'}`}>Daily Ledger</button>
            </div>
          </div>
          <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto pl-1 pr-1">
          {timelinePage === 'upcoming' && <div className="w-full space-y-8">
    {/* BLOCK 1: UPCOMING */}
    {timelineCommitments.length === 0 && (
      <div className="rounded-xl border-2 border-dashed border-gray-300 px-4 py-10 text-center text-xs font-semibold text-gray-400">No commitments for this paycheck yet.</div>
    )}
    {timelineCommitments.length > 0 && (
    <div className="space-y-3">
      <div className="flex flex-col gap-1 pl-12 ml-6 border-l-2 border-dashed border-gray-300 dark:border-gray-700 transition-all duration-300">
        {timelineCommitments.map(item => (
          <TimelineCard 
            key={item.id} 
            item={item} 
            isSettled={!!item.isPaid || !!item.isTargetMet}
            onPay={() => handleTimelinePay(item)}
            onInfo={(subId) => handleTimelineInfo(item, subId)}
            onDelete={() => {
    if (!item.rawItem?.isRollover) return;
    setSetupData(prev => ({
      ...prev,
      Fixed: (prev['Fixed'] || []).filter(i => i.id !== item.id)
    }));
  }}
  onToggle={() => {
    if (item.type === 'credit') {
      setExcludedCreditIds(prev => {
        const next = new Set(prev);
        const rawId = item.id.replace('credit-', '');
        const key = `${rawId}-${activePeriodIndex}`;
        if (next.has(key)) next.delete(key); else next.add(key);
        return next;
      });
    } else if (item.type === 'installment') {
                setExcludedInstallmentIds(prev => {
                  const next = new Set(prev);
                  if (next.has(item.id)) next.delete(item.id); else next.add(item.id);
                  return next;
                });
              } else if (item.categoryName) {
                handleSetupToggle(item.categoryName, item.id);
              }
            }}
             onTogglePartial={() => {
              if (item.type === 'credit') {
                setCreditOverrides(prev => {
                  const key = `${item.id.replace('credit-', '')}-${activePeriodIndex}`;
                  const next = { ...prev };
                  if (next[key] !== undefined) {
                    delete next[key]; 
                  } else {
                    next[key] = item.amount; 
                  }
                  return next;
                });
              }
            }}
            onUpdatePartialAmount={(newAmount) => {
              if (item.type === 'credit') {
                setCreditOverrides(prev => ({
                  ...prev,
                  [`${item.id.replace('credit-', '')}-${activePeriodIndex}`]: newAmount
                }));
              }
            }}
          />
        ))}
      </div>



    </div>
  )}


  {/* BLOCK 2: SETTLED & SPENT 
  {settledItems.length > 0 && (
    <div className="space-y-3 pt-6">
      <h3 className="text-xs font-black text-gray-400 uppercase tracking-widest pl-2">
        Settled & Spent
      </h3>
<div className="flex flex-col gap-1 pl-4 ml-6 border-l-2 border-solid border-gray-200 dark:border-gray-800">        {settledItems.map(item => (
          <TimelineCard 
            key={item.id} 
            item={item} 
            isSettled={true} 
            onPay={() => handleTimelinePay(item)}
            onInfo={(subId) => handleTimelineInfo(item, subId)}
            onToggle={() => {
              if (item.type === 'credit') {
                setExcludedCreditIds(prev => {
                  const next = new Set(prev);
                  
                  // 🟢 THE FIX: Strip 'credit-' so the status toggle actually clicks!
                  const rawId = item.id.replace('credit-', '');
                  const key = `${rawId}-${activePeriodIndex}`;
                  
                  if (next.has(key)) next.delete(key); else next.add(key);
                  return next;
                });
              } else if (item.type === 'installment') {

                setExcludedInstallmentIds(prev => {
                  const next = new Set(prev);
                  if (next.has(item.id)) next.delete(item.id); else next.add(item.id);
                  return next;
                });
              } else if (item.categoryName) {
                handleSetupToggle(item.categoryName, item.id);
              }
            }}
             // 🟢 NEW: Wire up the Partial Toggle
             onTogglePartial={() => {
              if (item.type === 'credit') {
                setCreditOverrides(prev => {
                  const key = `${item.id.replace('credit-', '')}-${activePeriodIndex}`;
                  const next = { ...prev };
                  if (next[key] !== undefined) {
                    delete next[key]; // Toggle OFF
                  } else {
                    next[key] = item.amount; // Toggle ON (Defaults to current full amount)
                  }
                  return next;
                });
              }
            }}
            // 🟢 NEW: Wire up the Amount Input
            onUpdatePartialAmount={(newAmount) => {
              if (item.type === 'credit') {
                setCreditOverrides(prev => ({
                  ...prev,
                  [`${item.id.replace('credit-', '')}-${activePeriodIndex}`]: newAmount
                }));
              }
            }}
          />
        ))}
      </div>
    </div>
  )}
    */}
</div>

          }
          {timelinePage === 'ledger' && <>
                        {/* 🟢 DAILY CASH FLOW LEDGER ACCORDIONS */}
      {dailyLedger.length === 0 && (
        <div className="rounded-xl border-2 border-dashed border-gray-300 px-4 py-10 text-center text-xs font-semibold text-gray-400">No cash flow entries for this paycheck yet.</div>
      )}
      {dailyLedger.length > 0 && (
        <div className="mt-2 space-y-4">
          
          <div className="flex flex-col gap-4 pl-4 border-l-2 border-solid border-gray-200 dark:border-gray-800">
            {/* 🟢 SLICE THE ARRAY IF COLLAPSED */}
            {dailyLedger.map((dayGroup) => {
              const bucketId = `day-${dayGroup.dateStr}`;
              const isExpanded = expandedLedgerIds.has(bucketId);


              return (
                <div key={bucketId} className="bg-white dark:bg-gray-800 rounded-xl border-2 border-black shadow-[4px_4px_0px_0px_rgba(0,0,0,1)] overflow-hidden transition-all">
                  
                  {/* HEADER (Click to expand) */}
                  <div 
                    onClick={() => {
                      setExpandedLedgerIds(prev => {
                        const next = new Set(prev);
                        if (next.has(bucketId)) next.delete(bucketId); else next.add(bucketId);
                        return next;
                      });
                    }}
                    className="p-3 md:p-4 cursor-pointer hover:bg-indigo-50/50 dark:hover:bg-indigo-900/10 transition-colors flex justify-between items-center"
                  >
                    <div className="flex-1 min-w-0 pr-4">
                      <div className="flex items-center gap-2">
                        <ChevronDown className={`w-4 h-4 shrink-0 text-gray-400 transition-transform duration-300 ${isExpanded ? 'rotate-180' : ''}`} />
                        <h4 className="text-sm md:text-base font-black text-indigo-700 dark:text-indigo-400 uppercase tracking-widest">
                          {dayGroup.dateStr}
                        </h4>
                      </div>
                    </div>
                    
                    <div className="text-right shrink-0 flex gap-3">
                      {dayGroup.totalIncome > 0 && (
                        <span className="text-sm md:text-base font-black text-green-600 dark:text-green-400">
                          +₱{dayGroup.totalIncome.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                        </span>
                      )}
                      {dayGroup.totalSpent > 0 && (
                        <span className="text-sm md:text-base font-black text-gray-900 dark:text-gray-100">
                          -₱{dayGroup.totalSpent.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                        </span>
                      )}
                    </div>
                  </div>

                                    {/* EXPANDED TRANSACTION LIST */}
                                    <div className={`transition-all duration-300 ease-in-out overflow-hidden ${isExpanded ? 'max-h-[1000px] opacity-100 border-t-2 border-dashed border-black/10' : 'max-h-0 opacity-0 border-t-0'}`}>
                    <div className="bg-gray-50 dark:bg-gray-900/50 p-3 md:p-4 space-y-3">
                      
                      {/* 🟢 EMPTY STATE FALLBACK */}
                      {dayGroup.txs.length === 0 ? (
                        <div className="py-4 text-center">
                          <span className="text-[10px] font-black uppercase tracking-widest text-gray-400 italic">
                            No transactions yet
                          </span>
                        </div>
                      ) : (
                        dayGroup.txs.map((tx: any) => {
                          const isIncome = tx.transaction_type === 'income' || tx.transaction_type === 'cash_in';
                          const amount = Math.abs(tx.amount);
                          const isCredit = tx.isCreditPurchase;
                          
                          // Prevent invisible vault stash logic from rendering in the UI
                          if (!isIncome && tx.amount > 0 && tx.notes === 'VAULT_STASH') return null;
                          
                          return (
                            <div key={tx.id} className="flex justify-between items-center group">
                              <div className="flex items-center gap-3 min-w-0 pr-4">
                                <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${isIncome ? 'bg-green-400' : isCredit ? 'bg-purple-400' : 'bg-red-400'} shadow-[1px_1px_0px_0px_rgba(0,0,0,0.5)]`}></span>
                                <div className="min-w-0 flex items-center gap-2">
                                  <p className={`text-xs font-bold truncate ${isCredit ? 'text-gray-500 dark:text-gray-400' : 'text-gray-700 dark:text-gray-300'}`}>{tx.name}</p>
                                  
                                  {isCredit && (
                                    <span className="shrink-0 text-[8px] font-black uppercase tracking-widest text-purple-600 bg-purple-100 border border-purple-300 px-1.5 py-0.5 rounded shadow-[1px_1px_0px_0px_rgba(0,0,0,1)]">
                                      Credit
                                    </span>
                                  )}
                                </div>
                              </div>
                              
                              <div className="flex items-center gap-2 shrink-0">
                                <span className={`text-xs font-black ${isIncome ? 'text-green-600 dark:text-green-400' : isCredit ? 'text-gray-400 dark:text-gray-500 line-through' : 'text-gray-900 dark:text-gray-100'}`}>
                                  {isIncome ? '+' : '-'}₱{amount.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                                </span>
                                
                                <button 
                                  onClick={(e) => {
                                    e.preventDefault();
                                    e.stopPropagation();
                                    setSelectedTx(tx);
                                  }}
                                  className="p-1 text-gray-400 hover:text-indigo-600 transition-colors"
                                  title="View Transaction Details"
                                >
                                  <ReceiptText className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            </div>
                          );
                        })
                      )}
                      
                    </div>
                  </div>


                  
                </div>
              );
            })}
          </div>
        </div>
      )}
          </>}
          </div>
        </section>
      </div>




{(() => {
          // 🟢 Bulletproof filter ensures we only map actual Credit accounts
          const creditCardAccounts = (accounts || []).filter(acc => 
            (acc.type === 'Credit' || acc.classification === 'Credit Card')
          );
          
          if (creditCardAccounts.length === 0) return null;
          const monthIndex = MONTHS.indexOf(selectedMonth);
          const currentYear = new Date().getFullYear();

          return creditCardAccounts.map(account => {
            try {
              // 🟢 Safe aggregator call: Falls back to empty array if undefined
              const cycleSummaries = typeof aggregateCreditCardPurchases === 'function' 
                ? aggregateCreditCardPurchases(account, transactions || [], installments || []) 
                : [];
                
              const relevantCycle = (cycleSummaries || []).find(cycle => {
                if (!cycle || !cycle.cycleStart || !cycle.cycleEnd) return false;
                const cycleMonth = cycle.cycleStart.getMonth();
                const cycleYear = cycle.cycleStart.getFullYear();
                return (cycleMonth === monthIndex && cycleYear === currentYear) || 
                       (cycle.cycleEnd.getMonth() === monthIndex && cycle.cycleEnd.getFullYear() === currentYear);
              });

              // 🟢 Safety check to ensure transactions exist before rendering the table
              if (!relevantCycle || !relevantCycle.transactions || relevantCycle.transactionCount === 0) return null;
              
              return (
                <div key={`cc-${account.id}`} className="bg-white dark:bg-gray-900 rounded-2xl border-4 border-black shadow-[8px_8px_0px_0px_rgba(0,0,0,1)] overflow-hidden w-full transition-colors">
                  <div className="px-8 py-5 border-b-4 border-black bg-gray-50/30 dark:bg-gray-800/30 flex justify-between items-center transition-colors">
                    <div>
                      <h3 className="text-xs font-black text-gray-900 dark:text-gray-100 uppercase tracking-[0.25em]">Credit Card Purchases</h3>
                      <p className="text-[10px] text-gray-500 font-medium mt-1">{account.bank} • {relevantCycle.cycleLabel}</p>
                    </div>
                    <span className="text-lg font-black text-purple-600">{formatCurrency(relevantCycle.totalAmount)}</span>
                  </div>
                  <div className="w-full overflow-x-auto">
                    <table className="w-full text-left">
                      <thead>
                        <tr className="text-[10px] font-black text-gray-400 dark:text-gray-500 uppercase border-b border-gray-50 dark:border-gray-800/50">
                          <th className="p-4 pl-10">Transaction</th>
                          <th className="p-4">Date</th>
                          <th className="p-4">Amount</th>
                          <th className="p-4 pr-10 text-right"></th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-gray-50 dark:divide-gray-800/50">
                        {(relevantCycle.transactions || []).map((tx) => {
                          try {
                            const safeAmount = Number(tx?.amount || 0).toFixed(2);
                            const safeDateStr = tx?.date ? String(tx.date).split('T')[0] : getTodayIso();
                            const displayDate = tx?.date ? new Date(tx.date).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : 'Unknown Date';
                            const safeName = tx?.name || 'Unnamed Transaction';

                            return (
                              <tr key={tx.id} className="bg-purple-50/20 dark:bg-purple-900/10">
                                <td className="p-4 pl-10"><span className="text-sm font-bold text-gray-900 dark:text-gray-100">{safeName}</span></td>
                                <td className="p-4"><span className="text-xs text-gray-500 font-medium">{displayDate}</span></td>
                                <td className="p-4 text-sm font-black">₱ {safeAmount}</td>
                                <td className="p-4 pr-10 text-right">
                                  <button
                                    onClick={() => {
                                      setTransactionFormData({ id: tx.id, name: safeName, date: safeDateStr, amount: safeAmount, accountId: tx.payment_method_id, paymentScheduleId: tx.payment_schedule_id || '', transactionType: 'cash_out' });
                                      setShowTransactionModal(true);
                                    }}
                                    className="text-[10px] font-black text-indigo-600 uppercase tracking-widest border-2 border-black bg-white px-3 py-1.5 rounded-xl shadow-[2px_2px_0px_0px_rgba(0,0,0,1)] hover:shadow-none hover:translate-x-[1px] hover:translate-y-[1px] transition-all"
                                  >
                                    Edit
                                  </button>
                                </td>
                              </tr>
                            );
                          } catch (e) {
                            return null;
                          }
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              );
            } catch (e) {
              console.warn("Skipping rendering for credit card table due to missing cycle data.");
              return null;
            }
          });
        })()}

      


      {showPayModal && (
        <Portal>
        <div className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-black/60 backdrop-blur-md animate-in fade-in">
          <div className="bg-white dark:bg-gray-900 rounded-2xl w-full max-w-sm p-6 border-4 border-black shadow-[4px_4px_0px_0px_rgba(0,0,0,1)] relative animate-in zoom-in-95">
          <button 
  type="button"
  onClick={() => setShowPayModal(null)}
  className="absolute top-4 right-4 z-20 flex items-center justify-center w-8 h-8 rounded-full border-2 border-black bg-white dark:bg-gray-800 text-gray-700 dark:text-gray-200 shadow-[2px_2px_0px_0px_rgba(0,0,0,1)] hover:shadow-none hover:translate-x-[1px] hover:translate-y-[1px] transition-all"
  aria-label="Close modal"
>
  <X className="w-4 h-4 text-black dark:text-white" />
</button>

           <h2 className="text-xl font-black text-gray-900 dark:text-gray-100 mb-1">Pay {showPayModal.biller.name}</h2>
                <p className="text-gray-500 dark:text-gray-400 text-xs mb-1">{payFormData.transactionId ? `Updating payment for ${showPayModal.schedule.month}` : `Recording payment for ${showPayModal.schedule.month}`}</p>
                {showPayModal.schedule.id && (
                    <p className="text-[9px] font-mono text-gray-400 dark:text-gray-500 mb-4 break-all">
                        Schedule ID: {showPayModal.schedule.id}
                    </p>
                )}
            <form onSubmit={handlePaySubmit} className="space-y-4">
              <div>
                <label className="block text-[9px] font-black text-gray-400 uppercase tracking-widest mb-1">Amount</label>
                <div className="relative">
                  <span className="absolute left-3 top-1/2 -translate-y-1/2 text-sm font-bold text-gray-400">₱</span>
                  <input required type="number" step="0.01" value={payFormData.amount} onChange={(e) => setPayFormData({...payFormData, amount: e.target.value})} className="w-full bg-gray-50 dark:bg-gray-800 border-2 border-black rounded-xl p-2.5 pl-7 outline-none text-base font-black focus:ring-2 focus:ring-indigo-500 transition-all dark:text-gray-100" />
                </div>
              </div>

              {/* 🟢 FRONTING TOGGLE */}
              <div className="bg-blue-50 dark:bg-blue-900/20 border-2 border-blue-400 p-3 rounded-xl flex items-start gap-3 shadow-[2px_2px_0px_0px_rgba(0,0,0,1)] transition-colors mb-4">
                 <input 
                   type="checkbox" 
                   name="isFronted" 
                   id="isBillerFronted" 
                   className="mt-1 w-4 h-4 rounded border-black accent-blue-600 cursor-pointer" 
                   onChange={(e) => setPayFormData({...payFormData, isFronted: e.target.checked})} 
                 />
                 <div>
                    <label htmlFor="isBillerFronted" className="text-xs font-black text-blue-900 dark:text-blue-300 cursor-pointer block">Borrow from Savings</label>
                    <p className="text-[10px] text-blue-700 dark:text-blue-400 leading-tight mt-0.5">Pay this bill now, but keep it on your timeline to reimburse yourself later.</p>
                 </div>
              </div>


              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
  <div className="min-w-0">
    <label className="block text-[9px] font-black text-gray-400 uppercase tracking-widest mb-1">Date Paid</label>
    <input 
      required 
      type="date" 
      value={payFormData.datePaid} 
      onChange={(e) => setPayFormData({...payFormData, datePaid: e.target.value})} 
      className="block w-full appearance-none min-w-0 bg-gray-50 dark:bg-gray-800 border-2 border-black rounded-xl px-2.5 py-2 outline-none font-bold text-xs dark:text-gray-100 text-center" 
    />
  </div>
  <div className="min-w-0">
    <label className="block text-[9px] font-black text-gray-400 uppercase tracking-widest mb-1">Payment Method</label>
    <select 
      value={payFormData.accountId} 
      onChange={(e) => setPayFormData({...payFormData, accountId: e.target.value})} 
      className="block w-full appearance-none min-w-0 bg-gray-50 dark:bg-gray-800 border-2 border-black rounded-xl px-2.5 py-2 outline-none font-bold text-xs dark:text-gray-100 truncate"
    >
      {accounts.map(acc => <option key={acc.id} value={acc.id}>{acc.bank} ({acc.classification})</option>)}
    </select>
  </div>
</div>

              <div>
                <label className="block text-[9px] font-black text-gray-400 uppercase tracking-widest mb-1">Upload Receipt (Optional)</label>
                <div className="relative">
                  <input type="file" className="absolute inset-0 opacity-0 cursor-pointer" onChange={(e) => { const f = e.target.files?.[0] || null; setPayReceiptFile(f); setPayFormData({...payFormData, receipt: f?.name || ''}); }} />
                  <div className="w-full bg-gray-50 dark:bg-gray-800 border-2 border-dashed border-black rounded-xl p-4 text-center text-xs text-gray-500 hover:bg-indigo-50 flex flex-col items-center">
                    <Upload className="w-6 h-6 mb-1 text-indigo-400" />
                    <span className="font-bold">{payFormData.receipt || 'Click or drag to upload'}</span>
                  </div>
                </div>
              </div>
              <div className="flex space-x-3 pt-2">
                <button type="button" onClick={() => setShowPayModal(null)} className="flex-1 bg-gray-100 dark:bg-gray-800 border-2 border-black py-2.5 rounded-xl font-black text-xs text-gray-500 uppercase tracking-wider shadow-[2px_2px_0px_0px_rgba(0,0,0,1)] hover:shadow-none hover:translate-x-[1px] hover:translate-y-[1px] transition-all">Cancel</button>
                <button type="submit" className="flex-1 bg-green-600 text-white border-2 border-black py-2.5 rounded-xl font-black text-xs uppercase tracking-wider shadow-[2px_2px_0px_0px_rgba(0,0,0,1)] hover:shadow-none hover:translate-x-[1px] hover:translate-y-[1px] transition-all">
                  {payFormData.transactionId ? 'Update' : 'Submit'}
                </button>
              </div>
            </form>
          </div>
        </div>
        </Portal>
      )}

      {showTransactionModal && (
        <Portal>
        <div className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-black/60 backdrop-blur-md animate-in fade-in">
          <div className="bg-white dark:bg-gray-900 border-4 border-black shadow-[4px_4px_0px_0px_rgba(0,0,0,1)] rounded-2xl w-full max-w-sm p-6 relative transition-colors">
            <button onClick={() => setShowTransactionModal(false)} className="absolute right-4 top-4 p-1.5 hover:bg-gray-100 rounded-full transition-colors"><X className="w-5 h-5 text-gray-400" /></button>
            {/* 🟢 UPDATED: Stacked Modal Header with Item Name */}
             <div className="mb-4 pr-6">
                    <h2 className="text-xl font-black text-gray-900 dark:text-gray-100 leading-none">
                        {transactionFormData.id ? 'Edit Payment' : 'Record Payment'}
                    </h2>
                    <p className="text-[10px] font-black text-gray-500 uppercase tracking-widest mt-1.5 truncate">
                        {transactionFormData.name || 'Transaction'}
                    </p>
                    {transactionFormData.paymentScheduleId && (
                        <p className="text-[9px] font-mono text-gray-400 dark:text-gray-500 mt-1 break-all">
                            Schedule ID: {transactionFormData.paymentScheduleId}
                        </p>
                    )}
                </div>
            <form onSubmit={handleTransactionSubmit} className="space-y-4">
              <div>
                <label className="block text-[9px] font-black text-gray-400 uppercase tracking-widest mb-1">Amount</label>
                <div className="relative">
                  <span className="absolute left-3 top-1/2 -translate-y-1/2 font-bold text-gray-400">₱</span>
                  <input required type="number" min="0" step="0.01" value={transactionFormData.amount} onChange={(e) => setTransactionFormData({...transactionFormData, amount: e.target.value})} className="w-full bg-gray-50 dark:bg-gray-800 border-2 border-black rounded-xl p-2.5 pl-7 outline-none text-base font-black dark:text-gray-100" />
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="min-w-0">
                  <label className="block text-[9px] font-black text-gray-400 uppercase tracking-widest mb-1">Date Paid</label>
                  <input 
                    required 
                    type="date" 
                    value={transactionFormData.date} 
                    onChange={(e) => setTransactionFormData({...transactionFormData, date: e.target.value})} 
                    className="block w-full appearance-none min-w-0 bg-gray-50 dark:bg-gray-800 border-2 border-black rounded-xl px-2.5 py-2 outline-none font-bold text-xs dark:text-gray-100 text-center" 
                  />
                </div>
                <div className="min-w-0">
                  <label className="block text-[9px] font-black text-gray-400 uppercase tracking-widest mb-1">Payment Method</label>
                  <select 
                    value={transactionFormData.accountId} 
                    onChange={(e) => setTransactionFormData({...transactionFormData, accountId: e.target.value})} 
                    className="block w-full appearance-none min-w-0 bg-gray-50 dark:bg-gray-800 border-2 border-black rounded-xl px-2.5 py-2 outline-none font-bold text-xs dark:text-gray-100 truncate"
                  >
                    {accounts.map(acc => <option key={acc.id} value={acc.id}>{acc.bank} ({acc.classification})</option>)}
                  </select>
                </div>
              </div>

              <div className="flex space-x-3 pt-2">
                <button type="button" onClick={() => setShowTransactionModal(false)} className="flex-1 bg-gray-100 dark:bg-gray-800 border-2 border-black py-2.5 rounded-xl font-black text-xs text-gray-500 uppercase tracking-wider shadow-[2px_2px_0px_0px_rgba(0,0,0,1)] hover:shadow-none hover:translate-x-[1px] hover:translate-y-[1px] transition-all">Cancel</button>
                <button type="submit" className="flex-1 bg-green-600 text-white border-2 border-black py-2.5 rounded-xl font-black text-xs uppercase tracking-wider shadow-[2px_2px_0px_0px_rgba(0,0,0,1)] hover:shadow-none hover:translate-x-[1px] hover:translate-y-[1px] transition-all">Submit</button>
              </div>
            </form>
          </div>
        </div>
        </Portal>
      )}

{fundModal && (
  <Portal>
    <div 
      className="fixed inset-0 z-[999] flex items-center justify-center p-4 bg-black/60 backdrop-blur-md" 
      onClick={() => setFundModal(null)}
    >
      <div 
        className="w-full max-w-sm bg-white dark:bg-gray-900 border-4 border-black shadow-[4px_4px_0px_0px_rgba(0,0,0,1)] rounded-2xl p-6 relative" 
        onClick={e => e.stopPropagation()}
      >
        <button onClick={() => setFundModal(null)} className="absolute top-4 right-4 text-gray-400 p-1.5 rounded-full hover:bg-gray-100">
          <X className="w-5 h-5" />
        </button>
        <div className="flex items-center space-x-2 mb-4">
          <div className="w-10 h-10 bg-amber-50 dark:bg-amber-900/20 border-2 border-black text-amber-600 rounded-xl flex items-center justify-center">
            <BanknoteArrowDown className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-lg font-black text-gray-900 dark:text-gray-100 uppercase tracking-tight">Fund Stash</h2>
            <p className="text-[15px] text-gray-500 font-medium">{fundModal.wallet.name}</p>
          </div>
        </div>
        <form onSubmit={handleFundSubmit} className="space-y-4">
          <div>
            <label className="block text-[9px] font-black text-gray-400 uppercase tracking-widest mb-1">
              Source Account <span className="text-red-500">*</span>
            </label>
            <select
              value={fundForm.sourceAccountId}
              onChange={e => setFundForm(f => ({ ...f, sourceAccountId: e.target.value }))}
              required
              className="w-full bg-white dark:bg-gray-800 border-2 border-black rounded-xl px-3 py-2 text-xs font-bold text-gray-800 dark:text-gray-100 outline-none"
            >
              {accounts.filter(a => a.type === 'Debit').map(account => (
                <option key={account.id} value={account.id}>
                  {account.bank} ({account.classification})
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-[9px] font-black text-gray-400 uppercase tracking-widest mb-1">
              Amount <span className="text-red-500">*</span>
            </label>
            <div className="flex items-center border-2 border-black rounded-xl px-3 py-2.5 bg-white dark:bg-gray-800">
              <span className="text-gray-400 font-bold mr-2 text-xs">₱</span>
              <input 
                type="number" 
                min="0.01" 
                step="0.01" 
                value={fundForm.amount} 
                onChange={e => setFundForm(f => ({ ...f, amount: e.target.value }))} 
                placeholder="0.00" 
                required 
                className="flex-1 bg-transparent outline-none text-sm font-black text-amber-600" 
              />
            </div>
          </div>
          <div>
            <label className="block text-[9px] font-black text-gray-400 uppercase tracking-widest mb-1">
              Date <span className="text-red-500">*</span>
            </label>
            <input 
              type="date" 
              value={fundForm.date} 
              onChange={e => setFundForm(f => ({ ...f, date: e.target.value }))} 
              required 
              className="block w-full appearance-none min-w-0 bg-white dark:bg-gray-800 border-2 border-black rounded-xl px-3 py-2 text-xs font-bold text-gray-800 dark:text-gray-100 outline-none text-center" 
            />
          </div>
          <div>
            <label className="block text-[9px] font-black text-gray-400 uppercase tracking-widest mb-1">
              Notes <span className="text-gray-300">(optional)</span>
            </label>
            <input 
              type="text" 
              value={fundForm.notes} 
              onChange={e => setFundForm(f => ({ ...f, notes: e.target.value }))} 
              placeholder="e.g. Monthly allocation" 
              className="w-full bg-white dark:bg-gray-800 border-2 border-black rounded-xl px-3 py-2 text-xs text-gray-700 dark:text-gray-300 outline-none" 
            />
          </div>
          <div className="flex flex-col space-y-2 pt-1">
            <button 
              type="submit" 
              disabled={fundSubmitting} 
              className="w-full bg-amber-500 text-white border-2 border-black py-2.5 rounded-xl font-black uppercase tracking-widest text-[10px] shadow-[2px_2px_0px_0px_rgba(0,0,0,1)] hover:shadow-none hover:translate-x-[1px] hover:translate-y-[1px] transition-all"
            >
              {fundSubmitting ? 'Funding…' : 'Fund Stash'}
            </button>
            <button 
              type="button" 
              onClick={() => setFundModal(null)} 
              className="w-full bg-gray-100 dark:bg-gray-800 text-gray-500 border-2 border-black py-2.5 rounded-xl font-black uppercase tracking-widest text-[10px] shadow-[2px_2px_0px_0px_rgba(0,0,0,1)] hover:shadow-none hover:translate-x-[1px] hover:translate-y-[1px] transition-all"
            >
              Cancel
            </button>
          </div>
        </form>
      </div>
    </div>
  </Portal>
)}


      {stashInfoModal && (() => {
        const { funded, remaining, topUps } = getStashAggregates(stashInfoModal.wallet);
        const linkedAccount = accounts.find(a => a.id === stashInfoModal.wallet.accountId);
        const legacyTopUps = topUps.filter(isLegacyStashTopUp);
        return (
          <Portal> 
          <div className="fixed inset-0 z-[150] flex items-center justify-center p-4 bg-black/60 backdrop-blur-md" onClick={() => setStashInfoModal(null)}>
            <div className="w-full max-w-md bg-white dark:bg-gray-900 border-4 border-black shadow-[6px_6px_0px_0px_rgba(0,0,0,1)] rounded-2xl p-6 relative max-h-[85vh] overflow-y-auto" onClick={e => e.stopPropagation()}>
              <button onClick={() => setStashInfoModal(null)} className="absolute top-4 right-4 text-gray-400 p-1.5 rounded-full hover:bg-gray-100"><X className="w-5 h-5" /></button>
              <div className="flex items-center space-x-2 mb-4">
                <div className="w-10 h-10 bg-indigo-50 border-2 border-black text-indigo-600 rounded-xl flex items-center justify-center"><Info className="w-5 h-5" /></div>
                <div><h2 className="text-lg font-black text-gray-900 uppercase tracking-tight">Stash Info</h2><p className="text-xs text-gray-500 font-medium">{stashInfoModal.wallet.name} · {selectedMonth} {selectedYear}</p></div>
              </div>
              <div className="grid grid-cols-3 gap-2 mb-4">
                <div className="bg-gray-50 border-2 border-black rounded-xl p-2.5 text-center">
                  <p className="text-[9px] font-black text-gray-400 uppercase tracking-widest mb-0.5">Target</p>
                  <p className="text-xs font-black text-indigo-600">{formatCurrency(stashInfoModal.wallet.amount)}</p>
                </div>
                <div className="bg-green-50 border-2 border-black rounded-xl p-2.5 text-center">
                  <p className="text-[9px] font-black text-gray-400 uppercase tracking-widest mb-0.5">Funded</p>
                  <p className="text-xs font-black text-green-600">{formatCurrency(funded)}</p>
                </div>
                <div className="bg-orange-50 border-2 border-black rounded-xl p-2.5 text-center">
                  <p className="text-[9px] font-black text-gray-400 uppercase tracking-widest mb-0.5">Left</p>
                  <p className="text-xs font-black text-orange-600">{formatCurrency(remaining)}</p>
                </div>
              </div>
              {linkedAccount && (<p className="text-xs text-gray-500 mb-4 font-medium">Account: <span className="text-gray-700 font-bold">{linkedAccount.bank} ({linkedAccount.classification})</span></p>)}
              {legacyTopUps.length > 0 && (
                <div className="mb-4 rounded-xl border-2 border-black bg-amber-50 p-3">
                  <p className="text-[10px] font-black uppercase tracking-widest text-amber-700">Historical Repair Needed</p>
                  <p className="mt-1 text-xs font-medium text-amber-800">
                    {legacyTopUps.length} older stash top-up{legacyTopUps.length === 1 ? '' : 's'} still use the old math format. Repair them below to fix account balance history.
                  </p>
                </div>
              )}
              <h3 className="text-[9px] font-black text-gray-400 tracking-widest uppercase mb-2">Top-ups this month</h3>
              {topUps.length === 0 ? <p className="text-xs text-gray-400 italic py-2 text-center">No top-ups found.</p> : (
                <div className="space-y-2">
                  {topUps.map(tx => (
                    <div key={tx.id} className="bg-gray-50 border-2 border-black rounded-xl p-3 flex items-center justify-between">
                      <div>
                        <p className="text-xs font-bold text-gray-900">{tx.name}</p>
                        <p className="text-[10px] text-gray-500">{new Date(tx.date).toLocaleDateString()}</p>
                        {isLegacyStashTopUp(tx) && (
                          <span className="mt-1 inline-flex rounded-lg border border-amber-300 bg-amber-100 px-2 py-0.5 text-[9px] font-black uppercase tracking-widest text-amber-700">
                            Legacy Format
                          </span>
                        )}
                      </div>
                      <div className="flex items-center space-x-2">
                        <span className="text-xs font-black text-indigo-600">{formatCurrency(Math.abs(tx.amount))}</span>
                        {isLegacyStashTopUp(tx) && (
                          <button
                            type="button"
                            onClick={() => handleOpenStashRepairModal(stashInfoModal.wallet, tx)}
                            className="rounded-lg border-2 border-black bg-amber-100 px-2 py-1 text-[9px] font-black uppercase tracking-widest text-amber-700 shadow-[1.5px_1.5px_0px_0px_rgba(0,0,0,1)] transition-all hover:shadow-none hover:translate-x-[0.5px] hover:translate-y-[0.5px]"
                          >
                            Repair
                          </button>
                        )}
                        <PinProtectedAction featureId="transaction_deletions" onVerified={() => handleDeleteStashTopUp(tx.id, tx.amount)} actionLabel="Delete Top-up">
                          <button onClick={(e) => e.preventDefault()} className="text-red-400 hover:text-red-600 p-1 rounded-lg hover:bg-red-50"><Trash2 className="w-3.5 h-3.5" /></button>
                        </PinProtectedAction>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
          </Portal>
        );
      })()}

      {stashRepairModal && (
        <div className="fixed inset-0 z-[160] flex items-center justify-center p-4 bg-black/60 backdrop-blur-md" onClick={() => setStashRepairModal(null)}>
          <div className="w-full max-w-sm bg-white dark:bg-gray-900 border-4 border-black shadow-[4px_4px_0px_0px_rgba(0,0,0,1)] rounded-2xl p-6 relative" onClick={e => e.stopPropagation()}>
            <button onClick={() => setStashRepairModal(null)} className="absolute top-4 right-4 text-gray-400 p-1.5 rounded-full hover:bg-gray-100">
              <X className="w-5 h-5" />
            </button>
            <div className="mb-4">
              <h2 className="text-lg font-black text-gray-900 dark:text-gray-100 uppercase tracking-tight">Repair Stash Top-up</h2>
              <p className="mt-1 text-xs font-medium text-gray-500">
                Convert this older stash record into the new source-account outflow format.
              </p>
            </div>
            <div className="mb-4 rounded-xl border-2 border-black bg-gray-50 p-3">
              <p className="text-[9px] font-black uppercase tracking-widest text-gray-400">Transaction</p>
              <p className="mt-1 text-sm font-black text-gray-900 dark:text-gray-100">{stashRepairModal.tx.name}</p>
              <p className="mt-1 text-xs font-bold text-indigo-600">{formatCurrency(Math.abs(stashRepairModal.tx.amount))}</p>
            </div>
            <form onSubmit={handleRepairStashTopUp} className="space-y-4">
              <div>
                <label className="block text-[9px] font-black text-gray-400 uppercase tracking-widest mb-1">Correct Source Account <span className="text-red-500">*</span></label>
                <select
                  value={stashRepairForm.sourceAccountId}
                  onChange={e => setStashRepairForm({ sourceAccountId: e.target.value })}
                  required
                  className="w-full bg-white dark:bg-gray-800 border-2 border-black rounded-xl px-3 py-2 text-xs font-bold text-gray-800 dark:text-gray-100 outline-none"
                >
                  {accounts.filter(a => a.type === 'Debit').map(account => (
                    <option key={account.id} value={account.id}>
                      {account.bank} ({account.classification})
                    </option>
                  ))}
                </select>
              </div>
              <div className="rounded-xl border-2 border-black bg-amber-50 p-3">
                <p className="text-[10px] font-black uppercase tracking-widest text-amber-700">What This Does</p>
                <p className="mt-1 text-xs font-medium text-amber-800">
                  This changes the old negative cash-in record into a normal stash funding outflow so account balances recalculate correctly.
                </p>
              </div>
              <div className="flex flex-col space-y-2 pt-1">
                <button type="submit" disabled={stashRepairSubmitting} className="w-full bg-amber-500 text-white border-2 border-black py-2.5 rounded-xl font-black uppercase tracking-widest text-[10px] shadow-[2px_2px_0px_0px_rgba(0,0,0,1)] hover:shadow-none hover:translate-x-[1px] hover:translate-y-[1px] transition-all">
                  {stashRepairSubmitting ? 'Repairing…' : 'Repair Top-up'}
                </button>
                <button type="button" onClick={() => setStashRepairModal(null)} className="w-full bg-gray-100 dark:bg-gray-800 text-gray-500 border-2 border-black py-2.5 rounded-xl font-black uppercase tracking-widest text-[10px] shadow-[2px_2px_0px_0px_rgba(0,0,0,1)] hover:shadow-none hover:translate-x-[1px] hover:translate-y-[1px] transition-all">
                  Cancel
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {schedulePaymentsModal && (
        <Portal> 
        <div className="fixed inset-0 z-[150] flex items-center justify-center p-4 bg-black/60 backdrop-blur-md" onClick={() => setSchedulePaymentsModal(null)}>
          <div className="w-full max-w-sm bg-white border-4 border-black shadow-[6px_6px_0px_0px_rgba(0,0,0,1)] rounded-2xl p-6 relative max-h-[85vh] overflow-y-auto" onClick={e => e.stopPropagation()}>
            <button onClick={() => setSchedulePaymentsModal(null)} className="absolute top-4 right-4 text-gray-400 p-1.5 rounded-full hover:bg-gray-100"><X className="w-5 h-5" /></button>
            <h2 className="text-xl font-black text-gray-900 mb-0.5">Payment Records</h2>
            <p className="text-gray-500 text-xs mb-4">{schedulePaymentsModal.label}</p>
            {loadingScheduleTx ? <div className="text-center py-6 text-gray-400 text-xs">Loading...</div> : schedulePaymentsModal.transactions.length === 0 ? <div className="text-center py-6 text-gray-400 text-xs italic">No records.</div> : (
              <div className="space-y-3">
                {schedulePaymentsModal.transactions.map(tx => (
                  <div key={tx.id} className="bg-gray-50 border-2 border-black rounded-xl p-3 space-y-2">
                    <div className="flex justify-between text-xs"><span className="text-[9px] font-black text-gray-400 uppercase tracking-widest">Amount</span><span className="font-bold text-red-600">{formatCurrency(tx.amount)}</span></div>
                    <div className="flex justify-between text-xs"><span className="text-[9px] font-black text-gray-400 uppercase tracking-widest">Date</span><span className="text-gray-700">{new Date(tx.date).toLocaleDateString()}</span></div>
                    <div className="flex justify-end pt-1">
                    <PinProtectedAction featureId="transaction_deletions" onVerified={async () => {
                        try {
                          await handleDeleteTransactionPair(tx.id);
                          await reloadTransactions();
                          await reloadPaymentSchedules();
                        } catch {
                          alert('Error deleting transaction pair.');
                        }
                      }} actionLabel="Delete Record">
                        <button onClick={(e) => e.preventDefault()} className="flex items-center space-x-1 px-2.5 py-1.5 rounded-xl bg-red-50 text-red-600 border-2 border-black text-[10px] font-bold shadow-[1.5px_1.5px_0px_0px_rgba(0,0,0,1)] hover:shadow-none hover:translate-x-[0.5px] hover:translate-y-[0.5px] transition-all"><Trash2 className="w-3 h-3" /><span>Delete</span></button>
                      </PinProtectedAction>

                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
        </Portal>
      )}

{showIncomeRecordsModal && (
  <Portal>
    <div className="fixed inset-0 z-[2000] flex items-center justify-center p-4 bg-black/60 backdrop-blur-md animate-in fade-in" onClick={() => setShowIncomeRecordsModal(false)}>
      <div className="bg-white dark:bg-gray-900 border-4 border-black shadow-[6px_6px_0px_0px_rgba(0,0,0,1)] rounded-3xl w-full max-w-sm p-6 relative max-h-[85vh] flex flex-col" onClick={e => e.stopPropagation()}>
        
        {/* 🟢 TUCKED CIRCLED CLOSE BUTTON */}
        <button 
          type="button" 
          onClick={() => setShowIncomeRecordsModal(false)} 
          className="absolute top-5 right-5 z-20 flex items-center justify-center w-8 h-8 rounded-full border-2 border-black bg-white dark:bg-gray-800 text-gray-700 dark:text-gray-200 shadow-[2px_2px_0px_0px_rgba(0,0,0,1)] hover:shadow-none hover:translate-x-[1px] hover:translate-y-[1px] transition-all"
          aria-label="Close modal"
        >
          <X className="w-4 h-4 text-black dark:text-white" />
        </button>

        {/* HEADER (Cleaned up, no top Add button) */}
        <div className="mb-4">
          <h2 className="text-xl font-black text-gray-900 dark:text-gray-100 leading-none">Income Records</h2>
          <p className="text-[10px] text-gray-500 uppercase tracking-widest font-black mt-1">{selectedMonth} {selectedYear}</p>
        </div>

        {/* SCROLLABLE RECORDS LIST */}
        <div className="overflow-y-auto flex-1 space-y-3 pb-2 pr-1">
          {(!allIncomeTxs || allIncomeTxs.filter(Boolean).length === 0) ? (
            <div className="text-center py-6 text-gray-400 text-xs italic">No income records found.</div>
          ) : (
            allIncomeTxs.filter(Boolean).map(tx => {
              if (!tx || !tx.id) return null;
              const pmName = accounts?.find(a => a?.id === tx?.payment_method_id)?.bank || tx?.payment_method_id || 'Unknown';
              const displayDate = tx?.date ? new Date(tx.date).toLocaleDateString() : 'No Date';
              const displayName = tx?.name || 'Income Record';
              const displayAmount = formatCurrency(Math.abs(tx?.amount || 0));

              return (
                <div key={tx.id} className="bg-gray-50 dark:bg-gray-800/50 border-2 border-black rounded-xl p-3 space-y-1">
                  <div className="flex justify-between items-start">
                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-black text-gray-900 dark:text-gray-100 truncate">{displayName}</p>
                      <p className="text-[10px] text-gray-500 truncate">{pmName} • {displayDate}</p>
                    </div>
                    <span className="text-xs font-black text-green-600 ml-2">{displayAmount}</span>
                  </div>
                  <div className="flex justify-end pt-1">
                    <PinProtectedAction 
                      featureId="transaction_deletions" 
                      onVerified={async () => { 
                        try { 
                          const { error } = await deleteTransactionAndRevertSchedule(tx.id); 
                          if (error) throw error; 
                          if (displayName.trim().toLowerCase() === 'salary') setActualSalary(''); 
                          await reloadTransactions(); 
                          if (onTransactionDeleted) onTransactionDeleted(); 
                        } catch (e) { 
                          console.error(e);
                          alert('Error deleting transaction.'); 
                        } 
                      }} 
                      actionLabel="Delete Record"
                    >
                      <button type="button" onClick={(e) => e.preventDefault()} className="text-[9px] font-black text-red-500 border-2 border-black bg-white px-2 py-0.5 rounded-lg shadow-[1px_1px_0px_0px_rgba(0,0,0,1)] hover:shadow-none hover:translate-x-[0.5px] hover:translate-y-[0.5px] transition-all">Delete</button>
                    </PinProtectedAction>
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* 🟢 FULL-WIDTH BOTTOM ADD BUTTON */}
        <div className="pt-3 border-t-2 border-dashed border-gray-200 dark:border-gray-800">
          <button 
            type="button" 
            onClick={() => { 
              setShowIncomeRecordsModal(false); 
              const debitAccounts = accounts.filter(a => a.type === 'Debit'); 
              setSalaryFormData({ name: 'Income', amount: '', date: getTodayIso(), accountId: debitAccounts[0]?.id || '' }); 
              setShowSalaryModal(true); 
            }} 
            className="w-full flex items-center justify-center gap-2 bg-indigo-600 text-white border-2 border-black py-3 rounded-xl font-black uppercase tracking-wider text-xs shadow-[3px_3px_0px_0px_rgba(0,0,0,1)] hover:shadow-none hover:translate-x-[1px] hover:translate-y-[1px] transition-all"
          >
            <Plus className="w-4 h-4" />
            <span>Add Income Record</span>
          </button>
        </div>

      </div>
    </div>
  </Portal>
)}


{showSalaryModal && (
  <Portal>
        <div className="fixed inset-0 z-[150] flex items-center justify-center p-4 bg-black/60 backdrop-blur-md animate-in fade-in" onClick={() => setShowSalaryModal(false)}>
          <div className="bg-white dark:bg-gray-900 border-4 border-black shadow-[4px_4px_0px_0px_rgba(0,0,0,1)] rounded-2xl w-full max-w-sm p-6 relative transition-colors" onClick={e => e.stopPropagation()}>
          <button 
  type="button"
  onClick={() => setShowSalaryModal(false)}
  className="absolute top-4 right-4 z-20 flex items-center justify-center w-8 h-8 rounded-full border-2 border-black bg-white dark:bg-gray-800 text-gray-700 dark:text-gray-200 shadow-[2px_2px_0px_0px_rgba(0,0,0,1)] hover:shadow-none hover:translate-x-[1px] hover:translate-y-[1px] transition-all"
  aria-label="Close modal"
>
  <X className="w-4 h-4 text-black dark:text-white" />
</button>
            <h2 className="text-xl font-black text-gray-900 dark:text-gray-100 mb-4">Record Income</h2>
            <form onSubmit={handleSalaryCashIn} className="space-y-4">
              <div>
                <label className="block text-[9px] font-black text-gray-400 uppercase tracking-widest mb-1">Amount</label>
                <div className="relative">
                  <span className="absolute left-3 top-1/2 -translate-y-1/2 font-bold text-gray-400">₱</span>
                  <input required type="number" min="0" step="0.01" value={salaryFormData.amount} onChange={(e) => setSalaryFormData({...salaryFormData, amount: e.target.value})} className="w-full bg-gray-50 dark:bg-gray-800 border-2 border-black rounded-xl p-2.5 pl-7 outline-none text-base font-black dark:text-gray-100" />
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
  <div className="min-w-0">
    <label className="block text-[9px] font-black text-gray-400 uppercase tracking-widest mb-1">Date</label>
    <input 
      required 
      type="date" 
      value={salaryFormData.date} 
      onChange={(e) => setSalaryFormData({...salaryFormData, date: e.target.value})} 
      className="block w-full appearance-none min-w-0 bg-gray-50 dark:bg-gray-800 border-2 border-black rounded-xl px-2.5 py-2 outline-none font-bold text-xs dark:text-gray-100 text-center" 
    />
  </div>
  <div className="min-w-0">
    <label className="block text-[9px] font-black text-gray-400 uppercase tracking-widest mb-1">Account</label>
    <select 
      value={salaryFormData.accountId} 
      onChange={(e) => setSalaryFormData({...salaryFormData, accountId: e.target.value})} 
      className="block w-full appearance-none min-w-0 bg-gray-50 dark:bg-gray-800 border-2 border-black rounded-xl px-2.5 py-2 outline-none font-bold text-xs dark:text-gray-100 truncate"
    >
      {accounts.filter(a => a.type === 'Debit').map(acc => (
        <option key={acc.id} value={acc.id}>{acc.bank} ({acc.classification})</option>
      ))}
    </select>
  </div>
</div>

              <div className="flex space-x-3 pt-2">
                <button type="button" onClick={() => setShowSalaryModal(false)} className="flex-1 bg-gray-100 dark:bg-gray-800 border-2 border-black py-2.5 rounded-xl font-black text-xs text-gray-500 uppercase tracking-wider shadow-[2px_2px_0px_0px_rgba(0,0,0,1)] hover:shadow-none hover:translate-x-[1px] hover:translate-y-[1px] transition-all">Cancel</button>
                <button type="submit" className="flex-1 bg-green-600 text-white border-2 border-black py-2.5 rounded-xl font-black text-xs uppercase tracking-wider shadow-[2px_2px_0px_0px_rgba(0,0,0,1)] hover:shadow-none hover:translate-x-[1px] hover:translate-y-[1px] transition-all">Submit</button>
              </div>
            </form>
          </div>
        </div>
        </Portal>
      )}


      {overdraftPrompt && (
        <div className="fixed inset-0 z-[1500] flex items-center justify-center bg-black/60 p-4 backdrop-blur-md" onClick={closeOverdraftPrompt}>
          <div className="bg-white dark:bg-gray-900 border-4 border-black rounded-2xl w-full max-w-md p-6 relative shadow-[6px_6px_0px_0px_rgba(0,0,0,1)]" onClick={(e) => e.stopPropagation()}>
            <button type="button" onClick={closeOverdraftPrompt} className="absolute top-4 right-4 text-gray-400 p-1.5 rounded-full hover:bg-gray-100" aria-label="Close overdraft prompt">
              <X className="h-4 w-4" />
            </button>

            <div className="absolute left-1/2 top-0 flex h-20 w-20 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border-[4px] border-black bg-[#ff7a59] text-white shadow-[6px_6px_0px_0px_rgba(0,0,0,1)]">
              <Hand className="h-10 w-10" />
            </div>

            <div className="pt-10">
              <div className="mb-4 text-center">
                <span className="inline-block -rotate-2 rounded-full border-[3px] border-black bg-yellow-300 px-4 py-1 text-[10px] font-black uppercase tracking-[0.25em] text-black shadow-[3px_3px_0px_0px_rgba(0,0,0,1)]">
                  {overdraftPrompt.mode === 'block' ? 'Block Mode' : 'Warn Mode'}
                </span>
              </div>

              <h2 className="text-lg font-black text-gray-900 dark:text-gray-100 text-center">
                {overdraftPrompt.mode === 'block'
                  ? 'No can do. Please top-up to complete the transaction'
                  : 'Hold on a sec-your account is a little short. This will drop you into a negative balance. Still a go?'}
              </h2>

              <p className="mt-4 mb-5 text-center text-xs font-medium text-gray-600 dark:text-gray-400">
                {overdraftPrompt.accountName} goes from {formatCurrency(overdraftPrompt.currentBalance)} to {formatCurrency(overdraftPrompt.projectedBalance)} after this transaction.
              </p>

              <div className="mb-5 space-y-3 rounded-xl border-2 border-black bg-gray-50 dark:bg-gray-800 p-4">
                <div className="flex justify-between gap-4">
                  <span className="text-[10px] font-black uppercase tracking-widest text-gray-500 dark:text-gray-400">Current Balance</span>
                  <span className="text-sm font-black text-gray-900 dark:text-gray-100">{formatCurrency(overdraftPrompt.currentBalance)}</span>
                </div>
                <div className="flex justify-between gap-4">
                  <span className="text-[10px] font-black uppercase tracking-widest text-gray-500 dark:text-gray-400">Transaction Amount</span>
                  <span className="text-sm font-black text-orange-600 dark:text-orange-400">{formatCurrency(overdraftPrompt.transactionAmount)}</span>
                </div>
                <div className="border-t-2 border-black pt-3 flex justify-between gap-4">
                  <span className="text-[10px] font-black uppercase tracking-widest text-gray-500 dark:text-gray-400">Projected Balance</span>
                  <span className="text-sm font-black text-red-600 dark:text-red-400">{formatCurrency(overdraftPrompt.projectedBalance)}</span>
                </div>
              </div>

              {overdraftPrompt.mode === 'block' ? (
                <button
                  type="button"
                  onClick={closeOverdraftPrompt}
                  className="w-full rounded-2xl border-[3px] border-black bg-[#ffd54f] px-4 py-4 text-xs font-black uppercase tracking-widest text-black shadow-[4px_4px_0px_0px_rgba(0,0,0,1)] transition-all hover:translate-x-[2px] hover:translate-y-[2px] hover:shadow-none"
                >
                  Got it.
                </button>
              ) : (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <button
                    type="button"
                    onClick={confirmFundDespiteOverdraft}
                    className="rounded-2xl border-[3px] border-black bg-green-400 px-4 py-4 text-xs font-black uppercase tracking-widest text-black shadow-[4px_4px_0px_0px_rgba(0,0,0,1)] transition-all hover:translate-x-[2px] hover:translate-y-[2px] hover:shadow-none"
                  >
                    Proceed
                  </button>
                  <button
                    type="button"
                    onClick={closeOverdraftPrompt}
                    className="rounded-2xl border-[3px] border-black bg-gray-100 dark:bg-gray-800 px-4 py-4 text-xs font-black uppercase tracking-widest text-gray-700 dark:text-gray-300 shadow-[4px_4px_0px_0px_rgba(0,0,0,1)] transition-all hover:translate-x-[2px] hover:translate-y-[2px] hover:shadow-none"
                  >
                    Cancel
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {confirmModal.show && <ConfirmDialog {...confirmModal} onClose={() => setConfirmModal(p => ({ ...p, show: false }))} />}

      {showCreditPayModal && (
        <Portal>
        <div 
          className="fixed inset-0 z-[2000] flex items-center justify-center p-4 bg-black/60 backdrop-blur-md" 
          onClick={() => setShowCreditPayModal(null)}
        >
          <div className="w-full relative flex flex-col items-center">
            
            {/* 🟢 NEW: Floating Navigation Arrows */}
            {showCreditPayModal.items.length > 1 && (
              <>
                <button 
                  type="button"
                  onClick={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    const container = document.getElementById('payment-carousel');
                    if (container && container.firstElementChild) {
                      const cardWidth = container.firstElementChild.clientWidth;
                      const gap = window.innerWidth >= 640 ? 24 : 16;
                      container.scrollTo({ left: container.scrollLeft - (cardWidth + gap), behavior: 'smooth' });
                    }
                  }}
                  className="absolute left-2 sm:left-1/2 sm:-ml-[15rem] top-1/2 -translate-y-1/2 p-2 sm:p-3 bg-white/90 dark:bg-gray-800/90 hover:bg-white dark:hover:bg-gray-800 backdrop-blur-md border-2 border-black rounded-full shadow-[2px_2px_0px_0px_rgba(0,0,0,1)] hover:translate-x-[1px] hover:translate-y-[1px] hover:shadow-none transition-all z-[210] text-black dark:text-white"
                  aria-label="Previous"
                >
                  <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="m15 18-6-6 6-6" /></svg>
                </button>

                <button
                  type="button"
                  onClick={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    const container = document.getElementById('payment-carousel');
                    if (container && container.firstElementChild) {
                      const cardWidth = container.firstElementChild.clientWidth;
                      const gap = window.innerWidth >= 640 ? 24 : 16;
                      container.scrollTo({ left: container.scrollLeft + (cardWidth + gap), behavior: 'smooth' });
                    }
                  }}
                  className="absolute right-2 sm:right-1/2 sm:-mr-[15rem] top-1/2 -translate-y-1/2 p-2 sm:p-3 bg-white/90 dark:bg-gray-800/90 hover:bg-white dark:hover:bg-gray-800 backdrop-blur-md border-2 border-black rounded-full shadow-[2px_2px_0px_0px_rgba(0,0,0,1)] hover:translate-x-[1px] hover:translate-y-[1px] hover:shadow-none transition-all z-[210] text-black dark:text-white"
                  aria-label="Next"
                >
                  <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="m9 18 6-6-6-6" /></svg>
                </button>
              </>
            )}

            {/* Swipeable Snap Container with Spotlight Scroll Event */}
            <div 
              id="payment-carousel"
              className="flex overflow-x-auto snap-x snap-mandatory w-full py-8 px-[7.5vw] sm:px-[calc(50vw-12rem)] gap-4 sm:gap-6"
              style={{ scrollbarWidth: 'none', msOverflowStyle: 'none' }}
              onScroll={(e) => {
                const container = e.currentTarget;
                const containerCenter = container.scrollLeft + container.clientWidth / 2;

                Array.from(container.children).forEach((card) => {
                  const htmlCard = card as HTMLElement;
                  const cardCenter = htmlCard.offsetLeft + htmlCard.clientWidth / 2;
                  const distance = Math.abs(containerCenter - cardCenter);

                  if (distance < htmlCard.clientWidth / 2) {
                    htmlCard.style.transform = 'scale(1)';
                    htmlCard.style.opacity = '1';
                  } else {
                    htmlCard.style.transform = 'scale(0.9)';
                    htmlCard.style.opacity = '0.5';
                  }
                });
              }}
            >
              {showCreditPayModal.items.map((item, index) => {
                const isItemFronted = !!item.frontedInfo;

                return (
                <div 
                  key={item.id} 
                  onClick={(e) => e.stopPropagation()}
                  className="w-[85vw] sm:w-[24rem] shrink-0 snap-center bg-white dark:bg-gray-900 rounded-[2rem] p-6 sm:p-8 border-4 border-black shadow-[8px_8px_0px_0px_rgba(0,0,0,1)] relative flex flex-col transition-all duration-300 ease-out"
                  style={{ 
                    transform: index === 0 ? 'scale(1)' : 'scale(0.9)', 
                    opacity: index === 0 ? 1 : 0.5                      
                  }}
                >
                  {/* 🟢 CLOSE BUTTON IS NOW INSIDE THE CARD */}
                  <button 
                    type="button"
                    onClick={() => setShowCreditPayModal(null)}
                    className="absolute top-5 right-5 z-20 flex items-center justify-center w-8 h-8 rounded-full border-2 border-black bg-white dark:bg-gray-800 text-gray-700 dark:text-gray-200 shadow-[2px_2px_0px_0px_rgba(0,0,0,1)] hover:shadow-none hover:translate-x-[1px] hover:translate-y-[1px] transition-all"
                    aria-label="Close modal"
                  >
                    <X className="w-4 h-4 text-black dark:text-white" />
                  </button>
                  
                    {/* Card Header */}
  <div className="mb-6">
    <div className="flex items-center gap-2 mb-3">
      {isItemFronted ? (
        <span className="text-[10px] font-black uppercase tracking-widest text-blue-600 bg-blue-100 border-2 border-black px-3 py-1 rounded-lg shadow-[2px_2px_0px_0px_rgba(0,0,0,1)]">
          Reimburse
        </span>
      ) : item.isBudee ? (
        <span className="text-[10px] font-black uppercase tracking-widest text-blue-700 bg-blue-100 border-2 border-black px-3 py-1 rounded-lg shadow-[2px_2px_0px_0px_rgba(0,0,0,1)]">
          Budee ({item.debtorName || 'Share'})
        </span>
      ) : (
        <span className="text-[10px] font-black uppercase tracking-widest text-purple-600 bg-purple-100 border-2 border-black px-3 py-1 rounded-lg shadow-[2px_2px_0px_0px_rgba(0,0,0,1)]">
          Personal Share
        </span>
      )}
            <span className="text-[10px] font-black uppercase tracking-widest text-gray-500 bg-gray-100 dark:bg-gray-800 border-2 border-black px-2 py-1 rounded-lg shadow-[2px_2px_0px_0px_rgba(0,0,0,1)]">
        {item.itemIndex || (index + 1)} of {showCreditPayModal.totalCount || showCreditPayModal.items.length}
      </span>

    </div>

                    <h2 className="text-xl font-black text-gray-900 dark:text-gray-100 leading-tight mb-1">{isItemFronted ? 'Pay Back Savings' : item.name}</h2>
        <p className="text-gray-500 dark:text-gray-400 text-xs font-bold uppercase tracking-widest">{isItemFronted ? `For ${item.name} (${showCreditPayModal.bank})` : showCreditPayModal.bank}</p>
        {item.scheduleId && (
          <p className="text-[9px] font-mono text-gray-400 dark:text-gray-500 mt-1 break-all">
            {item.type === 'base' ? 'Statement ID' : 'Schedule ID'}: {item.scheduleId}
          </p>
        )}
      </div>

                  {isItemFronted ? (
                    // 🟢 REIMBURSEMENT FORM
                    <form 
                      onSubmit={async (e) => {
                        e.preventDefault();
                        const form = e.currentTarget;
                        const sourceAccountId = (form.elements.namedItem('sourceAccountId') as HTMLSelectElement).value;
                        const submitBtn = form.querySelector('button[type="submit"]') as HTMLButtonElement;

                          try {
                            submitBtn.disabled = true;
                            submitBtn.textContent = 'Transferring...';

                          await createTransfer(
                            sourceAccountId,
                            item.frontedInfo.accountId,
                            item.amount,
                            combineDateWithCurrentTime(getTodayIso()),
                            0
                          );

                            if (item.frontedInfo.txId) {
                              await updateTransaction(item.frontedInfo.txId, { notes: `Budget Timing: ${selectedTiming}` });
                            }

                            await reloadTransactions();
                            await reloadPaymentSchedules();
                            if (onTransactionCreated) onTransactionCreated();

                            submitBtn.className = 'w-full bg-gray-200 text-gray-500 border-2 border-black py-4 rounded-xl font-black text-sm uppercase tracking-wider transition-all';
                            submitBtn.textContent = 'Reimbursed! ✓';
                          
                            setTimeout(() => {
                              setShowCreditPayModal(prev => {
                                if (!prev) return null;
                                const remainingItems = prev.items.filter(i => i.id !== item.id);
                                if (remainingItems.length === 0) return null;
                                return { ...prev, items: remainingItems };
                              });
                            }, 800);
                          
                          } catch (err: any) {
                            alert(`Reimbursement failed: ${err.message || 'Server error.'}`);
                            submitBtn.disabled = false;
                            submitBtn.textContent = 'Reimburse Savings';
                          }
                        }}
                        className="space-y-4 mt-auto"
                      >
                        <div className="bg-blue-50 border-2 border-blue-400 p-3 rounded-xl shadow-[2px_2px_0px_0px_rgba(0,0,0,1)]">
                          <p className="text-xs font-medium text-blue-900 leading-relaxed">Transfer <strong>₱{Number(item.amount || 0).toLocaleString(undefined, { minimumFractionDigits: 2 })}</strong> back to the account you borrowed from.</p>
                        </div>
                        <div>
                          <label className="block text-[9px] font-black text-gray-400 uppercase tracking-widest mb-1">Reimburse From</label>
                          <select required name="sourceAccountId" defaultValue={accounts.find(a => a.type === 'Debit' && a.id !== item.frontedInfo.accountId)?.id || ''} className="w-full bg-gray-50 border-2 border-black rounded-xl px-2.5 py-3 outline-none font-bold text-xs">
                            {accounts.filter(a => a.type === 'Debit' && a.id !== item.frontedInfo.accountId).map(acc => <option key={acc.id} value={acc.id}>{acc.bank}</option>)}
                          </select>
                        </div>
                        <div className="pt-2">
                          <button type="submit" className="w-full bg-blue-600 text-white border-2 border-black py-4 rounded-xl font-black text-sm uppercase tracking-wider shadow-[4px_4px_0px_0px_rgba(0,0,0,1)] hover:translate-x-[2px] hover:translate-y-[2px] hover:shadow-none transition-all">Reimburse Savings</button>
                        </div>
                      </form>
                    ) : (
                      <form
                        onSubmit={async (e) => {
                          e.preventDefault();
                          const form = e.currentTarget;
                          const formData = new FormData(form);
                          const amount = parseFloat(formData.get('amount') as string);
                          const date = formData.get('date') as string;
                          const sourceAccountId = formData.get('sourceAccountId') as string;
                          const receiptFile = formData.get('receipt') as File;
                          const isFronted = formData.get('isFronted') === 'on';
                          const submitBtn = form.querySelector('button[type="submit"]') as HTMLButtonElement;

                          try {
                            submitBtn.disabled = true;
                         
                            submitBtn.textContent = 'Processing...';

                            let targetScheduleId: string | null = null;
                            if (item.type === 'installment') {
                              const schedule = getPaymentSchedule('installment', item.id, selectedMonth, selectedYear);
                              if (schedule) targetScheduleId = schedule.id;
                            }

                            const notesTag = isFronted ? `FRONTED_FROM_SAVINGS|${sourceAccountId}` : `Budget Timing: ${selectedTiming}`;

                            const { data: debitTx, error: debitError } = await createTransaction({
                              name: `${showCreditPayModal.bank} Payment - ${item.name}`,
                           
                              amount: Math.abs(amount),
                           
                              date: combineDateWithCurrentTime(date),
                              payment_method_id: sourceAccountId,
                           
                              transaction_type: 'payment',
                           
                              payment_schedule_id: targetScheduleId, 
                           
                              notes: notesTag 
                            } as any);

                            if (debitError) throw debitError;

                            const targetStatementPeriod = `${selectedYear}-${String(MONTHS.indexOf(selectedMonth) + 1).padStart(2, '0')}`;
const { data: creditTx, error: creditError } = await createTransaction({
  name: `${showCreditPayModal.bank} Payment - ${item.name}`,
  amount: -Math.abs(amount),
  date: combineDateWithCurrentTime(date),
  payment_method_id: showCreditPayModal.accountId,
  transaction_type: 'credit_payment',
  related_transaction_id: debitTx?.id,
  // 🟢 FIX: Stamp the actual Statement UUID so settlement is bulletproof!
  notes: `StatementID: ${item.scheduleId} | Statement: ${targetStatementPeriod} | Budget Timing: ${selectedTiming}`
} as any);


                            if (creditError) {
                            await recordCreditPayment(showCreditPayModal.accountId, amount, `${showCreditPayModal.bank} Payment - ${item.name}`, date);
                          }

                            if (receiptFile && receiptFile.size > 0 && debitTx?.id) {
                              const { path } = await uploadTransactionReceipt(debitTx.id, receiptFile);
                              if (path) {
                                await updateTransaction(debitTx.id, { receipt_url: path });
                                if (creditTx?.id) await updateTransaction(creditTx.id, { receipt_url: path });
                              }
                            }

                            if (item.type === 'installment' && targetScheduleId) {
                              try {
                                await recordPaymentViaTransaction(targetScheduleId, {
                                  transactionName: debitTx?.name || `${showCreditPayModal.bank} Payment - ${item.name}`,
                               
                                  amountPaid: Math.abs(amount),
                               
                                  datePaid: date,
                               
                                  accountId: sourceAccountId,
                               
                                  expectedAmount: Math.abs(amount)
                                });
                              } catch (schedErr) {}

                            const targetInstallment = installments?.find(i => i.id === item.id);
                            if (targetInstallment && onUpdateInstallment) {
                              await onUpdateInstallment({
                                ...targetInstallment,
                                paidAmount: (targetInstallment.paidAmount || 0) + Math.abs(amount)
                              });
                            }
                          }
                          
                          await reloadTransactions();
                          await reloadPaymentSchedules(); 
                          if (onTransactionCreated) onTransactionCreated();
                          
                          submitBtn.className = "w-full bg-gray-200 text-gray-500 border-2 border-black py-4 rounded-xl font-black text-sm uppercase tracking-wider transition-all";
                          submitBtn.textContent = 'Paid! ✓';
                        
                          setTimeout(() => {
                            setShowCreditPayModal(prev => {
                              if (!prev) return null;
                              const remainingItems = prev.items.filter(i => i.id !== item.id);
                              if (remainingItems.length === 0) return null;
                              return { ...prev, items: remainingItems };
                            });
                          }, 800);
                        
                          
                        } catch (err: any) {
                          alert(`Payment failed: ${err.message || 'Server rejected the transaction.'}`);
                          submitBtn.disabled = false;
                          submitBtn.textContent = 'Submit Payment';
                        }
                      }}
                      className="space-y-4 mt-auto"
                    >
                      <div className="bg-blue-50 dark:bg-blue-900/20 border-2 border-blue-400 p-3 rounded-xl flex items-start gap-3 shadow-[2px_2px_0px_0px_rgba(0,0,0,1)] transition-colors mb-2">
                         <input type="checkbox" name="isFronted" id={`isFronted-${item.id}`} className="mt-1 w-4 h-4 rounded border-black accent-blue-600 cursor-pointer" />
                         <div>
                            <label htmlFor={`isFronted-${item.id}`} className="text-xs font-black text-blue-900 dark:text-blue-300 cursor-pointer block">Borrow from Savings</label>
                            <p className="text-[10px] text-blue-700 dark:text-blue-400 leading-tight mt-0.5">Pay this card now, but keep it on your timeline to remind you to reimburse yourself.</p>
                          </div>
                        </div>

                      <div>
                        <label className="block text-[9px] font-black text-gray-400 uppercase tracking-widest mb-1">Amount</label>
                        <div className="relative">
                          <span className="absolute left-3 top-1/2 -translate-y-1/2 font-bold text-gray-400">₱</span>
                          <input required name="amount" type="number" step="0.01" defaultValue={item.amount.toFixed(2)} className="w-full bg-gray-50 dark:bg-gray-800 border-2 border-black rounded-xl p-3 pl-8 outline-none text-lg font-black dark:text-gray-100" />
                        </div>
                      </div>
                      
                      <div className="grid grid-cols-2 gap-3">
  <div className="min-w-0">
    <label className="block text-[9px] font-black text-gray-400 uppercase tracking-widest mb-1">Source Account</label>
    <select required name="sourceAccountId" defaultValue={accounts.find(a => a.type === 'Debit')?.id || ''} className="block w-full appearance-none min-w-0 bg-gray-50 dark:bg-gray-800 border-2 border-black rounded-xl px-2.5 py-3 outline-none font-bold text-xs dark:text-gray-100 truncate">
      {accounts.filter(a => a.type === 'Debit').map(acc => (
        <option key={acc.id} value={acc.id}>{acc.bank}</option>
      ))}
    </select>
  </div>

  <div className="min-w-0">
    <label className="block text-[9px] font-black text-gray-400 uppercase tracking-widest mb-1">Date</label>
    <input required name="date" type="date" defaultValue={getTodayIso()} className="block w-full appearance-none min-w-0 bg-gray-50 dark:bg-gray-800 border-2 border-black rounded-xl px-2.5 py-3 outline-none font-bold text-xs dark:text-gray-100 text-center" />
  </div>
</div>


                        <div>
                          <label className="block text-[9px] font-black text-gray-400 uppercase tracking-widest mb-1">Receipt (Optional)</label>
                          <div className="relative">
                            <input name="receipt" type="file" accept="image/*" className="absolute inset-0 opacity-0 cursor-pointer" onChange={(e) => {
                              const fileName = e.target.files?.[0]?.name || 'Upload receipt';
                              e.target.nextElementSibling!.querySelector('span')!.textContent = fileName;
                            }} />
                            <div className="w-full bg-white dark:bg-gray-800 border-2 border-dashed border-black rounded-xl p-3 text-center text-xs text-gray-500 flex items-center justify-center gap-2">
                              <Upload className="w-4 h-4 text-indigo-400" />
                              <span className="font-bold truncate">Upload receipt</span>
                            </div>
                          </div>
                        </div>

                        <div className="pt-2">
                          <button type="submit" className="w-full bg-green-500 text-white border-2 border-black py-4 rounded-xl font-black text-sm uppercase tracking-wider shadow-[4px_4px_0px_0px_rgba(0,0,0,1)] hover:shadow-none hover:translate-x-[2px] hover:translate-y-[2px] transition-all">
                          Submit Payment
                        </button>
                        </div>
                      </form>
                    )}
                  </div>
                );
              })}
            </div>

            {showCreditPayModal.items.length > 1 && (
              <div className="text-center mt-4 animate-pulse">
                <p className="text-white/70 text-[10px] font-black uppercase tracking-[0.3em]">Use arrows or swipe to navigate</p>
              </div>
            )}
          </div>
        </div>
        </Portal>
      )}




      {/* ========================================= */}
      {/* 🟢 BUDEE 2-STEP COLLECT CAROUSEL          */}
      {/* ========================================= */}
      {showBudeeCarousel && (
        <Portal>
        <div className="fixed inset-0 z-[200] flex items-center justify-center bg-black/80 backdrop-blur-md animate-in fade-in">
        

          <div className="w-full relative flex flex-col items-center">
            

                        {/* Swipe Container */}
                        <div id="budee-carousel"

              className="flex overflow-x-auto snap-x snap-mandatory w-full py-8 px-[7.5vw] sm:px-[calc(50vw-12rem)] gap-4 sm:gap-6" 
              style={{ scrollbarWidth: 'none', msOverflowStyle: 'none' }}
              onScroll={(e) => {
                const container = e.currentTarget;
                const containerCenter = container.scrollLeft + container.clientWidth / 2;
                Array.from(container.children).forEach((card) => {
                  const htmlCard = card as HTMLElement;
                  const distance = Math.abs(containerCenter - (htmlCard.offsetLeft + htmlCard.clientWidth / 2));
                  if (distance < htmlCard.clientWidth / 2) {
                    htmlCard.style.transform = 'scale(1)'; htmlCard.style.opacity = '1';
                  } else {
                    htmlCard.style.transform = 'scale(0.9)'; htmlCard.style.opacity = '0.5';
                  }
                });
              }}
            >

              {/* 🟢 NEW FLOW: WHEN YOU OWE THEM */}
              {showBudeeCarousel.direction === 'user_owes_budee' && (
                <div 
                  className="w-[85vw] sm:w-[24rem] shrink-0 snap-center bg-white dark:bg-gray-900 rounded-[2rem] p-6 sm:p-8 border-4 border-black shadow-[8px_8px_0px_0px_rgba(0,0,0,1)] relative flex flex-col transition-all duration-300 ease-out"
                  style={{ transform: 'scale(1)', opacity: 1 }}
                >
                  {/* 🟢 TUCKED INSIDE CLOSE BUTTON */}
<button 
  type="button"
  onClick={() => setShowBudeeCarousel(null)}
  className="absolute top-5 right-5 z-20 flex items-center justify-center w-8 h-8 rounded-full border-2 border-black bg-white dark:bg-gray-800 text-gray-700 dark:text-gray-200 shadow-[2px_2px_0px_0px_rgba(0,0,0,1)] hover:shadow-none hover:translate-x-[1px] hover:translate-y-[1px] transition-all"
  aria-label="Close modal"
>
  <X className="w-4 h-4 text-black dark:text-white" />
</button>

                  <div className="mb-6">
                    <span className="text-[10px] font-black uppercase tracking-widest text-blue-600 bg-blue-100 border-2 border-black px-3 py-1 rounded-lg mb-3 inline-block shadow-[2px_2px_0px_0px_rgba(0,0,0,1)]">
                      Pay Budee
                    </span>
                    <h2 className="text-xl font-black text-gray-900 dark:text-gray-100 leading-tight mb-1">Pay {showBudeeCarousel.budeeName}</h2>
                    <p className="text-gray-500 dark:text-gray-400 text-xs font-bold uppercase tracking-widest">{showBudeeCarousel.installment.name}</p>
                  </div>

                  <form onSubmit={async (e) => {
                      e.preventDefault();
                      const form = e.currentTarget;
                      const formData = new FormData(form);
                      const amount = parseFloat(formData.get('amount') as string);
                      const date = formData.get('date') as string;
                      const sourceAccountId = formData.get('sourceAccountId') as string;
                      const isFronted = formData.get('isFronted') === 'on'; 
                      const submitBtn = form.querySelector('button[type="submit"]') as HTMLButtonElement;

                      try {
                        submitBtn.disabled = true; submitBtn.textContent = 'Processing...';

                        // 🟢 FIX 1: Grab the actual schedule month for the name
                        const sched = paymentSchedules.find(s => s.id === showBudeeCarousel.scheduleId);
                        const actualMonth = sched ? sched.month : selectedMonth;

                        const notesTag = isFronted ? `FRONTED_FROM_SAVINGS|${sourceAccountId}` : `Budget Timing: ${selectedTiming}`;

                        const { success, error, transaction } = await processBudeeTransaction({
                          installmentId: showBudeeCarousel.installment.id,
                          scheduleId: showBudeeCarousel.scheduleId,
                          budeeId: showBudeeCarousel.budeeId,
                          budeeName: showBudeeCarousel.budeeName,
                          accountId: sourceAccountId,
                          amount: Math.abs(amount),
                          date: combineDateWithCurrentTime(date),
                          transactionType: 'payment',
                          // 🟢 FIX 1: Apply the correct month here
                          description: `${showBudeeCarousel.installment.name} - ${actualMonth}`
                        });

                        if (!success) throw error;
                        
                        if (transaction?.id) {
                           await updateTransaction(transaction.id, { notes: notesTag });
                           
                           // 🟢 FIX 2: Removed the `if (!isFronted)` wrapper!
                           // Now it ALWAYS updates the schedule and marks it paid in the database.
                           await recordPaymentViaTransaction(showBudeeCarousel.scheduleId, {
                             transactionName: transaction.name, amountPaid: amount, datePaid: date, accountId: sourceAccountId, expectedAmount: showBudeeCarousel.amount
                           });
                           
                           if (onUpdateInstallment) {
                             await onUpdateInstallment({ ...showBudeeCarousel.installment, paidAmount: (showBudeeCarousel.installment.paidAmount || 0) + amount });
                           }
                        }
                        
                        await reloadTransactions();
                        await reloadPaymentSchedules();
                        
                      } catch (err) {
                        alert('Failed to record payment.');
                        submitBtn.disabled = false; submitBtn.textContent = 'Pay Budee';
                      }
                    }}
                    className="space-y-4 mt-auto"
                  >

                                        {/* 🟢 FRONTING TOGGLE */}
                                        <div className="bg-blue-50 dark:bg-blue-900/20 border-2 border-blue-400 p-3 rounded-xl flex items-start gap-3 shadow-[2px_2px_0px_0px_rgba(0,0,0,1)] transition-colors">
                       <input type="checkbox" name="isFronted" id="isFronted" className="mt-1 w-4 h-4 rounded border-black accent-blue-600 cursor-pointer" />
                       <div>
                          <label htmlFor="isFronted" className="text-xs font-black text-blue-900 dark:text-blue-300 cursor-pointer block">Borrow from Savings</label>
                          <p className="text-[10px] text-blue-700 dark:text-blue-400 leading-tight mt-0.5">Check this to pay them now, but keep this bill active on your timeline so you remember to reimburse yourself on payday.</p>
                       </div>
                    </div>

                    <div>
                      <label className="block text-[9px] font-black text-gray-400 uppercase tracking-widest mb-1">Amount to Pay</label>

                      <div className="relative"><span className="absolute left-3 top-1/2 -translate-y-1/2 font-bold text-gray-400">₱</span><input required name="amount" type="number" step="0.01" defaultValue={showBudeeCarousel.amount.toFixed(2)} className="w-full bg-gray-50 dark:bg-gray-800 border-2 border-black rounded-xl p-3 pl-8 outline-none text-lg font-black dark:text-gray-100" /></div>
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className="block text-[9px] font-black text-gray-400 uppercase tracking-widest mb-1">Pay From</label>
                        <select required name="sourceAccountId" defaultValue={accounts.find(a => a.type === 'Debit')?.id || ''} className="w-full bg-gray-50 dark:bg-gray-800 border-2 border-black rounded-xl px-2.5 py-3 outline-none font-bold text-xs dark:text-gray-100">
                          {accounts.filter(a => a.type === 'Debit').map(acc => <option key={acc.id} value={acc.id}>{acc.bank}</option>)}
                        </select>
                      </div>
                      <div>
                        <label className="block text-[9px] font-black text-gray-400 uppercase tracking-widest mb-1">Date</label>
                        <input required name="date" type="date" defaultValue={getTodayIso()} className="w-full bg-gray-50 dark:bg-gray-800 border-2 border-black rounded-xl px-2.5 py-3 outline-none font-bold text-xs dark:text-gray-100" />
                      </div>
                    </div>
                    <div className="pt-2">
                      <button type="submit" className="w-full bg-blue-600 text-white border-2 border-black py-4 rounded-xl font-black text-sm uppercase tracking-wider shadow-[4px_4px_0px_0px_rgba(0,0,0,1)] hover:shadow-none hover:translate-x-[2px] hover:translate-y-[2px] transition-all">Pay Budee</button>
                    </div>
                  </form>
                </div>
              )}


                            {/* 🟢 CARD 1: RECEIVE PAYMENT */}
                            {showBudeeCarousel.direction === 'budee_owes_user' && !showBudeeCarousel.hasUnappliedCollection && (
                <div 
                  className="w-[85vw] sm:w-[24rem] shrink-0 snap-center bg-white dark:bg-gray-900 rounded-[2rem] p-6 sm:p-8 border-4 border-black shadow-[8px_8px_0px_0px_rgba(0,0,0,1)] relative flex flex-col transition-all duration-300 ease-out"
                  style={{ transform: 'scale(1)', opacity: 1 }}
                >
                  {/* 🟢 TUCKED INSIDE CLOSE BUTTON */}
<button 
  type="button"
  onClick={() => setShowBudeeCarousel(null)}
  className="absolute top-5 right-5 z-20 flex items-center justify-center w-8 h-8 rounded-full border-2 border-black bg-white dark:bg-gray-800 text-gray-700 dark:text-gray-200 shadow-[2px_2px_0px_0px_rgba(0,0,0,1)] hover:shadow-none hover:translate-x-[1px] hover:translate-y-[1px] transition-all"
  aria-label="Close modal"
>
  <X className="w-4 h-4 text-black dark:text-white" />
</button>

                  <div className="mb-6">
                    <span className="text-[10px] font-black uppercase tracking-widest text-emerald-600 bg-emerald-100 border-2 border-black px-3 py-1 rounded-lg mb-3 inline-block shadow-[2px_2px_0px_0px_rgba(0,0,0,1)]">
                      Step 1 of {showBudeeCarousel.amount < showBudeeCarousel.installment.monthlyAmount ? '3' : '2'}
                    </span>
                    <h2 className="text-xl font-black text-gray-900 dark:text-gray-100 leading-tight mb-1">Receive from {showBudeeCarousel.budeeName}</h2>
                    <p className="text-gray-500 dark:text-gray-400 text-xs font-bold uppercase tracking-widest">{showBudeeCarousel.installment.name}</p>
                  </div>

                  <form onSubmit={async (e) => {
                      e.preventDefault();
                      const form = e.currentTarget;
                      const formData = new FormData(form);
                      const amount = parseFloat(formData.get('amount') as string);
                      const date = formData.get('date') as string;
                      const destAccountId = formData.get('destAccountId') as string;
                      const receiptFile = formData.get('receipt') as File;
                      const submitBtn = form.querySelector('button[type="submit"]') as HTMLButtonElement;

                      try {
                        submitBtn.disabled = true; submitBtn.textContent = 'Processing...';

                        const { success, error, transaction } = await processBudeeTransaction({
                          installmentId: showBudeeCarousel.installment.id,
                          scheduleId: showBudeeCarousel.scheduleId,
                          budeeId: showBudeeCarousel.budeeId,
                          budeeName: showBudeeCarousel.budeeName,
                          accountId: destAccountId,
                          amount: Math.abs(amount),
                          date: combineDateWithCurrentTime(date),
                          transactionType: 'cash_in',
                          description: `${showBudeeCarousel.installment.name} - ${selectedMonth}`
                        });

                        if (!success) throw error;
                        if (receiptFile && receiptFile.size > 0 && transaction?.id) {
                          const { path } = await uploadTransactionReceipt(transaction.id, receiptFile);
                          if (path) await updateTransaction(transaction.id, { receipt_url: path });
                        }
                        
                        await reloadTransactions();
                        submitBtn.className = "w-full bg-gray-200 text-gray-500 border-2 border-black py-4 rounded-xl font-black text-sm uppercase tracking-wider transition-all";
                        submitBtn.textContent = 'Received! ✓';

                        // Transition to Step 2!
                        setShowBudeeCarousel(prev => prev ? {
                          ...prev,
                          hasUnappliedCollection: true,
                          totalCollected: amount,
                          collectionAccountId: destAccountId
                        } : null);

                        const container = document.getElementById('budee-carousel');
                        if (container && container.firstElementChild) {
                          setTimeout(() => container.scrollTo({ left: container.scrollLeft + (container.firstElementChild!.clientWidth + 24), behavior: 'smooth' }), 600);
                        }
                      } catch (err) {
                        alert('Failed to record collection.');
                        submitBtn.disabled = false; submitBtn.textContent = 'Log Collection';
                      }
                    }}
                    className="space-y-4 mt-auto"
                  >
                    <div>
                      <label className="block text-[9px] font-black text-gray-400 uppercase tracking-widest mb-1">Amount to Receive</label>
                      <div className="relative"><span className="absolute left-3 top-1/2 -translate-y-1/2 font-bold text-gray-400">₱</span><input required name="amount" type="number" step="0.01" defaultValue={showBudeeCarousel.amount.toFixed(2)} className="w-full bg-emerald-50 dark:bg-emerald-900/10 border-2 border-black rounded-xl p-3 pl-8 outline-none text-lg font-black text-emerald-700" /></div>
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className="block text-[9px] font-black text-gray-400 uppercase tracking-widest mb-1">Save Into</label>
                        <select required name="destAccountId" defaultValue={accounts.find(a => a.type === 'Debit')?.id || ''} className="w-full bg-gray-50 dark:bg-gray-800 border-2 border-black rounded-xl px-2.5 py-3 outline-none font-bold text-xs dark:text-gray-100">
                          {accounts.filter(a => a.type === 'Debit').map(acc => <option key={acc.id} value={acc.id}>{acc.bank}</option>)}
                        </select>
                      </div>
                      <div>
                        <label className="block text-[9px] font-black text-gray-400 uppercase tracking-widest mb-1">Date</label>
                        <input required name="date" type="date" defaultValue={getTodayIso()} className="w-full bg-gray-50 dark:bg-gray-800 border-2 border-black rounded-xl px-2.5 py-3 outline-none font-bold text-xs dark:text-gray-100" />
                      </div>
                    </div>
                    <div className="pt-2">
                      <button type="submit" className="w-full bg-emerald-500 text-white border-2 border-black py-4 rounded-xl font-black text-sm uppercase tracking-wider shadow-[4px_4px_0px_0px_rgba(0,0,0,1)] hover:shadow-none hover:translate-x-[2px] hover:translate-y-[2px] transition-all">Log Collection</button>
                    </div>
                  </form>
                </div>
              )}

              {/* 🟢 CARD 2: APPLY COLLECTED FUNDS */}
              {showBudeeCarousel.hasUnappliedCollection && !(showBudeeCarousel as any).collectionApplied && (
                <div 
                  className="w-[85vw] sm:w-[24rem] shrink-0 snap-center bg-white dark:bg-gray-900 rounded-[2rem] p-6 sm:p-8 border-4 border-black shadow-[8px_8px_0px_0px_rgba(0,0,0,1)] relative flex flex-col transition-all duration-300 ease-out"
                  style={{ transform: 'scale(1)', opacity: 1 }}
                >
                  {/* 🟢 TUCKED INSIDE CLOSE BUTTON */}
<button 
  type="button"
  onClick={() => setShowBudeeCarousel(null)}
  className="absolute top-5 right-5 z-20 flex items-center justify-center w-8 h-8 rounded-full border-2 border-black bg-white dark:bg-gray-800 text-gray-700 dark:text-gray-200 shadow-[2px_2px_0px_0px_rgba(0,0,0,1)] hover:shadow-none hover:translate-x-[1px] hover:translate-y-[1px] transition-all"
  aria-label="Close modal"
>
  <X className="w-4 h-4 text-black dark:text-white" />
</button>

                  <div className="mb-4">
                    <span className="text-[10px] font-black uppercase tracking-widest text-indigo-600 bg-indigo-100 border-2 border-black px-3 py-1 rounded-lg mb-3 inline-block shadow-[2px_2px_0px_0px_rgba(0,0,0,1)]">
                      Step 2 of {showBudeeCarousel.totalCollected! < showBudeeCarousel.installment.monthlyAmount ? '3' : '2'}
                    </span>
                    <h2 className="text-xl font-black text-gray-900 dark:text-gray-100 leading-tight mb-1">Apply Collection</h2>
                    <p className="text-gray-500 dark:text-gray-400 text-xs font-bold uppercase tracking-widest">{showBudeeCarousel.installment.name}</p>
                  </div>

                  <div className="mb-4 bg-indigo-50 border-2 border-indigo-400 p-4 rounded-xl shadow-[2px_2px_0px_0px_rgba(0,0,0,1)]">
                    <p className="text-xs font-medium text-indigo-900 leading-relaxed">
                      First, apply the <strong>{formatCurrency(showBudeeCarousel.totalCollected || 0)}</strong> you collected to the schedule.
                    </p>
                  </div>

                  <form onSubmit={async (e) => {
                      e.preventDefault();
                      const form = e.currentTarget;
                      const sourceAccountId = (form.elements.namedItem('sourceAccountId') as HTMLSelectElement).value;
                      const date = (form.elements.namedItem('date') as HTMLInputElement).value;
                      const submitBtn = form.querySelector('button[type="submit"]') as HTMLButtonElement;

                      const collected = showBudeeCarousel.totalCollected || 0;
                      const targetAmt = showBudeeCarousel.installment.monthlyAmount;

                      // 🟢 QUICK BALANCE CHECK
                      const selectedAcc = accounts.find(a => a.id === sourceAccountId);
                      if (selectedAcc && (selectedAcc.balance || 0) < collected) {
                        alert(`Overdraft prevented! ${selectedAcc.bank} only has ${formatCurrency(selectedAcc.balance || 0)}. Please select the exact account that received the ${formatCurrency(collected)} in Step 1.`);
                        return;
                      }

                      try {
                        submitBtn.disabled = true; submitBtn.textContent = 'Processing...';
                        const txName = `${showBudeeCarousel.installment.name} - ${selectedMonth} (Collected)`;

                        // 1. 🟢 RAW API CALL: category_id completely removed!
                        const res = await createTransaction({
                          name: txName, 
                          date: combineDateWithCurrentTime(date), 
                          amount: collected, 
                          payment_method_id: sourceAccountId, 
                          transaction_type: 'payment',
                          payment_schedule_id: showBudeeCarousel.scheduleId, // 🟢 FIX: Stamp the Schedule ID!
                          notes: `Budget Timing: ${selectedTiming}`
                        } as any);
                        
                        if (res.error) throw res.error;

                        // 2. Sync Schedule status
                        try {
                          await recordPaymentViaTransaction(showBudeeCarousel.scheduleId, {
                            transactionName: txName, amountPaid: collected, datePaid: date, accountId: sourceAccountId, expectedAmount: targetAmt
                          });
                        } catch (schedErr) {
                          console.warn("Step 2 Schedule sync suppressed (Safe):", schedErr);
                        }

                        // 3. Offset Credit Card
                        const linkedAccountId = showBudeeCarousel.installment.accountId || (showBudeeCarousel.installment as any).account_id;
                        const linkedAccount = accounts.find(a => a.id === linkedAccountId);
                        if (linkedAccount && (linkedAccount.type === 'Credit' || linkedAccount.classification === 'Credit Card')) {
                            await createTransaction({
                              name: txName, 
                              date: combineDateWithCurrentTime(date), 
                              amount: -Math.abs(collected), 
                              payment_method_id: linkedAccount.id, 
                              transaction_type: 'credit_payment', 
                              related_transaction_id: res.data?.id, 
                              // 🟢 FIX: Removed payment_schedule_id
                              notes: null
                            } as any);
                        }
                        
                        

                        if (onUpdateInstallment) await onUpdateInstallment({ ...showBudeeCarousel.installment, paidAmount: (showBudeeCarousel.installment.paidAmount || 0) + collected });
                        await reloadTransactions();
                        await reloadPaymentSchedules();

                        submitBtn.className = "w-full bg-gray-200 text-gray-500 border-2 border-black py-4 rounded-xl font-black text-sm uppercase tracking-wider transition-all";
                        submitBtn.textContent = 'Applied! ✓';

                        // 🟢 TRIGGER STEP 3 IF PARTIAL!
                        if (collected < targetAmt) {
                          setTimeout(() => {
                            setShowBudeeCarousel(prev => prev ? { ...prev, collectionApplied: true } as any : null);
                            const container = document.getElementById('budee-carousel');
                            if (container && container.lastElementChild) {
                              setTimeout(() => container.scrollTo({ left: container.scrollWidth, behavior: 'smooth' }), 100);
                            }
                          }, 1000);
                        } else {
                          setTimeout(() => setShowBudeeCarousel(null), 1000);
                        }
                      } catch (err: any) {
                        console.error(err);
                        alert(`Failed to apply funds: ${err.message || 'Server rejected the transaction.'}`);
                        submitBtn.disabled = false; submitBtn.textContent = 'Apply Funds';
                      }
                    }}
                    className="space-y-4 mt-auto"
                  >


                    <div>
                      <label className="block text-[9px] font-black text-gray-400 uppercase tracking-widest mb-1">Amount to Apply</label>
                      <div className="relative">
                        <span className="absolute left-3 top-1/2 -translate-y-1/2 font-bold text-gray-400">₱</span>
                        <input disabled type="number" value={(showBudeeCarousel.totalCollected || 0).toFixed(2)} className="w-full bg-gray-100 dark:bg-gray-800 border-2 border-gray-300 dark:border-gray-700 rounded-xl p-3 pl-8 outline-none text-lg font-black text-gray-500" />
                      </div>
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className="block text-[9px] font-black text-gray-400 uppercase tracking-widest mb-1">Apply From</label>
                        <select required name="sourceAccountId" defaultValue={showBudeeCarousel.collectionAccountId || accounts.find(a => a.type === 'Debit')?.id || ''} className="w-full bg-gray-50 dark:bg-gray-800 border-2 border-black rounded-xl px-2.5 py-3 outline-none font-bold text-xs dark:text-gray-100">
                          {accounts.filter(a => a.type === 'Debit').map(acc => <option key={acc.id} value={acc.id}>{acc.bank}</option>)}
                        </select>
                      </div>
                      <div>
                        <label className="block text-[9px] font-black text-gray-400 uppercase tracking-widest mb-1">Date</label>
                        <input required name="date" type="date" defaultValue={getTodayIso()} className="w-full bg-gray-50 dark:bg-gray-800 border-2 border-black rounded-xl px-2.5 py-3 outline-none font-bold text-xs dark:text-gray-100" />
                      </div>
                    </div>
                    <div className="pt-2">
                      <button type="submit" className="w-full bg-indigo-600 text-white border-2 border-black py-4 rounded-xl font-black text-sm uppercase tracking-wider shadow-[4px_4px_0px_0px_rgba(0,0,0,1)] hover:shadow-none hover:translate-x-[2px] hover:translate-y-[2px] transition-all">Apply Funds</button>
                    </div>
                  </form>
                </div>
              )}

                            {/* 🟢 CARD 3: TOP-UP (Only shown if partial collection was applied in Step 2!) */}
                            {(showBudeeCarousel as any).collectionApplied && (
                <div 
                  className="w-[85vw] sm:w-[24rem] shrink-0 snap-center bg-white dark:bg-gray-900 rounded-[2rem] p-6 sm:p-8 border-4 border-black shadow-[8px_8px_0px_0px_rgba(0,0,0,1)] relative flex flex-col transition-all duration-300 ease-out" 
                  style={{ transform: 'scale(1)', opacity: 1 }}
                >
                  {/* 🟢 TUCKED INSIDE CLOSE BUTTON */}
<button 
  type="button"
  onClick={() => setShowBudeeCarousel(null)}
  className="absolute top-5 right-5 z-20 flex items-center justify-center w-8 h-8 rounded-full border-2 border-black bg-white dark:bg-gray-800 text-gray-700 dark:text-gray-200 shadow-[2px_2px_0px_0px_rgba(0,0,0,1)] hover:shadow-none hover:translate-x-[1px] hover:translate-y-[1px] transition-all"
  aria-label="Close modal"
>
  <X className="w-4 h-4 text-black dark:text-white" />
</button>

                  <div className="mb-4">
                    <span className="text-[10px] font-black uppercase tracking-widest text-orange-600 bg-orange-100 border-2 border-black px-3 py-1 rounded-lg mb-3 inline-block shadow-[2px_2px_0px_0px_rgba(0,0,0,1)]">
                      Step 3 of 3
                    </span>
                    <h2 className="text-xl font-black text-gray-900 dark:text-gray-100 leading-tight mb-1">Settle Balance</h2>
                    <p className="text-gray-500 dark:text-gray-400 text-xs font-bold uppercase tracking-widest">{showBudeeCarousel.installment.name}</p>
                  </div>

                  <div className="mb-4 bg-orange-50 border-2 border-orange-400 p-4 rounded-xl shadow-[2px_2px_0px_0px_rgba(0,0,0,1)]">
                     <p className="text-xs font-medium text-orange-900 leading-relaxed">
                       You are short by <strong>{formatCurrency(showBudeeCarousel.installment.monthlyAmount - (showBudeeCarousel.totalCollected || 0))}</strong>. Top-up to fully clear this schedule.
                     </p>
                  </div>

                  <form onSubmit={async (e) => {
                      e.preventDefault();
                      const form = e.currentTarget;
                      const sourceAccountId = (form.elements.namedItem('sourceAccountId') as HTMLSelectElement).value;
                      const date = (form.elements.namedItem('date') as HTMLInputElement).value;
                      const submitBtn = form.querySelector('button[type="submit"]') as HTMLButtonElement;

                      const amount = parseFloat((form.elements.namedItem('amount') as HTMLInputElement).value);

                      // 🟢 QUICK BALANCE CHECK
                      const selectedAcc = accounts.find(a => a.id === sourceAccountId);
                      if (selectedAcc && (selectedAcc.balance || 0) < amount) {
                        alert(`Not enough funds in ${selectedAcc.bank}. Please choose another account.`);
                        return;
                      }

                      try {
                        submitBtn.disabled = true; submitBtn.textContent = 'Processing...';
                        const txName = `${showBudeeCarousel.installment.name} - ${selectedMonth} (Top-up)`;

                      // 🟢 RAW API CALL: category_id completely removed!
                      const res = await createTransaction({
                        name: txName, 
                        date: combineDateWithCurrentTime(date), 
                        amount: amount, 
                        payment_method_id: sourceAccountId, 
                        transaction_type: 'payment',
                        payment_schedule_id: showBudeeCarousel.scheduleId, // 🟢 FIX: Stamp the Schedule ID!
                        notes: `Budget Timing: ${selectedTiming} - Partial Top-up`
                      } as any);
                      
                      if (res.error) throw res.error;

                      try {
                        await recordPaymentViaTransaction(showBudeeCarousel.scheduleId, {
                          transactionName: txName, amountPaid: amount, datePaid: date, accountId: sourceAccountId, expectedAmount: showBudeeCarousel.installment.monthlyAmount
                        });
                      } catch (schedErr) {
                        console.warn("Schedule sync suppressed (Safe):", schedErr);
                      }

                      const linkedAccountId = showBudeeCarousel.installment.accountId || (showBudeeCarousel.installment as any).account_id;
                      const linkedAccount = accounts.find(a => a.id === linkedAccountId);
                      if (linkedAccount && (linkedAccount.type === 'Credit' || linkedAccount.classification === 'Credit Card')) {
                        await createTransaction({
                            name: txName, 
                            date: combineDateWithCurrentTime(date), 
                            amount: -Math.abs(amount), 
                            payment_method_id: linkedAccount.id, 
                            transaction_type: 'credit_payment', 
                            related_transaction_id: res.data?.id, 
                            notes: null
                        } as any);
                      }
                       

                        if (onUpdateInstallment) await onUpdateInstallment({ ...showBudeeCarousel.installment, paidAmount: (showBudeeCarousel.installment.paidAmount || 0) + amount });
                        
                        await reloadTransactions();
                        await reloadPaymentSchedules();

                        submitBtn.className = "w-full bg-gray-200 text-gray-500 border-2 border-black py-4 rounded-xl font-black text-sm uppercase tracking-wider transition-all";
                        submitBtn.textContent = 'Settled! ✓';
                        setTimeout(() => setShowBudeeCarousel(null), 1000);
                      } catch (err: any) {
                        console.error(err);
                        alert(`Failed to settle balance: ${err.message || 'Server rejected the transaction.'}`);
                        submitBtn.disabled = false; submitBtn.textContent = 'Settle Balance';
                      }
                    }}
                    className="space-y-4 mt-auto"
                  >

                    <div>
                      <label className="block text-[9px] font-black text-gray-400 uppercase tracking-widest mb-1">Top-up Amount</label>
                      <div className="relative">
                        <span className="absolute left-3 top-1/2 -translate-y-1/2 font-bold text-gray-400">₱</span>
                        <input required name="amount" type="number" step="0.01" defaultValue={(showBudeeCarousel.installment.monthlyAmount - (showBudeeCarousel.totalCollected || 0)).toFixed(2)} className="w-full bg-orange-50 dark:bg-orange-900/10 border-2 border-orange-300 rounded-xl p-3 pl-8 outline-none text-lg font-black text-orange-700" />
                      </div>
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className="block text-[9px] font-black text-gray-400 uppercase tracking-widest mb-1">Top-up From</label>
                        <select required name="sourceAccountId" defaultValue={accounts.find(a => a.type === 'Debit')?.id || ''} className="w-full bg-gray-50 dark:bg-gray-800 border-2 border-black rounded-xl px-2.5 py-3 outline-none font-bold text-xs dark:text-gray-100">
                          {accounts.filter(a => a.type === 'Debit').map(acc => <option key={acc.id} value={acc.id}>{acc.bank}</option>)}
                        </select>
                      </div>
                      <div>
                        <label className="block text-[9px] font-black text-gray-400 uppercase tracking-widest mb-1">Date</label>
                        <input required name="date" type="date" defaultValue={getTodayIso()} className="w-full bg-gray-50 dark:bg-gray-800 border-2 border-black rounded-xl px-2.5 py-3 outline-none font-bold text-xs dark:text-gray-100" />
                      </div>
                    </div>
                    <div className="pt-2">
                      <button type="submit" className="w-full bg-orange-500 text-white border-2 border-black py-4 rounded-xl font-black text-sm uppercase tracking-wider shadow-[4px_4px_0px_0px_rgba(0,0,0,1)] hover:shadow-none hover:translate-x-[2px] hover:translate-y-[2px] transition-all">Settle Balance</button>
                    </div>
                  </form>
                </div>
              )}

              {/* 🟢 SCENARIO 3: REIMBURSE SAVINGS */}
              {showBudeeCarousel.direction === 'reimburse' && (
                
                <div className="w-[85vw] sm:w-[24rem] shrink-0 snap-center bg-white dark:bg-gray-900 rounded-[2rem] p-6 sm:p-8 border-4 border-black shadow-[8px_8px_0px_0px_rgba(0,0,0,1)] relative flex flex-col transition-all duration-300 ease-out" style={{ transform: 'scale(1)', opacity: 1 }}>
                  {/* 🟢 TUCKED INSIDE CLOSE BUTTON */}
<button 
  type="button"
  onClick={() => setShowBudeeCarousel(null)}
  className="absolute top-5 right-5 z-20 flex items-center justify-center w-8 h-8 rounded-full border-2 border-black bg-white dark:bg-gray-800 text-gray-700 dark:text-gray-200 shadow-[2px_2px_0px_0px_rgba(0,0,0,1)] hover:shadow-none hover:translate-x-[1px] hover:translate-y-[1px] transition-all"
  aria-label="Close modal"
>
  <X className="w-4 h-4 text-black dark:text-white" />
</button>

                  <div className="mb-6">
                    <span className="text-[10px] font-black uppercase tracking-widest text-blue-600 bg-blue-100 border-2 border-black px-3 py-1 rounded-lg mb-3 inline-block shadow-[2px_2px_0px_0px_rgba(0,0,0,1)]">Reimburse</span>
                    <h2 className="text-xl font-black text-gray-900 dark:text-gray-100 leading-tight mb-1">Pay Back Savings</h2>
                    <p className="text-gray-500 text-xs font-bold uppercase tracking-widest">For {showBudeeCarousel.installment.name}</p>
                  </div>
                  
                  <form onSubmit={async (e) => {
                      e.preventDefault();
                      const form = e.currentTarget;
                      const sourceAccountId = (form.elements.namedItem('sourceAccountId') as HTMLSelectElement).value;
                      const submitBtn = form.querySelector('button[type="submit"]') as HTMLButtonElement;
                      try {
                        submitBtn.disabled = true; submitBtn.textContent = 'Transferring...';
                        
                        await createTransfer(
                          sourceAccountId,
                          showBudeeCarousel.collectionAccountId || '',
                          showBudeeCarousel.amount,
                          combineDateWithCurrentTime(getTodayIso()),
                          0
                        );

                        if (showBudeeCarousel.scheduleId) {
                          await recordPaymentViaTransaction(showBudeeCarousel.scheduleId, {
                             transactionName: `Reimbursed Savings for ${showBudeeCarousel.installment.name}`,
                             amountPaid: showBudeeCarousel.amount,
                             datePaid: getTodayIso(),
                             accountId: sourceAccountId,
                             expectedAmount: showBudeeCarousel.amount
                          });
                       }

                          // 🟢 MAGIC FIX: Destroy the "Fronted" tag on the original transaction so it drops to Settled!
                          if (showBudeeCarousel.frontedTxId) {
                          await updateTransaction(showBudeeCarousel.frontedTxId, { notes: `Budget Timing: ${selectedTiming}` });
                      }
                      
                      // 🟢 Also update the main installment progress bar so everything syncs beautifully
                      if (onUpdateInstallment) {
                          await onUpdateInstallment({ ...showBudeeCarousel.installment, paidAmount: (showBudeeCarousel.installment.paidAmount || 0) + showBudeeCarousel.amount });
                      }
                    
                        
                        await reloadTransactions();
                        await reloadPaymentSchedules();
                        submitBtn.textContent = 'Reimbursed! ✓';
                        setTimeout(() => setShowBudeeCarousel(null), 1000);
                      } catch (err) {
                        alert('Transfer failed.');
                        submitBtn.disabled = false; submitBtn.textContent = 'Reimburse Savings';
                      }
                  }} className="space-y-4 mt-auto">
                    <div className="bg-blue-50 border-2 border-blue-400 p-3 rounded-xl shadow-[2px_2px_0px_0px_rgba(0,0,0,1)]">
                       {/* 🟢 Ensures amounts don't cause silent crashes */}
                       <p className="text-xs font-medium text-blue-900 leading-relaxed">Transfer <strong>₱{Number(showBudeeCarousel.amount || 0).toLocaleString(undefined, {minimumFractionDigits: 2})}</strong> back to the account you borrowed from.</p>
                    </div>
                    <div>
                      <label className="block text-[9px] font-black text-gray-400 uppercase tracking-widest mb-1">Reimburse From</label>
                      <select required name="sourceAccountId" defaultValue={accounts.find(a => a.type === 'Debit' && a.id !== showBudeeCarousel.collectionAccountId)?.id || ''} className="w-full bg-gray-50 border-2 border-black rounded-xl px-2.5 py-3 outline-none font-bold text-xs">
                        {accounts.filter(a => a.type === 'Debit' && a.id !== showBudeeCarousel.collectionAccountId).map(acc => <option key={acc.id} value={acc.id}>{acc.bank}</option>)}
                      </select>
                    </div>
                    <div className="pt-2">
                      <button type="submit" className="w-full bg-blue-600 text-white border-2 border-black py-4 rounded-xl font-black text-sm uppercase tracking-wider shadow-[4px_4px_0px_0px_rgba(0,0,0,1)] hover:translate-x-[2px] hover:translate-y-[2px] hover:shadow-none transition-all">Reimburse Savings</button>
                    </div>
                  </form>
                </div>
              
              )}


            </div>
          </div>
        </div>
        </Portal>
      )}

      {creditInfoModal && (
<Portal> 
        <div className="fixed inset-0 z-[200] flex items-center justify-center p-4 bg-black/60 backdrop-blur-md animate-in fade-in" onClick={() => setCreditInfoModal(null)}>
          <div className="bg-white dark:bg-gray-900 rounded-2xl w-full max-w-sm p-6 border-4 border-black shadow-[4px_4px_0px_0px_rgba(0,0,0,1)] relative animate-in zoom-in-95 max-h-[80vh] overflow-y-auto" onClick={e => e.stopPropagation()}>
          <button 
          type="button"
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            setCreditInfoModal(null);
          }}
          className="absolute top-5 right-5 z-30 flex items-center justify-center w-8 h-8 rounded-full border-2 border-black bg-white dark:bg-gray-800 text-gray-700 dark:text-gray-200 shadow-[2px_2px_0px_0px_rgba(0,0,0,1)] hover:shadow-none hover:translate-x-[1px] hover:translate-y-[1px] transition-all cursor-pointer pointer-events-auto"
          aria-label="Close modal"
        >
          <X className="w-4 h-4 text-black dark:text-white" />
        </button>
            <h2 className="text-xl font-black text-gray-900 dark:text-gray-100 mb-1">{creditInfoModal.account.bank}</h2>
            <p className="text-gray-500 dark:text-gray-400 text-xs mb-4">Payment History — {selectedMonth} {selectedYear}</p>
            
            <div className="space-y-2">
              <div className="p-4 bg-purple-50 dark:bg-purple-900/20 rounded-xl border-2 border-black mb-4">
                <div className="flex justify-between items-center mb-2 pb-2 border-b-2 border-black/10">
                  <p className="text-[10px] font-black text-purple-700 uppercase">Frozen Target</p>
                  <p className="text-sm font-black text-purple-700">{formatCurrency(getFrozenCycleAmount(creditInfoModal.account))}</p>
                </div>
                <div className="flex justify-between items-center mb-2 pb-2 border-b-2 border-black/10">
                  <p className="text-[10px] font-black text-purple-700 uppercase">Remaining to Pay</p>
                  <p className="text-sm font-black text-purple-700">{formatCurrency(getRemainingCycleAmount(creditInfoModal.account))}</p>
                </div>
                <div className="flex justify-between items-center">
                  <p className="text-[10px] font-black text-gray-500 uppercase">Total Live Balance</p>
                  <p className="text-lg font-black text-gray-500">{formatCurrency(calculateCurrentBalance(creditInfoModal.account))}</p>
                </div>
              </div>

              <div className="space-y-2">
                <p className="text-[9px] font-black text-gray-400 uppercase tracking-widest">Recent Payments</p>
                {transactions
                  .filter(tx => tx.payment_method_id === creditInfoModal.account.id && tx.transaction_type === 'credit_payment' && new Date(tx.date).getMonth() === MONTHS.indexOf(selectedMonth) && new Date(tx.date).getFullYear() === selectedYear)
                  .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime())
                  .map(tx => (
                    <div key={tx.id} className="flex justify-between items-center bg-gray-50 dark:bg-gray-800 p-3 rounded-lg border border-black/10">
                      <div>
                        <p className="text-xs font-bold text-gray-900 dark:text-gray-100">{tx.name}</p>
                        <p className="text-[10px] text-gray-500">{new Date(tx.date).toLocaleDateString()}</p>
                      </div>
                      <div className="flex items-center space-x-3">
                        <span className="text-xs font-black text-red-600">{formatCurrency(Math.abs(tx.amount))}</span>
                        <PinProtectedAction featureId="transaction_deletions" onVerified={async () => { 
                          try { 
                            await handleDeleteTransactionPair(tx.id); 
                            await reloadTransactions(); 
                            await reloadPaymentSchedules();
                            if (onTransactionDeleted) onTransactionDeleted(); 
                          } catch { 
                            alert('Error deleting transaction pair.'); 
                          } 
                        }} actionLabel="Delete Record">
                          <button onClick={(e) => e.preventDefault()} className="text-gray-400 hover:text-red-600 p-1 rounded-lg hover:bg-red-50"><Trash2 className="w-4 h-4" /></button>
                        </PinProtectedAction>

                      </div>
                    </div>
                  ))}
              </div>
            </div>
          </div>
        </div>
        </Portal>
      )}

      {/* Smart Rollover Prompt Modal for Budget Page */}
      {rolloverPrompt.show && (
        <div className="fixed inset-0 z-[2000] flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm animate-in fade-in">
          <div className="bg-[#fff7e8] dark:bg-gray-900 rounded-[2rem] border-[4px] border-black w-full max-w-md p-8 shadow-[10px_10px_0px_0px_rgba(0,0,0,1)] relative flex flex-col text-center">
            
            <div className="mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-2xl border-[3px] border-black bg-purple-200 text-purple-700 shadow-[4px_4px_0px_0px_rgba(0,0,0,1)]">
              <span className="text-2xl font-black">💸</span>
            </div>
            
            <h2 className="mb-2 text-2xl font-black uppercase tracking-tight text-gray-900 dark:text-gray-100">
              Partial Payment Detected
            </h2>
            
            <p className="mb-6 text-sm font-medium leading-relaxed text-gray-600 dark:text-gray-400">
              You still have a remaining balance of <strong className="text-red-600 dark:text-red-400">{formatCurrency(rolloverPrompt.remainingBalance)}</strong> on your {rolloverPrompt.accountName}. Would you like to roll this over and apply the monthly finance charge?
            </p>

            <div className="flex flex-col gap-3 sm:flex-row">
            <button 
                onClick={() => {
                  localStorage.setItem(`pending_rollover_${rolloverPrompt.accountId}`, JSON.stringify({
                    remainingBalance: rolloverPrompt.remainingBalance,
                    interestRate: rolloverPrompt.interestRate, // 🟢 ADD THIS LINE
                    timestamp: new Date().toISOString()
                  }));
                  setRolloverPrompt(prev => ({ ...prev, show: false }));
                }}
                className="flex-1 rounded-2xl border-[3px] border-black bg-white dark:bg-gray-800 py-4 text-xs font-black uppercase tracking-widest text-gray-600 dark:text-gray-300 shadow-[4px_4px_0px_0px_rgba(0,0,0,1)] hover:translate-x-[2px] hover:translate-y-[2px] hover:shadow-none transition-all"
              >
                Later
              </button>

              
              <button 
                onClick={async () => {
                  const interestAmount = rolloverPrompt.remainingBalance * (rolloverPrompt.interestRate / 100);
                  
                  await createTransaction({
                    name: 'Finance Charge (Interest)',
                    date: combineDateWithCurrentTime(getTodayIso()),
                    amount: interestAmount,
                    payment_method_id: rolloverPrompt.accountId,
                    transaction_type: 'payment',
                    notes: 'Automated rollover finance charge'
                  } as any);

                  localStorage.removeItem(`pending_rollover_${rolloverPrompt.accountId}`);
                  setRolloverPrompt(prev => ({ ...prev, show: false }));
                  await reloadTransactions();
                }}
                className="flex-1 rounded-2xl border-[3px] border-black bg-purple-500 py-4 text-xs font-black uppercase tracking-widest text-white shadow-[4px_4px_0px_0px_rgba(0,0,0,1)] hover:translate-x-[2px] hover:translate-y-[2px] hover:shadow-none transition-all"
              >
                Yep!
              </button>
            </div>
          </div>
        </div>
      )}

            {/* 🟢 CATEGORY BREAKDOWN MODAL */}
            {summaryBreakdownModal && (
              <Portal> 
        <div className="fixed inset-0 z-[200] flex items-center justify-center p-4 bg-black/60 backdrop-blur-md animate-in fade-in" onClick={() => setSummaryBreakdownModal(null)}>
          <div className="bg-white dark:bg-gray-900 rounded-3xl w-full max-w-sm p-6 border-4 border-black shadow-[6px_6px_0px_0px_rgba(0,0,0,1)] relative flex flex-col max-h-[80vh]" onClick={e => e.stopPropagation()}>
          <button 
          type="button"
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            setSummaryBreakdownModal(null);
          }}
          className="absolute top-5 right-5 z-30 flex items-center justify-center w-8 h-8 rounded-full border-2 border-black bg-white dark:bg-gray-800 text-gray-700 dark:text-gray-200 shadow-[2px_2px_0px_0px_rgba(0,0,0,1)] hover:shadow-none hover:translate-x-[1px] hover:translate-y-[1px] transition-all cursor-pointer pointer-events-auto"
          aria-label="Close modal"
        >
          <X className="w-4 h-4 text-black dark:text-white" />
        </button>

            
            <h2 className="text-xl font-black text-gray-900 dark:text-gray-100 leading-none">{summaryBreakdownModal.category}</h2>
            <p className="text-[10px] text-gray-500 dark:text-gray-400 uppercase tracking-widest font-black mt-1 mb-6">Category Breakdown</p>

            <div className="overflow-y-auto flex-1 pr-1 space-y-3 pb-4">
              {summaryBreakdownModal.breakdown.length === 0 ? (
                <div className="text-center py-6 text-gray-400 italic text-sm">No active items</div>
              ) : (
                summaryBreakdownModal.breakdown.map(item => {
                  const hasSubItems = item.subItems && item.subItems.length > 0;
                  const isExpanded = expandedBreakdownIds.has(item.id);
                  
                  return (
                    <div key={item.id} className="bg-gray-50 dark:bg-gray-800/50 rounded-xl border-2 border-black/10 overflow-hidden transition-all">
                      {/* PARENT ROW */}
                      <div 
                        onClick={() => {
                          if (hasSubItems) {
                            setExpandedBreakdownIds(prev => {
                              const next = new Set(prev);
                              if (next.has(item.id)) next.delete(item.id); else next.add(item.id);
                              return next;
                            });
                          }
                        }}
                        className={`flex justify-between items-center p-3 ${hasSubItems ? 'cursor-pointer hover:bg-gray-100 dark:hover:bg-gray-800' : ''}`}
                      >
                        <div className="flex-1 min-w-0 pr-4 flex items-center gap-2">
                          {hasSubItems && (
                            <ChevronDown className={`w-4 h-4 shrink-0 text-gray-400 transition-transform duration-300 ${isExpanded ? 'rotate-180' : ''}`} />
                          )}
                          <div className="flex-1 min-w-0">
                            <p className="text-sm font-bold text-gray-900 dark:text-gray-100 truncate">{item.name}</p>
                            <p className="text-[9px] text-gray-500 uppercase tracking-widest font-black mt-0.5">{item.type}</p>
                          </div>
                        </div>
                        <span className="text-sm font-black text-indigo-600 shrink-0">
                          {formatCurrency(item.amount)}
                        </span>
                      </div>
                      
                      {/* NESTED ACCORDION CONTENT */}
                      <div className={`transition-all duration-300 ease-in-out overflow-hidden ${isExpanded && hasSubItems ? 'max-h-[500px] opacity-100 border-t border-gray-200 dark:border-gray-700' : 'max-h-0 opacity-0 border-t-0'}`}>
                        <div className="bg-white dark:bg-gray-900/50 p-3 space-y-2.5">
                          {item.subItems?.map(sub => (
                            <div key={sub.id} className="flex justify-between items-center pl-2 pr-1">
                              <div className="flex items-center gap-2 min-w-0 pr-3">
                                <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${sub.id.includes('-base') ? 'bg-purple-400' : 'bg-blue-400'}`} />
                                <span className="text-xs font-bold text-gray-600 dark:text-gray-400 truncate">{sub.name}</span>
                              </div>
                              <span className="text-xs font-black text-gray-900 dark:text-gray-100 shrink-0">
                                {formatCurrency(sub.amount)}
                              </span>
                            </div>
                          ))}
                          {item.reimbursableItems?.length > 0 && (
                            <div className="mt-3 pt-3 border-t-2 border-dashed border-blue-200 dark:border-blue-800">
                              <p className="text-[10px] font-black uppercase tracking-widest text-blue-700 dark:text-blue-300 mb-2">
                                Reimbursable (Owed to Me)
                              </p>
                              <div className="space-y-2">
                                {item.reimbursableItems?.map(reimbursable => (
                                  <div key={reimbursable.id} className="flex justify-between items-center pl-2 pr-1">
                                    <div className="flex items-center gap-2 min-w-0 pr-3">
                                      <span className="w-1.5 h-1.5 rounded-full shrink-0 bg-blue-500" />
                                      <span className="text-xs font-bold text-blue-700 dark:text-blue-300 truncate">{reimbursable.name}</span>
                                    </div>
                                    <span className="text-xs font-black text-blue-800 dark:text-blue-200 shrink-0">
                                      {formatCurrency(reimbursable.amount)}
                                    </span>
                                  </div>
                                ))}
                              </div>
                            </div>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            <div className="mt-2 pt-4 border-t-4 border-black flex justify-between items-center bg-indigo-50/50 dark:bg-indigo-900/10 -mx-6 -mb-6 px-6 py-4 rounded-b-2xl">
               <span className="text-xs font-black uppercase tracking-widest text-indigo-900 dark:text-indigo-200">Total</span>
               <span className="text-xl font-black text-indigo-600 dark:text-indigo-400">
                 {formatCurrency(summaryBreakdownModal.total)}
               </span>
            </div>
          </div>
        </div>
        </Portal>
      )}

            {/* 🟢 TRANSACTION DETAILS MODAL */}
            {selectedTx && (() => {
        const pm = accounts.find(a => a.id === selectedTx.payment_method_id);
        const linkedTransferTx = selectedTx.transaction_type === 'transfer' && selectedTx.related_transaction_id
          ? transactions.find(t => t.id === selectedTx.related_transaction_id)
          : null;
        const linkedTransferAccount = linkedTransferTx
          ? accounts.find(a => a.id === linkedTransferTx.payment_method_id)
          : null;
        
        const transferAccountLabel = selectedTx.transaction_type === 'transfer'
          ? (Number(selectedTx.amount || 0) > 0 ? 'To Account' : 'From Account')
          : null;
          
        const transferAccountValue = linkedTransferAccount
          ? linkedTransferAccount.bank
          : linkedTransferTx?.payment_method_id || 'N/A';

        // 🟢 Bulletproof Date Parsers
        const safeDate = selectedTx.date ? new Date(selectedTx.date) : null;
        const displayDate = safeDate && !isNaN(safeDate.getTime()) 
          ? safeDate.toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' }) 
          : 'Unknown Date';
        const displayTime = safeDate && !isNaN(safeDate.getTime()) 
          ? safeDate.toLocaleTimeString() 
          : '';
          
        return (
          <Portal>
            <div className="fixed inset-0 z-[3000] flex items-center justify-center p-2 sm:p-4 bg-black/60 backdrop-blur-md" onClick={() => setSelectedTx(null)}>
              <div className="w-full max-w-md bg-white dark:bg-gray-900 border-4 border-black rounded-2xl shadow-2xl sm:shadow-[8px_8px_0px_0px_rgba(0,0,0,1)] p-6 md:p-8 relative transition-all flex flex-col max-h-[95vh]" onClick={e => e.stopPropagation()}>
                <div className='flex-shrink-0'>
                  <button
                    onClick={() => setSelectedTx(null)}
                    className="absolute top-4 right-4 text-gray-400 hover:text-gray-700 p-2 rounded-full hover:bg-gray-100 transition-colors"
                  >
                    <X className="w-5 h-5" />
                  </button>
                  <h2 className="text-2xl font-black text-gray-900 dark:text-gray-200 mb-6">Transaction Details</h2>
                </div>
                <div className="flex-1 overflow-y-auto overflow-x-hidden pr-2 -mr-2">
                  <dl className="space-y-4 mb-6">
                    <div className="flex justify-between">
                      <dt className="text-[10px] font-black text-gray-400 uppercase tracking-widest self-center">Name</dt>
                      <dd className="text-sm font-bold text-gray-900 dark:text-gray-100 flex items-center">
                        {selectedTx.name || 'Unnamed Transaction'}
                        {selectedTx.transaction_type === 'income' && (
                          <span className="ml-2 inline-flex items-center bg-emerald-100 dark:bg-emerald-900/30 text-emerald-700 dark:text-emerald-400 border border-emerald-300 dark:border-emerald-700 px-2 py-0.5 rounded-lg text-[9px] font-black uppercase tracking-widest shadow-[1px_1px_0px_0px_rgba(0,0,0,0.1)]">
                            Income
                          </span>
                        )}
                      </dd>
                    </div>
                    <div className="flex justify-between">
                      <dt className="text-[10px] font-black text-gray-400 uppercase tracking-widest self-center">Date</dt>
                      <dd className="text-sm text-gray-900 dark:text-gray-100">
                        {displayDate}
                        {displayTime && <span className="ml-2 text-xs text-gray-400">{displayTime}</span>}
                      </dd>
                    </div>
                    <div className="flex justify-between">
                      <dt className="text-[10px] font-black text-gray-400 uppercase tracking-widest self-center">Amount</dt>
                      <dd className={`text-sm font-bold ${Number(selectedTx.amount || 0) > 0 ? 'text-red-600' : 'text-green-600'}`}>
                        {formatCurrency(-Number(selectedTx.amount || 0))}
                      </dd>
                    </div>
                    <div className="flex justify-between">
                      <dt className="text-[10px] font-black text-gray-400 uppercase tracking-widest self-center">Account</dt>
                      <dd className="text-sm text-gray-700 dark:text-gray-300">{pm ? pm.bank : selectedTx.payment_method_id}</dd>
                    </div>
                    {selectedTx.transaction_type === 'transfer' ? (
                      <div className="flex justify-between">
                        <dt className="text-[10px] font-black text-gray-400 uppercase tracking-widest self-center">{transferAccountLabel}</dt>
                        <dd className="text-sm text-gray-700 dark:text-gray-300">{transferAccountValue}</dd>
                      </div>
                    ) : (
                      <div className="flex justify-between">
                        <dt className="text-[10px] font-black text-gray-400 uppercase tracking-widest self-center">
                          {selectedTx.transaction_type === 'loan' ? 'Borrower' : 'Recipient'}
                        </dt>
                        <dd className="text-sm text-gray-700 dark:text-gray-300">
                          {selectedTx.borrower_name || (selectedTx as any).person_name || 'N/A'}
                        </dd>
                      </div>
                    )}
                  </dl>

                  {/* Receipt Section */}
                  <div>
                    <p className="text-[10px] font-black text-gray-400 uppercase tracking-widest mb-3">Receipt</p>
                    {selectedTx.receipt_url ? (
                      receiptSignedUrl === undefined ? (
                        <div className="text-sm text-gray-400">Loading receipt…</div>
                      ) : receiptSignedUrl ? (
                        <div className="flex items-center space-x-3">
                          <img
                            src={receiptSignedUrl}
                            alt="Receipt thumbnail"
                            className="w-16 h-16 rounded-xl object-cover border-2 border-black"
                            onError={e => { (e.currentTarget as HTMLImageElement).style.display = 'none'; }} />
                          <button
                            onClick={() => { setZoom(0.5); setPreviewReceiptUrl(receiptSignedUrl); }}
                            className={`flex items-center space-x-1 px-3 py-2 rounded-xl text-sm font-bold border-2 border-black shadow-[2px_2px_0px_0px_rgba(0,0,0,1)] hover:shadow-none hover:translate-x-[1px] hover:translate-y-[1px] transition-all bg-gray-50`}
                          >
                            <Eye className="w-4 h-4" />
                            <span>Preview</span>
                          </button>
                        </div>
                      ) : (
                        <p className="text-sm text-gray-400 italic">Could not load receipt preview.</p>
                      )
                    ) : (
                      <p className="text-sm text-gray-400 italic">No receipt attached</p>
                    )}
                  </div>
                  
                                                      {/* Edit & Delete Action Buttons */}
                  <div className="mt-8 pt-4 border-t-2 border-dashed border-gray-200 dark:border-gray-700 flex gap-3">
                     
                                          {/* 🟢 DELETE BUTTON (Custom ConfirmDialog) */}
                                          <button
                        type="button"
                        onClick={(e) => {
                          e.preventDefault();
                          setConfirmModal({
                            show: true,
                            title: 'Delete Transaction',
                            message: `Are you sure you want to delete "${selectedTx.name}"? This cannot be undone.`,
                               onConfirm: async () => {
                setConfirmModal(prev => ({ ...prev, show: false }));
                try {
                  // 🟢 FIX: Delete the payment + credit_payment pair, then refresh local state
                  await handleDeleteTransactionPair(selectedTx.id);
                  await reloadTransactions();
                  await reloadPaymentSchedules();
                  if (onTransactionDeleted) onTransactionDeleted();
                  setSelectedTx(null);
                } catch (error) {
                  console.error('Error deleting transaction:', error);
                  alert('Failed to delete transaction.');
                }
              }
                          });
                        }}
                        className="flex-1 flex items-center justify-center gap-2 py-3 bg-red-400 hover:bg-red-500 text-black font-black uppercase tracking-wider text-xs rounded-xl border-2 border-black shadow-[3px_3px_0px_0px_rgba(0,0,0,1)] hover:shadow-none hover:translate-x-[1px] hover:translate-y-[1px] transition-all"
                     >
                       <Trash2 className="w-3.5 h-3.5 stroke-[3]" />
                       Delete
                     </button>


                                          {/* 🟢 EDIT BUTTON */}
                                          <button
                        onClick={() => {
                          const safeId = selectedTx.id;
                          const safeName = selectedTx.name || 'Transaction';
                          const safeScheduleId = selectedTx.payment_schedule_id || '';
                          const safeDateStr = String(selectedTx.date || '').split('T')[0] || getTodayIso();
                          const safeAmount = String(Math.abs(Number(selectedTx.amount) || 0));
                          const safeAccountId = selectedTx.payment_method_id || '';
                          const safeTxType = selectedTx.transaction_type || 'payment';

                          setSelectedTx(null);

                          // 🟢 Force open the Edit Transaction modal directly!
                          setTransactionFormData({ 
                            id: safeId, 
                            name: safeName, 
                            date: safeDateStr, 
                            amount: safeAmount, 
                            accountId: safeAccountId, 
                            paymentScheduleId: safeScheduleId, // Kept so database sync still works
                            transactionType: safeTxType 
                          });
                          setShowTransactionModal(true);
                        }}
                        className="flex-1 flex items-center justify-center gap-2 py-3 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 font-black uppercase tracking-wider text-xs rounded-xl border-2 border-black shadow-[3px_3px_0px_0px_rgba(0,0,0,1)] hover:shadow-none hover:translate-x-[1px] hover:translate-y-[1px] transition-all"
                     >
                       <Pencil className="w-3.5 h-3.5" />
                       Edit
                     </button>


                  </div>


                  
                </div>
              </div>
            </div>
          </Portal>
        );
      })()}


      {showPlannedExpenses && (
        <Portal>
          <div className="fixed inset-0 z-[3000] flex items-center justify-center bg-black/60 p-3 backdrop-blur-sm" onClick={() => setShowPlannedExpenses(false)}>
            <div className="w-full max-w-lg max-h-[90vh] overflow-y-auto rounded-2xl border-4 border-black bg-white p-5 shadow-[8px_8px_0px_0px_rgba(0,0,0,1)] dark:bg-gray-900" onClick={e => e.stopPropagation()}>
              <div className="mb-4 flex items-start justify-between gap-3 border-b-2 border-black pb-3">
                <div>
                  <h2 className="text-lg font-black uppercase tracking-tight text-gray-900 dark:text-white">Planned Expenses</h2>
                  <p className="mt-1 text-xs font-semibold text-gray-500">{selectedMonth} {selectedYear} · Paycheck {activePeriodIndex}</p>
                </div>
                <button type="button" onClick={() => setShowPlannedExpenses(false)} className="rounded-lg border-2 border-black p-1.5 text-gray-600 hover:bg-gray-100 dark:text-gray-300 dark:hover:bg-gray-800" aria-label="Close planned expenses"><X className="h-4 w-4" /></button>
              </div>

              <div className="mb-5 space-y-2">
                {activePlannedExpenses.length === 0 ? (
                  <div className="rounded-xl border-2 border-dashed border-gray-300 p-5 text-center text-sm font-semibold text-gray-400">No planned expenses for this paycheck yet.</div>
                ) : activePlannedExpenses.map(item => {
                  const isRecorded = !!item.recordedTransactionId && (transactions || []).some((tx: any) => tx.id === item.recordedTransactionId);
                  return (
                    <div key={item.id} className="rounded-xl border-2 border-black p-3 shadow-[2px_2px_0px_0px_rgba(0,0,0,1)]">
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <p className="break-words text-sm font-black text-gray-900 dark:text-white">{item.name}</p>
                            <span className={`rounded border border-black px-2 py-0.5 text-[9px] font-black uppercase ${isRecorded ? 'bg-green-100 text-green-800' : 'bg-amber-100 text-amber-800'}`}>{isRecorded ? 'Recorded' : 'Planned'}</span>
                          </div>
                          <p className="mt-1 text-xs font-bold text-gray-500">{formatCurrency(Number(item.amount) || 0)}{item.dueDate ? ` · Due ${new Date(`${item.dueDate}T00:00:00`).toLocaleDateString()}` : ''}</p>
                        </div>
                        <div className="flex shrink-0 items-center gap-1">
                          {!isRecorded && <button type="button" onClick={() => editPlannedExpense(item)} className="rounded-lg border-2 border-black p-1.5 hover:bg-gray-100 dark:hover:bg-gray-800" title="Edit planned expense"><Pencil className="h-3.5 w-3.5" /></button>}
                          <button type="button" onClick={() => deletePlannedExpense(item.id)} className="rounded-lg border-2 border-black p-1.5 text-red-600 hover:bg-red-50" title="Delete planned expense"><Trash2 className="h-3.5 w-3.5" /></button>
                        </div>
                      </div>
                      {!isRecorded && (
                        <div className="mt-3 flex flex-col gap-2 sm:flex-row">
                          <select value={plannedExpenseAccountId} onChange={e => setPlannedExpenseAccountId(e.target.value)} className="min-w-0 flex-1 rounded-lg border-2 border-black bg-white px-2 py-2 text-xs font-bold dark:bg-gray-800">
                            <option value="">Select payment account</option>
                            {accounts.map(account => <option key={account.id} value={account.id}>{account.bank}</option>)}
                          </select>
                          <button type="button" onClick={() => recordPlannedExpensePayment(item)} disabled={recordingPlannedExpenseId === item.id} className="rounded-lg border-2 border-black bg-emerald-500 px-3 py-2 text-xs font-black uppercase text-black shadow-[2px_2px_0px_0px_rgba(0,0,0,1)] hover:bg-emerald-400 disabled:opacity-50">{recordingPlannedExpenseId === item.id ? 'Recording…' : 'Record Payment'}</button>
                        </div>
                      )}
                      {isRecorded && (
                        <div className="mt-2 flex items-center justify-between gap-2">
                          <p className="text-[10px] font-bold text-green-700 dark:text-green-400">Payment recorded. This planned item remains saved.</p>
                          {onTransactionClick && (() => {
                            const linkedTransaction = (transactions || []).find((tx: any) => tx.id === item.recordedTransactionId);
                            return linkedTransaction ? (
                              <button type="button" onClick={() => onTransactionClick(linkedTransaction)} className="shrink-0 text-[10px] font-black uppercase text-indigo-600 underline dark:text-indigo-400">View Transaction</button>
                            ) : null;
                          })()}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              <div className="rounded-xl border-2 border-black bg-gray-50 p-3 dark:bg-gray-800">
                <h3 className="mb-3 text-xs font-black uppercase tracking-widest">{editingPlannedExpenseId ? 'Edit Planned Expense' : 'Add Planned Expense'}</h3>
                <div className="space-y-2">
                  <input value={plannedExpenseName} onChange={e => setPlannedExpenseName(e.target.value)} placeholder="Expense name" className="w-full rounded-lg border-2 border-black bg-white px-3 py-2 text-sm font-bold dark:bg-gray-900" />
                  <div className="grid grid-cols-2 gap-2">
                    <input type="number" min="0.01" step="0.01" value={plannedExpenseAmount} onChange={e => setPlannedExpenseAmount(e.target.value)} placeholder="Amount" className="w-full rounded-lg border-2 border-black bg-white px-3 py-2 text-sm font-bold dark:bg-gray-900" />
                    <input type="date" aria-label="Due date (optional)" title="Due date (optional)" value={plannedExpenseDueDate} onChange={e => setPlannedExpenseDueDate(e.target.value)} className="w-full min-w-0 rounded-lg border-2 border-black bg-white px-2 py-2 text-sm font-bold dark:bg-gray-900" />
                  </div>
                  <div className="flex gap-2">
                    {editingPlannedExpenseId && <button type="button" onClick={resetPlannedExpenseForm} className="flex-1 rounded-lg border-2 border-black bg-white px-3 py-2 text-xs font-black uppercase dark:bg-gray-900">Cancel Edit</button>}
                    <button type="button" disabled={!plannedExpenseName.trim() || !(Number(plannedExpenseAmount) > 0)} onClick={savePlannedExpense} className="flex-1 rounded-lg border-2 border-black bg-amber-400 px-3 py-2 text-xs font-black uppercase text-black shadow-[2px_2px_0px_0px_rgba(0,0,0,1)] disabled:opacity-40">{editingPlannedExpenseId ? 'Save Changes' : 'Add to Paycheck'}</button>
                  </div>
                </div>
              </div>
              <p className="mt-3 text-[10px] font-semibold text-gray-500">Planned amounts are saved with this paycheck but are not included in actual spending. Recording payment creates a real transaction.</p>
            </div>
          </div>
        </Portal>
      )}

      {/* 🟢 RECEIPT PREVIEW OVERLAY */}
      {previewReceiptUrl && (
        <Portal>
          <div className="fixed inset-0 z-[4000] flex items-center justify-center p-4" onClick={() => setPreviewReceiptUrl(null)}>
            <div className="w-full max-w-2xl bg-white rounded-3xl shadow-2xl flex flex-col overflow-hidden" style={{ maxHeight: '90vh' }} onClick={e => e.stopPropagation()}>
              <div className="flex items-center justify-between p-4 border-b border-gray-100">
                <h3 className="text-base font-black text-gray-900 uppercase tracking-widest">Receipt Preview</h3>
                <div className="flex items-center space-x-2">
                  <button onClick={() => setZoom(z => Math.max(0.25, parseFloat((z - 0.25).toFixed(2))))} className="p-2 rounded-xl hover:bg-gray-100 text-gray-600">
                    <ZoomOut className="w-4 h-4" />
                  </button>
                  <span className="text-xs font-bold text-gray-500 w-10 text-center">{Math.round(zoom * 100)}%</span>
                  <button onClick={() => setZoom(z => Math.min(4, parseFloat((z + 0.25).toFixed(2))))} className="p-2 rounded-xl hover:bg-gray-100 text-gray-600">
                    <ZoomIn className="w-4 h-4" />
                  </button>
                  <a href={previewReceiptUrl} download target="_blank" rel="noreferrer" className="p-2 rounded-xl hover:bg-indigo-50 text-indigo-600">
                    <Download className="w-4 h-4" />
                  </a>
                  <button onClick={() => setPreviewReceiptUrl(null)} className="p-2 rounded-xl hover:bg-gray-100 text-gray-600">
                    <X className="w-4 h-4" />
                  </button>
                </div>
              </div>
              <div className="overflow-auto flex-1 p-4 flex justify-center">
                <img src={previewReceiptUrl} alt="Receipt" style={{ width: `${zoom * 100}%`, height: 'auto', transition: 'width 0.2s' }} />
              </div>
            </div>
          </div>
        </Portal>
      )}




    </div> // This closes the main div for the Budget component
  );
}; // This closes the Budget component

// Separate component definition
const ConfirmDialog: React.FC<{ show: boolean; title: string; message: string; onConfirm: () => void; onClose: () => void }> = ({ title, message, onConfirm, onClose }) => (
  <Portal>
  <div className="fixed inset-0 z-[9999] flex items-center justify-center p-4 bg-black/70 backdrop-blur-sm animate-in fade-in">
    <div className="bg-white dark:bg-gray-900 rounded-2xl border-4 border-black w-full max-w-xs p-6 shadow-[4px_4px_0px_0px_rgba(0,0,0,1)] flex flex-col items-center text-center transition-colors">
      <div className="w-12 h-12 bg-red-50 dark:bg-red-900/20 border-2 border-black text-red-600 rounded-xl flex items-center justify-center mb-4 shadow-[1.5px_1.5px_0px_0px_rgba(0,0,0,1)]"><AlertTriangle className="w-6 h-6" /></div>
      <h3 className="text-base font-black text-gray-900 dark:text-gray-100 mb-1 uppercase tracking-tight">{title}</h3>
      <p className="text-xs text-gray-500 dark:text-gray-400 mb-5 font-medium leading-relaxed">{message}</p>
      <div className="flex flex-col w-full space-y-2">
        <button onClick={onConfirm} className="w-full bg-red-600 text-white border-2 border-black py-2.5 rounded-xl font-black uppercase tracking-widest text-[10px] shadow-[2px_2px_0px_0px_rgba(0,0,0,1)] hover:shadow-none hover:translate-x-[1px] hover:translate-y-[1px] transition-all">Proceed</button>
        <button onClick={onClose} className="w-full bg-gray-100 dark:bg-gray-800 text-gray-500 border-2 border-black py-2.5 rounded-xl font-black uppercase tracking-widest text-[10px] shadow-[2px_2px_0px_0px_rgba(0,0,0,1)] hover:shadow-none hover:translate-x-[1px] hover:translate-y-[1px] transition-all">Cancel</button>
      </div>
    </div>
  </div>
  </Portal>
);

export default Budget;