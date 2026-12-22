const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");
const { spawn } = require("node:child_process");
const {
  buildReceipt,
  classifyChecks,
  evaluatePolicy,
  run,
  summarizeEvidence,
} = require("../src/index.js");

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

function apiFetch({
  checks: checkRuns = [],
  statuses = [],
  comments = [],
  commentWriteStatus = 201,
  acceptCommentBeforeError = false,
  jobs = [{ name: "receipt", check_run_url: "https://api.github.com/repos/example/project/check-runs/900" }],
  pullRequestHeadSha = "pr-head",
  runData = { workflow_id: 7, run_attempt: 1 },
  onRequest = () => {},
} = {}) {
  return async (url, options = {}) => {
    const parsedUrl = new URL(String(url));
    const pathname = parsedUrl.pathname;
    onRequest({ url: parsedUrl, options });
    if (/\/actions\/runs\/\d+\/jobs$/.test(pathname)) {
      return Response.json({ jobs });
    }
    if (/\/actions\/runs\/\d+$/.test(pathname)) return Response.json(runData);
    if (/\/pulls\/\d+$/.test(pathname)) {
      return Response.json({ head: { sha: pullRequestHeadSha } });
    }
    if (pathname.endsWith("/check-runs")) {
      const page = Number(parsedUrl.searchParams.get("page") || 1);
      return Response.json({
        check_runs: typeof checkRuns === "function" ? checkRuns(page) : checkRuns,
      });
    }
    if (pathname.endsWith("/statuses")) {
      return Response.json(statuses);
    }
    if (pathname.endsWith("/comments") && options.method === "GET") {
      return Response.json(comments);
    }
    if (pathname.endsWith("/comments") && options.method === "POST") {
      if (commentWriteStatus < 400 || acceptCommentBeforeError) {
        comments.push({
          id: 99,
          body: JSON.parse(options.body).body,
          user: { type: "Bot", login: "github-actions[bot]" },
        });
      }
      return Response.json({ id: 99 }, { status: commentWriteStatus });
    }
    if (/\/comments\/\d+$/.test(pathname) && options.method === "PATCH") {
      return Response.json({ id: Number(pathname.split("/").at(-1)) });
    }
    throw new Error(`Unexpected request: ${options.method || "GET"} ${url}`);
  };
}

function runActionEntryPoint(env) {
  const child = spawn(process.execPath, ["src/index.js"], {
    cwd: path.join(__dirname, ".."),
    env: { PATH: process.env.PATH, ...env },
  });
  return new Promise((resolve, reject) => {
    let stdout = "";
    let stderr = "";
    const timeout = setTimeout(() => {
      child.kill();
      reject(new Error("Action entry point exceeded the integration-test timeout"));
    }, 15000);
    child.stdout.setEncoding("utf8").on("data", (chunk) => (stdout += chunk));
    child.stderr.setEncoding("utf8").on("data", (chunk) => (stderr += chunk));
    child.on("error", (error) => {
      clearTimeout(timeout);
      reject(error);
    });
    child.on("close", (status) => {
      clearTimeout(timeout);
      resolve({ status, stdout, stderr });
    });
  });
}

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

test("skipped-only and neutral evidence is never verified", () => {
  assert.equal(
    classifyChecks([{ status: "completed", conclusion: "skipped" }]).status,
    "Inconclusive",
  );
  assert.equal(
    summarizeEvidence([{ outcome: "neutral" }]).status,
    "Inconclusive",
  );
});

test("required-check policy reports missing, pending, skipped, and failed checks", () => {
  const evidence = [
    { name: "test", outcome: "passed" },
    { name: "lint", outcome: "pending" },
    { name: "docs", outcome: "skipped" },
    { name: "security", outcome: "failed" },
  ];
  assert.deepEqual(
    evaluatePolicy(["test", "lint", "docs", "security", "build"], evidence),
    {
      status: "failed",
      required: [
        { name: "test", outcome: "passed" },
        { name: "lint", outcome: "pending" },
        { name: "docs", outcome: "skipped" },
        { name: "security", outcome: "failed" },
        { name: "build", outcome: "missing" },
      ],
    },
  );
});

