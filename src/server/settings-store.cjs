'use strict';

const { httpError } = require('./http-errors.cjs');
const { validateModelSettings, validateSourceSettings } = require('./model-settings.cjs');

// 每次操作扣的积分；0 表示免费。plan 是生成行程每天的价格，实际扣 plan × 天数
const DEFAULT_PRICING = { welcome: 10, plan: 1, refine: 1, ideas: 1, spot: 1, tips: 0 };
const PRICING_LIMIT = 10_000;
const DEFAULT_SITE = { allowRegister: true };

function createSettingsStore({ db }) {
    function read(key, fallback) {
        const row = db.prepare('SELECT value_json FROM settings WHERE key = ?').get(key);
        return row ? JSON.parse(row.value_json) : fallback;
    }

    function write(key, value) {
        db.prepare(`
            INSERT INTO settings (key, value_json) VALUES (?, ?)
            ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        `).run(key, JSON.stringify(value));
    }

    return {
        // 后台配置的模型，没配置时返回 undefined
        model: () => read('model', undefined),
        fallbackModel: () => read('fallback_model', undefined),
        amapKey: () => read('amap', {}).amapKey || '',
        sourceConfig() {
            const amapKey = this.amapKey();
            return amapKey ? { amapKey } : undefined;
        },
        pricing: () => ({ ...DEFAULT_PRICING, ...read('pricing', {}) }),
        // 老数据里可能还有已下线的店铺链接 buyUrl，只取注册开关
        site: () => ({ allowRegister: read('site', {}).allowRegister ?? DEFAULT_SITE.allowRegister }),

        // apiKey 留空表示沿用已保存的 Key
        saveModel(input) {
            const saved = read('model', undefined);
            const apiKey = String(input?.apiKey || '').trim() || saved?.apiKey || '';
            const model = validateModelSettings({ apiUrl: input?.apiUrl, model: input?.model, apiKey });
            write('model', model);
            return model;
        },
        saveFallbackModel(input) {
            if (input?.clear) {
                db.prepare('DELETE FROM settings WHERE key = ?').run('fallback_model');
                return null;
            }
            const saved = read('fallback_model', undefined);
            const apiKey = String(input?.apiKey || '').trim() || saved?.apiKey || '';
            const model = validateModelSettings({ apiUrl: input?.apiUrl, model: input?.model, apiKey });
            write('fallback_model', model);
            return model;
        },
        withSavedKey(input) {
            const apiKey = String(input?.apiKey || '').trim() || read('model', undefined)?.apiKey || '';
            return { apiUrl: input?.apiUrl, model: input?.model, apiKey };
        },
        withSavedFallbackKey(input) {
            const apiKey = String(input?.apiKey || '').trim() || read('fallback_model', undefined)?.apiKey || '';
            return { apiUrl: input?.apiUrl, model: input?.model, apiKey };
        },
        saveAmap(input) {
            if (input?.clear) return write('amap', {});
            const source = validateSourceSettings({ amapKey: input?.amapKey });
            if (!source) throw badRequest('请填写高德 Key');
            write('amap', source);
        },
        savePricing(input) {
            const current = this.pricing();
            const pricing = {};
            for (const key of Object.keys(DEFAULT_PRICING)) {
                const raw = input?.[key];
                const value = raw === undefined && key === 'refine' ? current.refine : Number(raw);
                if (!Number.isInteger(value) || value < 0 || value > PRICING_LIMIT) throw badRequest(`积分必须是 0 到 ${PRICING_LIMIT} 的整数`);
                pricing[key] = value;
            }
            write('pricing', pricing);
            return pricing;
        },
        saveSite(input) {
            const site = this.site();
            if (input?.allowRegister !== undefined) site.allowRegister = Boolean(input.allowRegister);
            write('site', site);
            return site;
        },

        // 给后台看的配置：Key 只显示尾号
        describe() {
            const model = read('model', undefined);
            const fallbackModel = read('fallback_model', undefined);
            const amapKey = this.amapKey();
            return {
                model: model ? { apiUrl: model.apiUrl, model: model.model, keyTail: tail(model.apiKey) } : null,
                fallbackModel: fallbackModel ? { apiUrl: fallbackModel.apiUrl, model: fallbackModel.model, keyTail: tail(fallbackModel.apiKey) } : null,
                amap: amapKey ? { keyTail: tail(amapKey) } : null,
                pricing: this.pricing(),
                site: this.site()
            };
        }
    };
}

function tail(value) {
    return String(value || '').slice(-4);
}

function badRequest(message) {
    return httpError({ status: 400, code: 'BAD_REQUEST', message });
}

module.exports = { createSettingsStore, DEFAULT_PRICING };
