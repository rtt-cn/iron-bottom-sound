"use strict"

const gameMod = require("./modules/game.js")
const formation = require("./modules/formation.js")
const core = require("./modules/core.js")
const hex = require("./modules/hex.js")
const clock = require("./modules/impulses.js")
const escorts = require("./modules/escorts.js")
const data = require("./data.js")
const lobby = require("./modules/options.js")

const fireControl = require("./modules/fire-control.js")
const assistant = require("./modules/draft-assistant.js")
const opponents = require("./modules/opponent-options.js")
const replay = require("./modules/movement-replay.js")
const reinforcements = require("./modules/reinforcements.js")

const shipRecords = require("./modules/ship-records.js")
const night = require("./modules/night-options.js")

const ROLES = ["Axis", "Allies"]
const PHASES = {
	formation_setup: "编队初设", reinforcement: "增援确认", movement: "移动计划",
	torpedo: "鱼雷命令", gunnery: "炮击命令",
}
const sideOf = { Axis: "axis", Allies: "allies" }
const seatName = { Axis: "轴心", Allies: "同盟" }

exports.roles = function (_scenario, rawOptions) {
	const opponent = opponents.normalize(rawOptions)
	return opponent ? [opponent.player] : ROLES.slice()
}
exports.scenarios = Object.values(lobby.labels)
exports.default_scenario = lobby.labels[lobby.defaultId]

exports.setup = function (seed, scenario, options) {
	const id = lobby.scenarioId(scenario)
	const game = gameMod.create(seed >>> 0, id, lobby.normalize(id, options || {}))
	game.publicLog = game.log.slice()
	game.lastError = {}
	if (game.options.mode === "formation") {
		game.phase = game.state = "formation_setup"
		game.columns = formation.initialColumns(game)
	} else reinforcements.prepare(game)
	if (game.options.opponent) game.active = game.options.opponent.player
	return game
}

