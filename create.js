"use strict"
const scenario = document.querySelector('select[name="scenario"]')
const formation = document.querySelector('input[name="mode"][value="formation"]')
const info = document.getElementById("ibs-scenario-info")
const radar = document.querySelector('input[name="radar"]')
const practice = new Set(["IBS-S-04", "IBS-S-10"])
const requiredRadar = new Set(["IBS-S-05", "IBS-S-13", "IBS-S-14"])
const pveChoice = document.querySelector('input[name="opponent"][value="pve"]')
const pveSettings = document.getElementById("ibs-pve")
const form = pveChoice.form
form.classList.add("ibs-create")
const aiDifficulty = form.elements.ai_difficulty
const aiProfile = form.elements.ai_profile
const aiReference = document.getElementById("ibs-ai-reference")
const aiDescription = document.getElementById("ibs-ai-description")
const percent = new Intl.NumberFormat("zh-CN", { style: "percent", maximumFractionDigits: 1 })
const { levels, profiles } = window.IBSOpponents

// 剧本简介面板：左侧卡片选中后，缩略图独立显示在封面下方。
const scenarioInfo = window.IBS_SCENARIO_INFO || {}
const scenarioCards = document.getElementById("ibs-scenario-cards")
const scenarioDetail = document.getElementById("ibs-scenario-detail")
const scenarioDetailId = document.getElementById("ibs-scenario-detail-id")
const scenarioDetailTitle = document.getElementById("ibs-scenario-detail-title")
const scenarioDetailBrief = document.getElementById("ibs-scenario-detail-brief")
const scenarioDetailSetup = document.getElementById("ibs-scenario-detail-setup")
const scenarioPreview = document.getElementById("ibs-scenario-preview")
const scenarioPreviewMap = document.getElementById("ibs-scenario-preview-map")
const scenarioPreviewTitle = document.getElementById("ibs-scenario-preview-title")
const scenarioPreviewId = document.getElementById("ibs-scenario-preview-id")

// 把缩略图容器移到封面所在的右栏，紧贴封面下方。
const cover = document.querySelector("article > .logo")
if (cover && scenarioPreview)
	cover.appendChild(scenarioPreview)

function scenario_id(value) {
	return (value || "").split(" · ").at(-1)
}

function scenario_meta(id) {
	const meta = (window.data && window.data.scenarios && window.data.scenarios[id]) || {}
	if (!meta.ships && window.IBS_SCENARIO_THUMBS && window.IBS_SCENARIO_THUMBS[id])
		meta.ships = window.IBS_SCENARIO_THUMBS[id].ships
	return meta
}

function scenario_xy(position) {
	const match = /^([A-Z]+)(\d+)$/.exec(position || "")
	if (!match)
		return null
	let col = 0
	for (const ch of match[1])
		col = col * 26 + ch.charCodeAt(0) - 64
	return { col, row: Number(match[2]) }
}

// 缩略图：按想定初始舰位画一张小海图，右下角保留剧本 ID。
function scenario_thumb(meta, id) {
	const points = []
	for (const ship of meta.ships || []) {
		const xy = scenario_xy(ship.position)
		if (xy)
			points.push({ ...xy, side: ship.side === "axis" ? "axis" : "allies" })
	}
	const xs = points.map(p => p.col)
	const ys = points.map(p => p.row)
	const minX = xs.length ? Math.min(...xs) : 1
	const maxX = xs.length ? Math.max(...xs) : 1
	const minY = ys.length ? Math.min(...ys) : 1
	const maxY = ys.length ? Math.max(...ys) : 1
	const toX = p => 9 + (p.col - minX) / Math.max(1, maxX - minX) * 46
	const toY = p => 9 + (p.row - minY) / Math.max(1, maxY - minY) * 46
	const grid = []
	for (let i = 1; i < 4; i++) {
		grid.push(`<path d="M9 ${9 + i * 15.3}H55M${9 + i * 15.3} 9V55"/>`)
	}
	const dots = points.map(p =>
		`<circle cx="${toX(p).toFixed(1)}" cy="${toY(p).toFixed(1)}" r="1.7" class="ibs-thumb-${p.side}"/>`
	).join("")
	return `<svg class="ibs-thumb-map" viewBox="0 0 64 64" role="img" aria-label="${id} 初始舰位">
		<rect x="1" y="1" width="62" height="62" rx="2"/>
		<g class="ibs-thumb-grid">${grid.join("")}</g>
		<path class="ibs-thumb-coast" d="M4 55 Q14 47 22 51 T40 47 T60 54"/>
		${dots}
	</svg><span class="ibs-thumb-id">${id}</span>`
}

