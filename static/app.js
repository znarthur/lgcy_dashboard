const DEFAULT_KANBAN_COLUMNS = [
  { name: "TODO", done: false },
  { name: "IN PROGRESS", done: false },
  { name: "REPORTING", done: false },
  { name: "DONE", done: true },
];

const DISPLAY_TIMEZONE = "Etc/GMT+6";

const state = {
  data: {
    projects: [],
    task_types: [],
    settings: { ical_urls: [], kanban_columns: DEFAULT_KANBAN_COLUMNS },
    calendar_events: [],
    calendar_feed_error: "",
  },
  route: "calendar",
  calendarView: "fortnight",
  calendarMonthOffset: 0,
  timelineMonthOffset: 0,
  user: null,
  editingTaskId: null,
  editingProjectId: null,
  activityTaskId: null,
  kanbanDragTaskId: null,
};

const els = {
  pages: {
    calendar: document.querySelector("#calendarPage"),
    timeline: document.querySelector("#timelinePage"),
    kanban: document.querySelector("#kanbanPage"),
    projects: document.querySelector("#projectsPage"),
  },
  navLinks: Array.from(document.querySelectorAll(".navbar a")),
  taskDialog: document.querySelector("#taskDialog"),
  taskForm: document.querySelector("#taskForm"),
  taskActivityDialog: document.querySelector("#taskActivityDialog"),
  taskActivityForm: document.querySelector("#taskActivityForm"),
  taskActivityTitle: document.querySelector("#taskActivityTitle"),
  taskActivityProject: document.querySelector("#taskActivityProject"),
  taskActivityMeta: document.querySelector("#taskActivityMeta"),
  taskActivityFields: document.querySelector("#taskActivityFields"),
  taskActivityComments: document.querySelector("#taskActivityComments"),
  commentImageViewerDialog: document.querySelector("#commentImageViewerDialog"),
  commentImageViewerImage: document.querySelector("#commentImageViewerImage"),
  commentImageViewerCaption: document.querySelector("#commentImageViewerCaption"),
  activityCommentBody: document.querySelector("#activityCommentBody"),
  activityCommentImage: document.querySelector("#activityCommentImage"),
  activityCommentImageFilename: document.querySelector("#activityCommentImageFilename"),
  activityCommentImageName: document.querySelector("#activityCommentImageName"),
  activityCommentImageData: document.querySelector("#activityCommentImageData"),
  activityCommentPreview: document.querySelector("#activityCommentPreview"),
  clearActivityCommentImage: document.querySelector("#clearActivityCommentImage"),
  postActivityCommentButton: document.querySelector("#postActivityCommentButton"),
  projectDialog: document.querySelector("#projectDialog"),
  projectForm: document.querySelector("#projectForm"),
  settingsDialog: document.querySelector("#settingsDialog"),
  settingsForm: document.querySelector("#settingsForm"),
  settingsFeedStatus: document.querySelector("#settingsFeedStatus"),
  icalFeedsList: document.querySelector("#icalFeedsList"),
  kanbanColumnsList: document.querySelector("#kanbanColumnsList"),
  taskCommentsList: document.querySelector("#taskCommentsList"),
  projectDocumentsList: document.querySelector("#projectDocumentsList"),
  commentTemplate: document.querySelector("#commentTemplate"),
  documentTemplate: document.querySelector("#documentTemplate"),
  kanbanColumnTemplate: document.querySelector("#kanbanColumnTemplate"),
  icalFeedTemplate: document.querySelector("#icalFeedTemplate"),
  deleteTaskButton: document.querySelector("#deleteTaskButton"),
  deleteProjectButton: document.querySelector("#deleteProjectButton"),
  currentUser: document.querySelector("#currentUser"),
  logoutLink: document.querySelector("#logoutLink"),
  settingsButton: document.querySelector("#settingsButton"),
  addKanbanColumnButton: document.querySelector("#addKanbanColumnButton"),
  addIcalFeedButton: document.querySelector("#addIcalFeedButton"),
};

const MOBILE_CALENDAR_BREAKPOINT = 760;

async function api(url, options = {}) {
  const response = await fetch(url, {
    headers: { "Content-Type": "application/json" },
    ...options,
  });

  const text = await response.text();
  let payload = null;
  try {
    payload = text ? JSON.parse(text) : null;
  } catch {
    payload = null;
  }

  if (!response.ok) {
    throw new Error(payload?.error || text || "Request failed");
  }
  return payload;
}

function showToast(message) {
  document.querySelectorAll(".floating-message").forEach((node) => node.remove());
  document.body.insertAdjacentHTML(
    "beforeend",
    `<div class="floating-message empty-state">${escapeHtml(message)}</div>`
  );
  window.setTimeout(() => {
    document.querySelectorAll(".floating-message").forEach((node) => node.remove());
  }, 5000);
}

function getDefaultData() {
  return {
    projects: [],
    task_types: [],
    settings: { ical_urls: [], kanban_columns: DEFAULT_KANBAN_COLUMNS.map((column) => ({ ...column })) },
    calendar_events: [],
    calendar_feed_error: "",
  };
}

function normalizeDashboardData(dashboard) {
  const defaults = getDefaultData();
  const settings = dashboard?.settings || defaults.settings;
  const kanbanColumns = Array.isArray(settings.kanban_columns) && settings.kanban_columns.length
    ? settings.kanban_columns.map((column) => ({ name: column.name, done: Boolean(column.done) }))
    : defaults.settings.kanban_columns;

  return {
    ...defaults,
    ...dashboard,
    settings: {
      ical_urls: Array.isArray(settings.ical_urls)
        ? settings.ical_urls.filter(Boolean)
        : settings.ical_url
          ? [settings.ical_url]
          : [],
      kanban_columns: kanbanColumns,
    },
    calendar_events: Array.isArray(dashboard?.calendar_events) ? dashboard.calendar_events : [],
    calendar_feed_error: dashboard?.calendar_feed_error || "",
  };
}

async function loadDashboard() {
  const activeTaskId = els.taskActivityDialog?.open ? state.activityTaskId : null;
  const [{ user }, dashboard] = await Promise.all([api("/api/me"), api("/api/dashboard")]);
  state.user = user;
  state.data = normalizeDashboardData(dashboard);
  render();

  if (activeTaskId) {
    if (getTaskById(activeTaskId)) {
      openTaskActivityDialog(activeTaskId, false);
    } else {
      state.activityTaskId = null;
      els.taskActivityDialog?.close();
      showToast("That task is no longer available.");
    }
  }
}

function render() {
  renderUser();
  renderRoute();
  renderActivePage();
}

function renderActivePage() {
  switch (state.route) {
    case "timeline":
      renderTimelinePage();
      break;
    case "kanban":
      renderKanbanPage();
      break;
    case "projects":
      renderProjectsPage();
      break;
    default:
      renderCalendarPage();
  }
}

function renderUser() {
  if (!state.user) {
    els.currentUser.classList.add("hidden");
    els.logoutLink.classList.add("hidden");
    return;
  }
  els.currentUser.textContent = state.user.email;
  els.currentUser.classList.remove("hidden");
  els.logoutLink.classList.remove("hidden");
}

function renderRoute() {
  const current = state.route;
  if (current === els.pages.calendar?.dataset.currentRoute) {
    return;
  }
  for (const [route, page] of Object.entries(els.pages)) {
    page.classList.toggle("hidden", route !== current);
    if (page) page.dataset.currentRoute = current;
  }
  for (const link of els.navLinks) {
    link.classList.toggle("active", link.dataset.route === current);
  }
}

function getSettings() {
  return state.data.settings || getDefaultData().settings;
}

function getKanbanColumns() {
  const columns = getSettings().kanban_columns || [];
  return columns.length ? columns : DEFAULT_KANBAN_COLUMNS;
}

function getDoneStatuses() {
  return new Set(getKanbanColumns().filter((column) => column.done).map((column) => column.name));
}

function isDoneStatus(status) {
  return getDoneStatuses().has(status);
}

function getAllTasks() {
  return state.data.projects.flatMap((project) =>
    project.tasks.map((task) => ({ ...task, project }))
  );
}

function getTaskById(taskId) {
  return getAllTasks().find((task) => task.id === taskId) || null;
}

function findTaskRecord(taskId) {
  for (const project of state.data.projects) {
    const task = project.tasks.find((item) => item.id === taskId);
    if (task) {
      return { project, task };
    }
  }
  return null;
}

function updateTaskStatusInState(taskId, status) {
  const record = findTaskRecord(taskId);
  if (!record) return null;
  const previousStatus = record.task.status;
  record.task.status = status;
  return previousStatus;
}

function getDefaultCommentAuthor() {
  return state.user?.name || state.user?.email || "Team";
}

function getTaskTypeStyle(task) {
  const color = task.task_type?.color || "";
  return color ? `style="--task-accent:${escapeAttribute(color)}"` : "";
}

function renderTaskMeta(task, includeProject = true) {
  const meta = [];
  if (task.task_type?.name) meta.push(`<span class="task-tag">${escapeHtml(task.task_type.name)}</span>`);
  if (includeProject) meta.push(`<span>${escapeHtml(task.project.name)}</span>`);
  return meta.join(" · ");
}

