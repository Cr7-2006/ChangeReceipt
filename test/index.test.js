const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { buildReceipt, classifyChecks, run } = require("../src/index.js");

const checks = [
  {
    name: "unit tests",
    status: "completed",
    conclusion: "success",
    html_url: "https://github.com/example/project/actions/runs/1",
  },
  { name: "lint", status: "completed", conclusion: "skipped" },
  { name: "integration", status: "in_progress", conclusion: null },
];

test("classifies passing, skipped, and unfinished checks", () => {
  assert.deepEqual(classifyChecks(checks), {
    completed: checks.slice(0, 2),
    unfinished: 1,
    failures: [],
    status: "In progress",
  });
});

test("a failed completed check takes precedence over unfinished checks", () => {
  const result = classifyChecks([
    { status: "completed", conclusion: "failure" },
    { status: "queued", conclusion: null },
  ]);
  assert.equal(result.status, "Needs attention");
  assert.equal(result.failures.length, 1);
});

test("reports no evidence when the commit has no checks", () => {
  assert.equal(classifyChecks([]).status, "No evidence found");
});

test("builds a Markdown receipt with source links and stable marker", () => {
  const receipt = buildReceipt({
    repo: "example/project",
    sha: "1234567890abcdef",
    runUrl: "https://github.com/example/project/actions/runs/9",
    checks,
    generatedAt: new Date("2025-01-02T03:04:05.000Z"),
  });

  assert.match(receipt, /^<!-- changereceipt -->/);
  assert.match(receipt, /\*\*Status:\*\* In progress/);
  assert.match(receipt, /unit tests/);
  assert.match(receipt, /https:\/\/github.com\/example\/project\/actions\/runs\/1/);
  assert.match(receipt, /1234567890ab/);
  assert.match(receipt, /2025-01-02T03:04:05\.000Z/);
});

test("writes the receipt and creates one pull request comment", async () => {
  const workspace = await fs.mkdtemp(path.join(os.tmpdir(), "changereceipt-"));
  const eventPath = path.join(workspace, "event.json");
  const outputPath = path.join(workspace, "output");
  await fs.writeFile(eventPath, JSON.stringify({ pull_request: { number: 12 } }));
  const requests = [];
  const fetchImpl = async (url, options = {}) => {
    requests.push({ url: String(url), options });
    if (String(url).includes("/check-runs?")) {
      return Response.json({
        check_runs: [{ name: "tests", status: "completed", conclusion: "success" }],
      });
    }
    if (String(url).includes("/comments?")) return Response.json([]);
    if (options.method === "POST") return Response.json({ id: 99 });
    throw new Error(`Unexpected request: ${options.method || "GET"} ${url}`);
  };

  try {
    await run({
      fetchImpl,
      env: {
        INPUT_GITHUB_TOKEN: "test-token",
        INPUT_COMMENT: "true",
        GITHUB_REPOSITORY: "example/project",
        GITHUB_SHA: "1234567890abcdef",
        GITHUB_RUN_ID: "42",
        GITHUB_SERVER_URL: "https://github.com",
        GITHUB_API_URL: "https://api.github.com",
        GITHUB_WORKSPACE: workspace,
        GITHUB_EVENT_PATH: eventPath,
        GITHUB_OUTPUT: outputPath,
      },
    });

    const receipt = await fs.readFile(path.join(workspace, "CHANGE-RECEIPT.md"), "utf8");
    assert.match(receipt, /\*\*Status:\*\* Verified/);
    assert.match(await fs.readFile(outputPath, "utf8"), /receipt-path=.*CHANGE-RECEIPT\.md/);
    assert.equal(requests.filter(({ options }) => options.method === "POST").length, 1);
  } finally {
    await fs.rm(workspace, { recursive: true, force: true });
  }
});
