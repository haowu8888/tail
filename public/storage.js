(function (root) {
  'use strict';

  const HISTORY_KEY = 'xunjing_history_v2';
  const LIMIT = 20;

  function readHistory() {
    const value = JSON.parse(localStorage.getItem(HISTORY_KEY) || '[]');
    if (!Array.isArray(value)) throw new Error('历史记录格式无效，需要行程数组');
    return value;
  }

  function writeHistory(items) {
    localStorage.setItem(HISTORY_KEY, JSON.stringify(items.slice(0, LIMIT)));
  }

  function saveTrip(trip) {
    const history = readHistory().filter(item => item.id !== trip.id);
    writeHistory([trip].concat(history));
  }

  function deleteTrip(id) {
    writeHistory(readHistory().filter(item => item.id !== id));
  }

  function renameTrip(id, title) {
    writeHistory(readHistory().map(item => item.id === id ? { ...item, title } : item));
  }

  root.TripStorage = { readHistory, saveTrip, deleteTrip, renameTrip };
})(window);
