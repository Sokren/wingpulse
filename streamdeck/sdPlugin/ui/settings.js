// SPDX-License-Identifier: MPL-2.0
// Réglages de l'extension WingPulse, sans bibliothèque : jeton, adresse de l'appli et dossier du plugin (réglages
// globaux, toutes les touches) ; pour une molette, les demandes affichées (réglage de l'action). Texte seulement.
"use strict";

const TEXTS = {
	en: {
		mode: "Calls shown", both: "Medic and backup", medic: "Medic", backup: "Backup", token: "App external token",
		tokenHelp: "In SC Telemetry Deck: create an external token, tick “Query WingPulse”, paste it here. Kept for every key.",
		advanced: "Advanced", appUrl: "App address", pluginId: "Plugin folder name", saved: "Saved.",
	},
	fr: { saved: "Enregistré." },
};

let socket = null;
let context = "";
let globalSettings = {};
let actionSettings = {};
let lang = "fr";
const $ = (id) => document.getElementById(id);
const t = (k) => (TEXTS[lang] && TEXTS[lang][k]) || null;

function sendEvent(event, payload) {
	if (socket && socket.readyState === 1) socket.send(JSON.stringify({ event, context, ...(payload === undefined ? {} : { payload }) }));
}

function saved() {
	$("saved").textContent = t("saved") || "";
}

function saveGlobal() {
	globalSettings = { ...globalSettings, token: $("token").value.trim(), appUrl: $("appUrl").value.trim(), pluginId: $("pluginId").value.trim() };
	sendEvent("setGlobalSettings", globalSettings);
	saved();
}

function fill() {
	$("token").value = globalSettings.token || "";
	$("appUrl").value = globalSettings.appUrl || "";
	$("pluginId").value = globalSettings.pluginId || "";
	$("mode").value = actionSettings.mode || "both";
}

// Appelée par Stream Deck à l'ouverture des réglages.
window.connectElgatoStreamDeckSocket = (port, uuid, registerEvent, info, actionInfo) => {
	context = uuid;
	try {
		lang = String(JSON.parse(info).application.language || "fr").startsWith("fr") ? "fr" : "en";
		const a = JSON.parse(actionInfo);
		actionSettings = (a.payload && a.payload.settings) || {};
		$("dial").hidden = !(a.payload && a.payload.controller === "Encoder");
	} catch {
		/* infos illisibles : valeurs par défaut */
	}
	if (lang === "en") for (const el of document.querySelectorAll("[data-t]")) {
		const v = t(el.getAttribute("data-t"));
		if (v) el.textContent = v;
	}
	fill();
	socket = new WebSocket(`ws://127.0.0.1:${Number(port)}`);
	socket.onopen = () => {
		socket.send(JSON.stringify({ event: registerEvent, uuid }));
		sendEvent("getGlobalSettings");
	};
	socket.onmessage = (m) => {
		let msg;
		try {
			msg = JSON.parse(m.data);
		} catch {
			return;
		}
		if (msg.event === "didReceiveGlobalSettings") {
			globalSettings = (msg.payload && msg.payload.settings) || {};
			fill();
		}
	};
};

for (const id of ["token", "appUrl", "pluginId"]) $(id).addEventListener("change", saveGlobal);
$("mode").addEventListener("change", () => {
	actionSettings = { ...actionSettings, mode: $("mode").value };
	sendEvent("setSettings", actionSettings);
	saved();
});
