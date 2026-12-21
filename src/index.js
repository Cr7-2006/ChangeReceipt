const fs = require("node:fs/promises");
const path = require("node:path");

const COMMENT_MARKER = "<!-- changereceipt -->";
const PAGE_SIZE = 100;

function classifyChecks(checkRuns) {
  const completed = checkRuns.filter((check) => check.status === "completed");
  const unfinished = checkRuns.length - completed.length;
  const failures = completed.filter(
    (check) => check.conclusion !== "success" && check.conclusion !== "skipped",
  );

  let status;
  if (failures.length > 0) {
    status = "Needs attention";
  } else if (unfinished > 0) {
    status = "In progress";
  } else if (completed.length > 0) {
    status = "Verified";
  } else {
    status = "No evidence found";
  }

  return { completed, unfinished, failures, status };
}

function buildReceipt({
  repo,
  sha,
  runUrl,
  checks,
  serverUrl = "https://github.com",
  generatedAt = new Date(),
}) {
  const { completed, unfinished, failures, status } = classifyChecks(checks);
  const checkLabel = (name) =>
    name.replaceAll("\\", "\\\\").replaceAll("[", "\\[").replaceAll("]", "\\]");
  const lines = [
    COMMENT_MARKER,
    "## ChangeReceipt",
    "",
    `**Status:** ${status}`,
    "",
    `- **Repository:** \`${repo}\``,
    `- **Commit:** [\`${sha.slice(0, 12)}\`](${serverUrl}/${repo}/commit/${sha})`,
    `- **Workflow run:** [View run](${runUrl})`,
    `- **Generated:** ${generatedAt.toISOString()}`,
    `- **Checks:** ${completed.length} completed, ${unfinished} unfinished`,
    "",
    "### Completed checks",
    "",
  ];

  if (completed.length === 0) {
    lines.push("_No completed checks were found for this commit._");
  } else {
    for (const check of completed) {
      const conclusion = check.conclusion || "unknown";
      const label = conclusion === "success" || conclusion === "skipped" ? "PASS" : "FAIL";
      const labelText = checkLabel(check.name);
      const detail = check.html_url ? `[${labelText}](${check.html_url})` : labelText;
      lines.push(`- **${label}** - ${detail} (\`${conclusion}\`)`);
    }
  }

  if (failures.length > 0) {
    lines.push("", `${failures.length} completed check(s) need attention.`);
  }

  return `${lines.join("\n")}\n`;
}

function makeGitHubClient({ apiUrl, token, fetchImpl = fetch }) {
  async function getJson(url) {
    const response = await fetchImpl(url, {
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${token}`,
        "X-GitHub-Api-Version": "2022-11-28",
      },
    });

    if (!response.ok) {
      const body = (await response.text()).slice(0, 500);
      throw new Error(`GitHub API ${response.status} for ${url}: ${body}`);
    }
    return response.json();
  }

  async function getAllPages(url, key) {
    const results = [];
    for (let page = 1; ; page += 1) {
      const separator = url.includes("?") ? "&" : "?";
      const data = await getJson(`${url}${separator}per_page=${PAGE_SIZE}&page=${page}`);
      const items = key ? data[key] : data;
      if (!Array.isArray(items)) {
        throw new Error(`GitHub API response did not contain an array at ${key || "root"}`);
      }
      results.push(...items);
      if (items.length < PAGE_SIZE) return results;
    }
  }

  async function postJson(url, body) {
    const response = await fetchImpl(url, {
      method: "POST",
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${token}`,
        "X-GitHub-Api-Version": "2022-11-28",
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });
    if (!response.ok) {
      const text = (await response.text()).slice(0, 500);
      throw new Error(`GitHub API ${response.status} for ${url}: ${text}`);
    }
    return response.json();
  }

  async function patchJson(url, body) {
    const response = await fetchImpl(url, {
      method: "PATCH",
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${token}`,
        "X-GitHub-Api-Version": "2022-11-28",
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });
    if (!response.ok) {
      const text = (await response.text()).slice(0, 500);
      throw new Error(`GitHub API ${response.status} for ${url}: ${text}`);
    }
    return response.json();
  }

  return { getAllPages, postJson, patchJson };
}

async function run({ env = process.env, fetchImpl = fetch } = {}) {
  const token = env.INPUT_GITHUB_TOKEN;
  const repo = env.GITHUB_REPOSITORY;
  const sha = env.GITHUB_SHA;
  const runUrl = `${env.GITHUB_SERVER_URL || "https://github.com"}/${repo}/actions/runs/${env.GITHUB_RUN_ID}`;
  if (!token || !repo || !sha) {
    throw new Error("github-token, GITHUB_REPOSITORY, and GITHUB_SHA are required");
  }

  const [owner, name] = repo.split("/");
  if (!owner || !name || repo.split("/").length !== 2) {
    throw new Error(`Invalid GITHUB_REPOSITORY value: ${repo}`);
  }

  const apiUrl = env.GITHUB_API_URL || "https://api.github.com";
  const client = makeGitHubClient({ apiUrl, token, fetchImpl });
  const checks = await client.getAllPages(
    `${apiUrl}/repos/${repo}/commits/${sha}/check-runs`,
    "check_runs",
  );
  const serverUrl = env.GITHUB_SERVER_URL || "https://github.com";
  const receipt = buildReceipt({ repo, sha, runUrl, checks, serverUrl });
  const workspace = env.GITHUB_WORKSPACE || process.cwd();
  const receiptPath = path.join(workspace, "CHANGE-RECEIPT.md");
  await fs.writeFile(receiptPath, receipt, "utf8");

  const outputPath = env.GITHUB_OUTPUT;
  if (outputPath) {
    await fs.appendFile(outputPath, `receipt-path=${receiptPath}\n`, "utf8");
  }

  const commentEnabled = (env.INPUT_COMMENT || "true").toLowerCase() !== "false";
  let event = {};
  if (env.GITHUB_EVENT_PATH) {
    event = JSON.parse(await fs.readFile(env.GITHUB_EVENT_PATH, "utf8"));
  }
  const pullRequestNumber = event.pull_request?.number;

  if (commentEnabled && pullRequestNumber) {
    const commentsUrl = `${apiUrl}/repos/${repo}/issues/${pullRequestNumber}/comments`;
    const comments = await client.getAllPages(commentsUrl);
    const existing = comments.find((comment) => comment.body?.includes(COMMENT_MARKER));
    const body = `${receipt}\n_Updated automatically by [ChangeReceipt](${serverUrl}/Cr7-2006/ChangeReceipt)._`;
    if (existing) {
      await client.patchJson(`${commentsUrl}/${existing.id}`, { body });
    } else {
      await client.postJson(commentsUrl, { body });
    }
  }
}

if (require.main === module) {
  run().catch((error) => {
    console.error(`ChangeReceipt failed: ${error.message}`);
    process.exitCode = 1;
  });
}

module.exports = { buildReceipt, classifyChecks, run };