test("required-check policy only accepts evidence for its exact commit and repository", () => {
  const evidence = [
    { name: "test", outcome: "passed", sha: "pr-head", repository: "contributor/project" },
    { name: "test", outcome: "failed", sha: "merge-sha", repository: "example/project" },
  ];
  assert.deepEqual(
    evaluatePolicy(["test"], evidence, {
      sha: "merge-sha",
      repository: "example/project",
    }),
    {
      status: "failed",
      required: [{ name: "test", outcome: "failed" }],
      target: { sha: "merge-sha", repository: "example/project" },
    },
  );
  assert.equal(
    evaluatePolicy(["test"], evidence, {
      sha: "unavailable-sha",
      repository: "example/project",
    }).required[0].outcome,
    "missing",
  );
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
  assert.match(receipt, /\*\*Coverage complete:\*\* yes/);
});

test("escapes Markdown-sensitive and multiline check names", () => {
  const receipt = buildReceipt({
    repo: "example/project",
    sha: "1234567890abcdef",
    runUrl: "https://github.com/example/project/actions/runs/9",
    checks: [
      {
        name: "test [main]\n<script>",
        status: "completed",
        conclusion: "success",
      },
    ],
  });

  assert.match(receipt, /&lt;script&gt;/);
  assert.doesNotMatch(receipt, /test \[main\]<script>/);
  assert.doesNotMatch(receipt, /test \[main\]\n<script>/);
});

test("sample receipts match versioned coverage and policy metadata", async () => {
  for (const name of ["success", "failure"]) {
    const json = JSON.parse(
      await fs.readFile(path.join(__dirname, "..", "examples", "receipts", `${name}.json`), "utf8"),
    );
    const markdown = await fs.readFile(
      path.join(__dirname, "..", "examples", "receipts", `${name}.md`),
      "utf8",
    );
    assert.equal(json.schema_version, 1);
    assert.equal(json.coverage.complete, true);
    assert.deepEqual(json.summary.policy.target, {
      sha: json.change.pull_request.merge_sha,
      repository: json.source.repository,
    });
    assert.match(markdown, /\*\*Coverage complete:\*\* yes/);
    assert.match(markdown, new RegExp(`Policy target: ${json.source.repository} @ \`${json.change.pull_request.merge_sha}\``));
  }
});

test("writes the receipt and creates one pull request comment", async () => {
  const workspace = await fs.mkdtemp(path.join(os.tmpdir(), "changereceipt-"));
  const eventPath = path.join(workspace, "event.json");
  const outputPath = path.join(workspace, "output");
  await fs.writeFile(
    eventPath,
    JSON.stringify({ pull_request: { number: 12, head: { sha: "pr-head" } } }),
  );
  const requests = [];
  const fetchImpl = apiFetch({
    checks: [{ id: 10, name: "tests", status: "completed", conclusion: "success" }],
    pullRequestHeadSha: "pr-head",
    onRequest: ({ url, options }) => requests.push({ url: String(url), options }),
  });

  try {
    await run({
      fetchImpl,
      env: {
        INPUT_GITHUB_TOKEN: "test-token",
        INPUT_COMMENT: "true",
        GITHUB_REPOSITORY: "example/project",
        GITHUB_SHA: "merge-sha",
        GITHUB_RUN_ID: "42",
        GITHUB_JOB: "receipt",
        GITHUB_EVENT_NAME: "pull_request",
        GITHUB_REF: "refs/pull/12/merge",
        GITHUB_SERVER_URL: "https://github.com",
        GITHUB_API_URL: "https://api.github.com",
        GITHUB_WORKSPACE: workspace,
        GITHUB_EVENT_PATH: eventPath,
        GITHUB_OUTPUT: outputPath,
      },
    });

    const receipt = await fs.readFile(path.join(workspace, "CHANGE-RECEIPT.md"), "utf8");
    assert.match(receipt, /\*\*Status:\*\* Verified/);
    const jsonReceipt = JSON.parse(await fs.readFile(path.join(workspace, "CHANGE-RECEIPT.json"), "utf8"));
    assert.equal(jsonReceipt.schema_version, 1);
    assert.match(await fs.readFile(outputPath, "utf8"), /receipt-path<<.*CHANGE-RECEIPT\.md/s);
    assert.equal(requests.filter(({ options }) => options.method === "POST").length, 1);
  } finally {
    await fs.rm(workspace, { recursive: true, force: true });
  }
});

