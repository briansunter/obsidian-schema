/**
 * Version metadata bumping for the Obsidian plugin release flow.
 *
 * Behaviour contract:
 *  - Resolve the target version from `npm_package_version` (set by npm/bun during
 *    `npm version`) with a `package.json` fallback for direct `bun scripts/version-bump.ts` runs.
 *  - Reject missing or malformed SemVer *before* writing anything, so a bad bump
 *    never produces a manifest with `version: undefined` or a `versions.json`
 *    entry keyed by `"undefined"`.
 *  - Require `ALLOW_MAJOR_VERSION_BUMP=1` for an automated major-version bump.
 *  - Preserve the existing `versions.json` map and only add the new
 *    `targetVersion -> minAppVersion` entry when it is absent; assert the entry is
 *    consistent when present.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const SEMVER_RE =
	/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$/;

export function isValidSemVer(value: unknown): value is string {
	return typeof value === "string" && SEMVER_RE.test(value.trim());
}

/** Require explicit approval before crossing a major-version boundary. */
export function assertMajorVersionApproval(
	currentVersion: unknown,
	targetVersion: string,
	approval: string | undefined,
): void {
	if (!isValidSemVer(currentVersion) || !isValidSemVer(targetVersion)) return;

	const currentMajor = Number(currentVersion.split(".")[0]);
	const targetMajor = Number(targetVersion.split(".")[0]);
	if (targetMajor > currentMajor && approval !== "1") {
		throw new Error(
			`Major version bump from ${currentVersion} to ${targetVersion} requires manual approval. ` +
			"Set ALLOW_MAJOR_VERSION_BUMP=1 to continue.",
		);
	}
}

/** Pick the target version, preferring the lifecycle-provided env value. */
export function resolveTargetVersion(
	envVersion: string | undefined,
	packageVersion: string | undefined,
): string {
	const candidate = envVersion?.trim() || packageVersion?.trim();
	if (!isValidSemVer(candidate)) {
		throw new Error(
			`Could not resolve a valid SemVer target version. ` +
				`npm_package_version=${JSON.stringify(envVersion)}, ` +
				`package.json version=${JSON.stringify(packageVersion)}.`,
		);
	}
	return candidate;
}

interface Manifest {
	id: string;
	version: string;
	minAppVersion: string;
	[name: string]: unknown;
}

type VersionsMap = Record<string, string>;

export interface VersionBumpInputs {
	manifest: Manifest;
	versions: VersionsMap;
	targetVersion: string;
}

export interface VersionBumpResult {
	manifest: Manifest;
	versions: VersionsMap;
}

/** Pure transformation: validate inputs, then set manifest.version and versions.json entry. */
export function updateVersionDocuments(
	args: VersionBumpInputs,
): VersionBumpResult {
	const { manifest, versions, targetVersion } = args;

	if (!isValidSemVer(targetVersion)) {
		throw new Error(
			`Target version is not valid SemVer: ${JSON.stringify(targetVersion)}`,
		);
	}
	if (manifest == null || typeof manifest !== "object") {
		throw new Error("manifest.json did not parse to an object");
	}
	if (typeof manifest.id !== "string" || manifest.id.length === 0) {
		throw new Error('manifest.json is missing a non-empty "id"');
	}
	if (!isValidSemVer(manifest.minAppVersion)) {
		throw new Error(
			`manifest.json minAppVersion is not valid SemVer: ${JSON.stringify(manifest.minAppVersion)}`,
		);
	}
	if (versions == null || typeof versions !== "object") {
		throw new Error("versions.json did not parse to an object");
	}

	const nextManifest: Manifest = { ...manifest, version: targetVersion };
	const nextVersions: VersionsMap = { ...versions };

	if (targetVersion in nextVersions) {
		const existing = nextVersions[targetVersion];
		if (existing !== manifest.minAppVersion) {
			throw new Error(
				`versions.json already maps "${targetVersion}" to "${existing}" but ` +
					`manifest.json minAppVersion is "${manifest.minAppVersion}".`,
			);
		}
	} else {
		nextVersions[targetVersion] = manifest.minAppVersion;
	}

	return { manifest: nextManifest, versions: nextVersions };
}

function readJson<T>(path: string): T {
	let text: string;
	try {
		text = readFileSync(path, "utf8");
	} catch (err) {
		const msg = err instanceof Error ? err.message : String(err);
		throw new Error(`Could not read ${path}: ${msg}`);
	}
	try {
		return JSON.parse(text) as T;
	} catch (err) {
		const msg = err instanceof Error ? err.message : String(err);
		throw new Error(`Could not parse JSON in ${path}: ${msg}`);
	}
}

function writeJson(path: string, value: unknown): void {
	writeFileSync(path, `${JSON.stringify(value, null, "\t")}\n`);
}

/** Assert the on-disk files are internally consistent after a bump. */
export function assertReleaseMetadata(args: {
	manifest: Manifest;
	versions: VersionsMap;
	targetVersion: string;
}): void {
	const { manifest, versions, targetVersion } = args;
	if (manifest.version !== targetVersion) {
		throw new Error(
			`manifest.json version "${manifest.version}" != target "${targetVersion}"`,
		);
	}
	if (versions[targetVersion] !== manifest.minAppVersion) {
		throw new Error(
			`versions.json["${targetVersion}"]="${versions[targetVersion]}" != ` +
				`manifest.json minAppVersion "${manifest.minAppVersion}"`,
		);
	}
}

export interface ApplyOptions {
	/** Directory containing package.json, manifest.json, versions.json. */
	dir: string;
	/** Overrides process.env.npm_package_version for tests. */
	envVersion?: string;
}

/**
 * Read, compute, then write — so an invalid bump leaves files untouched.
 * Returns the resolved target version.
 */
export function applyVersionBump(opts: ApplyOptions): string {
	const dir = opts.dir;
	const envVersion = opts.envVersion ?? process.env.npm_package_version;

	const pkg = readJson<Record<string, unknown>>(join(dir, "package.json"));
	const manifest = readJson<Manifest>(join(dir, "manifest.json"));
	const versions = readJson<VersionsMap>(join(dir, "versions.json"));

	const packageVersion =
		typeof pkg?.version === "string" ? pkg.version : undefined;
	const targetVersion = resolveTargetVersion(envVersion, packageVersion);
	assertMajorVersionApproval(
		manifest.version,
		targetVersion,
		process.env.ALLOW_MAJOR_VERSION_BUMP,
	);
	const result = updateVersionDocuments({ manifest, versions, targetVersion });
	assertReleaseMetadata({ ...result, targetVersion });

	writeJson(join(dir, "manifest.json"), result.manifest);
	writeJson(join(dir, "versions.json"), result.versions);
	return targetVersion;
}

function main(): void {
	const target = applyVersionBump({ dir: process.cwd() });
	process.stdout.write(`Bumped plugin version metadata to ${target}\n`);
}

// Run only when invoked directly, not when imported by tests.
if (import.meta.main) {
	main();
}
