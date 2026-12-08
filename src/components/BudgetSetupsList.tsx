import React, { useRef, useState, useEffect } from 'react';
import { SavedBudgetSetup } from '../types';
import { ArrowRight, Archive, RotateCcw, Trash2, ChevronLeft, ChevronRight } from 'lucide-react';

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

interface BudgetSetupsListProps {
  setups: SavedBudgetSetup[];
  title: string;
  isArchived: boolean;
  onLoadSetup: (setup: SavedBudgetSetup) => void;
  onArchiveSetup?: (setup: SavedBudgetSetup | SavedBudgetSetup[]) => void;
  onReopenSetup?: (setup: SavedBudgetSetup | SavedBudgetSetup[]) => void;
  onMoveToTrash?: (setup: SavedBudgetSetup | SavedBudgetSetup[]) => void;
  formatCurrency: (amount: number) => string;
  calculateBudgetRemaining: (setup: SavedBudgetSetup) => number;
  archiveSubmitting: boolean;
  // 🟢 ADD THESE:
  transactions?: any[];
  accounts?: any[];
}


type PaycheckBadgeStatus = 'live' | 'projected';

const getGroupPaycheckStatuses = (
  group: { month: string; year: number; setups: SavedBudgetSetup[] },
  transactions: any[]
): Record<number, PaycheckBadgeStatus> => {
  const masterSetup = group.setups.find(s => s.timing === 'unified')
    || group.setups.find(s => s.data && s.data._periodTotals)
    || [...group.setups].sort((a, b) => (b.totalAmount || 0) - (a.totalAmount || 0))[0]
    || group.setups[0];

  const periodKeys = new Set<number>([1, 2]);
  Object.keys(masterSetup?.data?._periodTotals || {}).forEach(key => {
    const n = Number(key);
    if (Number.isInteger(n) && n > 0) periodKeys.add(n);
  });

  const result: Record<number, PaycheckBadgeStatus> = {};
  periodKeys.forEach(periodIndex => {
    const timing = periodIndex === 1 ? '1/2' : periodIndex === 2 ? '2/2' : `${periodIndex}/${periodIndex}`;
    const specificSetup = masterSetup?.data?._periodTotals
      ? masterSetup
      : group.setups.find(s => s.timing === timing) || masterSetup;

    const actualRaw = specificSetup?.data?._actualSalaryByPeriod?.[periodIndex]
      ?? specificSetup?.data?._actualSalary;
    const actualValue = actualRaw !== undefined && actualRaw !== null && String(actualRaw).trim() !== ''
      ? Number(actualRaw)
      : 0;

    const periodName = ['First', 'Second', 'Third', 'Fourth', 'Fifth'][periodIndex - 1];
    const paycheckName = periodName ? `${periodName} Paycheck` : `Paycheck ${periodIndex}`;
    const targetLabel = `Income - ${group.month} (${paycheckName})`;
    const legacyLabel = periodIndex === 1 ? '1/2' : periodIndex === 2 ? '2/2' : `${periodIndex}/${periodIndex}`;
    const monthIndex = MONTHS.indexOf(group.month);

    const hasTransactionIncome = (transactions || []).some(tx => {
      if (tx.transaction_type !== 'income') return false;
      const date = new Date(tx.date);
      if (Number.isNaN(date.getTime())) return false;

      const notes = String(tx.notes || '').split('|')[0].trim();
      const name = String(tx.name || '').trim().toLowerCase();
      const tagged = notes.startsWith('Income -') || notes.startsWith('Income Record');
      const primary = tagged || name === 'salary' || name === 'income';
      if (!primary) return false;

      const sameMonth = date.getFullYear() === group.year && date.getMonth() === monthIndex;
      const nextMonthDate = new Date(group.year, monthIndex + 1, 1);
      const followingMonth = date.getFullYear() === nextMonthDate.getFullYear()
        && date.getMonth() === nextMonthDate.getMonth();

      if (notes === targetLabel) return sameMonth || followingMonth;
      if (tagged) return sameMonth && (notes.endsWith(`- ${legacyLabel}`) || notes.endsWith(`-${legacyLabel}`));
      if (!sameMonth) return false;

      const fallbackPeriod = date.getDate() <= 15 ? 1 : 2;
      return fallbackPeriod === periodIndex;
    });

    result[periodIndex] = actualValue > 0 || hasTransactionIncome ? 'live' : 'projected';
  });

  return result;
};

