"use strict"

const core = require("./core.js")
const hex = require("./hex.js")

function details(ship, turn) {
	const speed = core.legalSpeedRange(ship, turn)
	return {
		hull: ship.hull, maxHull: ship.maxHull, fire: ship.fireMarkers,
		speed: ship.speed, minSpeed: speed[0], maxSpeed: speed[1], inAction: ship.fired,
		speedDamageTrack: ship.speedDamageTrack.map((row) => row.slice()),
		speedCrossed: ship.speedCrossed.slice(), armour: { ...ship.armour },
		guns: ship.guns.map((mount) => ({ ...mount, arcs: mount.arcs.slice() })),
		launchers: ship.launchers.map((launcher) => ({ ...launcher, arcs: launcher.arcs.slice() })),
		torpedoType: ship.torpedoType, torpedoAmmo: ship.torpedoAmmo,
		fireControl: ship.fireControl, mfcDestroyed: ship.mfcDestroyed,
		radar: ship.radar, radarDestroyed: ship.radarDestroyed,
		captainKilled: !!ship.captainKilled, flagship: !!ship.flagship,
		withdrawing: !!ship.withdrawing, withdrawn: !!ship.withdrawn, sunk: !!ship.sunk,
	}
}
function canSeeTorpedo(game, side, track, ownShips) {
	if (!side) return false
	if (track.side === side || track.revealed) return true
	const distance = game.options.torpedoDetection || 0
	return distance > 0 && ownShips.some((ship) => ship.position && !ship.sunk && hex.distance(ship.position, track.position) <= distance)
}

function damageStatus(ship) {
	return {
		hull: ship.hull, fire: ship.fireMarkers, speed: ship.speedCrossed.slice(),
		guns: ship.guns.filter((mount) => mount.destroyed).length,
		tubes: ship.launchers.filter((launcher) => launcher.destroyed).length,
		sunk: !!ship.sunk, radar: !!ship.radarDestroyed, fireControl: !!ship.mfcDestroyed,
		captain: !!ship.captainKilled, disabledUntil: ship.gunsDisabledUntil || 0,
	}
}

function damageDelta(before, after, turn) {
	const change = {
		hull: before.hull - after.hull,
		speed: Math.max(0, ...after.speed.map((crossed, index) => crossed - before.speed[index])),
		fire: after.fire - before.fire,
		guns: after.guns - before.guns, tubes: after.tubes - before.tubes,
		sunk: !before.sunk && after.sunk, radar: !before.radar && after.radar,
		fireControl: !before.fireControl && after.fireControl, captain: !before.captain && after.captain,
		gunsDisabled: after.disabledUntil > before.disabledUntil ? after.disabledUntil - turn : 0,
	}
	return Object.values(change).some(Boolean) ? change : null
}

module.exports = { details, canSeeTorpedo, damageStatus, damageDelta }