test("accepts the hyphenated GitHub input environment name", async () => {
  const workspace = await fs.mkdtemp(path.join(os.tmpdir(), "changereceipt-input-"));
  const eventPath = path.join(workspace, "event.json");
  await fs.writeFile(eventPath, JSON.stringify({}));

  try {
    await run({
      env: {
        "INPUT_GITHUB-TOKEN": "test-token",
        INPUT_COMMENT: "false",
        GITHUB_REPOSITORY: "example/project",
        GITHUB_SHA: "1234567890abcdef",
        GITHUB_RUN_ID: "42",
        GITHUB_WORKSPACE: workspace,
        GITHUB_EVENT_PATH: eventPath,
      },
      fetchImpl: apiFetch(),
    });

    assert.equal(
      await fs.readFile(path.join(workspace, "CHANGE-RECEIPT.md"), "utf8").then(Boolean),
      true,
    );
  } finally {
    await fs.rm(workspace, { recursive: true, force: true });
  }
});

test("uses the pull request head SHA instead of the synthetic merge SHA", async () => {
  const workspace = await fs.mkdtemp(path.join(os.tmpdir(), "changereceipt-pr-sha-"));
  const eventPath = path.join(workspace, "event.json");
  await fs.writeFile(
    eventPath,
    JSON.stringify({
      pull_request: {
        number: 12,
        head: { sha: "head1234567890abcdef" },
      },
    }),
  );
  const requests = [];

  try {
    await run({
      env: {
        INPUT_GITHUB_TOKEN: "test-token",
        INPUT_COMMENT: "false",
        GITHUB_REPOSITORY: "example/project",
        GITHUB_SHA: "merge-sha",
        GITHUB_RUN_ID: "42",
        GITHUB_JOB: "receipt",
        GITHUB_EVENT_NAME: "pull_request",
        GITHUB_REF: "refs/pull/12/merge",
        GITHUB_WORKSPACE: workspace,
        GITHUB_EVENT_PATH: eventPath,
      },
      fetchImpl: apiFetch({ onRequest: ({ url }) => requests.push(String(url)) }),
    });

    assert.equal(
      requests.some((url) => url.includes("/commits/head1234567890abcdef/check-runs")),
      true,
    );
    assert.equal(requests.some((url) => url.includes("/commits/merge-sha/check-runs")), true);
    const receipt = JSON.parse(await fs.readFile(path.join(workspace, "CHANGE-RECEIPT.json"), "utf8"));
    assert.equal(receipt.change.pull_request.head_sha, "head1234567890abcdef");
    assert.equal(receipt.change.pull_request.merge_sha, "merge-sha");
  } finally {
    await fs.rm(workspace, { recursive: true, force: true });
  }
});

test("same-named head checks cannot satisfy policy for the merge SHA", async () => {
  const workspace = await fs.mkdtemp(path.join(os.tmpdir(), "changereceipt-policy-sha-"));
  const eventPath = path.join(workspace, "event.json");
  await fs.writeFile(
    eventPath,
    JSON.stringify({
      pull_request: {
        number: 12,
        head: { sha: "head-sha", repo: { full_name: "example/project" } },
      },
    }),
  );
  const fallback = apiFetch();
  try {
    await run({
      env: {
        INPUT_GITHUB_TOKEN: "test-token",
        "INPUT_REQUIRED-CHECKS": "test",
        INPUT_COMMENT: "false",
        GITHUB_REPOSITORY: "example/project",
        GITHUB_SHA: "merge-sha",
        GITHUB_RUN_ID: "42",
        GITHUB_JOB: "receipt",
        GITHUB_EVENT_NAME: "pull_request",
        GITHUB_REF: "refs/pull/12/merge",
        GITHUB_WORKSPACE: workspace,
        GITHUB_EVENT_PATH: eventPath,
      },
      fetchImpl: async (url, options) => {
        const value = String(url);
        if (value.includes("/commits/head-sha/check-runs")) {
          return Response.json({
            check_runs: [{ id: 1, name: "test", status: "completed", conclusion: "success" }],
          });
        }
        return fallback(url, options);
      },
    });
    const receipt = JSON.parse(await fs.readFile(path.join(workspace, "CHANGE-RECEIPT.json"), "utf8"));
    assert.equal(receipt.evidence.some((item) => item.name === "test" && item.sha === "head-sha"), true);
    assert.deepEqual(receipt.summary.policy.target, {
      sha: "merge-sha",
      repository: "example/project",
    });
    assert.equal(receipt.summary.policy.required[0].outcome, "missing");
    assert.equal(receipt.summary.status, "Inconclusive");
    assert.equal(receipt.coverage.limitations.some((item) => /invalid/.test(item)), false);
  } finally {
    await fs.rm(workspace, { recursive: true, force: true });
  }
});

