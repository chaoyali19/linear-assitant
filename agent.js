function renderIssueTemplate(template, values) {
  return template.replace(/\{\{\s*([^{}]+?)\s*\}\}/g, (_, field) => values[field] ?? "");
}

function templateErrors(templates) {
  if (!templates.title.trim() || !templates.description.trim()) return "请填写标题和描述模板";
  for (const text of Object.values(templates)) {
    for (const [, name] of text.matchAll(/\{\{\s*([^{}]+?)\s*\}\}/g)) {
      if (!TEMPLATE_FIELDS.includes(name)) return `未知变量：${name}`;
    }
  }
  return "";
}

// 诊断类 query 参数值得保留：错误码、traceId 往往是查重最强的关键词。
const DIAGNOSTIC_QUERY_KEYS = /^(code|error|errorcode|error_code|err|errno|msg|message|detail|reason|traceid|trace_id|requestid|request_id|status)$/i;

function evidenceUrl(value) {
  const text = String(value || "");
  try {
    const url = new URL(text);
    if (url.protocol === "https:" || url.protocol === "http:") {
      const kept = [...url.searchParams].filter(([key]) => DIAGNOSTIC_QUERY_KEYS.test(key));
      const query = kept.length ? "?" + kept.map(([key, item]) => `${key}=${item}`).join("&") : "";
      return (url.origin + url.pathname + query).slice(0, 400);
    }
  } catch {
    if (/^\/(?!\/)/.test(text)) {
      const [beforeHash] = text.split("#");
      const [path, query = ""] = beforeHash.split("?");
      const kept = query.split("&").filter(pair => pair && DIAGNOSTIC_QUERY_KEYS.test(pair.split("=")[0]));
      return (kept.length ? `${path}?${kept.join("&")}` : path).slice(0, 400);
    }
  }
  return "";
}

function networkEvidence(items) {
  return (items || []).slice(-10).map(item => ({
    method: String(item.method || "请求").slice(0, 20),
    url: evidenceUrl(item.url).slice(0, 400),
    status: String(item.status || "请求失败").slice(0, 40),
    ...(item.detail ? { detail: String(item.detail).slice(0, 200) } : {}),
    time: String(item.time || "").slice(0, 40)
  }));
}

function issuePoints(value) {
  const items = Array.isArray(value) ? value : cleanText(value, 2000).split(/(?<=[。！？；])(?![”’」』）》）])/);
  const points = items.flatMap(item => cleanText(item, 2000)
    .split(/\r?\n/)
    .map(line => line.replace(/^\s*(?:[-*+•]\s+|\d+(?:[.．](?!\d)|[、)])\s*)/, "").trim())
    .filter(Boolean));
  return points.length ? points : ["待补充"];
}

function issueDraftFromAction(action, templates) {
  const steps = issuePoints(action.steps);
  const actual = issuePoints(action.actual);
  const expected = issuePoints(action.expected);
  const numbering = points => points.map((point, index) => `${index + 1}. ${point}`).join("\n");
  const values = {
    模块: cleanText(action.module, 30) || "未识别模块",
    问题概述: cleanText(action.summary, 120),
    复现步骤: steps.join(" "),
    实际结果: actual.join(" "),
    预期结果: expected.join(" ")
  };
  if (!values.问题概述) throw new Error("AI 没有返回问题概述，请重试");
  return {
    title: renderIssueTemplate(templates.title, values).trim().slice(0, 250),
    description: renderIssueTemplate(templates.description, {
      ...values,
      复现步骤: numbering(steps),
      实际结果: numbering(actual),
      预期结果: numbering(expected)
    }).trim(),
    priority: Number.isInteger(action.priority) && action.priority >= 0 && action.priority <= 4 ? action.priority : 3,
    labels: Array.isArray(action.labels) ? action.labels.filter(label => typeof label === "string") : []
  };
}

function cleanText(value, maxLength) {
  return typeof value === "string" ? value.trim().slice(0, maxLength) : "";
}

function imageDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

function modelCompletionEndpoint(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error("请输入有效的模型 API URL");
  }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.hash) {
    throw new Error("模型 API URL 需使用 HTTP 或 HTTPS，凭证请填写在 API Key 字段");
  }
  const path = url.pathname.replace(/\/+$/, "");
  url.pathname = path.endsWith("/chat/completions") ? path : path + "/chat/completions";
  return url;
}

