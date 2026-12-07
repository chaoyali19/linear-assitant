const assigneeSelect = document.getElementById("assignee");
const assigneeSearch = document.getElementById("assignee-search");
const assigneeOptions = document.getElementById("assignee-options");
const assigneeEmpty = document.getElementById("assignee-no-results");

let visibleAssignees = [];
let activeAssignee = -1;

function assigneeSearchKey(value) {
  return (value || "").normalize("NFKD").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
}

function matchAssignee(field, term) {
  if (field === term) return 0;
  if (field.startsWith(term)) return 1;
  if (field.includes(term)) return 2;
  const characters = [...term];
  let index = 0;
  for (const character of field) {
    if (character === characters[index]) index++;
    if (index === characters.length) return 3;
  }
  return Infinity;
}

function showAssigneeOptions(query) {
  const terms = query.trim().split(/\s+/).map(assigneeSearchKey).filter(Boolean);
  visibleAssignees = [...assigneeSelect.options].map(option => {
    const fields = [option.textContent, option.dataset.name, option.dataset.email].map(assigneeSearchKey);
    const score = terms.reduce((sum, term) => sum + Math.min(...fields.map(field => matchAssignee(field, term))), 0);
    return { option, score };
  }).filter(item => Number.isFinite(item.score)).sort((a, b) => a.score - b.score).map(item => item.option);

  const items = visibleAssignees.map((option, index) => {
    const row = document.createElement("li");
    row.id = `assignee-match-${index}`;
    row.dataset.index = index;
    row.setAttribute("role", "option");
    row.setAttribute("aria-selected", String(option.selected));
    row.textContent = option.value ? option.dataset.email || "邮箱不可用" : option.textContent;
    return row;
  });
  activeAssignee = -1;
  assigneeSearch.removeAttribute("aria-activedescendant");
  assigneeOptions.replaceChildren(...items);
  assigneeOptions.hidden = !items.length;
  assigneeEmpty.hidden = Boolean(items.length);
  assigneeSearch.setAttribute("aria-expanded", "true");
}

function syncAssigneePicker() {
  assigneeSearch.value = assigneeSelect.selectedOptions[0]?.textContent || "";
  assigneeSearch.setAttribute("aria-expanded", "false");
  assigneeSearch.removeAttribute("aria-activedescendant");
  assigneeOptions.hidden = true;
  assigneeEmpty.hidden = true;
  assigneeOptions.replaceChildren();
  visibleAssignees = [];
  activeAssignee = -1;
}

function selectAssignee(index) {
  const option = visibleAssignees[index];
  if (!option) return;
  assigneeSelect.value = option.value;
  assigneeSelect.dispatchEvent(new Event("input", { bubbles: true }));
  syncAssigneePicker();
  const end = assigneeSearch.value.length;
  assigneeSearch.setSelectionRange(end, end);
}

assigneeSearch.addEventListener("focus", () => {
  showAssigneeOptions("");
  assigneeSearch.select();
});
assigneeSearch.addEventListener("click", () => {
  if (assigneeSearch.getAttribute("aria-expanded") === "false") {
    showAssigneeOptions("");
    assigneeSearch.select();
  }
});
assigneeSearch.addEventListener("input", () => showAssigneeOptions(assigneeSearch.value));
assigneeSearch.addEventListener("blur", syncAssigneePicker);
assigneeOptions.addEventListener("mousedown", event => event.preventDefault());
assigneeOptions.addEventListener("click", event => {
  const row = event.target.closest('[role="option"]');
  if (row) selectAssignee(Number(row.dataset.index));
});
assigneeSearch.addEventListener("keydown", event => {
  if (event.isComposing || event.keyCode === 229) return;
  const isOpen = assigneeSearch.getAttribute("aria-expanded") === "true";
  if (event.key === "Escape" && isOpen) {
    event.preventDefault();
    event.stopPropagation();
    syncAssigneePicker();
  } else if (event.key === "Enter") {
    event.preventDefault();
    if (isOpen) selectAssignee(activeAssignee < 0 ? 0 : activeAssignee);
    else showAssigneeOptions("");
  } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    event.preventDefault();
    if (!isOpen) showAssigneeOptions("");
    if (!visibleAssignees.length) return;
    const previousRow = assigneeOptions.children[activeAssignee];
    if (previousRow) previousRow.removeAttribute("data-active");
    const direction = event.key === "ArrowDown" ? 1 : -1;
    const start = activeAssignee < 0 && direction < 0 ? 0 : activeAssignee;
    activeAssignee = (start + direction + visibleAssignees.length) % visibleAssignees.length;
    const row = assigneeOptions.children[activeAssignee];
    row.setAttribute("data-active", "");
    assigneeSearch.setAttribute("aria-activedescendant", row.id);
    row.scrollIntoView({ block: "nearest" });
  }
});
syncAssigneePicker();