function formatDate(value, fallback = "Not scheduled") {
  if (!value) return fallback;
  const date = parseCalendarValue(value);
  if (!date) return fallback;
  return new Intl.DateTimeFormat(undefined, {
    timeZone: DISPLAY_TIMEZONE,
    month: "short",
    day: "numeric",
    hour: value.includes("T") ? "numeric" : undefined,
    minute: value.includes("T") ? "2-digit" : undefined,
  }).format(date);
}

function formatScheduleRange(startValue, endValue, allDay = false) {
  if (!startValue && !endValue) return "Not scheduled";
  const start = formatDate(startValue || endValue);
  const end = endValue && endValue !== startValue ? formatDate(endValue, start) : null;
  if (allDay && startValue && !String(startValue).includes("T")) {
    return end ? `${start} to ${end}` : start;
  }
  return end ? `${start} to ${end}` : start;
}

function formatRecurrenceLabel(task) {
  if (!task?.recurrence_frequency) return "Does not repeat";
  const frequency = task.recurrence_frequency.charAt(0) + task.recurrence_frequency.slice(1).toLowerCase();
  const until = task.recurrence_until ? ` until ${formatDate(task.recurrence_until, task.recurrence_until)}` : "";
  return `${frequency}${until}`;
}

function formatCommentTimestamp(value) {
  if (!value) return "Just now";
  const parsed = parseCalendarValue(value) || new Date(value);
  if (Number.isNaN(parsed?.getTime?.())) return value;
  return new Intl.DateTimeFormat(undefined, {
    timeZone: DISPLAY_TIMEZONE,
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(parsed);
}

function commentIsLiked(comment) {
  const likedBy = Array.isArray(comment?.liked_by) ? comment.liked_by : [];
  return likedBy.includes((state.user?.email || "").toLowerCase());
}

function getCommentLikeCount(comment) {
  return Array.isArray(comment?.liked_by) ? comment.liked_by.length : Number(comment?.like_count || 0);
}

function renderTaskActivityFields(task) {
  const linkedTaskLabels = (task.linked_task_ids || [])
    .map((linkedId) => getTaskById(linkedId)?.title)
    .filter(Boolean)
    .join(", ") || "None";
  const fields = [
    ["Project", task.project?.name || "Unassigned"],
    ["Task Type", task.task_type?.name || "Unassigned"],
    ["Schedule", formatScheduleRange(task.scheduled_start, task.scheduled_end)],
    ["Repeat", formatRecurrenceLabel(task)],
    ["Description", task.description || "No description provided."],
    ["Linked Tasks", linkedTaskLabels],
  ];
  return fields
    .map(
      ([label, value]) => `
        <article class="task-activity-field">
          <span class="muted">${escapeHtml(label)}</span>
          <div>${escapeHtml(value)}</div>
        </article>
      `
    )
    .join("");
}

function renderTaskActivityComment(comment) {
  const likeCount = getCommentLikeCount(comment);
  return `
    <article class="comment-card">
      <div class="comment-card-header">
        <div>
          <strong>${escapeHtml(comment.author || "Team")}</strong>
          <div class="muted">${escapeHtml(formatCommentTimestamp(comment.created_at))}</div>
        </div>
        <div class="comment-card-actions">
          <button type="button" class="text-button comment-like-button" data-comment-id="${comment.id}">
            ${commentIsLiked(comment) ? "Unlike" : "Like"}${likeCount ? ` (${likeCount})` : ""}
          </button>
          <button type="button" class="text-button danger comment-delete-button" data-comment-id="${comment.id}">Remove</button>
        </div>
      </div>
      ${comment.body ? `<p>${escapeHtml(comment.body)}</p>` : `<p class="muted">Image attachment</p>`}
      ${comment.image_data ? `<img class="comment-thread-image" src="${escapeAttribute(comment.image_data)}" alt="${escapeAttribute(comment.image_name || "Comment attachment")}" title="Double-click to expand" />` : ""}
    </article>
  `;
}

function setCommentImagePreview(node, imageData, altText = "Comment attachment preview") {
  if (!node) return;
  node.classList.toggle("hidden", !imageData);
  if (!imageData) {
    node.removeAttribute("src");
    return;
  }
  node.src = imageData;
  node.alt = altText;
}

function openCommentImageViewer(imageData, imageName = "Comment attachment") {
  if (!imageData || !els.commentImageViewerDialog || !els.commentImageViewerImage) return;
  els.commentImageViewerImage.src = imageData;
  els.commentImageViewerImage.alt = imageName;
  if (els.commentImageViewerCaption) {
    els.commentImageViewerCaption.textContent = imageName;
  }
  els.commentImageViewerDialog.showModal();
}

function closeCommentImageViewer() {
  if (els.commentImageViewerDialog?.open) {
    els.commentImageViewerDialog.close();
  }
  if (els.commentImageViewerImage) {
    els.commentImageViewerImage.removeAttribute("src");
    els.commentImageViewerImage.removeAttribute("alt");
  }
  if (els.commentImageViewerCaption) {
    els.commentImageViewerCaption.textContent = "";
  }
}

function updateCommentEditorMeta(row, comment = {}) {
  const meta = [];
  if (comment.created_at) meta.push(formatCommentTimestamp(comment.created_at));
  const likeCount = getCommentLikeCount(comment);
  if (likeCount) meta.push(`${likeCount} like${likeCount === 1 ? "" : "s"}`);
  row.querySelector(".comment-editor-meta").textContent = meta.join(" · ");
}

function setCommentEditorImage(row, imageData = "", imageName = "") {
  row.querySelector(".comment-image-data").value = imageData || "";
  row.querySelector(".comment-image-name").value = imageName || "";
  row.querySelector(".comment-image-clear").classList.toggle("hidden", !imageData);
  setCommentImagePreview(row.querySelector(".comment-image-preview"), imageData, imageName || "Comment attachment preview");
}

function clearCommentEditorImage(row) {
  const fileInput = row.querySelector(".comment-image-file");
  if (fileInput) fileInput.value = "";
  setCommentEditorImage(row, "", "");
}

function clearActivityCommentImageSelection() {
  if (!els.activityCommentImage) return;
  els.activityCommentImage.value = "";
  delete els.activityCommentImage.dataset.imageData;
  delete els.activityCommentImage.dataset.imageName;
  if (els.activityCommentImageFilename) els.activityCommentImageFilename.textContent = "";
  if (els.activityCommentImageData) els.activityCommentImageData.value = "";
  if (els.activityCommentImageName) els.activityCommentImageName.value = "";
  if (els.clearActivityCommentImage) els.clearActivityCommentImage.classList.add("hidden");
  setCommentImagePreview(els.activityCommentPreview, "", "Selected comment attachment preview");
}

function resetActivityCommentComposer() {
  if (!els.activityCommentBody) return;
  els.activityCommentBody.value = "";
  clearActivityCommentImageSelection();
}

function fileToDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error("Image upload failed."));
    reader.readAsDataURL(file);
  });
}

async function setActivityCommentImage(file) {
  if (!file) {
    clearActivityCommentImageSelection();
    return;
  }
  if (file.size > 10_485_760) {
    throw new Error("Comment images must be smaller than 10 MiB.");
  }
  const imageData = await fileToDataUrl(file);
  els.activityCommentImage.dataset.imageData = imageData;
  els.activityCommentImage.dataset.imageName = file.name;
  if (els.activityCommentImageData) els.activityCommentImageData.value = imageData;
  if (els.activityCommentImageName) els.activityCommentImageName.value = file.name;
  if (els.activityCommentImageFilename) els.activityCommentImageFilename.textContent = file.name;
  if (els.clearActivityCommentImage) els.clearActivityCommentImage.classList.remove("hidden");
  setCommentImagePreview(els.activityCommentPreview, imageData, file.name || "Selected comment attachment preview");
}

async function setProjectCommentImage(row, file) {
  if (!file) {
    clearCommentEditorImage(row);
    return;
  }
  if (file.size > 10_485_760) {
    throw new Error("Comment images must be smaller than 10 MiB.");
  }
  const imageData = await fileToDataUrl(file);
  setCommentEditorImage(row, imageData, file.name);
}

function startOfDay(date) {
  const value = new Date(date);
  value.setHours(0, 0, 0, 0);
  return value;
}

function addDays(date, days) {
  const value = new Date(date);
  value.setDate(value.getDate() + days);
  return value;
}

function addMonths(date, months) {
  return new Date(date.getFullYear(), date.getMonth() + months, 1);
}

function formatDateKeyPart(value) {
  return String(value).padStart(2, "0");
}

function formatLocalDateTimeValue(value) {
  return `${value.getFullYear()}-${formatDateKeyPart(value.getMonth() + 1)}-${formatDateKeyPart(value.getDate())}T${formatDateKeyPart(value.getHours())}:${formatDateKeyPart(value.getMinutes())}`;
}

function formatLocalDateValue(value) {
  return `${value.getFullYear()}-${formatDateKeyPart(value.getMonth() + 1)}-${formatDateKeyPart(value.getDate())}`;
}