test("does not label GITHUB_SHA as a merge without the pull_request merge ref", async () => {
  const workspace = await fs.mkdtemp(path.join(os.tmpdir(), "changereceipt-no-merge-ref-"));
  const eventPath = path.join(workspace, "event.json");
  const queriedPaths = [];
  await fs.writeFile(
    eventPath,
    JSON.stringify({
      pull_request: {
        number: 12,
        head: { sha: "head-sha", repo: { full_name: "example/project" } },
      },
    }),
  );
  try {
    await run({
      env: {
        INPUT_GITHUB_TOKEN: "test-token",
        INPUT_COMMENT: "false",
        GITHUB_REPOSITORY: "example/project",
        GITHUB_SHA: "base-sha",
        GITHUB_RUN_ID: "42",
        GITHUB_JOB: "receipt",
        GITHUB_EVENT_NAME: "pull_request_target",
        GITHUB_REF: "refs/heads/main",
        GITHUB_WORKSPACE: workspace,
        GITHUB_EVENT_PATH: eventPath,
      },
      fetchImpl: apiFetch({ onRequest: ({ url }) => queriedPaths.push(url.pathname) }),
    });
    const receipt = JSON.parse(await fs.readFile(path.join(workspace, "CHANGE-RECEIPT.json"), "utf8"));
    assert.equal(receipt.change.pull_request.merge_sha, null);
    assert.equal(queriedPaths.some((pathname) => pathname.includes("/commits/base-sha/")), false);
    assert.equal(receipt.coverage.complete, false);
    assert.match(receipt.markdown || await fs.readFile(path.join(workspace, "CHANGE-RECEIPT.md"), "utf8"), /merge SHA was unavailable/);
  } finally {
    await fs.rm(workspace, { recursive: true, force: true });
  }
});

test("collects classic commit statuses and paginates check runs", async () => {
  const workspace = await fs.mkdtemp(path.join(os.tmpdir(), "changereceipt-pagination-"));
  const pages = [];
  const firstPage = Array.from({ length: 100 }, (_, index) => ({
    id: index + 1,
    name: `check-${index + 1}`,
    status: "completed",
    conclusion: "success",
  }));
  try {
    await run({
      env: {
        INPUT_GITHUB_TOKEN: "test-token",
        INPUT_COMMENT: "false",
        GITHUB_REPOSITORY: "example/project",
        GITHUB_SHA: "commit-sha",
        GITHUB_RUN_ID: "42",
        GITHUB_JOB: "receipt",
        GITHUB_WORKSPACE: workspace,
      },
      fetchImpl: apiFetch({
        checks: (page) => {
          pages.push(page);
          return page === 1 ? firstPage : [{ id: 101, name: "check-101", status: "completed", conclusion: "success" }];
        },
        statuses: [
          {
            id: 201,
            context: "external-ci",
            state: "success",
            target_url: "https://ci.example.test/build/201",
          },
        ],
      }),
    });

    const receipt = JSON.parse(await fs.readFile(path.join(workspace, "CHANGE-RECEIPT.json"), "utf8"));
    assert.deepEqual(pages, [1, 2]);
    assert.equal(receipt.evidence.length, 102);
    assert.equal(receipt.evidence.at(-1).source, "commit_status");
    assert.equal(receipt.evidence.at(-1).name, "external-ci");
  } finally {
    await fs.rm(workspace, { recursive: true, force: true });
  }
});

test("retries transient API errors a bounded number of times", async () => {
  const workspace = await fs.mkdtemp(path.join(os.tmpdir(), "changereceipt-retry-"));
  let checkRequests = 0;
  const fallback = apiFetch({
    checks: [{ id: 5, name: "tests", status: "completed", conclusion: "success" }],
  });
  try {
    await run({
      env: {
        INPUT_GITHUB_TOKEN: "test-token",
        INPUT_COMMENT: "false",
        GITHUB_REPOSITORY: "example/project",
        GITHUB_SHA: "commit-sha",
        GITHUB_RUN_ID: "42",
        GITHUB_JOB: "receipt",
        GITHUB_WORKSPACE: workspace,
      },
      fetchImpl: async (url, options) => {
        if (String(url).includes("/check-runs")) {
          checkRequests += 1;
          if (checkRequests === 1) return new Response("temporary failure", { status: 503 });
        }
        return fallback(url, options);
      },
    });
    assert.equal(checkRequests, 2);
    assert.equal(
      JSON.parse(await fs.readFile(path.join(workspace, "CHANGE-RECEIPT.json"), "utf8")).summary.status,
      "Verified",
    );
  } finally {
    await fs.rm(workspace, { recursive: true, force: true });
  }
});

