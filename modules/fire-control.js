"use strict"

const gameRules = require("./game.js")
const hex = require("./hex.js")
const core = require("./core.js")
const replay = require("./movement-replay.js")

function targets(game, side) {
	const terrain = new Set(game.land || [])
	const own = gameRules.liveShips(game, side)
	const enemies = gameRules.visibleEnemies(game, side, terrain)
	const result = { gunnery: {}, searchlights: {} }
	const lightable = new Map()
	for (const ship of own) {
		const options = enemies.filter((target) => gameRules.canIlluminate(game, ship, target, terrain)).map((target) => target.id)
		result.searchlights[ship.id] = options
		for (const target of options) if (!lightable.has(target)) lightable.set(target, { ship_id: ship.id, target_id: target })
	}
	for (const ship of own) {
		result.gunnery[ship.id] = enemies.flatMap((target) => {
			let shot = gameRules.firingSolution(game, ship, target, { terrain, lights: [] })
			const beam = lightable.get(target.id)
			const requiresLight = !shot
			if (!shot && beam) shot = gameRules.firingSolution(game, ship, target, { terrain, lights: [beam] })
			return shot ? [{
				target_id: target.id, firepower: shot.firepower, distance: shot.distance,
				mount_ids: shot.mountIds, modifier: shot.modifier, requiresLight,
			}] : []
		})
	}
	return result
}

function density(game, side, onlyShip) {
	const ships = gameRules.liveShips(game, side).filter((ship) => !onlyShip || ship.id === onlyShip)
	const blocked = new Set(game.land || [])
	const results = new Map()
	const visibility = game.visibility[gameRules.ROLE_VALUES[side]]
	const max = Math.min(25, visibility)
	for (const ship of ships) {
		if (ship.gunsDisabledUntil >= game.turn ||
			core.turnRestrictionReason(gameRules.scenarioOf(game), side, game.turn, "gunnery")) continue
		const powersByArc = new Map()
		for (const gun of ship.guns) {
			if (gun.destroyed || gun.fired) continue
			for (const arc of gun.arcs) powersByArc.set(arc, (powersByArc.get(arc) || 0) + gun.firepower)
		}
		if (!powersByArc.size) continue
		for (let dq = -max; dq <= max; dq++) {
			const q = ship.position.q + dq
			if (q < 0 || q >= game.mapColumns) continue
			for (let dr = Math.max(-max, -dq - max); dr <= Math.min(max, -dq + max); dr++) {
				const r = ship.position.r + dr
				const row = r + (q >> 1)
				if ((!dq && !dr) || row < 0 || row >= game.mapRows) continue
				const target = { q, r }
				const label = hex.toLabel(target)
				if (blocked.has(label) || !gameRules.lineClear(game, ship.position, target, blocked)) continue
				const firepower = powersByArc.get(hex.relativeAspect(ship.position, ship.heading, target))
				if (!firepower) continue
				const total = results.get(label) || [label, 0, 0]
				total[1] += firepower
				total[2]++
				results.set(label, total)
			}
		}
	}
	return [...results.values()]
}

function resolvedLines(game, side) {
	const end = game.state === "game_over"
	if (!side && !end) return null
	const allowed = (entry) => end || entry.sides?.includes(side) || game.ships[entry.ship_id]?.side === side
	const project = ({ sides, ...line }) => line
	const beams = (game.searchlights?.positions || []).filter(allowed).map(project)
	const guns = (game.firingLines?.orders || []).filter(allowed).map(project)
	if (!beams.length && !guns.length) return null
	return { turn: game.firingLines?.turn || game.searchlights?.turn, beams, guns }
}

function torpedoReport(game, report, side, full, damagePublic) {
	const events = game.movementEvents || []
	const attacks = report.torpedoes ?? events.filter((event) => event.type === "torpedo_attack" && event.turn === report.turn)
	if (!attacks.length) return []
	const launches = new Map(events.filter((event) => event.type === "torpedo_launched").map((event) => [event.track, event]))
	const frames = game.movementReplays?.[report.turn]
	return attacks.flatMap(({ source, target, track, interval, roll, hits, effects }) => {
		const victim = game.ships[target]
		const sight = replay.torpedoContactView(frames?.[interval], track, victim, full ? "god" : side, hits)
		if (!sight) return []
		const launch = launches.get(track)
		const attacker = game.ships[source ?? launch?.ship]
		const identifySource = !!attacker && (full || attacker.side === side || replay.sawTorpedoLaunch(game, launch, side))
		const showEffects = sight.seeTarget && damagePublic(victim)
		return [{
			side: sight.track[2], sourceId: identifySource ? attacker.id : null, source: identifySource ? attacker.name : null,
			targetId: sight.seeTarget ? victim.id : null, target: sight.seeTarget ? victim.name : null,
			interval, roll: identifySource ? roll : null, hits,
			effects: showEffects ? effects ?? null : null, damageHidden: hits > 0 && !showEffects,
		}]
	})
}

function turnReport(game, side, requestedTurn) {
	const latest = game.turnReport
	const report = requestedTurn === undefined || latest?.turn === requestedTurn ? latest : game.combatHistory?.[requestedTurn]
	const full = side === "god" || (requestedTurn === undefined && game.state === "game_over")
	if (!report || (!side && !full)) return null
	const visible = new Set(report.visible[side])
	const known = (ship) => full || ship.side === side || visible.has(ship.id)
	const damagePublic = (ship) => full || ship.side === side || !game.options.hidden_damage
	return {
		turn: report.turn, side: side === "god" ? null : side || null, hiddenDamage: !full && !!game.options.hidden_damage,
		salvos: report.salvos.flatMap(({ source, target, caliber, firepower, modifier, adjusted, hits, damage }) => {
			const attacker = game.ships[source]
			const victim = game.ships[target]
			const identifySource = known(attacker)
			if (!known(victim) || (!identifySource && !(victim.side === side && hits))) return []
			return [{ side: attacker.side, sourceId: identifySource ? source : null, source: identifySource ? attacker.name : null,
				targetId: target, target: victim.name,
				caliber: identifySource ? caliber : null, firepower: identifySource ? firepower : null,
				modifier: identifySource ? modifier : null, adjusted: identifySource ? adjusted : null, hits,
				damage: damagePublic(victim) ? damage : null, damageHidden: hits > 0 && !damagePublic(victim) }]
		}),
		torpedoes: torpedoReport(game, report, side, full, damagePublic),
		incidents: [
			...(report.malfunctions || []).map((entry) => ({ ...entry, kind: "malfunction" })),
			...(report.fires || []).map((entry) => ({ ...entry, kind: "fire" })),
		].filter(({ id }) => known(game.ships[id]) && damagePublic(game.ships[id])),
		damage: report.damage.flatMap(({ id, ...row }) => {
			const ship = game.ships[id]
			return known(ship) && damagePublic(ship)
				? [{ id, name: ship.name, side: ship.side, maxHull: ship.maxHull, ...row }] : []
		}),
	}
}

module.exports = { targets, density, resolvedLines, turnReport }