exports.view = function (game, player) {
	const opponent = game.options.opponent
	if (player === opponent?.bot) player = "Observer"
	const side = sideOf[player]
	const ownShips = side ? gameMod.liveShips(game, side) : []
	const end = game.state === "game_over"
	const other = player === "Axis" ? "Allies" : "Axis"
	const hideDamage = game.options.hidden_damage && !end
	const definition = gameMod.scenarioOf(game)
	const view = {
		state: game.state, active: game.active,
		prompt: side ? "等待对方提交" : "观战中",
		log: game.publicLog || [],
		report: end ? game.log : null,
		actions: null, turn: game.turn, maxTurns: game.maxTurns,
		mode: game.options.mode || "classic",
		movementTiming: game.movementTiming,
		intervalTable: Object.fromEntries(Object.keys(clock.chart.rows).map((speed) => [speed, clock.intervals(Number(speed))])),
		options: game.options,
		visibility: side ? game.visibility[player] : null,
		scenario: { id: game.scenario, title: definition.title, date: definition.date, columns: game.mapColumns, rows: game.mapRows },
		score: hideDamage ? null : gameMod.scenarioScore(game),
		assistantProfiles: assistant.profiles,
		opponent: opponent ? { ...opponent, styleLabel: opponents.profiles[opponent.profile],
			difficultyLabel: opponents.levels[opponent.difficulty].label } : null,
		reinforcementNotices: side ? (game.reinforcementNotices?.[side] || []) : [],
		submitted: side ? { me: !!game.submitted[player], other: !!game.submitted[other] } : null,
		ships: [], torpedoTracks: [], launchOptions: {},
		nightActions: side && game.phase === "gunnery" && !game.submitted[player] ? night.actions(game, ownShips) : null,
		weaponOptions: side && game.phase === "gunnery" && !game.submitted[player] ? fireControl.targets(game, side) : null,
		reinforcementOptions: side && !game.submitted[player] ? reinforcements.candidates(game, side) : null,
		replayTurns: side || end ? Object.keys(game.movementReplays || {}).map(Number) : [],
		resolvedLines: game.phase === "gunnery" ? null : fireControl.resolvedLines(game, side),
		turnReport: fireControl.turnReport(game, side),
		formations: formation.viewColumns(game, side),
		terrain: game.terrain,
		revealOptions: side && game.options.blindTorpedoes && game.phase === "torpedo"
			? game.torpedoTracks.filter((track) => track.side === side && !track.revealed)
				.map((track) => ({ id: track.id, position: hex.toLabel(track.position) })) : [],
		markers: game.markers.filter((m) => m.position && ["storm", "squall", "star_shell", "smoke"].includes(m.kind))
			.map((m) => ({ kind: m.kind, position: hex.toLabel(m.position) })),
		error: side ? game.lastError?.[player] || null : null,
	}
	for (const ship of Object.values(game.ships)) {
		const own = side === ship.side
		const detected = !own && !!side && ownShips.some((mine) => gameMod.canSee(game, mine, ship))
		if (!own && !detected && !end) continue
		const showHealth = own || !hideDamage
		const [minSpeed, maxSpeed] = own ? core.legalSpeedRange(ship, game.turn) : [null, null]
		view.ships.push({
			id: ship.id, name: ship.name, side: ship.side, type: ship.type,
			position: ship.position ? hex.toLabel(ship.position) : null,
			heading: ship.heading, speed: ship.speed,
			hull: showHealth ? ship.hull : null, maxHull: showHealth ? ship.maxHull : null,
			flagship: own && ship.flagship, sunk: ship.sunk, withdrawing: own && !!ship.withdrawing,
			radar: game.options.radar && own && ship.radar && !ship.radarDestroyed, fire: showHealth ? ship.fireMarkers : null,
			minSpeed, maxSpeed, torpedoAmmo: own ? ship.torpedoAmmo : null,
			launchers: own ? ship.launchers.map(({ id, loaded, arcs, destroyed, reloadTurns }) => ({ id, loaded, arcs, destroyed, reloadTurns })) : null,
			record: own || end ? shipRecords.details(ship, game.turn) : null,
		})
	}
	const trails = game.torpedoTracks.length && (end || side) ? replay.liveTrails(game, end ? "god" : side) : null
	const movementTurn = view.replayTurns.at(-1)
	view.torpedoCombat = replay.torpedoCombat(game, movementTurn, end ? "god" : side)
	for (const track of game.torpedoTracks) {
		if (end || shipRecords.canSeeTorpedo(game, side, track, ownShips)) {
			const position = hex.toLabel(track.position)
			const trail = trails?.get(track.id)
			view.torpedoTracks.push({ id: track.id, position, side: track.side, count: track.salvo ?? null,
				heading: track.heading ?? null, trail: trail?.at(-1) === position ? trail : [position],
				site: end || track.side === side ? replay.launchSite(track) : null })
		}
	}
	if (side && game.phase === "torpedo" && !game.submitted[player]) {
		for (const ship of ownShips) {
			const settings = data.rules.torpedoes[ship.torpedoType]?.settings
			const route = game.pendingRoutes[ship.id]
			if (core.turnRestrictionReason(definition, side, game.turn, "torpedo")) continue
			if (!settings || !route || ship.withdrawing || night.weatherBlocked(game, ship.position) || !ship.launchers.some((item) => item.loaded && !item.destroyed && !item.reloadTurns)) continue
			if (["BB", "BC"].includes(ship.type) && route.cost >= 4) continue
			view.launchOptions[ship.id] = { points: clock.launchPoints(ship, route), settings }
		}
	}
	if (end) view.prompt = game.victory || "对局结束"
	else if (side && !game.submitted[player]) {
		view.prompt = "第 " + game.turn + " 回合 · " + PHASES[game.phase]
		view.actions = { submit: ["orders"] }
	} else if (side) view.actions = { undo: 1 }
	return view
}

