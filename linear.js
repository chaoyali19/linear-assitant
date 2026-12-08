// 设置页保存的 Linear 配置优先，未填写的项回落到 config.js 里的内置值
// Bug 统一用团队里约定的 bug 标签，不单独配置
const LINEAR_BUG_LABEL = "bug";

function builtinLinearKey() {
  return typeof LINEAR_API_KEY === "undefined" ? "" : LINEAR_API_KEY;
}

function builtinLinearTeam() {
  return typeof TEAM_ID === "undefined" ? "" : TEAM_ID;
}

async function linearConfig() {
  const settings = await getExtensionSettings();
  const linear = settings?.linear || {};
  const apiKey = linear.apiKey || builtinLinearKey();
  const teamId = linear.teamId || builtinLinearTeam();
  if (!apiKey) throw new Error("请在设置中填写 Linear API Key");
  if (!teamId) throw new Error("请在设置中选择 Linear 团队");
  return { apiKey, teamId, teamName: linear.teamName || "" };
}

async function linearGraphQL(apiKey, query, variables) {
  if (!apiKey) throw new Error("请在设置中填写 Linear API Key");
  const response = await fetch("https://api.linear.app/graphql", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: apiKey },
    body: JSON.stringify({ query, variables }),
    signal: AbortSignal.timeout(20000)
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok || result.errors?.length || !result.data) {
    const message = result.errors?.[0]?.message || `Linear 请求失败（HTTP ${response.status}）`;
    throw new Error(response.status === 401 ? "Linear API Key 无效或已失效" : message);
  }
  return result.data;
}

async function linearRequest(query, variables) {
  const { apiKey } = await linearConfig();
  return linearGraphQL(apiKey, query, variables);
}

// 设置页用：列出 API Key 可访问的团队
async function fetchLinearTeams(apiKey) {
  const { teams } = await linearGraphQL(apiKey, `
    query AssistantTeams {
      teams(first: 100) { nodes { id name key } }
    }
  `);
  return teams.nodes
    .map(team => ({ id: team.id, name: team.name, key: team.key }))
    .sort((a, b) => a.name.localeCompare(b.name, "zh-Hans-CN"));
}

// 设置页用：校验 Key + 团队是否可用，并返回团队名
async function fetchLinearTeamName(apiKey, teamId) {
  const { team } = await linearGraphQL(apiKey, `
    query AssistantTeam($teamId: String!) {
      team(id: $teamId) { id name }
    }
  `, { teamId });
  if (!team) throw new Error("找不到该团队，请检查 API Key 的权限");
  return team.name;
}

async function loadLinearFields() {
  const { teamId } = await linearConfig();
  const { team } = await linearRequest(`
    query IssueFields($teamId: String!) {
      team(id: $teamId) {
        name
        members(first: 100) {
          nodes { id name displayName email }
          pageInfo { hasNextPage endCursor }
        }
        states { nodes { id name position type } }
        labels { nodes { id name color } }
      }
    }
  `, { teamId });
  if (!team) throw new Error("找不到配置的 Linear 团队");
  const assignees = [...team.members.nodes];
  let page = team.members.pageInfo;
  while (page?.hasNextPage) {
    const { team: { members } } = await linearRequest(`
      query MoreTeamMembers($teamId: String!, $cursor: String!) {
        team(id: $teamId) {
          members(first: 100, after: $cursor) {
            nodes { id name displayName email }
            pageInfo { hasNextPage endCursor }
          }
        }
      }
    `, { teamId, cursor: page.endCursor });
    assignees.push(...members.nodes);
    page = members.pageInfo;
  }
  return {
    teamName: team.name,
    assignees,
    states: team.states.nodes.sort((a, b) => a.position - b.position),
    labels: team.labels.nodes
  };
}

async function searchLinearIssues(term) {
  const { searchIssues } = await linearRequest(`
    query SimilarIssues($term: String!) {
      searchIssues(term: $term, first: 8) {
        nodes { identifier title description url state { name } }
      }
    }
  `, { term });
  return searchIssues.nodes.map(issue => ({
    identifier: issue.identifier,
    title: issue.title,
    summary: issue.description?.slice(0, 380),
    status: issue.state?.name,
    url: issue.url
  }));
}

