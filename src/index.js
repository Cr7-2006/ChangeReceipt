const fs = require("node:fs/promises");
const path = require("node:path");
const crypto = require("node:crypto");

const COMMENT_MARKER = "<!-- changereceipt -->";
const PAGE_SIZE = 100;
const MAX_PAGES = 20;
const REQUEST_TIMEOUT_MS = 10000;
const MAX_RETRIES = 2;

class GitHubApiError extends Error {
  constructor(status, method, pathname) {
    super(`GitHub API ${method} ${pathname} failed with HTTP ${status}`);
    this.name = "GitHubApiError";
    this.status = status;
  }
}

class GitHubNetworkError extends Error {
  constructor(method, pathname, reason = "network error") {
    super(`GitHub API ${method} ${pathname} failed: ${reason}`);
    this.name = "GitHubNetworkError";
  }
}

function getInput(env, name) {
  const runnerName = `INPUT_${name.toUpperCase()}`;
  const legacyName = `INPUT_${name.replaceAll("-", "_").toUpperCase()}`;
  return env[runnerName] ?? env[legacyName] ?? "";
}

function normalizeCheckOutcome(check) {
  if (check.status !== "completed") return "pending";
  if (check.conclusion === "success") return "passed";
  if (check.conclusion === "skipped") return "skipped";
  if (check.conclusion === "neutral") return "neutral";
  if (!check.conclusion) return "missing";
  return "failed";
}

function normalizeCommitStatus(state) {
  if (state === "success") return "passed";
  if (state === "pending") return "pending";
  if (state === "failure" || state === "error") return "failed";
  return "missing";
}

function summarizeEvidence(evidence, { complete = true } = {}) {
  const counts = {
    passed: 0,
    failed: 0,
    skipped: 0,
    neutral: 0,
    missing: 0,
    pending: 0,
  };
  for (const item of evidence) counts[item.outcome] += 1;

  let status = "No evidence";
  if (counts.failed > 0) status = "Failed";
  else if (counts.pending > 0) status = "Pending";
  else if (counts.missing > 0 || !complete) status = "Inconclusive";
  else if (counts.passed > 0) status = "Verified";
  else if (counts.skipped > 0 || counts.neutral > 0 || counts.missing > 0) {
    status = "Inconclusive";
  }
  return { status, counts };
}

function classifyChecks(checkRuns) {
  const evidence = checkRuns.map((check) => ({
    name: check.name || "Unnamed check",
    outcome: normalizeCheckOutcome(check),
  }));
  const summary = summarizeEvidence(evidence);
  return {
    completed: checkRuns.filter((check) => check.status === "completed"),
    unfinished: checkRuns.filter((check) => check.status !== "completed").length,
    failures: checkRuns.filter((check) => normalizeCheckOutcome(check) === "failed"),
    status:
      summary.counts.failed > 0
        ? "Needs attention"
        : summary.counts.pending > 0
          ? "In progress"
          : summary.counts.passed > 0
            ? "Verified"
            : checkRuns.length > 0
              ? "Inconclusive"
              : "No evidence found",
  };
}