test("uses latest check-run attempts and latest classic status per context", async () => {
  const workspace = await fs.mkdtemp(path.join(os.tmpdir(), "changereceipt-latest-"));
  try {
    await run({
      env: {
        INPUT_GITHUB_TOKEN: "test-token",
        INPUT_COMMENT: "false",
        GITHUB_REPOSITORY: "example/project",
        GITHUB_SHA: "commit-sha",
        GITHUB_RUN_ID: "42",
        GITHUB_JOB: "receipt",
        GITHUB_WORKSPACE: workspace,
      },
      fetchImpl: apiFetch({
        checks: [
          { id: 100, name: "tests", status: "completed", conclusion: "failure" },
          { id: 101, name: "tests", status: "completed", conclusion: "success" },
        ],
        statuses: [
          { id: 200, context: "external-ci", state: "failure" },
          { id: 201, context: "external-ci", state: "success" },
        ],
      }),
    });
    const receipt = JSON.parse(await fs.readFile(path.join(workspace, "CHANGE-RECEIPT.json"), "utf8"));
    assert.deepEqual(receipt.evidence.map((item) => [item.id, item.outcome]), [
      ["101", "passed"],
      ["201", "passed"],
    ]);
    assert.equal(receipt.summary.status, "Verified");
  } finally {
    await fs.rm(workspace, { recursive: true, force: true });
  }
});

test("API failures are useful without exposing the token or response body", async () => {
  const workspace = await fs.mkdtemp(path.join(os.tmpdir(), "changereceipt-api-error-"));
  try {
    await assert.rejects(
      run({
        env: {
          INPUT_GITHUB_TOKEN: "private-token-value",
          INPUT_COMMENT: "false",
          GITHUB_REPOSITORY: "example/project",
          GITHUB_SHA: "commit-sha",
          GITHUB_RUN_ID: "42",
          GITHUB_WORKSPACE: workspace,
        },
        fetchImpl: async () => new Response("private-token-value", { status: 401 }),
      }),
      (error) => {
        assert.match(error.message, /HTTP 401/);
        assert.doesNotMatch(error.message, /private-token-value/);
        return true;
      },
    );
  } finally {
    await fs.rm(workspace, { recursive: true, force: true });
  }
});

test("continues generating receipt files when fork PR comment writes are denied", async () => {
  const workspace = await fs.mkdtemp(path.join(os.tmpdir(), "changereceipt-fork-"));
  const eventPath = path.join(workspace, "event.json");
  const warnings = [];
  await fs.writeFile(
    eventPath,
    JSON.stringify({ pull_request: { number: 12, head: { sha: "pr-head" } } }),
  );
  const originalWarn = console.warn;
  console.warn = (message) => warnings.push(message);

  try {
    await run({
      env: {
        INPUT_GITHUB_TOKEN: "read-only-token",
        INPUT_COMMENT: "true",
        GITHUB_REPOSITORY: "example/project",
        GITHUB_SHA: "merge-sha",
        GITHUB_RUN_ID: "42",
        GITHUB_JOB: "receipt",
        GITHUB_EVENT_NAME: "pull_request",
        GITHUB_REF: "refs/pull/12/merge",
        GITHUB_WORKSPACE: workspace,
        GITHUB_EVENT_PATH: eventPath,
      },
      fetchImpl: apiFetch({ commentWriteStatus: 403, pullRequestHeadSha: "pr-head" }),
    });

    assert.match(await fs.readFile(path.join(workspace, "CHANGE-RECEIPT.md"), "utf8"), /No evidence/);
    assert.equal(await fs.stat(path.join(workspace, "CHANGE-RECEIPT.json")).then(() => true), true);
    assert.match(warnings.join("\n"), /HTTP 403/);
    assert.doesNotMatch(warnings.join("\n"), /read-only-token/);
  } finally {
    console.warn = originalWarn;
    await fs.rm(workspace, { recursive: true, force: true });
  }
});

