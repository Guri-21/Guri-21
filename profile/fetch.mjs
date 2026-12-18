// Reads public GitHub data for the profile cards and saves it to profile/data/github.json.
// Needs GITHUB_TOKEN. Without one it prints a note and exits cleanly, and the cards use sample data.
import { readFile, writeFile, mkdir } from "node:fs/promises";

const here = new URL(".", import.meta.url);
const config = JSON.parse(await readFile(new URL("config.json", here), "utf8"));
const token = process.env.GITHUB_TOKEN;

if (!token) {
  console.log("fetch: no GITHUB_TOKEN set, so no GitHub data was fetched. The cards will show sample data.");
  process.exit(0);
}

async function gql(query, variables) {
  const res = await fetch("https://api.github.com/graphql", {
    method: "POST",
    headers: { Authorization: `bearer ${token}`, "Content-Type": "application/json", "User-Agent": "profile-cards" },
    body: JSON.stringify({ query, variables }),
  });
  const body = await res.json();
  if (!res.ok || body.errors) throw new Error(`GitHub API: ${JSON.stringify(body.errors ?? body).slice(0, 500)}`);
  return body.data;
}

const login = config.username;

const base = await gql(
  `query($login: String!) {
    user(login: $login) {
      login name createdAt
      followers { totalCount }
      pullRequests { totalCount }
      issues { totalCount }
      repositories(ownerAffiliations: OWNER, isFork: false, first: 100, privacy: PUBLIC) {
        totalCount
        nodes {
          name stargazerCount
          languages(first: 20, orderBy: { field: SIZE, direction: DESC }) { edges { size node { name color } } }
        }
      }
    }
  }`,
  { login },
);
const user = base.user;
if (!user) throw new Error(`No GitHub user called ${login}`);

// The calendar API covers at most one year per call, so walk year by year from account creation.
const days = new Map();
let commits = 0;
const start = new Date(user.createdAt);
const now = new Date();
for (let year = start.getUTCFullYear(); year <= now.getUTCFullYear(); year++) {
  const from = new Date(Date.UTC(year, 0, 1));
  const to = year === now.getUTCFullYear() ? now : new Date(Date.UTC(year, 11, 31, 23, 59, 59));
  const data = await gql(
    `query($login: String!, $from: DateTime!, $to: DateTime!) {
      user(login: $login) {
        contributionsCollection(from: $from, to: $to) {
          totalCommitContributions
          contributionCalendar { weeks { contributionDays { date contributionCount } } }
        }
      }
    }`,
    { login, from: from.toISOString(), to: to.toISOString() },
  );
  const cc = data.user.contributionsCollection;
  commits += cc.totalCommitContributions;
  for (const w of cc.contributionCalendar.weeks) for (const d of w.contributionDays) days.set(d.date, d.contributionCount);
}

// The last year, as GitHub's own graph shows it.
const lastYear = await gql(
  `query($login: String!) {
    user(login: $login) {
      contributionsCollection {
        contributionCalendar { totalContributions weeks { contributionDays { date contributionCount contributionLevel } } }
      }
    }
  }`,
  { login },
);

const languages = {};
for (const repo of user.repositories.nodes) {
  for (const e of repo.languages.edges) {
    languages[e.node.name] ??= { size: 0, color: e.node.color };
    languages[e.node.name].size += e.size;
  }
}

const out = {
  fetchedAt: now.toISOString(),
  login: user.login,
  createdAt: user.createdAt,
  followers: user.followers.totalCount,
  stats: {
    commits,
    pullRequests: user.pullRequests.totalCount,
    issues: user.issues.totalCount,
    stars: user.repositories.nodes.reduce((s, r) => s + r.stargazerCount, 0),
    repos: user.repositories.totalCount,
  },
  languages,
  // Every day since the account was created: { "YYYY-MM-DD": count }.
  days: Object.fromEntries([...days.entries()].sort(([a], [b]) => a.localeCompare(b))),
  calendar: lastYear.user.contributionsCollection.contributionCalendar,
};

await mkdir(new URL("data/", here), { recursive: true });
await writeFile(new URL("data/github.json", here), JSON.stringify(out, null, 2));
console.log(`fetch: saved profile/data/github.json (${Object.keys(out.days).length} days, ${user.repositories.totalCount} repos).`);
