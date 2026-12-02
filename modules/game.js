"use strict";
(() => {
// RTT 回合状态机与裁决：增援 → 移动 → 鱼雷 → 炮击 → 火灾 → 回合结束。
// 双方同时封存计划后内部推进（对应 Python 引擎的多阶段裁决）。
/* global data */
const D = (typeof data !== "undefined" && data) || require("../data.js")
const hex = (typeof IBS !== "undefined" && IBS.hex) || require("./hex.js")
const core = (typeof IBS !== "undefined" && IBS.core) || require("./core.js")

const SIDE_VALUES = { Axis: "axis", Allies: "allies" }
const clock = require("./impulses.js")
const escorts = require("./escorts.js")
const formations = require("./formation.js")
const reinforce = require("./reinforcements.js")
const night = require("./night-options.js")
const replay = require("./movement-replay.js")
const { damageStatus, damageDelta } = require("./ship-records.js")
const terrainData = require("./terrain-data.json")
const MALFUNCTION = require("./malfunction.json")
const searchlightRules = require("./searchlights.json")
const ROLE_VALUES = { axis: "Axis", allies: "Allies" }

// Node 20 兼容：Map.groupBy 需要 Node 21+，线上服务端是 Node 20。
function groupBy(items, keyOf) {
	const groups = new Map()
	for (const item of items) {
		const key = keyOf(item)
		const bucket = groups.get(key)
		if (bucket) bucket.push(item)
		else groups.set(key, [item])
	}
	return groups
}

function create(seed, scenarioId, options) {
	const game = core.createGame(seed, scenarioId, options)
	game.mapColumns = Math.min(game.maxColumns || 46, 46)
	// 用想定声明地图尺寸（新想定可能 92×78）
	const scenario = D.scenarios[scenarioId]
	game.mapColumns = scenario.map_columns || 46
	game.mapRows = scenario.map_rows || 39
	game.terrain = !options.practice && terrainData.terrain[scenarioId] || { land: [], coast: [] }
	game.land = game.terrain.land
	game.phase = "reinforcement"
	game.movementTiming = clock.chart.version
	game.movementEvents = []
	game.pendingRoutes = {}
	game.submitted = {}
	night.initialize(game)
	return game
}

function log(game, text) { game.log.push(text) }

function scenarioOf(game) { return D.scenarios[game.scenario] }

function liveShips(game, side) {
	return Object.values(game.ships).filter((s) => s.side === side && !s.sunk && s.position)
}
function lineClear(game, origin, target, terrain = new Set(game.land || [])) {
	if (night.weatherBlocked(game, origin) || night.weatherBlocked(game, target)) return false
	return terrain.size === 0 || !hex.line(origin, target).some((cell) => terrain.has(hex.toLabel(cell)))
}
function activeLights(game) {
	return game.searchlights?.turn === game.turn ? game.searchlights.orders : []
}
function canSee(game, attacker, target, terrain) {
	if (attacker.sunk || target.sunk || !attacker.position || !target.position) return false
	if (!lineClear(game, attacker.position, target.position, terrain)) return false
	const distance = hex.distance(attacker.position, target.position)
	const visible = game.visibility[ROLE_VALUES[attacker.side]]
	if (distance <= visible || target.fireMarkers > 0 || night.starLit(game, target.position) || activeLights(game).some((beam) =>
		beam.ship_id === target.id || beam.target_id === target.id)) return true
	return radarContact(game, attacker, target)
}
function radarContact(game, attacker, target) {
	if (!game.options.radar || !attacker.radar || attacker.radarDestroyed) return false
	return !(game.land || []).some((label) => hex.distance(target.position, hex.fromLabel(label)) <= terrainData.radar.shore_exclusion)
}
function visibleEnemies(game, side, terrain = new Set(game.land || [])) {
	const own = liveShips(game, side)
	return liveShips(game, side === "axis" ? "allies" : "axis").filter((ship) =>
		own.some((viewer) => canSee(game, viewer, ship, terrain)))
}

function canIlluminate(game, source, target, terrain) {
	if (!game.options.searchlights || !source?.position || !target?.position || source.side === target.side
		|| source.mfcDestroyed || source.sunk || target.sunk) return false
	const year = Number(String(scenarioOf(game).date).slice(0, 4))
	const range = searchlightRules[year < 1928 ? "before_1928" : "from_1928"][source.side]
	return hex.distance(source.position, target.position) <= range && lineClear(game, source.position, target.position, terrain)
}

function markAlerted(game, shipId, reason) {
	const scenario = scenarioOf(game)
	const rule = core.kinds(scenario, "alert_states")[0]
	if (!rule || !game.ships[shipId]) return
	const ship = game.ships[shipId]
	if ((rule.sides || []).indexOf(ship.side) < 0) return
	const alerted = game.scenarioState.alerted || []
	if (alerted.indexOf(shipId) >= 0) return
	alerted.push(shipId)
	game.scenarioState.alerted = alerted
	log(game, "⚠ " + ship.name + " 转入警戒状态（" + reason + "）")
}

function applyTurnStartRules(game) {
	const scenario = scenarioOf(game)
	for (const side of ["axis", "allies"]) {
		const value = core.visibilityForTurn(scenario, side, game.turn)
		if (value !== null) game.visibility[side === "axis" ? "Axis" : "Allies"] = value
	}
	const rule = core.kinds(scenario, "alert_states")[0]
	if (rule) {
		const sides = rule.sides || []
		const autoTurn = intOr0(rule.all_alerted_turn)
		if (autoTurn && game.turn >= autoTurn) {
			for (const ship of Object.values(game.ships)) {
				if (sides.indexOf(ship.side) >= 0) markAlerted(game, ship.id, "第 " + autoTurn + " 回合自动警戒")
			}
		}
		const alerted = game.scenarioState.alerted || []
		for (const ship of Object.values(game.ships)) {
			if (sides.indexOf(ship.side) < 0 || alerted.indexOf(ship.id) >= 0 || ship.sunk || !ship.position) continue
			const vis = game.visibility[ship.side === "axis" ? "Axis" : "Allies"]
			const enemyVisible = Object.values(game.ships).some((e) =>
				e.side !== ship.side && !e.sunk && e.position && hex.distance(ship.position, e.position) <= vis)
			if (enemyVisible) markAlerted(game, ship.id, "敌舰进入可视范围")
		}
	}
	log(game, "第 " + game.turn + " 回合 · 能见度 日" + game.visibility.Axis + " / 盟" + game.visibility.Allies)
}

function intOr0(v) { const n = parseInt(v, 10); return isNaN(n) ? 0 : n }

// ---------------------------------------------------------------- 移动
function validateMovement(game, side, plans, onlyShip) {
	const scenario = scenarioOf(game)
	const errors = []
	const active = liveShips(game, side).filter((ship) => !onlyShip || ship.id === onlyShip)
	const submitted = Object.keys(plans)
	for (const ship of active) {
		if (submitted.indexOf(ship.id) < 0) { errors.push(ship.id + ": 缺少移动计划"); continue }
		let plan = plans[ship.id]
		if (plan === undefined || plan === null || plan === "") plan = "0"
		let commands, cost
		try {
			commands = core.movementCommands(plan)
			core.validateCommands(commands)
			cost = core.movementCost(plan)
		} catch (e) { errors.push(ship.id + ": " + e.message); continue }
		const [minSpeed, maxSpeed] = core.legalSpeedRange(ship, game.turn)
		if (cost < minSpeed || cost > maxSpeed) errors.push(ship.id + ": 航速 " + cost + " 超出合法区间 " + minSpeed + "-" + maxSpeed)
		const alertRule = core.kinds(scenario, "alert_states")[0]
		if (alertRule && (alertRule.sides || []).indexOf(side) >= 0) {
			const alerted = game.scenarioState.alerted || []
			if (alerted.indexOf(ship.id) < 0) {
				if (commands.some((c) => c !== "advance")) errors.push(ship.id + ": 想定特例——未警戒单位只能保持原有方向直行")
				else if (cost !== ship.speed) errors.push(ship.id + ": 想定特例——未警戒单位只能以当前航速 " + ship.speed + " 直行")
			}
			if ((alertRule.speed_cap_ships || []).indexOf(ship.id) >= 0 && cost > ship.speed + 1) {
				errors.push(ship.id + ": 想定特例——每回合航速最多提升 1 MF（当前 " + ship.speed + "）")
			}
		}
	}
	for (const id of submitted) {
		if (!active.some((s) => s.id === id)) errors.push(id + ": 不可移动（不在场/已沉）")
	}
	return errors
}

function compileRoutes(game, plans) {
	return Object.fromEntries(Object.entries(plans).map(([id, plan]) => {
		const route = core.trajectory(game.ships[id], plan, game.mapColumns, game.mapRows)
		return [id, { ...route, cost: core.movementCost(plan) }]
	}))
}

function resolveMovement(game, routes, torpedoOrders = []) {
	const ships = Object.values(game.ships).filter((ship) => ship.position && !ship.sunk)
	const stopped = new Set()
	const columns = game.columns ? Object.values(game.columns).flat() : []
	const groupMembers = new Map(columns.map((column) => [column.id, column.members]))
	const escortGroups = escorts.groups(game)
	const escortHolds = new Set()
	const land = new Set(game.land || [])
	const key = (position) => hex.toLabel(position)
	const byInterval = Object.fromEntries(ships.map((ship) => {
		const path = routes[ship.id]?.path || []
		const due = clock.intervals(path.length)
		ship.speed = path.length
		return [ship.id, new Map(due.map((interval, index) => [interval, path[index]]))]
	}))
	const stop = (id) => {
		const members = groupMembers.get(routes[id]?.group) || [id]
		members.forEach((member) => stopped.add(member))
	}
	clock.resolveTurn(game, torpedoOrders, (interval) => {
		const planned = (ship) => !stopped.has(ship.id) && byInterval[ship.id].get(interval)
		for (const ship of ships) {
			const next = planned(ship)
			if (next && (next.edge || land.has(key(next.position)))) stop(ship.id)
		}
		let size
		do {
			size = stopped.size
			const destinations = groupBy(ships, (ship) => key(planned(ship)?.position || ship.position))
			for (const bucket of destinations.values()) {
				if (bucket.length > 1) bucket.forEach((ship) => stop(ship.id))
			}
			const origins = new Map(ships.map((ship) => [key(ship.position), ship]))
			for (const ship of ships) {
				const next = planned(ship)
				if (!next || clock.same(next.position, ship.position)) continue
				const other = origins.get(key(next.position))
				if (other && clock.same(planned(other)?.position, ship.position)) {
					stop(ship.id)
					stop(other.id)
				}
			}
			escorts.holdSeparatingMoves(escortGroups, planned, (id, rule) => {
				stop(id)
				escortHolds.add(rule)
			})
		} while (size !== stopped.size)
		for (const ship of ships) {
			const next = planned(ship)
			if (!next) continue
			ship.position = next.position
			ship.positionLabel = key(next.position)
			ship.heading = next.heading
			if (next.record) columns.find((column) => column.id === routes[ship.id].group)?.trail.push(next.position)
			clock.emit(game, "ship_step", { ship: ship.id, interval, hex: ship.positionLabel, heading: ship.heading })
		}
	}, game.land || [], (interval) => replay.capture(game, interval, canSee))
	for (const ship of ships) {
		if (!stopped.has(ship.id) && routes[ship.id]) ship.heading = routes[ship.id].heading
		ship.previousSpeed = ship.speed
	}
	const finalFrame = game.movementReplays[game.turn].at(-1)
	for (const entry of finalFrame.ships) entry[2] = game.ships[entry[0]].heading
	if (game.columns) formations.exitWithdrawals(game)
	if (stopped.size) log(game, "移动裁决：有舰船因边界、陆地或碰撞风险停车。")
	for (const rule of escortHolds) log(game, rule + " · 护航舰为维持邻接同步停车。")
}

// ---------------------------------------------------------------- 鱼雷
function resolveTorpedoes(game) {
	const torpedoes = []
	for (const track of game.torpedoTracks) {
		if (!track.contacts.length) continue
		const attacker = game.ships[track.shipId]
		const definition = D.rules.torpedoes[track.type]
		const distance = Math.max(1, track.traveled)
		const attacks = track.contacts.map((contact) => {
			const relative = (((track.heading + 2) % 6 + 1) - contact.heading + 6) % 6
			const aspect = relative === 0 || relative === 3 ? "bow_stern" : "broadside"
			const roll = core.roll2d6(game) + core.torpedoRollBonus(scenarioOf(game), track.side, game.turn)
				+ core.rangeModifier("torpedo", distance, attacker.id.startsWith("IBS-U-IJN-"))
				+ core.targetSpeedModifier("torpedo", contact.speed)
			return { contact, aspect, roll }
		})
		const { contact, aspect, roll } = attacks.reduce((best, item) => item.roll > best.roll ? item : best)
		const target = game.ships[contact.ship]
		const hits = Math.min(track.salvo, roll >= 13 ? (aspect === "broadside" ? 2 : 1)
			: roll >= 11 && aspect === "broadside" ? 1 : 0)
		clock.emit(game, "torpedo_attack", { track: track.id, target: target.id, interval: contact.interval, aspect, roll, hits, distance })
		if (hits) markAlerted(game, target.id, "被鱼雷命中")
		log(game, attacker.name + " 的鱼雷与 " + target.name + " 接触（掷 " + roll + "，" + hits + " 命中）")
		const effects = []
		for (let i = 0; i < hits; i++) {
			const before = damageStatus(target)
			const damageRoll = core.roll2d6(game) + intOr0(definition.damage_modifier)
			const effect = core.parseEffect(core.torpedoEffect(damageRoll, target.band))
			if (damageRoll === 8) effect.fire = true
			applyEffect(game, target, effect, attacker, "torpedo")
			effects.push(damageDelta(before, damageStatus(target), game.turn))
		}
		torpedoes.push({ source: attacker.id, target: target.id, track: track.id, interval: contact.interval, roll, hits, effects })
	}
	game.torpedoTracks = game.torpedoTracks.filter((track) => !track.contacts.length)
	return torpedoes
}

function applyEffect(game, ship, effect, attacker, cause) {
	if (effect.sunk) damageHull(game, ship, ship.hull, cause, attacker)
	else if (effect.hull > 0) damageHull(game, ship, effect.hull, cause, attacker)
	if (effect.speed > 0) loseSpeed(ship, effect.speed)
	if (effect.fire) ship.fireMarkers += 1
}

function damageHull(game, ship, amount, cause, attacker) {
	if (amount <= 0 || ship.sunk) return
	const actual = Math.min(ship.hull, amount)
	ship.hull -= actual
	game.hullDamage ||= { axis: 0, allies: 0 }
	game.hullDamage[ship.side] += actual
	if (attacker && attacker.side !== ship.side) {
		game.score = game.score || { axis: 0, allies: 0 }
		game.score[attacker.side] += actual
	}
	if (ship.hull <= 0) {
		ship.sunk = true
		ship.position = null
		ship.positionLabel = null
		log(game, "💥 " + ship.name + " 被击沉" + (attacker ? "（" + attacker.name + "）" : ""))
		if (attacker && attacker.side !== ship.side) {
			game.score = game.score || { axis: 0, allies: 0 }
			game.score[attacker.side] += ship.vp
		}
	}
}

function loseSpeed(ship, amount) {
	for (let i = 0; i < amount; i++) {
		ship.speedCrossed = ship.speedCrossed.map((crossed, index) =>
			Math.min(crossed + 1, ship.speedDamageTrack[index].length))
	}
	ship.speed = Math.min(ship.speed, core.maxSpeedForTurn(ship, 1))
}

// ---------------------------------------------------------------- 炮击
function firingSolution(game, attacker, target, options = {}) {
	if (!attacker.position || !target.position || attacker.sunk || target.sunk || attacker.side === target.side
		|| attacker.gunsDisabledUntil >= game.turn) return null
	const scenario = scenarioOf(game)
	if (core.turnRestrictionReason(scenario, attacker.side, game.turn, "gunnery")) return null
	const distance = hex.distance(attacker.position, target.position)
	if (distance < 1 || distance > 25 || !lineClear(game, attacker.position, target.position, options.terrain)) return null
	const lights = options.lights || activeLights(game)
	const targetLit = lights.some((beam) => beam.target_id === target.id)
	const exposedByLight = lights.some((beam) => beam.ship_id === target.id)
	const star = night.starLit(game, target.position)
	const radarOnly = distance > game.visibility[ROLE_VALUES[attacker.side]] && !target.fireMarkers && !targetLit && !exposedByLight && !star
	if (radarOnly) {
		const usAllowed = attacker.id.startsWith("IBS-U-USN-") &&
			(Number(String(scenario.date).slice(0, 4)) >= terrainData.radar.us_fire_from_year
				|| terrainData.radar.early_us_exceptions.includes(attacker.id))
		if (options.opticalOnly || !usAllowed || !radarContact(game, attacker, target)) return null
	}
	const condition = core.kinds(scenario, "radar_contact_attacks").some((row) =>
		row.sides?.includes(attacker.side) && row.implemented_actions?.includes("gunnery"))
	if (condition && !radarContact(game, attacker, target)) return null
	const aspect = bearingAspect(attacker, target)
	const mounts = attacker.guns.filter((gun) => !gun.destroyed && !gun.fired && gun.arcs.includes(aspect)
		&& (!options.mountIds || options.mountIds.includes(gun.id)))
	if (!mounts.length) return null

	const modifiers = D.rules.modifiers
	const longitudinal = target.heading && ["bow", "stern"].includes(hex.relativeAspect(target.position, target.heading, attacker.position))
	const common = core.rangeModifier("gunnery", distance, attacker.id.startsWith("IBS-U-IJN-")) +
		core.targetSpeedModifier("gunnery", target.speed) +
		core.gunnerySituationModifier(scenario, attacker.position, target.position) +
		(longitudinal ? (modifiers.longitudinal_modifier.find((row) => distance >= row.min && distance <= row.max)?.value || 0) : 0) +
		(target.fireMarkers ? modifiers.other.target_on_fire : 0) +
		(attacker.mfcDestroyed ? modifiers.other.mfc_destroyed : 0) +
		(targetLit ? modifiers.optional.target_searchlit : 0) +
		(lights.some((beam) => beam.ship_id === attacker.id) ? modifiers.optional.searchlight_user : 0) +
		(radarOnly || star ? modifiers.optional.star_shell_or_radar_illumination : 0) +
		night.smokeModifier(game, attacker.position, target.position)
	const salvos = [...groupBy(mounts, (gun) => gun.kind).values()].map((guns) => {
		const caliber = Math.max(...guns.map((gun) => gun.caliber))
		const direction = target.position.q > attacker.position.q ? "east" : "other"
		const factor = core.firepowerMultiplier(scenario, attacker.side, attacker.type, caliber, direction)
		let firepower = guns.reduce((sum, gun) => sum + gun.firepower, 0)
		if (factor) firepower = (factor.ceil ? Math.ceil : Math.floor)(firepower * factor.factor)
		return { guns, caliber, firepower, modifier: common + caliberModifier(caliber, target.type) }
	})
	return { distance, salvos, mountIds: mounts.map((gun) => gun.id),
		firepower: salvos.reduce((sum, salvo) => sum + salvo.firepower, 0),
		modifier: Math.min(...salvos.map((salvo) => salvo.modifier)) }
}

function caliberModifier(caliber, type) {
	const table = D.rules.modifiers.gunnery_caliber_target_modifier
	const group = ["BB", "BC"].includes(type) ? "BB_BC" : type === "CA" ? "CA" :
		["CL", "AV"].includes(type) ? "CL_AV" : ["DD", "APD"].includes(type) ? "DD_APD" : null
	if (!group) return 0
	for (const [range, values] of Object.entries(table.rows)) {
		const [min, max] = range.split("-").map(Number)
		if (caliber >= min && caliber <= max) return values[table.columns.indexOf(group)] || 0
	}
	return 0
}

function resolveGunnery(game, ordersBySide, lights = [], optional = {}) {
	night.applyGunnery(game, optional)
	const scenario = scenarioOf(game)
	game.searchlights = { turn: game.turn, orders: lights, positions: lights.map((order) => ({
		...order, from: hex.toLabel(game.ships[order.ship_id].position), to: hex.toLabel(game.ships[order.target_id].position),
	})) }
	const terrain = new Set(game.land || [])
	const sides = ["axis", "allies"]
	const visible = Object.fromEntries(sides.map((side) => [side,
		new Set([...liveShips(game, side), ...visibleEnemies(game, side, terrain)].map((ship) => ship.id))]))
	const audience = (source, target) => sides.filter((side) => game.ships[source].side === side ||
		(visible[side].has(source) && visible[side].has(target)))
	for (const beam of game.searchlights.positions) beam.sides = audience(beam.ship_id, beam.target_id)
	const salvos = []
	const malfunctions = []
	const prepared = []
	for (const side of ["axis", "allies"]) {
		for (const order of ordersBySide[side] || []) {
			const attacker = game.ships[order.ship_id]
			const target = game.ships[order.target_id]
			if (!attacker || !target) continue
			const result = firingSolution(game, attacker, target, { terrain, lights, mountIds: order.mount_ids })
			if (result) prepared.push({ attacker, target, result })
		}
	}
	const byTarget = groupBy(prepared, (row) => row.target.id)
	game.firingLines = { turn: game.turn, orders: prepared.map(({ attacker, target, result }) => ({
		ship_id: attacker.id, target_id: target.id,
		from: hex.toLabel(attacker.position), to: hex.toLabel(target.position),
		firepower: result.firepower, mounts: result.mountIds.length, sides: audience(attacker.id, target.id),
	})) }
	for (const { attacker, target, result } of prepared) {
		const { distance } = result
		for (const { guns, caliber, firepower, modifier: baseModifier } of result.salvos) {
			for (const gun of guns) gun.fired = true
			const modifier = baseModifier + (byTarget.get(target.id).length - 1) * D.rules.modifiers.other.each_additional_attacker
			const raw = core.rollD66(game)
			const adjusted = core.d66Adjust(raw, modifier)
			const blocked = core.penetrationBlocked(scenario, attacker.side, game.turn, attacker.type)
			const hits = blocked ? 0 : core.hitCount(firepower, adjusted)
			attacker.fired = true
			markAlerted(game, target.id, "被炮击")
			log(game, attacker.name + " 炮击 " + target.name + "：火力 " + firepower + "，修正 " + modifier + "，掷 " + adjusted + "，命中 " + hits)
			if (game.options.malfunction_66 && raw === 66) {
				const before = damageStatus(attacker)
				resolveMalfunction(game, attacker)
				const change = damageDelta(before, damageStatus(attacker), game.turn)
				if (change) malfunctions.push({ id: attacker.id, change })
			}
			const before = damageStatus(target)
			for (let hit = 0; hit < hits; hit++) {
				const resultRoll = core.rollD66(game)
				applyGunneryResult(game, attacker, target, core.gunneryResult(resultRoll), distance, caliber)
				log(game, "  ↳ " + target.name + " 命中结果 " + resultRoll)
				if ((attacker.id.startsWith("IBS-U-IJN-") || attacker.id.startsWith("IBS-U-KM-")) &&
					(Math.abs(caliber - 4.7) < 0.05 || Math.abs(caliber - 5) < 0.05)) {
					extraFireDetermination(game, target, attacker, caliber)
				}
			}
			salvos.push({ source: attacker.id, target: target.id, caliber, firepower, modifier, adjusted, hits,
				damage: damageDelta(before, damageStatus(target), game.turn) })
		}
	}
	return { salvos, malfunctions, visible }
}

function resolveMalfunction(game, ship) {
	const roll = core.roll2d6(game)
	const result = core.table2d6(MALFUNCTION, roll)
	if (result.power_failure_turns) {
		ship.gunsDisabledUntil = Math.max(ship.gunsDisabledUntil || 0, game.turn + result.power_failure_turns)
	}
	for (const [kind, enabled] of [["primary", result.destroy_random_primary], ["secondary", result.destroy_random_secondary]]) {
		if (!enabled) continue
		const mounts = ship.guns.filter((mount) => mount.kind === kind && !mount.destroyed)
		if (mounts.length) mounts[core.random(mounts.length, game)].destroyed = true
	}
	if (result.fire || (result.fire_if_aircraft_aboard && ship.aircraft)) ship.fireMarkers++
	if (result.special_damage) resolveSpecialDamage(game, ship, ship, 0, 0, true)
	log(game, "IBS-R-09.5 · " + ship.name + "发生 66 故障，检定 " + roll)
}

function bearingAspect(attacker, target) {
	return hex.relativeAspect(attacker.position, attacker.heading, target.position)
}

function applyGunneryResult(game, attacker, target, result, distance, caliber) {
	if (result === "miss" || (result && result.kind === "miss")) return
	if (result === "special") { resolveSpecialDamage(game, target, attacker, distance, caliber); return }
	const items = Array.isArray(result) ? result : [result]
	for (const item of items) {
		if (item === "special") { resolveSpecialDamage(game, target, attacker, distance, caliber); continue }
		if (item === "radar") { target.radarDestroyed = true; log(game, "  ↳ " + target.name + " 雷达被毁"); continue }
		if (item === "fire_control") { target.mfcDestroyed = true; log(game, "  ↳ " + target.name + " 火控被毁"); continue }
		if (typeof item === "string" && item.indexOf("primary") === 0) {
			const position = item.endsWith("_bow") ? "bow" : item.endsWith("_mid") ? "midships" : item.endsWith("_stern") ? "stern" : null
			destroyGuns(game, target, "primary", 1, position)
			continue
		}
		if (item === "secondary") { destroyGuns(game, target, "secondary", 1, null); continue }
		if (typeof item === "object" && item !== null) {
			if (item.hull_by_ship_type) {
				const group = target.type === "BB" || target.type === "BC" ? "BB_BC" :
					["AV", "CA", "CL"].indexOf(target.type) >= 0 ? "AV_CA_CL" : "other"
				const key = item.hull_by_ship_type[group] !== undefined ? group : "other"
				damageHull(game, target, intOr0(item.hull_by_ship_type[key]), "gunnery", attacker)
				continue
			}
			let armour = target.armour.belt
			if (Object.keys(item).some((k) => k.indexOf("primary") === 0)) armour = target.armour.primary
			else if (item.secondary !== undefined) armour = target.armour.secondary
			if (item.armour_check && !penetrates(game, attacker, armour, distance, caliber)) continue
			if (item.hull) damageHull(game, target, intOr0(item.hull), "gunnery", attacker)
			if (item.speed_loss) loseSpeed(target, intOr0(item.speed_loss))
			if (item.fire_check) target.fireMarkers += 1
			if (item.secondary !== undefined) destroyGuns(game, target, "secondary", intOr0(item.secondary), null)
			for (const key of Object.keys(item)) {
				if (key.indexOf("primary") === 0 && key !== "primary" && key !== "primary_or") {
					const position = key.endsWith("_bow") ? "bow" : key.endsWith("_mid") ? "midships" : key.endsWith("_stern") ? "stern" : null
					destroyGuns(game, target, "primary", intOr0(item[key]), position)
				}
			}
		}
	}
}

function penetrates(game, attacker, armour, distance, caliber) {
	// 穿甲表注释：穿甲值必须大于装甲（平值不穿透）
	if (!armour || armour <= 0) return true
	const period = core.penetrationPeriod(gameMod_scenario(game))
	return core.penetration(core.nationOf(attacker.id), caliber || 5, distance, period) > armour
}
function gameMod_scenario(game) { return D.scenarios[game.scenario] }

function destroyGuns(game, ship, kind, count, position) {
	let destroyed = 0
	for (const g of ship.guns) {
		if (destroyed >= count) break
		if (g.kind === kind && !g.destroyed && (!position || g.position === position)) { g.destroyed = true; destroyed++ }
	}
	if (destroyed) log(game, "  ↳ " + ship.name + " 损失 " + destroyed + " 座" + (kind === "primary" ? "主炮" : "副炮"))
}

function extraFireDetermination(game, target, attacker, caliber) {
	let roll = core.roll2d6(game)
	if (!target.fired) roll = Math.min(12, roll + intOr0((D.rules.fireTable.modifiers || {}).ship_did_not_fire))
	const ignore = D.rules.fireTable.modifiers && (D.rules.fireTable.modifiers.ignore_results_if_ship_did_not_fire || [])
	if (!target.fired && ignore.indexOf(roll) >= 0) return
	const result = core.table2d6(D.rules.fireTable.results, roll)
	if (result.kind === "special_damage") resolveSpecialDamage(game, target, attacker, null, caliber)
	if (result.hull) damageHull(game, target, intOr0(result.hull), "fire", attacker)
	if (result.speed_loss) loseSpeed(target, intOr0(result.speed_loss))
	if (result.secondary) destroyGuns(game, target, "secondary", intOr0(result.secondary), null)
	if (result.primary) destroyGuns(game, target, "primary", intOr0(result.primary), null)
	if (result.extinguish) target.fireMarkers = Math.max(0, target.fireMarkers - 1)
}

function resolveSpecialDamage(game, target, attacker, distance, caliber, armourBypassed = false) {
	const roll = core.rollD66(game)
	const result = core.specialDamageResult(roll, target.band)
	log(game, "  ↳ 特殊损伤判定 " + roll)
	if (result.radar) { target.radarDestroyed = true }
	if (roll === 31 || roll === 42) target.captainKilled = true
	let penetrated = true
	if (!armourBypassed && result.armour_check) penetrated = penetrates(game, attacker, target.armour.belt, distance, caliber)
	if (!penetrated) { log(game, "    装甲弹开，无效果"); return }
	if (result.effect) {
		const effect = core.parseEffect(result.effect)
		applyEffect(game, target, effect, attacker, "special")
	} else {
		if (result.sunk) damageHull(game, target, target.hull, "special", attacker)
		else if (result.hull) damageHull(game, target, intOr0(result.hull), "special", attacker)
		if (result.speed_loss) loseSpeed(target, intOr0(result.speed_loss))
		if (result.fire) target.fireMarkers += intOr0(result.fire)
		if (result.fire_control) target.mfcDestroyed = true
	}
}

// ---------------------------------------------------------------- 火灾与回合结束
function resolveFire(game) {
	const fires = []
	for (const ship of Object.values(game.ships)) {
		if (!ship.fireMarkers) continue
		const before = damageStatus(ship)
		for (let i = 0; i < ship.fireMarkers; i++) {
			let roll = core.roll2d6(game)
			if (!ship.fired) roll = Math.min(12, roll + intOr0((D.rules.fireTable || {}).modifiers?.ship_did_not_fire))
			const result = core.table2d6(D.rules.fireTable.results, roll)
			if (result.hull) damageHull(game, ship, intOr0(result.hull), "fire", null)
			if (result.speed_loss) loseSpeed(ship, intOr0(result.speed_loss))
			if (result.extinguish && (result.applies_to !== "US_only" || ship.id.indexOf("IBS-U-USN-") === 0)) {
				ship.fireMarkers = Math.max(0, ship.fireMarkers - 1)
			}
		}
		const change = damageDelta(before, damageStatus(ship), game.turn)
		if (change) fires.push({ id: ship.id, change })
	}
	for (const ship of Object.values(game.ships)) {
		ship.fired = false
		for (const gun of ship.guns) gun.fired = false
		for (const l of ship.launchers) {
			if (l.reloadTurns > 0) {
				l.reloadTurns -= 1
				if (l.reloadTurns === 0 && l.reloadsRemaining >= 0) { l.loaded = l.torpedoes; ship.torpedoAmmo = ship.launchers.reduce((a, x) => a + x.loaded, 0) }
			}
		}
	}
	game.markers = game.markers.filter((m) => m.kind === "storm" || m.expires === undefined)
	return fires
}

// ---------------------------------------------------------------- 胜利判定
function scenarioScore(game) {
	const victory = scenarioOf(game).victory
	if (!game.hullDamage) return game.score || { axis: 0, allies: 0 }
	const score = {}
	const erma = victory?.kind === "erma_damage_points" ? victory.scoring : null
	const points = victory?.points_per_three_hull_lost
	if (!erma && !points) return game.score || { axis: 0, allies: 0 }
	for (const defending of ["axis", "allies"]) {
		const attacking = defending === "axis" ? "allies" : "axis"
		score[attacking] = Math.floor(game.hullDamage[defending] / (erma?.hull_loss.per || 3)) * (erma?.hull_loss.points || points)
		if (!erma) continue
		for (const ship of Object.values(game.ships)) {
			if (ship.side !== defending || ship.type !== "BB") continue
			score[attacking] += Number(!!ship.radarDestroyed) * erma.battleship_radar_destroyed
			score[attacking] += Number(!!ship.mfcDestroyed) * erma.battleship_fire_control_destroyed
			score[attacking] += ship.guns.filter((gun) => gun.kind === "primary" && gun.destroyed).length * erma.battleship_primary_mount_destroyed
			score[attacking] += Math.floor(ship.speedCrossed.reduce((sum, speed) => sum + speed, 0) /
				erma.battleship_speed_loss.per) * erma.battleship_speed_loss.points
		}
	}
	return score
}

function resolveVictory(game) {
	const scenario = scenarioOf(game)
	const kind = (scenario.victory || {}).kind
	game.score = scenarioScore(game)
	const margin = (game.score && game.score.axis ? game.score.axis : 0) - (game.score && game.score.allies ? game.score.allies : 0)
	const sunkCount = (side, types) => Object.values(game.ships).filter((s) => s.sunk && s.side === side && types.indexOf(s.type) >= 0).length
	function standard(threshold, label) {
		if (Math.abs(margin) >= threshold) {
			const winner = margin > 0 ? "Axis" : "Allies"
			game.result = winner; game.victory = label + "：胜利点领先 " + Math.abs(margin) + " 分"
			return true
		}
		return false
	}
	let decided = false
	if (kind === "scenario_03_thresholds") {
		const german = Object.values(game.ships).filter((ship) => ship.side === "axis")
		const qualifying = german.filter((ship) => ship.sunk ||
			[1, 2, 3].every((turn) => core.maxSpeedForTurn(ship, turn) <= 2)).length
		game.result = qualifying ? "Allies" : "Axis"
		game.victory = qualifying >= 2 ? "英军战略胜利：多艘德舰被击沉或降至 2-2-2"
			: qualifying === 1 ? "英军战术胜利：一艘德舰被击沉或降至 2-2-2"
			: sunkCount("allies", ["DD"]) >= 2 ? "德军小型战略胜利：击沉至少两艘英舰且德舰守住目标"
			: "德军战术胜利：德舰均未被击沉或降至 2-2-2"
		decided = true
	} else if (kind === "erma_damage_points") {
		const threshold = scenario.victory.win_margin
		if (!standard(threshold, "二马想定胜利")) game.victory = "平局：损伤分差未达到 " + threshold
		decided = true
	} else if (kind === "bc_kill_comparison") {
		const threshold = intOr0(scenario.victory.leader_margin) || 5
		const axisKills = sunkCount("allies", ["BC"]), alliesKills = sunkCount("axis", ["BC"])
		if (Math.abs(margin) >= threshold && axisKills !== alliesKills) {
			if (margin > 0 && axisKills > alliesKills) { game.result = "Axis"; game.victory = "胜利点领先 " + margin + " 分且击沉战巡 " + axisKills + " 比 " + alliesKills; decided = true }
			else if (margin < 0 && alliesKills > axisKills) { game.result = "Allies"; game.victory = "胜利点领先 " + (-margin) + " 分且击沉战巡 " + alliesKills + " 比 " + axisKills; decided = true }
		}
		if (!decided) { game.result = null; game.victory = "平局：未同时满足分差门槛与击沉战巡优势" }
	} else if (kind === "score_threshold_tiers") {
		const expended = (game.scenarioState.torpedoExpended || {}).axis || 0
		const axisScore = (game.score && game.score.axis ? game.score.axis : 0) + expended * 4
		const m = axisScore - (game.score && game.score.allies ? game.score.allies : 0)
		const caSunk = sunkCount("axis", ["CA"])
		if (caSunk >= 3 && (game.score.allies || 0) > axisScore) { game.result = "Allies"; game.victory = "盟军决定性胜利：击沉 " + caSunk + " 艘日军重巡且分数领先" }
		else if (m >= (intOr0(scenario.victory.decisive_margin) || 50)) { game.result = "Axis"; game.victory = "日军决定性胜利：领先 " + m + " 分" }
		else if (m >= (intOr0(scenario.victory.tactical_margin) || 16)) { game.result = "Axis"; game.victory = "日军战术胜利：领先 " + m + " 分" }
		else { game.result = "Allies"; game.victory = "盟军战术胜利：分数差 " + m }
		decided = true
	} else if (kind === "dd_kill_comparison") {
		const alliesKills = sunkCount("axis", ["DD", "APD"]), axisKills = sunkCount("allies", ["DD", "APD"])
		if (alliesKills >= 3 && axisKills <= 1) { game.result = "Allies"; game.victory = "盟军战役级胜利：击沉 " + alliesKills + " 艘日军DD，仅损失 " + axisKills + " 艘" }
		else if (axisKills >= 3 && alliesKills === 0) { game.result = "Axis"; game.victory = "日军战役级胜利：击沉 " + axisKills + " 艘盟军DD，己方DD无损" }
		else game.victory = "平局：未达成任何一方战役级胜利条件"
		decided = true
	} else if (kind === "margin_tiers") {
		const tactical = intOr0(scenario.victory.tactical_margin) || 3
		const campaign = intOr0(scenario.victory.campaign_margin) || 6
		if (Math.abs(margin) >= campaign) { game.result = margin > 0 ? "Axis" : "Allies"; game.victory = "战役级胜利：领先 " + Math.abs(margin) + " 分" }
		else if (Math.abs(margin) >= tactical) { game.result = margin > 0 ? "Axis" : "Allies"; game.victory = "战术胜利：领先 " + Math.abs(margin) + " 分" }
		else game.victory = "平局：分数差不足 " + tactical + " 分"
		decided = true
	} else if (kind === "vp_with_decisive_margin") {
		const decisive = intOr0(scenario.victory.decisive_margin) || 20
		if (Math.abs(margin) >= decisive) { game.result = margin > 0 ? "Axis" : "Allies"; game.victory = "决定性胜利：领先 " + Math.abs(margin) + " 分" }
		decided = false
	} else if (kind === "vp_with_bb_decisive_clause") {
		for (const side of ["axis", "allies"]) {
			const enemy = side === "axis" ? "allies" : "axis"
			const enemyBb = sunkCount(enemy, ["BB"]), ownBb = sunkCount(side, ["BB"])
			if (enemyBb >= 1 && enemyBb <= 2 && ownBb === 0) {
				game.result = side === "axis" ? "Axis" : "Allies"
				game.victory = "决定性胜利：敌方损失 " + enemyBb + " 艘战列舰而己方战列舰无损"
				decided = true; break
			}
		}
	}
	if (!decided) {
		const limit = scenario.victory?.leader_margin || 4
		if (!standard(limit, "想定结束")) { game.result = null; game.victory = "平局：胜利点差小于 " + limit }
	}
	game.state = "game_over"
	game.active = "None"
	log(game, "", "** 终局：" + (game.result ? game.result + " 获胜 —— " : "") + game.victory + " **")
}

// ---------------------------------------------------------------- 回合推进
function advancePhase(game) {
	const submitted = {
		axis: game.submitted.Axis || {}, allies: game.submitted.Allies || {},
	}
	if (game.phase === "reinforcement") {
		reinforce.deploy(game, [...(submitted.axis.reinforcements || []), ...(submitted.allies.reinforcements || [])])
		game.phase = "movement"
	} else if (game.phase === "movement") {
		game.pendingRoutes = { ...submitted.axis.paths, ...submitted.allies.paths }
		if (game.columns) formations.sealDetachments(game,
			[...(submitted.axis.detachments || []), ...(submitted.allies.detachments || [])], game.pendingRoutes)
		game.phase = "torpedo"
	} else if (game.phase === "torpedo") {
		for (const id of [...(submitted.axis.reveals || []), ...(submitted.allies.reveals || [])]) {
			const track = game.torpedoTracks.find((item) => item.id === id)
			if (track) track.revealed = true
		}
		resolveMovement(game, game.pendingRoutes, [...(submitted.axis.torpedoes || []), ...(submitted.allies.torpedoes || [])])
		night.afterMovement(game, scenarioOf(game))
		game.pendingRoutes = {}
		game.phase = "gunnery"
	} else if (game.phase === "gunnery") {
		const fleet = Object.values(game.ships).filter((ship) => !ship.sunk && (ship.position || ship.fireMarkers))
		const before = new Map(fleet.map((ship) => [ship.id, damageStatus(ship)]))
		const { salvos, malfunctions, visible } = resolveGunnery(game, { axis: submitted.axis.gunnery || [], allies: submitted.allies.gunnery || [] },
			[...(submitted.axis.searchlights || []), ...(submitted.allies.searchlights || [])], {
				smoke: [...(submitted.axis.smoke || []), ...(submitted.allies.smoke || [])],
				illumination: [...(submitted.axis.illumination || []), ...(submitted.allies.illumination || [])],
			})
		const torpedoes = resolveTorpedoes(game)
		const fires = resolveFire(game).filter(({ id }) => before.has(id))
		if (game.turnReport) (game.combatHistory ||= {})[game.turnReport.turn] = game.turnReport
		game.turnReport = {
			turn: game.turn, salvos, malfunctions, torpedoes, fires,
			visible: Object.fromEntries(Object.entries(visible).map(([side, ids]) => [side, [...ids]])),
			damage: fleet.flatMap((ship) => {
				const status = damageStatus(ship)
				const change = damageDelta(before.get(ship.id), status, game.turn)
				return change ? [{ id: ship.id, change, hull: status.hull, fire: status.fire }] : []
			}),
		}
		night.clearRound(game)
		if (game.turn >= game.maxTurns) { resolveVictory(game); return }
		game.turn += 1
		applyTurnStartRules(game)
		game.phase = "reinforcement"
		reinforce.prepare(game)
	}
	if (game.state !== "game_over") game.state = game.phase
}

const IBSApi = {
	SIDE_VALUES, ROLE_VALUES, create, log, scenarioOf, liveShips, canSee, visibleEnemies,
	canIlluminate, firingSolution, lineClear, markAlerted,
	applyTurnStartRules, validateMovement, compileRoutes, resolveMovement, resolveTorpedoes, resolveGunnery,
	resolveFire, resolveVictory, scenarioScore, advancePhase, damageHull, resolveMalfunction,
}
if (typeof module !== "undefined" && module.exports) module.exports = IBSApi
else (window.IBS = window.IBS || {})['game'] = IBSApi
})();
