import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const CLI_VERSION = "2.116.0";
const projectRoot = process.cwd();
const archiveRoot = path.join(projectRoot, "supabase", "canonical_migrations");
const manifest = JSON.parse(
  fs.readFileSync(path.join(archiveRoot, "manifest.json"), "utf8"),
);

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: options.cwd ?? projectRoot,
    encoding: "utf8",
    stdio: options.capture ? "pipe" : "inherit",
  });
  if (result.error || result.status !== 0) {
    if (options.capture) {
      process.stderr.write(result.stdout ?? "");
      process.stderr.write(result.stderr ?? "");
    }
    throw result.error ?? new Error(`${command} exited with ${result.status}`);
  }
  return result;
}

function commandExists(command) {
  const result = spawnSync(command, ["--version"], {
    encoding: "utf8",
    stdio: "ignore",
  });
  return !result.error;
}

if (!commandExists("docker")) {
  console.error(
    "Canonical replay requires Docker. Install/start a Docker-compatible runtime, then rerun npm run verify:canonical-replay.",
  );
  process.exit(2);
}

run("docker", ["info"], { capture: true });
run(process.execPath, ["scripts/verify-canonical-migrations.mjs"]);

const replayRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rcsca-canonical-replay-"));
const replayMigrations = path.join(replayRoot, "supabase", "migrations");
const cli = ["-y", `supabase@${CLI_VERSION}`];
let stackStarted = false;

try {
  run("npx", [...cli, "init", "--workdir", replayRoot, "--yes"]);
  fs.mkdirSync(replayMigrations, { recursive: true });

  for (const migration of manifest.migrations) {
    const filename = `${migration.version}_${migration.name}.sql`;
    const exported = fs.readFileSync(path.join(archiveRoot, filename), "utf8");
    const separator = exported.indexOf("\n\n");
    if (separator < 0) throw new Error(`${filename}: export header missing`);
    fs.writeFileSync(path.join(replayMigrations, filename), exported.slice(separator + 2));
  }

  const archivedNames = new Set(manifest.migrations.map((m) => m.name));
  const archiveMax = manifest.migrations.reduce((max, m) => String(m.version) > max ? String(m.version) : max, "");
  const additionalMigrations = fs.readdirSync(path.join(projectRoot, "supabase", "migrations"))
    .filter((name) => /^\d{14}_.+\.sql$/.test(name))
    // Superseded by the recovered production-history v1420 migration.
    .filter((name) => name !== "20260919190414_live_network_matching.sql")
    .filter((name) => !archivedNames.has(name.slice(15, -4)))
    .sort();
  for (const name of additionalMigrations) {
    if (name.slice(0, 14) <= archiveMax) throw new Error("Migration predates archive: " + name);
    fs.copyFileSync(path.join(projectRoot, "supabase", "migrations", name), path.join(replayMigrations, name));
    console.log("Replay includes: " + name);
  }
  const replayCount = manifest.count + additionalMigrations.length;

  // Only the disposable stack permits the browser test's loopback callback.
  const authConfigPath = path.join(replayRoot, "supabase", "config.toml");
  const authConfig = fs.readFileSync(authConfigPath, "utf8")
    .replace(/(\[auth.email\][\s\S]*?enable_confirmations\s*=\s*)false/, '$1true')
    .replace(/^site_url\s*=.*$/m, 'site_url = "http://127.0.0.1:3301"')
    .replace(/^additional_redirect_urls\s*=.*$/m, 'additional_redirect_urls = ["http://127.0.0.1:3301/**"]');
  fs.writeFileSync(authConfigPath, authConfig);
  // A failed start can leave partially created containers behind.
  stackStarted = true;
  run("npx", [...cli, "start", "--workdir", replayRoot]);
  run("npx", [
    ...cli,
    "db",
    "reset",
    "--local",
    "--no-seed",
    "--workdir",
    replayRoot,
    "--yes",
  ]);
  run("npx", [
    ...cli,
    "migration",
    "list",
    "--local",
    "--workdir",
    replayRoot,
  ]);
  console.log(`Canonical empty-database replay passed: ${replayCount}/${replayCount}`);
  const config = fs.readFileSync(path.join(replayRoot, "supabase", "config.toml"), "utf8");
  const projectId = config.match(/^project_id\s*=\s*"([^"]+)"/m)?.[1];
  if (!projectId) throw new Error("Disposable replay project ID missing");
  if (process.argv.includes("--group-buy-v2")) {
    const tests = [
      "group_buy_v2_security", "group_buy_v2_reservation", "group_buy_v2_payment",
      "group_buy_v2_refund", "group_buy_v2_settlement", "group_buy_v2_schedule",
      "group_buy_v2_preview_end_to_end",
      "enterprise_stock_v2_security", "enterprise_confirmed_service_intake_v2",
      "admin_confirmed_service_intake_v2", "admin_verify_service_capacity_v2",
      "admin_verify_product_intake_v2",
      "admin_service_share_plans_v2",
      "partner_service_share_submission_v2",
    ];
    for (const test of tests) {
      run("npx", [...cli, "test", "db", path.join(projectRoot, "supabase", "tests", test + ".test.sql"), "--local", "--workdir", replayRoot]);
    }
    // Verify that the loopback port belongs to this disposable container before inserting fixtures.
    const published = run("docker", ["port", `supabase_db_${projectId}`, "5432/tcp"], { capture: true }).stdout.trim().split(/\r?\n/);
    if (!published.some((address) => address === "127.0.0.1:54322" || address === "0.0.0.0:54322")) {
      throw new Error("Disposable database does not own the concurrency test port");
    }
    run("bash", ["scripts/test-group-buy-v2-concurrency.sh"]);
  } else {
  run(process.execPath, ["scripts/verify-database-workflows.mjs", `supabase_db_${projectId}`]);
  run(process.execPath, ["scripts/verify-isolated-enterprise-browser.mjs", `supabase_db_${projectId}`, replayRoot]);
  }
} finally {
  if (stackStarted) {
    spawnSync("npx", [...cli, "stop", "--workdir", replayRoot, "--no-backup"], {
      cwd: projectRoot,
      stdio: "inherit",
    });
  }
  fs.rmSync(replayRoot, { recursive: true, force: true });
}