export const BudgetSetupsList: React.FC<BudgetSetupsListProps> = ({
  setups,
  title,
  isArchived,
  onLoadSetup,
  onArchiveSetup,
  onReopenSetup,
  onMoveToTrash,
  formatCurrency,
  archiveSubmitting,
  // 🟢 DESTRUCTURE THEM HERE:
  transactions = [],
  accounts = []
}) => {

  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const [activeIndex, setActiveIndex] = useState(0);
  const [canScrollLeft, setCanScrollLeft] = useState(false);
  const [canScrollRight, setCanScrollRight] = useState(true);

  if (!setups || setups.length === 0) {
    return null;
  }

  const groupedSetups = setups.reduce((acc, setup) => {
    const year = setup.data?._year || new Date().getFullYear();
    const month = setup.month;
    const key = `${year}-${month}`;

    if (!acc[key]) {
      acc[key] = { key, month, year, setups: [] };
    }
    acc[key].setups.push(setup);
    return acc;
  }, {} as Record<string, { key: string; month: string; year: number; setups: SavedBudgetSetup[] }>);

  const sortedGroups = Object.values(groupedSetups).sort((a, b) => {
    const yearDiff = a.year !== b.year
      ? a.year - b.year
      : MONTHS.indexOf(a.month) - MONTHS.indexOf(b.month);
    return isArchived ? -yearDiff : yearDiff;
  });


  const handleScroll = () => {
    if (!scrollContainerRef.current) return;
    const { scrollLeft, scrollWidth, clientWidth } = scrollContainerRef.current;
    
    setCanScrollLeft(scrollLeft > 0);
    // 1px buffer for pixel rounding issues
    setCanScrollRight(Math.ceil(scrollLeft + clientWidth) < scrollWidth);

    const cardWidth = scrollContainerRef.current.children[0]?.clientWidth || clientWidth;
    // Calculate which index is most visible
    const newIndex = Math.round(scrollLeft / cardWidth);
    setActiveIndex(newIndex);
  };

  useEffect(() => {
    handleScroll();
  }, [sortedGroups.length]);

  const scroll = (direction: 'left' | 'right') => {
    if (!scrollContainerRef.current) return;
    const container = scrollContainerRef.current;
    
    const cardElement = container.children[0] as HTMLElement;
    if (!cardElement) return;

    const scrollStep = cardElement.clientWidth + 24; 
    const scrollAmount = direction === 'left' ? -scrollStep : scrollStep;
    
    container.scrollBy({ left: scrollAmount, behavior: 'smooth' });
  };

  return (
    <div className="w-full mb-2 sm:mb-8">
      <h2 className="px-4 mb-4 text-sm font-black text-gray-400 uppercase tracking-widest hidden lg:block">{title}</h2>
      
      <div 
        ref={scrollContainerRef}
        onScroll={handleScroll}
        className="flex items-start overflow-x-auto snap-x snap-mandatory gap-4 sm:gap-6 pb-3 pt-1 sm:pb-4 sm:pt-2 px-0 pr-2 sm:px-4 scrollbar-hide"
      >
        {sortedGroups.map((group) => {
          const mainSetup = group.setups[0];
          const groupPeriodStatuses = getGroupPaycheckStatuses(group, transactions || []);
          const statusValues = Object.values(groupPeriodStatuses);
          const allPeriodsLive = statusValues.length > 0 && statusValues.every(status => status === 'live');
          const allPeriodsProjected = statusValues.length > 0 && statusValues.every(status => status === 'projected');
          const hasMixedPeriodStatus = !allPeriodsLive && !allPeriodsProjected;

          return (
            <div key={group.key} className="snap-center shrink-0 w-full md:w-[400px] bg-white dark:bg-gray-900 border-4 border-black rounded-[1.75rem] sm:rounded-[2rem] p-5 sm:p-6 shadow-[6px_6px_0px_0px_rgba(0,0,0,1)] flex flex-col justify-between transition-colors">
              <div>
                <div className="flex justify-between items-center mb-5 sm:mb-6">
                   <div className="flex items-center gap-2 flex-wrap">
                     <h3 className="text-xl sm:text-2xl font-black text-gray-900 dark:text-gray-100 uppercase tracking-tight">
                       {group.month} {group.year}
                     </h3>
                     {allPeriodsLive && (
                       <span className="bg-green-100 text-green-800 border-2 border-black text-[9px] font-black uppercase px-2 py-0.5 rounded-md">Live</span>
                     )}
                     {allPeriodsProjected && (
                       <span className="bg-indigo-100 text-indigo-800 border-2 border-black text-[9px] font-black uppercase px-2 py-0.5 rounded-md">Projected</span>
                     )}
                   </div>
                   {isArchived && <span className="bg-amber-100 text-amber-800 border-2 border-black text-[10px] font-black uppercase px-2 py-0.5 sm:py-1 rounded-lg">Archived</span>}
                </div>

                <div className="space-y-5 sm:space-y-6 max-h-[210px] sm:max-h-none overflow-y-auto pr-1">


                  {(() => {
                    // 1. Find the "Master" setup record to detect active periods
                    const masterSetup = group.setups.find(s => s.timing === 'unified') 
                      || group.setups.find(s => s.data && s.data._periodTotals) 
                      || [...group.setups].sort((a, b) => (b.totalAmount || 0) - (a.totalAmount || 0))[0] 
                      || mainSetup;

                    // 2. Detect active pay periods across the Master setup
                    let activeKeys = [1, 2];
                    if (masterSetup.data && masterSetup.data._periodTotals) {
                      const keys = Object.keys(masterSetup.data._periodTotals).map(Number);
                      keys.forEach(k => {
                        const spent = masterSetup.data._periodTotals[k] || 0;
                        const projInc = parseFloat(masterSetup.data._projectedSalaryByPeriod?.[k] || '0');
                        const actInc = parseFloat(masterSetup.data._actualSalaryByPeriod?.[k] || '0');
                        if ((spent > 0 || projInc > 0 || actInc > 0) && !activeKeys.includes(k)) {
                          activeKeys.push(k);
                        }
                      });
                    }
                    const periodsToRender = activeKeys.sort((a, b) => a - b);

                    // 3. Render progress bars using the EXACT record for that tab
                    return periodsToRender.map((periodIndex) => {
                      const legacyTimingVal = periodIndex === 1 ? '1/2' : '2/2';
                      const hasUnifiedMath = !!(masterSetup.data && masterSetup.data._periodTotals);
                      const specificSetup = hasUnifiedMath ? masterSetup : (group.setups.find(s => s.timing === legacyTimingVal) || masterSetup);
                      
                      // 🟢 1. STRICT TAB MAPPING: 1 for First Paycheck, 2 for Second Paycheck. No guessing!
                      const tabNum = periodIndex; 

                      const monthToUse = specificSetup?.month || group?.month || 'January';
                      const yearToUse = specificSetup?.year || specificSetup?.data?._year || group?.year || new Date().getFullYear();
                      const monthIdx = MONTHS.indexOf(monthToUse);
                      
                      const actualStr = specificSetup.data?._actualSalaryByPeriod?.[tabNum] ?? specificSetup.data?._actualSalary;
                      const projectedStr = specificSetup.data?._projectedSalaryByPeriod?.[tabNum] ?? specificSetup.data?._projectedSalary;
                      
                      const actualValue = actualStr && String(actualStr).trim() !== '' ? parseFloat(String(actualStr)) : null;
                      const incomeToUse = actualValue !== null && !isNaN(actualValue) ? actualValue : parseFloat(String(projectedStr || '0'));

                      const hasLiveIncome = groupPeriodStatuses[tabNum] === 'live';
                      let spent = 0;

                      if (hasLiveIncome) {
                        // 🟢 2. IDENTIFY EXACT INCOMES (Strictly using notes or explicit tab index)
                        const getIncomesForTab = (targetTabNum: number) => {
                          const pName = ['First', 'Second', 'Third', 'Fourth', 'Fifth'][targetTabNum - 1] 
                            ? `${['First', 'Second', 'Third', 'Fourth', 'Fifth'][targetTabNum - 1]} Paycheck` 
                            : `Paycheck ${targetTabNum}`;
                          const targetLabel = `Income - ${monthToUse} (${pName})`;
                          const legacyLabel = targetTabNum === 1 ? '1/2' : '2/2';
                          
                          return (transactions || []).filter(tx => {
                            if (tx.transaction_type !== 'income') return false;
                            const txDate = new Date(tx.date);
                            if (txDate.getMonth() !== monthIdx || txDate.getFullYear() !== yearToUse) return false;
                            
                            const isTaggedIncome = tx.notes?.startsWith('Income -') || tx.notes?.startsWith('Income Record');
                            const nameLower = (tx.name || '').trim().toLowerCase();
                            const isPrimaryIncome = isTaggedIncome || nameLower === 'salary' || nameLower === 'income';

                            if (!isPrimaryIncome) return false;
                            if (isTaggedIncome) return tx.notes === targetLabel || tx.notes?.includes(`- ${legacyLabel}`);
                            
                            // 🟢 THE FIX: Eliminated date math. If untagged, strictly use your getPeriodIndex logic!
                            const txDay = txDate.getDate();
                            const fallbackIndex = txDay <= 15 ? 1 : 2;
                            return fallbackIndex === targetTabNum;
                            
                          }).sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());
                        };


                      
                                              const tabIncomes = getIncomesForTab(tabNum);
                                              const nextIncomes = getIncomesForTab(tabNum + 1);
                      
                                              // 🟢 2. SET DYNAMIC BOUNDARIES
                                              let startBoundary = new Date(yearToUse, monthIdx, tabNum === 1 ? 1 : 16);
                                              startBoundary.setHours(0, 0, 0, 0);
                                              if (tabIncomes.length > 0) {
                                                startBoundary = new Date(tabIncomes[0].date);
                                                startBoundary.setHours(0, 0, 0, 0);
                                              }
                      
                                              let endBoundary = new Date(yearToUse, monthIdx + 1, 0);
                                              endBoundary.setHours(23, 59, 59, 999);
                                              if (nextIncomes.length > 0) {
                                                endBoundary = new Date(nextIncomes[0].date);
                                                endBoundary.setHours(0, 0, 0, 0);
                                                endBoundary = new Date(endBoundary.getTime() - 1);
                                              }
                                              
                                              // 🟢 3. CALCULATE LIVE SPENT (Mirrors dailyLedger identically)
                                              spent = (transactions || []).filter(tx => {
                                                const txDate = new Date(tx.date);
                                                if (txDate < startBoundary || txDate > endBoundary) return false;
                                                
                                                const isIncome = tx.transaction_type === 'income' || tx.transaction_type === 'cash_in';
                                                const isExpense = !isIncome && tx.amount > 0 && tx.notes !== 'VAULT_STASH';
                                                if (!isExpense) return false;
                                                
                                                const linkedAccount = accounts?.find(a => a.id === tx.payment_method_id);
                                                const isCreditPurchase = linkedAccount && (linkedAccount.type === 'Credit' || linkedAccount.classification === 'Credit Card');
                                                
                                                return !isCreditPurchase; // Excludes credit swipes, but INCLUDES budget outflows like credit payments!
                                              }).reduce((sum, tx) => sum + Math.abs(parseFloat(tx.amount as any) || 0), 0);
                                               
                                            } else {
                                              // ⚪ PATH C: Planning Mode (Using ?? ensures 0 doesn't steal Grand Total)
                                              spent = specificSetup.data?._periodTotals?.[tabNum] ?? specificSetup.totalAmount ?? 0;
                                            }
                      
                                            const remaining = incomeToUse - spent;
                      



                      const percentSpent = incomeToUse > 0 ? Math.min(100, (spent / incomeToUse) * 100) : 100;
                      const isOverBudget = remaining < 0;

                      const labels = ['First', 'Second', 'Third', 'Fourth', 'Fifth'];
                      const timingLabel = labels[periodIndex - 1] ? `${labels[periodIndex - 1]} Paycheck` : `Paycheck ${periodIndex}`;

                      return (
                        <div key={periodIndex} className="space-y-1 sm:space-y-2">
                          <div className="flex justify-between items-end">
                            <span className="flex items-center gap-2 text-[10px] sm:text-[11px] font-black uppercase tracking-wider text-gray-500 dark:text-gray-400">
                              {timingLabel}
                              {hasMixedPeriodStatus && groupPeriodStatuses[periodIndex] === 'live' && (
                                <span className="bg-green-100 text-green-800 border border-black text-[8px] font-black uppercase px-1.5 py-0.5 rounded-md">Live</span>
                              )}
                              {hasMixedPeriodStatus && groupPeriodStatuses[periodIndex] === 'projected' && (
                                <span className="bg-indigo-100 text-indigo-800 border border-black text-[8px] font-black uppercase px-1.5 py-0.5 rounded-md">Projected</span>
                              )}
                            </span>
                            <span className={`text-xs font-black ${isOverBudget ? 'text-red-500' : 'text-green-600'}`}>
                              {formatCurrency(Math.abs(remaining))} {isOverBudget ? 'Over' : 'Left'}
                            </span>
                          </div>

                          <div className={`h-4 sm:h-5 w-full border-2 border-black rounded-xl overflow-hidden flex relative ${isOverBudget ? 'bg-red-100' : 'bg-green-400'}`}>
                            <div
                              className={`h-full border-r-2 border-black transition-all duration-500 ${isOverBudget ? 'bg-red-500' : 'bg-gray-800 dark:bg-gray-700'}`}
                              style={{ width: `${percentSpent}%` }}
                            />
                          </div>

                          <div className="flex justify-between text-[10px] font-bold text-gray-400">
                            <span>{formatCurrency(spent)} Spent</span>
                            <span>{formatCurrency(incomeToUse)} Income</span>
                          </div>
                        </div>
                      );
                    });
                  })()}
                </div>
              </div>

              <div className="mt-4 pt-3.5 sm:mt-8 sm:pt-6 border-t-2 border-dashed border-gray-200 dark:border-gray-800 flex gap-2.5 sm:gap-3">
                <button
                  onClick={() => onLoadSetup(mainSetup)}
                  className="flex-1 bg-indigo-600 text-white border-2 border-black py-2.5 sm:py-3 rounded-xl font-black uppercase tracking-widest text-[10px] shadow-[2px_2px_0px_0px_rgba(0,0,0,1)] hover:shadow-none hover:translate-x-[1px] hover:translate-y-[1px] transition-all flex justify-center items-center gap-2"
                >
                  <span>View</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>

                {!isArchived && onArchiveSetup && (
                  <button
                    onClick={() => onArchiveSetup(group.setups)}
                    disabled={archiveSubmitting}
                    className="w-11 sm:w-12 flex justify-center items-center bg-amber-50 text-amber-700 border-2 border-black rounded-xl shadow-[2px_2px_0px_0px_rgba(0,0,0,1)] hover:shadow-none hover:translate-x-[1px] hover:translate-y-[1px] transition-all disabled:opacity-50"
                    title="Close Budget"
                  >
                    <Archive className="w-4 h-4" />
                  </button>
                )}

                {isArchived && onReopenSetup && (
                  <button
                    onClick={() => onReopenSetup(group.setups)}
                    disabled={archiveSubmitting}
                    className="w-11 sm:w-12 flex justify-center items-center bg-indigo-50 text-indigo-700 border-2 border-black rounded-xl shadow-[2px_2px_0px_0px_rgba(0,0,0,1)] hover:shadow-none hover:translate-x-[1px] hover:translate-y-[1px] transition-all disabled:opacity-50"
                    title="Reopen Budget"
                  >
                    <RotateCcw className="w-4 h-4" />
                  </button>
                )}

                {onMoveToTrash && (
                  <button
                    onClick={(e) => {
                       e.stopPropagation();
                       onMoveToTrash(group.setups);
                    }}
                    className="w-11 sm:w-12 flex justify-center items-center bg-white dark:bg-gray-800 text-red-500 border-2 border-black rounded-xl shadow-[2px_2px_0px_0px_rgba(0,0,0,1)] hover:bg-red-50 hover:shadow-none hover:translate-x-[1px] hover:translate-y-[1px] transition-all"
                    title="Move to Trash"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {sortedGroups.length > 1 && (
        <div className="flex items-center justify-center gap-6 mt-2 sm:mt-4">
          <button 
            onClick={() => scroll('left')}
            className={`p-2 bg-white dark:bg-gray-800 border-2 border-black rounded-full shadow-[2px_2px_0px_0px_rgba(0,0,0,1)] hover:translate-x-[1px] hover:translate-y-[1px] hover:shadow-none transition-all hidden md:block ${!canScrollLeft ? 'invisible' : ''}`}
          >
            <ChevronLeft className="w-5 h-5" />
          </button>

          <div className="flex gap-2">
            {sortedGroups.map((_, idx) => (
              <div 
                key={idx} 
                className={`h-2 rounded-full transition-all duration-300 border border-black ${
                  activeIndex === idx ? 'w-6 bg-indigo-600' : 'w-2 bg-gray-300 dark:bg-gray-700'
                }`}
              />
            ))}
          </div>

          <button 
            onClick={() => scroll('right')}
            className={`p-2 bg-white dark:bg-gray-800 border-2 border-black rounded-full shadow-[2px_2px_0px_0px_rgba(0,0,0,1)] hover:translate-x-[1px] hover:translate-y-[1px] hover:shadow-none transition-all hidden md:block ${!canScrollRight ? 'invisible' : ''}`}
          >
            <ChevronRight className="w-5 h-5" />
          </button>
        </div>
      )}
    </div>
  );
};
