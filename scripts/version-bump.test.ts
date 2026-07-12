import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
	applyVersionBump,
	assertMajorVersionApproval,
	assertReleaseMetadata,
	isValidSemVer,
	resolveTargetVersion,
	updateVersionDocuments,
} from "./version-bump";

const BASE_MANIFEST = {
	id: "note-schema",
	name: "Note Schema",
	version: "1.0.0",
	minAppVersion: "0.15.0",
	description: "d",
	isDesktopOnly: false,
};

const BASE_VERSIONS = { "1.0.0": "0.15.0" };

function fixtureDir(
	manifest = BASE_MANIFEST,
	versions = BASE_VERSIONS,
	pkgVersion = "1.1.0",
) {
	const dir = mkdtempSync(join(tmpdir(), "ver-bump-"));
	writeFileSync(
		join(dir, "package.json"),
		JSON.stringify({ version: pkgVersion }),
	);
	writeFileSync(join(dir, "manifest.json"), JSON.stringify(manifest));
	writeFileSync(join(dir, "versions.json"), JSON.stringify(versions));
	return dir;
}

const dirs: string[] = [];
afterEach(() => {
	while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

function readJson(path: string): unknown {
	let text: string;
	try {
		text = readFileSync(path, "utf8");
	} catch (err) {
		const msg = err instanceof Error ? err.message : String(err);
		throw new Error(`Could not read ${path}: ${msg}`);
	}
	try {
		return JSON.parse(text);
	} catch (err) {
		const msg = err instanceof Error ? err.message : String(err);
		throw new Error(`Could not parse ${path}: ${msg}`);
	}
}

describe("isValidSemVer", () => {
	test("accepts release versions", () => {
		expect(isValidSemVer("1.0.0")).toBe(true);
		expect(isValidSemVer("0.15.0")).toBe(true);
	});
	test("accepts prerelease and build metadata", () => {
		expect(isValidSemVer("1.0.0-rc.1")).toBe(true);
		expect(isValidSemVer("1.0.0+build.42")).toBe(true);
	});
	test("rejects malformed or missing values", () => {
		expect(isValidSemVer(undefined)).toBe(false);
		expect(isValidSemVer("")).toBe(false);
		expect(isValidSemVer("1")).toBe(false);
		expect(isValidSemVer("1.0")).toBe(false);
		expect(isValidSemVer("v1.0.0")).toBe(false);
		expect(isValidSemVer("undefined")).toBe(false);
	});
});

describe("assertMajorVersionApproval", () => {
	test("rejects a major bump without explicit approval", () => {
		expect(() =>
			assertMajorVersionApproval("0.0.1", "1.0.0", undefined),
		).toThrow(/requires manual approval/);
	});

	test("allows a major bump with explicit approval", () => {
		expect(() =>
			assertMajorVersionApproval("0.0.1", "1.0.0", "1"),
		).not.toThrow();
	});

	test("allows patch and minor bumps without approval", () => {
		expect(() =>
			assertMajorVersionApproval("0.0.1", "0.1.0", undefined),
		).not.toThrow();
	});
});

describe("resolveTargetVersion", () => {
	test("prefers the env (lifecycle) version when valid", () => {
		expect(resolveTargetVersion("2.0.0", "1.0.0")).toBe("2.0.0");
	});
	test("falls back to package.json version when env is absent", () => {
		expect(resolveTargetVersion(undefined, "1.2.3")).toBe("1.2.3");
	});
	test("falls back to package.json version when env is blank/invalid", () => {
		expect(resolveTargetVersion("   ", "3.1.0")).toBe("3.1.0");
	});
	test("throws when neither source is valid", () => {
		expect(() => resolveTargetVersion(undefined, undefined)).toThrow(
			/valid SemVer/,
		);
		expect(() => resolveTargetVersion("nope", "also-nope")).toThrow(
			/valid SemVer/,
		);
	});
});

describe("updateVersionDocuments", () => {
	test("sets manifest.version and adds the new versions.json entry", () => {
		const out = updateVersionDocuments({
			manifest: { ...BASE_MANIFEST },
			versions: {},
			targetVersion: "1.2.0",
		});
		expect(out.manifest.version).toBe("1.2.0");
		expect(out.versions["1.2.0"]).toBe("0.15.0");
	});

	test("preserves the minAppVersion of an existing matching entry", () => {
		const out = updateVersionDocuments({
			manifest: { ...BASE_MANIFEST, minAppVersion: "0.15.0" },
			versions: { "1.0.0": "0.15.0" },
			targetVersion: "1.0.0",
		});
		expect(out.versions["1.0.0"]).toBe("0.15.0");
	});

	test("preserves unrelated existing entries", () => {
		const out = updateVersionDocuments({
			manifest: { ...BASE_MANIFEST },
			versions: { "1.0.0": "0.15.0" },
			targetVersion: "1.1.0",
		});
		expect(out.versions["1.0.0"]).toBe("0.15.0");
		expect(out.versions["1.1.0"]).toBe("0.15.0");
	});

	test("does not mutate its inputs", () => {
		const manifest = { ...BASE_MANIFEST };
		const versions = { "1.0.0": "0.15.0" };
		updateVersionDocuments({ manifest, versions, targetVersion: "1.1.0" });
		expect(manifest.version).toBe("1.0.0");
		expect(versions).toEqual({ "1.0.0": "0.15.0" });
	});

	test("rejects an invalid target version", () => {
		expect(() =>
			updateVersionDocuments({
				manifest: { ...BASE_MANIFEST },
				versions: {},
				targetVersion: "v1.0.0",
			}),
		).toThrow(/not valid SemVer/);
	});

	test("rejects a manifest missing a non-empty id", () => {
		expect(() =>
			updateVersionDocuments({
				manifest: { ...BASE_MANIFEST, id: "" },
				versions: {},
				targetVersion: "1.0.0",
			}),
		).toThrow(/id/);
	});

	test("rejects an invalid minAppVersion", () => {
		expect(() =>
			updateVersionDocuments({
				manifest: { ...BASE_MANIFEST, minAppVersion: "latest" },
				versions: {},
				targetVersion: "1.0.0",
			}),
		).toThrow(/minAppVersion/);
	});

	test("rejects a pre-existing entry that maps to a different minAppVersion", () => {
		expect(() =>
			updateVersionDocuments({
				manifest: { ...BASE_MANIFEST, minAppVersion: "0.16.0" },
				versions: { "1.0.0": "0.15.0" },
				targetVersion: "1.0.0",
			}),
		).toThrow(/already maps/);
	});
});

describe("applyVersionBump — directory integration", () => {
	beforeEach(() => {
		// ensure no stray lifecycle env leaks in
		delete process.env.npm_package_version;
		delete process.env.ALLOW_MAJOR_VERSION_BUMP;
	});

	test("uses package.json version as fallback and writes both files", () => {
		const dir = fixtureDir();
		dirs.push(dir);
		const target = applyVersionBump({ dir });
		expect(target).toBe("1.1.0");
		const manifest = readJson(join(dir, "manifest.json")) as {
			version: string;
			minAppVersion: string;
		};
		const versions = readJson(join(dir, "versions.json")) as Record<
			string,
			string
		>;
		expect(manifest.version).toBe("1.1.0");
		expect(versions["1.1.0"]).toBe(manifest.minAppVersion);
	});

	test("envVersion overrides package.json version", () => {
		const dir = fixtureDir();
		dirs.push(dir);
		const target = applyVersionBump({ dir, envVersion: "1.5.0" });
		expect(target).toBe("1.5.0");
		const manifest = readJson(join(dir, "manifest.json")) as {
			version: string;
		};
		expect(manifest.version).toBe("1.5.0");
	});

	test("rejects an unapproved major bump before writing", () => {
		const dir = fixtureDir();
		dirs.push(dir);
		const beforeManifest = readFileSync(join(dir, "manifest.json"), "utf8");
		const beforeVersions = readFileSync(join(dir, "versions.json"), "utf8");
		expect(() => applyVersionBump({ dir, envVersion: "2.0.0" })).toThrow(
			/requires manual approval/,
		);
		expect(readFileSync(join(dir, "manifest.json"), "utf8")).toBe(
			beforeManifest,
		);
		expect(readFileSync(join(dir, "versions.json"), "utf8")).toBe(
			beforeVersions,
		);
	});

	test("allows a manually approved major bump", () => {
		const dir = fixtureDir();
		dirs.push(dir);
		process.env.ALLOW_MAJOR_VERSION_BUMP = "1";
		const target = applyVersionBump({ dir, envVersion: "2.0.0" });
		expect(target).toBe("2.0.0");
	});

	test("leaves files unchanged when the bump would fail", () => {
		const dir = fixtureDir({ ...BASE_MANIFEST, minAppVersion: "latest" });
		dirs.push(dir);
		const beforeManifest = readFileSync(join(dir, "manifest.json"), "utf8");
		const beforeVersions = readFileSync(join(dir, "versions.json"), "utf8");
		expect(() => applyVersionBump({ dir })).toThrow();
		expect(readFileSync(join(dir, "manifest.json"), "utf8")).toBe(
			beforeManifest,
		);
		expect(readFileSync(join(dir, "versions.json"), "utf8")).toBe(
			beforeVersions,
		);
	});
});

describe("assertReleaseMetadata", () => {
	test("passes for a consistent set", () => {
		expect(() =>
			assertReleaseMetadata({
				manifest: { ...BASE_MANIFEST, version: "1.0.0" },
				versions: { "1.0.0": "0.15.0" },
				targetVersion: "1.0.0",
			}),
		).not.toThrow();
	});
	test("fails when manifest.version drifts from target", () => {
		expect(() =>
			assertReleaseMetadata({
				manifest: { ...BASE_MANIFEST, version: "0.9.0" },
				versions: { "1.0.0": "0.15.0" },
				targetVersion: "1.0.0",
			}),
		).toThrow(/manifest.json version/);
	});
});
