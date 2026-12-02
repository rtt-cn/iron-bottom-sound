"use strict"
const { test } = require("node:test")
const assert = require("node:assert/strict")
const rules = require("../iron-bottom-sound/rules.js")
const gameRules = require("../iron-bottom-sound/modules/game.js")
const fire = require("../iron-bottom-sound/modules/fire-control.js")
const night = require("../iron-bottom-sound/modules/night-options.js")
const { fromLabel } = require("../iron-bottom-sound/modules/hex.js")

const axis = "IBS-U-KM-KARL-GALSTER"
const allied = "IBS-U-RN-JAVELIN"
const stage = (game) => game.turn + ":" + game.phase
const queryDraft = (game, role, existing) => rules.query(game, role, "order_draft", { stage: stage(game), existing }).draft
const submit = (game, role, orders = {}) => rules.action(game, role, "submit", ["orders", { ...orders, stage: stage(game) }])

test("draft query is read-only, seat-scoped, stage-checked and preserves an explicit plan", () => {
	const game = rules.setup(15, "IBS-S-03", {})
	for (const role of rules.roles()) submit(game, role)
	const before = JSON.stringify(game)
	const draft = queryDraft(game, "Axis", { plans: { [axis]: "4", [allied]: "6" } })
	assert.equal(draft.plans[axis], "4")
	assert.equal(draft.plans[allied], undefined)
	assert.equal(JSON.stringify(game), before)
	assert.equal(rules.query(game, "Observer", "order_draft", { stage: stage(game) }), null)
	assert.equal(rules.query(game, "Axis", "order_draft", { stage: "99:movement" }), null)
	submit(game, "Axis", draft)
	assert.equal(rules.query(game, "Axis", "order_draft", { stage: stage(game) }), null)
	assert.ok(queryDraft(game, "Allies").plans[allied])
})

test("upstream-style assistant choices use distinct legal routes", () => {
	const choices = new Set()
	const start = rules.setup(7, "IBS-S-03", {})
	for (const role of rules.roles()) submit(start, role)
	const profiles = rules.view(start, "Axis").assistantProfiles
	for (const { id } of profiles) {
		const game = structuredClone(start)
		const draft = rules.query(game, "Axis", "order_draft", { stage: stage(game), profile: id }).draft
		choices.add(JSON.stringify(draft.plans))
		submit(game, "Axis", draft)
		assert.equal(game.lastError.Axis, undefined)
	}
	assert.equal(profiles.length, 9)
	assert(choices.size > 1)
})

test("PvE uses one human RTT seat and resolves the AI in the same submission", () => {
	assert.deepEqual(rules.roles(), ["Axis", "Allies"])
	for (const [mode, player, bot] of [["classic", "Axis", "Allies"], ["formation", "Allies", "Axis"]]) {
		const options = { mode, opponent: "pve", player_side: player, ai_difficulty: "hard", ai_profile: "rc_screen" }
		assert.deepEqual(rules.roles("IBS-S-03", options), [player])
		let game = rules.setup(7, "IBS-S-03", options)
		assert.equal(game.active, player)
		assert.equal(rules.view(game, player).opponent.profile, "rc_screen")
		assert.equal(rules.query(game, bot, "order_draft", { stage: stage(game) }), null)
		assert.equal(rules.view(game, bot).ships.length, 0)
		const initial = JSON.stringify(game)
		submit(game, bot)
		assert.equal(JSON.stringify(game), initial)
		for (let i = 0; game.state !== "game_over" && i < 20; i++) {
			if (game.phase === "movement" && game.turn === 1) {
				const draft = queryDraft(game, player)
				const id = Object.keys(draft.plans)[0]
				submit(game, player, { plans: { ...draft.plans, [id]: "INVALID" } })
				assert(game.lastError[player])
				assert.deepEqual(game.submitted, {})
			}
			submit(game, player, queryDraft(game, player))
			assert.equal(game.lastError[player], undefined)
			assert(!game.submitted[player] && !game.submitted[bot])
			assert.equal(game.active, game.state === "game_over" ? "None" : player)
			game = JSON.parse(JSON.stringify(game))
		}
		assert.equal(game.state, "game_over")
		assert.deepEqual(rules.view(game, player).replayTurns, [1, 2, 3, 4])
	}
})

