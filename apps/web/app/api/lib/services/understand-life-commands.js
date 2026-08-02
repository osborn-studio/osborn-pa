function normalizeScheduleData(data = {}) {
  return {
    title: data.title,
    date: data.date,
    timeStart: data.timeStart ?? data.time_start,
    timeEnd: data.timeEnd ?? data.time_end,
    category: String(data.category || "work").toLowerCase(),
    notes: data.notes || "",
  };
}

function normalizeChanges(resource, changes = {}) {
  if (resource === "calendar") {
    return {
      ...(changes.title !== undefined ? { title: changes.title } : {}),
      ...(changes.date !== undefined ? { date: changes.date } : {}),
      ...(changes.timeStart !== undefined ? { timeStart: changes.timeStart } : {}),
      ...(changes.timeEnd !== undefined ? { timeEnd: changes.timeEnd } : {}),
      ...(changes.category !== undefined ? { category: String(changes.category).toLowerCase() } : {}),
      ...(changes.notes !== undefined ? { notes: changes.notes } : {}),
      ...(changes.done !== undefined ? { done: !!changes.done } : {}),
    };
  }
  return {
    ...(changes.text !== undefined ? { text: changes.text } : {}),
    ...(changes.column !== undefined ? { column: changes.column } : {}),
    ...(changes.note !== undefined ? { note: changes.note } : {}),
    ...(changes.done !== undefined ? { done: !!changes.done } : {}),
    ...(changes.status !== undefined ? { status: changes.status } : {}),
  };
}

function titleOf(item) {
  return item?.title || item?.text || "";
}

function chooseCandidates(items, keyword) {
  if (!keyword) return items;
  const matches = items.filter((item) => titleOf(item).toLowerCase().includes(keyword.toLowerCase()));
  return matches.length > 0 ? matches : items;
}

export function createUnderstandLifeCommandService(run, fallback = {}) {
  async function findCandidates(data, today) {
    const date = data.search_date || today;
    const [events, goals] = await Promise.all([
      run({ action: "query", resource: "calendar", query: { date } }),
      run({ action: "query", resource: "goal", query: {} }),
    ]);
    return [
      ...(events.result || []).map((item) => ({ ...item, resource: "calendar" })),
      ...(goals.result || []).map((item) => ({ ...item, resource: "goal" })),
    ];
  }

  return {
    async createSchedule(data, context = {}) {
      if (context.dry_run) return "dry-run-schedule";
      const response = await run({ action: "create", resource: "calendar", data: normalizeScheduleData(data) });
      return response.result?.id;
    },
    async createGoal(data, context = {}) {
      if (context.dry_run) return "dry-run-goal";
      const response = await run({ action: "create", resource: "goal", data: {
        text: data.text,
        column: data.column || "today",
        note: data.note || "",
      } });
      return response.result?.id;
    },
    async querySchedule(data) {
      return (await run({ action: "query", resource: "calendar", query: { date: data.date } })).result;
    },
    async queryGoals(data) {
      return (await run({ action: "query", resource: "goal", query: { column: data.range } })).result;
    },
    async update(data, today) {
      const matches = chooseCandidates(await findCandidates(data, today), data.search_keyword || "");
      if (matches.length === 0) return { action_taken: "更新", reply: "没有找到相关条目，要新建一个吗？" };
      if (matches.length > 1) {
        const list = matches.map((item, index) => `${index + 1}) ${titleOf(item)}`).join("\n");
        return { action_taken: "更新-待选择", reply: `找到 ${matches.length} 个匹配：\n${list}\n请告诉我改哪个？` };
      }
      const target = matches[0];
      const changes = normalizeChanges(target.resource, data.changes || {});
      const action = changes.done === true ? "complete" : "update";
      await run({ action, resource: target.resource, targetId: target.id, data: changes });
      return { action_taken: "更新", reply: `已更新「${titleOf(target)}」` };
    },
    async delete(data, today) {
      const matches = chooseCandidates(await findCandidates(data, today), data.search_keyword || "");
      if (matches.length === 0) return { action_taken: "删除", reply: "没有找到相关条目。" };
      if (matches.length > 1) {
        const list = matches.map((item, index) => `${index + 1}) ${titleOf(item)}`).join("\n");
        return { action_taken: "删除-待选择", reply: `找到 ${matches.length} 个匹配：\n${list}\n要取消哪个？` };
      }
      const target = matches[0];
      const dataPatch = target.resource === "goal" ? { archived: true } : { status: "cancelled" };
      await run({ action: "update", resource: target.resource, targetId: target.id, data: dataPatch });
      return { action_taken: "删除", reply: `已取消「${titleOf(target)}」` };
    },
    correct: fallback.correct,
    moveScheduleToGoal: fallback.moveScheduleToGoal,
    moveGoalToSchedule: fallback.moveGoalToSchedule,
  };
}
