export function checkoutIssue(error) {
  const text = error.message || String(error);
  if (/max spread|spread assertion|price impact/i.test(text)) return 'The swap exceeds the 2% spread limit. Try fewer levels or pay directly in SpaceUSD.';
  if (/minimum receive|min return|insufficient liquidity|insufficient output|codespace: wasm, code: 29|not enough liquidity/i.test(text)) return 'This route could not supply the required amount. Try fewer levels or pay directly in SpaceUSD.';
  if (/insufficient funds|cannot sub|insufficient balance/i.test(text)) return 'Not enough of this payment token. Try fewer levels or choose another token.';
  if (/expired|deadline/i.test(text)) return 'The quote expired. Preview the price again.';
  if (/out of gas/i.test(text)) return 'This transaction exceeds the gas limit. Try fewer levels.';
  if (/failed to fetch|unavailable|timeout|networkerror|network error|0\.0\.0\.0:9090/i.test(text)) return 'The network could not check this purchase. Refresh the quote in a moment.';
  return text.slice(0, 320);
}
export function smallerMayWork(error) {
  return /spread assertion|max spread|price impact|minimum receive|min return|liquidity|insufficient output|codespace: wasm, code: 29|cannot sub|insufficient funds|insufficient balance|out of gas|insufficient LUNC.*plus gas/i.test(error.message);
}
export async function smallerTarget(owned, failed, check) {
  let low = owned, high = failed;
  while (high - low > 1) {
    const mid = Math.floor((low + high) / 2);
    try { await check(mid); low = mid; }
    catch (error) { if (!smallerMayWork(error)) throw error; high = mid; }
  }
  return low > owned ? low : null;
}
