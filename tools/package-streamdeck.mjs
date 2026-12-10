#!/usr/bin/env node
// SPDX-License-Identifier: MPL-2.0
// Fabrique l'extension Stream Deck de WingPulse :
//   <sortie>/com.wingpulse.streamdeck.sdPlugin/   dossier prêt (bin/plugin.js en un seul fichier, images, réglages)
//   <sortie>/WingPulse-StreamDeck-<version>.streamDeckPlugin   à double-cliquer pour l'installer dans Stream Deck
// Images dessinées ici (SVG des touches par render.ts, logo WingPulse tracé en PNG) ; zip à dates fixes : même contenu
// → même fichier. Usage : node tools/package-streamdeck.mjs [dossier de sortie, défaut dist/streamdeck]
import { cpSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { crc32, deflateRawSync, deflateSync } from "node:zlib";
import { build } from "esbuild";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = resolve(process.argv[2] ?? join(ROOT, "dist", "streamdeck"));
const SRC = join(ROOT, "streamdeck");
const manifest = JSON.parse(readFileSync(join(SRC, "sdPlugin", "manifest.json"), "utf8"));
const DIR_NAME = `${manifest.UUID}.sdPlugin`;
const version = manifest.Version.split(".").slice(0, 3).join(".");
const pkg = JSON.parse(readFileSync(join(SRC, "package.json"), "utf8"));
if (pkg.version !== version) throw new Error(`version : package.json ${pkg.version} ≠ manifest ${manifest.Version}`);

const dir = join(OUT, DIR_NAME);
rmSync(dir, { recursive: true, force: true });
mkdirSync(join(dir, "bin"), { recursive: true });
cpSync(join(SRC, "sdPlugin"), dir, { recursive: true });

// 1. Code : un seul fichier ESM (le kit Elgato et `ws` compris), lancé par le Node 24 de Stream Deck.
await build({
	entryPoints: [join(SRC, "src", "plugin.ts")],
	outfile: join(dir, "bin", "plugin.js"),
	bundle: true,
	platform: "node",
	format: "esm",
	target: "node24",
	legalComments: "eof",
	logLevel: "error",
	banner: { js: 'import { createRequire as __wpRequire } from "node:module"; const require = __wpRequire(import.meta.url);' },
});
writeFileSync(join(dir, "bin", "package.json"), '{ "type": "module" }\n');

// 2. Images : état des touches au repos (aussi icônes de la liste), catégorie, icône de l'extension.
const { keySvg, dialSvg } = await import("../streamdeck/src/render.ts");
const imgs = join(dir, "imgs");
mkdirSync(imgs, { recursive: true });
const face = (icon, line1) => keySvg({ tone: "idle", icon, line1, line2: "" });
writeFileSync(join(imgs, "medic.svg"), face("kit", "Médecin"));
writeFileSync(join(imgs, "backup.svg"), face("flag", "Renfort"));
writeFileSync(join(imgs, "presence.svg"), face("logo", "Présence"));
writeFileSync(join(imgs, "requests.svg"), dialSvg({ type: "summary", title: "Demandes", medic: 0, backup: 0, none: "", waiting: "" }));
// Logo WingPulse (assets/icone/wingpulse-petit.svg, © Sokren, hors licence MPL) : icône de l'extension sur son cadre
// sombre, icône de la catégorie en blanc sur fond transparent (28 px, comme le veut Stream Deck), logo des réglages.
writeFileSync(join(imgs, "plugin.png"), logoPng(256, true));
writeFileSync(join(imgs, "plugin@2x.png"), logoPng(512, true));
writeFileSync(join(imgs, "category.png"), logoPng(28, false));
writeFileSync(join(imgs, "category@2x.png"), logoPng(56, false));
cpSync(join(ROOT, "plugin", "ui", "logo.svg"), join(dir, "ui", "logo.svg"));

// 3. Paquet .streamDeckPlugin (zip du dossier).
const files = walk(dir).sort();
const zipPath = join(OUT, `WingPulse-StreamDeck-${version}.streamDeckPlugin`);
writeFileSync(zipPath, zip(files.map((f) => [`${DIR_NAME}/${relative(dir, f).split(sep).join("/")}`, readFileSync(f)])));
process.stdout.write(`${relative(ROOT, dir)}\n${relative(ROOT, zipPath)}\n`);

function walk(d) {
	return readdirSync(d).flatMap((n) => (statSync(join(d, n)).isDirectory() ? walk(join(d, n)) : [join(d, n)]));
}

/** Zip sans dépendance, dates fixes (1/1/2026). */
function zip(entries) {
	const local = [];
	const central = [];
	let offset = 0;
	const DATE = ((2026 - 1980) << 9) | (1 << 5) | 1;
	for (const [name, data] of entries) {
		const n = Buffer.from(name, "utf8");
		const comp = deflateRawSync(data, { level: 9 });
		const crc = crc32(data);
		const h = Buffer.alloc(30);
		h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(0x0800, 6); h.writeUInt16LE(8, 8);
		h.writeUInt16LE(0, 10); h.writeUInt16LE(DATE, 12); h.writeUInt32LE(crc, 14); h.writeUInt32LE(comp.length, 18);
		h.writeUInt32LE(data.length, 22); h.writeUInt16LE(n.length, 26); h.writeUInt16LE(0, 28);
		local.push(h, n, comp);
		const c = Buffer.alloc(46);
		c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0x0800, 8);
		c.writeUInt16LE(8, 10); c.writeUInt16LE(0, 12); c.writeUInt16LE(DATE, 14); c.writeUInt32LE(crc, 16);
		c.writeUInt32LE(comp.length, 20); c.writeUInt32LE(data.length, 24); c.writeUInt16LE(n.length, 28);
		c.writeUInt32LE(offset, 42);
		central.push(c, n);
		offset += h.length + n.length + comp.length;
	}
	const cd = Buffer.concat(central);
	const end = Buffer.alloc(22);
	end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
	end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
	return Buffer.concat([...local, cd, end]);
}