test("track playback reads real ticks and preserves per-tick seat visibility after save reload", () => {
	let game = rules.setup(42, "IBS-S-03", {})
	game.visibility = { Axis: 0, Allies: 0 }
	for (const role of rules.roles()) submit(game, role)
	submit(game, "Axis", { plans: { [axis]: "4" } })
	submit(game, "Allies")
	submit(game, "Axis", { torpedoes: [{ ship_id: axis, launcher_id: "TT1", launch_side: "port",
		launch_angle: "A", count: 1, mf: 2, setting: 0 }] })
	submit(game, "Allies")
	game = JSON.parse(JSON.stringify(game))
	assert.deepEqual(rules.view(game, "Axis").replayTurns, [1])
	assert.deepEqual(rules.view(game, "Observer").replayTurns, [])
	assert.equal(rules.query(game, "Observer", "movement_replay", { turn: 1 }), null)
	assert.equal(rules.query(game, "Axis", "movement_replay", { turn: 99 }), null)
	assert.equal(rules.query(game, "Axis", "movement_replay", { turn: 1, perspective: "god" }), null)
	assert.equal(rules.query(game, "Axis", "movement_replay", { turn: 1, perspective: "allies" }), null)
	const result = rules.query(game, "Axis", "movement_replay", { turn: 1 })
	assert.deepEqual(result.frames.map((frame) => frame.interval), [0,1,2,3,4,5,6,7,8])
	assert.deepEqual(result.frames.map((frame) => frame.ships.find(([id]) => id === axis)[1]),
		["O14","O14","N14","N14","M15","M15","L15","L15","K16"])
	assert(result.frames.every((frame) => frame.ships.every(([id]) => id !== allied)))
	assert.deepEqual(result.frames.map((frame) => frame.torpedoes[0]?.[1] || null),
		[null,null,null,null,"M15","M16","M17","M18","M19"])
	assert.deepEqual(result.frames[6].torpedoes[0].slice(3), [1, 3, ["M15", "M16", "M17"], { firing: "M15", water: "M15" }])
	assert(rules.query(game, "Allies", "movement_replay", { turn: 1 }).frames.every((frame) => frame.torpedoes.length === 0))
	// Detection starts during interval six. Earlier unobserved positions cannot appear in the trail.
	for (const frame of game.movementReplays[1].slice(6)) frame.torpedoes[0][3] = 3
	const detection = rules.query(game, "Allies", "movement_replay", { turn: 1 })
	assert.deepEqual(detection.frames[6].torpedoes[0][5], ["M17"])
	assert.deepEqual(detection.frames[7].torpedoes[0][5], ["M17", "M18"])
	assert.equal(detection.frames[7].torpedoes[0][6], null)
	assert.ok(result.ships[axis].record.guns.length)
	assert.equal(result.ships[allied], undefined)
	const historicalHull = result.ships[axis].record.hull
	game.ships[axis].hull = 1
	rules.finish(game, "Axis", "完成")
	const omniscient = rules.query(game, "Observer", "movement_replay", { turn: 1, perspective: "god" })
	assert.equal(omniscient.frames[4].torpedoes.length, 1)
	assert.ok(omniscient.ships[allied].record.guns.length)
	assert.equal(omniscient.ships[axis].record.hull, historicalHull)
	assert.equal(rules.query(game, "Axis", "movement_replay", { turn: 1, perspective: "allies" }).ships[axis], undefined)
	delete game.movementDetails
	assert.equal(rules.query(game, "Axis", "movement_replay", { turn: 1 }).ships[axis].record, null)
})

test("an offset launch after a ship turn keeps the firing hex, water entry and torpedo heading distinct", () => {
	const game = rules.setup(42, "IBS-S-03", {})
	for (const ship of Object.values(game.ships)) if (ship.id !== axis) ship.position = null
	for (const role of rules.roles()) submit(game, role)
	submit(game, "Axis", { plans: { [axis]: "1P3" } })
	submit(game, "Allies")
	submit(game, "Axis", { torpedoes: [{ ship_id: axis, launcher_id: "TT1", launch_side: "port",
		launch_angle: "B", count: 2, mf: 2, setting: 0 }] })
	submit(game, "Allies")
	const { frames } = rules.query(game, "Axis", "movement_replay", { turn: 1 })
	const [id, ...launch] = frames[4].torpedoes[0]
	assert.deepEqual(launch, ["N14", "axis", 2, 2, ["N14"], { firing: "N15", water: "N14" }])
	assert.deepEqual(frames[5].torpedoes[0].slice(0, 2), [id, "O15"])
	assert.deepEqual(rules.view(game, "Axis").torpedoTracks[0].site, { firing: "N15", water: "N14" })
})

