"use strict"
const { scenarios } = require("../data.js")
const opponents = require("./opponent-options.js")

const entries = Object.entries(scenarios)
const formationScenarios = Object.keys(scenarios)
const practiceScenarios = new Set(["IBS-S-04", "IBS-S-10"])
const labels = Object.fromEntries(entries.map(([id, s]) => [
	id, s.title + (practiceScenarios.has(id) ? "（开放海域练习）" : "") + " · " + id,
]))
const ids = Object.fromEntries(entries.map(([id]) => [labels[id], id]))
const defaultId = "IBS-S-03"

function scenarioId(value) {
	return Object.hasOwn(labels, value) ? value : (Object.hasOwn(ids, value) ? ids[value] : defaultId)
}

function normalize(id, options = {}) {
	const required = scenarios[id].optional_rules || []
	const enabled = (key) => required.includes(key) || options[key] === true
	return {
		mode: options.mode === "formation" && formationScenarios.includes(id) ? "formation" : "classic",
		opponent: opponents.normalize(options),
		radar: enabled("radar"),
		malfunction_66: enabled("malfunction_66"),
		hidden_damage: enabled("hidden_damage"),
		searchlights: enabled("searchlights"),
		torpedoDetection: Number.isInteger(options.torpedo_detection) && options.torpedo_detection >= 0 &&
			options.torpedo_detection <= 6 ? options.torpedo_detection : 0,
		blindTorpedoes: enabled("blind_torpedoes"),
		smoke: enabled("smoke"),
		starShells: enabled("star_shells"),
		squalls: enabled("squalls"),
		squallHexes: typeof options.squall_hexes === "string"
			? [...new Set(options.squall_hexes.slice(0, 280).toUpperCase().split(/[\s,，、]+/).filter(Boolean))].slice(0, 32) : [],
		mapStyle: options.map_style === "night" ? "night" : "day",
		practice: practiceScenarios.has(id),
	}
}

module.exports = { formationScenarios, practiceScenarios, labels, defaultId, scenarioId, normalize }