function cleanOrders(game, player, payload) {
	const side = sideOf[player]
	const own = new Map(gameMod.liveShips(game, side).map((ship) => [ship.id, ship]))
	if (game.phase === "formation_setup") return formation.validateSetup(game, side, payload.formations)
	if (game.phase === "reinforcement") return reinforcements.clean(game, side, payload.reinforcements)
	if (game.phase === "movement") {
		const plans = Object.fromEntries(
			[...own.values()].map((ship) => [ship.id, typeof payload.plans?.[ship.id] === "string" ? payload.plans[ship.id] : "0"])
		)
		if (game.columns) {
			const detachments = Array.isArray(payload.detachments) ? payload.detachments.filter((id) => own.has(id)) : []
			return formation.routes(game, side, plans, undefined, detachments)
		}
		const [error] = gameMod.validateMovement(game, side, plans)
		if (error) {
			const [id, ...rest] = error.split(":")
			return { error: (own.get(id)?.name || id) + "：" + rest.join(":").trim() }
		}
		for (const [id, plan] of Object.entries(plans)) {
			const route = core.trajectory(own.get(id), plan, game.mapColumns, game.mapRows)
			if (route.error) return { error: own.get(id).name + "：" + route.error }
		}
		const paths = gameMod.compileRoutes(game, plans)
		const escortError = escorts.validate(game, side, paths, new Set(game.land || []))
		return escortError ? { error: escortError } : { paths }
	}
	if (game.phase === "torpedo") {
		const seen = new Set()
		const torpedoes = []
		for (const order of Array.isArray(payload.torpedoes) ? payload.torpedoes.slice(0, 400) : []) {
			const ship = own.get(order?.ship_id)
			const launcher = ship?.launchers.find((item) => item.id === order.launcher_id)
			if (!launcher || launcher.destroyed || !launcher.loaded || launcher.reloadTurns > 0) continue
			const key = ship.id + "/" + launcher.id
			const launch_side = order.launch_side
			const legalAngles = Object.keys(data.rules.torpedoLaunchDirections.relative_heading[launch_side] || {})
			if (!legalAngles.includes(order.launch_angle) || !launcher.arcs.includes(launch_side) || seen.has(key)) continue
			const route = game.pendingRoutes[ship.id]
			if (core.turnRestrictionReason(gameMod.scenarioOf(game), side, game.turn, "torpedo")) continue
			if (!route || ship.withdrawing || night.weatherBlocked(game, ship.position) || (["BB", "BC"].includes(ship.type) && route.cost >= 4)) continue
			const point = clock.launchPoints(ship, route).find((item) => item.mf === order.mf)
			const setting = Number.isInteger(order.setting) ? order.setting : 0
			if (!point || !data.rules.torpedoes[ship.torpedoType]?.settings[setting]) continue
			seen.add(key)
			const count = Number.isInteger(order.count) ? Math.max(1, Math.min(order.count, launcher.loaded)) : 1
			torpedoes.push({ ship_id: ship.id, launcher_id: launcher.id, count, launch_side, launch_angle: order.launch_angle, setting, ...point })
		}
		const reveals = game.options.blindTorpedoes && Array.isArray(payload.reveals)
			? game.torpedoTracks.filter((track) => track.side === side && payload.reveals.slice(0, 400).includes(track.id)).map((track) => track.id)
			: []
		return { torpedoes, reveals }
	}
	if (game.phase === "gunnery") {
		const optional = night.clean(game, own, payload)
		if (optional.error) return optional
		const reserved = new Map(optional.illumination.map((order) => [order.ship_id, new Set(order.guns)]))
		const terrain = new Set(game.land || [])
		const acquired = new Map(gameMod.visibleEnemies(game, side, terrain).map((ship) => [ship.id, ship]))
		const searchlights = []
		const usedLights = new Set()
		for (const order of boundedOrders(payload.searchlights)) {
			const ship = own.get(order?.ship_id)
			const target = acquired.get(order?.target_id)
			if (!ship || !target || usedLights.has(ship.id) || !gameMod.canIlluminate(game, ship, target, terrain)) continue
			usedLights.add(ship.id)
			searchlights.push({ ship_id: ship.id, target_id: target.id })
		}

		const gunnery = []
		const seen = new Set()
		for (const order of boundedOrders(payload.gunnery)) {
			const ship = own.get(order?.ship_id)
			const target = acquired.get(order?.target_id)
			if (!ship || !target || seen.has(ship.id)) continue
			const occupied = reserved.get(ship.id)
			let mountIds = Array.isArray(order.mount_ids) ? order.mount_ids.slice(0, ship.guns.length) : null
			if (occupied) mountIds = (mountIds ?? ship.guns.map((gun) => gun.id)).filter((id) => !occupied.has(id))
			const shot = gameMod.firingSolution(game, ship, target, { terrain, lights: searchlights, mountIds })
			if (!shot) continue
			seen.add(ship.id)
			gunnery.push({ ship_id: ship.id, target_id: target.id, mount_ids: shot.mountIds })
		}
		return { gunnery, searchlights, ...optional }
	}
	return {}
}