function escapeMarkdown(value) {
  return String(value ?? "-")
    .replaceAll("\r", " ")
    .replaceAll("\n", " ")
    .replaceAll("\\", "\\\\")
    .replaceAll("`", "\\`")
    .replaceAll("[", "\\[")
    .replaceAll("]", "\\]")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function markdownLink(label, value) {
  if (!value) return escapeMarkdown(label);
  try {
    const url = new URL(value);
    if (!["http:", "https:"].includes(url.protocol)) return escapeMarkdown(label);
    return `[${escapeMarkdown(label)}](<${url.href.replaceAll(">", "%3E")}>)`;
  } catch {
    return escapeMarkdown(label);
  }
}

function evaluatePolicy(requiredChecks, evidence, target = {}) {
  if (requiredChecks.length === 0) return null;
  const targetedEvidence = evidence.filter(
    (item) =>
      (!target.sha || item.sha === target.sha) &&
      (!target.repository || item.repository === target.repository),
  );
  const results = requiredChecks.map((name) => {
    const matching = targetedEvidence.filter(
      (item) => item.name.trim().toLowerCase() === name.trim().toLowerCase(),
    );
    let outcome = "missing";
    if (matching.some((item) => item.outcome === "failed")) outcome = "failed";
    else if (matching.some((item) => item.outcome === "pending")) outcome = "pending";
    else if (matching.some((item) => item.outcome === "passed")) outcome = "passed";
    else if (matching.some((item) => item.outcome === "skipped")) outcome = "skipped";
    else if (matching.some((item) => item.outcome === "neutral")) outcome = "neutral";
    return { name, outcome };
  });
  let status = "passed";
  if (results.some((item) => item.outcome === "failed")) status = "failed";
  else if (results.some((item) => item.outcome === "pending")) status = "pending";
  else if (results.some((item) => item.outcome !== "passed")) status = "incomplete";
  return {
    status,
    required: results,
    ...(target.sha || target.repository
      ? { target: { sha: target.sha || null, repository: target.repository || null } }
      : {}),
  };
}

function makeMarkdown(receipt) {
  const summary = receipt.summary;
  const lines = [
    COMMENT_MARKER,
    "## ChangeReceipt",
    "",
    `**Status:** ${summary.status}`,
    `**Policy status:** ${summary.policy?.status || "Not configured"}`,
    "",
    `- **Repository:** \`${escapeMarkdown(receipt.source.repository)}\``,
    `- **Commit:** ${markdownLink(receipt.change.commit_sha.slice(0, 12), receipt.source.commit_url)}`,
    `- **Workflow run:** ${markdownLink("View run", receipt.workflow.url)}`,
    `- **Run attempt:** ${receipt.workflow.run_attempt}`,
    `- **Generated:** ${receipt.generated_at}`,
    `- **Coverage complete:** ${receipt.coverage.complete ? "yes" : "no"}`,
    `- **Evidence:** ${Object.entries(summary.counts).map(([key, count]) => `${count} ${key}`).join(", ")}`,
    "",
  ];

  if (receipt.change.pull_request) {
    lines.push(
      `- **Pull request:** #${receipt.change.pull_request.number}`,
      `- **PR head commit:** ${markdownLink(
        receipt.change.pull_request.head_sha?.slice(0, 12) || "unavailable",
        receipt.source.head_commit_url,
      )}`,
      `- **Tested merge commit:** ${markdownLink(
        receipt.change.pull_request.merge_sha?.slice(0, 12) || "unavailable",
        receipt.source.merge_commit_url,
      )}`,
      "",
    );
  }

  lines.push("### Evidence", "");
  if (receipt.evidence.length === 0) {
    lines.push("_No check runs or commit statuses were found._");
  } else {
    for (const item of receipt.evidence) {
      const location = item.commit_role ? `, ${item.commit_role}` : "";
      const detail = markdownLink(item.name, item.url);
      lines.push(
        `- **${item.outcome.toUpperCase()}** - ${detail} (${item.source}${location}; ${escapeMarkdown(item.raw_outcome || "unknown")})`,
      );
    }
  }

  if (summary.policy) {
    lines.push("", "### Required checks", "");
    if (summary.policy.target?.sha) {
      lines.push(
        `Policy target: ${escapeMarkdown(summary.policy.target.repository)} @ \`${escapeMarkdown(summary.policy.target.sha)}\``,
        "",
      );
    }
    for (const item of summary.policy.required) {
      lines.push(`- **${item.outcome.toUpperCase()}** - ${escapeMarkdown(item.name)}`);
    }
  }

  if (receipt.coverage.limitations.length > 0) {
    lines.push("", "### Coverage and limitations", "");
    for (const limitation of receipt.coverage.limitations) lines.push(`- ${escapeMarkdown(limitation)}`);
  }

  if (receipt.attestation) {
    lines.push(
      "",
      `**External attestation:** ${markdownLink("View supplied attestation", receipt.attestation.url)} (not verified by ChangeReceipt)`,
    );
  }

  return `${lines.join("\n")}\n`;
}

function toCheckEvidence(check, sha, commitRole, repository) {
  const runId = check.details_url?.match(/\/actions\/runs\/(\d+)/)?.[1] || null;
  return {
    id: String(check.id),
    source: "check_run",
    repository,
    name: check.name || "Unnamed check",
    sha,
    commit_role: commitRole,
    outcome: normalizeCheckOutcome(check),
    raw_outcome: check.conclusion || check.status || "unknown",
    url: check.html_url || check.details_url || null,
    created_at: check.created_at || check.started_at || null,
    updated_at: check.completed_at || check.started_at || null,
    started_at: check.started_at || null,
    completed_at: check.completed_at || null,
    workflow_run_id: runId,
  };
}

function buildReceipt({
  repo,
  sha,
  runUrl,
  checks,
  serverUrl = "https://github.com",
  generatedAt = new Date(),
}) {
  const evidence = checks.map((check) => ({
    id: String(check.id ?? ""),
    source: "check_run",
    name: check.name || "Unnamed check",
    sha,
    commit_role: "commit",
    outcome: normalizeCheckOutcome(check),
    raw_outcome: check.conclusion || check.status || "unknown",
    url: check.html_url || null,
    created_at: check.started_at || null,
    updated_at: check.completed_at || check.started_at || null,
    workflow_run_id: null,
  }));
  const classification = classifyChecks(checks);
  return makeMarkdown({
    generated_at: generatedAt.toISOString(),
    source: {
      repository: repo,
      commit_url: `${serverUrl.replace(/\/+$/, "")}/${repo}/commit/${sha}`,
    },
    change: { commit_sha: sha, pull_request: null },
    workflow: { url: runUrl, run_attempt: 1 },
    summary: {
      ...summarizeEvidence(evidence),
      status: classification.status,
      policy: null,
    },
    evidence,
    coverage: { complete: true, limitations: [] },
    attestation: null,
  });
}

function toStatusEvidence(status, sha, commitRole, repository) {
  return {
    id: String(status.id),
    source: "commit_status",
    repository,
    name: status.context || "Unnamed status",
    sha,
    commit_role: commitRole,
    outcome: normalizeCommitStatus(status.state),
    raw_outcome: status.state || "unknown",
    url: status.target_url || null,
    created_at: status.created_at || null,
    updated_at: status.updated_at || null,
    workflow_run_id: null,
  };
}

function latestStatuses(statuses) {
  const latest = new Map();
  for (const status of statuses) {
    const current = latest.get(status.context);
    const date = Date.parse(status.updated_at || status.created_at || "") || 0;
    const currentDate = current
      ? Date.parse(current.updated_at || current.created_at || "") || 0
      : -1;
    if (!current || isNewerRecord(status, current, date, currentDate)) {
      latest.set(status.context, status);
    }
  }
  return [...latest.values()];
}

function isNewerRecord(candidate, current, candidateDate, currentDate) {
  try {
    const candidateId = BigInt(candidate.id);
    const currentId = BigInt(current.id);
    if (candidateId !== currentId) return candidateId > currentId;
  } catch {
    return candidateDate > currentDate;
  }
  return candidateDate > currentDate;
}

function latestCheckRuns(checkRuns) {
  const latest = new Map();
  for (const check of checkRuns) {
    const key = `${check.app?.slug || check.app?.id || "unknown"}:${check.name || "Unnamed check"}`;
    const current = latest.get(key);
    const date = Date.parse(check.completed_at || check.started_at || check.created_at || "") || 0;
    const currentDate = current
      ? Date.parse(current.completed_at || current.started_at || current.created_at || "") || 0
      : -1;
    if (!current || isNewerRecord(check, current, date, currentDate)) {
      latest.set(key, check);
    }
  }
  return [...latest.values()];
}

function apiPath(url) {
  return new URL(url).pathname;
}

function isTransientApiError(error) {
  return (
    error instanceof GitHubNetworkError ||
    (error instanceof GitHubApiError && (error.status === 429 || error.status >= 500))
  );
}

function makeGitHubClient({ apiUrl, token, fetchImpl = fetch }) {
  async function request(method, url, body) {
    const pathname = apiPath(url);
    const maxRetries = method === "POST" ? 0 : MAX_RETRIES;
    for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
      try {
        const response = await fetchImpl(url, {
          method,
          headers: {
            Accept: "application/vnd.github+json",
            Authorization: `Bearer ${token}`,
            "X-GitHub-Api-Version": "2022-11-28",
            ...(body ? { "Content-Type": "application/json" } : {}),
          },
          ...(body ? { body: JSON.stringify(body) } : {}),
          signal: controller.signal,
        });
        if (!response.ok) {
          const retryable = response.status === 429 || response.status >= 500;
          if (retryable && attempt < maxRetries) {
            const retryAfter = Number(response.headers.get("retry-after")) * 1000;
            const delay =
              Number.isFinite(retryAfter) && retryAfter > 0
                ? Math.min(retryAfter, 1000)
                : 100 * (attempt + 1);
            await new Promise((resolve) => setTimeout(resolve, delay));
            continue;
          }
          throw new GitHubApiError(response.status, method, pathname);
        }
        return await response.json();
      } catch (error) {
        if (error instanceof GitHubApiError) throw error;
        if (attempt === maxRetries) {
          if (error.name === "AbortError") {
            throw new GitHubNetworkError(method, pathname, "request timed out");
          }
          throw new GitHubNetworkError(method, pathname);
        }
        await new Promise((resolve) => setTimeout(resolve, 100 * (attempt + 1)));
      } finally {
        clearTimeout(timeout);
      }
    }
    throw new Error(`GitHub API ${method} ${pathname} exhausted retries`);
  }

  async function getAllPages(url, key) {
    const results = [];
    for (let page = 1; page <= MAX_PAGES; page += 1) {
      const pageUrl = new URL(url);
      pageUrl.searchParams.set("per_page", String(PAGE_SIZE));
      pageUrl.searchParams.set("page", String(page));
      const data = await request("GET", pageUrl, null);
      const items = key ? data[key] : data;
      if (!Array.isArray(items)) {
        throw new Error(`GitHub API response did not contain an array at ${key || "root"}`);
      }
      results.push(...items);
      if (items.length < PAGE_SIZE) return results;
    }
    throw new Error(`GitHub API pagination exceeded the ${MAX_PAGES}-page safety limit`);
  }

  return {
    getAllPages,
    getJson: (url) => request("GET", url, null),
    postJson: (url, body) => request("POST", url, body),
    patchJson: (url, body) => request("PATCH", url, body),
  };
}

