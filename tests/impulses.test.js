"use strict"
const { test } = require("node:test")
const assert = require("node:assert/strict")
const rules = require("../iron-bottom-sound/rules.js")
const game = require("../iron-bottom-sound/modules/game.js")
const core = require("../iron-bottom-sound/modules/core.js")
const hex = require("../iron-bottom-sound/modules/hex.js")
const clock = require("../iron-bottom-sound/modules/impulses.js")

const axis = "IBS-U-KM-KARL-GALSTER"
const allied = "IBS-U-RN-JAVELIN"
const reference = [[], [4], [3,6], [2,5,8], [2,4,6,8], [1,2,4,6,8],
	[1,2,4,6,7,8], [1,2,3,4,6,7,8], [1,2,3,4,5,6,7,8]]

function isolated({ ship = "O20", heading = 6, fish = "O15", speed = 8, range = 30 } = {}) {
	const state = rules.setup(9, "IBS-S-03", {})
	for (const item of Object.values(state.ships)) item.position = null
	state.ships[axis].position = hex.fromLabel("C3")
	state.ships[allied].position = hex.fromLabel(ship)
	state.ships[allied].heading = heading
	const track = {
		id: "test", shipId: axis, side: "axis", type: state.ships[axis].torpedoType, heading: 3,
		position: hex.fromLabel(fish), remaining: range, traveled: 0, salvo: 1,
		speedCycle: [speed,speed,speed], launchTurn: state.turn, launchInterval: 0, contacts: [],
	}
	state.torpedoTracks = [track]
	return [state, track]
}

for (const [speed, expected] of reference.entries()) {
	test("ship and torpedo use the source interval row for " + speed + " MF", () => {
		const [state] = isolated({ ship: "C10", heading: 3, fish: "O10", speed })
		game.resolveMovement(state, game.compileRoutes(state, { [allied]: String(speed) }))
		for (const kind of ["ship_step", "torpedo_step"]) {
			assert.deepEqual(state.movementEvents.filter((e) => e.type === kind).map((e) => e.interval), expected)
		}
		assert.deepEqual(clock.intervals(speed), expected)
		assert.deepEqual(state.movementEvents.filter((e) => e.type === "movement_interval_resolved").map((e) => e.interval), reference[8])
	})
}

test("120-degree turns consume a scheduled MF on the same hex", () => {
	const [state] = isolated({ ship: "O15", heading: 3 })
	state.torpedoTracks = []
	const route = game.compileRoutes(state, { [allied]: "1PP1" })
	game.resolveMovement(state, route)
	const steps = state.movementEvents.filter((e) => e.type === "ship_step")
	assert.deepEqual(steps.map(({ interval, hex: label, heading }) => [interval,label,heading]),
		[[2,"O16",3], [5,"O16",1], [8,"P15",1]])
})

for (const [ship, heading, plan, expected] of [
	["O16",6,"8","edge_crossing"], ["O17",6,"8","same_hex"],
	["O16",3,"8",null], ["O16",6,"0","same_hex"],
]) {
	test("time-aligned contact " + [ship, heading, plan, expected].join("/"), () => {
		const [state, track] = isolated({ship, heading})
		game.resolveMovement(state, game.compileRoutes(state, { [allied]: plan }))
		assert.equal(track.contacts[0]?.kind || null, expected)
		if (expected) assert.equal(track.traveled, 1)
	})
}

test("stationary torpedo can be contacted after its last step for this turn", () => {
	const [state, track] = isolated({ speed: 2 })
	game.resolveMovement(state, game.compileRoutes(state, { [allied]: "3" }))
	assert.equal(track.contacts[0].interval, 8)
})
test("friendly contact uses the last range hex and is removed only after effects", () => {
	const [state, track] = isolated({ ship: "O16", speed: 1, range: 1 })
	state.ships[allied].side = "axis"
	game.resolveMovement(state, {})
	assert.equal(track.contacts[0].ship, allied)
	assert.equal(track.remaining, 0)
	assert.equal(state.torpedoTracks.length, 1)
	game.resolveTorpedoes(state)
	assert.equal(state.torpedoTracks.length, 0)
})
test("a grounded torpedo cannot contact a ship in its old hex", () => {
	const [state, track] = isolated({ ship: "O14", heading: 3, speed: 2 })
	state.land = ["O16"]
	game.resolveMovement(state, game.compileRoutes(state, { [allied]: "1" }))
	assert.equal(track.contacts.length, 0)
	assert.equal(state.torpedoTracks.length, 0)
})
test("contact aspect/speed is frozen before later movement and damage", () => {
	const [state, track] = isolated({ ship: "O17" })
	game.resolveMovement(state, game.compileRoutes(state, { [allied]: "1P1" }))
	assert.deepEqual(track.contacts[0], { ship: allied, interval: 2, kind: "same_hex", heading: 6, speed: 2 })
	assert.equal(state.ships[allied].heading, 5)
	state.ships[allied].speed = 0
	game.resolveTorpedoes(state)
	assert.equal(state.movementEvents.find((e) => e.type === "torpedo_attack").aspect, "bow_stern")
})