/** Distance du point (x, y) au segment [a, b]. */
function segDist(x, y, [ax, ay], [bx, by]) {
	const dx = bx - ax, dy = by - ay;
	const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy)));
	return Math.hypot(x - ax - t * dx, y - ay - t * dy);
}

/**
 * Logo WingPulse en PNG, tracé d'après assets/icone/wingpulse-petit.svg (grille 120 × 120) avec un suréchantillonnage
 * 4 × 4 : l'aile dorée (contour arrondi de 4), le pouls en creux (trait de 7). `framed` : sur le cadre sombre arrondi ;
 * sinon aile blanche sur fond transparent (icône de catégorie).
 */
function logoPng(size, framed) {
	const u = size / 120;
	const WING = [[60, 16], [104, 98], [60, 82], [16, 98]];
	const PULSE = [[10, 66], [42, 66], [50, 52], [59, 80], [68, 44], [76, 66], [110, 66]];
	const edges = (pts, closed) => pts.slice(0, closed ? pts.length : -1).map((p, i) => [p, pts[(i + 1) % pts.length]]);
	const inPoly = (x, y, pts) => {
		let inside = false;
		for (const [[ax, ay], [bx, by]] of edges(pts, true)) if (ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) inside = !inside;
		return inside;
	};
	const near = (x, y, pts, closed, r) => edges(pts, closed).some(([a, b]) => segDist(x, y, a, b) <= r);
	const inRound = (x, y, x0, y0, x1, y1, r) => {
		if (x < x0 || x > x1 || y < y0 || y > y1) return false;
		const cx = Math.min(Math.max(x, x0 + r), x1 - r);
		const cy = Math.min(Math.max(y, y0 + r), y1 - r);
		return (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
	};
	const sample = (x, y) => {
		const wing = (inPoly(x, y, WING) || near(x, y, WING, true, 2)) && !near(x, y, PULSE, false, 3.5);
		if (!framed) return wing ? [255, 255, 255] : null;
		if (!inRound(x, y, 0.25, 0.25, 119.75, 119.75, 26.75)) return null;
		if (wing) return [226, 184, 74];
		return inRound(x, y, 1.75, 1.75, 118.25, 118.25, 25.25) ? [12, 17, 24] : [42, 53, 66];
	};
	const S = 4;
	const raw = Buffer.alloc((size * 4 + 1) * size);
	for (let py = 0; py < size; py++) {
		raw[py * (size * 4 + 1)] = 0;
		for (let px = 0; px < size; px++) {
			let r = 0, g = 0, b = 0, a = 0;
			for (let sy = 0; sy < S; sy++) for (let sx = 0; sx < S; sx++) {
				const c = sample((px + (sx + 0.5) / S) / u, (py + (sy + 0.5) / S) / u);
				if (c) (r += c[0]), (g += c[1]), (b += c[2]), a++;
			}
			const o = py * (size * 4 + 1) + 1 + px * 4;
			raw[o] = a ? Math.round(r / a) : 0;
			raw[o + 1] = a ? Math.round(g / a) : 0;
			raw[o + 2] = a ? Math.round(b / a) : 0;
			raw[o + 3] = Math.round((a / (S * S)) * 255);
		}
	}
	const chunk = (type, data) => {
		const len = Buffer.alloc(4);
		len.writeUInt32BE(data.length);
		const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
		const crc = Buffer.alloc(4);
		crc.writeUInt32BE(crc32(td));
		return Buffer.concat([len, td, crc]);
	};
	const ihdr = Buffer.alloc(13);
	ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 6;
	return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}
