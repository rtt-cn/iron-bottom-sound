"use strict"

const hex = require("./hex.js")
const data = require("../data.js")
const night = require("./night-options.js")
const chart = require("./movement-impulses.json")
const schedule = Object.fromEntries(Object.entries(chart.rows).map(([speed, row]) =>
	[speed, row.flatMap((cell, index) => cell === "M" ? [index + 1] : [])]))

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

function intervals(speed) {
	if (!Object.hasOwn(schedule, speed)) throw new RangeError("航速超出八脉冲表：" + speed)
	return schedule[speed].slice()
}
function same(left, right) {
	return !!left && !!right && left.q === right.q && left.r === right.r
}
function key(position) { return hex.toLabel(position) }
function emit(game, type, payload) {
	(game.movementEvents ||= []).push({ type, turn: game.turn, ...payload })
}
function launchPoints(ship, route) {
	const due = intervals(route?.cost || 0)
	return [{ mf: 0, interval: 0, hex: key(ship.position), heading: ship.heading },
		...(route?.path || []).flatMap((step, index) => step.edge ? [] : [{
			mf: index + 1, interval: due[index], hex: key(step.position), heading: step.heading,
		}])]
}

function launch(game, order, interval) {
	const ship = game.ships[order.ship_id]
	const launcher = ship?.launchers.find((item) => item.id === order.launcher_id)
	const setting = data.rules.torpedoes[ship?.torpedoType]?.settings[order.setting]
	if (!launcher || !setting || ship.sunk || !ship.position || key(ship.position) !== order.hex ||
		ship.heading !== order.heading || night.weatherBlocked(game, ship.position) || launcher.destroyed || launcher.loaded < order.count || launcher.reloadTurns) return
	const directions = data.rules.torpedoLaunchDirections
	const relative = directions.relative_heading[order.launch_side][order.launch_angle]
	const heading = (ship.heading - 1 + relative + 6) % 6 + 1
	const offset = directions.launch_anchor[order.launch_angle]
	const offsetHeading = offset > 0 ? ship.heading : ((ship.heading + 2) % 6) + 1
	let anchor = ship.position
	if (offset) {
		try { anchor = hex.neighbor(anchor, offsetHeading, game.mapColumns, game.mapRows) } catch {}
	}
	launcher.loaded -= order.count
	if (launcher.loaded === 0 && launcher.reloadsRemaining > 0) {
		launcher.reloadTurns = ["DD", "APD"].includes(ship.type) ? 4 : 3
		launcher.reloadsRemaining--
	}
	ship.torpedoAmmo = ship.launchers.reduce((sum, item) => sum + item.loaded, 0)
	const expended = (game.scenarioState.torpedoExpended ||= {})
	expended[ship.side] = (expended[ship.side] || 0) + order.count
	const track = {
		id: "TT" + (++game.trackSeq), shipId: ship.id, side: ship.side, type: ship.torpedoType,
		position: anchor, heading, remaining: setting.range, speedCycle: setting.speed,
		launchTurn: game.turn, launchInterval: interval, salvo: order.count, traveled: 0,
		launchPosition: anchor, shipLaunchPosition: ship.position, contacts: [],
	}
	track.launchExcluded = Object.values(game.ships)
		.filter((other) => same(other.position, ship.position) || same(other.position, anchor))
		.map((other) => other.id)
	game.torpedoTracks.push(track)
	emit(game, "torpedo_launched", {
		track: track.id, ship: ship.id, launchHex: order.hex, launchMF: order.mf, interval,
		firstTurnMoveIntervals: intervals(setting.speed[0]).filter((i) => i > interval),
	})
}

function checkContacts(game, interval, shipBefore, trackBefore) {
	for (const track of game.torpedoTracks) {
		if (track.contacts.length) continue
		for (const ship of Object.values(game.ships)) {
			if (!ship.position || ship.sunk || ship.id === track.shipId) continue
			if (!track.traveled && track.launchTurn === game.turn && track.launchExcluded?.includes(ship.id)) continue
			const oldShip = shipBefore[ship.id]
			const oldTrack = trackBefore[track.id]
			const crossed = same(oldShip, track.position) && same(oldTrack, ship.position) && !same(oldShip, oldTrack)
			if (!same(track.position, ship.position) && !crossed) continue
			const hit = { ship: ship.id, interval, kind: crossed ? "edge_crossing" : "same_hex", heading: ship.heading, speed: ship.speed }
			track.contacts.push(hit)
			emit(game, "torpedo_contact", { track: track.id, ...hit })
		}
	}
}

function resolveTurn(game, torpedoOrders, stepShips, land = [], recordFrame = () => {}) {
	const landHexes = new Set(land)
	const launches = groupBy(torpedoOrders, (order) => order.interval)
	for (const order of launches.get(0) || []) launch(game, order, 0)
	checkContacts(game, 0, {}, {})
	recordFrame(0)
	for (let interval = 1; interval <= chart.intervals; interval++) {
		const shipBefore = Object.fromEntries(Object.values(game.ships).map((ship) => [ship.id, ship.position]))
		stepShips(interval)
		for (const order of launches.get(interval) || []) launch(game, order, interval)
		const trackBefore = Object.fromEntries(game.torpedoTracks.map((track) => [track.id, track.position]))
		game.torpedoTracks = game.torpedoTracks.filter((track) => {
			if (track.contacts.length || !track.remaining) return true
			const age = game.turn - track.launchTurn
			if (!age && track.launchInterval >= interval) return true
			if (!intervals(track.speedCycle[age % track.speedCycle.length]).includes(interval)) return true
			let next
			try { next = hex.neighbor(track.position, track.heading, game.mapColumns, game.mapRows) } catch { return false }
			if (landHexes.has(key(next))) return false
			track.position = next
			track.remaining--
			track.traveled++
			emit(game, "torpedo_step", { track: track.id, interval, hex: key(next) })
			return true
		})
		checkContacts(game, interval, shipBefore, trackBefore)
		recordFrame(interval)
		game.torpedoTracks = game.torpedoTracks.filter((track) => track.remaining || track.contacts.length)
		emit(game, "movement_interval_resolved", { interval, ruleId: chart.id })
	}
}

module.exports = { chart, intervals, same, emit, launchPoints, resolveTurn }
