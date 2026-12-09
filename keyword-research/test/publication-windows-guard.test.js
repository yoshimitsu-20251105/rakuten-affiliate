import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import test from "node:test";

const runner = await readFile(new URL("../../run-pipeline.ps1", import.meta.url));

test("Windows preparation runner is local-only and stops at a failing native step", () => {
  const source = runner.toString("utf8");
  assert.match(source, /\$repositoryRoot = \$PSScriptRoot/);
  assert.match(source, /Get-Command node\.exe -CommandType Application/);
  assert.match(source, /System\.Diagnostics\.ProcessStartInfo/);
  assert.match(source, /\$startInfo\.WorkingDirectory = \$repositoryRoot/);
  assert.match(source, /\$startInfo\.UseShellExecute = \$false/);
  assert.match(source, /\$stepProcess\.WaitForExit\(\)/);
  assert.match(source, /StandardOutput\.BaseStream\.CopyToAsync/);
  assert.match(source, /StandardError\.BaseStream\.CopyToAsync/);
  assert.match(source, /\$exitCode = \$stepProcess\.ExitCode/);
  assert.match(source, /"--env-file-if-exists=\.env", "generate-site\.js"/);
  assert.match(source, /if \(\$exitCode -ne 0\) \{[^}]*exit \$exitCode/);
  assert.doesNotMatch(source, /\bgit(?:\.exe)?\b|\bgh(?:\.exe)?\b|Invoke-WebRequest|Invoke-RestMethod|SmtpClient|Send-MailMessage|GMAIL|Register-ScheduledTask|Enable-ScheduledTask|schtasks/i);
});

if (process.platform === "win32") {
  const windowsPowerShell = join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const stages = ["SELECT_PRODUCTS", "GENERATE_SITE", "BUILD_SOCIAL_DRAFT"];
  const scripts = ["select-products.js", "generate-site.js", "generate-social-posts.js"];
  const marker = "FIXTURE_NATIVE_OUTPUT_NOT_IN_STAGE_LOG";

  for (const scenario of [
    { name: "all successful", failure: null, code: 0, invoked: 3 },
    { name: "selection fails", failure: stages[0], code: 17, invoked: 1 },
    { name: "generation fails", failure: stages[1], code: 29, invoked: 2 },
    { name: "local draft fails", failure: stages[2], code: 41, invoked: 3 },
  ]) {
    test(`Windows PowerShell 5.1 local preparation: ${scenario.name}`, async (t) => {
      const root = await mkdtemp(join(tmpdir(), "review pipeline "));
      t.after(() => rm(root, { recursive: true, force: true }));
      const repo = join(root, "test worktree");
      await mkdir(repo);
      await writeFile(join(repo, "run-pipeline.ps1"), runner);
      await writeFile(join(repo, ".env"), `PIPELINE_FIXTURE_STDOUT=${marker}\n`);
      for (const [index, script] of scripts.entries()) {
        const source = `
const { appendFileSync } = require("node:fs");
appendFileSync("invocations.log", ${JSON.stringify(stages[index] + "\n")});
if (${index < 2} && process.env.PIPELINE_FIXTURE_STDOUT !== ${JSON.stringify(marker)}) process.exit(91);
console.log(process.env.PIPELINE_FIXTURE_STDOUT || ${JSON.stringify(marker)});
console.error(${JSON.stringify(marker)});
process.exit(${scenario.failure === stages[index] ? scenario.code : 0});
`;
        await writeFile(join(repo, script), source);
      }

      const env = { ...process.env, AUTO_PUBLISH: "true" };
      const pathKey = Object.keys(env).find((key) => key.toLowerCase() === "path");
      const inheritedPath = pathKey ? env[pathKey] : "";
      if (pathKey) delete env[pathKey];
      env.Path = dirname(process.execPath) + delimiter + inheritedPath;

      const result = spawnSync(windowsPowerShell, [
        "-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", join(repo, "run-pipeline.ps1"),
      ], { cwd: root, env, encoding: "utf8", timeout: 45_000 });
      assert.ifError(result.error);
      const log = await readFile(join(repo, "pipeline.log"), "utf8").catch(() => "NO_STAGE_LOG");
      assert.equal(result.status, scenario.code, result.stderr + log);
      assert.doesNotMatch(result.stdout + result.stderr, new RegExp(marker));

      const invoked = (await readFile(join(repo, "invocations.log"), "utf8")).trim().split("\n");
      assert.deepEqual(invoked, stages.slice(0, scenario.invoked));
      assert.doesNotMatch(log, new RegExp(marker));
      assert.equal(log.includes("LOCAL_PREPARATION_COMPLETE"), scenario.code === 0);
      if (scenario.failure) assert.match(log, new RegExp(`${scenario.failure} EXIT_CODE=${scenario.code}`));
    });
  }
}