test("a crossing marks the contact pulse and publishes a miss only after both gunnery orders", () => {
	const [state] = isolated({ ship: "O16", heading: 6 })
	state.visibility = { Axis: 0, Allies: 0 }
	state.seed = 0
	game.resolveMovement(state, game.compileRoutes(state, { [allied]: "8" }))
	state.state = state.phase = "gunnery"
	const pending = { interval: 1, target: null, kind: "edge_crossing", position: "O16" }
	assert.deepEqual(rules.view(state, "Axis").torpedoCombat.contacts, [pending])
	assert.deepEqual(rules.view(state, "Axis").torpedoCombat.results, [])
	assert.deepEqual(rules.view(state, "Allies").torpedoCombat.contacts, [])
	const playback = rules.query(state, "Axis", "movement_replay", { turn: 1 })
	assert.deepEqual(playback.frames[0].contacts, [])
	assert.deepEqual(playback.frames[1].contacts, [pending])
	assert.deepEqual(playback.frames[2].contacts, [])

	rules.action(state, "Axis", "submit", {})
	assert.deepEqual(rules.view(state, "Axis").torpedoCombat.results, [])
	rules.action(state, "Allies", "submit", {})
	assert.deepEqual(rules.view(state, "Axis").torpedoCombat.results, [{ interval: 1, target: null, hits: 0 }])
	assert.deepEqual(rules.view(state, "Allies").torpedoCombat.results, [])
	state.movementReplays[1].at(1).torpedoes[0][3] |= 2
	const alliedNotice = rules.view(state, "Allies").torpedoCombat
	assert.equal(alliedNotice.results[0].target, state.ships[allied].name)
	assert.equal(alliedNotice.results[0].hits, 0)
})

test("a torpedo exposes each applied effect only to a permitted viewer, including in replay", () => {
	const [state, track] = isolated({ ship: "O16", heading: 1 })
	state.ships[axis].position = hex.fromLabel("M15")
	state.land = []
	state.visibility = { Axis: 10, Allies: 0 }
	state.options.hidden_damage = true
	state.seed = 4
	track.salvo = 2
	clock.emit(state, "torpedo_launched", { track: track.id, ship: axis, interval: 0 })
	game.resolveMovement(state, {})
	state.state = state.phase = "gunnery"
	rules.action(state, "Axis", "submit", {})
	assert.equal(rules.view(state, "Allies").turnReport, null)
	rules.action(state, "Allies", "submit", {})
	const outgoing = rules.view(state, "Axis").turnReport.torpedoes[0]
	assert.equal(outgoing.sourceId, axis)
	assert.equal(outgoing.targetId, allied)
	assert.equal(outgoing.hits, 2)
	assert.equal(outgoing.effects, null)
	assert.equal(outgoing.damageHidden, true)
	const defender = rules.view(state, "Allies").turnReport
	const incoming = defender.torpedoes[0]
	assert.equal(incoming.sourceId, null)
	assert.equal(incoming.roll, null)
	assert.equal(incoming.targetId, allied)
	assert.equal(incoming.effects[0].hull, 5)
	assert.equal(incoming.effects[0].sunk, true)
	assert.equal(incoming.effects[1].fire, 1)
	assert.equal(defender.incidents[0].kind, "fire")
	assert.equal(defender.incidents[0].change.fire, -1)

	state.state = state.phase = "gunnery"
	rules.action(state, "Axis", "submit", {})
	rules.action(state, "Allies", "submit", {})
	assert.equal(rules.view(state, "Allies").turnReport.turn, 2)
	const loaded = JSON.parse(JSON.stringify(state))
	const read = (role, perspective) => rules.query(loaded, role, "movement_replay", { turn: 1, perspective }).turnReport
	assert.deepEqual(read("Allies", "allies").torpedoes[0], incoming)
	loaded.state = "game_over"
	assert.equal(read("Observer", "god").torpedoes[0].sourceId, axis)
	assert.equal(read("Observer", "axis").torpedoes[0].effects, null)
	delete loaded.combatHistory[1].torpedoes
	const legacy = read("Observer", "god").torpedoes[0]
	assert.equal(legacy.hits, 2)
	assert.equal(legacy.effects, null)
	assert.equal(legacy.damageHidden, false)
})

