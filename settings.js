const DEFAULT_WEEKLY_OPEN_STATUSES = ["Todo", "In Progress"];
const LINEAR_PRIORITY_OPTIONS = [[1, "Urgent"], [2, "High"], [3, "Medium"], [4, "Low"], [0, "No priority"]];
const settingsDialog = el("settings-dialog");
const settingsForm = el("settings-form");
const settingsStorageKey = "assistantSettings";

function defaultAssistantSettings() {
  return {
    model: "",
    visionModel: "",
    modelUrl: "",
    modelKey: "",
    linear: {
      apiKey: "",
      teamId: "",
      teamName: ""
    },
    openBugFilters: {
      statuses: [...DEFAULT_WEEKLY_OPEN_STATUSES],
      priorities: LINEAR_PRIORITY_OPTIONS.map(([value]) => value),
      keyword: ""
    }
  };
}

function normalizeAssistantSettings(saved) {
  const defaults = defaultAssistantSettings();
  const filters = saved?.openBugFilters;
  const statuses = Array.isArray(filters?.statuses) ? filters.statuses.map(value => cleanText(value, 120)).filter(Boolean) : [];
  const validPriorities = defaults.openBugFilters.priorities;
  const priorities = Array.isArray(filters?.priorities) ? filters.priorities.filter(value => validPriorities.includes(value)) : [];
  const linear = saved?.linear;
  return {
    model: cleanText(saved?.model, 200),
    visionModel: cleanText(saved?.visionModel, 200),
    modelUrl: cleanText(saved?.modelUrl, 2048),
    modelKey: cleanText(saved?.modelKey, 2048),
    linear: {
      apiKey: cleanText(linear?.apiKey, 200),
      teamId: cleanText(linear?.teamId, 100),
      teamName: cleanText(linear?.teamName, 120)
    },
    openBugFilters: {
      statuses: statuses.length ? [...new Map(statuses.map(name => [name.toLowerCase(), name])).values()] : defaults.openBugFilters.statuses,
      priorities: priorities.length ? validPriorities.filter(value => priorities.includes(value)) : validPriorities,
      keyword: cleanText(filters?.keyword, 200)
    }
  };
}

let assistantSettings = defaultAssistantSettings();
let settingsLoadError = "";
const assistantSettingsReady = chrome.storage.local.get(settingsStorageKey).then(result => {
  assistantSettings = normalizeAssistantSettings(result[settingsStorageKey]);
}).catch(() => {
  settingsLoadError = "未能读取已保存的设置，当前使用默认值。";
});
async function getExtensionSettings() {
  await assistantSettingsReady;
  return assistantSettings;
}

// 团队成员 / 状态 / 标签跟随 Linear 设置加载，切换团队后需要重新拉取
let settingsTeam;
let linearFieldsReady = (async () => {
  await assistantSettingsReady;
  const fields = await loadLinearFields();
  settingsTeam = fields;
  renderFields(fields);
  return fields;
})();
linearFieldsReady.catch(error => {
  const note = document.createElement("small");
  note.textContent = "未能加载 Linear 字段：" + errorMessage(error);
  draftForm.querySelector("header").after(note);
});

async function reloadLinearFields() {
  // 先清空旧团队的选项，避免切换团队后成员和状态串台
  assigneeSelect.replaceChildren();
  el("state").replaceChildren();
  el("labels").replaceChildren();
  aiLabels = undefined;
  syncAssigneePicker();
  const fields = await loadLinearFields();
  settingsTeam = fields;
  renderFields(fields);
  if (settingsDialog.open) renderSettingsFilters(readSettingsFilters());
  return fields;
}

// 设置页里缓存的团队列表，用于下拉选择
let linearTeams = [];
let settingsOpenSequence = 0;

function settingsError(message) {
  el("settings-error").textContent = message;
  el("settings-error").hidden = !message;
}

