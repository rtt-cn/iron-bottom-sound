"use strict"

const { writeFileSync } = require("node:fs")
const rules = require("../iron-bottom-sound/rules.js")

const results = []
for (const scenario of rules.scenarios) {
	for (const mode of ["classic", "formation"]) {
		for (const player of rules.roles()) {
			for (const seed of [7, 19]) {
				const game = rules.setup(seed, scenario, { mode, opponent: "pve", player_side: player,
					ai_profile: "rc_coordinated", ai_difficulty: "standard" })
				for (let step = 0; game.state !== "game_over" && step < game.maxTurns * 4 + 2; step++) {
					const stage = game.turn + ":" + game.phase
					const suggestion = rules.query(game, player, "order_draft", { stage, profile: "balanced" })
					rules.action(game, player, "submit", ["orders", { ...suggestion?.draft, stage }])
					if (game.lastError[player]) break
				}
				results.push({ scenario: game.scenario, mode, player, seed, turn: game.turn, state: game.state,
					error: game.state === "game_over" ? undefined : game.lastError[player] || "未到达终局" })
			}
		}
	}
	console.log(scenario, results.filter((row) => scenario.endsWith(row.scenario) && row.state === "game_over").length + "/8")
}
const failures = results.filter((row) => row.state !== "game_over")
const report = { completed: results.length - failures.length, total: results.length, failures, results }
if (process.argv[2]) writeFileSync(process.argv[2], JSON.stringify(report, null, 2) + "\n")
console.log(JSON.stringify({ completed: report.completed, total: report.total, failures }, null, 2))
if (failures.length) process.exitCode = 1