async function run({ env = process.env, fetchImpl = fetch } = {}) {
  const token = getInput(env, "github-token");
  const repo = env.GITHUB_REPOSITORY;
  let event = {};
  if (env.GITHUB_EVENT_PATH) {
    event = JSON.parse(await fs.readFile(env.GITHUB_EVENT_PATH, "utf8"));
  }
  const sha = event.pull_request?.head?.sha || env.GITHUB_SHA;
  const serverUrl = (env.GITHUB_SERVER_URL || "https://github.com").replace(/\/+$/, "");
  const runUrl = `${serverUrl}/${repo}/actions/runs/${env.GITHUB_RUN_ID}`;
  if (!token || !repo || !sha || !env.GITHUB_RUN_ID) {
    throw new Error("github-token, GITHUB_REPOSITORY, GITHUB_SHA, and GITHUB_RUN_ID are required");
  }

  const [owner, name] = repo.split("/");
  if (!owner || !name || repo.split("/").length !== 2) {
    throw new Error(`Invalid GITHUB_REPOSITORY value: ${repo}`);
  }

  const apiUrl = (env.GITHUB_API_URL || "https://api.github.com").replace(/\/+$/, "");
  const client = makeGitHubClient({ apiUrl, token, fetchImpl });
  const repoPath = repo.split("/").map(encodeURIComponent).join("/");
  const limitations = [];
  const headSha = event.pull_request?.head?.sha || null;
  const headRepositoryCandidate = event.pull_request?.head?.repo?.full_name;
  const validHeadRepository =
    !!headRepositoryCandidate && /^[^/]+\/[^/]+$/.test(headRepositoryCandidate);
  const headRepository =
    validHeadRepository ? headRepositoryCandidate : repo;
  if (event.pull_request && headRepositoryCandidate && !validHeadRepository) {
    limitations.push("Pull request head repository name was invalid; using the base repository.");
  }
  const pullRequestMergeRef = `refs/pull/${event.pull_request?.number}/merge`;
  const mergeSha =
    event.pull_request &&
    env.GITHUB_EVENT_NAME === "pull_request" &&
    env.GITHUB_REF === pullRequestMergeRef
      ? env.GITHUB_SHA
      : null;
  const commitTargets = [];
  if (event.pull_request) {
    if (headSha) {
      commitTargets.push({
        sha: headSha,
        role: "pull_request_head",
        repository: headRepository,
      });
    } else {
      limitations.push("Pull request head SHA was unavailable; head evidence was not queried.");
    }
    if (!mergeSha) {
      limitations.push("Pull request merge SHA was unavailable; merge evidence was not queried.");
    } else if (mergeSha !== headSha) {
      commitTargets.push({ sha: mergeSha, role: "pull_request_merge", repository: repo });
    }
  } else {
    commitTargets.push({ sha, role: "commit", repository: repo });
  }

  const workflow = {
    id: null,
    run_id: String(env.GITHUB_RUN_ID),
    run_attempt: Number(env.GITHUB_RUN_ATTEMPT || 1),
    url: runUrl,
  };
  try {
    const runData = await client.getJson(`${apiUrl}/repos/${repoPath}/actions/runs/${env.GITHUB_RUN_ID}`);
    workflow.id = runData.workflow_id ?? null;
    workflow.run_attempt = runData.run_attempt ?? workflow.run_attempt;
  } catch (error) {
    if (!(error instanceof GitHubApiError) || ![403, 404].includes(error.status)) throw error;
    limitations.push(`Workflow metadata unavailable (GitHub API HTTP ${error.status}).`);
  }

  const ownCheckIds = new Set();
  if (env.GITHUB_JOB) {
    try {
      const jobs = await client.getAllPages(
        `${apiUrl}/repos/${repoPath}/actions/runs/${env.GITHUB_RUN_ID}/jobs`,
        "jobs",
      );
      const ownJob = jobs.find((job) => job.name === env.GITHUB_JOB);
      const checkId = ownJob?.check_run_url?.match(/\/check-runs\/(\d+)/)?.[1];
      if (checkId) ownCheckIds.add(checkId);
      else limitations.push("The receipt job's own check run could not be identified by GITHUB_JOB.");
    } catch (error) {
      if (!(error instanceof GitHubApiError) || ![403, 404].includes(error.status)) throw error;
      limitations.push(`Receipt-job exclusion unavailable (GitHub API HTTP ${error.status}).`);
    }
  } else {
    limitations.push("Receipt-job exclusion unavailable because GITHUB_JOB was not set.");
  }

  const evidence = [];
  for (const target of commitTargets) {
    const targetRepoPath = target.repository.split("/").map(encodeURIComponent).join("/");
    let checks;
    try {
      checks = await client.getAllPages(
        `${apiUrl}/repos/${targetRepoPath}/commits/${encodeURIComponent(target.sha)}/check-runs`,
        "check_runs",
      );
    } catch (error) {
      if (
        target.role !== "pull_request_head" ||
        !(error instanceof GitHubApiError) ||
        ![403, 404, 422].includes(error.status)
      ) {
        throw error;
      }
      limitations.push(`PR head check runs unavailable from ${target.repository} (GitHub API HTTP ${error.status}).`);
      checks = [];
    }
    evidence.push(
      ...latestCheckRuns(checks)
        .filter(
          (check) =>
            !ownCheckIds.has(String(check.id)) &&
            !(
              env.GITHUB_JOB &&
              check.name === env.GITHUB_JOB &&
              check.details_url?.includes(`/actions/runs/${env.GITHUB_RUN_ID}`)
            ),
        )
        .map((check) => toCheckEvidence(check, target.sha, target.role, target.repository)),
    );

    let statuses;
    try {
      statuses = await client.getAllPages(
        `${apiUrl}/repos/${targetRepoPath}/commits/${encodeURIComponent(target.sha)}/statuses`,
      );
    } catch (error) {
      if (
        target.role !== "pull_request_head" ||
        !(error instanceof GitHubApiError) ||
        ![403, 404, 422].includes(error.status)
      ) {
        throw error;
      }
      limitations.push(`PR head commit statuses unavailable from ${target.repository} (GitHub API HTTP ${error.status}).`);
      statuses = [];
    }
    evidence.push(
      ...latestStatuses(statuses)
        .filter((status) => status.context !== env.GITHUB_JOB)
        .map((status) =>
          toStatusEvidence(status, target.sha, target.role, target.repository),
        ),
    );
  }
  const requiredChecks = getInput(env, "required-checks")
    .split(",")
    .map((name) => name.trim())
    .filter(Boolean);
  const policyTarget = event.pull_request
    ? mergeSha
      ? { sha: mergeSha, repository: repo }
      : { sha: headSha, repository: headRepository }
    : { sha, repository: repo };
  const policy = evaluatePolicy(requiredChecks, evidence, policyTarget);
  const summary = summarizeEvidence(evidence, {
    complete: limitations.length === 0 && (!policy || policy.status === "passed"),
  });
  if (policy?.status === "failed") summary.status = "Failed";
  else if (policy?.status === "pending") summary.status = "Pending";
  else if (policy?.status === "incomplete") summary.status = "Inconclusive";
  const failOnPolicy = getInput(env, "fail-on-policy").trim().toLowerCase() === "true";
  const attestationUrl = getInput(env, "attestation-url").trim();
  const pr = event.pull_request
    ? {
        number: event.pull_request.number,
        head_sha: headSha,
        merge_sha: mergeSha,
        source_repository: headRepository,
      }
    : null;
  const receiptData = {
    schema_version: 1,
    generated_at: new Date().toISOString(),
    source: {
      repository: repo,
      repository_url: `${serverUrl}/${repo}`,
      commit_url: `${serverUrl}/${event.pull_request ? headRepository : repo}/commit/${sha}`,
      head_repository: event.pull_request ? headRepository : null,
      head_commit_url: headSha ? `${serverUrl}/${headRepository}/commit/${headSha}` : null,
      merge_commit_url: mergeSha ? `${serverUrl}/${repo}/commit/${mergeSha}` : null,
    },
    change: { commit_sha: sha, pull_request: pr },
    workflow,
    summary: { ...summary, policy },
    evidence,
    coverage: {
      complete: limitations.length === 0,
      sources: ["check_runs", "commit_statuses"],
      limitations,
    },
    attestation: attestationUrl ? { url: attestationUrl } : null,
  };
  const receipt = makeMarkdown(receiptData);
  const workspace = env.GITHUB_WORKSPACE || process.cwd();
  const receiptPath = path.join(workspace, "CHANGE-RECEIPT.md");
  const jsonPath = path.join(workspace, "CHANGE-RECEIPT.json");
  await fs.writeFile(receiptPath, receipt, "utf8");
  await fs.writeFile(jsonPath, `${JSON.stringify(receiptData, null, 2)}\n`, "utf8");

  const outputPath = env.GITHUB_OUTPUT;
  if (outputPath) {
    const outputs = {
      "receipt-path": receiptPath,
      "json-path": jsonPath,
      "receipt-status": summary.status.toLowerCase().replaceAll(" ", "-"),
      "policy-status": policy?.status || "not-configured",
    };
    const outputLines = Object.entries(outputs).map(([key, value]) => {
      const delimiter = `ghadelimiter_${crypto.randomUUID()}`;
      return `${key}<<${delimiter}\n${value}\n${delimiter}`;
    });
    await fs.appendFile(outputPath, `${outputLines.join("\n")}\n`, "utf8");
  }

  const commentEnabled = (env.INPUT_COMMENT || "true").trim().toLowerCase() !== "false";
  const pullRequestNumber = event.pull_request?.number;

  if (commentEnabled && pullRequestNumber && env.GITHUB_EVENT_NAME === "pull_request") {
    const commentsUrl = `${apiUrl}/repos/${repoPath}/issues/${pullRequestNumber}/comments`;
    const pullRequestUrl = `${apiUrl}/repos/${repoPath}/pulls/${pullRequestNumber}`;
    const body = `${receipt}\n_Updated automatically by [ChangeReceipt](${runUrl})._`;
    try {
      const currentPullRequest = await client.getJson(pullRequestUrl);
      if (!headSha || currentPullRequest.head?.sha !== headSha) {
        console.warn(
          "ChangeReceipt: PR head changed since this run; keeping the newer receipt comment unchanged.",
        );
      } else {
        const findOwnedReceipt = async () => {
          const comments = await client.getAllPages(commentsUrl);
          return comments.find(
            (comment) =>
              comment.body?.includes(COMMENT_MARKER) &&
              comment.user?.type === "Bot" &&
              comment.user?.login === "github-actions[bot]",
          );
        };
        const updateOwnedReceipt = (comment) =>
          client.patchJson(`${commentsUrl}/${comment.id}`, { body });
        const existing = await findOwnedReceipt();
        if (existing) {
          await updateOwnedReceipt(existing);
        } else {
          try {
            await client.postJson(commentsUrl, { body });
          } catch (error) {
            if (!isTransientApiError(error)) throw error;
            const reconciled = await findOwnedReceipt();
            if (reconciled) {
              await updateOwnedReceipt(reconciled);
            } else {
              try {
                await client.postJson(commentsUrl, { body });
              } catch (retryError) {
                if (!isTransientApiError(retryError)) throw retryError;
                const afterRetry = await findOwnedReceipt();
                if (afterRetry) await updateOwnedReceipt(afterRetry);
                else throw retryError;
              }
            }
          }
        }
      }
    } catch (error) {
      if (!(error instanceof GitHubApiError) || ![403, 404].includes(error.status)) throw error;
      console.warn(
        `ChangeReceipt: PR comment unavailable (GitHub API HTTP ${error.status}); receipt files were still generated.`,
      );
    }
  }

  if (failOnPolicy && policy && policy.status !== "passed") {
    const problems = policy.required
      .filter((item) => item.outcome !== "passed")
      .map((item) => `${item.name}: ${item.outcome}`)
      .join(", ");
    throw new Error(`Required-check policy ${policy.status}: ${problems}`);
  }
}

if (require.main === module) {
  run().catch((error) => {
    console.error(`ChangeReceipt failed: ${error.message}`);
    process.exitCode = 1;
  });
}

module.exports = {
  buildReceipt,
  classifyChecks,
  evaluatePolicy,
  makeMarkdown,
  normalizeCheckOutcome,
  run,
  summarizeEvidence,
};