function settingsChecks(id, options, selected) {
  const rows = options.map(([value, name]) => {
    const label = document.createElement("label");
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.value = value;
    checkbox.checked = selected.includes(value);
    label.append(checkbox, document.createTextNode(name));
    return label;
  });
  el(id).replaceChildren(...rows);
}

function renderSettingsFilters(filters) {
  const states = settingsTeam?.states.filter(state => !["completed", "canceled"].includes(state.type)) || [];
  const choices = new Map(DEFAULT_WEEKLY_OPEN_STATUSES.map(name => [name.toLowerCase(), name]));
  for (const state of states) choices.set(state.name.toLowerCase(), state.name);
  for (const name of filters.statuses) {
    if (!choices.has(name.toLowerCase())) choices.set(name.toLowerCase(), name);
  }
  settingsChecks("settings-statuses", [...choices.values()].map(name => [name, name]),
    filters.statuses.map(name => choices.get(name.toLowerCase())));

  settingsChecks("settings-priorities", LINEAR_PRIORITY_OPTIONS, filters.priorities);
  el("settings-bug-keyword").value = filters.keyword;
}

function readSettingsFilters() {
  const checked = id => [...el(id).querySelectorAll("input:checked")].map(input => input.value);
  return {
    statuses: checked("settings-statuses"),
    priorities: checked("settings-priorities").map(Number),
    keyword: el("settings-bug-keyword").value
  };
}

function renderSettingsTeams(teamId, teamName) {
  const select = el("settings-linear-team");
  const choices = new Map();
  const add = (id, name) => {
    const key = cleanText(id, 100);
    if (key && !choices.has(key)) choices.set(key, cleanText(name, 120) || key);
  };
  // 已拉取的团队优先，已保存但不在列表里的团队再补进去
  for (const team of linearTeams) add(team.id, team.name);
  add(teamId, teamName);
  const entries = [...choices.entries()];
  const rows = entries.map(([id, name]) => new Option(name, id));
  const wanted = cleanText(teamId, 100);
  // 没有指定团队时留一个空选项，避免「恢复默认」后被静默改成列表里的第一个团队
  if (!wanted) rows.unshift(new Option(entries.length ? "使用内置默认团队" : "点击「读取团队」加载", ""));
  select.replaceChildren(...rows);
  if (wanted && choices.has(wanted)) select.value = wanted;
}

function renderSettings(values) {
  el("settings-model").value = values.model;
  el("settings-vision-model").value = values.visionModel;
  el("settings-model-url").value = values.modelUrl;
  el("settings-model-key").value = values.modelKey;
  el("settings-linear-key").value = values.linear.apiKey;
  renderSettingsTeams(values.linear.teamId, values.linear.teamName);
  renderSettingsFilters(values.openBugFilters);
}

// 拉取团队列表：先用输入框里的 Key，没有则用内置的
async function loadSettingsTeams({ silent = false } = {}) {
  const apiKey = cleanText(el("settings-linear-key").value, 200) || builtinLinearKey();
  if (!apiKey) {
    if (!silent) settingsError("请先填写 Linear API Key。");
    return;
  }
  const button = el("load-linear-teams");
  if (!silent) {
    button.disabled = true;
    button.textContent = "读取中…";
  }
  try {
    const teams = await fetchLinearTeams(apiKey);
    linearTeams = teams;
    renderSettingsTeams(el("settings-linear-team").value || assistantSettings.linear.teamId, assistantSettings.linear.teamName);
    if (!silent) settingsError(teams.length ? "" : "该 API Key 下没有可访问的团队。");
  } catch (error) {
    if (!silent) settingsError("读取团队失败：" + errorMessage(error));
  } finally {
    if (!silent) {
      button.disabled = false;
      button.textContent = "读取团队";
    }
  }
}