async function listLinearBugs(filter, { includeArchived = false, includeDescription = false } = {}) {
  const { teamId } = await linearConfig();
  const bugs = new Map();
  const cursors = new Set();
  let after = null;
  // 团队按设置里的 ID，Bug 标签用团队约定的 bug 标签
  const teamFilter = {
    team: { id: { eq: teamId } },
    labels: { name: { eqIgnoreCase: LINEAR_BUG_LABEL } },
    ...filter
  };
  do {
    const { issues } = await linearRequest(`
      query WeeklyBugIssues($filter: IssueFilter!, $after: String, $includeArchived: Boolean!, $includeDescription: Boolean!) {
        issues(filter: $filter, first: 100, after: $after, includeArchived: $includeArchived) {
          nodes {
            id identifier title url priority createdAt
            description @include(if: $includeDescription)
            state { name }
            assignee { name displayName }
          }
          pageInfo { hasNextPage endCursor }
        }
      }
    `, {
      after, includeArchived, includeDescription,
      filter: teamFilter
    });
    for (const issue of issues.nodes) bugs.set(issue.id, issue);
    if (!issues.pageInfo.hasNextPage) break;
    after = issues.pageInfo.endCursor;
    if (!after || cursors.has(after)) throw new Error("Linear 未返回有效的下一页游标");
    cursors.add(after);
  } while (true);
  return [...bugs.values()];
}

async function readLinearBugDetail(id) {
  const { issue } = await linearRequest(`
    query WeeklyBugDetail($id: String!) {
      issue(id: $id) {
        id identifier title description url priority createdAt
        state { name }
        assignee { name displayName }
        attachments(first: 50) { nodes { id title url } }
      }
    }
  `, { id });
  return issue;
}

async function uploadIssueFile(blob, filename) {
  const { fileUpload } = await linearRequest(`
    mutation UploadFile($size: Int!, $contentType: String!, $filename: String!) {
      fileUpload(size: $size, contentType: $contentType, filename: $filename) {
        success
        uploadFile { uploadUrl assetUrl headers { key value } }
      }
    }
  `, { size: blob.size, contentType: blob.type, filename });
  const file = fileUpload?.uploadFile;
  if (!fileUpload?.success || !file) throw new Error(`无法申请上传 ${filename}`);
  const headers = new Headers({ "Content-Type": blob.type, "Cache-Control": "public, max-age=31536000" });
  for (const { key, value } of file.headers) headers.set(key, value);
  const response = await fetch(file.uploadUrl, {
    method: "PUT",
    headers,
    body: blob,
    signal: AbortSignal.timeout(45000)
  });
  if (!response.ok) throw new Error(`上传 ${filename} 失败（HTTP ${response.status}）`);
  return file.assetUrl;
}

async function createLinearIssue(input) {
  const { teamId } = await linearConfig();
  const { issueCreate } = await linearRequest(`
    mutation CreateIssue($input: IssueCreateInput!) {
      issueCreate(input: $input) { success issue { id identifier url } }
    }
  `, { input: { teamId, ...input } });
  if (!issueCreate?.success || !issueCreate.issue) throw new Error("Linear 未确认 Issue 创建成功");
  return issueCreate.issue;
}

async function attachLinearFile(issueId, { title, url }) {
  const { attachmentCreate } = await linearRequest(`
    mutation AttachFile($input: AttachmentCreateInput!) {
      attachmentCreate(input: $input) { success }
    }
  `, { input: { issueId, title, url } });
  if (!attachmentCreate?.success) throw new Error(`Linear 未确认附件「${title}」`);
}

async function findSubmittedIssue(id) {
  const { issues } = await linearRequest(`
    query SubmittedIssue($id: ID!) {
      issues(filter: { id: { eq: $id } }, first: 1) { nodes { id identifier url } }
    }
  `, { id });
  return issues.nodes[0];
}
