import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

const root = path.join(import.meta.dir, "..", "..");
const COMMITTED = "cli/note-schema-lint.mjs";

// The CLI ships only as this committed bundle, so a source change that is not
// followed by `bun run build:cli` would silently ship a stale linter.
test("the committed CLI bundle matches the current sources", async () => {
	const pkg = JSON.parse(await readFile(path.join(root, "package.json"), "utf8")) as { scripts: Record<string, string> };
	const script = pkg.scripts["build:cli"] ?? "";
	expect(script).toContain(`--outfile=${COMMITTED}`);
	const dir = await mkdtemp(path.join(tmpdir(), "note-schema-bundle-"));
	try {
		const outfile = path.join(dir, "note-schema-lint.mjs");
		const quoted = `'${outfile.replace(/'/g, "'\\''")}'`;
		const command = script.replace(`--outfile=${COMMITTED}`, `--outfile=${quoted}`);
		const proc = Bun.spawn(["sh", "-c", command], {
			cwd: root,
			env: { ...process.env, PATH: `${path.join(root, "node_modules", ".bin")}${path.delimiter}${process.env.PATH ?? ""}` },
			stdout: "pipe",
			stderr: "pipe",
		});
		expect(await proc.exited).toBe(0);
		const [fresh, committed] = await Promise.all([readFile(outfile, "utf8"), readFile(path.join(root, COMMITTED), "utf8")]);
		expect(fresh === committed, "cli/note-schema-lint.mjs is stale: run `bun run build:cli` and commit it").toBe(true);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});