el("settings-model").placeholder = typeof OPENAI_MODEL !== "undefined" ? OPENAI_MODEL : "输入模型 ID";
el("settings-vision-model").placeholder = typeof OPENAI_VISION_MODEL !== "undefined" && OPENAI_VISION_MODEL || "使用当前模型或兼容配置";
el("settings-linear-key").placeholder = builtinLinearKey() ? "已内置默认 Key，留空则使用它" : "lin_api_...";

el("open-settings").addEventListener("click", async () => {
  if (settingsDialog.open) return;
  await assistantSettingsReady;
  if (settingsDialog.open) return;
  const sequence = ++settingsOpenSequence;
  renderSettings(assistantSettings);
  settingsError(settingsLoadError);
  settingsDialog.showModal();
  // 团队列表还没缓存就静默拉一次，失败不打断设置流程
  if (!linearTeams.length) void loadSettingsTeams({ silent: true });
  if (!settingsTeam) {
    await linearFieldsReady.catch(() => {});
    if (settingsDialog.open && sequence === settingsOpenSequence && settingsTeam) renderSettingsFilters(readSettingsFilters());
  }
});

el("load-linear-teams").addEventListener("click", () => void loadSettingsTeams());
el("cancel-settings").addEventListener("click", () => settingsDialog.close());
el("reset-settings").addEventListener("click", () => {
  renderSettings(defaultAssistantSettings());
  settingsError("");
});

settingsForm.addEventListener("submit", async event => {
  event.preventDefault();
  const saveButton = el("save-settings");
  if (saveButton.disabled) return;
  const openBugFilters = readSettingsFilters();
  if (!openBugFilters.statuses.length || !openBugFilters.priorities.length) {
    settingsError("请至少选择一个状态和一个优先级。");
    return;
  }
  const teamSelect = el("settings-linear-team");
  const linear = {
    apiKey: cleanText(el("settings-linear-key").value, 200),
    teamId: cleanText(teamSelect.value, 100),
    teamName: cleanText(teamSelect.selectedOptions[0]?.textContent, 120)
  };
  if (!(linear.apiKey || builtinLinearKey())) {
    settingsError("请填写 Linear API Key。");
    return;
  }
  // 用了自定义 Key 就必须明确指定团队，否则会落到内置团队上
  if (linear.apiKey && !linear.teamId) {
    settingsError("请选择 Linear 团队，可点击「读取团队」加载列表。");
    return;
  }
  const newSettings = normalizeAssistantSettings({
    model: el("settings-model").value, visionModel: el("settings-vision-model").value,
    modelUrl: el("settings-model-url").value, modelKey: el("settings-model-key").value,
    linear, openBugFilters
  });
  if (newSettings.modelUrl) {
    try {
      modelCompletionEndpoint(newSettings.modelUrl);
    } catch (error) {
      settingsError(errorMessage(error));
      return;
    }
  }
  const linearChanged = newSettings.linear.apiKey !== assistantSettings.linear.apiKey
    || newSettings.linear.teamId !== assistantSettings.linear.teamId;
  saveButton.disabled = true;
  try {
    // 保存前校验 Key 与团队是否可用，顺便补全团队名称
    if (linearChanged && newSettings.linear.teamId) {
      const apiKey = newSettings.linear.apiKey || builtinLinearKey();
      newSettings.linear.teamName = await fetchLinearTeamName(apiKey, newSettings.linear.teamId);
      renderSettingsTeams(newSettings.linear.teamId, newSettings.linear.teamName);
    }
    await chrome.storage.local.set({ [settingsStorageKey]: newSettings });
    assistantSettings = newSettings;
    settingsLoadError = "";
    settingsDialog.close();
    document.dispatchEvent(new Event("assistant-settings-changed"));
    if (linearChanged) {
      reloadLinearFields().catch(error => showNotice("Linear 配置已保存，但重新加载团队信息失败：" + errorMessage(error)));
    }
  } catch (error) {
    settingsError("保存失败：" + errorMessage(error));
  } finally {
    saveButton.disabled = false;
  }
});