test("Kula Gulf accepts parallel escort routes and rejects separation at the offending pulse", () => {
	const game = rules.setup(7, "IBS-S-02", {})
	for (const role of rules.roles()) submit(game, role)
	const allies = gameRules.liveShips(game, "allies")
	const plans = Object.fromEntries(allies.map((ship) => [ship.id, "4"]))
	const separated = Object.fromEntries(allies.map((ship) => [ship.id, ship.type === "CL" ? "0" : "4"]))
	submit(game, "Allies", { plans: separated })
	assert.match(game.lastError.Allies, /区间 \d.*IBS-S-02-R3/)
	assert.equal(game.submitted.Allies, undefined)
	submit(game, "Allies", { plans })
	assert.equal(game.lastError.Allies, undefined)
	assert.ok(game.submitted.Allies)
})

test("formation reinforcements enter the complete S05 corridor only after both seats seal", () => {
	const game = rules.setup(7, "IBS-S-05", { mode: "formation" })
	while (game.turn === 1) {
		for (const role of rules.roles()) submit(game, role, queryDraft(game, role))
	}
	assert.equal(game.phase, "reinforcement")
	const legal = rules.view(game, "Axis").reinforcementOptions
	assert.deepEqual(legal.entries, ["HH9", "HH10", "HH11", "HH12", "HH13", "HH14", "HH15", "HH16"])
	assert.deepEqual(legal.ships.map((ship) => ship.name), ["天雾", "夕雾", "卯月(II)"])
	assert.equal(rules.view(game, "Allies").reinforcementOptions, null)
	const orders = legal.ships.map(({ id }, index) => ({ ship_id: id, position: legal.entries[index + 5], heading: 4, speed: index + 2 }))
	submit(game, "Axis", { reinforcements: [{ ...orders[0], position: "A1" }] })
	assert.match(game.lastError.Axis, /增援入场命令无效/)
	assert.equal(game.submitted.Axis, undefined)
	submit(game, "Axis", { reinforcements: orders })
	assert(orders.every(({ ship_id }) => !game.ships[ship_id].position))
	submit(game, "Allies")
	assert.equal(game.phase, "movement")
	assert.equal(rules.view(game, "Axis").reinforcementNotices.length, 3)
	assert.equal(rules.view(game, "Allies").reinforcementNotices.length, 0)
	const plans = queryDraft(game, "Axis").plans
	for (const { ship_id, position, heading, speed } of orders) {
		const ship = game.ships[ship_id]
		assert.deepEqual([ship.positionLabel, ship.heading, ship.speed], [position, heading, speed])
		assert(game.columns.axis.some((column) => column.members.includes(ship_id)))
		assert.equal(typeof plans[ship_id], "string")
	}
})

test("movement preview traces only this seat's route and works again after sealing", () => {
	const game = rules.setup(7, "IBS-S-03", {})
	for (const role of rules.roles()) submit(game, role)
	const params = { stage: stage(game), request: 3, plans: { [axis]: "4", [allied]: "4" } }
	const preview = rules.query(game, "Axis", "movement_preview", params)
	assert.equal(preview.request, 3)
	assert.deepEqual(preview.ships.map(({ id, position }) => [id, position]), [[axis, "K16"]])
	assert.equal(rules.query(game, "Observer", "movement_preview", params), null)
	submit(game, "Axis", params)
	submit(game, "Allies")
	assert.equal(rules.query(game, "Axis", "movement_preview", { stage: stage(game) }).ships.find((ship) => ship.id === axis).position, "K16")
})

test("S01 reserves wait until turn four and enter only on a successful reinforcement roll", () => {
	for (const [seed, expected] of [[7, false], [8, true]]) {
		const game = rules.setup(seed, "IBS-S-01", { mode: "formation" })
		while (game.turn < 4) {
			assert.equal(rules.view(game, "Axis").reinforcementOptions, null)
			for (const role of rules.roles()) submit(game, role, queryDraft(game, role))
		}
		assert.equal(game.phase, "reinforcement")
		assert.equal(game.reinforcement.available, expected)
		const draft = queryDraft(game, "Axis")
		assert.equal(draft.reinforcements.length, expected ? 8 : 0)
		submit(game, "Axis", draft)
		submit(game, "Allies")
		assert.equal(rules.view(game, "Axis").reinforcementNotices.length, expected ? 8 : 0)
		for (const order of draft.reinforcements) assert.equal(game.ships[order.ship_id].positionLabel, order.position)
	}
})

