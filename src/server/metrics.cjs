'use strict';

function todayBeijing() {
    return new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
}

// 记录 AI 与高德每日调用次数、错误数、总耗时和备用模型切换次数
function createMetrics({ db } = {}) {
    function record({ service, ok = true, ms = 0, fallback = false }) {
        if (!db || !service) return;
        const day = todayBeijing();
        const elapsed = Math.max(0, Math.round(Number(ms) || 0));
        try {
            db.prepare(`
                INSERT INTO service_metrics_daily (day, service, calls, errors, total_ms, fallbacks)
                VALUES (?, ?, 1, ?, ?, ?)
                ON CONFLICT(day, service) DO UPDATE SET
                    calls = calls + 1,
                    errors = errors + excluded.errors,
                    total_ms = total_ms + excluded.total_ms,
                    fallbacks = fallbacks + excluded.fallbacks
            `).run(day, String(service), ok ? 0 : 1, elapsed, fallback ? 1 : 0);
        } catch {
            // 指标写入失败不影响主流程
        }
    }

    function summary(limitDays = 14) {
        if (!db) return { today: {}, daily: [] };
        const rows = db.prepare(`
            SELECT day, service, calls, errors, total_ms AS totalMs, fallbacks
            FROM service_metrics_daily
            ORDER BY day DESC, service ASC
            LIMIT ?
        `).all(limitDays * 4).map(row => ({
            ...row,
            avgMs: row.calls ? Math.round(row.totalMs / row.calls) : 0,
            errorRate: row.calls ? Math.round((row.errors / row.calls) * 1000) / 10 : 0
        }));
        const todayKey = todayBeijing();
        const today = {};
        for (const row of rows) {
            if (row.day === todayKey) today[row.service] = row;
        }
        return { today, daily: rows };
    }

    return { record, summary };
}

module.exports = { createMetrics, todayBeijing };