function boundedOrders(value) {
	return Array.isArray(value) ? value.slice(0, 400).filter((order) => order && typeof order === "object") : []
}

exports.query = function (game, player, name, params) {
	const side = player !== game.options.opponent?.bot && Object.hasOwn(sideOf, player) ? sideOf[player] : null
	if (name === "movement_replay") {
		const result = replay.read(game, side, params?.turn, params?.perspective)
		if (result) result.turnReport = fireControl.turnReport(game, result.perspective, result.turn)
		return result
	}
	if (!side || game.state === "game_over") return null
	const stage = game.turn + ":" + game.phase
	if (params?.stage !== stage) return null
	if (name === "fire_density") return {
		stage, cells: fireControl.density(game, side, typeof params.ship === "string" ? params.ship : null),
	}
	if (name === "movement_preview" && ["movement", "torpedo"].includes(game.phase)) return previewRoutes(game, side, params, stage)
	if (name !== "order_draft" || game.submitted[player]) return null
	const input = params.existing
	const existing = {
		plans: input?.plans,
		detachments: Array.isArray(input?.detachments) ? input.detachments.filter((id) => game.ships[id]?.side === side).slice(0, 208) : [],
		gunnery: boundedOrders(input?.gunnery),
		torpedoes: boundedOrders(input?.torpedoes),
		searchlights: boundedOrders(input?.searchlights),
		reinforcements: boundedOrders(input?.reinforcements),
	}
	const draft = game.phase === "reinforcement"
		? { reinforcements: reinforcements.suggest(game, side, existing.reinforcements) }
		: assistant.draft(game, side, existing, params.profile)
	return { stage, draft }
}

function previewRoutes(game, side, params, stage) {
	const own = new Map(gameMod.liveShips(game, side).map((ship) => [ship.id, ship]))
	const routes = {}
	const plans = params.plans && typeof params.plans === "object" ? params.plans : {}
	if (game.phase === "torpedo") {
		for (const id of own.keys()) if (game.pendingRoutes[id]) routes[id] = game.pendingRoutes[id]
	} else if (game.columns) {
		for (const column of game.columns[side]) {
			const leader = column.members.find((id) => own.has(id))
			if (!leader || typeof plans[leader] !== "string") continue
			const detached = Array.isArray(params.detachments) ? params.detachments.filter((id) => own.has(id)).slice(0, 208) : []
			const candidate = formation.routes(game, side, { [leader]: plans[leader] }, [column], detached, false)
			if (candidate.paths) Object.assign(routes, candidate.paths)
		}
	} else {
		for (const id of own.keys()) {
			if (typeof plans[id] !== "string" || gameMod.validateMovement(game, side, { [id]: plans[id] }, id).length) continue
			Object.assign(routes, gameMod.compileRoutes(game, { [id]: plans[id] }))
		}
	}
	const land = new Set(game.land || [])
	return { stage, request: params.request, ships: Object.entries(routes).flatMap(([id, route]) => {
		const ship = own.get(id)
		if (!ship || !Array.isArray(route.path) || !route.path.length) return []
		const trail = [hex.toLabel(ship.position)]
		let heading = ship.heading
		let stopped = false
		for (const step of route.path) {
			const label = hex.toLabel(step.position)
			if (step.edge || land.has(label)) { stopped = true; break }
			trail.push(label)
			heading = step.heading
		}
		return [{ id, position: trail.at(-1), heading: stopped ? heading : route.heading, trail }]
	}) }
}