async function askIssueModel(context, images, systemPrompt) {
  const settings = await getExtensionSettings();
  const textModel = settings.model || (typeof OPENAI_MODEL !== "undefined" ? OPENAI_MODEL : "");
  const defaultUrl = typeof OPENAI_BASE_URL !== "undefined" ? OPENAI_BASE_URL : "";
  const defaultKey = typeof OPENAI_API_KEY !== "undefined" ? OPENAI_API_KEY : "";
  if (!(settings.modelUrl || defaultUrl) || !textModel) throw new Error("请配置模型 API URL 和模型 ID");
  const endpoint = modelCompletionEndpoint(settings.modelUrl || defaultUrl);
  let apiKey = settings.modelKey;
  if (!apiKey && defaultUrl) {
    try {
      if (endpoint.href === modelCompletionEndpoint(defaultUrl).href) apiKey = defaultKey;
    } catch {
      // 自定义地址仍可使用自己的凭证。
    }
  }
  if (!apiKey && !settings.modelUrl) throw new Error("请配置模型 API Key");
  const visionModel = settings.visionModel || (typeof OPENAI_VISION_MODEL !== "undefined" ? OPENAI_VISION_MODEL : "");
  const compatibleModel = endpoint.hostname.endsWith(".aliyuncs.com") && textModel === "deepseek-flash" ? "qwen3-vl-plus" : textModel;
  const model = images.length ? visionModel || compatibleModel : textModel;
  const text = JSON.stringify(context);
  const userContent = images.length ? [
    { type: "text", text },
    ...images.map(url => ({ type: "image_url", image_url: { url } }))
  ] : text;
  const body = {
    model,
    messages: [{ role: "system", content: systemPrompt }, { role: "user", content: userContent }],
    response_format: { type: "json_object" },
    // 推理模型的 reasoning_tokens 也计入 max_tokens，预算太小会先被思考过程吃光，导致 content 为空。
    max_tokens: 8000
  };
  const request = async () => {
    const response = await fetch(endpoint.href, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(apiKey && { Authorization: `Bearer ${apiKey}` }) },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(55000)
    });
    return { response, result: await response.json().catch(() => ({})) };
  };
  let { response, result } = await request();
  if (!response.ok && /response_format|json_object/i.test(result.error?.message || "")) {
    delete body.response_format;
    ({ response, result } = await request());
  }
  if (!response.ok || result.error) {
    const message = result.error?.message || `AI 请求失败（HTTP ${response.status}）`;
    throw new Error(apiKey ? message.replaceAll(apiKey, "***") : message);
  }
  // 推理被截断时 content 通常为空，重试一次并抬高一倍的预算。
  if (result.choices?.[0]?.finish_reason === "length" && !result.choices[0].message?.content) {
    body.max_tokens *= 2;
    ({ response, result } = await request());
    if (!response.ok || result.error) throw new Error(result.error?.message || `AI 请求失败（HTTP ${response.status}）`);
  }
  const content = result.choices?.[0]?.message?.content;
  const output = Array.isArray(content) ? content.map(part => part.text || "").join("") : content;
  try {
    return JSON.parse(output.trim().replace(/^```(?:json)?\s*|\s*```$/gi, ""));
  } catch {
    throw new Error("AI 返回的内容无法读取，请重试");
  }
}

async function runIssueAgent(context, images, searches, onProgress) {
  const matches = () => [...new Map(searches.flatMap(search => search.issues).map(issue => [issue.identifier, issue])).values()];
  const search = async query => {
    onProgress("search", query);
    const issues = await searchLinearIssues(query);
    searches.push({ query, issues });
    onProgress("searched", issues.length);
  };
  const searchSummary = () => searches.map(search => ({
    query: search.query,
    issues: search.issues.map(({ identifier, title, summary, status }) => ({ identifier, title, summary, status }))
  }));
  const ask = prompt => askIssueModel({ ...context, searches: searchSummary() }, images, prompt);

  // 阶段一：草稿已存在时只走编辑流程。
  if (context.currentDraft) {
    const action = await ask(EDIT_PROMPT);
    if (action?.action === "edit" && action.changes && typeof action.changes === "object") return action;
    if (action?.action === "ask" && cleanText(action.message, 500)) return action;
    throw new Error("AI 返回了无法执行的操作，请重试");
  }

  // 阶段二：查重。用户已确认继续起草时跳过。
  if (!(context.continueAfterMatches && searches.length)) {
    let ready = false;
    for (let round = 0; round < 5 && !ready; round++) {
      const action = await ask(TRACE_PROMPT);
      if (action?.action === "search") {
        const query = cleanText(action.query, 160);
        if (!query || searches.length >= 3 || searches.some(search => search.query === query)) {
          throw new Error("AI 未给出新的查重关键词，请补充问题线索后再试");
        }
        await search(query);
        continue;
      }
      if (action?.action === "ask" && cleanText(action.message, 500)) return action;
      if (action?.action === "matches" && !context.continueAfterMatches && Array.isArray(action.identifiers)) {
        const issues = matches().filter(issue => action.identifiers.includes(issue.identifier));
        if (issues.length) return { action: "matches", issues };
        throw new Error("AI 返回的 Issue 编号不在查重结果中，请重试");
      }
      if (action?.action === "ready") {
        ready = true;
        break;
      }
      throw new Error("AI 返回了无法执行的操作，请重试");
    }
    if (!ready) throw new Error("查重未完成，请补充线索或重试");
  }

  // 阶段三：起草。允许再补充一次查重关键词。
  for (let round = 0; round < 3; round++) {
    const action = await ask(DRAFT_PROMPT);
    if (action?.action === "ask" && cleanText(action.message, 500)) return action;
    if (action?.action === "draft") {
      if (!searches.length) {
        const query = [cleanText(action.module, 32), cleanText(action.summary, 100)].filter(Boolean).join(" ");
        if (!query) throw new Error("缺少查重关键词，请补充问题线索");
        await search(query);
        continue;
      }
      return action;
    }
    if (action?.action === "search") {
      const query = cleanText(action.query, 160);
      if (!query || searches.length >= 3 || searches.some(search => search.query === query)) {
        throw new Error("AI 未给出新的查重关键词，请补充问题线索后再试");
      }
      await search(query);
      continue;
    }
    throw new Error("AI 返回了无法执行的操作，请重试");
  }
  throw new Error("本轮起草未完成，请补充线索或重试");
}