test("generates artifacts when a fork PR head is not readable from the base token", async () => {
  const workspace = await fs.mkdtemp(path.join(os.tmpdir(), "changereceipt-fork-head-"));
  const eventPath = path.join(workspace, "event.json");
  await fs.writeFile(
    eventPath,
    JSON.stringify({
      pull_request: {
        number: 12,
        head: { sha: "fork-head", repo: { full_name: "contributor/project" } },
      },
    }),
  );
  const fallback = apiFetch({
    checks: [{ id: 7, name: "merge tests", status: "completed", conclusion: "success" }],
  });

  try {
    await run({
      env: {
        INPUT_GITHUB_TOKEN: "read-only-token",
        INPUT_COMMENT: "false",
        GITHUB_REPOSITORY: "example/project",
        GITHUB_SHA: "merge-sha",
        GITHUB_RUN_ID: "42",
        GITHUB_JOB: "receipt",
        GITHUB_EVENT_NAME: "pull_request",
        GITHUB_REF: "refs/pull/12/merge",
        GITHUB_WORKSPACE: workspace,
        GITHUB_EVENT_PATH: eventPath,
      },
      fetchImpl: async (url, options) => {
        if (String(url).includes("/repos/contributor/project/commits/fork-head/")) {
          return new Response("not found", { status: 404 });
        }
        return fallback(url, options);
      },
    });
    const receipt = JSON.parse(await fs.readFile(path.join(workspace, "CHANGE-RECEIPT.json"), "utf8"));
    assert.equal(receipt.change.pull_request.source_repository, "contributor/project");
    assert.equal(receipt.evidence.some((item) => item.sha === "merge-sha"), true);
    assert.equal(receipt.coverage.complete, false);
    assert.equal(receipt.summary.status, "Inconclusive");
    assert.equal(receipt.coverage.limitations.length, 2);
  } finally {
    await fs.rm(workspace, { recursive: true, force: true });
  }
});

test("updates only a prior receipt authored by github-actions[bot]", async () => {
  const workspace = await fs.mkdtemp(path.join(os.tmpdir(), "changereceipt-comment-owner-"));
  const eventPath = path.join(workspace, "event.json");
  const methods = [];
  await fs.writeFile(
    eventPath,
    JSON.stringify({ pull_request: { number: 12, head: { sha: "pr-head" } } }),
  );

  try {
    await run({
      env: {
        INPUT_GITHUB_TOKEN: "test-token",
        INPUT_COMMENT: "true",
        GITHUB_REPOSITORY: "example/project",
        GITHUB_SHA: "merge-sha",
        GITHUB_RUN_ID: "42",
        GITHUB_JOB: "receipt",
        GITHUB_EVENT_NAME: "pull_request",
        GITHUB_REF: "refs/pull/12/merge",
        GITHUB_WORKSPACE: workspace,
        GITHUB_EVENT_PATH: eventPath,
      },
      fetchImpl: apiFetch({
        pullRequestHeadSha: "pr-head",
        comments: [
          { id: 1, body: "<!-- changereceipt -->", user: { type: "User", login: "maintainer" } },
          { id: 2, body: "<!-- changereceipt -->", user: { type: "Bot", login: "github-actions[bot]" } },
        ],
        onRequest: ({ url, options }) => {
          if (url.pathname.includes("/comments")) methods.push(`${options.method}:${url.pathname}`);
        },
      }),
    });
    assert.deepEqual(methods, ["GET:/repos/example/project/issues/12/comments", "PATCH:/repos/example/project/issues/12/comments/2"]);
  } finally {
    await fs.rm(workspace, { recursive: true, force: true });
  }
});

