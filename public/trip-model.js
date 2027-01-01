(function (root) {
  'use strict';

  function create(core) {
    function update(trip, nextSpots) {
      if (!trip || typeof trip.dest !== 'string' || typeof trip.title !== 'string') {
        throw new Error('行程缺少目的地或标题');
      }
      const days = readDays(trip, core);
      const spots = core.sortItinerary(nextSpots ?? trip.spots);
      const { isComplete, missingSlots } = core.validateItinerary(spots, days);
      // 只保留当前相邻景点之间的路线（含起点到首站），删改景点后旧路段丢掉
      const legs = Object.fromEntries(core.travelPairs(spots, trip.origin).filter(pair => trip.legs?.[pair.key]).map(pair => [pair.key, trip.legs[pair.key]]));
      return {
        ...trip,
        legs,
        days,
        spots,
        overview: `${days} 天共 ${spots.length} 个停靠点，${isComplete ? '上午、下午、晚上均已覆盖' : '仍有缺失时段，请查看提醒'}。`,
        route: core.buildRouteSummary(spots),
        quality: core.auditItineraryQuality(spots, trip.origin),
        completeness: { isComplete, missingSlots }
      };
    }

    function replace(trip, options) {
      const { mode, index, name, candidates } = options;
      const replacement = candidates.find(spot => spot.name.trim() === name.trim());
      if (!replacement) throw new Error(`模型未返回指定景点“${name}”，当前行程未修改`);
      const reference = trip.spots[index];
      if (!reference) throw new Error('待修改的景点已不存在');
      const patched = { ...replacement, day: reference.day, period: reference.period, time: mode === 'edit' ? reference.time : '自定义', alts: [] };
      const spots = mode === 'edit'
        ? trip.spots.map((spot, itemIndex) => itemIndex === index ? patched : spot)
        : [...trip.spots.slice(0, index + 1), patched, ...trip.spots.slice(index + 1)];
      return update(trip, spots);
    }

    // 同天内上下微调景点顺序：交换两站的时段和时间，使排序后保持新顺序
    function moveSpot(trip, index, delta) {
      const spots = trip.spots.slice();
      const target = index + delta;
      if (index < 0 || index >= spots.length || target < 0 || target >= spots.length) return update(trip);
      if (spots[index].day !== spots[target].day) return update(trip);
      const a = spots[index];
      const b = spots[target];
      spots[index] = { ...b, period: a.period, time: a.time };
      spots[target] = { ...a, period: b.period, time: b.time };
      return update(trip, spots);
    }

    // 编辑单站的日期、时段、时间、打卡状态、实际花费或随手笔记
    function patchSpot(trip, index, patch) {
      const spots = trip.spots.map((spot, itemIndex) => (itemIndex === index ? { ...spot, ...patch } : spot));
      return update(trip, spots);
    }

    // 在某站后直接插入现成景点/餐厅（如附近美食推荐），无需额外调模型
    function insertAfter(trip, index, spot) {
      const reference = trip.spots[index];
      if (!reference) throw new Error('目标景点不存在');
      const patched = { ...spot, day: reference.day, period: reference.period, time: spot.time || '自定义' };
      const spots = [...trip.spots.slice(0, index + 1), patched, ...trip.spots.slice(index + 1)];
      return update(trip, spots);
    }

    // 一键按地理顺路重排每天的景点
    function optimizeOrder(trip) {
      const optimized = core.optimizeRouteByDay(trip.spots, trip.origin);
      return update(trip, optimized);
    }

    return { update, replace, moveSpot, patchSpot, insertAfter, optimizeOrder };
  }

  function readDays(trip, core) {
    // 旧版历史记录没有 days 字段，按原行程天数迁移，随后编辑仍保留该值。
    const days = trip.days ?? Math.max(0, ...core.normalizeItinerary(trip.spots).map(spot => Number(spot.day.match(/\d+/)[0])));
    if (!Number.isInteger(days) || days < 1) throw new Error('行程天数无效');
    return days;
  }

  root.TripModel = { create };
})(window);
