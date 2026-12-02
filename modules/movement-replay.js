"use strict"

const hex = require("./hex.js")
const records = require("./ship-records.js")
const masks = { axis: 1, allies: 2 }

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

function launchSite(track) {
	if (!track.launchPosition) return null
	return {
		water: hex.toLabel(track.launchPosition),
		firing: track.shipLaunchPosition ? hex.toLabel(track.shipLaunchPosition) : null,
	}
}

function capture(game, interval, canSee) {
	const fleet = Object.values(game.ships).filter((ship) => ship.position && !ship.sunk)
	const bySide = groupBy(fleet, (ship) => ship.side)
	const ships = fleet.map((ship) => {
		const enemySide = ship.side === "axis" ? "allies" : "axis"
		const observed = (bySide.get(enemySide) || []).some((other) => canSee(game, other, ship))
		return [ship.id, hex.toLabel(ship.position), ship.heading, masks[ship.side] | (observed ? masks[enemySide] : 0), ship.speed]
	})
	const torpedoes = game.torpedoTracks.map((track) => {
		const enemySide = track.side === "axis" ? "allies" : "axis"
		const observed = records.canSeeTorpedo(game, enemySide, track, bySide.get(enemySide) || [])
		return [track.id, hex.toLabel(track.position), track.side, masks[track.side] | (observed ? masks[enemySide] : 0),
			track.salvo, track.heading, launchSite(track)]
	})
	const rounds = game.movementReplays ||= {}
	const frames = rounds[game.turn] ||= []
	if (!interval) {
		const details = game.movementDetails ||= {}
		details[game.turn] = Object.fromEntries(fleet.map((ship) => [ship.id, records.details(ship, game.turn)]))
	}
	frames.push({ interval, ships, torpedoes })
}

function observedTracks(entries, perspective, previous) {
	const current = new Map()
	for (const [id, position, side, mask] of entries) {
		if (perspective !== "god" && !(mask ? mask & masks[perspective] : side === perspective)) continue
		const trail = previous.get(id) || []
		if (trail.at(-1) !== position) trail.push(position)
		current.set(id, trail)
	}
	return current
}

function liveTrails(game, perspective) {
	let trails = new Map()
	for (const frames of Object.values(game.movementReplays || {})) {
		for (const frame of frames) trails = observedTracks(frame.torpedoes, perspective, trails)
	}
	return trails
}

function torpedoContactView(frame, trackId, target, perspective, hits) {
	const track = frame?.torpedoes.find(([id]) => id === trackId)
	if (!track || !target) return null
	const full = perspective === "god"
	const ownTarget = target.side === perspective
	const ownTrack = track[2] === perspective
	if (!full && !ownTrack && !(ownTarget && ((track[3] & masks[perspective]) || hits > 0))) return null
	const seeTarget = full || ownTarget || frame.ships.some(([id, , , mask]) => id === target.id && (mask & masks[perspective]))
	return { track, seeTarget }
}

function sawTorpedoLaunch(game, launch, perspective) {
	if (!launch) return false
	const frame = game.movementReplays?.[launch.turn]?.[launch.interval]
	return !!frame && frame.torpedoes.some(([id, , , mask]) => id === launch.track && (mask & masks[perspective])) &&
		frame.ships.some(([id, , , mask]) => id === launch.ship && (mask & masks[perspective]))
}

function torpedoCombat(game, turn, perspective) {
	const frames = game.movementReplays?.[turn]
	const view = { turn, contacts: [], results: [] }
	if (!frames || !perspective) return view
	for (const event of game.movementEvents || []) {
		if (event.turn !== turn || !["torpedo_contact", "torpedo_attack"].includes(event.type)) continue
		const result = event.type === "torpedo_attack"
		const targetId = result ? event.target : event.ship
		const target = game.ships[targetId]
		const sight = torpedoContactView(frames[event.interval], event.track, target, perspective, result ? event.hits : undefined)
		if (!sight) continue
		const { track, seeTarget } = sight
		const row = { interval: event.interval, target: seeTarget ? target.name : null }
		if (result) view.results.push({ ...row, hits: event.hits })
		else view.contacts.push({ ...row, kind: event.kind, position: track[1] })
	}
	return view
}

function read(game, side, requestedTurn, requestedPerspective) {
	if (!Number.isSafeInteger(requestedTurn)) return null
	const finished = game.state === "game_over"
	const perspective = requestedPerspective ?? (finished ? "god" : side)
	if (!["god", "axis", "allies"].includes(perspective) || (!finished && side !== perspective)) return null
	const full = perspective === "god"
	const frames = game.movementReplays?.[requestedTurn]
	if (!frames) return null
	const details = game.movementDetails?.[requestedTurn] || {}
	const ships = {}
	let trails = new Map()
	const combat = torpedoCombat(game, requestedTurn, perspective)
	const contacts = groupBy(combat.contacts, (event) => event.interval)
	return {
		turn: requestedTurn, perspective, combat,
		frames: frames.map((frame) => {
			trails = observedTracks(frame.torpedoes, perspective, trails)
			return {
			interval: frame.interval,
			contacts: contacts.get(frame.interval) || [],
			ships: frame.ships.filter((entry) => full || (entry[3] & masks[perspective]))
				.map(([id, position, heading, , speed]) => {
					const ship = game.ships[id]
					const status = details[id]
					const canInspect = full || ship.side === perspective
					ships[id] = {
						id, name: ship.name, side: ship.side, type: ship.type,
						record: canInspect ? status || null : null,
						hull: status && (canInspect || !game.options.hidden_damage) ? status.hull : null,
						maxHull: status && (canInspect || !game.options.hidden_damage) ? status.maxHull : null,
						fire: status && (canInspect || !game.options.hidden_damage) ? status.fire : null,
					}
					return [id, position, heading, speed ?? null]
				}),
			torpedoes: frame.torpedoes.filter(([id]) => trails.has(id))
				.map(([id, position, side, , count, heading, site]) => [id, position, side, count ?? null, heading ?? null,
					trails.get(id).slice(), full || side === perspective ? site ?? null : null]),
			}
		}),
		ships,
	}
}

module.exports = { capture, read, liveTrails, launchSite, torpedoCombat, torpedoContactView, sawTorpedoLaunch }