test("reconciles an uncertain comment POST before retrying to avoid duplicates", async () => {
  const workspace = await fs.mkdtemp(path.join(os.tmpdir(), "changereceipt-comment-retry-"));
  const eventPath = path.join(workspace, "event.json");
  const methods = [];
  await fs.writeFile(
    eventPath,
    JSON.stringify({ pull_request: { number: 12, head: { sha: "pr-head" } } }),
  );
  try {
    await run({
      env: {
        INPUT_GITHUB_TOKEN: "test-token",
        INPUT_COMMENT: "true",
        GITHUB_REPOSITORY: "example/project",
        GITHUB_SHA: "merge-sha",
        GITHUB_RUN_ID: "42",
        GITHUB_JOB: "receipt",
        GITHUB_EVENT_NAME: "pull_request",
        GITHUB_REF: "refs/pull/12/merge",
        GITHUB_WORKSPACE: workspace,
        GITHUB_EVENT_PATH: eventPath,
      },
      fetchImpl: apiFetch({
        pullRequestHeadSha: "pr-head",
        commentWriteStatus: 503,
        acceptCommentBeforeError: true,
        onRequest: ({ url, options }) => {
          if (url.pathname.includes("/comments")) methods.push(options.method);
        },
      }),
    });
    assert.deepEqual(methods, ["GET", "POST", "GET", "PATCH"]);
  } finally {
    await fs.rm(workspace, { recursive: true, force: true });
  }
});

test("does not let a stale run overwrite a receipt for a newer PR head", async () => {
  const workspace = await fs.mkdtemp(path.join(os.tmpdir(), "changereceipt-stale-pr-"));
  const eventPath = path.join(workspace, "event.json");
  const requests = [];
  const warnings = [];
  await fs.writeFile(
    eventPath,
    JSON.stringify({ pull_request: { number: 12, head: { sha: "old-head" } } }),
  );
  const originalWarn = console.warn;
  console.warn = (message) => warnings.push(message);
  try {
    await run({
      env: {
        INPUT_GITHUB_TOKEN: "test-token",
        INPUT_COMMENT: "true",
        GITHUB_REPOSITORY: "example/project",
        GITHUB_SHA: "old-merge",
        GITHUB_RUN_ID: "42",
        GITHUB_JOB: "receipt",
        GITHUB_EVENT_NAME: "pull_request",
        GITHUB_REF: "refs/pull/12/merge",
        GITHUB_WORKSPACE: workspace,
        GITHUB_EVENT_PATH: eventPath,
      },
      fetchImpl: apiFetch({
        pullRequestHeadSha: "new-head",
        onRequest: ({ url, options }) => requests.push(`${options.method || "GET"} ${url.pathname}`),
      }),
    });
    assert.equal(requests.some((request) => request.includes("/comments")), false);
    assert.match(warnings.join("\n"), /head changed/);
    assert.equal(await fs.stat(path.join(workspace, "CHANGE-RECEIPT.json")).then(() => true), true);
  } finally {
    console.warn = originalWarn;
    await fs.rm(workspace, { recursive: true, force: true });
  }
});

test("writes policy diagnostics before failing when opt-in policy enforcement fails", async () => {
  const workspace = await fs.mkdtemp(path.join(os.tmpdir(), "changereceipt-policy-"));
  try {
    await assert.rejects(
      run({
        env: {
          INPUT_GITHUB_TOKEN: "test-token",
          INPUT_COMMENT: "false",
          INPUT_REQUIRED_CHECKS: "unit tests, security",
          INPUT_FAIL_ON_POLICY: "true",
          GITHUB_REPOSITORY: "example/project",
          GITHUB_SHA: "commit-sha",
          GITHUB_RUN_ID: "42",
          GITHUB_WORKSPACE: workspace,
        },
        fetchImpl: apiFetch({
          checks: [{ id: 1, name: "unit tests", status: "completed", conclusion: "success" }],
        }),
      }),
      /Required-check policy incomplete: security: missing/,
    );
    const json = JSON.parse(await fs.readFile(path.join(workspace, "CHANGE-RECEIPT.json"), "utf8"));
    assert.deepEqual(json.summary.policy.required, [
      { name: "unit tests", outcome: "passed" },
      { name: "security", outcome: "missing" },
    ]);
  } finally {
    await fs.rm(workspace, { recursive: true, force: true });
  }
});