function resolve(game) {
	if (game.phase === "formation_setup") {
		if (!formation.deploy(game, { axis: game.submitted.Axis.columns, allies: game.submitted.Allies.columns })) {
			for (const role of ROLES) game.lastError[role] = "双方纵队在初设时重叠。请调整初设再提交。"
			return
		}
		game.phase = game.state = "reinforcement"
		reinforcements.prepare(game)
	} else {
		gameMod.advancePhase(game)
		if (game.columns && game.state !== "game_over" && game.phase !== "torpedo") formation.refreshFlagships(game)
	}
	const message = game.state === "game_over" ? game.victory : "第 " + game.turn + " 回合 · " + PHASES[game.phase]
	game.publicLog.push(message)
	if (game.phase === "gunnery") game.publicLog.push("IBS-R-06-GC8 · 舰船和鱼雷的八个移动区间已统一裁决。")
}

function planOpponent(game, { bot, profile, difficulty }) {
	const side = sideOf[bot]
	if (game.phase === "reinforcement") return cleanOrders(game, bot, { reinforcements: reinforcements.suggest(game, side) })
	const draft = assistant.draft(game, side, {}, profile, difficulty)
	let orders = cleanOrders(game, bot, draft)
	if (orders.error && game.phase === "movement") {
		for (const [fallbackProfile, fallbackLevel] of [[profile, "hard"], ["balanced", "standard"]]) {
			if (fallbackProfile === profile && fallbackLevel === difficulty) continue
			orders = cleanOrders(game, bot, assistant.draft(game, side, {}, fallbackProfile, fallbackLevel))
			if (!orders.error) break
		}
	}
	return orders
}

exports.action = function (game, player, action, arg) {
	if (!ROLES.includes(player) || game.state === "game_over") return game
	const opponent = game.options.opponent
	if (opponent && (player !== opponent.player || action !== "submit")) return game
	if (action === "undo" && game.submitted[player]) {
		delete game.submitted[player]
		game.active = ROLES.filter((role) => !game.submitted[role])
		game.publicLog.push(seatName[player] + " 收回了本阶段命令。")
		return game
	}
	if (action !== "submit" || game.submitted[player]) return game
	let payload = Array.isArray(arg) && arg[0] === "orders" ? arg[1] || {} : arg || {}
	if (typeof payload === "string") {
		try { payload = JSON.parse(payload) || {} } catch { return game }
	}
	if (payload.stage && payload.stage !== game.turn + ":" + game.phase) return game
	if (typeof payload !== "object" || Array.isArray(payload)) return game
	const clean = cleanOrders(game, player, payload)
	if (clean.error) {
		game.lastError[player] = clean.error
		return game
	}
	if (opponent) {
		const orders = planOpponent(game, opponent)
		if (orders.error) {
			game.lastError[player] = "AI 未能生成合法命令。双方当前命令均保持未封存。"
			return game
		}
		game.submitted[opponent.bot] = orders
	}
	delete game.lastError[player]
	game.submitted[player] = clean
	game.publicLog.push(seatName[player] + " 已封存本阶段命令。")
	const active = ROLES.filter((role) => !game.submitted[role])
	if (active.length) game.active = active
	else {
		resolve(game)
		game.submitted = {}
		if (game.state !== "game_over") game.active = opponent ? player : ROLES.slice()
	}
	return game
}

exports.finish = function (game, result, message) {
	game.state = game.phase = "game_over"
	game.active = "None"
	game.result = result
	game.victory = message
	game.submitted = {}
	game.publicLog.push(message)
	game.log.push(message)
	return game
}