function addMonthsPreservingClock(value, months) {
  const day = value.getDate();
  const targetMonth = value.getMonth() + months;
  const lastDay = new Date(value.getFullYear(), targetMonth + 1, 0).getDate();
  return new Date(
    value.getFullYear(),
    targetMonth,
    Math.min(day, lastDay),
    value.getHours(),
    value.getMinutes(),
    value.getSeconds(),
    value.getMilliseconds()
  );
}

function advanceRecurringDate(value, frequency) {
  if (frequency === "DAILY") return addDays(value, 1);
  if (frequency === "WEEKLY") return addDays(value, 7);
  if (frequency === "MONTHLY") return addMonthsPreservingClock(value, 1);
  return null;
}

function formatOccurrenceValue(value, template) {
  return String(template || "").includes("T") ? formatLocalDateTimeValue(value) : formatLocalDateValue(value);
}

function itemOverlapsRange(startValue, endValue, rangeStart, rangeEnd) {
  const itemStart = parseCalendarValue(startValue || endValue);
  const itemEnd = parseCalendarValue(endValue || startValue, !String(endValue || startValue || "").includes("T"));
  if (!itemStart || !itemEnd) return false;
  return itemEnd >= rangeStart && itemStart <= rangeEnd;
}

function expandTaskOccurrences(task, rangeStart, rangeEnd) {
  const templateStart = task.scheduled_start || task.scheduled_end;
  const templateEnd = task.scheduled_end || task.scheduled_start || task.scheduled_end;
  const baseStart = parseCalendarValue(templateStart);
  const baseEnd = parseCalendarValue(templateEnd, !String(templateEnd || "").includes("T"));
  if (!baseStart || !baseEnd) return [];

  if (!task.recurrence_frequency) {
    return itemOverlapsRange(task.scheduled_start, task.scheduled_end, rangeStart, rangeEnd) ? [task] : [];
  }

  const repeatUntil = parseCalendarValue(task.recurrence_until, !String(task.recurrence_until || "").includes("T"));
  if (!repeatUntil) {
    return itemOverlapsRange(task.scheduled_start, task.scheduled_end, rangeStart, rangeEnd) ? [task] : [];
  }

  const durationMs = Math.max(0, baseEnd.getTime() - baseStart.getTime());
  const instances = [];
  let occurrenceStart = new Date(baseStart);
  let safety = 0;

  while (occurrenceStart <= repeatUntil && occurrenceStart <= rangeEnd && safety < 1000) {
    const occurrenceEnd = new Date(occurrenceStart.getTime() + durationMs);
    if (occurrenceEnd >= rangeStart && occurrenceStart <= rangeEnd) {
      instances.push({
        ...task,
        scheduled_start: formatOccurrenceValue(occurrenceStart, task.scheduled_start || task.recurrence_until),
        scheduled_end: formatOccurrenceValue(occurrenceEnd, task.scheduled_end || task.scheduled_start || task.recurrence_until),
      });
    }
    const nextOccurrence = advanceRecurringDate(occurrenceStart, task.recurrence_frequency);
    if (!nextOccurrence || nextOccurrence <= occurrenceStart) break;
    occurrenceStart = nextOccurrence;
    safety += 1;
  }

  return instances;
}

function buildScheduledTaskOccurrences(tasks, rangeStart, rangeEnd) {
  return tasks.flatMap((task) => expandTaskOccurrences(task, rangeStart, rangeEnd));
}

function getMonthDays(anchorDate) {
  const monthStart = new Date(anchorDate.getFullYear(), anchorDate.getMonth(), 1);
  const monthEnd = new Date(anchorDate.getFullYear(), anchorDate.getMonth() + 1, 0);
  const gridStart = addDays(monthStart, -monthStart.getDay());
  const gridEnd = addDays(monthEnd, 6 - monthEnd.getDay());
  const days = [];

  for (let cursor = new Date(gridStart); cursor <= gridEnd; cursor = addDays(cursor, 1)) {
    days.push(new Date(cursor));
  }
  return days;
}

function parseCalendarValue(value, endOfDay = false) {
  if (!value) return null;
  const stringValue = String(value);

  if (/^\d{4}-\d{2}-\d{2}$/.test(stringValue)) {
    const [year, month, day] = stringValue.split("-").map(Number);
    return new Date(year, month - 1, day, endOfDay ? 23 : 0, endOfDay ? 59 : 0, endOfDay ? 59 : 0, endOfDay ? 999 : 0);
  }

  const parsed = new Date(stringValue);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed;
}

function itemOverlapsDay(startValue, endValue, date) {
  const dayStart = new Date(date.getFullYear(), date.getMonth(), date.getDate(), 0, 0, 0, 0);
  const dayEnd = new Date(date.getFullYear(), date.getMonth(), date.getDate(), 23, 59, 59, 999);
  const itemStart = parseCalendarValue(startValue || endValue);
  const itemEnd = parseCalendarValue(endValue || startValue, !String(endValue || startValue || "").includes("T"));
  if (!itemStart || !itemEnd) return false;
  return itemEnd >= dayStart && itemStart <= dayEnd;
}

function compareScheduledItems(left, right) {
  return (left.scheduled_start || left.scheduled_end || "").localeCompare(
    right.scheduled_start || right.scheduled_end || ""
  );
}

function getTasksForDay(tasks, date) {
  return tasks.filter((task) => itemOverlapsDay(task.scheduled_start, task.scheduled_end, date));
}

function getCalendarEventsForDay(events, date) {
  return events.filter((event) => itemOverlapsDay(event.scheduled_start, event.scheduled_end, date));
}

function shouldUseCompactCalendar() {
  return window.matchMedia(`(max-width: ${MOBILE_CALENDAR_BREAKPOINT}px)`).matches;
}

function syncResponsiveCalendarView() {
  if (shouldUseCompactCalendar() && state.calendarView === "month") {
    state.calendarView = "fortnight";
  }
}

function renderCalendarFeedBanner() {
  const feedCount = getSettings().ical_urls.length;
  if (!feedCount && !state.data.calendar_feed_error) return "";

  const tone = state.data.calendar_feed_error ? " warning" : "";
  const message = state.data.calendar_feed_error
    ? state.data.calendar_feed_error
    : `${feedCount} iCal feed${feedCount === 1 ? "" : "s"} active on the schedule.`;
  return `<div class="calendar-feed-note${tone}">${escapeHtml(message)}</div>`;
}

function renderTaskCalendarChip(task, compact = false) {
  return `
    <button class="task-chip task-open ${compact ? "calendar-item-compact" : ""}" data-task-id="${task.id}" data-task-view="activity" ${getTaskTypeStyle(task)}>
      <strong>${escapeHtml(task.title)}</strong>
      ${
        compact
          ? ""
          : `<div class="muted">${renderTaskMeta(task)} · ${formatScheduleRange(task.scheduled_start, task.scheduled_end)}</div>`
      }
    </button>
  `;
}

function renderCalendarEventChip(event, compact = false) {
  return `
    <article class="calendar-event-chip ${compact ? "calendar-item-compact" : ""}">
      <strong>${escapeHtml(event.title)}</strong>
      ${
        compact
          ? ""
          : `<div class="muted">${escapeHtml(event.source || "Calendar")} · ${formatScheduleRange(
              event.scheduled_start,
              event.scheduled_end,
              event.all_day
            )}</div>`
      }
      ${!compact && event.location ? `<div class="muted">${escapeHtml(event.location)}</div>` : ""}
    </article>
  `;
}

function renderCalendarEventCard(event) {
  return `
    <article class="calendar-event-chip">
      <strong>${escapeHtml(event.title)}</strong>
      <div class="muted">${formatScheduleRange(event.scheduled_start, event.scheduled_end, event.all_day)}</div>
      ${event.location ? `<div class="muted">${escapeHtml(event.location)}</div>` : ""}
    </article>
  `;
}

