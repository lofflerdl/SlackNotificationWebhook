// Posts to Slack when items on a GitHub Project move into a given Status.
//
// Each run fetches every item on the project, finds the ones whose Status is
// TARGET_STATUS, and compares that set with the one saved in STATE_FILE by the
// previous run. Items that are new to the set are posted to Slack; then the
// file is rewritten. An item that leaves the status and later comes back is
// posted again.
//
// The very first run (no state file yet) only records the current set and
// posts nothing, so existing "Ready for UAT" items don't flood the channel.

import { readFile, writeFile } from "node:fs/promises";

const ORG = process.env.PROJECT_ORG || "Oggvo";
const PROJECT_NUMBER = Number(process.env.PROJECT_NUMBER || 2);
const STATUS_FIELD = process.env.STATUS_FIELD || "Status";
const TARGET_STATUS = process.env.TARGET_STATUS || "Ready for UAT";
const STATE_FILE = process.env.STATE_FILE || ".uat-state.json";
const DRY_RUN = process.env.DRY_RUN === "true";

const GH_TOKEN = process.env.GH_PROJECT_TOKEN;
const SLACK_WEBHOOK_URL = process.env.SLACK_WEBHOOK_URL;

const QUERY = `
query($org: String!, $number: Int!, $field: String!, $cursor: String) {
  organization(login: $org) {
    projectV2(number: $number) {
      title
      items(first: 100, after: $cursor) {
        pageInfo { hasNextPage endCursor }
        nodes {
          id
          isArchived
          fieldValueByName(name: $field) {
            ... on ProjectV2ItemFieldSingleSelectValue { name }
          }
          content {
            __typename
            ... on Issue {
              title url number
              repository { nameWithOwner }
              assignees(first: 5) { nodes { login } }
            }
            ... on PullRequest {
              title url number
              repository { nameWithOwner }
              assignees(first: 5) { nodes { login } }
            }
            ... on DraftIssue { title }
          }
        }
      }
    }
  }
}`;

async function graphql(variables) {
  const res = await fetch("https://api.github.com/graphql", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${GH_TOKEN}`,
      "Content-Type": "application/json",
      "User-Agent": "uat-slack-notify",
    },
    body: JSON.stringify({ query: QUERY, variables }),
  });
  if (!res.ok) throw new Error(`GitHub API ${res.status}: ${await res.text()}`);
  const json = await res.json();
  if (json.errors?.length) {
    throw new Error(`GitHub GraphQL errors: ${JSON.stringify(json.errors)}`);
  }
  return json.data;
}

async function fetchItemsInStatus() {
  const items = [];
  let cursor = null;
  let projectTitle = null;
  do {
    const data = await graphql({
      org: ORG,
      number: PROJECT_NUMBER,
      field: STATUS_FIELD,
      cursor,
    });
    const project = data.organization?.projectV2;
    if (!project) {
      // Never treat "can't see the project" as "nothing is in UAT".
      throw new Error(
        `Project ${ORG}#${PROJECT_NUMBER} not found or the token cannot read it.`,
      );
    }
    projectTitle = project.title;
    for (const node of project.items.nodes) {
      if (node.isArchived) continue;
      if (node.fieldValueByName?.name !== TARGET_STATUS) continue;
      items.push(node);
    }
    cursor = project.items.pageInfo.hasNextPage
      ? project.items.pageInfo.endCursor
      : null;
  } while (cursor);
  return { projectTitle, items };
}

async function readState() {
  try {
    const raw = await readFile(STATE_FILE, "utf8");
    return new Set(JSON.parse(raw).items);
  } catch (err) {
    if (err.code === "ENOENT") return null;
    throw err;
  }
}

async function writeState(ids) {
  const body = { items: [...ids].sort() };
  await writeFile(STATE_FILE, JSON.stringify(body, null, 2) + "\n");
}

// Slack mrkdwn needs &, < and > escaped in user text.
const esc = (s) =>
  String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function describe(item) {
  const c = item.content;
  if (!c) return "• (an item the token cannot read)";
  if (c.__typename === "DraftIssue") return `• Draft: ${esc(c.title)}`;
  const ref = `${c.repository.nameWithOwner}#${c.number}`;
  const who = c.assignees?.nodes?.map((a) => a.login).join(", ");
  return `• <${c.url}|${esc(ref)} ${esc(c.title)}>${who ? ` (${esc(who)})` : ""}`;
}

function buildMessage(projectTitle, newItems) {
  const n = newItems.length;
  const header =
    `:test_tube: *${n} item${n === 1 ? "" : "s"} moved to ${esc(TARGET_STATUS)}*` +
    ` on ${esc(projectTitle)}`;
  return [header, ...newItems.map(describe)].join("\n");
}

async function postToSlack(text) {
  const res = await fetch(SLACK_WEBHOOK_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text }),
  });
  if (!res.ok) throw new Error(`Slack ${res.status}: ${await res.text()}`);
}

async function main() {
  if (!GH_TOKEN) throw new Error("GH_PROJECT_TOKEN is not set.");
  if (!SLACK_WEBHOOK_URL && !DRY_RUN) throw new Error("SLACK_WEBHOOK_URL is not set.");

  const { projectTitle, items } = await fetchItemsInStatus();
  const currentIds = new Set(items.map((i) => i.id));
  const previousIds = await readState();

  if (previousIds === null) {
    await writeState(currentIds);
    console.log(
      `First run: recorded ${currentIds.size} item(s) already in "${TARGET_STATUS}". No message sent.`,
    );
    return;
  }

  const newItems = items.filter((i) => !previousIds.has(i.id));
  console.log(
    `${currentIds.size} item(s) in "${TARGET_STATUS}", ${newItems.length} new since last check.`,
  );

  if (newItems.length > 0) {
    const text = buildMessage(projectTitle, newItems);
    if (DRY_RUN) {
      console.log("DRY_RUN: would post:\n" + text);
    } else {
      await postToSlack(text);
    }
  }

  // Only save after Slack accepted the message, so a failed post is retried
  // on the next run instead of being lost.
  await writeState(currentIds);
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