test("RTT seals both routes before torpedo planning and launches on the selected MF", () => {
	let state = rules.setup(42, "IBS-S-03", { radar: true })
	for (const role of rules.roles()) rules.action(state, role, "submit", {})
	rules.action(state, "Axis", "submit", { plans: { [axis]: "4" } })
	assert.deepEqual(rules.view(state, "Allies").actions.submit, ["orders"])
	assert.equal(rules.view(state, "Observer").ships.length, 0)
	rules.action(state, "Allies", "submit", {})
	assert.equal(state.phase, "torpedo")
	assert.equal(hex.toLabel(state.ships[axis].position), "O14")
	assert.deepEqual(rules.view(state, "Axis").launchOptions[axis].points[2], { mf: 2, interval: 4, hex: "M15", heading: 4 })
	assert.equal(rules.view(state, "Allies").launchOptions[axis], undefined)
	const payload = { torpedoes: [{ ship_id: axis, launcher_id: "TT1", count: 1, launch_side: "port", launch_angle: "A", mf: 2, setting: 0 }] }
	state = JSON.parse(JSON.stringify(state))
	rules.action(state, "Axis", "submit", payload)
	const initial = JSON.parse(JSON.stringify(state))
	rules.action(state, "Allies", "submit", {})
	rules.action(initial, "Allies", "submit", {})
	assert.deepEqual(state, initial)
	assert.equal(state.phase, "gunnery")
	const launch = state.movementEvents.find((event) => event.type === "torpedo_launched")
	assert.equal(launch.interval, 4)
	assert.deepEqual(launch.firstTurnMoveIntervals, [5,6,7,8])
	assert.deepEqual(state.movementEvents.filter((e) => e.type === "torpedo_step").map((e) => e.interval), [5,6,7,8])
	assert.equal(state.ships[axis].positionLabel, "K16")
})
test("formation lead and tail move on the same shared clock", () => {
	const state = rules.setup(7, "IBS-S-03", { mode: "formation" })
	for (const role of rules.roles()) rules.action(state, role, "submit", {})
	assert.equal(state.phase, "reinforcement")
	for (const role of rules.roles()) rules.action(state, role, "submit", {})
	const team = state.columns.axis[0]
	const initial = team.members.map((id) => hex.toLabel(state.ships[id].position))
	rules.action(state, "Axis", "submit", { plans: { [team.members[0]]: "1" } })
	rules.action(state, "Allies", "submit", {})
	for (const role of rules.roles()) rules.action(state, role, "submit", {})
	assert.equal(state.phase, "gunnery")
	assert.equal(state.ships[team.members[1]].positionLabel, initial[0])
	assert.equal(state.ships[team.members[2]].positionLabel, initial[1])
	for (const id of team.members) {
		assert.deepEqual(state.movementEvents.filter((e) => e.ship === id).map((e) => e.interval), [4])
	}
	assert.deepEqual(rules.view(state, "Allies").formations.map((item) => item.id), state.columns.allies.map((item) => item.id))
})

test("lobby option normalization and the radar and hidden damage switches affect views", () => {
	const visible = rules.setup(19, "IBS-S-03", { radar: true, hidden_damage: true })
	const observer = visible.ships[axis]
	const target = visible.ships[allied]
	for (const ship of Object.values(visible.ships)) ship.position = null
	observer.position = hex.fromLabel("B5")
	observer.radar = true
	target.position = hex.fromLabel("P5")
	assert.equal(game.canSee(visible, observer, target), true)
	assert.equal(rules.view(visible, "Axis").ships.find((ship) => ship.id === allied).hull, null)
	assert.equal(rules.view(visible, "Axis").score, null)
	visible.land = ["P6"]
	assert.equal(game.canSee(visible, observer, target), false)
	visible.land = []
	visible.options.radar = false
	assert.equal(game.canSee(visible, observer, target), false)
	assert.equal(rules.setup(1, "IBS-S-05", { radar: false }).options.radar, true)
	assert.equal(rules.setup(1, "IBS-S-05", { mode: "formation" }).options.mode, "formation")
})

test("66 malfunction table is deterministic and prevents firing during power loss", () => {
	const state = rules.setup(19, "IBS-S-03", { malfunction_66: true })
	const ship = state.ships[axis]
	const seed = Array.from({length: 300}, (_, index) => index + 1).find((candidate) =>
		core.roll2d6({ seed: candidate }) === 2)
	assert.ok(seed)
	state.seed = seed
	game.resolveMalfunction(state, ship)
	assert.equal(ship.gunsDisabledUntil, state.turn + 2)
	const target = state.ships[allied]
	target.position = hex.neighbor(ship.position, ship.heading, state.mapColumns, state.mapRows)
	game.resolveGunnery(state, { axis: [{ ship_id: axis, target_id: allied }] })
	assert.equal(ship.fired, false)
})

test("every lobby scenario starts with supported art for all ships", () => {
	const { existsSync } = require("node:fs")
	const path = require("node:path")
	const manifest = require("../iron-bottom-sound/assets/ship-art")
	assert.equal(rules.scenarios.length, 16)
	for (const label of rules.scenarios) {
		const state = rules.setup(8, label, {})
		assert.equal(state.movementTiming, "greg-courter-8-v1")
		for (const ship of Object.values(state.ships)) {
			assert.ok(manifest[ship.id], ship.id)
			assert.ok(existsSync(path.join(__dirname, "..", "iron-bottom-sound", "assets", "ships", manifest[ship.id])))
			assert.ok(existsSync(path.join(__dirname, "..", "iron-bottom-sound", "assets", "portraits", ship.id.toLowerCase() + ".webp")), ship.id)
		}
	}
})
