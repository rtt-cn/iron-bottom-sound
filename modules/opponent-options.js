"use strict"

;(function () {
	const profiles = {
		balanced: "均衡",
		fleet: "大舰队编队",
		line: "长纵队",
		cautious: "保守",
		rc_coordinated: "协同舰队",
		rc_t_hunter: "T 头猎手",
		rc_torpedo_wings: "雷击双翼",
		rc_screen: "护航屏卫",
		rc_pincer: "分进合击",
	}
	const levels = {
		easy: { label: "训练", description: "倾向直航，优先选择近距离鱼雷机会。",
			candidates: 10, visits: 400, tactics: .6, torpedoPulses: 3 },
		standard: { label: "标准", description: "按所选风格兼顾射界、航路风险与友舰配合。",
			candidates: 28, visits: 4500, tactics: 1, torpedoPulses: 8 },
		hard: { label: "挑战", description: "搜索更多联合航路，炮击更重视命中条件和总火力。",
			candidates: 48, visits: 11000, tactics: 1.4, torpedoPulses: 8 },
	}
	function selected(table, value, fallback) {
		return typeof value === "string" && Object.hasOwn(table, value) ? value : fallback
	}
	function normalize(options) {
		if (options?.opponent !== "pve") return null
		const player = options.player_side === "Allies" ? "Allies" : "Axis"
		return {
			player, bot: player === "Axis" ? "Allies" : "Axis",
			profile: selected(profiles, options.ai_profile, "rc_coordinated"),
			difficulty: selected(levels, options.ai_difficulty, "standard"),
		}
	}
	const api = { profiles, levels, normalize }
	if (typeof module !== "undefined" && module.exports) module.exports = api
	else window.IBSOpponents = api
})()
