async function linearRequest(query, variables) {
  if (typeof LINEAR_API_KEY === "undefined" || !LINEAR_API_KEY || typeof TEAM_ID === "undefined" || !TEAM_ID) {
    throw new Error("请在 config.js 配置 Linear API Key 和团队 ID");
  }
  const response = await fetch("https://api.linear.app/graphql", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: LINEAR_API_KEY },
    body: JSON.stringify({ query, variables }),
    signal: AbortSignal.timeout(20000)
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok || result.errors?.length || !result.data) {
    throw new Error(result.errors?.[0]?.message || `Linear 请求失败（HTTP ${response.status}）`);
  }
  return result.data;
}

async function loadLinearFields() {
  const { team } = await linearRequest(`
    query IssueFields($teamId: String!) {
      team(id: $teamId) {
        members(first: 100) {
          nodes { id name displayName email }
          pageInfo { hasNextPage endCursor }
        }
        states { nodes { id name position } }
        labels { nodes { id name color } }
      }
    }
  `, { teamId: TEAM_ID });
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
    `, { teamId: TEAM_ID, cursor: page.endCursor });
    assignees.push(...members.nodes);
    page = members.pageInfo;
  }
  return {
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
  const { issueCreate } = await linearRequest(`
    mutation CreateIssue($input: IssueCreateInput!) {
      issueCreate(input: $input) { success issue { id identifier url } }
    }
  `, { input: { teamId: TEAM_ID, ...input } });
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