test("lobby options drive torpedo detection, rain, smoke and delayed illumination", () => {
	const game = rules.setup(7, "IBS-S-03", { torpedo_detection: 2, smoke: true, star_shells: true,
		blind_torpedoes: true, squalls: true, squall_hexes: "A2，A2 ZZ999" })
	const ship = game.ships[axis]
	assert.equal(game.options.torpedoDetection, 2)
	assert.equal(game.markers.length, 1)
	assert(night.weatherBlocked(game, fromLabel("A2")))
	const tracks = [
		{ id: "edge", side: "allies", position: fromLabel("O16") },
		{ id: "far", side: "allies", position: fromLabel("O17") },
	]
	for (const row of Object.values(game.ships)) if (row.id !== axis) row.position = null
	game.torpedoTracks.push(...tracks)
	assert.deepEqual(rules.view(game, "Axis").torpedoTracks.map((track) => track.id), ["edge"])
	tracks[1].revealed = true
	assert.equal(rules.view(game, "Axis").torpedoTracks.length, 2)
	const group = night.actions(game, [ship]).illumination[axis][0]
	const plan = night.clean(game, new Map([[axis, ship]]), { smoke: [axis], illumination: [
		{ ship_id: axis, hex: "O15", ...group },
	] })
	night.applyGunnery(game, plan)
	assert.equal(night.smokeModifier(game, fromLabel("O13"), fromLabel("O17")), 6)
	assert.equal(game.pendingIllumination[0].turn, 2)
	assert.equal(night.starLit(game, fromLabel("O15")), false)
	night.clearRound(game)
	assert.equal(night.smokeModifier(game, fromLabel("O13"), fromLabel("O17")), 0)
	game.turn = 2
	night.afterMovement(game, gameRules.scenarioOf(game))
	assert.equal(game.pendingIllumination.length, 0)
	assert(game.log.some((line) => /照明弹检定/.test(line)))
})

function weaponFixture() {
	const game = rules.setup(2, "IBS-S-03", { searchlights: true })
	for (const ship of Object.values(game.ships)) ship.position = null
	const a = game.ships[axis]
	const b = game.ships[allied]
	a.position = fromLabel("O14")
	b.position = fromLabel("R14")
	a.heading = 2
	b.heading = 5
	a.guns = [{ id: "M", arcs: ["bow", "port", "starboard"], firepower: 4, caliber: 5, kind: "primary", destroyed: false }]
	b.guns = [{ id: "M", arcs: ["bow", "port", "starboard"], firepower: 4, caliber: 5, kind: "primary", destroyed: false }]
	game.state = game.phase = "gunnery"
	return [game, a, b]
}

test("legal shot and light share terrain gates and the aid-sheet searchlights shift the shot", () => {
	const [game, source, target] = weaponFixture()
	const beam = { ship_id: axis, target_id: allied }
	const before = gameRules.firingSolution(game, source, target)
	const afterwards = gameRules.firingSolution(game, source, target, { lights: [beam] })
	assert(before)
	assert.equal(afterwards.modifier, before.modifier - 6)
	assert.deepEqual(fire.targets(game, "axis").searchlights[axis], [allied])
	assert.equal(fire.density(game, "axis").find(([label]) => label === "R14")[1], 4)
	game.land = ["P14", "P15", "Q14", "Q15"]
	assert.equal(gameRules.canIlluminate(game, source, target), false)
	assert.equal(gameRules.firingSolution(game, source, target), null)
	assert(!fire.density(game, "axis").some(([label]) => label === "R14"))
	source.mfcDestroyed = true
	game.land = []
	assert.equal(gameRules.canIlluminate(game, source, target), false)
})

