export function calculateStampCard(
  stampGridRows: number | undefined,
  stampCount = 0,
  stampRewardsRedeemed = 0,
) {
  if (
    stampGridRows === undefined || !Number.isInteger(stampGridRows) ||
    stampGridRows < 1 || stampGridRows > 4 ||
    !Number.isSafeInteger(stampCount) || stampCount < 0 ||
    !Number.isSafeInteger(stampRewardsRedeemed) || stampRewardsRedeemed < 0
  ) return null;

  const capacity = stampGridRows * 5;
  const currentCycleStamps = stampCount % capacity;
  const completedCycles = Math.floor(stampCount / capacity);
  return {
    capacity,
    currentCycleStamps,
    completedCycles,
    stampsRemaining: capacity - currentCycleStamps,
    availableRewards: Math.max(0, completedCycles - stampRewardsRedeemed),
  };
}
