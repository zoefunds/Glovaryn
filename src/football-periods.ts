export const MAX_FOOTBALL_SELECTION = 2199;

export function selectionPeriod(selection: number) {
  return selection < 800 ? 0 : selection < 1500 ? 1 : 2;
}

export function normalizePeriodSelection(selection: number) {
  return selection - selectionPeriod(selection) * 700;
}