function show_scenario_detail() {
	if (!scenario || !scenarioDetail)
		return
	const id = scenario_id(scenario.value)
	const meta = scenario_meta(id)
	const extra = scenarioInfo[id] || {}
	scenarioDetail.hidden = false
	scenarioDetailId.textContent = id
	scenarioDetailTitle.textContent = meta.title || scenario.selectedOptions[0]?.text || id
	scenarioDetailBrief.textContent = extra.brief || "暂无简介。"
	scenarioDetailSetup.textContent = extra.setup || "暂无初设说明。"
	if (scenarioPreviewMap)
		scenarioPreviewMap.innerHTML = scenario_thumb(meta, id)
	if (scenarioPreviewTitle)
		scenarioPreviewTitle.textContent = meta.title || scenario.selectedOptions[0]?.text || id
	if (scenarioPreviewId)
		scenarioPreviewId.textContent = id
	for (const card of scenarioCards.querySelectorAll(".ibs-scenario-card"))
		card.classList.toggle("selected", card.dataset.scenarioId === id)
}

function build_scenario_cards() {
	if (!scenario || !scenarioCards)
		return
	scenarioCards.textContent = ""
	for (const option of scenario.options) {
		const id = scenario_id(option.value)
		const meta = scenario_meta(id)
		const extra = scenarioInfo[id] || {}
		const card = document.createElement("button")
		card.type = "button"
		card.className = "ibs-scenario-card"
		card.dataset.scenarioId = id
		const idTag = document.createElement("span")
		idTag.className = "ibs-scenario-id"
		idTag.textContent = id
		const title = document.createElement("span")
		title.className = "ibs-scenario-card-title"
		title.textContent = meta.title || option.text
		const brief = document.createElement("span")
		brief.className = "ibs-scenario-card-brief"
		brief.textContent = extra.brief || ""
		card.append(idTag, title, brief)
		card.addEventListener("click", () => {
			scenario.value = option.value
			scenario.dispatchEvent(new Event("change", { bubbles: true }))
			show_scenario_detail()
		})
		scenarioCards.append(card)
	}
	scenario.addEventListener("change", show_scenario_detail)
	show_scenario_detail()
}

build_scenario_cards()

for (const [key, { label }] of Object.entries(levels)) aiDifficulty.add(new Option(label, key))
for (const [key, label] of Object.entries(profiles)) aiProfile.add(new Option(label, key))
aiDifficulty.value = "standard"
aiProfile.value = "rc_coordinated"
if (new URLSearchParams(location.search).get("opponent") === "pve") pveChoice.checked = true

function refreshOpponents() {
	const single = pveChoice.checked
	pveSettings.hidden = pveSettings.disabled = !single
	const random = form.elements.is_random
	if (random) {
		random.disabled = single
		if (single) random.checked = false
	}
	if (!single) return
	const difficulty = aiDifficulty.value
	const mode = form.elements.mode.value
	const scores = window.IBSPveBenchmark?.results[mode]?.[difficulty] || {}
	for (const option of aiProfile.options) {
		const score = scores[option.value]
		const played = score ? score.win + score.loss + score.draw : 0
		option.textContent = profiles[option.value] + (played ? " · " + percent.format(score.win / played) : "")
	}
	const score = scores[aiProfile.value]
	const played = score ? score.win + score.loss + score.draw : 0
	aiReference.textContent = played
		? "AI 参考胜率 " + percent.format(score.win / played) + " · " + score.win + " 胜 " + score.loss + " 负 " + score.draw + " 平 · " + played + " 局" +
			(score.invalid ? "（另有 " + score.invalid + " 局随无效换边对剔除）" : "")
		: "AI 参考胜率 · 暂无完整样本"
	aiDescription.textContent = levels[difficulty].description
}

form.addEventListener("change", refreshOpponents)
refreshOpponents()

if (scenario && formation) {
	const label = document.createElement("label")
	label.htmlFor = "ibs-scenario"
	label.textContent = "剧本"
	scenario.id = label.htmlFor
	const container = scenario.parentElement
	for (const node of Array.from(container.childNodes)) {
		if (node === scenario || node.nodeName === "BR") continue
		if (node.nodeType === Node.TEXT_NODE) node.remove()
	}
	container.prepend(label)
	container.classList.add("ibs-scenarios")
	function update() {
		const id = scenario.value.split(" · ").at(-1)
		radar.disabled = requiredRadar.has(id)
		if (radar.disabled) radar.checked = true
		info.textContent = practice.has(id)
			? "此剧本为开放海域练习。因原始舰位与校准陆地冲突，练习版采用原舰位和开放海图。"
			: pveChoice.checked ? "创建后加入所选阵营即可开始。海图配色可在局内切换。"
				: "双方入座后由房主开局。海图配色可在局内切换。"
		if (radar.disabled) info.textContent += " 此剧本自带雷达。"
	}
	let lastManualRadar = radar.checked
	radar.addEventListener("change", () => { lastManualRadar = radar.checked })
	scenario.addEventListener("change", () => { radar.checked = lastManualRadar; update() })
	for (const choice of form.elements.opponent) choice.addEventListener("change", update)
	update()
}