test("executes the action entry point with the real GitHub runner input contract", async () => {
  const workspace = await fs.mkdtemp(path.join(os.tmpdir(), "changereceipt-runner-"));
  const eventPath = path.join(workspace, "event.json");
  const outputPath = path.join(workspace, "github-output");
  const missingWorkspace = await fs.mkdtemp(path.join(os.tmpdir(), "changereceipt-runner-policy-"));
  const missingEventPath = path.join(missingWorkspace, "event.json");
  const seenAuthorization = [];
  const seenPaths = [];
  const server = http.createServer((request, response) => {
    seenAuthorization.push(request.headers.authorization);
    const pathname = new URL(request.url, `http://${request.headers.host}`).pathname;
    seenPaths.push(pathname);
    let data;
    if (/\/actions\/runs\/99$/.test(pathname)) data = { workflow_id: 55, run_attempt: 2 };
    else if (/\/actions\/runs\/99\/jobs$/.test(pathname)) {
      data = {
        jobs: [
          {
            name: "receipt",
            check_run_url: "https://api.github.com/repos/example/project/check-runs/900",
          },
        ],
      };
    } else if (pathname.endsWith("/check-runs")) {
      data = {
        check_runs: [
          { id: 900, name: "receipt", status: "completed", conclusion: "success" },
          { id: 901, name: "tests", status: "completed", conclusion: "success" },
        ],
      };
    } else if (pathname.endsWith("/statuses")) {
      data = [{ id: 200, context: "external-ci", state: "success" }];
    } else {
      response.writeHead(404, { "content-type": "application/json", connection: "close" });
      response.end(JSON.stringify({ message: "not found" }));
      return;
    }
    response.writeHead(200, { "content-type": "application/json", connection: "close" });
    response.end(JSON.stringify(data));
  });

  await fs.writeFile(eventPath, JSON.stringify({}));
  await fs.writeFile(missingEventPath, JSON.stringify({}));
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();

  try {
    const runnerEnv = {
      PATH: process.env.PATH,
      "INPUT_GITHUB-TOKEN": "runner-contract-token",
      "INPUT_REQUIRED-CHECKS": "tests",
      "INPUT_FAIL-ON-POLICY": "true",
      "INPUT_ATTESTATION-URL": "https://attest.example.test/statement/1",
      INPUT_COMMENT: "false",
      GITHUB_REPOSITORY: "example/project",
      GITHUB_SHA: "commit-sha",
      GITHUB_RUN_ID: "99",
      GITHUB_RUN_ATTEMPT: "2",
      GITHUB_JOB: "receipt",
      GITHUB_EVENT_NAME: "push",
      GITHUB_API_URL: `http://127.0.0.1:${port}`,
      GITHUB_SERVER_URL: "https://github.com",
    };
    const result = await runActionEntryPoint({
      ...runnerEnv,
      GITHUB_EVENT_PATH: eventPath,
      GITHUB_WORKSPACE: workspace,
      GITHUB_OUTPUT: outputPath,
    });
    assert.equal(
      result.status,
      0,
      `${result.stderr}\n${JSON.stringify(seenPaths)}`,
    );
    assert.ok(seenAuthorization.length > 0);
    assert.ok(seenAuthorization.every((value) => value === "Bearer runner-contract-token"));
    const receipt = JSON.parse(await fs.readFile(path.join(workspace, "CHANGE-RECEIPT.json"), "utf8"));
    assert.equal(receipt.workflow.id, 55);
    assert.equal(receipt.workflow.run_attempt, 2);
    assert.deepEqual(receipt.evidence.map((item) => item.id), ["901", "200"]);
    assert.equal(receipt.summary.policy.status, "passed");
    assert.equal(receipt.summary.policy.target.sha, "commit-sha");
    assert.equal(receipt.attestation.url, "https://attest.example.test/statement/1");
    assert.match(await fs.readFile(outputPath, "utf8"), /json-path<</);

    const missingPolicyResult = await runActionEntryPoint({
      ...runnerEnv,
      "INPUT_REQUIRED-CHECKS": "security",
      GITHUB_EVENT_PATH: missingEventPath,
      GITHUB_WORKSPACE: missingWorkspace,
      GITHUB_OUTPUT: path.join(missingWorkspace, "github-output"),
    });
    assert.equal(missingPolicyResult.status, 1, missingPolicyResult.stderr);
    assert.match(missingPolicyResult.stderr, /security: missing/);
    const missingPolicyReceipt = JSON.parse(
      await fs.readFile(path.join(missingWorkspace, "CHANGE-RECEIPT.json"), "utf8"),
    );
    assert.equal(missingPolicyReceipt.summary.policy.status, "incomplete");
    assert.equal(missingPolicyReceipt.summary.policy.required[0].outcome, "missing");
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(workspace, { recursive: true, force: true });
    await fs.rm(missingWorkspace, { recursive: true, force: true });
  }
});