function renderCalendarPage() {
  syncResponsiveCalendarView();
  const tasks = getAllTasks().filter((task) => (task.scheduled_start || task.scheduled_end) && task.visible_on_calendar !== false);
  const externalEvents = [...(state.data.calendar_events || [])].sort(compareScheduledItems);
  const today = new Date();
  const monthAnchor = addMonths(today, state.calendarMonthOffset);
  const fortnightDays = Array.from({ length: 14 }, (_, index) => addDays(today, index));
  const monthDays = getMonthDays(monthAnchor);
  const calendarDays = state.calendarView === "month" ? monthDays : fortnightDays;
  const calendarMonthLabel = new Intl.DateTimeFormat(undefined, {
    timeZone: DISPLAY_TIMEZONE,
    month: "long",
    year: "numeric",
  }).format(monthAnchor);
  const showMonthViewOption = !shouldUseCompactCalendar();
  const compactDayCards = state.calendarView === "month";
  const calendarRangeStart = startOfDay(calendarDays[0]);
  const calendarRangeEnd = new Date(calendarDays[calendarDays.length - 1].getFullYear(), calendarDays[calendarDays.length - 1].getMonth(), calendarDays[calendarDays.length - 1].getDate(), 23, 59, 59, 999);
  const scheduledTaskOccurrences = buildScheduledTaskOccurrences(tasks, calendarRangeStart, calendarRangeEnd).sort(compareScheduledItems);
  const upcomingRangeEnd = new Date(addDays(today, 90).getFullYear(), addDays(today, 90).getMonth(), addDays(today, 90).getDate(), 23, 59, 59, 999);
  const upcomingTaskOccurrences = buildScheduledTaskOccurrences(tasks, startOfDay(today), upcomingRangeEnd).sort(compareScheduledItems);

  const recentComments = getAllTasks()
    .flatMap((task) =>
      (task.comments || []).map((comment) => ({ comment, task }))
    )
    .sort((left, right) => {
      const leftDate = parseCalendarValue(left.comment.created_at) || new Date(left.comment.created_at);
      const rightDate = parseCalendarValue(right.comment.created_at) || new Date(right.comment.created_at);
      return rightDate - leftDate;
    });

  const metrics = buildMetrics();
  els.pages.calendar.innerHTML = `
    <div class="dashboard-grid hero">
      <section class="glass-panel">
        <div class="panel-header">
          <div>
            <p class="eyebrow">Landing Page</p>
            <h2>Scheduled Task Calendar</h2>
          </div>
          <div class="view-controls">
            <div class="segmented-control">
              <button type="button" class="segmented-option ${state.calendarView === "fortnight" ? "active" : ""}" data-calendar-view="fortnight">2 Weeks</button>
              ${
                showMonthViewOption
                  ? `<button type="button" class="segmented-option ${state.calendarView === "month" ? "active" : ""}" data-calendar-view="month">Month</button>`
                  : ""
              }
            </div>
            ${state.calendarView === "month" ? `
              <div class="segmented-control">
                <button type="button" class="segmented-option" data-calendar-month-shift="-1">Prev</button>
                <button type="button" class="segmented-option" data-calendar-month-shift="1">Next</button>
              </div>
            ` : ""}
            <span class="pill">${state.calendarView === "month" ? calendarMonthLabel : `${tasks.length} scheduled tasks`}</span>
          </div>
        </div>
        ${renderCalendarFeedBanner()}
        ${
          state.calendarView === "month"
            ? `
              <div class="calendar-weekdays">
                ${["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((day) => `<span>${day}</span>`).join("")}
              </div>
            `
            : ""
        }
        <div class="calendar-grid ${state.calendarView === "month" ? "month-grid" : ""}">
          ${calendarDays
            .map((date) => {
              const dayTasks = getTasksForDay(scheduledTaskOccurrences, date).sort(compareScheduledItems);
              const dayEvents = getCalendarEventsForDay(externalEvents, date);
              const totalItems = dayTasks.length + dayEvents.length;
              return `
                <article class="calendar-day ${isSameDay(date, today) ? "today" : ""} ${state.calendarView === "month" && date.getMonth() !== monthAnchor.getMonth() ? "outside-month" : ""}">
                  <header>
                    <strong>${new Intl.DateTimeFormat(undefined, {
                      timeZone: DISPLAY_TIMEZONE,
                      weekday: state.calendarView === "month" ? undefined : "short",
                      day: "numeric",
                    }).format(date)}</strong>
                    <span class="muted">${totalItems || ""}</span>
                  </header>
                  <div class="stack-list">
                    ${
                      totalItems
                        ? `
                          ${dayTasks.map((task) => renderTaskCalendarChip(task, compactDayCards)).join("")}
                          ${dayEvents.map((event) => renderCalendarEventChip(event, compactDayCards)).join("")}
                        `
                        : `<div class="muted">No scheduled activity</div>`
                    }
                  </div>
                </article>
              `;
            })
            .join("")}
        </div>
      </section>
      <aside class="dashboard-grid">
        <section class="glass-panel">
          <div class="panel-header">
            <div>
              <p class="eyebrow">Snapshot</p>
              <h2>Delivery Metrics</h2>
            </div>
          </div>
          <div class="metrics">
            ${metrics
              .map(
                (metric) => `
                <article class="metric-card">
                  <span class="muted">${metric.label}</span>
                  <strong>${metric.value}</strong>
                </article>
              `
              )
              .join("")}
          </div>
        </section>
        <section class="glass-panel">
          <div class="panel-header">
            <div>
              <p class="eyebrow">In Conversation</p>
              <h2>Recent Comments</h2>
            </div>
          </div>
          <div class="stack-list">
            ${recentComments
              .slice(0, 5)
              .map(({ comment, task }) => `
                <button class="task-chip task-open" data-task-id="${task.id}" data-task-view="activity" ${getTaskTypeStyle(task)}>
                  <strong>${escapeHtml(task.title)}</strong>
                  <div class="muted">${escapeHtml(comment.author || "Team")} · ${escapeHtml(formatCommentTimestamp(comment.created_at))}</div>
                  <div class="muted">${comment.body ? escapeHtml(comment.body) : "Image attachment"}</div>
                </button>
              `)
              .join("") || `<div class="empty-state">No recent comments yet.</div>`}
          </div>
        </section>
      </aside>
    </div>
  `;
}

function renderTimelinePage() {
  const projects = [...state.data.projects].sort((a, b) =>
    (a.start_date || "").localeCompare(b.start_date || "")
  );
  const viewport = buildTimelineViewport();
  els.pages.timeline.innerHTML = `
    <section class="glass-panel">
      <div class="panel-header">
        <div>
          <p class="eyebrow">Portfolio View</p>
          <h2>Project Completion Timeline</h2>
        </div>
        <div class="view-controls">
          <div class="segmented-control">
            <button type="button" class="segmented-option" data-timeline-shift="-1">Prev</button>
            <button type="button" class="segmented-option" data-timeline-shift="0">Current</button>
            <button type="button" class="segmented-option" data-timeline-shift="1">Next</button>
          </div>
          <span class="pill">${viewport.label}</span>
        </div>
      </div>
      <div class="timeline-rail">
        ${
          projects.filter((project) => project.status === "Active").length
            ? projects.filter((project) => project.status === "Active").map((project) => renderTimelineCard(project, viewport)).join("")
            : `<div class="empty-state">No projects yet. Create one to see the timeline.</div>`
        }
      </div>
    </section>
  `;
}

function buildTimelineViewport() {
  const base = new Date();
  const start = addMonths(base, state.timelineMonthOffset);
  const end = new Date(start.getFullYear(), start.getMonth() + 3, 0);
  const label = `${new Intl.DateTimeFormat(undefined, {
    timeZone: DISPLAY_TIMEZONE,
    month: "short",
    year: "numeric",
  }).format(start)} - ${new Intl.DateTimeFormat(undefined, {
    timeZone: DISPLAY_TIMEZONE,
    month: "short",
    year: "numeric",
  }).format(new Date(start.getFullYear(), start.getMonth() + 2, 1))}`;
  return {
    start,
    end,
    totalDays: Math.max(1, Math.round((end - start) / 86400000) + 1),
    label,
  };
}

function renderTimelineCard(project, viewport) {
  const doneCount = project.tasks.filter((task) => isDoneStatus(task.status)).length;
  const progress = project.tasks.length ? Math.round((doneCount / project.tasks.length) * 100) : 0;
  const scheduledTasks = buildScheduledTaskOccurrences(project.tasks, viewport.start, viewport.end).sort(compareScheduledItems);
  return `
    <article class="timeline-card">
      <div class="panel-header">
        <div>
          <h3>${escapeHtml(project.name)}</h3>
          <div class="timeline-meta">
            <span>${project.start_date || "No start"}</span>
            <span>→</span>
            <span>${project.due_date || "No due date"}</span>
            <span>${project.status}</span>
          </div>
        </div>
        <button class="button button-secondary project-open" data-project-id="${project.id}">Edit Project</button>
      </div>
      <p class="muted">${escapeHtml(project.description || "No description provided.")}</p>
      <div class="timeline-scale">
        <div class="timeline-progress" style="width: ${progress}%"></div>
      </div>
      <div class="timeline-meta">
        <span>${progress}% complete</span>
        <span>${doneCount}/${project.tasks.length} tasks done</span>
      </div>
      ${
        scheduledTasks.length
          ? renderProjectTimelineScroller(scheduledTasks, viewport)
          : `<div class="empty-state">No scheduled task activity in this three-month window.</div>`
      }
    </article>
  `;
}

function taskOverlapsViewport(task, viewport) {
  const start = startOfDay(parseCalendarValue(task.scheduled_start || task.scheduled_end || viewport.start));
  const end = startOfDay(parseCalendarValue(task.scheduled_end || task.scheduled_start || start));
  return end >= viewport.start && start <= viewport.end;
}

function getMonthSegments(range) {
  const segments = [];
  const cursor = new Date(range.start.getFullYear(), range.start.getMonth(), 1);

  while (cursor <= range.end) {
    const monthStart = new Date(cursor.getFullYear(), cursor.getMonth(), 1);
    const monthEnd = new Date(cursor.getFullYear(), cursor.getMonth() + 1, 0);
    const segmentStart = monthStart < range.start ? range.start : monthStart;
    const segmentEnd = monthEnd > range.end ? range.end : monthEnd;
    const days = Math.round((segmentEnd - segmentStart) / 86400000) + 1;
    segments.push({
      label: new Intl.DateTimeFormat(undefined, {
      timeZone: DISPLAY_TIMEZONE,
      month: "short",
      year: "numeric",
    }).format(monthStart),
      width: `${(days / range.totalDays) * 100}%`,
    });
    cursor.setMonth(cursor.getMonth() + 1, 1);
  }

  return segments;
}

function groupTimelineOccurrencesByTask(tasks) {
  const groups = new Map();

  for (const occurrence of tasks) {
    const taskId = occurrence.id;
    if (!groups.has(taskId)) {
      groups.set(taskId, {
        task: occurrence,
        occurrences: [],
      });
    }
    groups.get(taskId).occurrences.push(occurrence);
  }

  return Array.from(groups.values())
    .map((group) => ({
      task: group.task,
      occurrences: group.occurrences.sort(compareScheduledItems),
    }))
    .sort((left, right) => compareScheduledItems(left.occurrences[0], right.occurrences[0]));
}

function renderProjectTimelineScroller(tasks, range) {
  const monthSegments = getMonthSegments(range);
  const groupedTasks = groupTimelineOccurrencesByTask(tasks);
  return `
    <div class="timeline-scroller">
      <div class="timeline-months">
        ${monthSegments
          .map(
            (segment) => `
              <span class="timeline-month" style="width:${segment.width}">${segment.label}</span>
            `
          )
          .join("")}
      </div>
      <div class="timeline-bars">
        ${groupedTasks.map((group) => renderTimelineTaskRow(group, range)).join("")}
      </div>
    </div>
  `;
}

function renderTimelineTaskRow(group, range) {
  const { task, occurrences } = group;
  const occurrenceLabel = occurrences.length > 1 ? `${occurrences.length} occurrences` : formatScheduleRange(occurrences[0].scheduled_start, occurrences[0].scheduled_end);

  return `
    <button class="timeline-row task-open" data-task-id="${task.id}" data-task-view="activity">
      <div class="timeline-row-meta">
        <strong>${escapeHtml(task.title)}</strong>
        <div class="muted">${task.status} · ${task.task_type?.name || "Unassigned"} · ${escapeHtml(occurrenceLabel)}</div>
      </div>
      <div class="timeline-track">
        ${occurrences.map((occurrence) => renderTimelineDurationBar(occurrence, task, range)).join("")}
      </div>
    </button>
  `;
}

function renderTimelineDurationBar(occurrence, task, range) {
  const start = startOfDay(parseCalendarValue(occurrence.scheduled_start || occurrence.scheduled_end || range.start));
  const end = startOfDay(parseCalendarValue(occurrence.scheduled_end || occurrence.scheduled_start || start));
  const safeEnd = end < start ? start : end;
  const clippedStart = start < range.start ? range.start : start;
  const clippedEnd = safeEnd > range.end ? range.end : safeEnd;
  const offsetDays = Math.max(0, Math.round((clippedStart - range.start) / 86400000));
  const durationDays = Math.max(1, Math.round((clippedEnd - clippedStart) / 86400000) + 1);
  const left = (offsetDays / range.totalDays) * 100;
  const width = (durationDays / range.totalDays) * 100;

  return `<span class="timeline-duration-bar" style="left:${left}%;width:${width}%;--task-accent:${escapeAttribute(task.task_type?.color || "#29543c")}"></span>`;
}

function renderKanbanColumn(status, tasks, uncategorized = false) {
  const droppable = !uncategorized;
  return `
    <article class="kanban-column ${uncategorized ? "kanban-column-uncategorized" : ""}" ${droppable ? `data-kanban-status="${escapeAttribute(status)}"` : ""}>
      <h3>${escapeHtml(status)}</h3>
      ${droppable ? `<p class="kanban-drop-hint">Drop cards here to move them into ${escapeHtml(status)}.</p>` : ""}
      <div class="kanban-stack">
        ${
          tasks.length
            ? tasks
                .map(
                  (task) => `
                    <button
                      type="button"
                      draggable="true"
                      class="task-chip task-open"
                      data-task-id="${task.id}"
                      data-task-status="${escapeAttribute(task.status)}"
                      data-task-view="activity"
                      ${getTaskTypeStyle(task)}
                    >
                      <span class="kanban-card-grip" aria-hidden="true">⋮⋮</span>
                      <strong>${task.title}</strong>
                      <div class="muted">${renderTaskMeta(task)}</div>
                      <div class="muted">${formatScheduleRange(task.scheduled_start, task.scheduled_end)}</div>
                    </button>
                  `
                )
                .join("")
            : `<div class="empty-state">No tasks in ${escapeHtml(status)}.</div>`
        }
      </div>
    </article>
  `;
}

function renderKanbanPage() {
  const tasks = getAllTasks();
  const columns = getKanbanColumns();
  const configuredNames = new Set(columns.map((column) => column.name));
  const uncategorizedTasks = tasks.filter((task) => !configuredNames.has(task.status));

  els.pages.kanban.innerHTML = `
    <section class="glass-panel">
      <div class="panel-header">
        <div>
          <p class="eyebrow">Execution View</p>
          <h2>Task Kanban Board</h2>
        </div>
      </div>
      <div class="kanban-board">
        ${columns
          .map((column) => {
            const columnTasks = tasks.filter((task) => task.status === column.name);
            return renderKanbanColumn(column.name, columnTasks);
          })
          .join("")}
        ${uncategorizedTasks.length ? renderKanbanColumn("Uncategorized", uncategorizedTasks, true) : ""}
      </div>
    </section>
  `;
}

function clearKanbanDropStates() {
  document.querySelectorAll(".kanban-column-drag-over").forEach((column) => {
    column.classList.remove("kanban-column-drag-over");
  });
}

function setKanbanDropState(column, isOver) {
  if (!column) return;
  column.classList.toggle("kanban-column-drag-over", isOver);
}

function handleKanbanDragStart(event) {
  const taskButton = event.target.closest?.(".task-chip[draggable='true']");
  if (!taskButton || !event.dataTransfer) return;
  const taskId = Number(taskButton.dataset.taskId);
  if (!taskId) return;
  state.kanbanDragTaskId = taskId;
  taskButton.classList.add("kanban-card-dragging");
  event.dataTransfer.effectAllowed = "move";
  event.dataTransfer.setData("text/plain", String(taskId));
}

function handleKanbanDragEnd(event) {
  const taskButton = event.target.closest?.(".task-chip[draggable='true']");
  if (taskButton) {
    taskButton.classList.remove("kanban-card-dragging");
  }
  state.kanbanDragTaskId = null;
  clearKanbanDropStates();
}

function handleKanbanDragOver(event) {
  const column = event.target.closest?.(".kanban-column[data-kanban-status]");
  if (!column) return;
  event.preventDefault();
  if (event.dataTransfer) {
    event.dataTransfer.dropEffect = "move";
  }
  setKanbanDropState(column, true);
}

function handleKanbanDragLeave(event) {
  const column = event.target.closest?.(".kanban-column[data-kanban-status]");
  if (!column) return;
  if (!column.contains(event.relatedTarget)) {
    setKanbanDropState(column, false);
  }
}

async function moveTaskToStatus(taskId, status) {
  const task = getTaskById(taskId);
  if (!task) {
    throw new Error("That task could not be found.");
  }

  const configuredStatuses = new Set(getKanbanColumns().map((column) => column.name));
  if (!configuredStatuses.has(status)) {
    throw new Error("Choose one of the configured Kanban statuses.");
  }

  if (task.status === status) {
    return;
  }

  const previousStatus = updateTaskStatusInState(taskId, status);
  renderKanbanPage();

  try {
    await api(`/api/tasks/${taskId}/activity`, {
      method: "PUT",
      body: JSON.stringify({
        status,
        notes: task.notes || "",
      }),
    });
    await loadDashboard();
    showToast(`Moved "${task.title}" to ${status}.`);
  } catch (error) {
    if (previousStatus !== null) {
      updateTaskStatusInState(taskId, previousStatus);
      renderKanbanPage();
    }
    throw error;
  }
}

async function handleKanbanDrop(event) {
  const column = event.target.closest?.(".kanban-column[data-kanban-status]");
  if (!column) return;
  event.preventDefault();
  clearKanbanDropStates();

  const status = column.dataset.kanbanStatus;
  const taskId = Number(event.dataTransfer?.getData("text/plain") || state.kanbanDragTaskId);
  if (!taskId || !status) return;

  try {
    await moveTaskToStatus(taskId, status);
  } catch (error) {
    showToast(error.message);
  }
}

function renderProjectsPage() {
  els.pages.projects.innerHTML = `
    <section class="glass-panel">
      <div class="panel-header">
        <div>
          <p class="eyebrow">Project Library</p>
          <h2>Projects and Subtasks</h2>
        </div>
      </div>
      <div class="project-stack">
        ${
          state.data.projects.length
            ? state.data.projects.map(renderProjectCard).join("")
            : `<div class="empty-state">Start by creating a project.</div>`
        }
      </div>
    </section>
  `;
}

function renderProjectCard(project) {
  return `
    <article class="project-card">
      <div class="panel-header">
        <div>
          <h3>${escapeHtml(project.name)}</h3>
          <div class="project-meta">
            <span>${project.status}</span>
            <span>${project.start_date || "No start date"}</span>
            <span>${project.due_date || "No due date"}</span>
          </div>
        </div>
        <button class="button button-secondary project-open" data-project-id="${project.id}">Edit</button>
      </div>
      <p>${escapeHtml(project.description || "No project description provided.")}</p>
      <div class="subtask-list">
        ${project.tasks
          .map(
            (task) => `
              <button class="subtask-chip task-open" data-task-id="${task.id}" ${getTaskTypeStyle(task)}>
                <strong>${task.title}</strong>
                <div class="muted">${task.status} · ${task.task_type?.name || "Unassigned"}</div>
              </button>
            `
          )
          .join("") || `<div class="muted">No subtasks yet.</div>`}
      </div>
      <div class="stack-list">
        ${project.documents
          .map(
            (doc) => `
              <a class="document-link" href="${escapeAttribute(doc.url)}" target="_blank" rel="noreferrer">
                ${escapeHtml(doc.label)}
              </a>
            `
          )
          .join("")}
      </div>
    </article>
  `;
}

function buildMetrics() {
  const projects = state.data.projects;
  const tasks = getAllTasks();
  return [
    { label: "Active Projects", value: projects.filter((project) => project.status === "Active").length },
    { label: "Rejected Projects", value: projects.filter((project) => project.status === "Rejected").length },
    { label: "Completed Projects", value: projects.filter((project) => project.status === "Complete").length },
    { label: "Open Tasks", value: tasks.filter((task) => !isDoneStatus(task.status)).length },
    { label: "Completed Tasks", value: tasks.filter((task) => isDoneStatus(task.status)).length },
  ];
}

function buildStatusOptions(selectedStatus = "") {
  const options = getKanbanColumns().map((column) => ({
    value: column.name,
    label: column.done ? `${column.name} · Complete` : column.name,
  }));
  if (selectedStatus && !options.some((option) => option.value === selectedStatus)) {
    options.push({ value: selectedStatus, label: `${selectedStatus} · Uncategorized` });
  }
  return options;
}

function getTaskCountForStatus(status) {
  return getAllTasks().filter((task) => task.status === status).length;
}

function appendIcalFeedRow(url = "") {
  const fragment = els.icalFeedTemplate.content.firstElementChild.cloneNode(true);
  fragment.querySelector(".ical-feed-url").value = url;
  els.icalFeedsList.appendChild(fragment);
}

function appendKanbanColumnRow(column = {}) {
  const fragment = els.kanbanColumnTemplate.content.firstElementChild.cloneNode(true);
  const originalName = column.original_name || column.name || "";
  const currentName = column.name || "";
  const count = originalName ? getTaskCountForStatus(originalName) : 0;

  fragment.querySelector(".kanban-column-original-name").value = originalName;
  fragment.querySelector(".kanban-column-name").value = currentName;
  fragment.querySelector(".kanban-column-done").checked = Boolean(column.done);
  fragment.querySelector(".kanban-column-count").textContent = originalName
    ? `${count} task${count === 1 ? "" : "s"} currently use this column`
    : "New column";

  els.kanbanColumnsList.appendChild(fragment);
}

function updateSettingsFeedStatus() {
  if (!els.settingsFeedStatus || !els.icalFeedsList) return;

  const feedCount = Array.from(els.icalFeedsList.querySelectorAll(".ical-feed-url"))
    .map((input) => input.value.trim())
    .filter(Boolean).length;

  if (state.data.calendar_feed_error) {
    els.settingsFeedStatus.textContent = state.data.calendar_feed_error;
    els.settingsFeedStatus.classList.add("warning");
    return;
  }

  els.settingsFeedStatus.classList.remove("warning");
  els.settingsFeedStatus.textContent = feedCount
    ? `${feedCount} iCal feed${feedCount === 1 ? "" : "s"} will be overlaid on the schedule.`
    : "Add one or more iCal or webcal links to overlay external calendar events on the schedule.";
}

function openSettingsDialog() {
  if (!els.settingsDialog || !els.settingsForm || !els.kanbanColumnsList || !els.icalFeedsList) {
    showToast("Settings UI is not available in the current page markup yet.");
    return;
  }

  const settings = getSettings();
  els.settingsForm.reset();
  els.kanbanColumnsList.innerHTML = "";
  els.icalFeedsList.innerHTML = "";
  (settings.ical_urls.length ? settings.ical_urls : [""]).forEach((url) => appendIcalFeedRow(url));
  settings.kanban_columns.forEach((column) => appendKanbanColumnRow(column));
  updateSettingsFeedStatus();
  els.settingsDialog.showModal();
}

async function submitSettingsForm(event) {
  event.preventDefault();
  const payload = {
    ical_urls: Array.from(els.icalFeedsList.querySelectorAll(".ical-feed-url"))
      .map((input) => input.value.trim())
      .filter(Boolean),
    kanban_columns: Array.from(els.kanbanColumnsList.children).map((row) => ({
      original_name: row.querySelector(".kanban-column-original-name").value,
      name: row.querySelector(".kanban-column-name").value.trim(),
      done: row.querySelector(".kanban-column-done").checked,
    })),
  };

  try {
    await api("/api/settings", {
      method: "PUT",
      body: JSON.stringify(payload),
    });
    els.settingsDialog.close();
    await loadDashboard();
  } catch (error) {
    showToast(error.message);
  }
}

function bindEvents() {
  window.addEventListener("hashchange", syncRouteFromHash);
  window.addEventListener("resize", () => {
    const previousView = state.calendarView;
    syncResponsiveCalendarView();
    if (previousView !== state.calendarView) {
      renderCalendarPage();
    }
  });
  syncRouteFromHash();

  document.querySelector("#newTaskButton").addEventListener("click", () => openTaskDialog());
  document.querySelector("#newProjectButton").addEventListener("click", () => openProjectDialog());
  document.querySelector("#addCommentButton").addEventListener("click", () => appendCommentRow({ author: getDefaultCommentAuthor() }));
  document.querySelector("#addDocumentButton").addEventListener("click", () => appendDocumentRow());
  if (els.settingsButton) {
    els.settingsButton.addEventListener("click", () => openSettingsDialog());
  }
  if (els.addIcalFeedButton) {
    els.addIcalFeedButton.addEventListener("click", () => {
      appendIcalFeedRow("");
      updateSettingsFeedStatus();
    });
  }
  if (els.addKanbanColumnButton) {
    els.addKanbanColumnButton.addEventListener("click", () => appendKanbanColumnRow({ done: false }));
  }
  if (els.icalFeedsList) {
    els.icalFeedsList.addEventListener("input", (event) => {
      if (event.target.closest(".ical-feed-url")) {
        updateSettingsFeedStatus();
      }
    });
  }
  els.taskForm.elements.task_type_id.addEventListener("change", syncTaskTypeControls);
  els.taskForm.elements.task_type_name.addEventListener("input", syncTaskTypeControls);
  // When the selected project changes, limit linked tasks to that project
  if (els.taskForm && els.taskForm.elements.project_id) {
    els.taskForm.elements.project_id.addEventListener("change", () => updateLinkedTaskOptions());
  }
  const deselectButton = document.querySelector("#deselectLinkedTasks");
  if (deselectButton) {
    deselectButton.addEventListener("click", () => {
      const select = els.taskForm.elements.linked_task_ids;
      if (!select) return;
      for (const option of Array.from(select.options)) {
        option.selected = false;
      }
    });
  }

  document.querySelectorAll("[data-close-dialog]").forEach((button) => {
    button.addEventListener("click", () => {
      const dialogId = button.dataset.closeDialog;
      document.querySelector(`#${dialogId}`).close();
      if (dialogId === "taskActivityDialog") {
        state.activityTaskId = null;
        resetActivityCommentComposer();
      }
    });
  });

  document.body.addEventListener("click", (event) => {
    const taskButton = event.target.closest(".task-open");
    if (taskButton) {
      const view = taskButton.dataset.taskView || "edit";
      if (view === "activity") {
        openTaskActivityDialog(Number(taskButton.dataset.taskId));
      } else {
        openTaskDialog(Number(taskButton.dataset.taskId));
      }
      return;
    }

    const projectButton = event.target.closest(".project-open");
    if (projectButton) {
      openProjectDialog(Number(projectButton.dataset.projectId));
      return;
    }

    const commentLikeButton = event.target.closest(".comment-like-button");
    if (commentLikeButton) {
      toggleCommentLike(Number(commentLikeButton.dataset.commentId));
      return;
    }

    const commentDeleteButton = event.target.closest(".comment-delete-button");
    if (commentDeleteButton) {
      deleteActivityComment(Number(commentDeleteButton.dataset.commentId));
      return;
    }

    const commentImageClearButton = event.target.closest(".comment-image-clear");
    if (commentImageClearButton) {
      const row = commentImageClearButton.closest(".comment-editor");
      if (row) clearCommentEditorImage(row);
      return;
    }

    if (event.target.closest(".remove-entry")) {
      const row = event.target.closest(".inline-editor");
      const isIcalFeedRow = row?.classList.contains("ical-feed-editor");
      row?.remove();
      if (isIcalFeedRow) {
        updateSettingsFeedStatus();
      }
      return;
    }

    const calendarViewButton = event.target.closest("[data-calendar-view]");
    if (calendarViewButton) {
      state.calendarView = calendarViewButton.dataset.calendarView;
      renderCalendarPage();
      return;
    }

    const calendarMonthShiftButton = event.target.closest("[data-calendar-month-shift]");
    if (calendarMonthShiftButton) {
      state.calendarMonthOffset += Number(calendarMonthShiftButton.dataset.calendarMonthShift);
      renderCalendarPage();
      return;
    }

    const timelineShiftButton = event.target.closest("[data-timeline-shift]");
    if (timelineShiftButton) {
      const shift = Number(timelineShiftButton.dataset.timelineShift);
      state.timelineMonthOffset = shift === 0 ? 0 : state.timelineMonthOffset + shift;
      renderTimelinePage();
    }
  });

  document.body.addEventListener("dragstart", handleKanbanDragStart);
  document.body.addEventListener("dragend", handleKanbanDragEnd);
  document.body.addEventListener("dragover", handleKanbanDragOver);
  document.body.addEventListener("dragleave", handleKanbanDragLeave);
  document.body.addEventListener("drop", handleKanbanDrop);

  document.body.addEventListener("dblclick", (event) => {
    const commentThreadImage = event.target.closest(".comment-thread-image");
    if (commentThreadImage) {
      event.preventDefault();
      openCommentImageViewer(commentThreadImage.src, commentThreadImage.alt || "Comment attachment");
    }
  });

  document.body.addEventListener("change", async (event) => {
    const commentImageFile = event.target.closest(".comment-image-file");
    if (commentImageFile) {
      try {
        await setProjectCommentImage(commentImageFile.closest(".comment-editor"), commentImageFile.files?.[0]);
      } catch (error) {
        commentImageFile.value = "";
        showToast(error.message);
      }
    }
  });

  if (els.activityCommentImage) {
    els.activityCommentImage.addEventListener("change", async () => {
      try {
        await setActivityCommentImage(els.activityCommentImage.files?.[0]);
      } catch (error) {
        els.activityCommentImage.value = "";
        showToast(error.message);
      }
    });
  }
  if (els.clearActivityCommentImage) {
    els.clearActivityCommentImage.addEventListener("click", () => clearActivityCommentImageSelection());
  }
  if (els.postActivityCommentButton) {
    els.postActivityCommentButton.addEventListener("click", submitActivityComment);
  }
  if (els.taskActivityDialog) {
    els.taskActivityDialog.addEventListener("close", () => {
      state.activityTaskId = null;
      resetActivityCommentComposer();
    });
  }
  if (els.commentImageViewerDialog) {
    els.commentImageViewerDialog.addEventListener("close", closeCommentImageViewer);
  }

  els.taskForm.addEventListener("submit", submitTaskForm);
  if (els.taskActivityForm) {
    els.taskActivityForm.addEventListener("submit", submitTaskActivityForm);
  }
  els.projectForm.addEventListener("submit", submitProjectForm);
  if (els.settingsForm) {
    els.settingsForm.addEventListener("submit", submitSettingsForm);
  }
  els.deleteTaskButton.addEventListener("click", deleteTask);
  els.deleteProjectButton.addEventListener("click", deleteProject);
}

function syncRouteFromHash() {
  const route = window.location.hash.replace("#", "") || "calendar";
  state.route = ["calendar", "timeline", "kanban", "projects"].includes(route)
    ? route
    : "calendar";
  renderRoute();
  renderActivePage();
}

function openTaskActivityDialog(taskId, showModal = true) {
  const task = getTaskById(taskId);
  if (!task || !els.taskActivityForm) {
    showToast("Task details are not available right now.");
    return;
  }

  state.activityTaskId = taskId;
  els.taskActivityForm.reset();
  els.taskActivityForm.elements.id.value = task.id;
  els.taskActivityProject.textContent = task.project?.name || "Task Activity";
  els.taskActivityTitle.textContent = task.title;
  els.taskActivityMeta.textContent = `${task.status} · ${task.task_type?.name || "Unassigned"} · ${formatScheduleRange(task.scheduled_start, task.scheduled_end)}`;
  els.taskActivityFields.innerHTML = renderTaskActivityFields(task);
  populateSelect(els.taskActivityForm.elements.status, buildStatusOptions(task.status), task.status);
  els.taskActivityForm.elements.notes.value = task.notes || "";
  els.taskActivityComments.innerHTML = (task.comments || []).length
    ? task.comments.map((comment) => renderTaskActivityComment(comment)).join("")
    : `<div class="empty-state">No comments yet. Use the composer below to post the first update.</div>`;

  if (showModal && !els.taskActivityDialog.open) {
    resetActivityCommentComposer();
    els.taskActivityDialog.showModal();
  }
}

function openTaskDialog(taskId = null) {
  state.editingTaskId = taskId;
  const tasks = getAllTasks();
  const projects = state.data.projects;
  const task = tasks.find((item) => item.id === taskId);
  const defaultStatus = getKanbanColumns()[0]?.name || "TODO";

  els.taskForm.reset();
  els.taskCommentsList.innerHTML = "";
  els.taskForm.elements.id.value = task?.id || "";
  els.taskForm.elements.title.value = task?.title || "";
  els.taskForm.elements.description.value = task?.description || "";
  els.taskForm.elements.notes.value = task?.notes || "";
  els.taskForm.elements.task_type_name.value = "";
  els.taskForm.elements.task_type_color.value = task?.task_type?.color || "#29543c";
  els.taskForm.elements.scheduled_start.value = normalizeDateTimeLocal(task?.scheduled_start);
  els.taskForm.elements.scheduled_end.value = normalizeDateTimeLocal(task?.scheduled_end);
  els.taskForm.elements.recurrence_frequency.value = task?.recurrence_frequency || "";
  els.taskForm.elements.recurrence_until.value = normalizeDateTimeLocal(task?.recurrence_until);
  document.querySelector("#taskDialogTitle").textContent = task ? "Edit Task" : "New Task";
  els.deleteTaskButton.classList.toggle("hidden", !task);

  populateSelect(
    els.taskForm.elements.project_id,
    projects.map((project) => ({ value: project.id, label: project.name })),
    task?.project_id
  );

  populateSelect(
    els.taskForm.elements.status,
    buildStatusOptions(task?.status),
    task?.status || defaultStatus
  );

  populateSelect(
    els.taskForm.elements.task_type_id,
    [{ value: "", label: "No type" }].concat(
      (state.data.task_types || []).map((taskType) => ({
        value: taskType.id,
        label: `${taskType.name} · ${taskType.color}`,
      }))
    ),
    task?.task_type?.id || ""
  );
  syncTaskTypeControls();

  populateSelect(
    els.taskForm.elements.parent_task_id,
    [{ value: "", label: "No parent task" }].concat(
      tasks
        .filter((item) => item.id !== taskId)
        .map((item) => ({ value: item.id, label: `${item.title} · ${item.project.name}` }))
    ),
    task?.parent_task_id || ""
  );

  populateMultiSelect(
    els.taskForm.elements.linked_task_ids,
    // Only show tasks from the same project in linked tasks
    (() => {
      const selectedProjectId = Number(els.taskForm.elements.project_id.value) || task?.project_id || null;
      return tasks
        .filter((item) => item.id !== taskId && (selectedProjectId ? Number(item.project.id) === Number(selectedProjectId) : true))
        .map((item) => ({ value: item.id, label: `${item.title} · ${item.project.name}` }));
    })(),
    task?.linked_task_ids || []
  );

  // Set visibility checkbox (default to visible)
  try {
    els.taskForm.elements.visible_on_calendar.checked = task?.visible_on_calendar !== false;
  } catch {
    // ignore if element missing
  }

  if (task?.comments?.length) {
    task.comments.forEach((comment) => appendCommentRow(comment));
  } else {
    appendCommentRow();
  }

  els.taskDialog.showModal();
}

function updateLinkedTaskOptions() {
  const select = els.taskForm.elements.linked_task_ids;
  if (!select) return;
  const tasks = getAllTasks();
  const taskId = state.editingTaskId;
  const selectedProjectId = Number(els.taskForm.elements.project_id.value) || null;
  const previousSelected = new Set(Array.from(select.selectedOptions).map((o) => String(o.value)));
  const options = tasks
    .filter((item) => item.id !== taskId && (selectedProjectId ? Number(item.project.id) === Number(selectedProjectId) : true))
    .map((item) => ({ value: item.id, label: `${item.title} · ${item.project.name}` }));
  // Preserve selections that still exist in new options
  const validSelected = options.filter((opt) => previousSelected.has(String(opt.value))).map((o) => Number(o.value));
  populateMultiSelect(select, options, validSelected);
}

function openProjectDialog(projectId = null) {
  state.editingProjectId = projectId;
  const project = state.data.projects.find((item) => item.id === projectId);

  els.projectForm.reset();
  els.projectDocumentsList.innerHTML = "";
  els.projectForm.elements.id.value = project?.id || "";
  els.projectForm.elements.name.value = project?.name || "";
  els.projectForm.elements.description.value = project?.description || "";
  els.projectForm.elements.notes.value = project?.notes || "";
  els.projectForm.elements.start_date.value = project?.start_date || "";
  els.projectForm.elements.due_date.value = project?.due_date || "";
  els.projectForm.elements.status.value = project?.status || "Active";
  document.querySelector("#projectDialogTitle").textContent = project ? "Edit Project" : "New Project";
  els.deleteProjectButton.classList.toggle("hidden", !project);

  if (project?.documents?.length) {
    project.documents.forEach((document) => appendDocumentRow(document));
  } else {
    appendDocumentRow();
  }

  els.projectDialog.showModal();
}

function appendCommentRow(comment = {}) {
  const fragment = els.commentTemplate.content.firstElementChild.cloneNode(true);
  const likedBy = Array.isArray(comment.liked_by) ? comment.liked_by : [];
  fragment.querySelector(".comment-author").value = comment.author || getDefaultCommentAuthor();
  fragment.querySelector(".comment-body").value = comment.body || "";
  fragment.querySelector(".comment-created-at").value = comment.created_at || "";
  fragment.querySelector(".comment-liked-by").value = JSON.stringify(likedBy);
  updateCommentEditorMeta(fragment, { ...comment, liked_by: likedBy });
  setCommentEditorImage(fragment, comment.image_data || "", comment.image_name || "");
  els.taskCommentsList.appendChild(fragment);
}

function appendDocumentRow(document = {}) {
  const fragment = els.documentTemplate.content.firstElementChild.cloneNode(true);
  fragment.querySelector(".document-label").value = document.label || "";
  fragment.querySelector(".document-url").value = document.url || "";
  els.projectDocumentsList.appendChild(fragment);
}

async function submitTaskActivityForm(event) {
  event.preventDefault();
  const taskId = Number(els.taskActivityForm.elements.id.value);
  try {
    await api(`/api/tasks/${taskId}/activity`, {
      method: "PUT",
      body: JSON.stringify({
        status: els.taskActivityForm.elements.status.value,
        notes: els.taskActivityForm.elements.notes.value,
      }),
    });
    await loadDashboard();
    openTaskActivityDialog(taskId, false);
    showToast("Task status and notes saved.");
  } catch (error) {
    showToast(error.message);
  }
}

async function submitActivityComment() {
  const taskId = state.activityTaskId;
  if (!taskId) return;

  const payload = {
    body: els.activityCommentBody?.value || "",
    image_name: els.activityCommentImageName?.value || "",
    image_data: els.activityCommentImageData?.value || "",
  };

  try {
    await api(`/api/tasks/${taskId}/comments`, {
      method: "POST",
      body: JSON.stringify(payload),
    });
    resetActivityCommentComposer();
    await loadDashboard();
    openTaskActivityDialog(taskId, false);
  } catch (error) {
    showToast(error.message);
  }
}

async function toggleCommentLike(commentId) {
  const taskId = state.activityTaskId;
  if (!taskId) return;
  try {
    await api(`/api/comments/${commentId}/like`, { method: "POST", body: JSON.stringify({}) });
    await loadDashboard();
    openTaskActivityDialog(taskId, false);
  } catch (error) {
    showToast(error.message);
  }
}

async function deleteActivityComment(commentId) {
  const taskId = state.activityTaskId;
  if (!taskId) return;
  try {
    await api(`/api/comments/${commentId}`, { method: "DELETE" });
    await loadDashboard();
    openTaskActivityDialog(taskId, false);
  } catch (error) {
    showToast(error.message);
  }
}

async function submitTaskForm(event) {
  event.preventDefault();
  const form = new FormData(els.taskForm);
  const payload = {
    project_id: Number(form.get("project_id")),
    title: form.get("title"),
    description: form.get("description"),
    status: form.get("status"),
    task_type: resolveTaskTypePayload(),
    parent_task_id: form.get("parent_task_id") ? Number(form.get("parent_task_id")) : null,
    scheduled_start: form.get("scheduled_start") || null,
    scheduled_end: form.get("scheduled_end") || null,
    recurrence_frequency: form.get("recurrence_frequency") || "",
    recurrence_until: form.get("recurrence_until") || null,
    notes: form.get("notes"),
    visible_on_calendar: form.get("visible_on_calendar") ? true : false,
    linked_task_ids: Array.from(els.taskForm.elements.linked_task_ids.selectedOptions).map((option) =>
      Number(option.value)
    ),
    comments: Array.from(els.taskCommentsList.children)
      .map((row) => {
        let likedBy = [];
        try {
          likedBy = JSON.parse(row.querySelector(".comment-liked-by").value || "[]");
        } catch {
          likedBy = [];
        }
        return {
          author: row.querySelector(".comment-author").value,
          body: row.querySelector(".comment-body").value,
          created_at: row.querySelector(".comment-created-at").value || null,
          liked_by: Array.isArray(likedBy) ? likedBy : [],
          image_name: row.querySelector(".comment-image-name").value || "",
          image_data: row.querySelector(".comment-image-data").value || "",
        };
      })
      .filter((comment) => comment.body.trim() || comment.image_data),
  };

  const taskId = form.get("id");
  try {
    await api(taskId ? `/api/tasks/${taskId}` : "/api/tasks", {
      method: taskId ? "PUT" : "POST",
      body: JSON.stringify(payload),
    });
    els.taskDialog.close();
    await loadDashboard();
  } catch (error) {
    showToast(error.message);
  }
}

function resolveTaskTypePayload() {
  const selectedTypeId = els.taskForm.elements.task_type_id.value;
  const newTypeName = els.taskForm.elements.task_type_name.value.trim();
  const taskTypeColor = els.taskForm.elements.task_type_color.value;

  if (newTypeName) {
    return { name: newTypeName, color: taskTypeColor };
  }

  if (selectedTypeId) {
    const existing = (state.data.task_types || []).find((taskType) => String(taskType.id) === selectedTypeId);
    if (existing) {
      return { id: existing.id, name: existing.name, color: taskTypeColor || existing.color };
    }
  }

  return null;
}

function syncTaskTypeControls() {
  const selectedTypeId = els.taskForm.elements.task_type_id.value;
  const newTypeName = els.taskForm.elements.task_type_name.value.trim();
  const existing = (state.data.task_types || []).find((taskType) => String(taskType.id) === selectedTypeId);

  if (!newTypeName && existing) {
    els.taskForm.elements.task_type_color.value = existing.color;
  }
}

async function submitProjectForm(event) {
  event.preventDefault();
  const form = new FormData(els.projectForm);
  const payload = {
    name: form.get("name"),
    description: form.get("description"),
    notes: form.get("notes"),
    start_date: form.get("start_date") || null,
    due_date: form.get("due_date") || null,
    status: form.get("status") || "Active",
    documents: Array.from(els.projectDocumentsList.children)
      .map((row) => ({
        label: row.querySelector(".document-label").value,
        url: row.querySelector(".document-url").value,
      }))
      .filter((doc) => doc.label.trim() && doc.url.trim()),
  };

  const projectId = form.get("id");
  try {
    await api(projectId ? `/api/projects/${projectId}` : "/api/projects", {
      method: projectId ? "PUT" : "POST",
      body: JSON.stringify(payload),
    });
    els.projectDialog.close();
    await loadDashboard();
  } catch (error) {
    showToast(error.message);
  }
}

async function deleteTask() {
  if (!state.editingTaskId) return;
  try {
    await api(`/api/tasks/${state.editingTaskId}`, { method: "DELETE" });
    els.taskDialog.close();
    await loadDashboard();
  } catch (error) {
    showToast(error.message);
  }
}

async function deleteProject() {
  if (!state.editingProjectId) return;
  try {
    await api(`/api/projects/${state.editingProjectId}`, { method: "DELETE" });
    els.projectDialog.close();
    await loadDashboard();
  } catch (error) {
    showToast(error.message);
  }
}

function populateSelect(select, options, selectedValue) {
  select.innerHTML = options
    .map(
      (option) => `
        <option value="${escapeAttribute(option.value)}" ${
          String(option.value) === String(selectedValue) ? "selected" : ""
        }>
          ${escapeHtml(option.label)}
        </option>
      `
    )
    .join("");
}

function populateMultiSelect(select, options, selectedValues) {
  const selected = new Set(selectedValues.map(String));
  select.innerHTML = options
    .map(
      (option) => `
        <option value="${escapeAttribute(option.value)}" ${selected.has(String(option.value)) ? "selected" : ""}>
          ${escapeHtml(option.label)}
        </option>
      `
    )
    .join("");
}

function normalizeDateTimeLocal(value) {
  if (!value) return "";
  return String(value).slice(0, 16);
}

function isSameDay(left, right) {
  return left.toDateString() === right.toDateString();
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function escapeAttribute(value) {
  return escapeHtml(value);
}

bindEvents();
loadDashboard().catch((error) => {
  showToast(error.message);
});
