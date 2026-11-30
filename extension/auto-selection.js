(() => {
  function preferAboveScore(candidates, threshold = 30) {
    const items = Array.from(candidates || []),
      preferred = items.filter((item) => Number(item?.dataset?.relevanceScore) > threshold);
    return preferred.length ? preferred : items;
  }
  function selectRandomFromEnd(candidates) {
    const items = Array.from(candidates || []);
    if (!items.length) return null;
    // Keep a random choice, while giving later suggestions a higher chance:
    // the user reports that the less prominent options are often more natural.
    const totalWeight = (items.length * (items.length + 1)) / 2;
    let target = Math.random() * totalWeight;
    for (let index = 0; index < items.length; index += 1) {
      target -= index + 1;
      if (target < 0) return items[index];
    }
    return items.at(-1);
  }
  globalThis.AutoReplySelection = Object.freeze({ preferAboveScore, selectRandomFromEnd });
})();
