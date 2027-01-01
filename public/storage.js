(function (root) {
  'use strict';

  const HISTORY_KEY = 'xunjing_history_v2';
  const LIMIT = 20;

  function readHistory() {
    const value = JSON.parse(localStorage.getItem(HISTORY_KEY) || '[]');
    if (!Array.isArray(value)) throw new Error('历史记录格式无效，需要行程数组');
    return value;
  }

  // 去掉大体积的道路折线点，作为空间不足时的瘦身策略
  function compactTrip(trip) {
    if (!trip?.legs) return trip;
    const legs = Object.fromEntries(Object.entries(trip.legs).map(([key, leg]) => {
      if (!leg || typeof leg !== 'object') return [key, leg];
      const { path, ...rest } = leg;
      return [key, rest];
    }));
    return { ...trip, legs };
  }

  function writeHistory(items) {
    const list = items.slice(0, LIMIT);
    try {
      localStorage.setItem(HISTORY_KEY, JSON.stringify(list));
      return;
    } catch (error) {
      if (error?.name !== 'QuotaExceededError') throw error;
    }
    // 空间不足时先瘦身折线，再逐步淘汰最旧的历史记录，绝不打断主流程
    const compacted = list.map(compactTrip);
    for (let keep = compacted.length; keep >= 1; keep--) {
      try {
        localStorage.setItem(HISTORY_KEY, JSON.stringify(compacted.slice(0, keep)));
        return;
      } catch (error) {
        if (error?.name !== 'QuotaExceededError') throw error;
      }
    }
  }

  function saveTrip(trip) {
    let history = [];
    try {
      history = readHistory().filter(item => item.id !== trip.id);
    } catch {
      history = [];
    }
    writeHistory([trip].concat(history));
  }

  function deleteTrip(id) {
    writeHistory(readHistory().filter(item => item.id !== id));
  }

  function renameTrip(id, title) {
    writeHistory(readHistory().map(item => item.id === id ? { ...item, title } : item));
  }

  // 合并云端和本地档案：以云端优先，保留本地独有的记录
  function mergeRemote(remoteItems) {
    let local = [];
    try { local = readHistory(); } catch { local = []; }
    const seen = new Set();
    const merged = [];
    for (const item of [...(Array.isArray(remoteItems) ? remoteItems : []), ...local]) {
      if (!item?.id || seen.has(item.id)) continue;
      seen.add(item.id);
      merged.push(item);
    }
    writeHistory(merged);
    return merged;
  }

  root.TripStorage = { readHistory, saveTrip, deleteTrip, renameTrip, mergeRemote };
})(window);