test("sealed gunnery publishes firing lines, salvos and only visible round damage", () => {
	const [game, source, target] = weaponFixture()
	game.options.hidden_damage = true
	const order = { ship_id: axis, target_id: allied }
	submit(game, "Axis", { gunnery: [order], searchlights: [order] })
	assert.equal(rules.view(game, "Allies").resolvedLines, null)
	assert.equal(rules.view(game, "Allies").turnReport, null)
	assert(!JSON.stringify(rules.view(game, "Allies")).includes('"ship_id":"' + axis + '"'))
	submit(game, "Allies")
	const resolved = rules.view(game, "Axis").resolvedLines
	assert.equal(resolved.beams.length, 1)
	assert.equal(resolved.guns[0].firepower, 4)
	assert.equal(resolved.guns[0].to, "R14")
	assert.equal(rules.view(game, "Observer").resolvedLines, null)
	assert.equal(rules.view(game, "Observer").turnReport, null)
	const outgoing = rules.view(game, "Axis").turnReport
	assert.equal(outgoing.turn, 1)
	assert.equal(outgoing.salvos[0].sourceId, source.id)
	assert.equal(outgoing.salvos[0].targetId, target.id)
	assert.equal(outgoing.salvos[0].target, target.name)
	assert.equal(outgoing.salvos[0].hits, 2)
	assert.equal(outgoing.salvos[0].damage, null)
	assert.equal(outgoing.salvos[0].damageHidden, true)
	assert.deepEqual(outgoing.damage, [])
	const incoming = rules.view(game, "Allies").turnReport
	assert.equal(incoming.salvos[0].source, source.name)
	assert.equal(incoming.salvos[0].damage.hull, 3)
	assert.equal(incoming.damage[0].hull, target.hull)
	assert.equal(incoming.damage[0].change.speed, 3)
	game.turnReport.visible.allies = [target.id]
	const unidentified = rules.view(game, "Allies").turnReport.salvos[0]
	assert.equal(unidentified.source, null)
	assert.equal(unidentified.sourceId, null)
	assert.equal(unidentified.caliber, null)
	assert.equal(unidentified.hits, 2)
	game.state = "game_over"
	assert.equal(rules.view(game, "Observer").turnReport.damage[0].name, target.name)
})

test("practice scenarios preserve original deployments and explicitly identify their geometry", () => {
	for (const id of ["IBS-S-04", "IBS-S-10"]) {
		const g = rules.setup(7, id, {})
		assert.equal(g.scenario, id)
		assert.equal(g.options.practice, true)
		assert.deepEqual(g.land, [])
		assert(Object.values(g.ships).some((ship) => ship.position))
		assert(rules.scenarios.some((label) => label.includes("开放海域练习") && label.endsWith(id)))
	}
})

for (const mode of ["classic", "formation"]) {
	test("all 16 " + mode + " scenarios run from setup to terminal with independent draft queries", () => {
		for (const label of rules.scenarios) {
			const game = rules.setup(7, label, { mode, searchlights: true })
			for (let guard = 0; game.state !== "game_over" && guard < game.maxTurns * 4 + 4; guard++) {
				for (const role of rules.roles()) {
					if (game.state === "game_over" || game.submitted[role]) continue
					submit(game, role, queryDraft(game, role))
					assert.equal(game.lastError[role], undefined, [game.scenario, role, stage(game), game.lastError[role]].join(" "))
				}
			}
			assert.equal(game.state, "game_over", game.scenario)
			assert.equal(Object.keys(game.movementReplays).length, game.turn, game.scenario)
			assert(game.victory, game.scenario)
		}
	})
}

test("a stalled formation can propose permanent detachment without performing it before both submissions", () => {
	const game = rules.setup(7, "IBS-S-03", { mode: "formation" })
	for (const role of rules.roles()) submit(game, role)
	for (const role of rules.roles()) submit(game, role)
	const group = game.columns.axis[0]
	const leader = game.ships[group.members[0]]
	const stalled = game.ships[group.members[1]]
	leader.previousSpeed = 6
	stalled.speedDamageTrack = [[0], [0], [0]]
	const proposal = queryDraft(game, "Axis")
	assert(proposal.detachments.includes(stalled.id))
	assert.equal(stalled.withdrawing, undefined)
	submit(game, "Axis", proposal)
	assert.equal(stalled.withdrawing, undefined)
	rules.action(game, "Axis", "undo")
	assert.equal(stalled.withdrawing, undefined)
	submit(game, "Axis", proposal)
	submit(game, "Allies", queryDraft(game, "Allies"))
	assert.equal(stalled.withdrawing, true)
	assert(!group.members.includes(stalled.id))
	assert.equal(rules.view(game, "Axis").launchOptions[stalled.id], undefined)
})
